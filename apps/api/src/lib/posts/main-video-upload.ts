import { createHmac, timingSafeEqual } from "node:crypto";
import type { PostMainVideo } from "@blog/shared";
import { config } from "../../config.js";
import { Mp4ProbeError, probeMp4 } from "../media/mp4-probe.js";
import { sql } from "drizzle-orm";
import { copyStored, deleteStoredFile, headStored, isR2Enabled, listStoredObjects, newUploadVideoKey, PRESIGN_EXPIRES_SECONDS, presignPut, publicUrlForKey, readStoredRange, UPLOAD_VIDEO_PREFIX } from "../media/store.js";
import { consumeRateLimit } from "../rate-limit.js";
import { parseStoredMainVideo } from "./main-video.js";
import { checkExpectedUpdatedAt, type PostRow } from "./shared.js";
import { db } from "../../db/index.js";
import { posts } from "../../db/schema.js";
import { authorizeEdit, updatePost } from "./write.js";
import { fail, isAdminActor, ok, type Actor, type ServiceResult } from "./types.js";

/**
 * Egasining O'Z MP4 videosi: brauzer/curl to'g'ridan-to'g'ri R2'ga `PUT` qiladi (fayl API orqali o'tmaydi), keyin "complete" chaqiruvi
 * obyektni tekshiradi (`HEAD` + `moov` tahlili) va `posts.main_video` ga yozadi. Faqat admin; faqat R2.
 */

const TOKEN_VERSION = 1;
/** Hech bir yozuv ishora qilmagan yuklangan video obyektlari shu yoshdan keyin o'chiriladi (yuklash URL'i 30 daqiqa; 6 soat — katta zaxira). */
export const UPLOAD_ORPHAN_AGE_MS = 6 * 60 * 60_000;

/** Yuklash tokeni PUT URL'i tugagandan keyin yana shuncha vaqt "complete" uchun yaroqli (sekin 300 MB PUT boshlangan vaqtida tugamasa ham yakunlash mumkin). */
export const COMPLETE_GRACE_SECONDS = 2 * 60 * 60;
/** Token oynasi (PUT muddati + zaxira) supurgi yoshidan kichik bo'lishi shart: aks holda tasdiqlanmagan obyekt "complete"dan oldin o'chirilishi mumkin. */
export const UPLOAD_TOKEN_WINDOW_MS = (PRESIGN_EXPIRES_SECONDS + COMPLETE_GRACE_SECONDS) * 1000;
if (UPLOAD_TOKEN_WINDOW_MS >= UPLOAD_ORPHAN_AGE_MS) throw new Error("UPLOAD_TOKEN_WINDOW_MS must stay below UPLOAD_ORPHAN_AGE_MS");

/** Bir foydalanuvchi uchun soatiga yuklash boshlash soni. */
const START_LIMIT_PER_HOUR = 30;

/** `BETTER_AUTH_SECRET`dan ALOHIDA maqsad uchun hosil qilingan kalit (xom sirning o'zi imzolashda ishlatilmaydi). */
function tokenKey(): Buffer {
  return createHmac("sha256", config.BETTER_AUTH_SECRET).update("blog:main-video-upload-token:v1").digest();
}

export interface UploadTokenPayload {
  v: number;
  /** post id */
  p: string;
  /** saqlash kaliti */
  k: string;
  /** e'lon qilingan hajm (bayt) */
  s: number;
  /** foydalanuvchi id */
  u: string;
  /** tugash vaqti (epoch soniya) */
  e: number;
}

const b64 = (buf: Buffer): string => buf.toString("base64url");

export function signUploadToken(payload: Omit<UploadTokenPayload, "v">): string {
  const body = b64(Buffer.from(JSON.stringify({ v: TOKEN_VERSION, ...payload })));
  return `${body}.${b64(createHmac("sha256", tokenKey()).update(body).digest())}`;
}

/** Imzosi to'g'ri bo'lsa yukni qaytaradi (tugash vaqti ALOHIDA tekshiriladi); aks holda `null`. */
export function verifyUploadToken(token: string): UploadTokenPayload | null {
  if (typeof token !== "string" || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts as [string, string];
  const expected = createHmac("sha256", tokenKey()).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<UploadTokenPayload>;
    if (p.v !== TOKEN_VERSION || typeof p.p !== "string" || typeof p.k !== "string" || typeof p.s !== "number" || typeof p.u !== "string" || typeof p.e !== "number") return null;
    if (!p.k.startsWith(UPLOAD_VIDEO_PREFIX) || !/^upload-video\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.mp4$/.test(p.k)) return null;
    return p as UploadTokenPayload;
  } catch {
    return null;
  }
}

