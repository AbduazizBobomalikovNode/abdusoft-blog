import { THREADS_CAROUSEL_MAX, THREADS_CAROUSEL_MIN, THREADS_CHAIN_MAX_PARTS, THREADS_POST_LIMIT, type ChannelCheck } from "@blog/shared";
import { DistributionError } from "../errors.js";
import { asRecord, HostClient, str, type ProviderDeps } from "../http.js";
import { assertPublicHttpsUrl, check, fmtBytes, isPublicHttpsUrl, textCheck } from "../checks.js";
import { codePointLength, findUrls, graphemes, normalizeUzbekApostrophes, fitParts, utf8Length } from "../text.js";
import { getTokenStatus } from "../token-status.js";
import { contentKeyOf, DEFAULT_POLL_SCHEDULE_MS, GRAPH_TOKEN_POLICY, graphRefine, MEDIA_POLL_SCHEDULE_MS, pollContainer, resumeIsUsable, toGraphForm, type ContainerState } from "./graph.js";
import type { PartialRefs, PublishStep } from "../errors.js";
import type {
  AuthorizationUrlInput,
  ClientCredentials,
  ConnectedAccount,
  DistributionPost,
  DistributionProvider,
  ExchangeCodeInput,
  PreflightInput,
  PreflightMedia,
  ProviderContext,
  PublishInput,
  PublishResult,
  RefreshResult,
  RenderOptions,
} from "../types.js";

/**
 * Threads. Hujjatlar 2026-11-25 da developers.facebook.com dan o'qilgan; sahifalarda SANA ko'rsatilmagan.
 *
 * MUHIM: joriy hujjat `threads.com` (authorize) va `graph.threads.com` (API) hostlarini ishlatadi; `threads.net` /
 * `graph.threads.net` eski hostlar (ularning hozirgi holati tekshirilmadi — UNVERIFIED), shuning uchun ishlatilmaydi.
 *
 *  - Boshlash/token: https://developers.facebook.com/docs/threads/get-started/get-access-tokens-and-permissions (sana yo'q)
 *  - Uzoq muddatli token / yangilash: https://developers.facebook.com/docs/threads/get-started/long-lived-tokens (sana yo'q)
 *  - Post yaratish: https://developers.facebook.com/docs/threads/posts (sana yo'q; API prefiksi `/v1.0/`)
 *  - O'chirish: https://developers.facebook.com/documentation/threads/posts/delete-posts (sana yo'q)
 *  - Profil: https://developers.facebook.com/documentation/threads/threads-profiles (sana yo'q)
 *  - Muammolar/holat/limit: https://developers.facebook.com/docs/threads/troubleshooting (sana yo'q)
 */

export const THREADS_AUTHORIZE_URL = "https://threads.com/oauth/authorize";
export const THREADS_API_BASE = "https://graph.threads.com";
export const THREADS_API_VERSION = "v1.0";
/** Qisqa muddatli token: POST (client_id, client_secret, code, grant_type=authorization_code, redirect_uri). */
export const THREADS_TOKEN_URL = `${THREADS_API_BASE}/oauth/access_token`;
/** Uzoq muddatli (60 kun): GET ?grant_type=th_exchange_token&client_secret&access_token. */
export const THREADS_LONG_LIVED_URL = `${THREADS_API_BASE}/access_token`;
/** Yangilash: GET ?grant_type=th_refresh_token&access_token (token >= 24 soat eski va amal qilayotgan bo'lishi kerak). */
export const THREADS_REFRESH_URL = `${THREADS_API_BASE}/refresh_access_token`;
export const THREADS_HOSTS = ["graph.threads.com"] as const;

/** `threads_delete` — o'chirish uchun; `threads_manage_replies` — `reply_to_id` (zanjir, havola javobi) uchun shart (create-replies sahifasi). */
export const THREADS_SCOPES = ["threads_basic", "threads_content_publish", "threads_delete", "threads_manage_replies"] as const;
/** 500 belgi; emoji UTF-8 bayt soni bo'yicha sanaladi (posts sahifasi). Havola belgilari hisobga kiradimi — UNVERIFIED. */
export const THREADS_TEXT_MAX = 500;
/** Rasm: JPEG/PNG, 8 MB, nisbat <= 10:1, kenglik >= 320 px (posts sahifasi). */
export const THREADS_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const THREADS_IMAGE_MIMES = ["image/jpeg", "image/png"] as const;
/** 250 post / 24 soat (troubleshooting sahifasi). */
export const THREADS_POSTS_PER_DAY = 250;
/** 1000 javob / 24 soat (overview sahifasi). */
export const THREADS_REPLIES_PER_DAY = 1000;
/** Video: <= 5 daqiqa, <= 1 GB (posts sahifasi). */
export const THREADS_VIDEO_MAX_SECONDS = 300;
export const THREADS_VIDEO_MAX_BYTES = 1024 * 1024 * 1024;
export const THREADS_VIDEO_MIMES = ["video/mp4", "video/quicktime"] as const;
const THREADS_VIDEO_WIDTH_MAX = 1920;
const THREADS_LINKS_MAX = 5;
/** Threads id'lari URL yo'liga qo'yiladi: Meta id'lari raqamli, lekin faqat xavfsiz belgilar (yo'l/so'rov belgilarisiz) talab qilinadi. */
const isThreadsId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);

const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

