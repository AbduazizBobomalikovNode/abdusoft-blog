import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import type { DistributionImageChoice } from "@blog/shared";
import { config } from "../../../config.js";
import { db } from "../../../db/index.js";
import { distributionImages } from "../../../db/schema.js";
import { getPreparedImage, type PreparedImage } from "../../../telegram/channel-media.js";
import { deleteStoredFile, storeProcessedFile } from "../../media/store.js";
import { getSettings } from "../../settings.js";

/**
 * Ijtimoiy rasm: postning muqovasi, bo'lmasa saytning o'zi yaratgan Open Graph rasmi (FAQAT blogning o'z veb-originidan).
 * Mavjud rasm quvuri (`getPreparedImage`: xavfsiz yuklash + JPEG) ishlatiladi, so'ng platformalarga mos qilinadi:
 * uzun tomon <= 1440 px, nisbat 4:5 .. 1.91:1 (Instagram chegarasi; markazdan kesiladi). Natija post bo'yicha keshlanadi
 * (Instagram/Threads uchun ommaviy JPEG URL — blogning o'z media saqlashida).
 */

/** `apps/web` `app/(site)/[slug]/opengraph-image` marshrutiga Next qo'shadigan hash (web `lib/json-ld.ts` `OG_IMAGE_ROUTE_SUFFIX`, testi bor). */
export const OG_IMAGE_ROUTE_SUFFIX = "19c4ir";

export const SOCIAL_IMAGE_MAX_SIDE = 1440;
export const SOCIAL_ASPECT_MIN = 4 / 5;
export const SOCIAL_ASPECT_MAX = 1.91;
const JPEG_QUALITY = 86;

export interface ImagePostRef {
  id: string;
  slug: string;
  coverUrl: string | null;
}

interface SocialImageData {
  sourceUrl: string;
  buffer: Buffer;
  mime: "image/jpeg";
  width: number;
  height: number;
  sizeBytes: number;
  fingerprint: string;
}

/** Keshdagi rasm manbasi: bitta rasm (`cover`/`og`), karusel elementi (`content` ham) yoki Reel muqovasi (`reel_cover`). */
export type SocialImageSource = "cover" | "og" | "content" | "reel_cover";
export type SocialImageOk = SocialImageData & { ok: true; source: SocialImageSource };
export type PreparedMediaImage = SocialImageOk | { ok: false; error: string };

export type SocialImageResult = (SocialImageData & { ok: true; source: "cover" | "og" }) | { ok: false; error: string };

export function ogImageSourceUrl(slug: string): string {
  return `${config.WEB_ORIGIN.replace(/\/+$/, "")}/${encodeURIComponent(slug)}/opengraph-image-${OG_IMAGE_ROUTE_SUFFIX}`;
}

/** Faqat blogning o'z veb-originidagi URL. */
export function isOwnWebOriginUrl(url: string): boolean {
  try {
    return new URL(url).origin === new URL(config.WEB_ORIGIN).origin;
  } catch {
    return false;
  }
}

export type SourceLoader = (url: string, opts?: { allowRedirect?: (url: URL) => boolean }) => Promise<PreparedImage>;
let loader: SourceLoader = getPreparedImage;
/** Faqat testlar uchun. */
export function setSocialImageLoader(next: SourceLoader | null): void {
  loader = next ?? getPreparedImage;
}

/**
 * JPEG + uzun tomon <= 1440. `targetAspect` berilsa (karusel: birinchi element nisbati) markazdan AYNAN shu nisbatga kesiladi;
 * aks holda faqat 4:5 .. 1.91:1 chegarasidan chiqqanda kesiladi.
 */
