import {
  buildSocialVariant,
  defaultDistributionOptions,
  effectiveLinkPlacement,
  findDistributionPreset,
  mediaToImageChoice,
  mergeDistributionOptions,
  splitXThread,
  validateDistributionOptions,
  variantLinkMode,
  X_THREAD_MAX_PARTS,
  type ChannelCheck,
  type DistributionImageChoice,
  type DistributionLinkMode,
  type DistributionOptions,
  type DistributionOptionsPatch,
  type DistributionPreviewResponse,
  type DistributionVariantSource,
  type SocialVariant,
} from "@blog/shared";
import { check } from "../checks.js";
import { HostClient, asRecord, str } from "../http.js";
import { X_PRICE_POST_USD, X_PRICE_POST_WITH_URL_USD } from "../providers/x.js";
import { GITHUB_HOSTS, contentsUrl, githubHeaders, renderReadmeList } from "../providers/github.js";
import { truncateTo } from "../text.js";
import type { DistributionProvider, ImageMeta, PreflightInput, ProviderId } from "../types.js";
import { config } from "../../../config.js";
import { accountSecretsUnreadable, getActiveAccount, toConnected, type AccountRow } from "./accounts.js";
import { getChoice, getChosenVersion } from "./choices.js";
import { capabilitiesDto, channelFor } from "./channels.js";
import { getProvider, providerDeps } from "./env.js";
import { cachedPublicImageUrl, ensurePublicImageUrl, imageSourcePreview, prepareSocialImage, publicMediaBase, type SocialImageResult } from "./images.js";
import { latestPublishedPosts, loadPostForDistribution, toDistributionPost, toSocialPostInput, type LoadedPost } from "./post-source.js";
import { syncLegacyIntoOptions, unsupportedMediaMessage } from "./variant-options.js";
import { getActiveDistribution, getLatestSent, toItemDto, type DistributionRow } from "./rows.js";

/** Public URL kerak bo'lgan providerlar (platforma rasmni o'zi yuklab oladi). */
const URL_IMAGE_PROVIDERS: ReadonlySet<ProviderId> = new Set(["threads", "instagram"]);
/** Rasm baytlarini biz yuklaymiz. */
const BYTES_IMAGE_PROVIDERS: ReadonlySet<ProviderId> = new Set(["linkedin", "x"]);

export interface PlanOverrides {
  text?: string | null;
  imageChoice?: DistributionImageChoice;
  linkMode?: DistributionLinkMode | null;
  xThread?: boolean;
  xThreadNumbering?: boolean;
  /**
   * Variant: preset kaliti yoki qisman `options` (aniq berilsa — qator va tanlovdan USTUN). `null` — variantsiz (eski standart shablon).
   * Manba tartibi: aniq options -> qator -> tanlov (choice) -> provayder standarti.
   */
  presetKey?: string | null;
  options?: DistributionOptionsPatch | null;
}

export interface ResolvedPlan {
  post: LoadedPost;
  provider: DistributionProvider;
  providerId: ProviderId;
  row: DistributionRow | null;
  account: AccountRow | null;
  text: string;
  defaultText: string;
  edited: boolean;
  imageChoice: DistributionImageChoice;
  linkMode: DistributionLinkMode | null;
  /** Faqat X: zanjir rejimi (boshqa kanallarda doim false). */
  xThread: boolean;
  xThreadNumbering: boolean;
  /** Amalda qo'llangan variant sozlamalari (null — eski standart shablon) va manbasi. */
  options: DistributionOptions | null;
  presetKey: string | null;
  variantSource: DistributionVariantSource;
  /** Threads: `link_attachment` yuboriladimi (faqat variant bo'lsa aniq; aks holda undefined — provayder standarti). */
  linkAttachment: boolean | undefined;
  image: SocialImageResult | null;
  imageUrl: string | undefined;
  checks: ChannelCheck[];
  errorCount: number;
  warnCount: number;
}

