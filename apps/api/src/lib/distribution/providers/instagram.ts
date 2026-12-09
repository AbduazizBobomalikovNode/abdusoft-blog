import { createHash } from "node:crypto";
import type { ChannelCheck } from "@blog/shared";
import { DistributionError, notSupported, type PartialRefs, type PublishStep } from "../errors.js";
import { asRecord, HostClient, str, type ProviderDeps } from "../http.js";
import { assertPublicHttpsUrl, check, fmtBytes, isPublicHttpsUrl, textCheck } from "../checks.js";
import { codePointLength, findUrls, fitParts, normalizeUzbekApostrophes, toHashtags } from "../text.js";
import { DAY_MS, getTokenStatus, type TokenPolicy } from "../token-status.js";
import { DEFAULT_POLL_SCHEDULE_MS, graphRefine, pollContainer, REEL_POLL_SCHEDULE_MS, toGraphForm, type ContainerState } from "./graph.js";
import type {
  AuthorizationUrlInput,
  ConnectedAccount,
  DistributionPost,
  DistributionProvider,
  ExchangeCodeInput,
  PreflightInput,
  PreflightMedia,
  ProviderContext,
  PublishInput,
  PublishMedia,
  PublishResult,
  RenderOptions,
} from "../types.js";

/**
 * Instagram (Instagram API with Unified Login — Facebook Login for Business). Hujjatlar 2026-11-26 da developers.facebook.com dan o'qilgan
 * (sahifalarda sana ko'rsatilmagan). Graph versiyasi: hujjat misollarida `v27.0` — BITTA sozlama (`INSTAGRAM_DEFAULT_GRAPH_VERSION`,
 * env `DISTRIBUTION_INSTAGRAM_GRAPH_VERSION`).
 *
 *  - get-started: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started
 *    (login URL parametrlari, kod -> token, `assigned_instagram_accounts`, `client_business_id`, ruxsatlar)
 *  - authentication: .../instagram-api-with-unified-login/authentication (token turi, muddat konfiguratsiyaga bog'liq, qayta ulash qoidasi)
 *  - migration: .../instagram-api-with-unified-login/migration (host `graph.facebook.com`, Instagram akkaunt id bilan so'rovlar)
 *  - Kontent chop etish: https://developers.facebook.com/documentation/instagram-platform/content-publishing (konteyner, status_code, media_publish)
 *  - Facebook Login for Business: .../facebook-login/facebook-login-for-business (BISU token "Defaults to never expire")
 *  - Qo'lda login oqimi: https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow (`state` qaytadi, bekor qilishda `error=access_denied`)
 *
 * Eski "Instagram API with Instagram Login" (`instagram.com/oauth/authorize`, `instagram_business_*`, `graph.instagram.com`) yangi ilovalarga berilmaydi.
 */

export const INSTAGRAM_DIALOG_URL = "https://www.facebook.com/dialog/oauth";
export const INSTAGRAM_GRAPH_HOST = "graph.facebook.com";
export const INSTAGRAM_GRAPH_BASE = `https://${INSTAGRAM_GRAPH_HOST}`;
/** Graph versiyasining yagona standart qiymati (env: `DISTRIBUTION_INSTAGRAM_GRAPH_VERSION`). */
export const INSTAGRAM_DEFAULT_GRAPH_VERSION = "v27.0";
export const INSTAGRAM_HOSTS = [INSTAGRAM_GRAPH_HOST] as const;

/** Ruxsatlar KONFIGURATSIYA ichida (login URL'da `scope` YO'Q). Majburiy: basic + manage_messages; chop etish uchun content_publish. */
export const INSTAGRAM_SCOPES = ["instagram_basic", "instagram_manage_messages", "instagram_content_publish"] as const;
export const INSTAGRAM_REASON = {
  noAccount: "no_instagram_account",
  configInvalid: "config_invalid",
  accountLookupFailed: "account_lookup_failed",
  multipleAccounts: "multiple_instagram_accounts",
} as const;

/** Meta id'lari URL yo'liga qo'yiladi: faqat raqamlar, chegaralangan uzunlik (yo'l/so'rov belgilari kirib kelmasin). */
export const GRAPH_ID_RE = /^\d{1,32}$/;
/** Konteyner/child'lar Meta'da 24 soat saqlanadi; shundan biroz oldin ularga ishonmaymiz. */
const RESUME_MAX_AGE_MS = 23 * 60 * 60 * 1000;

/** Chop etiladigan kontent barmoq izi: media turi + tartibli URL'lar + alt + yakuniy caption + (Reel) muqova/share_to_feed. */
export function contentKeyOf(input: PublishInput): string {
  const m = input.media;
  const material =
    m?.kind === "carousel"
      ? { k: "carousel", items: m.items.map((i) => [i.imageUrl, i.alt ?? ""]), text: input.text }
      : m?.kind === "reel"
        ? { k: "reel", video: m.videoUrl, cover: m.coverUrl ?? null, feed: m.shareToFeed, text: input.text }
        : { k: "image", url: input.imageUrl ?? null, alt: input.image?.alt ?? "", text: input.text };
  return createHash("sha256").update(JSON.stringify(material)).digest("hex").slice(0, 32);
}

