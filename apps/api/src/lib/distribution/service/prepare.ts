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
  THREADS_POST_LIMIT,
  carouselBounds,
  threadsLength,
  threadsPublishParts,
  xPublishParts,
  type ChannelCheck,
  type DistributionImageChoice,
  type DistributionLinkMode,
  type DistributionMediaItemPreview,
  type DistributionMediaPreview,
  type DistributionOptions,
  type DistributionOptionsPatch,
  type DistributionPreviewResponse,
  type ThreadsPartPreview,
  type DistributionVariantSource,
  type SocialVariant,
} from "@blog/shared";
import { check } from "../checks.js";
import { HostClient, asRecord, str } from "../http.js";
import { X_PRICE_POST_USD, X_PRICE_POST_WITH_URL_USD } from "../providers/x.js";
import { GITHUB_HOSTS, contentsUrl, githubHeaders, renderReadmeList } from "../providers/github.js";
import { truncateTo } from "../text.js";
import { Mp4ProbeError, probeMp4 } from "../../media/mp4-probe.js";
import { ownMediaKey } from "../../media/own-url.js";
import type { DistributionProvider, ImageInput, ImageMeta, PreflightCarouselItem, PreflightInput, PreflightMedia, ProviderId, PublishMedia, VideoByteSource } from "../types.js";
import { config } from "../../../config.js";
import { validateImageSubset } from "../../../telegram/channel-versions.js";
import { headStored, readStoredRange } from "../../media/store.js";
import { accountSecretsUnreadable, getActiveAccount, toConnected, type AccountRow } from "./accounts.js";
import { getChoice, getChosenVersion } from "./choices.js";
import { capabilitiesDto, channelFor } from "./channels.js";
import { getProvider, providerDeps } from "./env.js";
import {
  cachedPublicImageUrl,
  ensurePublicImageUrl,
  imageSourcePreview,
  ogImageSourceUrl,
  prepareCarouselImages,
  prepareReelCover,
  prepareSocialImage,
  publicMediaBase,
  type CarouselSourceItem,
  type PreparedMediaImage,
  type SocialImageOk,
  type SocialImageResult,
} from "./images.js";
import { latestPublishedPosts, loadPostForDistribution, toDistributionPost, toSocialPostInput, type LoadedPost } from "./post-source.js";
import { MEDIA_PROVIDERS, syncLegacyIntoOptions, unsupportedMediaMessage } from "./variant-options.js";
import { getActiveDistribution, getLatestSent, toItemDto, type DistributionRow } from "./rows.js";

