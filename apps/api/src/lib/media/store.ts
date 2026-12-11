import { createReadStream } from "node:fs";
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { S3Client } from "@aws-sdk/client-s3";
import { nanoid } from "nanoid";
import sanitizeHtml from "sanitize-html";
import sharp from "sharp";
import { config } from "../../config.js";
import { getSettings, onSettingsChange, type MergedSettings } from "../settings.js";

const dirname = path.dirname(fileURLToPath(import.meta.url));
/** Mahalliy fallback saqlash joyi — R2 sozlanmagan bo'lsa shu yerga yoziladi. */
export const uploadsDir = path.resolve(dirname, "../../../.data/uploads");

const MAX_WIDTH = 1600;
const WEBP_QUALITY = 82;

export interface ProcessedFile {
  buffer: Buffer;
  ext: string;
  mime: string;
  width: number | null;
  height: number | null;
}

const PASSTHROUGH_MIME = new Set(["image/gif", "image/svg+xml"]);

/** SVG uchun ruxsat etilgan teglar — `script`, `foreignObject`, `iframe`, `style` va h.k. chiqarib tashlanadi. */
const SVG_ALLOWED_TAGS = [
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "line",
  "polygon",
  "polyline",
  "rect",
  "text",
  "tspan",
  "defs",
  "lineargradient",
  "radialgradient",
  "stop",
  "clippath",
  "mask",
  "symbol",
  "marker",
  "title",
  "desc",
];

/** Barcha SVG teglariga ruxsat etilgan umumiy prezentatsiya atributlari (jonli skript/tashqi havola qoldirmaydi). */
const SVG_ALLOWED_ATTRIBUTES = [
  "id",
  "class",
  "width",
  "height",
  "viewbox",
  "xmlns",
  "preserveaspectratio",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-opacity",
  "stroke-dasharray",
  "opacity",
  "transform",
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "points",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "font-family",
  "font-size",
  "text-anchor",
  "clip-path",
  "mask",
];

/**
 * SVG faylni tozalaydi — o'zi rasm formatiga o'xshasa ham, ijro etiladigan XML
 * bo'lgani uchun `<script>`, `on*` hodisa atributlari, `<foreignObject>` (ichiga
 * HTML joylashtirish mumkin) va tashqi manbalarga havolalar (`href`/`xlink:href`)
 * saqlangan (stored) XSS vektori bo'lishi mumkin — admin sessiyasi phishing
 * qilingan taqdirda ham xavfsiz bo'lishi uchun bularning barchasi olib tashlanadi.
 */
function sanitizeSvg(input: Buffer): Buffer {
  const clean = sanitizeHtml(input.toString("utf8"), {
    allowedTags: SVG_ALLOWED_TAGS,
    allowedAttributes: { "*": SVG_ALLOWED_ATTRIBUTES },
    allowedSchemes: [],
    allowVulnerableTags: false,
    // href/xlink:href, style va boshqa ro'yxatda yo'q atributlar butunlay olib tashlanadi.
    parser: { xmlMode: true, decodeEntities: true },
  });
  return Buffer.from(clean, "utf8");
}

/**
 * Rasmni qayta ishlaydi: auto-orient, max kenglik 1600px (aspekt saqlangan
 * holda), webp'ga aylantirish (gif/svg bundan mustasno — o'zgarishsiz qoladi,
 * lekin svg avval `sanitizeSvg` orqali tozalanadi).
 */
export async function processImage(input: Buffer, mime: string): Promise<ProcessedFile> {
  if (PASSTHROUGH_MIME.has(mime)) {
    const isSvg = mime === "image/svg+xml";
    const buffer = isSvg ? sanitizeSvg(input) : input;

    let width: number | null = null;
    let height: number | null = null;

    try {
      const metadata = await sharp(buffer).metadata();
      width = metadata.width ?? null;
      height = metadata.height ?? null;
    } catch {
      // SVG'lar uchun sharp har doim ham o'lcham bera olmaydi — jim o'tkazamiz.
    }

    const ext = isSvg ? "svg" : "gif";
    return { buffer, ext, mime, width, height };
  }

  const image = sharp(input).rotate();
  const metadata = await image.metadata();
  const resized = (metadata.width ?? 0) > MAX_WIDTH ? image.resize({ width: MAX_WIDTH }) : image;
  const { data, info } = await resized
    .webp({ quality: WEBP_QUALITY })
    .toBuffer({ resolveWithObject: true });

  return { buffer: data, ext: "webp", mime: "image/webp", width: info.width, height: info.height };
}