export interface StartUploadResult {
  putUrl: string;
  headers: Record<string, string>;
  uploadToken: string;
  expiresAt: string;
  maxBytes: number;
}

function adminOnly(actor: Actor): ServiceResult<string> {
  if (!isAdminActor(actor) || !actor.userId) return fail("forbidden", "Faqat admin o'z videosini yuklay oladi");
  return ok(actor.userId);
}

/** `POST /admin/posts/:id/main-video/upload` va MCP `create_main_video_upload`. */
export async function startMainVideoUpload(actor: Actor, postId: string, size: unknown): Promise<ServiceResult<StartUploadResult>> {
  const admin = adminOnly(actor);
  if (!admin.ok) return admin;
  const authorized = await authorizeEdit(actor, postId);
  if (!authorized.ok) return authorized;
  const max = config.MAIN_VIDEO_MAX_BYTES;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1) return fail("bad_request", "Fayl hajmi (bayt) musbat butun son bo'lishi kerak", { code: "bad_size" });
  if (size > max) return fail("bad_request", `Fayl juda katta: eng ko'pi bilan ${max} bayt (${Math.floor(max / 1024 / 1024)} MB)`, { code: "too_large", maxBytes: max });
  if (!(await isR2Enabled())) return fail("conflict", "Video yuklash faqat R2 saqlash sozlanganda ishlaydi", { code: "r2_required" });
  const limited = consumeRateLimit(`main-video-upload:${admin.data}`, START_LIMIT_PER_HOUR, 3_600_000);
  if (!limited.allowed) return fail("rate_limited", "Video yuklash juda tez-tez boshlanmoqda, keyinroq urinib ko'ring", { code: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds });

  const key = newUploadVideoKey();
  const signed = await presignPut({ key, size });
  if (!signed) return fail("conflict", "Video yuklash faqat R2 saqlash sozlanganda ishlaydi", { code: "r2_required" });
  const token = signUploadToken({ p: postId, k: key, s: size, u: admin.data, e: Math.floor(signed.expiresAt.getTime() / 1000) + COMPLETE_GRACE_SECONDS });
  return ok({ putUrl: signed.url, headers: signed.headers, uploadToken: token, expiresAt: signed.expiresAt.toISOString(), maxBytes: max });
}

export interface CompleteUploadResult {
  updatedAt: string;
  mainVideo: PostMainVideo;
  warnings: string[];
  /** `true` — shu token bilan allaqachon bajarilgan edi (hech narsa qayta yozilmadi). */
  alreadyApplied: boolean;
}

/**
 * Tasdiqlangan obyekt uchun YANGI yakuniy kalit: yuklash kalitidan HMAC bilan aniqlanadi (sir bilan, shuning uchun PUT URL egasi uni bilmaydi),
 * shu sababli takroriy "complete" xuddi shu kalitni topadi (idempotent). Yuklash kaliti bilan bir xil `upload-video/YYYY/MM/` prefiksi.
 */
export function finalKeyFor(uploadKey: string): string {
  const id = createHmac("sha256", tokenKey()).update(`final:${uploadKey}`).digest("base64url").slice(0, 21);
  return uploadKey.replace(/[^/]+\.mp4$/, `${id}.mp4`);
}

async function rejectAndDelete(key: string, status: "bad_type" | "size_mismatch" | Mp4ProbeError["code"], message: string): Promise<ServiceResult<never>> {
  await deleteStoredFile(key).catch(() => undefined);
  return fail("unprocessable", message, { code: status });
}