function defaultTextFor(provider: DistributionProvider, post: LoadedPost, linkMode: DistributionLinkMode | null): string {
  const dp = toDistributionPost(post);
  const base = provider.renderDefaultText(dp);
  if (provider.id === "linkedin" && linkMode === "text" && !base.includes(post.url)) {
    const limit = provider.limits.textMax ?? 3000;
    const tail = `\n\n${post.url}`;
    return `${truncateTo(base, limit - provider.measureText(tail), (s) => provider.measureText(s))}${tail}`;
  }
  return base;
}

async function readGithubReadme(account: AccountRow): Promise<string | null> {
  const acc = toConnected(account);
  const http = new HostClient(providerDeps(), GITHUB_HOSTS, [acc.accessToken]);
  const owner = acc.meta?.owner ?? acc.externalId;
  const repo = acc.meta?.repo ?? owner;
  const res = await http.request({ method: "GET", url: contentsUrl(owner, repo, "README.md"), headers: githubHeaders(acc.accessToken), mode: "read" });
  if (res.status < 200 || res.status >= 300) return null;
  const j = asRecord(res.json);
  const content = str(j.content);
  return content && j.encoding === "base64" ? Buffer.from(content.replace(/\n/g, ""), "base64").toString("utf8") : null;
}

/**
 * Bitta post + kanal uchun to'liq reja: matn, rasm va tekshiruvlar. `forSend` — yuborish paytida: Instagram/Threads uchun
 * rasm blogning media saqlashiga YOZILADI va haqiqiy ommaviy URL ishlatiladi (oldindan ko'rishda hech narsa yozilmaydi).
 * `live` — (GitHub) README'ni o'qib markerlarni tekshiradi (bitta GET).
 */
interface PickedVariant {
  options: DistributionOptions | null;
  presetKey: string | null;
  source: DistributionVariantSource;
  /** Tanlangan nomli versiya (choice) bo'lsa: uning matni va eski maydonlari. */
  version?: { text: string; imageChoice: DistributionImageChoice; linkMode: DistributionLinkMode | null } | undefined;
}

/** Manba tartibi: aniq options/preset -> qator -> tanlov (choice) -> provayder standarti (variantsiz). */
async function pickVariant(postId: string, providerId: ProviderId, o: PlanOverrides, row: DistributionRow | null, useChoice: boolean): Promise<PickedVariant> {
  const none: PickedVariant = { options: null, presetKey: null, source: "default" };
  if (providerId === "github") return none;
  const rowOptions = row?.options ?? null;
  const rowPreset = row?.presetKey ? findDistributionPreset(providerId, row.presetKey) : null;
  const clear = o.presetKey === null || o.options === null;
  const explicitPreset = o.presetKey ? findDistributionPreset(providerId, o.presetKey) : null;
  if (!clear && (explicitPreset || (o.options && typeof o.options === "object"))) {
    const base = explicitPreset?.options ?? rowOptions ?? rowPreset?.options ?? defaultDistributionOptions(providerId);
    return { options: mergeDistributionOptions(base, o.options ?? undefined), presetKey: explicitPreset?.key ?? row?.presetKey ?? null, source: "explicit" };
  }
  if (clear) return none;
  if (rowOptions) return { options: rowOptions, presetKey: row?.presetKey ?? null, source: "row" };
  if (rowPreset) return { options: rowPreset.options, presetKey: rowPreset.key, source: "row" };
  // Tanlov faqat qatorda ham, so'rovda ham matn berilmagan bo'lsa ishlatiladi (qo'lda tahrir ustun).
  if (useChoice && o.text === undefined && !row?.text) {
    const choice = await getChoice(postId, providerId);
    if (choice?.kind === "preset" && choice.presetKey) {
      const preset = findDistributionPreset(providerId, choice.presetKey);
      if (preset) return { options: preset.options, presetKey: preset.key, source: "choice" };
    }
    if (choice?.kind === "version") {
      const chosen = await getChosenVersion(postId, providerId);
      if (chosen) {
        const v = chosen.version;
        return {
          options: v.options ?? null,
          presetKey: v.basePreset,
          source: "choice",
          version: { text: v.text, imageChoice: v.imageChoice as DistributionImageChoice, linkMode: (v.linkMode as DistributionLinkMode | null) ?? null },
        };
      }
    }
  }
  return none;
}