function resumeIsUsable(resume: PartialRefs, key: string, now: Date): boolean {
  if (resume.contentKey !== key) return false; // kalitsiz (eski) yozuv ham tashlanadi: eski kontent chiqib ketishidan xavfsizroq
  const born = Date.parse(resume.containerCreatedAt ?? resume.childrenCreatedAt ?? "");
  return !(Number.isFinite(born) && now.getTime() - born > RESUME_MAX_AGE_MS);
}

export const isGraphId = (v: unknown): v is string => typeof v === "string" && GRAPH_ID_RE.test(v);
/** Caption <= 2200 belgi, <= 20 @mention (media reference). Sanash birligi UNVERIFIED -> code point. */
export const INSTAGRAM_CAPTION_MAX = 2200;
/**
 * Hashtag chegarasi 5 (hujjatdagi 30 emas): 2026-12-08 da telefonda kuzatilgan — captionda 5 tadan ortiq hashtag bo'lsa ortiqchalarining
 * `#` belgisi yo'qoladi (havolaga aylanmaydi). Standart ham 5; preflight 5 dan ortig'ini xato deb ko'rsatadi.
 */
export const INSTAGRAM_HASHTAG_MAX = 5;
/** Rasm: faqat JPEG, <= 8 MB, nisbat 4:5 .. 1.91:1, kenglik 320..1440 px (tashqarisi masshtablanadi), sRGB. */
export const INSTAGRAM_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const INSTAGRAM_ASPECT_MIN = 4 / 5;
export const INSTAGRAM_ASPECT_MAX = 1.91;
export const INSTAGRAM_WIDTH_MIN = 320;
export const INSTAGRAM_WIDTH_MAX = 1440;
/** Karusel: 2..20 element (Meta: API orqali 20 tagacha). */
export const INSTAGRAM_CAROUSEL_MIN = 2;
export const INSTAGRAM_CAROUSEL_MAX = 20;
/** Reel: 3 s .. 15 daq, <= 300 MB, kenglik <= 1920 px, tavsiya etilgan nisbat 9:16 (faqat ogohlantirish). */
export const INSTAGRAM_REEL_MIN_SECONDS = 3;
export const INSTAGRAM_REEL_MAX_SECONDS = 15 * 60;
export const INSTAGRAM_REEL_MAX_BYTES = 300 * 1024 * 1024;
export const INSTAGRAM_REEL_WIDTH_MAX = 1920;
const REEL_ASPECT = 9 / 16;
/** Reel kuzatuvi: konteyner yaratilgandan keyin shuncha vaqt ichida tayyor bo'lmasa — runner `failed` qiladi (qarang runner.ts). */
export const INSTAGRAM_CONTAINER_DEADLINE_MS = 30 * 60_000;
/** 100 API-post / 24 soat (content-publishing); karusel bo'limida 50 deyiladi — hujjatda ziddiyat (UNVERIFIED). */
export const INSTAGRAM_POSTS_PER_DAY = 100;