/** `POST /admin/posts/:id/main-video/upload/complete` va MCP `complete_main_video_upload`. */
export async function completeMainVideoUpload(actor: Actor, postId: string, input: { uploadToken: string; expectedUpdatedAt: string }): Promise<ServiceResult<CompleteUploadResult>> {
  const admin = adminOnly(actor);
  if (!admin.ok) return admin;
  const payload = verifyUploadToken(input.uploadToken);
  if (!payload) return fail("bad_request", "Yuklash tokeni yaroqsiz", { code: "bad_token" });
  if (payload.p !== postId || payload.u !== admin.data) return fail("forbidden", "Bu yuklash tokeni boshqa post yoki foydalanuvchiniki", { code: "token_mismatch" });
  const authorized = await authorizeEdit(actor, postId);
  if (!authorized.ok) return authorized;
  const post: PostRow = authorized.data;

  // Takroriy chaqiruv: shu kalit allaqachon yozilgan (token muddati o'tgan bo'lsa ham) — hech narsa o'zgarmaydi.
  const current = parseStoredMainVideo(post.mainVideo);
  if (current?.source === "upload" && current.key === finalKeyFor(payload.k)) {
    return ok({ updatedAt: post.updatedAt.toISOString(), mainVideo: current, warnings: [], alreadyApplied: true });
  }
  if (payload.e * 1000 < Date.now()) return fail("bad_request", "Yuklash tokeni muddati tugagan, yuklashni qaytadan boshlang", { code: "token_expired" });

  const conflict = await checkExpectedUpdatedAt(db, post, input.expectedUpdatedAt);
  if (conflict) return conflict;

  const head = await headStored(payload.k);
  if (!head) return fail("conflict", "Fayl hali yuklanmagan (yoki yuklash tugamagan)", { code: "upload_missing" });
  if (head.size !== payload.s) return rejectAndDelete(payload.k, "size_mismatch", `Yuklangan fayl hajmi e'lon qilinganiga mos emas (${head.size} != ${payload.s}); fayl o'chirildi`);
  if (head.size > config.MAIN_VIDEO_MAX_BYTES) return rejectAndDelete(payload.k, "size_mismatch", "Yuklangan fayl chegaradan katta; fayl o'chirildi");
  if (head.contentType !== null && head.contentType.toLowerCase().split(";")[0]?.trim() !== "video/mp4") return rejectAndDelete(payload.k, "bad_type", "Yuklangan fayl turi video/mp4 emas; fayl o'chirildi");

  let info;
  try {
    info = await probeMp4((offset, length) => readStoredRange(payload.k, offset, length), head.size);
  } catch (error) {
    if (error instanceof Mp4ProbeError) return rejectAndDelete(payload.k, error.code, `Video qabul qilinmadi: ${error.message}; fayl o'chirildi`);
    throw error;
  }

  // Tasdiqlangan baytlarni yangi kalitga ko'chiramiz: hali amalda bo'lgan PUT URL'i tasdiqlangan obyektni endi o'zgartira olmaydi.
  const finalKey = finalKeyFor(payload.k);
  await copyStored(payload.k, finalKey);
  const mainVideo: PostMainVideo = {
    source: "upload",
    key: finalKey,
    url: await publicUrlForKey(finalKey),
    posterUrl: null,
    width: info.width,
    height: info.height,
    seconds: info.seconds,
    mime: "video/mp4",
  };
  const updated = await updatePost(
    actor,
    postId,
    { expectedUpdatedAt: input.expectedUpdatedAt },
    {
      mainVideo,
      forceSnapshot: true,
      audit: { action: "post.update", summary: "Asosiy video yuklandi", meta: { fields: ["mainVideo"], source: "upload", bytes: head.size } },
    },
  );
  if (!updated.ok) {
    await deleteStoredFile(finalKey).catch(() => undefined);
    return updated;
  }
  await deleteStoredFile(payload.k).catch(() => undefined);
  return ok({ updatedAt: updated.data.updatedAt, mainVideo, warnings: info.warnings, alreadyApplied: false });
}

/**
 * `upload-video/` ostidagi, `UPLOAD_ORPHAN_AGE_MS`dan eski va hech bir postning `main_video->>'key'` qiymati bo'lmagan obyektlarni o'chiradi.
 * Chiqindi qutisidagi postlar ham "ishora" hisoblanadi (tiklanganda video yo'qolmasin). O'chirilganlar sonini qaytaradi.
 */
export async function sweepUploadedVideos(now: Date = new Date()): Promise<number> {
  const rows = await db.select({ key: sql<string>`${posts.mainVideo}->>'key'` }).from(posts).where(sql`${posts.mainVideo}->>'key' is not null`);
  const referenced = new Set(rows.map((r) => r.key));
  let removed = 0;
  for (const o of await listStoredObjects(UPLOAD_VIDEO_PREFIX)) {
    if (referenced.has(o.key) || now.getTime() - o.modifiedAt.getTime() < UPLOAD_ORPHAN_AGE_MS) continue;
    await deleteStoredFile(o.key).catch(() => undefined);
    removed++;
  }
  return removed;
}