/** Bir nechta rejani ketma-ket hisoblashda (presetlar ro'yxati) takrorlanadigan ishni bir marta bajarish uchun. */
export interface PlanCache {
  post?: LoadedPost;
  account?: AccountRow | null;
  /** `prepareSocialImage` natijasi rasm tanlovi bo'yicha. */
  images?: Map<DistributionImageChoice, Promise<SocialImageResult | null>>;
}

export interface ResolvePlanOptions {
  overrides?: PlanOverrides;
  forSend?: boolean;
  live?: boolean;
  row?: DistributionRow | null;
  /** Kanal tanlovi (`distribution_choices`) ishlatilsinmi. Standart `false`: faqat ko'rish, yuborish/rejalashtirish, tekshirish va reja chaqiruvlari `true` beradi (qayta urinish va runner — yo'q). */
  useChoice?: boolean;
  cache?: PlanCache;
}

export async function resolvePlan(postId: string, providerId: ProviderId, opts: ResolvePlanOptions = {}): Promise<ResolvedPlan | null> {
  const post = opts.cache?.post ?? (await loadPostForDistribution(postId));
  if (!post) return null;
  if (opts.cache) opts.cache.post = post;
  const provider = getProvider(providerId);
  const row = opts.row === undefined ? await getActiveDistribution(postId, providerId) : opts.row;
  let account: AccountRow | null;
  if (opts.cache && opts.cache.account !== undefined) account = opts.cache.account;
  else {
    account = await getActiveAccount(providerId);
    if (opts.cache) opts.cache.account = account;
  }
  const o = opts.overrides ?? {};
  const picked = await pickVariant(postId, providerId, o, row, opts.useChoice === true);
  let options = picked.options;
  // Aniq berilgan eski maydonlar (imageChoice/linkMode/zanjir) variant sozlamasiga ham sinxronlanadi (qatorda saqlangan options'ga ham): matn va yuborish mos bo'lsin.
  if (options) options = syncLegacyIntoOptions(providerId, options, { imageChoice: o.imageChoice, linkMode: o.linkMode, xThread: o.xThread, xThreadNumbering: o.xThreadNumbering });
  const imageChoice = o.imageChoice ?? picked.version?.imageChoice ?? (options ? mediaToImageChoice(options.media) : undefined) ?? (row?.imageChoice as DistributionImageChoice | undefined) ?? "auto";
  const linkMode: DistributionLinkMode | null =
    providerId === "linkedin" ? (o.linkMode ?? picked.version?.linkMode ?? (options ? variantLinkMode(options) : undefined) ?? (row?.linkMode as DistributionLinkMode | null) ?? "article") : null;
  const xThread = providerId === "x" && (o.xThread ?? options?.thread?.enabled ?? row?.xThread ?? false);
  const xThreadNumbering = providerId === "x" && (o.xThreadNumbering ?? options?.thread?.numbering ?? row?.xThreadNumbering ?? false);
  const checks: ChannelCheck[] = [];
  if (typeof o.presetKey === "string" && !findDistributionPreset(providerId, o.presetKey)) {
    checks.push(check({ id: "dist.preset", group: "config", status: "error", title: "Variant", message: `Noma'lum preset: ${o.presetKey.slice(0, 40)}` }));
  }

  const isGithub = providerId === "github";
  const latest = isGithub ? await latestPublishedPosts(config.DISTRIBUTION_GITHUB_README_POSTS) : [];
  let variant: SocialVariant | null = null;
  if (options) {
    variant = buildSocialVariant(providerId, toSocialPostInput(post), options);
    const bad = validateDistributionOptions(providerId, options) ?? unsupportedMediaMessage(options);
    if (bad) checks.push(check({ id: "dist.options", group: "config", status: "error", title: "Variant sozlamalari", message: bad }));
  }
  let defaultText = isGithub ? renderReadmeList(latest, config.DISTRIBUTION_GITHUB_README_POSTS) : variant ? variant.text : defaultTextFor(provider, post, linkMode);
  const explicitVariant = picked.source === "explicit";
  const overrideText: string | null = o.text !== undefined ? o.text : explicitVariant ? null : row?.text ?? (picked.version && picked.version.text.trim() !== "" ? picked.version.text : null);
  const edited = !isGithub && overrideText !== null && overrideText !== defaultText;
  let text = isGithub ? defaultText : overrideText ?? defaultText;
  const linkAttachment = options && providerId === "threads" ? effectiveLinkPlacement("threads", options) === "attachment" : undefined;

  // --- Servis darajasidagi tekshiruvlar ---
  const channel = await channelFor(providerId);
  checks.push(
    check({
      id: "dist.account",
      group: "config",
      status: channel.ready ? "ok" : "error",
      title: "Akkaunt",
      message: channel.ready ? `Ulangan: ${channel.account?.displayName ?? ""}` : channel.notReadyReason ?? "Akkaunt tayyor emas",
    }),
  );
  if (channel.account && channel.account.tokenState === "expiring") {
    checks.push(check({ id: "dist.token", group: "config", status: "warn", title: "Token muddati", message: `Token ${channel.account.daysLeft ?? "?"} kundan keyin tugaydi — qayta ulashni rejalashtiring` }));
  }
  const published = post.status === "published" && post.deletedAt === null;
  checks.push(check({ id: "dist.published", group: "config", status: published ? "ok" : "error", title: "Post holati", message: published ? "Post chop etilgan" : "Faqat chop etilgan post tarqatiladi" }));
  const sent = await getLatestSent(postId, providerId);
  if (sent && !isGithub) {
    checks.push(check({ id: "dist.resend", group: "config", status: "warn", title: "Avval yuborilgan", message: "Bu post shu kanalga allaqachon yuborilgan — yana yuborish dublikat yaratadi", value: sent.externalUrl }));
  }

  // --- Rasm ---
  let image: SocialImageResult | null = null;
  let imageUrl: string | undefined;
  let imageMeta: ImageMeta | undefined;
  const wantsImage = provider.capabilities.image && imageChoice !== "none";
  if (wantsImage) {
    if (opts.cache) {
      const images = (opts.cache.images ??= new Map());
      let pending = images.get(imageChoice);
      if (!pending) {
        pending = prepareSocialImage(post, imageChoice);
        images.set(imageChoice, pending);
      }
      image = await pending;
    } else image = await prepareSocialImage(post, imageChoice);
    if (image && image.ok) {
      // Eski standart (variantsiz) Threads: rasmli postda `link_attachment` ishlamaydi — havola matnga qo'shiladi (muzlatilgan matnlarga ta'sir qilmaydi).
      if (providerId === "threads" && !options && overrideText === null && !text.includes(post.url)) {
        const tail = `\n\n${post.url}`;
        text = `${truncateTo(text, (provider.limits.textMax ?? 500) - provider.measureText(tail), (s) => provider.measureText(s))}${tail}`;
        defaultText = text;
      }
      imageMeta = { mime: image.mime, width: image.width, height: image.height, sizeBytes: image.sizeBytes };
      if (URL_IMAGE_PROVIDERS.has(providerId)) {
        if (opts.forSend) imageUrl = await ensurePublicImageUrl(postId, image);
        else imageUrl = (await cachedPublicImageUrl(postId, image.fingerprint)) ?? `${await publicMediaBase()}/distribution/${postId}.jpg`;
      }
    } else if (image && !image.ok) {
      const required = providerId === "instagram" || (providerId === "linkedin" && linkMode === "article");
      checks.push(check({ id: "dist.image", group: "media", status: required ? "error" : "warn", title: "Ijtimoiy rasm", message: required ? `Rasm tayyorlab bo'lmadi: ${image.error}` : `Rasm tayyorlab bo'lmadi (${image.error}) — rasmsiz yuboriladi` }));
    }
  }

  // --- Provayder tekshiruvlari ---
  let currentReadme: string | undefined;
  if (isGithub && opts.live && account && !accountSecretsUnreadable(account)) {
    const readme = await readGithubReadme(account).catch(() => null);
    if (readme === null) checks.push(check({ id: "dist.readme", group: "config", status: "warn", title: "README", message: "README'ni o'qib bo'lmadi — markerlar tekshirilmadi" }));
    else currentReadme = readme;
  }
  const input: PreflightInput = {
    post: toDistributionPost(post),
    ...(isGithub ? {} : { text }),
    ...(imageMeta ? { image: imageMeta } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(linkMode ? { linkMode } : {}),
    ...(providerId === "x" ? { xThread: { enabled: xThread, numbering: xThreadNumbering } } : {}),
    ...(currentReadme !== undefined ? { currentReadme } : {}),
  };
  checks.push(...provider.preflight(input));
  if (providerId === "x" && options && !text.includes(post.url)) {
    checks.push(check({ id: "config.cost.nolink", group: "config", status: "ok", title: "Narx", message: `Havolasiz post arzon: $${X_PRICE_POST_USD.toFixed(3)} (URL'li post $${X_PRICE_POST_WITH_URL_USD.toFixed(3)}; narx sahifasi bo'yicha, UNVERIFIED)`, value: `$${X_PRICE_POST_USD.toFixed(3)}` }));
  }
  if (isGithub && latest.length > 0 && !latest.some((p) => p.url === post.url)) {
    checks.push(check({ id: "dist.github_scope", group: "config", status: "warn", title: "README ro'yxati", message: "Bu post so'nggi maqolalar ro'yxatiga kirmaydi — blok baribir so'nggi postlardan qayta yoziladi" }));
  }
  const errorCount = checks.filter((c) => c.status === "error").length;
  const warnCount = checks.filter((c) => c.status === "warn").length;
  return { post, provider, providerId, row, account, text, defaultText, edited, imageChoice, linkMode, xThread, xThreadNumbering, options, presetKey: picked.presetKey, variantSource: picked.source, linkAttachment, image, imageUrl, checks, errorCount, warnCount };
}

export async function buildPreview(postId: string, providerId: ProviderId, opts: { overrides?: PlanOverrides; live?: boolean } = {}): Promise<DistributionPreviewResponse | null> {
  const plan = await resolvePlan(postId, providerId, { overrides: opts.overrides, live: opts.live, useChoice: true });
  if (!plan) return null;
  const caps = capabilitiesDto(providerId);
  const src = imageSourcePreview(plan.post, plan.imageChoice);
  const channel = await channelFor(providerId);
  const sent = await getLatestSent(postId, providerId);
  const img = plan.image;
  return {
    provider: providerId,
    postId,
    postTitle: plan.post.title,
    postUrl: plan.post.url,
    text: plan.text,
    defaultText: plan.defaultText,
    edited: plan.edited,
    length: plan.provider.measureText(plan.text),
    limit: caps.textMax,
    unit: caps.textUnit,
    image: {
      source: !caps.image || plan.imageChoice === "none" ? "none" : img && img.ok ? img.source : src.source,
      width: img && img.ok ? img.width : null,
      height: img && img.ok ? img.height : null,
      sizeBytes: img && img.ok ? img.sizeBytes : null,
      previewUrl: caps.image && plan.imageChoice !== "none" ? (img && img.ok ? img.sourceUrl : src.url) : null,
      error: img && !img.ok ? img.error : null,
    },
    imageChoice: plan.imageChoice,
    linkMode: plan.linkMode,
    options: plan.options,
    presetKey: plan.presetKey,
    variantSource: plan.variantSource,
    xThread: plan.xThread,
    xThreadNumbering: plan.xThreadNumbering,
    threadParts: plan.xThread ? splitXThread(plan.text, { numbering: plan.xThreadNumbering }).parts : null,
    threadMaxParts: plan.xThread ? X_THREAD_MAX_PARTS : null,
    checks: plan.checks,
    canSend: plan.errorCount === 0,
    errorCount: plan.errorCount,
    warnCount: plan.warnCount,
    channel,
    distribution: plan.row ? toItemDto(plan.row) : null,
    previouslySent: sent ? toItemDto(sent) : null,
  };
}

export { BYTES_IMAGE_PROVIDERS, URL_IMAGE_PROVIDERS };