/** Threads hisobi: oddiy belgi = 1 code point; emoji = UTF-8 bayt soni ("Emojis count as their UTF-8 byte count"). */
export function threadsLength(text: string): number {
  let n = 0;
  for (const g of graphemes(text)) n += EMOJI_RE.test(g) && !/^[0-9#*]$/.test(g) ? utf8Length(g) : codePointLength(g);
  return n;
}

export function threadsUrl(path: string, query?: Record<string, string>): string {
  const u = new URL(`${THREADS_API_BASE}/${THREADS_API_VERSION}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, v);
  return u.toString();
}

/** Sof: konteyner yaratish tanasi (form). `link_attachment` faqat TEXT postlarda; IMAGE bilan ishlamaydi. */
export function buildThreadsContainerParams(input: { text: string; linkUrl?: string; imageUrl?: string; accessToken: string }): Record<string, string> {
  if (input.imageUrl) return { media_type: "IMAGE", image_url: input.imageUrl, text: input.text, access_token: input.accessToken };
  return {
    media_type: "TEXT",
    text: input.text,
    ...(input.linkUrl ? { link_attachment: input.linkUrl } : {}),
    access_token: input.accessToken,
  };
}

function renderText(post: DistributionPost, opts: RenderOptions = {}): string {
  void opts;
  // Havola `link_attachment` orqali beriladi (matnga qo'shilmaydi); hashtag yo'q (Threads bitta topic_tag ishlatadi).
  const title = normalizeUzbekApostrophes(post.title.trim());
  const excerpt = post.excerpt ? normalizeUzbekApostrophes(post.excerpt.trim()) : "";
  return fitParts({ title, optional: [{ key: "excerpt", text: excerpt }] }, THREADS_TEXT_MAX, threadsLength);
}

/** Zanjir qismi uchun konteyner parametrlari (sof). `link_attachment` faqat TEXT konteynerda; `topic_tag` faqat 0-qismda (chaqiruvchi beradi). */
export function buildThreadsPartParams(input: {
  text: string;
  accessToken: string;
  replyTo?: string;
  link?: string | null;
  topicTag?: string | null;
  imageUrl?: string;
  videoUrl?: string;
  carouselChildren?: readonly string[];
  carouselItem?: boolean;
}): Record<string, string> {
  const common = { ...(input.replyTo ? { reply_to_id: input.replyTo } : {}), ...(input.topicTag ? { topic_tag: input.topicTag } : {}), access_token: input.accessToken };
  if (input.carouselChildren) return { media_type: "CAROUSEL", children: input.carouselChildren.join(","), text: input.text, ...common };
  if (input.videoUrl) return { media_type: "VIDEO", video_url: input.videoUrl, text: input.text, ...common };
  if (input.imageUrl) return { media_type: "IMAGE", image_url: input.imageUrl, text: input.text, ...common };
  return { media_type: "TEXT", text: input.text, ...(input.link ? { link_attachment: input.link } : {}), ...common };
}

/** Video/karusel preflight tekshiruvlari (tarmoqsiz). */
function threadsMediaChecks(media: PreflightMedia): ChannelCheck[] {
  const out: ChannelCheck[] = [];
  const list = (idx: number[]) => idx.map((i) => i + 1).join(", ");
  if (media.kind === "carousel") {
    const items = media.items;
    const n = items.length;
    const okCount = n >= THREADS_CAROUSEL_MIN && n <= THREADS_CAROUSEL_MAX;
    out.push(check({ id: "media.count", group: "media", status: okCount ? "ok" : "error", title: "Karusel elementlari", message: okCount ? "Mos" : `Karusel ${THREADS_CAROUSEL_MIN}–${THREADS_CAROUSEL_MAX} ta rasmdan iborat bo'lishi kerak`, value: String(n), limit: `${THREADS_CAROUSEL_MIN}–${THREADS_CAROUSEL_MAX}` }));
    const badUrl = items.flatMap((it, i) => (isPublicHttpsUrl(it.imageUrl) ? [] : [i]));
    out.push(check({ id: "media.item.url", group: "media", status: badUrl.length ? "error" : "ok", title: "Karusel rasmi URL", message: badUrl.length ? `Karusel rasmi: ommaviy https URL emas (${list(badUrl)})` : "Ommaviy https URL" }));
    const badMime = items.flatMap((it, i) => ((THREADS_IMAGE_MIMES as readonly string[]).includes(it.mime) ? [] : [i]));
    out.push(check({ id: "media.item.format", group: "media", status: badMime.length ? "error" : "ok", title: "Karusel rasmi formati", message: badMime.length ? `Karusel rasmi: JPEG yoki PNG kerak (${list(badMime)})` : "Mos", limit: "jpeg, png" }));
    const big = items.flatMap((it, i) => (it.sizeBytes <= THREADS_IMAGE_MAX_BYTES ? [] : [i]));
    out.push(check({ id: "media.item.size", group: "media", status: big.length ? "error" : "ok", title: "Karusel rasmi hajmi", message: big.length ? `Karusel rasmi: 8 MB dan katta (${list(big)}) — siqing` : "Mos", limit: "8 MB" }));
    const badRatio = items.flatMap((it, i) => (Math.max(it.width, it.height) / Math.max(1, Math.min(it.width, it.height)) <= 10 ? [] : [i]));
    out.push(check({ id: "media.item.aspect", group: "media", status: badRatio.length ? "error" : "ok", title: "Karusel rasmi nisbati", message: badRatio.length ? `Karusel rasmi: nisbat 10:1 dan oshmasligi kerak (${list(badRatio)})` : "Mos", limit: "10:1" }));
    const narrow = items.flatMap((it, i) => (it.width >= 320 ? [] : [i]));
    // Hujjat: tor rasm xato emas — Meta kengaytiradi (ogohlantirish).
    out.push(check({ id: "media.item.width", group: "media", status: narrow.length ? "warn" : "ok", title: "Karusel rasmi kengligi", message: narrow.length ? `Karusel rasmi 320 px dan tor (${list(narrow)}) — Meta kattalashtiradi, sifat tushishi mumkin` : "Mos", limit: "≥ 320 px" }));
    return out;
  }
  if (media.kind !== "video") return out;
  const urlOk = isPublicHttpsUrl(media.videoUrl);
  out.push(check({ id: "media.url", group: "media", status: urlOk ? "ok" : "error", title: "Video URL", message: urlOk ? "Ommaviy https URL" : "Video URL ommaviy https bo'lishi shart (Threads videoni o'zi yuklab oladi)", value: media.videoUrl }));
  const mimeOk = (THREADS_VIDEO_MIMES as readonly string[]).includes(media.mime);
  out.push(check({ id: "media.format", group: "media", status: mimeOk ? "ok" : "error", title: "Video formati", message: mimeOk ? "Mos" : "Threads videosi MP4 yoki MOV (video/mp4, video/quicktime) bo'lishi kerak", value: media.mime, limit: "mp4, mov" }));
  const durOk = media.seconds > 0 && media.seconds <= THREADS_VIDEO_MAX_SECONDS;
  out.push(check({ id: "media.duration", group: "media", status: durOk ? "ok" : "error", title: "Davomiylik", message: durOk ? "Mos" : "Threads videosi 0 dan 5 daqiqagacha bo'lishi kerak", value: `${media.seconds} s`, limit: "≤ 5 daq" }));
  if (media.sizeBytes === null) out.push(check({ id: "media.size", group: "media", status: "warn", title: "Video hajmi", message: "Video hajmi aniqlanmadi — 1 GB chegarasi tekshirilmadi", limit: "1 GB" }));
  else out.push(check({ id: "media.size", group: "media", status: media.sizeBytes <= THREADS_VIDEO_MAX_BYTES ? "ok" : "error", title: "Video hajmi", message: media.sizeBytes <= THREADS_VIDEO_MAX_BYTES ? "Mos" : "Video 1 GB dan katta", value: fmtBytes(media.sizeBytes), limit: "1 GB" }));
  const wOk = media.width <= THREADS_VIDEO_WIDTH_MAX;
  out.push(check({ id: "media.width", group: "media", status: wOk ? "ok" : "warn", title: "Kenglik", message: wOk ? "Mos" : "Kenglik 1920 px dan katta — Threads rad etishi yoki kichraytirishi mumkin", value: `${media.width} px`, limit: "1920 px" }));
  const ratio = media.width / Math.max(1, media.height);
  const ratioOk = ratio >= 0.01 && ratio <= 10;
  out.push(check({ id: "media.aspect", group: "media", status: ratioOk ? "ok" : "error", title: "Nisbat", message: ratioOk ? "Mos" : "Video nisbati 0.01 dan 10 gacha bo'lishi kerak", value: `${ratio.toFixed(2)}:1`, limit: "0.01 – 10" }));
  const vertical = Math.abs(ratio - 9 / 16) <= 0.02;
  if (ratioOk && !vertical) out.push(check({ id: "media.aspect.hint", group: "media", status: "warn", title: "Nisbat", message: "9:16 tavsiya etiladi — video o'z nisbatida yuboriladi", value: `${ratio.toFixed(2)}:1`, limit: "9:16" }));
  return out;
}

export interface ThreadsOptions {
  pollScheduleMs?: readonly number[];
  /** Video/karusel konteyneri uchun qisqa kutish; tayyor bo'lmasa `processing`. Standart `MEDIA_POLL_SCHEDULE_MS`. */
  mediaPollScheduleMs?: readonly number[];
}

export function createThreadsProvider(options: ThreadsOptions = {}): DistributionProvider {
  const schedule = options.pollScheduleMs ?? DEFAULT_POLL_SCHEDULE_MS;
  const mediaSchedule = options.mediaPollScheduleMs ?? MEDIA_POLL_SCHEDULE_MS;
  const nowOf = (deps: ProviderDeps) => deps.now?.() ?? new Date();

  async function getJson(http: HostClient, deps: ProviderDeps, url: string, mode: "read" = "read") {
    const res = await http.request({ method: "GET", url, mode });
    if (res.status < 200 || res.status >= 300) throw http.fail(res, mode, graphRefine(deps, "Threads"));
    return asRecord(res.json);
  }

  async function fetchMe(deps: ProviderDeps, token: string, secrets: string[]) {
    const http = new HostClient(deps, THREADS_HOSTS, [token, ...secrets]);
    return getJson(http, deps, threadsUrl("me", { fields: "id,username,name", access_token: token }));
  }

  function build(token: string, expiresIn: number | null, me: Record<string, unknown>, now: Date, prev?: ConnectedAccount): ConnectedAccount {
    const id = str(me.id) ?? prev?.externalId;
    if (!id) throw new DistributionError({ kind: "validation_rejected", message: "Threads /me javobida id yo'q" });
    return {
      provider: "threads",
      externalId: id,
      displayName: str(me.name) ?? str(me.username) ?? prev?.displayName ?? id,
      username: str(me.username) ?? prev?.username,
      accessToken: token,
      refreshToken: null,
      accessTokenExpiresAt: expiresIn === null ? null : new Date(now.getTime() + expiresIn * 1000),
      refreshTokenExpiresAt: null,
      scopes: prev?.scopes ?? [...THREADS_SCOPES],
      issuedAt: now,
      connectedAt: prev?.connectedAt ?? now,
    };
  }

  /** Eski yo'l (zanjirsiz): bitta TEXT/IMAGE post. `input.thread` bo'lmaganda ishlatiladi. */
  async function publishLegacy(ctx: ProviderContext, input: PublishInput): Promise<PublishResult> {
    const { deps, account } = ctx;
    const token = account.accessToken;
    // Xavfsizlik: URL'lar preflight'ga bog'liq emas — shu yerda ham tekshiriladi (SSRF/ichki manzillar).
    const postUrl = assertPublicHttpsUrl(input.post.url, "Maqola havolasi");
    const imageUrl = input.imageUrl ? assertPublicHttpsUrl(input.imageUrl, "Rasm URL") : undefined;
    const http = new HostClient(deps, THREADS_HOSTS, [token]);
    const ref = graphRefine(deps, "Threads");
    const form = { "Content-Type": "application/x-www-form-urlencoded" };

    // 1) Konteyner (xavfsiz: yetim konteyner 24 soatda tugaydi). `resume.containerId` bo'lsa yangisi yaratilmaydi.
    let containerId = input.resume?.containerId;
    if (!containerId) {
      const created = await http.request({
        method: "POST",
        url: threadsUrl(`${account.externalId}/threads`),
        headers: form,
        body: toGraphForm(buildThreadsContainerParams({ text: input.text, linkUrl: imageUrl || input.linkAttachment === false ? undefined : postUrl, imageUrl, accessToken: token })),
        mode: "safe_write",
      });
      if (created.status < 200 || created.status >= 300) throw http.fail(created, "safe_write", ref).with({ step: "container" });
      containerId = str(asRecord(created.json).id);
      if (!containerId) throw new DistributionError({ kind: "validation_rejected", step: "container", message: "Threads konteyner id qaytarmadi" });
    }
    const partial = { containerId };
    const cid = containerId;

    // 2) Holatni chegaralangan kutish bilan so'rash.
    const state = await pollContainer(
      deps,
      async (): Promise<ContainerState> => {
        const j = await getJson(http, deps, threadsUrl(cid, { fields: "status,error_message", access_token: token }));
        const status = str(j.status);
        if (status === "FINISHED") return "ready";
        if (status === "ERROR" || status === "EXPIRED") throw new DistributionError({ kind: "validation_rejected", platformMessage: str(j.error_message), message: `Threads konteyner holati: ${status}` });
        if (status === "PUBLISHED") throw new DistributionError({ kind: "outcome_unknown", message: "Threads konteyneri allaqachon chop etilgan — qayta urinmang, profilni tekshiring" });
        return "pending";
      },
      schedule,
    ).catch((e: unknown) => {
      throw e instanceof DistributionError ? e.with({ step: "poll", partial }) : e;
    });
    if (state !== "ready") throw new DistributionError({ kind: "transient", step: "poll", partial, message: `Threads konteyneri tayyor bo'lmadi (kutish tugadi); resume.containerId=${containerId} bilan davom eting` });

    // 3) Chop etish (create).
    try {
      const pub = await http.request({
        method: "POST",
        url: threadsUrl(`${account.externalId}/threads_publish`),
        headers: form,
        body: toGraphForm({ creation_id: containerId, access_token: token }),
        mode: "create",
      });
      if (pub.status < 200 || pub.status >= 300) throw http.fail(pub, "create", ref);
      const id = str(asRecord(pub.json).id);
      if (!id) throw new DistributionError({ kind: "outcome_unknown", status: pub.status, message: "Threads post id qaytarmadi — qayta urinmang, profilni tekshiring" });

      // 4) Havola (permalink) — UNVERIFIED maydon; xato bo'lsa jim o'tkazib yuboriladi (post allaqachon chiqqan).
      let url: string | null = null;
      try {
        const j = await getJson(http, deps, threadsUrl(id, { fields: "permalink", access_token: token }));
        url = str(j.permalink) ?? null;
      } catch {
        url = null;
      }
      return { externalId: id, url };
    } catch (e) {
      throw e instanceof DistributionError ? e.with({ step: "publish", partial }) : e;
    }
  }

  const form = { "Content-Type": "application/x-www-form-urlencoded" };

  /** Bitta Threads konteyneri (child yoki qism) yaratadi; id faqat raqamlardan iborat bo'lsa qaytadi. */
  async function createContainer(c: ChainRun, params: Record<string, string>, step: PublishStep, partial?: PartialRefs): Promise<string> {
    const created = await c.http.request({ method: "POST", url: threadsUrl(`${c.account.externalId}/threads`), headers: form, body: toGraphForm({ ...params, access_token: c.token }), mode: "safe_write" });
    if (created.status < 200 || created.status >= 300) throw c.http.fail(created, "safe_write", c.ref).with({ step, ...(partial ? { partial } : {}) });
    const rawId = asRecord(created.json).id;
    if (rawId === undefined || rawId === null || rawId === "") throw new DistributionError({ kind: "validation_rejected", step, ...(partial ? { partial } : {}), message: "Threads konteyner id qaytarmadi" });
    if (!isThreadsId(rawId)) throw new DistributionError({ kind: "validation_rejected", step, ...(partial ? { partial } : {}), message: "Threads konteyner id'si noto'g'ri shaklda (faqat harf, raqam, _ va - kutilgan) — keyingi so'rov yuborilmadi" });
    return rawId;
  }

  interface ChainRun {
    deps: ProviderDeps;
    account: ConnectedAccount;
    token: string;
    http: HostClient;
    ref: ReturnType<typeof graphRefine>;
    input: PublishInput;
    /** Oxirgi muvaffaqiyatli chop etilgan qismning partial'i (`thread.onProgress` yiqilsa xatoga qo'shiladi). */
    lastPartial?: PartialRefs;
  }

  /** Konteyner holati: FINISHED -> tayyor; IN_PROGRESS -> kutish; ERROR/EXPIRED -> bo'sh partial (qayta urinish yangisini yaratadi); PUBLISHED -> `outcome_unknown`. */
  async function waitReady(c: ChainRun, containerId: string, partial: PartialRefs, sched: readonly number[], slow: boolean): Promise<void> {
    const state = await pollContainer(
      c.deps,
      async (): Promise<ContainerState> => {
        const j = await getJson(c.http, c.deps, threadsUrl(containerId, { fields: "status,error_message", access_token: c.token }));
        const status = str(j.status);
        const detail = str(j.error_message);
        if (status === "FINISHED") return "ready";
        if (status === "ERROR") throw new DistributionError({ kind: "validation_rejected", step: "poll", partial: {}, platformMessage: detail, message: `Threads konteyner holati: ERROR${detail ? ` (${detail})` : ""}` });
        if (status === "EXPIRED") throw new DistributionError({ kind: "validation_rejected", step: "poll", partial: {}, platformMessage: detail, message: `Threads konteyneri eskirgan (EXPIRED, 24 soat) — qayta urinish yangi konteyner yaratadi${detail ? ` (${detail})` : ""}` });
        if (status === "PUBLISHED") throw new DistributionError({ kind: "outcome_unknown", step: "poll", partial, message: "Threads konteyneri allaqachon chop etilgan — qayta urinmang, profilni tekshiring" });
        return "pending";
      },
      sched,
    ).catch((e: unknown) => {
      if (e instanceof DistributionError) throw e.partial !== undefined ? e : e.with({ step: "poll", partial });
      throw e;
    });
    if (state === "ready") return;
    if (slow) throw new DistributionError({ kind: "processing", step: "poll", partial, message: "Threads konteyneri hali tayyorlanmoqda (IN_PROGRESS) — keyinroq shu konteynerdan davom etiladi" });
    throw new DistributionError({ kind: "transient", step: "poll", partial, message: `Threads konteyneri tayyor bo'lmadi (kutish tugadi); resume.containerId=${containerId} bilan davom eting` });
  }

  /** Zanjirning bitta qismini chop etadi va uning id'sini qaytaradi. `resume` faqat birinchi chiqarilmagan qism uchun beriladi. */
  async function publishPart(c: ChainRun, i: number, replyTo: string | undefined, resumeAllowed: boolean): Promise<string> {
    const { input, deps } = c;
    const thread = input.thread as NonNullable<PublishInput["thread"]>;
    const text = thread.parts[i] as string;
    const link = thread.links?.[i] ?? null;
    const first = i === 0;
    const topicTag = first ? (thread.topicTag ?? null) : null;
    const media = first ? input.media : undefined;
    const imageUrlRaw = first && !media ? input.imageUrl : undefined;
    // Barmoq izi shu qismning o'z kontenti bilan (media faqat 0-qismda).
    const keyInput: PublishInput = { ...input, text, media, imageUrl: imageUrlRaw, image: first && !media ? input.image : undefined };
    const key = contentKeyOf(keyInput, { part: i, replyTo: replyTo ?? null, link, topicTag });

    let resume: PartialRefs | undefined = resumeAllowed ? input.resume : undefined;
    // `publish` bosqichida uzilgan, lekin ishlatsa bo'ladigan resume (konteyner) yo'q: post chiqqan bo'lishi mumkin — yangi konteyner yaratilmaydi.
    if (resumeAllowed && input.resumeStep === "publish" && !resume?.containerId) {
      throw new DistributionError({ kind: "outcome_unknown", step: "publish", message: "Threads: oldingi yuborish natijasi noma'lum (konteyner saqlanmagan) — profilni tekshiring, qayta yaratilmadi" });
    }
    if (resume && (resume.containerId || resume.childIds?.length) && !resumeIsUsable(resume, key, deps.now?.() ?? new Date())) {
      // Kontent o'zgargan yoki eskirgan. `publish` bosqichida uzilgan bo'lsa post chiqqan bo'lishi mumkin: qayta yaratilmaydi.
      if (input.resumeStep === "publish") throw new DistributionError({ kind: "outcome_unknown", step: "publish", partial: resume, message: "Threads: oldingi yuborish natijasi noma'lum va kontent o'zgargan — profilni tekshiring, qayta yaratilmadi" });
      resume = undefined;
    }
    let containerId = resume?.containerId;
    if (containerId !== undefined && !isThreadsId(containerId)) throw new DistributionError({ kind: "validation_rejected", step: "container", message: "Threads konteyner id'si noto'g'ri shaklda — so'rov yuborilmadi" });
    const now = () => (deps.now?.() ?? new Date()).toISOString();
    let createdAt = resume?.containerCreatedAt;
    let childrenAt = resume?.childrenCreatedAt;
    let childIds: string[] = [];
    const slow = media?.kind === "carousel" || media?.kind === "video";

    if (media?.kind === "carousel") {
      for (const id of resume?.childIds ?? []) {
        if (!isThreadsId(id)) throw new DistributionError({ kind: "validation_rejected", step: "children", message: "Threads child id'si noto'g'ri shaklda — so'rov yuborilmadi" });
        childIds.push(id);
      }
    }
    if (!containerId) {
      if (media?.kind === "carousel") {
        const items = media.items;
        if (items.length < THREADS_CAROUSEL_MIN || items.length > THREADS_CAROUSEL_MAX) throw new DistributionError({ kind: "validation_rejected", step: "children", message: `Threads karuseli ${THREADS_CAROUSEL_MIN}–${THREADS_CAROUSEL_MAX} ta elementdan iborat bo'lishi kerak` });
        const urls = items.map((it, k) => assertPublicHttpsUrl(it.imageUrl, `Karusel ${k + 1}-rasm URL`));
        const refs = (ids: string[]): PartialRefs => (ids.length === 0 ? {} : { childIds: ids, ...(childrenAt ? { childrenCreatedAt: childrenAt } : {}), contentKey: key });
        for (let k = childIds.length; k < items.length; k++) {
          const alt = items[k]!.alt;
          const params: Record<string, string> = { media_type: "IMAGE", image_url: urls[k]!, is_carousel_item: "true", ...(alt ? { alt_text: alt.slice(0, 1000) } : {}) };
          childIds[k] = await createContainer(c, params, "children", refs([...childIds]));
          childrenAt ??= now();
          await input.onProgress?.("children", refs([...childIds]));
        }
        const kids = childIds.slice(0, items.length);
        childIds = kids;
        createdAt = now();
        try {
          containerId = await createContainer(c, buildThreadsPartParams({ text, accessToken: c.token, topicTag, carouselChildren: kids }), "container", refs(kids));
        } catch (e) {
          // 4xx: Meta bu child'lar bilan ota konteynerni rad etdi — ularni saqlash karuselni tiqib qo'yadi: bo'sh partial.
          if (e instanceof DistributionError && e.status !== undefined && e.status >= 400 && e.status < 500 && e.kind !== "rate_limited" && e.kind !== "auth_expired") throw e.with({ partial: {} });
          throw e;
        }
      } else {
        const videoUrl = media?.kind === "video" ? assertPublicHttpsUrl(media.videoUrl, "Video URL") : undefined;
        const imageUrl = imageUrlRaw ? assertPublicHttpsUrl(imageUrlRaw, "Rasm URL") : undefined;
        createdAt = now();
        // `link_attachment` faqat TEXT konteynerda (buildThreadsPartParams media bo'lsa uni qo'shmaydi).
        containerId = await createContainer(c, buildThreadsPartParams({ text, accessToken: c.token, replyTo, link, topicTag, videoUrl, imageUrl }), "container");
      }
    }
    const partial: PartialRefs = {
      ...(childIds.length ? { childIds } : {}),
      containerId,
      ...(createdAt ? { containerCreatedAt: createdAt } : {}),
      ...(childrenAt ? { childrenCreatedAt: childrenAt } : {}),
      contentKey: key,
    };
    await input.onProgress?.("container", partial);
    await waitReady(c, containerId, partial, slow ? mediaSchedule : schedule, slow);

    await input.onProgress?.("publish", partial);
    try {
      const pub = await c.http.request({ method: "POST", url: threadsUrl(`${c.account.externalId}/threads_publish`), headers: form, body: toGraphForm({ creation_id: containerId, access_token: c.token }), mode: "create" });
      if (pub.status < 200 || pub.status >= 300) throw c.http.fail(pub, "create", c.ref);
      const id = str(asRecord(pub.json).id);
      if (!id) throw new DistributionError({ kind: "outcome_unknown", status: pub.status, message: "Threads post id qaytarmadi — qayta urinmang, profilni tekshiring" });
      if (!isThreadsId(id)) throw new DistributionError({ kind: "outcome_unknown", status: pub.status, message: "Threads post id'si noto'g'ri shaklda — post chiqqan bo'lishi mumkin, qayta urinmang, profilni tekshiring" });
      c.lastPartial = partial;
      return id;
    } catch (e) {
      throw e instanceof DistributionError ? e.with({ step: "publish", partial }) : e;
    }
  }

  /**
   * Zanjir (bitta post ham): har qism ketma-ket chop etiladi; `thread.posted` dagilar qayta yuborilmaydi. Har chop etilgan qismdan KEYIN
   * `thread.onProgress` (id ro'yxati) — saqlanmasa `outcome_unknown`. Qism xatosida "k ta post chiqdi" izohi qo'shiladi (X bilan bir xil).
   */
  async function publishChain(ctx: ProviderContext, input: PublishInput): Promise<PublishResult> {
    const { deps, account } = ctx;
    const token = account.accessToken;
    const thread = input.thread as NonNullable<PublishInput["thread"]>;
    assertPublicHttpsUrl(input.post.url, "Maqola havolasi");
    if (thread.parts.length === 0) throw new DistributionError({ kind: "validation_rejected", message: "Zanjir bo'sh" });
    if (thread.posted.length > thread.parts.length) throw new DistributionError({ kind: "validation_rejected", message: `Zanjir: ${thread.posted.length} ta post chiqqan, lekin ${thread.parts.length} qism bor` });
    const c: ChainRun = { deps, account, token, http: new HostClient(deps, THREADS_HOSTS, [token]), ref: graphRefine(deps, "Threads"), input };
    const ids = [...thread.posted];
    const start = ids.length;
    for (let i = start; i < thread.parts.length; i++) {
      try {
        ids.push(await publishPart(c, i, i > 0 ? ids[i - 1] : undefined, i === start));
      } catch (e) {
        if (!(e instanceof DistributionError) || thread.parts.length === 1) throw e;
        const where = `zanjir: ${ids.length} ta post chiqdi, ${i + 1}-postda to'xtadi (jami ${thread.parts.length})`;
        throw new DistributionError({ kind: e.kind, message: `${e.message} (${where})`, status: e.status, platformMessage: e.platformMessage, retryAt: e.retryAt, step: e.step, partial: e.partial, reason: e.reason });
      }
      if (thread.onProgress) {
        try {
          await thread.onProgress([...ids]);
        } catch {
          // Post platformada bor, lekin id saqlanmadi: avtomatik davom etilsa dublikat bo'ladi -> "natija noma'lum" (odam tekshiradi).
          throw new DistributionError({ kind: "outcome_unknown", step: "publish", ...(c.lastPartial ? { partial: c.lastPartial } : {}), message: `Zanjir: ${ids.length} ta post chiqdi, lekin holat saqlanmadi (id: ${ids.join(", ")}) — platformada tekshiring` });
        }
      }
    }
    const firstId = ids[0] as string;
    // Havola (permalink) — UNVERIFIED maydon; xato bo'lsa jim o'tkazib yuboriladi (post allaqachon chiqqan).
    let url: string | null = null;
    try {
      const j = await getJson(c.http, deps, threadsUrl(firstId, { fields: "permalink", access_token: token }));
      url = str(j.permalink) ?? null;
    } catch {
      url = null;
    }
    return { externalId: firstId, url, ...(ids.length > 1 ? { threadIds: ids } : {}) };
  }

  const provider: DistributionProvider = {
    id: "threads",
    capabilities: { text: true, link: true, image: true, edit: false, delete: true, nativeScheduling: false },
    limits: { textMax: THREADS_TEXT_MAX, textUnit: "utf8_bytes", imageMaxBytes: THREADS_IMAGE_MAX_BYTES, imageMimes: THREADS_IMAGE_MIMES },
    tokenPolicy: GRAPH_TOKEN_POLICY,
    auth: {
      kind: "oauth_code",
      scopes: THREADS_SCOPES,
      buildAuthorizationUrl({ creds, state }: AuthorizationUrlInput): string {
        const u = new URL(THREADS_AUTHORIZE_URL);
        u.searchParams.set("client_id", creds.clientId);
        u.searchParams.set("redirect_uri", creds.redirectUri);
        u.searchParams.set("scope", THREADS_SCOPES.join(","));
        u.searchParams.set("response_type", "code");
        u.searchParams.set("state", state);
        return u.toString();
      },
      async exchangeCode(deps: ProviderDeps, { creds, code }: ExchangeCodeInput): Promise<ConnectedAccount> {
        const now = nowOf(deps);
        const secrets = [creds.clientSecret ?? "", code];
        const http = new HostClient(deps, THREADS_HOSTS, secrets);
        const short = await http.request({
          method: "POST",
          url: THREADS_TOKEN_URL,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: toGraphForm({ client_id: creds.clientId, client_secret: creds.clientSecret, code, grant_type: "authorization_code", redirect_uri: creds.redirectUri }),
          mode: "safe_write",
        });
        if (short.status < 200 || short.status >= 300) throw http.fail(short, "safe_write", graphRefine(deps, "Threads"));
        const shortToken = str(asRecord(short.json).access_token);
        if (!shortToken) throw new DistributionError({ kind: "validation_rejected", message: "Threads access_token qaytarmadi" });
        const http2 = new HostClient(deps, THREADS_HOSTS, [...secrets, shortToken]);
        const longRes = await getJson(
          http2,
          deps,
          `${THREADS_LONG_LIVED_URL}?${toGraphForm({ grant_type: "th_exchange_token", client_secret: creds.clientSecret, access_token: shortToken })}`,
        );
        const longToken = str(longRes.access_token);
        if (!longToken) throw new DistributionError({ kind: "validation_rejected", message: "Threads uzoq muddatli token qaytarmadi" });
        const me = await fetchMe(deps, longToken, secrets);
        return build(longToken, typeof longRes.expires_in === "number" ? longRes.expires_in : null, me, now);
      },
      async refresh(deps: ProviderDeps, _creds: ClientCredentials, account: ConnectedAccount): Promise<RefreshResult> {
        const now = nowOf(deps);
        const http = new HostClient(deps, THREADS_HOSTS, [account.accessToken]);
        const res = await getJson(http, deps, `${THREADS_REFRESH_URL}?${toGraphForm({ grant_type: "th_refresh_token", access_token: account.accessToken })}`);
        const token = str(res.access_token);
        if (!token) throw new DistributionError({ kind: "validation_rejected", message: "Threads yangilangan token qaytarmadi" });
        return { account: build(token, typeof res.expires_in === "number" ? res.expires_in : null, {}, now, account), refreshTokenRotated: false };
      },
    },

    tokenStatus: (account, now) => getTokenStatus(account, GRAPH_TOKEN_POLICY, now),
    renderDefaultText: renderText,
    measureText: threadsLength,

    preflight(input: PreflightInput): ChannelCheck[] {
      const parts = input.threadsParts;
      // Zanjirda `input.text` — muzlatilgan BUTUN matn (qismlar `---` bilan); 0-qism tekshiruvi/havolalari faqat `parts[0]` bo'yicha.
      const text = parts && parts.length > 0 ? parts[0]!.text : (input.text ?? renderText(input.post));
      const out: ChannelCheck[] = [textCheck({ text, used: threadsLength(text), limit: THREADS_TEXT_MAX, unitLabel: "birlik" })];
      if (parts) {
        // Zanjir: 0-qism yuqoridagi `text` tekshiruvi bilan bir xil; qolganlari alohida. Havola javobi (`reply`) 10 qismdan tashqari ruxsat etiladi.
        for (let i = 1; i < parts.length; i++) {
          const used = threadsLength(parts[i]!.text);
          if (!parts[i]!.text.trim()) out.push(check({ id: `text.part.${i + 1}`, group: "text", status: "error", title: `${i + 1}-post`, message: `${i + 1}-post matni bo'sh`, value: `${used} birlik`, limit: `${THREADS_POST_LIMIT} birlik` }));
          else if (used > THREADS_POST_LIMIT) out.push(check({ id: `text.part.${i + 1}`, group: "text", status: "error", title: `${i + 1}-post`, message: `${i + 1}-post ${used - THREADS_POST_LIMIT} birlikka oshib ketgan — qisqartiring`, value: `${used} birlik`, limit: `${THREADS_POST_LIMIT} birlik` }));
        }
        const maxParts = THREADS_CHAIN_MAX_PARTS + (input.replyLinkPart ? 1 : 0);
        if (parts.length > maxParts) out.push(check({ id: "text.parts", group: "text", status: "error", title: "Zanjir uzunligi", message: `Zanjir ${THREADS_CHAIN_MAX_PARTS} ta postdan oshmasligi kerak (havola javobi bundan tashqari)`, value: String(parts.length), limit: String(maxParts) }));
      }
      // Havolalar: har post uchun matndagi noyob URL'lar + (matnda yo'q bo'lsa) `link_attachment`; <= 5.
      const linkCount = (t: string, attachment: string | null): number => {
        const set = new Set(findUrls(t).map((u) => u.url));
        if (attachment) set.add(attachment);
        return set.size;
      };
      const linkCounts = (parts ?? [{ text, linkAttachment: null }]).map((pt) => linkCount(pt.text, pt.linkAttachment));
      const maxLinks = Math.max(0, ...linkCounts);
      if (maxLinks > THREADS_LINKS_MAX) out.push(check({ id: "text.links", group: "text", status: "error", title: "Havolalar", message: "Bitta postda 5 tadan ortiq noyob havola bo'lmasligi kerak", value: String(maxLinks), limit: String(THREADS_LINKS_MAX) }));
      if (!isPublicHttpsUrl(input.post.url)) out.push(check({ id: "config.url", group: "config", status: "error", title: "Havola", message: "Maqola havolasi ochiq https URL bo'lishi kerak", value: input.post.url }));
      const hasMedia = Boolean(input.imageUrl || input.image || input.media);
      if (hasMedia) {
        // Media postda `link_attachment` ishlamaydi: havola matnda yoki javob postida (`reply`) bo'lsa — muammo yo'q, bo'lmasa — ogohlantirish.
        const urlInText = findUrls(text).some((u) => text.slice(u.start, u.end) === input.post.url);
        const inReply = (parts ?? []).slice(1).some((pt) => pt.linkAttachment === input.post.url || findUrls(pt.text).some((u) => u.url === input.post.url));
        const linkOk = urlInText || inReply;
        out.push(check({ id: "media.link", group: "media", status: linkOk ? "ok" : "warn", title: "Havola kartasi", message: inReply && !urlInText ? "Havola javob postida (havola kartasi bilan)" : urlInText ? "Media postda havola matnda" : "Media postda havola kartasi (link_attachment) ishlamaydi — havola faqat matnda bo'ladi", value: null }));
      }
      if (input.media) out.push(...threadsMediaChecks(input.media));
      else if (input.imageUrl || input.image) {
        if (input.imageUrl && !isPublicHttpsUrl(input.imageUrl)) out.push(check({ id: "media.url", group: "media", status: "error", title: "Rasm URL", message: "Rasm ommaviy https URL bo'lishi kerak (Threads uni o'zi yuklab oladi)", value: input.imageUrl, imageUrl: input.imageUrl }));
        if (!input.imageUrl) out.push(check({ id: "media.url", group: "media", status: "error", title: "Rasm URL", message: "Rasm ommaviy https URL orqali beriladi", value: null }));
        if (input.image) {
          const img = input.image;
          const okMime = (THREADS_IMAGE_MIMES as readonly string[]).includes(img.mime);
          out.push(check({ id: "media.format", group: "media", status: okMime ? "ok" : "error", title: "Rasm formati", message: okMime ? "Format mos" : "Threads: JPEG yoki PNG kerak — rasmni o'tkazing (bu yerda konvertatsiya yo'q)", value: img.mime, limit: "jpeg, png" }));
          out.push(check({ id: "media.size", group: "media", status: img.sizeBytes <= THREADS_IMAGE_MAX_BYTES ? "ok" : "error", title: "Fayl hajmi", message: img.sizeBytes <= THREADS_IMAGE_MAX_BYTES ? "Mos" : "Rasm 8 MB dan katta — siqing", value: fmtBytes(img.sizeBytes), limit: "8 MB" }));
          const ratio = Math.max(img.width, img.height) / Math.max(1, Math.min(img.width, img.height));
          out.push(check({ id: "media.aspect", group: "media", status: ratio <= 10 ? "ok" : "error", title: "Nisbat", message: ratio <= 10 ? "Mos" : "Nisbat 10:1 dan oshmasligi kerak — qirqing", value: `${ratio.toFixed(1)}:1`, limit: "10:1" }));
          // Hujjat: 320 px dan tor rasm xato emas — Meta kengaytiradi (ogohlantirish).
          out.push(check({ id: "media.width", group: "media", status: img.width >= 320 ? "ok" : "warn", title: "Kenglik", message: img.width >= 320 ? "Mos" : "Kenglik 320 px dan kam — Meta kattalashtiradi, sifat tushishi mumkin", value: `${img.width} px`, limit: "≥ 320 px" }));
        }
      }
      return out;
    },

    publish(ctx: ProviderContext, input: PublishInput): Promise<PublishResult> {
      return input.thread ? publishChain(ctx, input) : publishLegacy(ctx, input);
    },

    async remove(ctx: ProviderContext, externalId: string): Promise<void> {
      const token = ctx.account.accessToken;
      const http = new HostClient(ctx.deps, THREADS_HOSTS, [token]);
      const res = await http.request({ method: "DELETE", url: threadsUrl(externalId, { access_token: token }), mode: "safe_write" });
      if (res.status < 200 || res.status >= 300) throw http.fail(res, "safe_write", graphRefine(ctx.deps, "Threads"));
    },
  };
  return provider;
}