/** Public URL kerak bo'lgan providerlar (platforma rasmni o'zi yuklab oladi). */
const URL_IMAGE_PROVIDERS: ReadonlySet<ProviderId> = new Set(["threads", "instagram"]);
/** Threads: javob (`reply_to_id`) postlari uchun kerakli ruxsat. */
export const THREADS_REPLIES_SCOPE = "threads_manage_replies";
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
  /** Variantning media qismi (karusel/Reel tafsilotlari bilan); GitHub uchun null. */
  media: DistributionMediaPreview | null;
  /** Instagram/Threads karusel yoki video tanlangan: bitta rasm (`image`) ishlatilmaydi. */
  multiMedia: boolean;
  /** Faqat Threads (variant bo'lsa): yuboriladigan postlar (0 — asosiy post, qolgani javoblar; `reply` havola posti ham shu yerda) va ularning `topic_tag`i. Aks holda `null`. */
  threadsParts: ThreadsPartPreview[] | null;
  topicTag: string | null;
  /** Yuborish uchun tayyor karusel/Reel (faqat `forSend`da to'liq URL'lar bilan; aks holda ko'rish uchun joy tutuvchilar). */
  publishMedia: PublishMedia | undefined;
  /** Faqat X: yuklanadigan rasmlar (2-4, JPEG baytlari) yoki video (saqlashdan bo'laklab o'qiladigan manba). */
  xImages: ImageInput[] | undefined;
  xVideo: VideoByteSource | undefined;
  /** Faqat X: havola alohida javob tvitida (`link.placement = reply`) — `xPublishParts` oxirgi bo'lagi. */
  xLinkReply: string | null;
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
  /** Karusel rasmlari (element URL'lari bo'yicha) va Reel muqovasi (poster URL'i bo'yicha). */
  carousel?: Map<string, Promise<PreparedMediaImage[]>>;
  reelCover?: Map<string, Promise<PreparedMediaImage>>;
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
    const bad = validateDistributionOptions(providerId, options) ?? unsupportedMediaMessage(providerId, options);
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
  const mediaKind = MEDIA_PROVIDERS.has(providerId) && options ? options.media.kind : "none";
  const multiMedia = mediaKind === "images" || mediaKind === "video";
  const wantsImage = provider.capabilities.image && imageChoice !== "none" && !multiMedia;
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

  // --- Karusel / video (Instagram: Reel, Threads: video post) ---
  let preflightMedia: PreflightMedia | undefined;
  let publishMedia: PublishMedia | undefined;
  let mediaItems: DistributionMediaItemPreview[] = [];
  let xImages: ImageInput[] | undefined;
  let xVideo: VideoByteSource | undefined;
  if (multiMedia && options) {
    const m = await prepareMultiMedia(providerId, postId, post, options, { forSend: opts.forSend === true, cache: opts.cache });
    checks.push(...m.checks);
    preflightMedia = m.preflight;
    mediaItems = m.items;
    xImages = m.xImages;
    xVideo = m.xVideo;
    if (m.preflight?.kind === "carousel") publishMedia = { kind: "carousel", items: m.preflight.items.map((i) => ({ imageUrl: i.imageUrl, ...(i.alt ? { alt: i.alt } : {}) })) };
    else if (m.preflight?.kind === "reel") publishMedia = { kind: "reel", videoUrl: m.preflight.videoUrl, ...(m.preflight.cover ? { coverUrl: m.preflight.cover.imageUrl } : {}), shareToFeed: true };
    else if (m.preflight?.kind === "video") publishMedia = { kind: "video", videoUrl: m.preflight.videoUrl };
  }

  // --- Provayder tekshiruvlari ---
  let currentReadme: string | undefined;
  if (isGithub && opts.live && account && !accountSecretsUnreadable(account)) {
    const readme = await readGithubReadme(account).catch(() => null);
    if (readme === null) checks.push(check({ id: "dist.readme", group: "config", status: "warn", title: "README", message: "README'ni o'qib bo'lmadi — markerlar tekshirilmadi" }));
    else currentReadme = readme;
  }
  // --- Threads: yuboriladigan postlar (zanjir / havola javobi) va mavzu tegi ---
  let threadsParts: ThreadsPartPreview[] | null = null;
  let topicTag: string | null = null;
  let replyLinkPart = false;
  if (providerId === "threads" && options && variant) {
    topicTag = variant.topicTag;
    const hasMedia = multiMedia || Boolean(imageUrl) || options.media.kind !== "none";
    threadsParts = threadsPublishParts(text, options, post.url, hasMedia).map((p) => {
      const units = threadsLength(p.text);
      return { text: p.text, units, over: units > THREADS_POST_LIMIT, linkAttachment: p.linkAttachment };
    });
    // `threadsPublishParts` `reply` joylashuvida (havola bor, media-dan qat'i nazar) oxiriga qo'shimcha havola javobi qo'shadi.
    replyLinkPart = threadsParts.length > 0 && effectiveLinkPlacement("threads", options) === "reply" && post.url.trim() !== "";
    // Javob yozish (zanjir yoki havola javobi) `threads_manage_replies` ruxsatini talab qiladi; eski ulangan akkauntlarda bo'lmasligi mumkin.
    if (threadsParts.length > 1 && account && !account.scopes.includes(THREADS_REPLIES_SCOPE)) {
      checks.push(check({ id: "dist.scope.replies", group: "config", status: "error", title: "Javob yozish ruxsati", message: "Threads: javob yozish ruxsati yo'q — akkauntni qayta ulang" }));
    }
  }
  // X: havola `reply` bo'lsa matn oxiriga alohida javob tviti qo'shiladi (`xPublishParts`); u zanjir sanog'iga kiradi.
  const xLinkReply = providerId === "x" && options && text.trim() ? (xPublishParts(text, options, post.url).linkReply ? `To'liq maqola: ${post.url.trim()}` : null) : null;
  const input: PreflightInput = {
    post: toDistributionPost(post),
    ...(isGithub ? {} : { text }),
    ...(imageMeta ? { image: imageMeta } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(linkMode ? { linkMode } : {}),
    ...(providerId === "x" ? { xThread: { enabled: xThread, numbering: xThreadNumbering } } : {}),
    ...(preflightMedia ? { media: preflightMedia } : {}),
    ...(threadsParts ? { threadsParts: threadsParts.map((p) => ({ text: p.text, linkAttachment: p.linkAttachment })) } : {}),
    ...(providerId === "threads" ? { topicTag } : {}),
    ...(replyLinkPart || xLinkReply ? { replyLinkPart: true } : {}),
    ...(currentReadme !== undefined ? { currentReadme } : {}),
  };
  // Karusel/Reelda bitta rasm yo'q: provayderning "Rasm majburiy" (media.required) tekshiruvi bu rejimga tegishli emas.
  // Media tayyorlanmagan bo'lsa (sababi yuqoridagi dist.media* xatosida), provayder bitta-rasm yo'liga tushadi:
  // uning media tekshiruvlari ("rasm OMMAVIY https URL'da bo'lishi shart" kabi) chalg'itadi — tashlanadi.
  const notForMultiMedia = (c: ChannelCheck) => multiMedia && (c.id === "media.required" || (!preflightMedia && c.group === "media"));
  checks.push(...provider.preflight(input).filter((c) => !notForMultiMedia(c)));
  if (providerId === "x" && options && !text.includes(post.url) && !xLinkReply) {
    checks.push(check({ id: "config.cost.nolink", group: "config", status: "ok", title: "Narx", message: `Havolasiz post arzon: $${X_PRICE_POST_USD.toFixed(3)} (URL'li post $${X_PRICE_POST_WITH_URL_USD.toFixed(3)}; narx sahifasi bo'yicha, UNVERIFIED)`, value: `$${X_PRICE_POST_USD.toFixed(3)}` }));
  }
  if (isGithub && latest.length > 0 && !latest.some((p) => p.url === post.url)) {
    checks.push(check({ id: "dist.github_scope", group: "config", status: "warn", title: "README ro'yxati", message: "Bu post so'nggi maqolalar ro'yxatiga kirmaydi — blok baribir so'nggi postlardan qayta yoziladi" }));
  }
  const errorCount = checks.filter((c) => c.status === "error").length;
  const warnCount = checks.filter((c) => c.status === "warn").length;
  const media = isGithub ? null : await buildMediaPreview(post, options, imageChoice, image, mediaItems);
  return { post, provider, providerId, row, account, text, defaultText, edited, imageChoice, linkMode, xThread, xThreadNumbering, options, presetKey: picked.presetKey, variantSource: picked.source, linkAttachment, image, imageUrl, media, multiMedia, threadsParts, topicTag, publishMedia, xImages, xVideo, xLinkReply, checks, errorCount, warnCount };
}

