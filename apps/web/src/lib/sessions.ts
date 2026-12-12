/**
 * Akkaunt sahifasidagi sessiyalar kartasi uchun sof yordamchilar (UA tahlili, tartiblash).
 * Sessiya tokeni bu yerda hech qachon ko'rsatilmaydi — faqat bekor qilish chaqiruvi uchun xotirada turadi.
 */

export interface SessionLike {
  id: string;
  token: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Brauzer/OS'ni oddiy qoidalar bilan ajratadi; aniqlanmasa "Noma'lum qurilma". */
export function describeUserAgent(userAgent: string | null | undefined): string {
  const ua = (userAgent ?? "").trim();
  if (!ua) return "Noma'lum qurilma";
  if (/^okhttp\//i.test(ua)) return "Android ilova";

  let browser: string | null = null;
  if (/\b(Edg|EdgA|EdgiOS)\//.test(ua)) browser = "Edge";
  else if (/\b(OPR|Opera)\//.test(ua)) browser = "Opera";
  else if (/\bFirefox\/|\bFxiOS\//.test(ua)) browser = "Firefox";
  else if (/\b(Chrome|CriOS)\//.test(ua)) browser = "Chrome";
  else if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) browser = "Safari";
  else if (/\bSafari\//.test(ua)) browser = "Safari";

  let os: string | null = null;
  if (/\bAndroid\b/.test(ua)) os = "Android";
  else if (/\b(iPhone|iPad|iPod)\b/.test(ua)) os = "iOS";
  else if (/\bWindows\b/.test(ua)) os = "Windows";
  else if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) os = "macOS";
  else if (/\bCrOS\b/.test(ua)) os = "ChromeOS";
  else if (/\bLinux\b/.test(ua)) os = "Linux";

  if (browser && os) return `${browser} · ${os}`;
  return browser ?? os ?? "Noma'lum qurilma";
}

function time(value: Date | string): number {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/** Joriy sessiya birinchi, qolganlari oxirgi faollik bo'yicha (yangisi oldin). */
export function sortSessions<T extends SessionLike>(sessions: readonly T[], currentId: string | null): T[] {
  return [...sessions].sort((a, b) => {
    if (currentId) {
      if (a.id === currentId && b.id !== currentId) return -1;
      if (b.id === currentId && a.id !== currentId) return 1;
    }
    return time(b.updatedAt) - time(a.updatedAt);
  });
}
