import { createHmac, randomInt } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { deviceAuthorization } from "better-auth/plugins";
import { eq, lt } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { deviceCode } from "../db/auth-schema.js";
import { escapeHtml } from "../telegram/format.js";
import { notifyOwner } from "./distribution/service/notify.js";
import { recordAuditSafe } from "./audit.js";
import { AUTH_CLIENT_IP_HEADER, AUTH_TOKEN_RESPONSE_HEADER, MOBILE_CLIENT_HEADER, MOBILE_CLIENT_VALUE } from "./auth-options.js";

/**
 * Parolsiz "qurilma kodi" bilan kirish (RFC 8628) — Android admin ilova uchun.
 *
 * Oqim: ilova `POST /device/code` -> foydalanuvchi veb-adminda (`/admin/qurilma`) kodni kiritadi va tasdiqlaydi ->
 * ilova `POST /device/token` bilan so'rab turadi va imzolangan bearer token'ni `set-auth-token` header'ida oladi.
 *
 * Better Auth'ning `deviceAuthorization` plagin'i o'zi yetarli emas, shu sabab ustiga qo'riqchi plagin qo'yilgan:
 *  - `/device/code` va `/device/token` faqat mobil header bilan (brauzer/begona mijoz bu oqimni ishlata olmaydi);
 *  - `/device`, `/device/approve`, `/device/deny` faqat `role === "admin"` cookie sessiyasi uchun (plagin o'zi rolni tekshirmaydi),
 *    `Authorization` header'siz, `Origin === WEB_ORIGIN` bilan, brauzer navigatsiyasisiz (anti-phishing, RFC 8628 5.4);
 *  - `/device/token` berish paytida tasdiqlagan foydalanuvchi HALI HAM admin ekanini qayta tekshiradi;
 *  - plagin `access_token` o'rniga xom (imzosiz) sessiya tokenini JSON tanasida qaytaradi — u olib tashlanadi va
 *    imzolangan token faqat `set-auth-token` header'ida beriladi (`guardAuthToken` brauzerga baribir bermaydi).
 */

export const DEVICE_CLIENT_ID = "abdusoft-android-admin";
export const DEVICE_VERIFY_PATH = "/admin/qurilma";
export const DEVICE_CODE_TTL_SECONDS = 600;
export const DEVICE_POLL_INTERVAL_SECONDS = 5;

/** 0/O/1/I/L olib tashlangan (adashtiradigan belgilar) — 31 ta belgi. */
export const USER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const USER_CODE_LENGTH = 8;

/**
 * Taxmin qilib topish amaliy emas: 31^8 ~ 8.5e11 kombinatsiya, kod 10 daqiqa yashaydi, `/device` va
 * `/device/approve|deny` IP bo'yicha daqiqasiga 10 ta bilan cheklangan (`auth-options.ts`), bir martalik,
 * tasdiqlash esa faqat admin sessiyasi bilan.
 */
export function generateUserCode(): string {
  let out = "";
  for (let i = 0; i < USER_CODE_LENGTH; i++) out += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  return out;
}

/** `ABCD-EFGH` ko'rinishi (ilova va veb ko'rsatadi). */
export function formatUserCode(code: string): string {
  const plain = normalizeUserCode(code);
  return plain.length === USER_CODE_LENGTH ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain;
}