export function instagramUrl(path: string, query?: Record<string, string>, version: string = INSTAGRAM_DEFAULT_GRAPH_VERSION): string {
  const u = new URL(`${INSTAGRAM_GRAPH_BASE}/${version}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, v);
  return u.toString();
}

export function buildInstagramContainerParams(input: { imageUrl: string; caption: string; alt?: string; accessToken: string }): Record<string, string> {
  return { image_url: input.imageUrl, caption: input.caption, ...(input.alt ? { alt_text: input.alt.slice(0, 1000) } : {}), access_token: input.accessToken };
}

function renderText(post: DistributionPost, opts: RenderOptions = {}): string {
  const title = normalizeUzbekApostrophes(post.title.trim());
  const excerpt = post.excerpt ? normalizeUzbekApostrophes(post.excerpt.trim()) : "";
  const tags = toHashtags(post.tags, Math.min(opts.maxHashtags ?? INSTAGRAM_HASHTAG_MAX, INSTAGRAM_HASHTAG_MAX)).join(" ");
  return fitParts(
    {
      title,
      optional: [{ key: "excerpt", text: excerpt }, { key: "tags", text: tags }],
      // URL standart qo'shilmaydi: Instagram captionida havola bosilmaydi (hujjat tasdig'i yo'q — UNVERIFIED, lekin amalda shunday).
      required: opts.includeUrl ? post.url : undefined,
    },
    INSTAGRAM_CAPTION_MAX,
    codePointLength,
  );
}

export interface InstagramOptions {
  pollScheduleMs?: readonly number[];
  /** Reel (va karusel ota konteyneri) uchun qisqa kutish; tayyor bo'lmasa `processing` qaytadi. Standart [5 s, 30 s, 60 s]. */
  reelPollScheduleMs?: readonly number[];
  /** Graph versiyasi (standart `v27.0`). Shakli `v<son>.<son>`; noto'g'ri bo'lsa standart ishlatiladi. */
  graphVersion?: string;
  /** Kod almashtirishda `redirect_uri` yuboriladimi. Standart true (qo'lda login hujjati: majburiy; Unified Login hujjati: ro'yxatda yo'q). */
  exchangeRedirectUri?: boolean;
}

/** Unified Login tizim foydalanuvchisi tokeni: muddat konfiguratsiyaga bog'liq; javobda `expires_in` bo'lmasa — tugamaydi (null). */
export const INSTAGRAM_TOKEN_POLICY: TokenPolicy = {
  refresh: "none",
  warnBeforeMs: 7 * DAY_MS,
  remindBeforeMs: 10 * DAY_MS,
  refreshLeadMs: 0,
  nonExpiringWhenNoExpiry: true,
};

const GRAPH_VERSION_RE = /^v\d{1,3}\.\d{1,2}$/;

/** Karusel/Reel preflight tekshiruvlari (tarmoqsiz). Reel hajmi `sizeBytes` (storage HEAD) bo'yicha, `null` bo'lsa ogohlantirish. */
function mediaChecks(media: PreflightMedia): ChannelCheck[] {
  const out: ChannelCheck[] = [];
  const list = (idx: number[]) => idx.map((i) => i + 1).join(", ");
  const imageChecks = (items: readonly { imageUrl: string; mime: string; width: number; height: number; sizeBytes: number }[], what: string, prefix: string) => {
    const badUrl = items.flatMap((it, i) => (isPublicHttpsUrl(it.imageUrl) ? [] : [i]));
    out.push(check({ id: `${prefix}.url`, group: "media", status: badUrl.length ? "error" : "ok", title: `${what} URL`, message: badUrl.length ? `${what}: ommaviy https URL emas (${list(badUrl)})` : "Ommaviy https URL" }));
    const badMime = items.flatMap((it, i) => (it.mime === "image/jpeg" ? [] : [i]));
    out.push(check({ id: `${prefix}.format`, group: "media", status: badMime.length ? "error" : "ok", title: `${what} formati`, message: badMime.length ? `${what}: faqat JPEG qabul qilinadi (${list(badMime)})` : "JPEG", limit: "image/jpeg" }));
    const big = items.flatMap((it, i) => (it.sizeBytes <= INSTAGRAM_IMAGE_MAX_BYTES ? [] : [i]));
    out.push(check({ id: `${prefix}.size`, group: "media", status: big.length ? "error" : "ok", title: `${what} hajmi`, message: big.length ? `${what}: 8 MB dan katta (${list(big)}) — siqing` : "Mos", limit: "8 MB" }));
    const badRatio = items.flatMap((it, i) => {
      const r = it.width / Math.max(1, it.height);
      return r >= INSTAGRAM_ASPECT_MIN - 1e-9 && r <= INSTAGRAM_ASPECT_MAX + 1e-9 ? [] : [i];
    });
    out.push(check({ id: `${prefix}.aspect`, group: "media", status: badRatio.length ? "error" : "ok", title: `${what} nisbati`, message: badRatio.length ? `${what}: nisbat 4:5 dan 1.91:1 gacha bo'lishi kerak (${list(badRatio)})` : "Mos", limit: "0.80 – 1.91" }));
  };
  if (media.kind === "carousel") {
    const n = media.items.length;
    const okCount = n >= INSTAGRAM_CAROUSEL_MIN && n <= INSTAGRAM_CAROUSEL_MAX;
    out.push(check({ id: "media.count", group: "media", status: okCount ? "ok" : "error", title: "Karusel elementlari", message: okCount ? "Mos" : `Karusel ${INSTAGRAM_CAROUSEL_MIN}–${INSTAGRAM_CAROUSEL_MAX} ta rasmdan iborat bo'lishi kerak`, value: String(n), limit: `${INSTAGRAM_CAROUSEL_MIN}–${INSTAGRAM_CAROUSEL_MAX}` }));
    imageChecks(media.items, "Karusel rasmi", "media.item");
    return out;
  }
  const urlOk = isPublicHttpsUrl(media.videoUrl);
  out.push(check({ id: "media.url", group: "media", status: urlOk ? "ok" : "error", title: "Video URL", message: urlOk ? "Ommaviy https URL" : "Video URL ommaviy https bo'lishi shart (Instagram videoni o'zi yuklab oladi)", value: media.videoUrl }));
  out.push(check({ id: "media.format", group: "media", status: media.mime === "video/mp4" ? "ok" : "error", title: "Video formati", message: media.mime === "video/mp4" ? "MP4" : "Reels uchun video MP4 (video/mp4) bo'lishi kerak", value: media.mime, limit: "video/mp4" }));
  const durOk = media.seconds >= INSTAGRAM_REEL_MIN_SECONDS && media.seconds <= INSTAGRAM_REEL_MAX_SECONDS;
  out.push(check({ id: "media.duration", group: "media", status: durOk ? "ok" : "error", title: "Davomiylik", message: durOk ? "Mos" : "Reels davomiyligi 3 soniyadan 15 daqiqagacha bo'lishi kerak", value: `${media.seconds} s`, limit: "3 s – 15 daq" }));
  if (media.sizeBytes === null) out.push(check({ id: "media.size", group: "media", status: "warn", title: "Video hajmi", message: "Video hajmi aniqlanmadi — 300 MB chegarasi tekshirilmadi", limit: "300 MB" }));
  else out.push(check({ id: "media.size", group: "media", status: media.sizeBytes <= INSTAGRAM_REEL_MAX_BYTES ? "ok" : "error", title: "Video hajmi", message: media.sizeBytes <= INSTAGRAM_REEL_MAX_BYTES ? "Mos" : "Video 300 MB dan katta", value: fmtBytes(media.sizeBytes), limit: "300 MB" }));
  const wOk = media.width <= INSTAGRAM_REEL_WIDTH_MAX;
  out.push(check({ id: "media.width", group: "media", status: wOk ? "ok" : "warn", title: "Kenglik", message: wOk ? "Mos" : "Kenglik 1920 px dan katta — Instagram o'zi kichraytiradi yoki rad etishi mumkin", value: `${media.width} px`, limit: "1920 px" }));
  const ratio = media.width / Math.max(1, media.height);
  const vertical = Math.abs(ratio - REEL_ASPECT) <= 0.02;
  out.push(check({ id: "media.aspect", group: "media", status: vertical ? "ok" : "warn", title: "Nisbat", message: vertical ? "9:16" : "Reels uchun 9:16 tavsiya etiladi — video o'z nisbatida yuboriladi", value: `${ratio.toFixed(2)}:1`, limit: "9:16" }));
  if (media.cover) imageChecks([media.cover], "Reel muqovasi", "media.cover");
  return out;
}