async function toSocialJpeg(input: Buffer, targetAspect?: number): Promise<{ buffer: Buffer; width: number; height: number }> {
  const meta = await sharp(input).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  let pipeline = sharp(input);
  if (w > 0 && h > 0) {
    const aspect = w / h;
    if (targetAspect !== undefined) {
      if (aspect > targetAspect + 0.005) {
        const cw = Math.max(1, Math.round(h * targetAspect));
        pipeline = pipeline.extract({ left: Math.floor((w - cw) / 2), top: 0, width: cw, height: h });
      } else if (aspect < targetAspect - 0.005) {
        const ch = Math.max(1, Math.round(w / targetAspect));
        pipeline = pipeline.extract({ left: 0, top: Math.floor((h - ch) / 2), width: w, height: ch });
      }
    } else if (aspect > SOCIAL_ASPECT_MAX) pipeline = pipeline.extract({ left: Math.floor((w - Math.floor(h * SOCIAL_ASPECT_MAX)) / 2), top: 0, width: Math.floor(h * SOCIAL_ASPECT_MAX), height: h });
    else if (aspect < SOCIAL_ASPECT_MIN) pipeline = pipeline.extract({ left: 0, top: Math.floor((h - Math.floor(w / SOCIAL_ASPECT_MIN)) / 2), width: w, height: Math.floor(w / SOCIAL_ASPECT_MIN) });
  }
  return encodeJpeg(pipeline);
}

async function encodeJpeg(pipeline: ReturnType<typeof sharp>): Promise<{ buffer: Buffer; width: number; height: number }> {
  const { data, info } = await pipeline
    .resize({ width: SOCIAL_IMAGE_MAX_SIDE, height: SOCIAL_IMAGE_MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: JPEG_QUALITY })
    .toBuffer({ resolveWithObject: true });
  return { buffer: data, width: info.width, height: info.height };
}

type FromSourceKind = "cover" | "og" | "content" | "reel_cover";

async function fromSource(kind: FromSourceKind, url: string, mode: { targetAspect?: number; noCrop?: boolean } = {}): Promise<PreparedMediaImage> {
  if (kind === "og" && !isOwnWebOriginUrl(url)) return { ok: false, error: "OG rasm manzili blogning o'z veb-originida emas" };
  // OG rasm: yo'naltirishdan keyin ham manzil blogning o'z veb-originida qolishi shart (aks holda tashqi manzilga olib ketilmasin).
  const prepared = kind === "og" ? await loader(url, { allowRedirect: (u) => isOwnWebOriginUrl(u.href) }) : await loader(url);
  if (!prepared.ok) {
    const what = kind === "og" ? "Saytning OG rasmini" : kind === "cover" ? "Muqova rasmini" : kind === "reel_cover" ? "Video muqovasini (poster)" : "Matn ichidagi rasmni";
    return { ok: false, error: `${what} olib bo'lmadi: ${prepared.error}` };
  }
  try {
    const out = mode.noCrop ? await encodeJpeg(sharp(prepared.buffer)) : await toSocialJpeg(prepared.buffer, mode.targetAspect);
    return {
      ok: true,
      source: kind,
      sourceUrl: url,
      buffer: out.buffer,
      mime: "image/jpeg",
      width: out.width,
      height: out.height,
      sizeBytes: out.buffer.byteLength,
      fingerprint: createHash("sha256").update(out.buffer).digest("hex"),
    };
  } catch {
    return { ok: false, error: "Rasmni platforma uchun tayyorlab bo'lmadi" };
  }
}

/** `none` -> `null` (rasm kerak emas). Aks holda natija yoki xato sababi. */
export async function prepareSocialImage(post: ImagePostRef, choice: DistributionImageChoice): Promise<SocialImageResult | null> {
  if (choice === "none") return null;
  const wantCover = choice === "cover" || choice === "auto";
  const wantOg = choice === "og" || choice === "auto";
  let lastError = "Rasm manbasi yo'q";
  if (wantCover) {
    if (post.coverUrl) {
      const res = (await fromSource("cover", post.coverUrl)) as SocialImageResult;
      if (res.ok) return res;
      lastError = res.error;
    } else if (choice === "cover") {
      return { ok: false, error: "Postda muqova rasmi yo'q" };
    }
  }
  if (wantOg) {
    const res = (await fromSource("og", ogImageSourceUrl(post.slug))) as SocialImageResult;
    if (res.ok) return res;
    lastError = choice === "auto" && post.coverUrl ? `${lastError}; ${res.error}` : res.error;
  }
  return { ok: false, error: lastError };
}

/** Karusel elementi (post rasmi): `cover`/`content` — postdagi rasm URL'i, `og` — saytning o'z OG rasmi. */
export interface CarouselSourceItem {
  url: string;
  kind: "cover" | "og" | "content";
}