/** Defis/bo'shliqsiz, katta harfli kod. */
export function normalizeUserCode(code: string): string {
  return code.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

const DEVICE_PATHS = new Set(["/device/code", "/device/token"]);
const ADMIN_PATHS = new Set(["/device", "/device/approve", "/device/deny"]);
const MAX_USER_AGENT = 200;

function isMobileRequest(headers: Headers | undefined): boolean {
  return headers?.get(MOBILE_CLIENT_HEADER) === MOBILE_CLIENT_VALUE;
}

function deviceError(status: "BAD_REQUEST" | "FORBIDDEN" | "UNAUTHORIZED", error: string, description: string): APIError {
  return new APIError(status, { error, error_description: description });
}

function isErrorResult(value: unknown): boolean {
  return value instanceof Error || (typeof value === "object" && value !== null && "error" in value);
}

/** Imzolangan token: cookie qiymati bilan bir xil (`token.imzo`, imzo - HMAC-SHA256 base64); bearer plagini shuni qabul qiladi. */
function signSessionToken(token: string, secret: string): string {
  return `${token}.${createHmac("sha256", secret).update(token).digest("base64")}`;
}

/** Qurilma so'rovining IP'si: `handleAuthRequest` `x-blog-client-ip` ni har doim `clientIp(c)` bilan qayta yozadi (TRUST_PROXY hisobga olingan). */
function requestMeta(headers: Headers | undefined): { ip: string; userAgent: string } {
  return {
    ip: headers?.get(AUTH_CLIENT_IP_HEADER)?.trim() || "noma'lum",
    userAgent: (headers?.get("user-agent") ?? "").slice(0, MAX_USER_AGENT),
  };
}

interface DeviceRequestInfo {
  userId: string | null;
  requestIp: string | null;
  userAgent: string | null;
  createdAt: Date;
}

async function loadRequestInfo(by: { userCode: string } | { deviceCode: string }): Promise<DeviceRequestInfo | null> {
  const condition = "userCode" in by ? eq(deviceCode.userCode, normalizeUserCode(by.userCode)) : eq(deviceCode.deviceCode, by.deviceCode);
  const [row] = await db
    .select({ userId: deviceCode.userId, requestIp: deviceCode.requestIp, userAgent: deviceCode.userAgent, createdAt: deviceCode.createdAt })
    .from(deviceCode)
    .where(condition)
    .limit(1);
  return row ?? null;
}

/** `/device/token` oldidan (kod hali bazada) saqlanadi, javobdan keyin (kod o'chirilgan bo'lishi mumkin) audit uchun o'qiladi. */
const pendingGrants = new Map<string, { ip: string | null; userAgent: string | null; prefix: string; userId: string }>();
const MAX_PENDING_GRANTS = 1000;

function codeFromBody(ctx: { body?: unknown }, key: "userCode"): string {
  const value = (ctx.body as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value : "";
}

const deviceLoginGuard = {
  id: "device-login-guard",
  hooks: {
    before: [
      {
        matcher: (ctx) => typeof ctx.path === "string" && (DEVICE_PATHS.has(ctx.path) || ADMIN_PATHS.has(ctx.path)),
        handler: createAuthMiddleware(async (ctx) => {
          const path = ctx.path;
          if (DEVICE_PATHS.has(path)) {
            const headers = ctx.request?.headers ?? ctx.headers;
            if (!isMobileRequest(headers)) throw deviceError("FORBIDDEN", "invalid_client", "Bu so'rov faqat mobil ilova uchun");
          }

          if (path === "/device/code") {
            const body = (ctx.body ?? {}) as { user_id?: unknown };
            // `user_id` — kodni oldindan boshqa foydalanuvchiga bog'lash; bizga kerak emas.
            if (body.user_id) throw deviceError("BAD_REQUEST", "invalid_request", "user_id qabul qilinmaydi");
            // Muddati o'tgan qatorlar to'planib qolmasin.
            await db.delete(deviceCode).where(lt(deviceCode.expiresAt, new Date()));
            return;
          }

          if (path === "/device/token") {
            const body = (ctx.body ?? {}) as { device_code?: unknown };
            if (typeof body.device_code !== "string") return;
            const record = await ctx.context.adapter.findOne<{ id: string; status: string; userId: string | null; userCode?: string }>({
              model: "deviceCode",
              where: [{ field: "deviceCode", value: body.device_code }],
            });
            if (record?.status !== "approved" || !record.userId) return;
            // Tasdiqlagan foydalanuvchi berish paytida ham admin bo'lishi shart (rol tasdiqdan keyin olib tashlangan bo'lishi mumkin).
            const approver = await ctx.context.internalAdapter.findUserById(record.userId);
            if (!approver || (approver as { role?: string }).role !== "admin") {
              await ctx.context.adapter.delete({ model: "deviceCode", where: [{ field: "id", value: record.id }] });
              throw deviceError("BAD_REQUEST", "access_denied", "Tasdiqlagan foydalanuvchi endi admin emas");
            }
            const info = await loadRequestInfo({ deviceCode: body.device_code });
            if (pendingGrants.size >= MAX_PENDING_GRANTS) pendingGrants.clear();
            pendingGrants.set(body.device_code, {
              ip: info?.requestIp ?? null,
              userAgent: info?.userAgent ?? null,
              prefix: normalizeUserCode(record.userCode ?? "").slice(0, 4),
              userId: record.userId,
            });
            return;
          }

          // /device, /device/approve, /device/deny — faqat brauzer cookie sessiyasi bilan, faqat veb-adminning o'zidan.
          // Phishing/XSS himoyasi (RFC 8628 5.4): bearer token bilan tasdiqlash yo'q (o'g'irlangan token bilan o'ziga qurilma
          // ulab bo'lmaydi), Origin HAR DOIM `WEB_ORIGIN` (GET ham: veb sahifa cross-origin fetch qiladi va Origin yuboradi),
          // va brauzer navigatsiyasi (havolani ochish) rad etiladi — kodni faqat admin o'zi sahifada kiritadi.
          const headers = ctx.request?.headers ?? ctx.headers;
          if (headers?.get("authorization")) {
            throw deviceError("FORBIDDEN", "access_denied", "Qurilmani faqat veb-admin sessiyasi (cookie) bilan tasdiqlash mumkin");
          }
          if (headers?.get("origin") !== config.WEB_ORIGIN) {
            throw deviceError("FORBIDDEN", "access_denied", "So'rov manbasi (Origin) ruxsat etilmagan");
          }
          if (headers?.get("sec-fetch-mode")?.toLowerCase() === "navigate") {
            throw deviceError("FORBIDDEN", "access_denied", "Brauzer navigatsiyasi bilan tasdiqlab bo'lmaydi");
          }
          const session = await getSessionFromCtx(ctx);
          if (!session) throw deviceError("UNAUTHORIZED", "unauthorized", "Avval tizimga kiring");
          if ((session.user as { role?: string }).role !== "admin") {
            throw deviceError("FORBIDDEN", "access_denied", "Qurilmani faqat admin ulay oladi");
          }
        }),
      },
    ],
    after: [
      {
        matcher: (ctx) => typeof ctx.path === "string" && (DEVICE_PATHS.has(ctx.path) || ADMIN_PATHS.has(ctx.path)),
        handler: createAuthMiddleware(async (ctx) => {
          const returned = ctx.context.returned;

          if (ctx.path === "/device/token") {
            const deviceCodeValue = typeof (ctx.body as { device_code?: unknown } | undefined)?.device_code === "string" ? (ctx.body as { device_code: string }).device_code : "";
            const grant = pendingGrants.get(deviceCodeValue);
            pendingGrants.delete(deviceCodeValue);
            if (!returned || isErrorResult(returned)) return;
            const { access_token: rawToken, ...rest } = returned as { access_token?: string };
            if (!rawToken) return;
            ctx.setHeader(AUTH_TOKEN_RESPONSE_HEADER, signSessionToken(rawToken, ctx.context.secret));
            if (grant) {
              const found = await ctx.context.internalAdapter.findSession(rawToken).catch(() => null);
              await recordAuditSafe(
                { userId: grant.userId, role: "admin", via: "web" },
                {
                  action: "device.token_issued",
                  entityType: "device",
                  entityId: found?.session.id ?? null,
                  summary: `Android qurilmaga kirish sessiyasi berildi (kod ${grant.prefix}-****)`,
                  meta: { codePrefix: grant.prefix, clientId: DEVICE_CLIENT_ID, sessionId: found?.session.id ?? null, requestIp: grant.ip, userAgent: grant.userAgent },
                },
              );
            }
            return ctx.json(rest);
          }

          if (!returned || isErrorResult(returned)) return;

          if (ctx.path === "/device/code") {
            const body = returned as { device_code: string; user_code: string; verification_uri: string };
            const meta = requestMeta(ctx.request?.headers ?? ctx.headers);
            await db.update(deviceCode).set({ requestIp: meta.ip, userAgent: meta.userAgent }).where(eq(deviceCode.deviceCode, body.device_code));
            // Anti-phishing: havolada kod YO'Q (`verification_uri_complete` faqat shartnoma moslashuvi uchun) — admin kodni telefondan o'zi kiritadi.
            return ctx.json({ ...body, user_code: formatUserCode(body.user_code), verification_uri_complete: body.verification_uri });
          }

          const session = await getSessionFromCtx(ctx);
          if (!session) return;

          if (ctx.path === "/device") {
            const userCode = (returned as { user_code?: unknown }).user_code;
            if (typeof userCode !== "string") return;
            const info = await loadRequestInfo({ userCode });
            // Faqat kodni ko'rib chiqayotgan (unga bog'langan) admin ko'radi.
            if (!info || info.userId !== session.user.id) return;
            return ctx.json({ ...(returned as object), requestIp: info.requestIp, userAgent: info.userAgent, createdAt: info.createdAt.toISOString() });
          }

          // approve / deny — audit (faqat kod prefiksi, hech qachon device_code yoki token emas)
          const approved = ctx.path === "/device/approve";
          const rawCode = codeFromBody(ctx, "userCode");
          const prefix = normalizeUserCode(rawCode).slice(0, 4);
          const info = await loadRequestInfo({ userCode: rawCode }).catch(() => null);
          await recordAuditSafe(
            { userId: session.user.id, role: "admin", via: "web" },
            {
              action: approved ? "device.approve" : "device.deny",
              entityType: "device",
              summary: approved ? `Android qurilma ulanishi tasdiqlandi (kod ${prefix}-****)` : `Android qurilma ulanishi rad etildi (kod ${prefix}-****)`,
              meta: { codePrefix: prefix, clientId: DEVICE_CLIENT_ID, requestIp: info?.requestIp ?? null, userAgent: info?.userAgent ?? null },
            },
          );
          if (approved) {
            // Admin chatiga xabar: kod/token YO'Q. Yuborilmasa ham tasdiqlash muvaffaqiyatli (`notifyOwner` xatoni yutadi).
            const where = `IP ${escapeHtml(info?.requestIp ?? "noma'lum")}, ${escapeHtml(info?.userAgent || "qurilma noma'lum")}`;
            void notifyOwner(`Yangi qurilma admin sifatida ulandi: ${where}. Siz bo'lmasangiz — darhol parolni almashtiring.`).catch(() => undefined);
          }
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

/** `lib/auth.ts` shu ro'yxatni `bearer()` dan OLDIN plagin'lar qatoriga qo'shadi. */
export function buildDeviceLoginPlugins(): BetterAuthPlugin[] {
  return [
    deviceAuthorization({
      expiresIn: `${DEVICE_CODE_TTL_SECONDS}s`,
      interval: `${DEVICE_POLL_INTERVAL_SECONDS}s`,
      generateUserCode,
      validateClient: (clientId) => clientId === DEVICE_CLIENT_ID,
      verificationUri: `${config.WEB_ORIGIN}${DEVICE_VERIFY_PATH}`,
    }),
    deviceLoginGuard,
  ];
}