/** Joriy media sozlamasi: tanlangan elementlar, postdagi rasmlar va asosiy video xulosasi (oldindan ko'rish va MCP uchun). */
async function buildMediaPreview(post: LoadedPost, options: DistributionOptions | null, imageChoice: DistributionImageChoice, image: SocialImageResult | null, items: DistributionMediaItemPreview[]): Promise<DistributionMediaPreview> {
  const kind = options ? options.media.kind : imageChoice === "none" ? "none" : "image";
  let video: DistributionMediaPreview["video"] = null;
  if (post.mainVideo) {
    const v = post.mainVideo;
    const size = kind === "video" && v.key ? await headStored(v.key).catch(() => null) : null;
    video = { url: v.url, posterUrl: v.posterUrl, width: v.width, height: v.height, seconds: v.seconds, sizeBytes: size?.size ?? null };
  }
  const single: DistributionMediaItemPreview[] =
    kind === "image" && image && image.ok ? [{ url: image.sourceUrl, kind: image.source, width: image.width, height: image.height, sizeBytes: image.sizeBytes, error: null }] : kind === "image" && image && !image.ok ? [{ url: "", kind: "cover", width: null, height: null, sizeBytes: null, error: image.error }] : [];
  return { kind, layout: kind === "images" ? "carousel" : kind === "none" ? null : "single", items: kind === "images" || kind === "video" ? items : single, available: post.availableImages, video };
}