/**
 * Karusel rasmlari. `crop: "first"` (Instagram): HAMMASI birinchi (muvaffaqiyatli tayyorlangan) elementning chegaralangan (4:5..1.91:1) nisbatiga
 * markazdan kesiladi (Meta karuselni birinchi rasm bo'yicha kesadi — shu nisbatni oldindan o'zimiz beramiz). `crop: "none"` (Threads): faqat
 * JPEG + uzun tomon <= 1440, nisbat o'zgarmaydi. Natija element tartibida; xato element `ok:false`.
 */
export async function prepareCarouselImages(items: readonly CarouselSourceItem[], opts: { crop: "first" | "none" } = { crop: "first" }): Promise<PreparedMediaImage[]> {
  const out: PreparedMediaImage[] = [];
  let target: number | undefined;
  for (const item of items) {
    const mode = opts.crop === "none" ? { noCrop: true } : target === undefined ? {} : { targetAspect: target };
    const res = await fromSource(item.kind, item.url, mode);
    if (opts.crop === "first" && res.ok && target === undefined && res.height > 0) target = res.width / res.height;
    out.push(res);
  }
  return out;
}

/** Reel muqovasi: asosiy videoning `posterUrl`i JPEG'ga o'tkaziladi (KESILMAYDI — video nisbatida qoladi). */
export async function prepareReelCover(posterUrl: string): Promise<PreparedMediaImage> {
  return fromSource("reel_cover", posterUrl, { noCrop: true });
}

/** Rasm manbasi (yuklamasdan): ko'rsatish uchun URL. */
export function imageSourcePreview(post: ImagePostRef, choice: DistributionImageChoice): { source: "cover" | "og" | "none"; url: string | null } {
  if (choice === "none") return { source: "none", url: null };
  if (choice === "cover" || (choice === "auto" && post.coverUrl)) return post.coverUrl ? { source: "cover", url: post.coverUrl } : { source: "none", url: null };
  return { source: "og", url: ogImageSourceUrl(post.slug) };
}

/** Blogning o'z media saqlashidagi ommaviy bazasi (R2 yoki `API_ORIGIN/uploads`) — oldindan ko'rishda "keyin saqlanadi" URL uchun. */
export async function publicMediaBase(): Promise<string> {
  const { r2 } = await getSettings();
  return r2.enabled && r2.publicUrl ? r2.publicUrl.replace(/\/+$/, "") : `${config.API_ORIGIN.replace(/\/+$/, "")}/uploads`;
}

/**
 * Instagram/Threads uchun ommaviy JPEG URL: bir xil rasm (xesh bo'yicha) qayta saqlanmaydi. Eski keshlar BU YERDA o'chirilmaydi
 * (karusel/Reel bir nechta rasmni ketma-ket keshlaydi; yuborish davomida oldingisini o'chirib yubormaslik uchun) — faqat `last_used_at`
 * yangilanadi; eskirgan qatorlarni tozalash alohida ish (keyingi bosqich).
 * Faqat YUBORISH paytida chaqiriladi (oldindan ko'rishda fayl yozilmaydi).
 */
export async function ensurePublicImageUrl(postId: string, image: SocialImageOk): Promise<string> {
  const byFingerprint = and(eq(distributionImages.postId, postId), eq(distributionImages.fingerprint, image.fingerprint));
  const [existing] = await db.update(distributionImages).set({ lastUsedAt: new Date() }).where(byFingerprint).returning();
  if (existing) return existing.url;
  const stored = await storeProcessedFile({ buffer: image.buffer, ext: "jpg", mime: "image/jpeg", width: image.width, height: image.height });
  const [row] = await db
    .insert(distributionImages)
    .values({ postId, sourceKind: image.source, sourceUrl: image.sourceUrl, fingerprint: image.fingerprint, storageKey: stored.key, url: stored.url, width: image.width, height: image.height, sizeBytes: image.sizeBytes })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [again] = await db.update(distributionImages).set({ lastUsedAt: new Date() }).where(byFingerprint).returning();
    await deleteStoredFile(stored.key).catch(() => undefined);
    if (again) return again.url;
    throw new Error("Rasm keshini yozib bo'lmadi");
  }
  return stored.url;
}

export async function cachedPublicImageUrl(postId: string, fingerprint: string): Promise<string | null> {
  const [row] = await db.select().from(distributionImages).where(and(eq(distributionImages.postId, postId), eq(distributionImages.fingerprint, fingerprint))).limit(1);
  return row?.url ?? null;
}