function buildKey(ext: string, prefix = ""): string {
  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${prefix}${yyyy}/${mm}/${nanoid()}.${ext}`;
}

let cachedClient: { client: S3Client; accountId: string; accessKeyId: string; secretAccessKey: string } | null = null;

// R2 sozlamalari (admin panelda) o'zgarganda eski S3 klient keshini bekor qiladi
// — keyingi chaqiriqda yangi credential'lar bilan qayta yaratiladi.
onSettingsChange((settings) => {
  if (
    cachedClient &&
    (cachedClient.accountId !== settings.r2.accountId ||
      cachedClient.accessKeyId !== settings.r2.accessKeyId ||
      cachedClient.secretAccessKey !== settings.r2.secretAccessKey)
  ) {
    cachedClient = null;
  }
});

async function getS3Client(r2: MergedSettings["r2"]): Promise<S3Client> {
  if (cachedClient && cachedClient.accountId === r2.accountId && cachedClient.accessKeyId === r2.accessKeyId) {
    return cachedClient.client;
  }

  const { S3Client } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${r2.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: r2.accessKeyId,
      secretAccessKey: r2.secretAccessKey,
    },
  });
  cachedClient = { client, accountId: r2.accountId, accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey };
  return client;
}

/** Qayta ishlangan faylni R2 (agar sozlangan bo'lsa) yoki mahalliy diskka yozadi. */
export async function storeProcessedFile(
  file: ProcessedFile,
): Promise<{ key: string; url: string }> {
  const key = buildKey(file.ext);
  const { r2 } = await getSettings();

  if (r2.enabled) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await getS3Client(r2);
    await client.send(
      new PutObjectCommand({
        Bucket: r2.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mime,
      }),
    );
    return { key, url: `${r2.publicUrl}/${key}` };
  }

  const filePath = path.join(uploadsDir, key);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, file.buffer);
  return { key, url: `${config.API_ORIGIN}/uploads/${key}` };
}

export async function deleteStoredFile(key: string): Promise<void> {
  const { r2 } = await getSettings();

  if (r2.enabled) {
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await getS3Client(r2);
    await client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
    return;
  }

  const filePath = path.join(uploadsDir, key);
  await unlink(filePath).catch(() => {
    // Fayl allaqachon yo'q bo'lishi mumkin — e'tiborsiz qoldiramiz.
  });
}

/**
 * Video natijalari (MP4, GIF, ko'rik kadrlari) uchun: fayl XOTIRAGA to'liq o'qilmaydi — mahalliy nusxalanadi yoki R2'ga oqim (stream) bilan
 * yuboriladi. Kalit `video/` prefiksi ostida (rasmlar kutubxonasidan alohida "tur"), URL esa rasmlardagi kabi saqlash qatlamidan keladi.
 * Hajm chegarasini TEKSHIRISH chaqiruvchining ishi.
 */
export async function storeFileFromPath(input: { path: string; ext: string; mime: string; keyPrefix?: string }): Promise<{ key: string; url: string; size: number }> {
  const key = buildKey(input.ext, input.keyPrefix ?? "video/");
  const { size } = await stat(input.path);
  const { r2 } = await getSettings();

  if (r2.enabled) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await getS3Client(r2);
    await client.send(
      new PutObjectCommand({
        Bucket: r2.bucket,
        Key: key,
        Body: createReadStream(input.path),
        ContentLength: size,
        ContentType: input.mime,
      }),
    );
    return { key, url: `${r2.publicUrl}/${key}`, size };
  }

  const filePath = path.join(uploadsDir, key);
  await mkdir(path.dirname(filePath), { recursive: true });
  // Vaqtinchalik nom -> rename: yiqilish yarim yozilgan "yakuniy" faylni qoldirmaydi.
  const tmpPath = `${filePath}.tmp-${nanoid(8)}`;
  try {
    await copyFile(input.path, tmpPath);
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
  return { key, url: `${config.API_ORIGIN}/uploads/${key}`, size };
}

/**
 * Saqlash qatlamidagi obyektlar (kalit va oxirgi o'zgarish vaqti), `prefix` ostida. Yetim qoldiqlarni topish uchun (`runRetention`):
 * mahalliy papka yoki R2 (`ListObjectsV2`, ko'pi bilan 5000 ta). `.tmp-` qoldiqlari ham ro'yxatga kiradi.
 */
export async function listStoredObjects(prefix: string): Promise<Array<{ key: string; modifiedAt: Date }>> {
  const { r2 } = await getSettings();
  const out: Array<{ key: string; modifiedAt: Date }> = [];
  if (r2.enabled) {
    const { ListObjectsV2Command } = await import("@aws-sdk/client-s3");
    const client = await getS3Client(r2);
    let token: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await client.send(new ListObjectsV2Command({ Bucket: r2.bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }));
      for (const o of res.Contents ?? []) if (o.Key) out.push({ key: o.Key, modifiedAt: o.LastModified ?? new Date() });
      if (!res.IsTruncated || !res.NextContinuationToken) break;
      token = res.NextContinuationToken;
    }
    return out;
  }
  const walk = async (dir: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) out.push({ key: path.relative(uploadsDir, full).split(path.sep).join("/"), modifiedAt: (await stat(full)).mtime });
    }
  };
  await walk(path.join(uploadsDir, prefix));
  return out;
}

/** Saqlangan faylni o'qiydi (R2 yoki mahalliy): kichik fayllar uchun (masalan ko'rik kadrlarini vosita javobiga qo'shish). */
export async function readStoredFile(key: string): Promise<Buffer | null> {
  const { r2 } = await getSettings();
  try {
    if (r2.enabled) {
      const { GetObjectCommand } = await import("@aws-sdk/client-s3");
      const client = await getS3Client(r2);
      const res = await client.send(new GetObjectCommand({ Bucket: r2.bucket, Key: key }));
      const bytes = await res.Body?.transformToByteArray();
      return bytes ? Buffer.from(bytes) : null;
    }
    return await readFile(path.join(uploadsDir, key));
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------- egasining o'z MP4 videosi (brauzer/curl to'g'ridan-to'g'ri R2'ga yuklaydi)

/** Egasi yuklagan videolar uchun kalit prefiksi. HECH QACHON `video/` ostida emas: `sweepRunnerOrphans` u yerdagi noma'lum obyektlarni soatda bir o'chiradi. */
export const UPLOAD_VIDEO_PREFIX = "upload-video/";

/** Yangi yuklash kaliti: `upload-video/YYYY/MM/<nanoid>.mp4`. */
export function newUploadVideoKey(): string {
  return buildKey("mp4", UPLOAD_VIDEO_PREFIX);
}

/** Shu kalitning ommaviy URL'i — rasmlardagi kabi (R2 ochiq bazasi yoki mahalliy `/uploads/`). */
export async function publicUrlForKey(key: string): Promise<string> {
  const { r2 } = await getSettings();
  return r2.enabled ? `${r2.publicUrl}/${key}` : `${config.API_ORIGIN}/uploads/${key}`;
}

/** R2 sozlanganmi (to'g'ridan-to'g'ri yuklash faqat R2'da ishlaydi). */
export async function isR2Enabled(): Promise<boolean> {
  return (await getSettings()).r2.enabled;
}

/**
 * Faqat imzolash uchun alohida mijoz: SDK standarti (`WHEN_SUPPORTED`) URL'ga bo'sh tananing `x-amz-checksum-crc32` qiymatini qo'shib qo'yadi va R2 haqiqiy yuklashni `BadDigest` bilan rad etadi.
 * `WHEN_REQUIRED` bilan URL'da checksum parametrlari bo'lmaydi.
 */
let cachedPresignClient: { client: S3Client; key: string } | null = null;
async function getPresignClient(r2: MergedSettings["r2"]): Promise<S3Client> {
  const key = `${r2.accountId}:${r2.accessKeyId}:${r2.secretAccessKey}`;
  if (cachedPresignClient && cachedPresignClient.key === key) return cachedPresignClient.client;
  const { S3Client } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${r2.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  cachedPresignClient = { client, key };
  return client;
}

export const PRESIGN_EXPIRES_SECONDS = 30 * 60;

/**
 * R2'ga `PUT` uchun imzolangan URL: `Content-Type: video/mp4` va aniq `Content-Length` imzoga kiradi (boshqa tur/hajm bilan yuborilsa R2 rad etadi).
 * Faqat R2; sozlanmagan bo'lsa `null`.
 */
export async function presignPut(input: { key: string; size: number; contentType?: string; expiresInSeconds?: number }): Promise<{ url: string; headers: Record<string, string>; expiresAt: Date } | null> {
  const { r2 } = await getSettings();
  if (!r2.enabled) return null;
  const contentType = input.contentType ?? "video/mp4";
  const expiresIn = input.expiresInSeconds ?? PRESIGN_EXPIRES_SECONDS;
  const { PutObjectCommand } = await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  const client = await getPresignClient(r2);
  const url = await getSignedUrl(client, new PutObjectCommand({ Bucket: r2.bucket, Key: input.key, ContentType: contentType, ContentLength: input.size }), {
    expiresIn,
    signableHeaders: new Set(["content-type", "content-length"]),
  });
  return { url, headers: { "Content-Type": contentType }, expiresAt: new Date(Date.now() + expiresIn * 1000) };
}

/** Obyektni yangi kalitga nusxalaydi (R2 `CopyObject` yoki mahalliy fayl); manba o'z joyida qoladi. */
export async function copyStored(srcKey: string, destKey: string): Promise<void> {
  const { r2 } = await getSettings();
  if (r2.enabled) {
    const { CopyObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await getS3Client(r2);
    await client.send(new CopyObjectCommand({ Bucket: r2.bucket, Key: destKey, CopySource: `${r2.bucket}/${srcKey.split("/").map(encodeURIComponent).join("/")}` }));
    return;
  }
  const dest = path.join(uploadsDir, destKey);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(path.join(uploadsDir, srcKey), dest);
}

/** Obyektning hajmi va turi (R2 `HeadObject` yoki mahalliy fayl); yo'q bo'lsa `null`. */
export async function headStored(key: string): Promise<{ size: number; contentType: string | null } | null> {
  const { r2 } = await getSettings();
  try {
    if (r2.enabled) {
      const { HeadObjectCommand } = await import("@aws-sdk/client-s3");
      const client = await getS3Client(r2);
      const res = await client.send(new HeadObjectCommand({ Bucket: r2.bucket, Key: key }));
      return { size: res.ContentLength ?? 0, contentType: res.ContentType ?? null };
    }
    const s = await stat(resolveUploadPath(key));
    return { size: s.size, contentType: null };
  } catch {
    return null;
  }
}

/** Mahalliy saqlash yo'li: kalit `uploads/` dan tashqariga chiqmasligi shart (`\`, NUL va `..` rad etiladi). */
export function resolveUploadPath(key: string): string {
  if (key.includes("\\") || key.includes("\0")) throw new Error("Noto'g'ri saqlash kaliti");
  const full = path.resolve(uploadsDir, key);
  if (!full.startsWith(uploadsDir + path.sep)) throw new Error("Saqlash kaliti uploads papkasidan tashqarida");
  return full;
}

/** Obyektning `[offset, offset+length)` oralig'ini o'qiydi (R2 `Range` yoki mahalliy fayl); fayl oxirida qisqa bo'lishi mumkin. Xato bo'lsa tashlaydi. */
export async function readStoredRange(key: string, offset: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const { r2 } = await getSettings();
  if (r2.enabled) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await getS3Client(r2);
    const res = await client.send(new GetObjectCommand({ Bucket: r2.bucket, Key: key, Range: `bytes=${offset}-${offset + length - 1}` }));
    const bytes = await res.Body?.transformToByteArray();
    if (bytes && bytes.length > length) throw new Error(`R2 so'ralganidan ko'p bayt qaytardi (${bytes.length} > ${length})`);
    return bytes ? Buffer.from(bytes) : Buffer.alloc(0);
  }
  const fh = await open(resolveUploadPath(key), "r");
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}
