import { createHash, randomBytes } from "node:crypto";
import { X_IMAGES_MAX, X_IMAGES_MIN, X_THREAD_MAX_PARTS, X_VIDEO_MAX_BYTES, X_VIDEO_MAX_SECONDS, hasThreadSeparator, splitXThread, type ChannelCheck } from "@blog/shared";
import { DistributionError, type PartialRefs, type PublishStep } from "../errors.js";
import { asRecord, formBody, HostClient, realSleep, str, type HttpResponse, type ProviderDeps } from "../http.js";
import { assertPublicHttpsUrl, check, fmtBytes, textCheck } from "../checks.js";
import { findUrls, fitParts, normalizeUzbekApostrophes, toHashtags, xWeightedLength } from "../text.js";
import { DAY_MS, getTokenStatus, type TokenPolicy } from "../token-status.js";
import type {
  AuthorizationUrlInput,
  ClientCredentials,
  ConnectedAccount,
  DistributionPost,
  DistributionProvider,
  ExchangeCodeInput,
  ImageInput,
  PreflightInput,
  ProviderContext,
  PublishInput,
  PublishResult,
  RefreshResult,
  RenderOptions,
  VideoByteSource,
} from "../types.js";

/**
 * X (Twitter). Hujjatlar 2026-11-25 da docs.x.com dan o'qilgan. Aksar sahifalarda SANA/VERSIYA KO'RSATILMAGAN
 * (quyida "sana yo'q" deb belgilangan).
 *
 *  - OAuth 2.0 PKCE: https://docs.x.com/resources/fundamentals/authentication/oauth-2-0/user-access-token (sana yo'q)
 *  - Post yaratish: https://docs.x.com/x-api/posts/creation-of-a-post (sana yo'q)
 *  - Post o'chirish: https://docs.x.com/x-api/posts/delete-post (sana yo'q)
 *  - /2/users/me: https://docs.x.com/x-api/users/get-my-user (sana yo'q)
 *  - Media yuklash v2: https://docs.x.com/x-api/media/upload-media , .../media/quickstart/media-upload-chunked (sana yo'q)
 *  - Belgilarni sanash: https://docs.x.com/fundamentals/counting-characters (sana yo'q)
 *  - Narx: https://docs.x.com/x-api/getting-started/pricing (sana yo'q; narxlar o'zgarishi mumkin deb yozilgan)
 *  - Xatolar: https://docs.x.com/x-api/fundamentals/response-codes-and-errors (sana yo'q)
 */

/** Authorize: GET (brauzer). docs.x.com ... /user-access-token. */
export const X_AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
/** Token almashtirish va refresh: POST form-urlencoded. */
export const X_TOKEN_URL = "https://api.x.com/2/oauth2/token";
/** Post yaratish (201) — `POST /2/tweets`. */
export const X_TWEETS_URL = "https://api.x.com/2/tweets";
/** `GET /2/users/me` — id, name, username. */
export const X_ME_URL = "https://api.x.com/2/users/me";
/** Bir martalik rasm yuklash: `POST /2/media/upload` (JSON: media=base64, media_category=tweet_image). */
export const X_MEDIA_UPLOAD_URL = "https://api.x.com/2/media/upload";
/**
 * Chunked video yuklash (v2; UNVERIFIED — docs.x.com media-upload-chunked sahifasidagi shakl taxmin qilingan, jonli tekshirilmagan):
 *  INIT `POST /2/media/upload/initialize` (JSON: media_type, total_bytes, media_category=tweet_video) -> data.id;
 *  APPEND `POST /2/media/upload/{id}/append` (multipart: segment_index, media);
 *  FINALIZE `POST /2/media/upload/{id}/finalize` -> data.processing_info;
 *  STATUS `GET /2/media/upload?command=STATUS&media_id={id}` (rasmlar uchun ham shu).
 */
export const X_MEDIA_INIT_URL = `${X_MEDIA_UPLOAD_URL}/initialize`;
export const xMediaAppendUrl = (id: string): string => `${X_MEDIA_UPLOAD_URL}/${id}/append`;
export const xMediaFinalizeUrl = (id: string): string => `${X_MEDIA_UPLOAD_URL}/${id}/finalize`;
export const X_HOSTS = ["api.x.com"] as const;
/** APPEND bo'lagi: ko'pi bilan 5 MB (UNVERIFIED; verify) — 4 MiB, xotirada bir vaqtda bitta bo'lak. */
export const X_VIDEO_CHUNK_BYTES = 4 * 1024 * 1024;
export const X_VIDEO_MIMES = ["video/mp4"] as const;
/** Bir ishga tushishda STATUS so'rovlari soni (har biri `check_after_secs`, ko'pi bilan 10 s kutadi); undan keyin `processing` — keyinroq davom. */
export const X_STATUS_POLLS_PER_RUN = 8;
/** Yuklangan, lekin tvitga biriktirilmagan media shuncha vaqtdan keyin eskirishi mumkin (UNVERIFIED; 24 soat deb taxmin) — resume 23 soatdan keyin yangidan boshlanadi. */
export const X_MEDIA_RESUME_MS = 23 * 3_600_000;
/** Media id URL yo'liga qo'yiladi: faqat xavfsiz belgilar. */
export const isXMediaId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);

export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"] as const;
/** 280 "vazn birligi" (X sanash qoidasi); Premium hisoblarda uzunroq (bu yerda hisobga olinmaydi). */
export const X_TEXT_MAX = 280;
/** tweet_image: JPG/PNG/GIF/WEBP, 5 MB gacha (upload-media sahifasi). */
export const X_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const X_IMAGE_MIMES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
/** Narx (pricing sahifasi, sana yo'q — UNVERIFIED, o'zgarishi mumkin): oddiy post $0.015, URL'li post $0.200. */
export const X_PRICE_POST_USD = 0.015;
export const X_PRICE_POST_WITH_URL_USD = 0.2;

