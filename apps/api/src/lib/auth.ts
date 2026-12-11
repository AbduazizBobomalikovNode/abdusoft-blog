import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins";
import { config, isProduction } from "../config.js";
import { db, fullSchema } from "../db/index.js";
import { buildAuthAdvanced, buildAuthRateLimit } from "./auth-options.js";
import { buildDeviceLoginPlugins } from "./device-login.js";
import { PASSWORD_RESET_TTL_SECONDS, onPasswordResetCompleted, sendPasswordResetLink } from "./password-reset.js";
import { getSettings } from "./settings.js";

// GitHub OAuth provider'ni betterAuth BOOT vaqtida ro'yxatga oladi (better-auth
// dinamik provider almashtirishni qo'llab-quvvatlamaydi) — shu sabab bu yerda
// top-level await bilan bir marta o'qiladi (env yoki DB, `getSettings()` orqali
// birlashtirilgan holda). Agar admin keyinroq DB'da clientId/clientSecret'ni
// o'zgartirsa, o'zgarish `GET /admin/settings`da `github.restartRequired: true`
// bayrog'i orqali ko'rinadi — server qayta ishga tushirilgach kuchga kiradi.
const bootSettings = await getSettings();

/** `routes/admin-settings.ts` shu qiymatlarni joriy (saqlangan) qiymat bilan solishtirib `restartRequired`ni hisoblaydi. */
export const bootedGithubConfig = {
  clientId: bootSettings.github.clientId,
  clientSecret: bootSettings.github.clientSecret,
};

const githubEnabled = bootSettings.github.providerEnabled;

// Claude konnektori (MCP) plagin'lari faqat bayroq yoqilganda YUKLANADI (dinamik import) — o'chiq bo'lsa ularning
// modullari ham import qilinmaydi va Better Auth avvalgidek plagin'siz ishlaydi.
const mcpPlugins = config.MCP_ENABLED ? (await import("./mcp/plugins.js")).buildMcpPlugins() : [];

export const auth = betterAuth({
  baseURL: config.API_ORIGIN,
  secret: config.BETTER_AUTH_SECRET,
  trustedOrigins: [config.WEB_ORIGIN],
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: fullSchema,
  }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    // Parolni tiklash (faqat admin, Telegram orqali): token/muddat/bir martalik ishlatish — Better Auth'niki.
    // Havolani yuborish `lib/password-reset.ts`da. Muvaffaqiyatli tiklashda barcha sessiyalar tugatiladi.
    sendResetPassword: sendPasswordResetLink,
    resetPasswordTokenExpiresIn: PASSWORD_RESET_TTL_SECONDS,
    revokeSessionsOnPasswordReset: true,
    onPasswordReset: onPasswordResetCompleted,
  },
  socialProviders: githubEnabled
    ? {
        github: {
          clientId: bootSettings.github.clientId,
          clientSecret: bootSettings.github.clientSecret,
        },
      }
    : undefined,
  user: {
    additionalFields: {
      role: {
        type: "string",
        defaultValue: "user",
        input: false,
      },
    },
  },
  // Rate limit: IP faqat `lib/auth-handler.ts` qo'yadigan header'dan olinadi (TRUST_PROXY hisobga olinadi).
  rateLimit: buildAuthRateLimit(),
  advanced: buildAuthAdvanced(isProduction),
  // Claude konnektori (MCP): faqat MCP_ENABLED=true bo'lganda. O'chiq bo'lsa ularning plagin'lari ro'yxatga olinmaydi.
  // Bearer: mobil admin ilova `Authorization: Bearer <imzolangan sessiya tokeni>` bilan kiradi. `requireSignature` —
  // faqat imzolangan (cookie qiymati bilan bir xil) token qabul qilinadi. Token javob header'ini faqat mobil so'rov
  // oladi (`lib/auth-handler.ts` `guardAuthToken`).
  // Qurilma kodi bilan kirish (`lib/device-login.ts`) `bearer()` dan OLDIN turadi: `/device/token` javobiga imzolangan
  // `set-auth-token` ni o'zi qo'yadi (guardAuthToken uni baribir faqat mobil so'rovga qoldiradi).
  plugins: [...mcpPlugins, ...buildDeviceLoginPlugins(), bearer({ requireSignature: true })],
});

export type Auth = typeof auth;