interface MultiMediaResult {
  checks: ChannelCheck[];
  preflight: PreflightMedia | undefined;
  items: DistributionMediaItemPreview[];
  /** Faqat X: rasm baytlari / video manbasi (yuklash uchun). */
  xImages?: ImageInput[];
  xVideo?: VideoByteSource;
}

/** Karusel elementlari: aniq `items` (postdagi rasmlar yoki saytning OG rasmi) yoki avtomatik (postdagi birinchi rasmlar). */
function carouselSources(provider: ProviderId, post: LoadedPost, o: DistributionOptions): { sources: CarouselSourceItem[]; error: string | null } {
  const og = ogImageSourceUrl(post.slug);
  const explicit = o.media.items;
  if (!explicit) return { sources: post.availableImages.slice(0, carouselBounds(provider).autoMax).map((i) => ({ url: i.url, kind: i.kind })), error: null };
  const error = validateImageSubset(explicit.map((i) => i.url).filter((u) => u !== og), post.availableImages);
  const byUrl = new Map(post.availableImages.map((i) => [i.url, i.kind] as const));
  return { sources: explicit.map((i) => ({ url: i.url, kind: i.url === og ? ("og" as const) : (byUrl.get(i.url) ?? "content") })), error };
}

/**
 * Karusel/video manbalarini tayyorlaydi (JPEG, URL) va tekshiruvlarini qaytaradi. Yuborish bu yerda emas.
 * Instagram: karusel birinchi rasm nisbatiga kesiladi, video — Reel (+ muqova). Threads: kesilmaydi, muqova yo'q, video — `{kind:"video"}`.
 */