/**
 * Access token ~2 soat ("two hours", `expires_in` qiymati hujjatda ko'rsatilmagan -> javobdan o'qiladi, bo'lmasa 7200: UNVERIFIED).
 * Refresh token `offline.access` bilan beriladi; muddati "until you revoke access" (UNVERIFIED). Har refresh YANGI refresh token
 * qaytarishi mumkin (rotatsiya UNVERIFIED) — har doim oxirgisini saqlash shart.
 */
export const X_TOKEN_POLICY: TokenPolicy = {
  refresh: "rotating_refresh_token",
  warnBeforeMs: 7 * DAY_MS,
  remindBeforeMs: 14 * DAY_MS,
  refreshLeadMs: 10 * 60_000,
};
export const X_DEFAULT_ACCESS_TTL_S = 2 * 3600;

export function xBasicAuth(creds: ClientCredentials): string | undefined {
  return creds.clientSecret ? `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString("base64")}` : undefined;
}

/** Sof: token so'rovi (code almashtirish yoki refresh). Konfidensial mijoz — Basic header; public — client_id tanada. */
export function buildXTokenRequest(creds: ClientCredentials, params: Record<string, string>): { headers: Record<string, string>; body: string } {
  const basic = xBasicAuth(creds);
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (basic) headers.Authorization = basic;
  return { headers, body: formBody({ ...params, ...(basic ? {} : { client_id: creds.clientId }) }) };
}

export function buildXTweetBody(text: string, media?: string | readonly string[], replyToId?: string): Record<string, unknown> {
  const body: Record<string, unknown> = { text };
  const ids = typeof media === "string" ? [media] : [...(media ?? [])];
  if (ids.length > 0) body.media = { media_ids: ids };
  // Zanjir: har keyingi tvit oldingisiga javob (X API v2: `reply.in_reply_to_tweet_id`).
  if (replyToId) body.reply = { in_reply_to_tweet_id: replyToId };
  return body;
}

export function buildXMediaUploadBody(bytes: Uint8Array): Record<string, unknown> {
  return { media: Buffer.from(bytes).toString("base64"), media_category: "tweet_image" };
}

/** Sof: multipart/form-data tanasi (bitta fayl maydoni + matn maydonlari). Bo'lak bitta nusxaga ko'chiriladi (<= 4 MiB). */
export function buildMultipartBody(fields: Record<string, string>, file: { field: string; filename: string; contentType: string; bytes: Uint8Array }): { body: Uint8Array; contentType: string } {
  const boundary = `----blogx${randomBytes(12).toString("hex")}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`));
  parts.push(Buffer.from(file.bytes));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Rasmlar barmoq izi (resume `contentKey`): boshqa rasm to'plami bilan eski media id'lar ishlatilmasin. */
export function xImagesContentKey(images: readonly ImageInput[]): string {
  return `x-img:${images.map((i) => createHash("sha256").update(i.bytes).digest("hex").slice(0, 16)).join(",")}`;
}

export const xVideoContentKey = (src: Pick<VideoByteSource, "id" | "sizeBytes">): string => `x-video:${src.id}:${src.sizeBytes}`;

function renderText(post: DistributionPost, opts: RenderOptions = {}): string {
  const title = normalizeUzbekApostrophes(post.title.trim());
  const excerpt = post.excerpt ? normalizeUzbekApostrophes(post.excerpt.trim()) : "";
  const tags = toHashtags(post.tags, opts.maxHashtags ?? 2).join(" ");
  return fitParts(
    { title, optional: [{ key: "excerpt", text: excerpt }, { key: "tags", text: tags }], required: post.url },
    X_TEXT_MAX,
    xWeightedLength,
  );
}

/** Zanjir tekshiruvlari: bo'laklar soni (<= `X_THREAD_MAX_PARTS`) va har bir bo'lak <= 280 vazn. Tarmoqsiz. */
export function threadChecks(text: string, numbering: boolean, extraParts = 0): ChannelCheck[] {
  const split = splitXThread(text, { numbering, limit: X_TEXT_MAX, maxParts: X_THREAD_MAX_PARTS });
  if (split.count === 0) return [check({ id: "text.empty", group: "text", status: "error", title: "Matn", message: "Matn bo'sh" })];
  const out: ChannelCheck[] = [
    check({
      id: "x.thread.count",
      group: "text",
      status: split.tooMany || split.count + extraParts > split.maxParts ? "error" : "ok",
      title: "Zanjir",
      message: split.tooMany || split.count + extraParts > split.maxParts ? `${split.count + extraParts} ta tvit${extraParts ? " (havola javobi bilan)" : ""} — ko'pi bilan ${split.maxParts} ta bo'lishi mumkin; qisqartiring` : `${split.count + extraParts} ta tvit${split.numbered ? " (raqamlangan)" : ""}${extraParts ? " (havola javobi bilan)" : ""}`,
      value: `${split.count + extraParts} ta`,
      limit: `${split.maxParts} ta`,
    }),
  ];
  split.parts.forEach((p, i) => {
    if (p.over) out.push(check({ id: `x.thread.part.${i + 1}`, group: "text", status: "error", title: `${i + 1}-tvit uzunligi`, message: `${p.weight - X_TEXT_MAX} birlikka oshib ketgan — qisqartiring yoki «---» bilan bo'ling`, value: `${p.weight} birlik`, limit: `${X_TEXT_MAX} birlik` }));
  });
  return out;
}

