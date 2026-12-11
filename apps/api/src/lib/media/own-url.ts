import { config } from "../../config.js";
import { getSettings } from "../settings.js";

function normalisedPrefix(base: string, pathPrefix: string): URL | null {
  try {
    const u = new URL(`${base.replace(/\/+$/, "")}${pathPrefix}`);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/**
 * `url` shu blogning O'Z media manzilimi: `<API_ORIGIN>/uploads/...` yoki sozlangan R2 ochiq bazasi. Qat'iy: URL ajratiladi,
 * origin va yo'l prefiksi solishtiriladi, `..` / kodlangan nuqta segmentlari, userinfo va `\` rad etiladi.
 */
export function isOwnMediaUrlWith(url: string, prefixes: URL[]): boolean {
  if (typeof url !== "string" || url.length > 2048 || url.includes("\\")) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password || (u.protocol !== "https:" && u.protocol !== "http:")) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(u.pathname);
  } catch {
    return false;
  }
  if (decoded.split("/").some((seg) => seg === ".." || seg === ".")) return false;
  return prefixes.some((p) => u.origin === p.origin && u.pathname.startsWith(p.pathname.endsWith("/") ? p.pathname : `${p.pathname}/`) && u.pathname.length > p.pathname.length);
}

export async function ownMediaPrefixes(): Promise<URL[]> {
  const out: URL[] = [];
  const local = normalisedPrefix(config.API_ORIGIN, "/uploads/");
  if (local) out.push(local);
  try {
    const { r2 } = await getSettings();
    if (r2.enabled && r2.publicUrl) {
      const remote = normalisedPrefix(r2.publicUrl, "/");
      if (remote) out.push(remote);
    }
  } catch {
    // sozlamalar o'qilmasa faqat mahalliy yuklamalar ruxsat etiladi
  }
  return out;
}

export async function ownMediaMatcher(): Promise<(url: string) => boolean> {
  const prefixes = await ownMediaPrefixes();
  return (url) => isOwnMediaUrlWith(url, prefixes);
}

/**
 * Blogning o'z media URL'i -> saqlash kaliti (R2 yoki mahalliy `uploads/`). O'z URL'i bo'lmasa `null`.
 * X video yuklash uchun: `render` manbali video faqat URL bilan saqlangan (kalit yo'q) — baytlar kalit orqali bo'laklab o'qiladi.
 */
export async function ownMediaKey(url: string): Promise<string | null> {
  const prefixes = await ownMediaPrefixes();
  if (!isOwnMediaUrlWith(url, prefixes)) return null;
  const u = new URL(url);
  const path = decodeURIComponent(u.pathname);
  for (const p of prefixes) {
    const base = decodeURIComponent(p.pathname.endsWith("/") ? p.pathname : `${p.pathname}/`);
    if (u.origin === p.origin && path.startsWith(base) && path.length > base.length) {
      const key = path.slice(base.length);
      // `%5C` -> `\` yoki NUL: Windows'da `path.join` uni ajratgich deb hisoblaydi — kalit sifatida rad etiladi.
      return key.includes("\\") || key.includes("\0") ? null : key;
    }
  }
  return null;
}