async function prepareMultiMedia(provider: ProviderId, postId: string, post: LoadedPost, o: DistributionOptions, ctx: { forSend: boolean; cache: PlanCache | undefined }): Promise<MultiMediaResult> {
  const crop = provider === "threads" || provider === "x" ? "none" : "first";
  const bounds = carouselBounds(provider);
  const checks: ChannelCheck[] = [];
  const urlFor = async (image: SocialImageOk, placeholder: string): Promise<string> => {
    if (ctx.forSend) return ensurePublicImageUrl(postId, image);
    return (await cachedPublicImageUrl(postId, image.fingerprint)) ?? `${await publicMediaBase()}/distribution/${postId}-${placeholder}.jpg`;
  };
  if (o.media.kind === "images") {
    const { sources, error } = carouselSources(provider, post, o);
    if (error) {
      checks.push(check({ id: "dist.media", group: "media", status: "error", title: "Karusel rasmlari", message: error }));
      return { checks, preflight: undefined, items: [] };
    }
    if (sources.length < bounds.min) {
      const n = post.availableImages.length;
      checks.push(check({ id: "dist.media", group: "media", status: "error", title: "Karusel rasmlari", message: `Karusel uchun kamida ${bounds.min} ta rasm kerak (postda ${n} ta: muqova va matn ichidagi rasmlar)` }));
      return { checks, preflight: undefined, items: sources.map((s) => ({ url: s.url, kind: s.kind, width: null, height: null, sizeBytes: null, error: null })) };
    }
    const key = JSON.stringify({ crop, sources });
    let pending: Promise<PreparedMediaImage[]> | undefined;
    if (ctx.cache) {
      const map = (ctx.cache.carousel ??= new Map());
      pending = map.get(key);
      if (!pending) map.set(key, (pending = prepareCarouselImages(sources, { crop })));
    } else pending = prepareCarouselImages(sources, { crop });
    const prepared = await pending;
    const alts = new Map(post.availableImages.map((i) => [i.url, i.alt] as const));
    const items: DistributionMediaItemPreview[] = [];
    const ready: PreflightCarouselItem[] = [];
    const xImages: ImageInput[] = [];
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i]!;
      const res = prepared[i]!;
      if (!res.ok) {
        items.push({ url: src.url, kind: src.kind, width: null, height: null, sizeBytes: null, error: res.error });
        checks.push(check({ id: "dist.media.item", group: "media", status: "error", title: `Karusel ${i + 1}-rasm`, message: `Rasm tayyorlab bo'lmadi: ${res.error}` }));
        continue;
      }
      items.push({ url: src.url, kind: src.kind, width: res.width, height: res.height, sizeBytes: res.sizeBytes, error: null });
      const alt = alts.get(src.url);
      // X: rasm baytlari to'g'ridan-to'g'ri yuklanadi — ommaviy URL kerak emas (saqlashga hech narsa yozilmaydi).
      if (provider === "x") xImages.push({ bytes: res.buffer, mime: res.mime, width: res.width, height: res.height, sizeBytes: res.sizeBytes, ...(alt ? { alt: alt.slice(0, 400) } : {}) });
      ready.push({ imageUrl: provider === "x" ? src.url : await urlFor(res, String(i)), mime: res.mime, width: res.width, height: res.height, sizeBytes: res.sizeBytes, ...(alt ? { alt } : {}) });
    }
    return { checks, preflight: ready.length > 0 ? { kind: "carousel", items: ready } : undefined, items, ...(provider === "x" && xImages.length === ready.length ? { xImages } : {}) };
  }
  // Video (Instagram: Reel; Threads: video post)
  const video = post.mainVideo;
  if (!video) {
    checks.push(check({ id: "dist.media", group: "media", status: "error", title: provider === "threads" ? "Threads videosi" : provider === "x" ? "X videosi" : "Reels videosi", message: `${provider === "threads" ? "Threads video posti" : provider === "x" ? "X video posti" : "Reels"} uchun postda asosiy video kerak (post muqovasi o'rniga biriktirilgan video)` }));
    return { checks, preflight: undefined, items: [] };
  }
  let cover: PreflightCarouselItem | undefined;
  if (provider === "instagram" && video.posterUrl) {
    const posterUrl = video.posterUrl;
    let pending: Promise<PreparedMediaImage> | undefined;
    if (ctx.cache) {
      const map = (ctx.cache.reelCover ??= new Map());
      pending = map.get(posterUrl);
      if (!pending) map.set(posterUrl, (pending = prepareReelCover(posterUrl)));
    } else pending = prepareReelCover(posterUrl);
    const res = await pending;
    if (res.ok) cover = { imageUrl: await urlFor(res, "cover"), mime: res.mime, width: res.width, height: res.height, sizeBytes: res.sizeBytes };
    else checks.push(check({ id: "dist.media.cover", group: "media", status: "warn", title: "Reels muqovasi", message: `Muqova tayyorlab bo'lmadi (${res.error}) — Instagram birinchi kadrni oladi` }));
  }
  if (provider === "x") return prepareXVideo(video, checks);
  const stored = video.key ? await headStored(video.key).catch(() => null) : null;
  const sizeBytes = stored?.size ?? null;
  const items: DistributionMediaItemPreview[] = [{ url: video.url, kind: "video", width: video.width, height: video.height, sizeBytes, error: null }];
  if (provider === "threads") return { checks, preflight: { kind: "video", videoUrl: video.url, seconds: video.seconds, width: video.width, height: video.height, sizeBytes, mime: video.mime }, items };
  return {
    checks,
    preflight: { kind: "reel", videoUrl: video.url, seconds: video.seconds, width: video.width, height: video.height, sizeBytes, mime: video.mime, ...(cover ? { cover } : {}), shareToFeed: true },
    items,
  };
}

