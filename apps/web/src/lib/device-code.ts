/**
 * Qurilma kodi (Android admin ilovani ulash) uchun sof mantiq: kiritilgan kodni me'yorlash va API xatolarini
 * o'zbekcha xabarga aylantirish. Server `apps/api/src/lib/device-login.ts` bilan bir xil alifbo/uzunlik.
 */

export const USER_CODE_LENGTH = 8;

/** Defis/bo'shliqlarni olib tashlaydi, katta harfga o'tkazadi, 8 belgigacha qirqadi. */
export function normalizeUserCode(input: string): string {
  return input.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, USER_CODE_LENGTH);
}

/** `ABCD-EFGH` ko'rinishi (to'liq bo'lmasa — mavjud qismi). */
export function formatUserCode(input: string): string {
  const code = normalizeUserCode(input);
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export function isCompleteUserCode(input: string): boolean {
  return normalizeUserCode(input).length === USER_CODE_LENGTH;
}

/** Better Auth qurilma endpoint'lari xatosi (`{ error, error_description }`) -> foydalanuvchiga xabar. */
export function describeDeviceError(status: number, error: string | undefined): string {
  if (error === "expired_token") return "Kodning muddati tugagan. Ilovada yangi kod oling.";
  if (error === "invalid_request") return "Bunday kod topilmadi yoki u allaqachon ishlatilgan.";
  if (status === 401) return "Sessiya tugagan. Qayta kiring.";
  if (status === 403) return "Qurilmani faqat admin ulay oladi.";
  if (status === 429) return "Juda ko'p urinish. Birozdan keyin qayta urinib ko'ring.";
  return "Amalni bajarib bo'lmadi. Qayta urinib ko'ring.";
}

/** Kod so'ragan qurilma haqida API (`GET /api/auth/device`) qaytaradigan ma'lumot. */
export interface DeviceRequestInfo {
  requestIp?: string | null;
  userAgent?: string | null;
  createdAt?: string | null;
}

/** "N soniya/daqiqa oldin". Noto'g'ri sana yoki kelajakdagi vaqt — 0 soniya. */
export function describeAge(createdAt: string | null | undefined, now: number = Date.now()): string {
  const ms = createdAt ? now - new Date(createdAt).getTime() : Number.NaN;
  const seconds = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
  if (seconds < 120) return `${seconds} soniya oldin`;
  return `${Math.round(seconds / 60)} daqiqa oldin`;
}

/** "So'rov: IP …, qurilma …, N soniya oldin" — admin tasdiqlashdan oldin ko'radi. */
export function describeDeviceRequest(info: DeviceRequestInfo, now: number = Date.now()): string {
  const ip = info.requestIp?.trim() || "noma'lum";
  const ua = info.userAgent?.trim() || "noma'lum";
  return `So'rov: IP ${ip}, qurilma ${ua}, ${describeAge(info.createdAt, now)}`;
}

export const DEVICE_PHISHING_WARNING =
  "Faqat o'zingiz hozir telefoningizda ko'rib turgan kodni tasdiqlang. Kimdir sizga kod yoki havola yuborgan bo'lsa — RAD ETING.";