export function createInstagramProvider(options: InstagramOptions = {}): DistributionProvider {
  const schedule = options.pollScheduleMs ?? DEFAULT_POLL_SCHEDULE_MS;
  const reelSchedule = options.reelPollScheduleMs ?? REEL_POLL_SCHEDULE_MS;
  const version = options.graphVersion && GRAPH_VERSION_RE.test(options.graphVersion) ? options.graphVersion : INSTAGRAM_DEFAULT_GRAPH_VERSION;
  const sendRedirectUri = options.exchangeRedirectUri ?? true;
  const graphUrl = (path: string, query?: Record<string, string>) => instagramUrl(path, query, version);
  const nowOf = (deps: ProviderDeps) => deps.now?.() ?? new Date();

  async function getJson(http: HostClient, deps: ProviderDeps, target: string) {
    const res = await http.request({ method: "GET", url: target, mode: "read" });
    if (res.status < 200 || res.status >= 300) throw http.fail(res, "read", graphRefine(deps, "Instagram"));
    return asRecord(res.json);
  }

  /** Meta xabari konfiguratsiyaga ishora qilsa (noto'g'ri/o'chirilgan `config_id`) — alohida sabab kodi. Matn bo'yicha taxmin: UNVERIFIED. */
  function withConfigReason(e: DistributionError): DistributionError {
    return /config/i.test(`${e.platformMessage ?? ""}`) ? new DistributionError({ kind: e.kind, message: e.message, status: e.status, platformMessage: e.platformMessage, reason: INSTAGRAM_REASON.configInvalid }) : e;
  }

  interface Run {
    deps: ProviderDeps;
    account: ConnectedAccount;
    token: string;
    http: HostClient;
    ref: ReturnType<typeof graphRefine>;
    input: PublishInput;
    resumeId: string | undefined;
    /** Joriy kontent barmoq izi va (mos kelsa) saqlangan resume. */
    key: string;
    resume: PartialRefs | undefined;
  }
  const form = { "Content-Type": "application/x-www-form-urlencoded" };

  /** Konteyner (child yoki ota) yaratadi; id'si faqat raqamlar bo'lsa qaytadi. Xato: `step` bilan, `partial` bilan. */
  async function createContainer(run: Run, params: Record<string, string>, step: PublishStep, partial?: PartialRefs): Promise<string> {
    const created = await run.http.request({ method: "POST", url: graphUrl(`${run.account.externalId}/media`), headers: form, body: toGraphForm({ ...params, access_token: run.token }), mode: "safe_write" });
    if (created.status < 200 || created.status >= 300) throw run.http.fail(created, "safe_write", run.ref).with({ step, ...(partial ? { partial } : {}) });
    const rawId = asRecord(created.json).id;
    if (rawId === undefined || rawId === null || rawId === "") throw new DistributionError({ kind: "validation_rejected", step, ...(partial ? { partial } : {}), message: "Instagram konteyner id qaytarmadi" });
    // Konteyner YARATILGAN bo'lishi mumkin, lekin id'si yaroqsiz — keyingi so'rovlar yo'liga qo'yilmaydi.
    if (!isGraphId(rawId)) throw new DistributionError({ kind: "validation_rejected", step, ...(partial ? { partial } : {}), message: "Instagram konteyner id'si noto'g'ri shaklda (faqat raqamlar kutilgan) — keyingi so'rov yuborilmadi" });
    return rawId;
  }

  /**
   * Karusel/Reel konteyneri holati. FINISHED -> tayyor; IN_PROGRESS -> kutilmoqda; ERROR/EXPIRED -> `failed` (qayta urinish YANGI konteyner
   * yaratadi: bo'sh `partial` saqlangan eski id'ni o'chiradi; EXPIRED'da childIds ham — ular ham eskirgan); PUBLISHED (biz chop etmagan
   * bo'lsak) -> `outcome_unknown`.
   */
  async function waitReady(run: Run, containerId: string, partial: PartialRefs, sched: readonly number[]): Promise<void> {
    // Har yo'lda (resume ham) kutish boshida bosqich yoziladi: kutish paytida qayta ishga tushish `poll` sifatida tiklanadi.
    await run.input.onProgress?.("poll", partial);
    const state = await pollContainer(
      run.deps,
      async (): Promise<ContainerState> => {
        const j = await getJson(run.http, run.deps, graphUrl(containerId, { fields: "status_code,status", access_token: run.token }));
        const code = str(j.status_code);
        if (code === "FINISHED") return "ready";
        const detail = str(j.status);
        if (code === "ERROR") {
          // ERROR: konteyner ham, child'lar ham yaroqsiz (qayta urinish hammasini YANGIDAN yaratadi) — bo'sh partial.
          throw new DistributionError({ kind: "validation_rejected", step: "poll", partial: {}, platformMessage: detail, message: `Instagram konteyner holati: ERROR${detail ? ` (${detail})` : ""}` });
        }
        if (code === "EXPIRED") throw new DistributionError({ kind: "validation_rejected", step: "poll", partial: {}, message: "Instagram konteyneri eskirgan (EXPIRED, 24 soat) — qayta urinish yangi konteyner yaratadi" });
        if (code === "PUBLISHED") throw new DistributionError({ kind: "outcome_unknown", step: "poll", partial, message: "Instagram konteyneri allaqachon chop etilgan — qayta urinmang, profilni tekshiring" });
        return "pending";
      },
      sched,
    ).catch((e: unknown) => {
      if (e instanceof DistributionError) throw e.partial !== undefined ? e : e.with({ step: "poll", partial });
      throw e;
    });
    if (state !== "ready") throw new DistributionError({ kind: "processing", step: "poll", partial, message: "Instagram konteyneri hali tayyorlanmoqda (IN_PROGRESS) — keyinroq shu konteynerdan davom etiladi" });
  }

  /** `media_publish` + permalink. `onProgress('publish')` so'rovdan OLDIN: shundan keyingi uzilish "tekshirish kerak" bo'ladi. */
  async function finalize(run: Run, containerId: string, partial: PartialRefs): Promise<PublishResult> {
    await run.input.onProgress?.("publish", partial);
    try {
      const pub = await run.http.request({ method: "POST", url: graphUrl(`${run.account.externalId}/media_publish`), headers: form, body: toGraphForm({ creation_id: containerId, access_token: run.token }), mode: "create" });
      if (pub.status < 200 || pub.status >= 300) throw run.http.fail(pub, "create", run.ref);
      const id = str(asRecord(pub.json).id);
      if (!id) throw new DistributionError({ kind: "outcome_unknown", status: pub.status, message: "Instagram post id qaytarmadi — qayta urinmang, profilni tekshiring" });
      // Post YARATILGAN (media_publish 2xx), id yaroqsiz: yo'lga qo'ymaymiz va `outcome_unknown` (qayta urinmaslik: dublikat xavfi).
      if (!isGraphId(id)) throw new DistributionError({ kind: "outcome_unknown", status: pub.status, message: "Instagram post id'si noto'g'ri shaklda — post chiqqan bo'lishi mumkin, qayta urinmang, profilni tekshiring" });
      let url: string | null = null;
      try {
        const j = await getJson(run.http, run.deps, graphUrl(id, { fields: "permalink", access_token: run.token }));
        url = str(j.permalink) ?? null; // UNVERIFIED maydon
      } catch {
        url = null;
      }
      return { externalId: id, url };
    } catch (e) {
      throw e instanceof DistributionError ? e.with({ step: "publish", partial }) : e;
    }
  }

  async function publishSingle(run: Run): Promise<PublishResult> {
    const { input, resumeId, deps, http, token } = run;
    if (!input.imageUrl && !resumeId) throw new DistributionError({ kind: "validation_rejected", message: "Instagram uchun ommaviy rasm URL kerak" });
    const imageUrl = input.imageUrl ? assertPublicHttpsUrl(input.imageUrl, "Rasm URL") : undefined;
    let containerId = resumeId;
    let createdAt = run.resume?.containerCreatedAt;
    if (!containerId) {
      createdAt = nowOf(deps).toISOString();
      containerId = await createContainer(run, buildInstagramContainerParams({ imageUrl: imageUrl as string, caption: input.text, alt: input.image?.alt, accessToken: token }), "container");
    }
    const partial: PartialRefs = { containerId, ...(createdAt ? { containerCreatedAt: createdAt } : {}), contentKey: run.key };
    await input.onProgress?.("container", partial);
    const cid = containerId;
    const state = await pollContainer(
      deps,
      async (): Promise<ContainerState> => {
        const j = await getJson(http, deps, graphUrl(cid, { fields: "status_code", access_token: token }));
        const code = str(j.status_code);
        if (code === "FINISHED") return "ready";
        // ERROR/EXPIRED: konteyner yaroqsiz — bo'sh partial saqlangan id'ni o'chiradi (qayta urinish yangisini yaratadi).
        if (code === "ERROR" || code === "EXPIRED") throw new DistributionError({ kind: "validation_rejected", partial: {}, message: `Instagram konteyner holati: ${code}` });
        if (code === "PUBLISHED") throw new DistributionError({ kind: "outcome_unknown", message: "Instagram konteyneri allaqachon chop etilgan — qayta urinmang" });
        return "pending";
      },
      schedule,
    ).catch((e: unknown) => {
      throw e instanceof DistributionError ? e.with({ step: "poll", ...(e.partial === undefined ? { partial } : {}) }) : e;
    });
    if (state !== "ready") throw new DistributionError({ kind: "transient", step: "poll", partial, message: `Instagram konteyneri tayyor bo'lmadi (kutish tugadi); resume.containerId=${containerId} bilan davom eting` });
    return finalize(run, containerId, partial);
  }

  async function publishCarousel(run: Run, items: readonly { imageUrl: string; alt?: string }[]): Promise<PublishResult> {
    const { input, resumeId, resume, key } = run;
    const childIds: string[] = [];
    for (const id of resume?.childIds ?? []) {
      if (!isGraphId(id)) throw new DistributionError({ kind: "validation_rejected", step: "children", message: "Instagram child id'si noto'g'ri shaklda — so'rov yuborilmadi" });
      childIds.push(id);
    }
    let containerId = resumeId;
    let createdAt = resume?.containerCreatedAt;
    let childrenAt = resume?.childrenCreatedAt;
    if (!containerId) {
      if (items.length < INSTAGRAM_CAROUSEL_MIN || items.length > INSTAGRAM_CAROUSEL_MAX) throw new DistributionError({ kind: "validation_rejected", step: "children", message: `Instagram karuseli ${INSTAGRAM_CAROUSEL_MIN}–${INSTAGRAM_CAROUSEL_MAX} ta elementdan iborat bo'lishi kerak` });
      const urls = items.map((it, i) => assertPublicHttpsUrl(it.imageUrl, `Karusel ${i + 1}-rasm URL`));
      const refs = (ids: string[]): PartialRefs => (ids.length === 0 ? {} : { childIds: ids, ...(childrenAt ? { childrenCreatedAt: childrenAt } : {}), contentKey: key });
      // Faqat yaratilmagan elementlar uchun child: avvalgi urinishda yaratilganlar (childIds) qayta ishlatiladi.
      for (let i = childIds.length; i < items.length; i++) {
        const alt = items[i]!.alt;
        const params: Record<string, string> = { image_url: urls[i]!, is_carousel_item: "true", ...(alt ? { alt_text: alt.slice(0, 1000) } : {}) };
        childIds[i] = await createContainer(run, params, "children", refs([...childIds]));
        childrenAt ??= nowOf(run.deps).toISOString();
        await input.onProgress?.("children", refs([...childIds]));
      }
      const kids = childIds.slice(0, items.length);
      createdAt = nowOf(run.deps).toISOString();
      try {
        containerId = await createContainer(run, { media_type: "CAROUSEL", children: kids.join(","), caption: input.text }, "container", refs(kids));
      } catch (e) {
        // 4xx: Meta bu child'lar bilan ota konteynerni rad etdi — ularni saqlash karuselni abadiy tiqilib qoldiradi (24 soatdan keyin eskiradi): bo'sh partial.
        if (e instanceof DistributionError && e.status !== undefined && e.status >= 400 && e.status < 500 && e.kind !== "rate_limited" && e.kind !== "auth_expired") throw e.with({ partial: {} });
        throw e;
      }
      const partial: PartialRefs = { ...refs(kids), containerId, containerCreatedAt: createdAt };
      await input.onProgress?.("container", partial);
    }
    const partial: PartialRefs = {
      ...(childIds.length ? { childIds: childIds.slice(0, items.length || childIds.length) } : {}),
      containerId,
      ...(createdAt ? { containerCreatedAt: createdAt } : {}),
      ...(childrenAt ? { childrenCreatedAt: childrenAt } : {}),
      contentKey: key,
    };
    await waitReady(run, containerId, partial, schedule);
    return finalize(run, containerId, partial);
  }

  async function publishReel(run: Run, media: Extract<PublishMedia, { kind: "reel" }>): Promise<PublishResult> {
    const { input, resumeId, resume, key } = run;
    let containerId = resumeId;
    let createdAt = resume?.containerCreatedAt;
    if (!containerId) {
      const videoUrl = assertPublicHttpsUrl(media.videoUrl, "Video URL");
      const coverUrl = media.coverUrl ? assertPublicHttpsUrl(media.coverUrl, "Muqova URL") : undefined;
      createdAt = run.deps.now?.().toISOString() ?? new Date().toISOString();
      containerId = await createContainer(run, { media_type: "REELS", video_url: videoUrl, caption: input.text, share_to_feed: "true", ...(coverUrl ? { cover_url: coverUrl } : {}) }, "container");
      await input.onProgress?.("container", { containerId, containerCreatedAt: createdAt, contentKey: key });
    }
    const partial: PartialRefs = { containerId, ...(createdAt ? { containerCreatedAt: createdAt } : {}), contentKey: key };
    await waitReady(run, containerId, partial, reelSchedule);
    return finalize(run, containerId, partial);
  }

  const provider: DistributionProvider = {
    id: "instagram",
    capabilities: { text: true, link: false, image: true, edit: false, delete: false, nativeScheduling: false, notes: { delete: "Instagram Graph API postni o'chirishni qo'llamaydi (hujjatda o'chirish yo'q — UNVERIFIED)", edit: "Postni tahrirlash API'da yo'q" } },
    limits: { textMax: INSTAGRAM_CAPTION_MAX, textUnit: "characters", imageMaxBytes: INSTAGRAM_IMAGE_MAX_BYTES, imageMimes: ["image/jpeg"] },
    tokenPolicy: INSTAGRAM_TOKEN_POLICY,
    auth: {
      kind: "oauth_code",
      scopes: INSTAGRAM_SCOPES,
      buildAuthorizationUrl({ creds, state }: AuthorizationUrlInput): string {
        if (!creds.configId) throw new DistributionError({ kind: "validation_rejected", message: "Instagram: Config ID kiritilmagan", reason: INSTAGRAM_REASON.configInvalid });
        const u = new URL(INSTAGRAM_DIALOG_URL);
        u.searchParams.set("client_id", creds.clientId);
        u.searchParams.set("config_id", creds.configId);
        u.searchParams.set("redirect_uri", creds.redirectUri);
        u.searchParams.set("response_type", "code");
        // `scope` YO'Q: ruxsatlar konfiguratsiyada. `state` — o'z CSRF himoyamiz (Facebook uni o'zgarishsiz qaytaradi).
        u.searchParams.set("state", state);
        return u.toString();
      },
      async exchangeCode(deps: ProviderDeps, { creds, code }: ExchangeCodeInput): Promise<ConnectedAccount> {
        const now = nowOf(deps);
        const secrets = [creds.clientSecret ?? "", code];
        const http = new HostClient(deps, INSTAGRAM_HOSTS, secrets);
        const res = await http.request({
          method: "GET",
          url: graphUrl("oauth/access_token", {
            client_id: creds.clientId,
            client_secret: creds.clientSecret ?? "",
            code,
            ...(sendRedirectUri ? { redirect_uri: creds.redirectUri } : {}),
          }),
          mode: "safe_write",
        });
        if (res.status < 200 || res.status >= 300) throw withConfigReason(http.fail(res, "safe_write", graphRefine(deps, "Instagram")));
        const tj = asRecord(res.json);
        const token = str(tj.access_token);
        if (!token) throw new DistributionError({ kind: "validation_rejected", message: "Instagram access_token qaytarmadi" });
        // `expires_in` bo'lmasa token tugamaydi (null) — hujjat: "Never" (standart konfiguratsiya); bor bo'lsa muddat saqlanadi.
        const expiresIn = typeof tj.expires_in === "number" && tj.expires_in > 0 ? tj.expires_in : null;
        const http2 = new HostClient(deps, INSTAGRAM_HOSTS, [...secrets, token]);
        let list: Record<string, unknown>;
        try {
          list = await getJson(http2, deps, graphUrl("me/assigned_instagram_accounts", { fields: "id,username", access_token: token }));
        } catch (e) {
          throw e instanceof DistributionError ? new DistributionError({ kind: e.kind, message: e.message, status: e.status, platformMessage: e.platformMessage, reason: INSTAGRAM_REASON.accountLookupFailed }) : e;
        }
        const accounts = (Array.isArray(list.data) ? list.data : []).map(asRecord).filter((a) => a.id !== undefined && a.id !== null && a.id !== "");
        const first = accounts[0];
        if (!first) throw new DistributionError({ kind: "validation_rejected", message: "Instagram: tizim foydalanuvchisiga biriktirilgan Instagram akkaunt topilmadi", reason: INSTAGRAM_REASON.noAccount });
        // Bir nechta akkaunt: jim birinchisini olmaymiz — ulanish rad etiladi (foydalanuvchi nomlari faqat xavfsiz xabarda/auditda).
        if (accounts.length > 1) {
          const names = accounts.slice(0, 5).map((a) => `@${str(a.username) ?? "?"}`).join(", ");
          throw new DistributionError({ kind: "validation_rejected", message: `Instagram: konfiguratsiya bir nechta akkauntga ruxsat beradi (${names}) — bittasini tanlang`, reason: INSTAGRAM_REASON.multipleAccounts });
        }
        if (!isGraphId(first.id)) throw new DistributionError({ kind: "validation_rejected", message: "Instagram akkaunt id'si noto'g'ri shaklda (faqat raqamlar kutilgan) — so'rov yuborilmadi", reason: INSTAGRAM_REASON.accountLookupFailed });
        const id = first.id;
        // client_business_id: token boshqaruvi API'si uchun kerak; chop etish unga bog'liq emas -> olinmasa ulanish to'xtamaydi.
        let clientBusinessId: string | undefined;
        try {
          clientBusinessId = str((await getJson(http2, deps, graphUrl("me", { fields: "client_business_id", access_token: token }))).client_business_id);
        } catch {
          clientBusinessId = undefined;
        }
        const username = str(first.username);
        return {
          provider: "instagram",
          externalId: id,
          displayName: username ?? id,
          username,
          accessToken: token,
          refreshToken: null,
          accessTokenExpiresAt: expiresIn === null ? null : new Date(now.getTime() + expiresIn * 1000),
          refreshTokenExpiresAt: null,
          scopes: [...INSTAGRAM_SCOPES],
          issuedAt: now,
          connectedAt: now,
          meta: { ...(clientBusinessId ? { clientBusinessId } : {}) },
        };
      },
    },

    tokenStatus: (account, now) => getTokenStatus(account, INSTAGRAM_TOKEN_POLICY, now),
    renderDefaultText: renderText,
    measureText: codePointLength,

    preflight(input: PreflightInput): ChannelCheck[] {
      const text = input.text ?? renderText(input.post);
      const out: ChannelCheck[] = [textCheck({ text, used: codePointLength(text), limit: INSTAGRAM_CAPTION_MAX, unitLabel: "belgi" })];
      const tagCount = (text.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length;
      out.push(check({ id: "text.hashtags", group: "text", status: tagCount > INSTAGRAM_HASHTAG_MAX ? "error" : "ok", title: "Hashtag'lar", message: tagCount > INSTAGRAM_HASHTAG_MAX ? `${INSTAGRAM_HASHTAG_MAX} tadan ortiq hashtag — kamaytiring (ortiqchalarining # belgisi Instagram'da yo'qoladi)` : "Mos", value: String(tagCount), limit: String(INSTAGRAM_HASHTAG_MAX) }));
      const hasUrl = findUrls(text).length > 0;
      out.push(
        check({
          id: "text.links",
          group: "text",
          status: hasUrl ? "warn" : "ok",
          title: "Havola",
          message: hasUrl
            ? "Instagram captionida havolalar bosilmaydi — foydalanuvchi uni nusxalashi yoki profil havolasidan o'tishi kerak"
            : "Instagram captionida havolalar bosilmaydi; havola profil (bio) orqali beriladi",
        }),
      );
      if (input.media) {
        out.push(...mediaChecks(input.media));
        return out;
      }
      if (!input.imageUrl && !input.image) {
        out.push(check({ id: "media.required", group: "media", status: "error", title: "Rasm", message: "Instagram posti uchun rasm majburiy", imageUrl: null }));
      }
      if (!input.imageUrl) {
        out.push(check({ id: "media.url", group: "media", status: "error", title: "Rasm URL", message: "Instagram rasmni o'zi yuklab oladi — rasm OMMAVIY https URL'da bo'lishi shart (JPEG)" }));
      } else if (!isPublicHttpsUrl(input.imageUrl)) {
        out.push(check({ id: "media.url", group: "media", status: "error", title: "Rasm URL", message: "Rasm URL ommaviy https bo'lishi shart (localhost, ichki tarmoq va http mumkin emas)", value: input.imageUrl, imageUrl: input.imageUrl }));
      } else {
        out.push(check({ id: "media.url", group: "media", status: "ok", title: "Rasm URL", message: "Ommaviy https URL", value: input.imageUrl, imageUrl: input.imageUrl }));
      }
      if (input.image) {
        const img = input.image;
        out.push(check({ id: "media.format", group: "media", status: img.mime === "image/jpeg" ? "ok" : "error", title: "Rasm formati", message: img.mime === "image/jpeg" ? "JPEG" : "Instagram faqat JPEG qabul qiladi — rasmni JPEG'ga o'tkazing (bu yerda konvertatsiya yo'q)", value: img.mime, limit: "image/jpeg" }));
        out.push(check({ id: "media.size", group: "media", status: img.sizeBytes <= INSTAGRAM_IMAGE_MAX_BYTES ? "ok" : "error", title: "Fayl hajmi", message: img.sizeBytes <= INSTAGRAM_IMAGE_MAX_BYTES ? "Mos" : "Rasm 8 MB dan katta — siqing", value: fmtBytes(img.sizeBytes), limit: "8 MB" }));
        const ratio = img.width / Math.max(1, img.height);
        const okRatio = ratio >= INSTAGRAM_ASPECT_MIN - 1e-9 && ratio <= INSTAGRAM_ASPECT_MAX + 1e-9;
        out.push(check({ id: "media.aspect", group: "media", status: okRatio ? "ok" : "error", title: "Nisbat", message: okRatio ? "Mos" : "Nisbat 4:5 dan 1.91:1 gacha bo'lishi kerak — qirqing", value: `${ratio.toFixed(2)}:1`, limit: "0.80 – 1.91" }));
        const okW = img.width >= INSTAGRAM_WIDTH_MIN && img.width <= INSTAGRAM_WIDTH_MAX;
        out.push(check({ id: "media.width", group: "media", status: okW ? "ok" : "warn", title: "Kenglik", message: okW ? "Mos" : "Kenglik 320–1440 px dan tashqarida — Instagram o'zi masshtablaydi", value: `${img.width} px`, limit: "320–1440 px" }));
      }
      return out;
    },

    async publish(ctx: ProviderContext, input: PublishInput): Promise<PublishResult> {
      const { deps, account } = ctx;
      const token = account.accessToken;
      assertPublicHttpsUrl(input.post.url, "Maqola havolasi");
      const key = contentKeyOf(input);
      let resume = input.resume;
      if (resume && (resume.containerId || resume.childIds?.length) && !resumeIsUsable(resume, key, nowOf(deps))) {
        // Saqlangan konteyner/child'lar boshqa (yoki noma'lum) kontent uchun yoki eskirgan: ishlatilmaydi. Instagram'da o'chirish yo'q, shuning
        // uchun eski kontentni chop etib yuborishdan ko'ra YANGIDAN yaratiladi. `publish` bosqichidan keyin esa natija noma'lum — qayta yaratilmaydi.
        if (input.resumeStep === "publish") throw new DistributionError({ kind: "outcome_unknown", step: "publish", partial: resume, message: "Instagram: oldingi yuborish natijasi noma'lum va kontent o'zgargan — profilni tekshiring, qayta yaratilmadi" });
        resume = undefined;
      }
      const resumeId = resume?.containerId;
      if (resumeId !== undefined && !isGraphId(resumeId)) throw new DistributionError({ kind: "validation_rejected", step: "container", message: "Instagram konteyner id'si noto'g'ri shaklda — so'rov yuborilmadi" });
      const run: Run = { deps, account, token, http: new HostClient(deps, INSTAGRAM_HOSTS, [token]), ref: graphRefine(deps, "Instagram"), input, resumeId, key, resume };
      if (input.media?.kind === "carousel") return publishCarousel(run, input.media.items);
      if (input.media?.kind === "reel") return publishReel(run, input.media);
      return publishSingle(run);
    },

    async remove(): Promise<void> {
      throw notSupported("Instagram postini o'chirish", "API buni qo'llamaydi");
    },
  };
  return provider;
}