/**
 * X video: baytlar BIZDAN yuklanadi (R2'dan `Range` bilan bo'laklab o'qiladi). Kalit: yuklangan video (`key`) yoki `render` videosi uchun URL'dan.
 * Kodek: yuklangan video H.264/AAC ekani yuklash paytida tekshirilgan; `render` videosi uchun MP4 sarlavhasi o'qiladi (`probeMp4`: faqat `moov`, butun fayl emas).
 * Aniqlab bo'lmasa — ogohlantirish (xato emas).
 */
async function prepareXVideo(video: NonNullable<LoadedPost["mainVideo"]>, checks: ChannelCheck[]): Promise<MultiMediaResult> {
  const key = video.key ?? (await ownMediaKey(video.url));
  const stored = key ? await headStored(key).catch(() => null) : null;
  const items: DistributionMediaItemPreview[] = [{ url: video.url, kind: "video", width: video.width, height: video.height, sizeBytes: stored?.size ?? null, error: null }];
  if (!key || !stored || stored.size <= 0) {
    checks.push(check({ id: "dist.media", group: "media", status: "error", title: "X videosi", message: "X video yuklashi uchun fayl blogning o'z saqlashida o'qilishi kerak — video topilmadi yoki o'qib bo'lmadi" }));
    return { checks, preflight: undefined, items };
  }
  let codec: { video: string | null; audio: string | null; problem?: string } = { video: null, audio: null };
  if (video.source === "upload" && video.key) {
    codec = { video: "avc1", audio: "mp4a" }; // yuklash paytida `probeMp4` H.264/AAC ni majburlagan
  } else {
    try {
      const info = await probeMp4((offset, length) => readStoredRange(key, offset, length), stored.size);
      codec = { video: info.videoCodec, audio: info.audioCodec };
    } catch (e) {
      if (e instanceof Mp4ProbeError && (e.code === "unsupported_video_codec" || e.code === "unsupported_audio_codec")) codec = { video: null, audio: null, problem: e.message };
      // boshqa sabab: kodek aniqlanmadi — ogohlantirish (preflight)
    }
  }
  const source: VideoByteSource = { id: key, sizeBytes: stored.size, mime: "video/mp4", read: (offset, length) => readStoredRange(key, offset, length) };
  return {
    checks,
    preflight: { kind: "video", videoUrl: video.url, seconds: video.seconds, width: video.width, height: video.height, sizeBytes: stored.size, mime: video.mime, codec },
    items,
    xVideo: source,
  };
}

export async function buildPreview(postId: string, providerId: ProviderId, opts: { overrides?: PlanOverrides; live?: boolean } = {}): Promise<DistributionPreviewResponse | null> {
  const plan = await resolvePlan(postId, providerId, { overrides: opts.overrides, live: opts.live, useChoice: true });
  if (!plan) return null;
  const caps = capabilitiesDto(providerId);
  const src = imageSourcePreview(plan.post, plan.imageChoice);
  const channel = await channelFor(providerId);
  const sent = await getLatestSent(postId, providerId);
  const img = plan.image;
  const singleImage = caps.image && plan.imageChoice !== "none" && !plan.multiMedia;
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
      source: !singleImage ? "none" : img && img.ok ? img.source : src.source,
      width: img && img.ok ? img.width : null,
      height: img && img.ok ? img.height : null,
      sizeBytes: img && img.ok ? img.sizeBytes : null,
      previewUrl: singleImage ? (img && img.ok ? img.sourceUrl : src.url) : null,
      error: img && !img.ok ? img.error : null,
    },
    imageChoice: plan.imageChoice,
    linkMode: plan.linkMode,
    media: plan.media,
    options: plan.options,
    presetKey: plan.presetKey,
    variantSource: plan.variantSource,
    xThread: plan.xThread,
    xThreadNumbering: plan.xThreadNumbering,
    threadParts: plan.xThread ? splitXThread(plan.text, { numbering: plan.xThreadNumbering }).parts : null,
    threadMaxParts: plan.xThread ? X_THREAD_MAX_PARTS : null,
    ...(providerId === "x" ? { xLinkReply: plan.xLinkReply } : {}),
    ...(providerId === "threads" ? { threadsParts: plan.threadsParts, topicTag: plan.topicTag } : {}),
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