/** Karusel (2-4 rasm) va video preflight tekshiruvlari (tarmoqsiz). Raqamli chegaralar UNVERIFIED (docs.x.com; oddiy akkaunt). */
export function xMediaChecks(media: NonNullable<PreflightInput["media"]>): ChannelCheck[] {
  const out: ChannelCheck[] = [];
  const list = (idx: number[]) => idx.map((i) => i + 1).join(", ");
  if (media.kind === "carousel") {
    const items = media.items;
    const n = items.length;
    const okCount = n >= X_IMAGES_MIN && n <= X_IMAGES_MAX;
    out.push(check({ id: "media.count", group: "media", status: okCount ? "ok" : "error", title: "Rasmlar soni", message: okCount ? "Mos" : `X: bir postda ${X_IMAGES_MIN}–${X_IMAGES_MAX} ta rasm (bitta rasm — «Rasm» rejimi)`, value: String(n), limit: `${X_IMAGES_MIN}–${X_IMAGES_MAX}` }));
    const badMime = items.flatMap((it, i) => ((X_IMAGE_MIMES as readonly string[]).includes(it.mime) ? [] : [i]));
    out.push(check({ id: "media.item.format", group: "media", status: badMime.length ? "error" : "ok", title: "Rasm formati", message: badMime.length ? `X: JPG, PNG, GIF yoki WEBP kerak (${list(badMime)})` : "Mos", limit: "jpeg, png, gif, webp" }));
    const big = items.flatMap((it, i) => (it.sizeBytes <= X_IMAGE_MAX_BYTES ? [] : [i]));
    out.push(check({ id: "media.item.size", group: "media", status: big.length ? "error" : "ok", title: "Rasm hajmi", message: big.length ? `Rasm 5 MB dan katta (${list(big)}) — siqing` : "Mos", limit: fmtBytes(X_IMAGE_MAX_BYTES) }));
    return out;
  }
  if (media.kind === "video") {
    const okMime = (X_VIDEO_MIMES as readonly string[]).includes(media.mime);
    out.push(check({ id: "media.format", group: "media", status: okMime ? "ok" : "error", title: "Video formati", message: okMime ? "MP4" : "X: MP4 (H.264/AAC) kerak", value: media.mime, limit: "mp4" }));
    const okLen = media.seconds <= X_VIDEO_MAX_SECONDS;
    out.push(check({ id: "media.duration", group: "media", status: okLen ? "ok" : "error", title: "Video davomiyligi", message: okLen ? "Mos" : `Video ${X_VIDEO_MAX_SECONDS} soniyadan uzun (oddiy akkaunt chegarasi; UNVERIFIED) — qisqartiring`, value: `${Math.round(media.seconds)} s`, limit: `${X_VIDEO_MAX_SECONDS} s` }));
    if (media.sizeBytes === null) {
      out.push(check({ id: "media.size", group: "media", status: "warn", title: "Video hajmi", message: "Video hajmi noma'lum — yuklash paytida tekshiriladi", limit: fmtBytes(X_VIDEO_MAX_BYTES) }));
    } else {
      const okSize = media.sizeBytes <= X_VIDEO_MAX_BYTES;
      out.push(check({ id: "media.size", group: "media", status: okSize ? "ok" : "error", title: "Video hajmi", message: okSize ? "Mos" : "Video 512 MB dan katta (UNVERIFIED) — siqing", value: fmtBytes(media.sizeBytes), limit: fmtBytes(X_VIDEO_MAX_BYTES) }));
    }
    if (media.codec?.problem) out.push(check({ id: "media.codec", group: "media", status: "error", title: "Video kodeki", message: `X: H.264 video va AAC audio kerak — ${media.codec.problem}`, limit: "H.264/AAC" }));
    else if (!media.codec || media.codec.video === null) out.push(check({ id: "media.codec", group: "media", status: "warn", title: "Video kodeki", message: "Kodek aniqlanmadi (H.264/AAC kerak, UNVERIFIED) — X rad etsa, videoni qayta kodlang", limit: "H.264/AAC" }));
    else out.push(check({ id: "media.codec", group: "media", status: "ok", title: "Video kodeki", message: `H.264${media.codec.audio ? "/AAC" : " (ovozsiz)"}`, limit: "H.264/AAC" }));
    return out;
  }
  out.push(check({ id: "media.kind", group: "media", status: "error", title: "Media", message: "X: faqat rasmlar yoki video qo'llanadi" }));
  return out;
}

export function createXProvider(): DistributionProvider {
  const nowOf = (deps: ProviderDeps) => deps.now?.() ?? new Date();

  const refine = () => (res: HttpResponse, msg: string): DistributionError | undefined => {
    const j = asRecord(res.json);
    const type = str(j.type) ?? "";
    const lower = `${msg} ${res.text}`.toLowerCase();
    if (res.status === 402) return new DistributionError({ kind: "payment_required", status: 402, platformMessage: msg, message: "X: kredit tugagan yoki to'lov kerak" });
    if (res.status === 429) {
      if (type.includes("usage-capped") || lower.includes("usage cap") || lower.includes("credits")) {
        return new DistributionError({ kind: "payment_required", status: 429, platformMessage: msg, message: "X: foydalanish chegarasi/kredit tugadi (usage-capped)" });
      }
      const reset = Number(res.headers.get("x-rate-limit-reset"));
      return new DistributionError({
        kind: "rate_limited",
        status: 429,
        platformMessage: msg,
        retryAt: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : undefined,
        message: "X so'rovlar limiti oshdi",
      });
    }
    if (res.status === 403 && lower.includes("duplicate")) {
      return new DistributionError({ kind: "duplicate_content", status: 403, platformMessage: msg, message: "X bu matnni dublikat deb rad etdi" });
    }
    if (res.status === 403 && lower.includes("credit")) {
      return new DistributionError({ kind: "payment_required", status: 403, platformMessage: msg, message: "X: kredit tugagan" });
    }
    return undefined;
  };

  async function tokenCall(deps: ProviderDeps, creds: ClientCredentials, params: Record<string, string>, secrets: string[], mode: "safe_write" | "refresh" = "safe_write") {
    const http = new HostClient(deps, X_HOSTS, [creds.clientSecret ?? "", ...secrets]);
    const { headers, body } = buildXTokenRequest(creds, params);
    const res = await http.request({ method: "POST", url: X_TOKEN_URL, headers, body, mode });
    if (res.status < 200 || res.status >= 300) {
      const e = http.fail(res, mode);
      // Token so'rovida 400 (invalid_grant) — kod/refresh token yaroqsiz.
      throw (res.status === 400 || res.status === 401) && e.kind !== "refresh_ambiguous"
        ? new DistributionError({ kind: "auth_expired", status: res.status, platformMessage: e.platformMessage, message: "X tokeni yaroqsiz yoki bekor qilingan — qayta ulang" })
        : e;
    }
    return asRecord(res.json);
  }

  function applyTokens(tokenRes: Record<string, unknown>, prev: ConnectedAccount | null, now: Date): Pick<ConnectedAccount, "accessToken" | "refreshToken" | "accessTokenExpiresAt" | "refreshTokenExpiresAt" | "scopes" | "issuedAt"> {
    const accessToken = str(tokenRes.access_token);
    if (!accessToken) throw new DistributionError({ kind: "validation_rejected", message: "X javobida access_token yo'q" });
    const ttl = typeof tokenRes.expires_in === "number" ? tokenRes.expires_in : X_DEFAULT_ACCESS_TTL_S;
    return {
      accessToken,
      // Rotatsiya: yangi refresh token kelsa — u eskisini almashtiradi. Kelmasa eskisi qoladi.
      refreshToken: str(tokenRes.refresh_token) ?? prev?.refreshToken ?? null,
      accessTokenExpiresAt: new Date(now.getTime() + ttl * 1000),
      refreshTokenExpiresAt: prev?.refreshTokenExpiresAt ?? null,
      scopes: str(tokenRes.scope) ? (str(tokenRes.scope) as string).split(/[\s,]+/).filter(Boolean) : (prev?.scopes ?? [...X_SCOPES]),
      issuedAt: now,
    };
  }

  /**
   * Zanjir: 1-tvit (rasm bilan, faqat shunda), keyingilari oldingisiga `reply.in_reply_to_tweet_id` bilan. Har bir muvaffaqiyatli tvitdan
   * KEYIN `onProgress` (id ro'yxati) — chaqiruvchi uni darhol saqlaydi: qayta urinish `posted` dan davom etadi va oldingi tvitlarni
   * HECH QACHON qayta yubormaydi. Tvit so'rovi `create` rejimida: timeout/uzilish/5xx -> `outcome_unknown` (qayta urinilmaydi).
   */
  async function publishThread(
    http: HostClient,
    ref: ReturnType<typeof refine>,
    auth: Record<string, string>,
    thread: NonNullable<PublishInput["thread"]>,
    mediaIds: readonly string[],
    mediaPartial: PartialRefs | undefined,
    username: string | undefined,
  ): Promise<PublishResult> {
    const ids = [...thread.posted];
    if (thread.parts.length === 0) throw new DistributionError({ kind: "validation_rejected", message: "Zanjir bo'sh" });
    for (let i = ids.length; i < thread.parts.length; i++) {
      const partText = thread.parts[i] as string;
      try {
        const res = await http.request({
          method: "POST",
          url: X_TWEETS_URL,
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify(buildXTweetBody(partText, i === 0 ? mediaIds : undefined, i > 0 ? ids[i - 1] : undefined)),
          mode: "create",
        });
        if (res.status < 200 || res.status >= 300) throw http.fail(res, "create", ref);
        const id = str(asRecord(asRecord(res.json).data).id);
        if (!id) throw new DistributionError({ kind: "outcome_unknown", status: res.status, message: "X post id qaytarmadi — qayta urinmang, profilni tekshiring" });
        ids.push(id);
      } catch (e) {
        if (!(e instanceof DistributionError)) throw e;
        const where = `zanjir: ${ids.length} ta tvit yuborilgan, ${i + 1}-tvitda to'xtadi (jami ${thread.parts.length})`;
        throw new DistributionError({
          kind: e.kind,
          message: `${e.message} (${where})`,
          status: e.status,
          platformMessage: e.platformMessage,
          retryAt: e.retryAt,
          step: "publish",
          // Birinchi tvit hali yaratilmagan bo'lsa — yuklangan rasm qayta ishlatiladi; keyingilarida rasm kerak emas.
          // Tvit(lar) chiqqan bo'lsa — eski (claim vaqtidagi) partial qaytmasin: bo'sh. Doimiy 4xx'da ham media tashlanadi.
          partial: ids.length === 0 && mediaPartial ? partialOn(e, mediaPartial) : {},
          reason: e.reason,
        });
      }
      if (thread.onProgress) {
        try {
          await thread.onProgress([...ids]);
        } catch {
          // Tvit platformada bor, lekin id saqlanmadi: avtomatik davom etilsa dublikat bo'ladi -> "natija noma'lum" (odam tekshiradi), id'lar xabarda.
          throw new DistributionError({ kind: "outcome_unknown", step: "publish", message: `Zanjir: ${ids.length} ta tvit yuborildi, lekin holat saqlanmadi (id: ${ids.join(", ")}) — platformada tekshiring` });
        }
      }
    }
    const first = ids[0] as string;
    return { externalId: first, url: `https://x.com/${username ?? "i"}/status/${first}`, threadIds: ids };
  }

  type Ctx = { http: HostClient; ref: ReturnType<typeof refine>; auth: Record<string, string>; deps: ProviderDeps };
  type Progress = ((step: PublishStep, partial: PartialRefs) => Promise<void>) | undefined;

  /** Doimiy 4xx (429 va auth_expired emas): saqlangan media shu so'rovda rad etildi — partial bo'sh (qayta urinish yangidan boshlaydi). Vaqtinchalik xatolarda partial saqlanadi. */
  function partialOn(e: DistributionError, partial: PartialRefs): PartialRefs {
    return e.status !== undefined && e.status >= 400 && e.status < 500 && e.kind !== "rate_limited" && e.kind !== "auth_expired" ? {} : partial;
  }

  /**
   * `processing_info` kutish: chegaralangan (har safar ko'pi bilan `check_after_secs`, <= 10 s). `info` berilmasa (resume) darhol STATUS so'raladi.
   * Natija: tayyor (`succeeded` yoki `processing_info` yo'q) -> qaytadi; `failed` -> `validation_rejected`; tugamasa -> `onPending()` xatosi.
   */
  async function waitProcessing(c: Ctx, mediaId: string, info0: Record<string, unknown> | undefined, what: string, partial: PartialRefs, polls: number, clearOnFail: boolean): Promise<void> {
    const sleep = c.deps.sleep ?? realSleep;
    let info = info0 ?? {};
    let first = info0 === undefined;
    for (let i = 0; i < polls && (first || info.state === "pending" || info.state === "in_progress"); i++) {
      if (!first) await sleep((typeof info.check_after_secs === "number" ? Math.min(Math.max(info.check_after_secs, 1), 10) : 2) * 1000);
      first = false;
      const st = await c.http.request({ method: "GET", url: `${X_MEDIA_UPLOAD_URL}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`, headers: c.auth, mode: "read" });
      if (st.status < 200 || st.status >= 300) {
        const err = c.http.fail(st, "read", c.ref);
        throw err.with({ step: "poll", partial: partialOn(err, partial) });
      }
      info = asRecord(asRecord(asRecord(st.json).data).processing_info);
      if (!info.state) return; // processing_info yo'q = tayyor
    }
    if (info.state === "failed") {
      const reason = str(asRecord(info.error).message);
      throw new DistributionError({ kind: "validation_rejected", step: "poll", partial: clearOnFail ? {} : partial, message: `X ${what}ni qayta ishlay olmadi${reason ? `: ${reason}` : ""}` });
    }
    if (info.state === "pending" || info.state === "in_progress") {
      // Xato emas: keyinroq o'sha yuklangan media'dan davom etiladi (`processing`; urinish hisoblanmaydi).
      throw new DistributionError({ kind: "processing", step: "poll", partial, message: `X ${what} qayta ishlashi tugamadi — keyinroq o'sha yuklangan media bilan davom etiladi` });
    }
  }

  /** Bitta rasm: bir martalik yuklash (JSON base64) + (kerak bo'lsa) qayta ishlash kutilishi. Xatolarga `partial` chaqiruvchi tomondan qo'shiladi (`mediaId` bilan). */
  async function uploadImage(c: Ctx, image: ImageInput, partialFor: (mediaId: string) => PartialRefs): Promise<string> {
    const up = await c.http.request({
      method: "POST",
      url: X_MEDIA_UPLOAD_URL,
      headers: { ...c.auth, "Content-Type": "application/json" },
      body: JSON.stringify(buildXMediaUploadBody(image.bytes)),
      mode: "safe_write",
    });
    if (up.status < 200 || up.status >= 300) throw c.http.fail(up, "safe_write", c.ref).with({ step: "media" });
    const data = asRecord(asRecord(up.json).data);
    const mediaId = str(data.id);
    if (!mediaId || !isXMediaId(mediaId)) throw new DistributionError({ kind: "validation_rejected", step: "media", message: "X media id qaytarmadi" });
    // processing_info faqat javobda bo'lsa (UNVERIFIED: rasm uchun uchraydimi) — chegaralangan kutish.
    const info = asRecord(data.processing_info);
    if (info.state === "pending" || info.state === "in_progress" || info.state === "failed") {
      try {
        await waitProcessing(c, mediaId, info, "rasm", partialFor(mediaId), 5, false);
      } catch (e) {
        // Eski xatti-harakat: rasm tugamasa `transient` (resume.mediaId bilan qayta urinish).
        if (e instanceof DistributionError && e.kind === "processing") throw new DistributionError({ kind: "transient", step: "poll", partial: partialFor(mediaId), message: "X rasm qayta ishlashi tugamadi — keyinroq urining (resume.mediaId bilan)" });
        throw e;
      }
    }
    return mediaId;
  }

  /** 2-4 rasm: har biri yuklangach `onProgress` (resume: yuklanganlar qayta yuklanmaydi). */
  async function uploadImages(c: Ctx, images: readonly ImageInput[], resume: PartialRefs | undefined, onProgress: Progress): Promise<{ ids: string[]; partial: PartialRefs }> {
    const contentKey = xImagesContentKey(images);
    const born0 = Date.parse(resume?.childrenCreatedAt ?? "");
    const fresh = Number.isFinite(born0) && nowOf(c.deps).getTime() - born0 <= X_MEDIA_RESUME_MS; // eskirgan media id'lar yangidan yuklanadi
    const ids = fresh && resume?.contentKey === contentKey && resume.mediaIds ? resume.mediaIds.filter(isXMediaId).slice(0, images.length) : [];
    const startedAt = ids.length > 0 ? (resume?.childrenCreatedAt as string) : nowOf(c.deps).toISOString();
    const partialOf = (): PartialRefs => ({ mediaIds: [...ids], contentKey, childrenCreatedAt: startedAt });
    for (let i = ids.length; i < images.length; i++) {
      ids.push(await uploadImage(c, images[i] as ImageInput, (id) => ({ mediaIds: [...ids, id], contentKey, childrenCreatedAt: startedAt })).catch((e: unknown) => {
        throw e instanceof DistributionError ? e.with({ step: e.step ?? "media", partial: e.partial ?? partialOf() }) : e;
      }));
      await onProgress?.("media", partialOf());
    }
    return { ids, partial: partialOf() };
  }

  /**
   * Video: chunked yuklash (INIT -> APPEND... -> FINALIZE -> STATUS). Baytlar `src.read(offset, length)` bilan BO'LAKLAB o'qiladi (xotirada bir vaqtda bitta bo'lak).
   * Har muhim qadamdan keyin `onProgress` (`mediaId`, `nextSegment`, `uploadFinalized`): qayta urinish saqlangan joydan davom etadi, qayta yuklamaydi.
   * `processing` (STATUS tugamadi) xato emas: partial bilan chiqadi, keyinroq FAQAT STATUS so'raladi.
   */
  async function uploadVideo(c: Ctx, src: VideoByteSource, resume: PartialRefs | undefined, onProgress: Progress): Promise<{ id: string; partial: PartialRefs }> {
    const contentKey = xVideoContentKey(src);
    const now = nowOf(c.deps);
    const total = Math.max(1, Math.ceil(src.sizeBytes / X_VIDEO_CHUNK_BYTES));
    let r = resume?.contentKey === contentKey && isXMediaId(resume.mediaId) ? resume : undefined;
    const startedAt0 = Date.parse(r?.childrenCreatedAt ?? "");
    if (r && (!Number.isFinite(startedAt0) || now.getTime() - startedAt0 > X_MEDIA_RESUME_MS)) r = undefined; // eskirgan yuklash: yangidan
    let mediaId = r?.mediaId;
    let next = r ? Math.min(Math.max(Number(r.nextSegment ?? 0) || 0, 0), total) : 0;
    let finalized = r?.uploadFinalized === "1";
    const startedAt = r?.childrenCreatedAt ?? now.toISOString();
    const snap = (extra: Partial<PartialRefs> = {}): PartialRefs => ({ mediaId: mediaId as string, contentKey, childrenCreatedAt: startedAt, nextSegment: String(next), ...(finalized ? { uploadFinalized: "1" } : {}), ...(r?.containerCreatedAt ? { containerCreatedAt: r.containerCreatedAt } : {}), ...extra });
    const save = async (step: PublishStep, partial: PartialRefs) => {
      await onProgress?.(step, partial);
    };

    if (!mediaId) {
      const init = await c.http.request({
        method: "POST",
        url: X_MEDIA_INIT_URL,
        headers: { ...c.auth, "Content-Type": "application/json" },
        body: JSON.stringify({ media_type: src.mime, total_bytes: src.sizeBytes, media_category: "tweet_video" }),
        mode: "safe_write",
      });
      if (init.status < 200 || init.status >= 300) throw c.http.fail(init, "safe_write", c.ref).with({ step: "init" });
      const id = str(asRecord(asRecord(init.json).data).id);
      if (!id || !isXMediaId(id)) throw new DistributionError({ kind: "validation_rejected", step: "init", message: "X video yuklashni boshlay olmadi (media id yo'q)" });
      mediaId = id;
      next = 0;
      await save("upload", snap());
    }
    const id = mediaId;

    // Barcha qismlar yuborilgan, FINALIZE javobi yo'qolgan bo'lishi mumkin: avval STATUS — X media'ni bilsa, FINALIZE qayta yuborilmaydi.
    if (!finalized && r && next >= total) {
      const st = await c.http.request({ method: "GET", url: `${X_MEDIA_UPLOAD_URL}?command=STATUS&media_id=${encodeURIComponent(id)}`, headers: c.auth, mode: "read" });
      if (st.status >= 200 && st.status < 300) finalized = true;
      else if (st.status === 429 || st.status >= 500) throw c.http.fail(st, "read", c.ref).with({ step: "poll", partial: snap() });
    }

    if (!finalized) {
      for (; next < total; next++) {
        const offset = next * X_VIDEO_CHUNK_BYTES;
        const length = Math.min(X_VIDEO_CHUNK_BYTES, src.sizeBytes - offset);
        let bytes: Uint8Array;
        try {
          bytes = await src.read(offset, length);
        } catch {
          throw new DistributionError({ kind: "transient", step: "upload", partial: snap(), message: `Video faylini saqlashdan o'qib bo'lmadi (${next + 1}/${total}-qism) — keyinroq davom etiladi` });
        }
        if (bytes.byteLength !== length) throw new DistributionError({ kind: "validation_rejected", step: "upload", partial: {}, message: "Video fayli o'qilganda kutilgan hajmdan farq qildi (fayl o'zgargan bo'lishi mumkin)" });
        const { body, contentType } = buildMultipartBody({ segment_index: String(next) }, { field: "media", filename: "video.mp4", contentType: src.mime, bytes });
        const res = await c.http.request({ method: "POST", url: xMediaAppendUrl(id), headers: { ...c.auth, "Content-Type": contentType }, body, mode: "safe_write" });
        if (res.status < 200 || res.status >= 300) {
          const err = c.http.fail(res, "safe_write", c.ref);
          throw err.with({ step: "upload", partial: partialOn(err, snap()) });
        }
        await save("upload", snap({ nextSegment: String(next + 1) }));
      }
      next = total;
      const fin = await c.http.request({ method: "POST", url: xMediaFinalizeUrl(id), headers: c.auth, mode: "safe_write" });
      if (fin.status < 200 || fin.status >= 300) {
        const err = c.http.fail(fin, "safe_write", c.ref);
        throw err.with({ step: "upload", partial: partialOn(err, snap()) });
      }
      finalized = true;
      r = { ...(r ?? {}), containerCreatedAt: now.toISOString() };
      const done = snap();
      await save("poll", done);
      const info = asRecord(asRecord(asRecord(fin.json).data).processing_info);
      if (info.state) await waitProcessing(c, id, info, "video", done, X_STATUS_POLLS_PER_RUN, true);
      return { id, partial: done };
    }
    // Resume: yuklash tugagan (FINALIZE bajarilgan) — faqat holatni so'raymiz.
    if (!r?.containerCreatedAt) r = { ...(r ?? {}), containerCreatedAt: now.toISOString() };
    const done = snap();
    await save("poll", done);
    await waitProcessing(c, id, undefined, "video", done, X_STATUS_POLLS_PER_RUN, true);
    return { id, partial: done };
  }

  const provider: DistributionProvider = {
    id: "x",
    capabilities: { text: true, link: true, image: true, edit: false, delete: true, nativeScheduling: false },
    limits: { textMax: X_TEXT_MAX, textUnit: "weighted", imageMaxBytes: X_IMAGE_MAX_BYTES, imageMimes: X_IMAGE_MIMES },
    tokenPolicy: X_TOKEN_POLICY,
    auth: {
      kind: "oauth_pkce",
      scopes: X_SCOPES,
      buildAuthorizationUrl({ creds, state, codeChallenge }: AuthorizationUrlInput): string {
        if (!codeChallenge) throw new DistributionError({ kind: "validation_rejected", message: "X uchun PKCE code_challenge kerak" });
        const u = new URL(X_AUTHORIZE_URL);
        u.searchParams.set("response_type", "code");
        u.searchParams.set("client_id", creds.clientId);
        u.searchParams.set("redirect_uri", creds.redirectUri);
        u.searchParams.set("scope", X_SCOPES.join(" "));
        u.searchParams.set("state", state);
        u.searchParams.set("code_challenge", codeChallenge);
        u.searchParams.set("code_challenge_method", "S256");
        return u.toString();
      },
      async exchangeCode(deps: ProviderDeps, { creds, code, codeVerifier }: ExchangeCodeInput): Promise<ConnectedAccount> {
        if (!codeVerifier) throw new DistributionError({ kind: "validation_rejected", message: "X uchun code_verifier kerak" });
        const now = nowOf(deps);
        const tokenRes = await tokenCall(deps, creds, { grant_type: "authorization_code", code, redirect_uri: creds.redirectUri, code_verifier: codeVerifier }, [code, codeVerifier]);
        const tokens = applyTokens(tokenRes, null, now);
        const http = new HostClient(deps, X_HOSTS, [tokens.accessToken, tokens.refreshToken ?? "", creds.clientSecret ?? ""]);
        const me = await http.request({ method: "GET", url: X_ME_URL, headers: { Authorization: `Bearer ${tokens.accessToken}` }, mode: "read" });
        if (me.status < 200 || me.status >= 300) throw http.fail(me, "read", refine());
        const data = asRecord(asRecord(me.json).data);
        const id = str(data.id);
        if (!id) throw new DistributionError({ kind: "validation_rejected", message: "X /users/me javobida id yo'q" });
        return {
          provider: "x",
          externalId: id,
          displayName: str(data.name) ?? str(data.username) ?? id,
          username: str(data.username),
          ...tokens,
          connectedAt: now,
        };
      },
      async refresh(deps: ProviderDeps, creds: ClientCredentials, account: ConnectedAccount): Promise<RefreshResult> {
        if (!account.refreshToken) throw new DistributionError({ kind: "auth_expired", message: "X refresh token yo'q — qayta ulang" });
        const now = nowOf(deps);
        // "refresh" rejimi: timeout/uzilish/5xx -> `refresh_ambiguous` (X tokenni allaqachon almashtirgan bo'lishi mumkin).
        const tokenRes = await tokenCall(deps, creds, { grant_type: "refresh_token", refresh_token: account.refreshToken }, [account.refreshToken, account.accessToken], "refresh");
        const rotated = Boolean(str(tokenRes.refresh_token));
        // MUHIM: chaqiruvchi qaytgan akkauntni YANGI access token'dan foydalanishdan OLDIN saqlashi shart.
        // Javobda refresh token bo'lmasa (rotatsiya yo'q) eskisi saqlanadi — X hujjati rotatsiya/umr haqida aniq aytmaydi (UNVERIFIED).
        return { account: { ...account, ...applyTokens(tokenRes, account, now) }, refreshTokenRotated: rotated };
      },
    },

    tokenStatus: (account, now) => getTokenStatus(account, X_TOKEN_POLICY, now),
    renderDefaultText: renderText,
    measureText: xWeightedLength,

    preflight(input: PreflightInput): ChannelCheck[] {
      const text = input.text ?? renderText(input.post);
      const linkReply = input.replyLinkPart === true;
      const out: ChannelCheck[] = input.xThread?.enabled ? threadChecks(text, input.xThread.numbering, linkReply ? 1 : 0) : [textCheck({ text, used: xWeightedLength(text), limit: X_TEXT_MAX, unitLabel: "birlik" })];
      if (!input.xThread?.enabled && hasThreadSeparator(text)) {
        out.push(check({ id: "x.thread.separator", group: "text", status: "warn", title: "Zanjir ajratgichi", message: "Matnda «---» satri bor, lekin zanjir (thread) rejimi o'chiq — bitta tvitda shunday qoladi" }));
      }
      if (findUrls(text).length > 0 || linkReply) {
        out.push(
          check({
            id: "config.cost",
            group: "config",
            status: "warn",
            title: "Narx",
            message: `URL'li post qimmatroq: $${X_PRICE_POST_WITH_URL_USD.toFixed(3)} (oddiy post $${X_PRICE_POST_USD.toFixed(3)}) — narx sahifasi bo'yicha, sana ko'rsatilmagan (UNVERIFIED)${linkReply ? "; havola javob tvitida" : ""}`,
            value: `$${X_PRICE_POST_WITH_URL_USD.toFixed(3)}`,
            limit: null,
          }),
        );
      }
      if (input.image) {
        const img = input.image;
        const okMime = (X_IMAGE_MIMES as readonly string[]).includes(img.mime);
        out.push(check({ id: "media.format", group: "media", status: okMime ? "ok" : "error", title: "Rasm formati", message: okMime ? "Format mos" : "X: JPG, PNG, GIF yoki WEBP kerak — rasmni o'tkazing (bu yerda konvertatsiya yo'q)", value: img.mime, limit: "jpeg, png, gif, webp" }));
        out.push(check({ id: "media.size", group: "media", status: img.sizeBytes <= X_IMAGE_MAX_BYTES ? "ok" : "error", title: "Fayl hajmi", message: img.sizeBytes <= X_IMAGE_MAX_BYTES ? "Mos" : "Rasm 5 MB dan katta — siqing", value: fmtBytes(img.sizeBytes), limit: fmtBytes(X_IMAGE_MAX_BYTES) }));
      }
      if (input.media) {
        out.push(...xMediaChecks(input.media));
        out.push(
          check({
            id: "config.cost.media",
            group: "config",
            status: "warn",
            title: "Narx (media)",
            message: "Media yuklash va URL'li post X API kreditlarini ko'proq sarflashi mumkin (narx jadvali tasdiqlanmagan — UNVERIFIED); X akkauntdagi kredit/limitni tekshiring",
          }),
        );
      }
      return out;
    },

    async publish(ctx: ProviderContext, input: PublishInput): Promise<PublishResult> {
      const { deps, account } = ctx;
      assertPublicHttpsUrl(input.post.url, "Maqola havolasi");
      const http = new HostClient(deps, X_HOSTS, [account.accessToken, account.refreshToken ?? ""]);
      const ref = refine();
      const auth = { Authorization: `Bearer ${account.accessToken}` };
      const c: Ctx = { http, ref, auth, deps };
      // Eski bitta-rasm partial'i faqat bitta rasm rejimida qayta ishlatiladi (rasm/video o'zgargan bo'lsa eski media id tvitga tushmasin).
      const legacyBorn = Date.parse(input.resume?.childrenCreatedAt ?? "");
      const legacyFresh = Number.isFinite(legacyBorn) && nowOf(deps).getTime() - legacyBorn <= X_MEDIA_RESUME_MS; // eskirgan media id qayta ishlatilmaydi
      let mediaIds: string[] = input.image && legacyFresh && input.resume?.mediaId && isXMediaId(input.resume.mediaId) ? [input.resume.mediaId] : [];
      let mediaPartial: PartialRefs | undefined = mediaIds[0] ? { mediaId: mediaIds[0], childrenCreatedAt: input.resume?.childrenCreatedAt } : undefined;
      const firstPosted = Boolean(input.thread && input.thread.posted.length > 0);

      if (!firstPosted) {
        if (input.video) {
          const up = await uploadVideo(c, input.video, input.resume, input.onProgress);
          mediaIds = [up.id];
          mediaPartial = up.partial;
        } else if (input.images && input.images.length > 0) {
          const up = await uploadImages(c, input.images, input.resume, input.onProgress);
          mediaIds = up.ids;
          mediaPartial = up.partial;
        } else if (input.image && mediaIds.length === 0) {
          const bornAt = nowOf(deps).toISOString();
          const mediaId = await uploadImage(c, input.image, (id) => ({ mediaId: id, childrenCreatedAt: bornAt }));
          mediaIds = [mediaId];
          mediaPartial = { mediaId, childrenCreatedAt: bornAt };
        }
        // Tvit yaratish so'rovi ketishidan OLDIN: qator endi "publish" bosqichida (uzilsa natija noma'lum — qayta rejalanmaydi).
        await input.onProgress?.("publish", mediaPartial ?? {});
      }

      const thread = input.thread;
      if (thread) return publishThread(http, ref, auth, thread, mediaIds, mediaPartial, account.username);

      try {
        const res = await http.request({
          method: "POST",
          url: X_TWEETS_URL,
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify(buildXTweetBody(input.text, mediaIds)),
          mode: "create",
        });
        if (res.status < 200 || res.status >= 300) throw http.fail(res, "create", ref);
        const id = str(asRecord(asRecord(res.json).data).id);
        if (!id) throw new DistributionError({ kind: "outcome_unknown", status: res.status, message: "X post id qaytarmadi — qayta urinmang, profilni tekshiring" });
        return { externalId: id, url: `https://x.com/${account.username ?? "i"}/status/${id}` };
      } catch (e) {
        throw e instanceof DistributionError ? e.with({ step: "publish", partial: partialOn(e, mediaPartial ?? {}) }) : e;
      }
    },

    async remove(ctx: ProviderContext, externalId: string): Promise<void> {
      const http = new HostClient(ctx.deps, X_HOSTS, [ctx.account.accessToken]);
      const res = await http.request({ method: "DELETE", url: `${X_TWEETS_URL}/${encodeURIComponent(externalId)}`, headers: { Authorization: `Bearer ${ctx.account.accessToken}` }, mode: "safe_write" });
      if (res.status < 200 || res.status >= 300) throw http.fail(res, "safe_write", refine());
      if (asRecord(asRecord(res.json).data).deleted === false) throw new DistributionError({ kind: "validation_rejected", message: "X postni o'chirmadi (deleted=false)" });
    },
  };
  return provider;
}
