import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type ErrorHandler } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { config } from "./config.js";
import { handleAuthRequest } from "./lib/auth-handler.js";
import { uploadsDir } from "./lib/media/store.js";
import { adminRoute } from "./routes/admin.js";
import { commentItemRoute } from "./routes/comment-item.js";
import { postCommentsRoute } from "./routes/comments.js";
import { healthRoute } from "./routes/health.js";
import { meRoute } from "./routes/me.js";
import { postsRoute } from "./routes/posts.js";
import { siteRoute } from "./routes/site.js";
import { staffInvitesRoute } from "./routes/staff-invites.js";
import { tagsRoute } from "./routes/tags.js";
import { mountTelegramWebhook } from "./telegram/bot.js";

export const app = new Hono();

/** Postgres `22P02` (invalid_text_representation, masalan noto'g'ri UUID) — drizzle xatoni `cause`ga o'raydi. */
function isInvalidTextRepresentation(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth += 1) {
    if ((current as { code?: unknown }).code === "22P02") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export const appErrorHandler: ErrorHandler = (error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  if (isInvalidTextRepresentation(error)) return c.json({ error: "Noto'g'ri so'rov parametrlari" }, 400);
  console.error(error);
  return c.text("Internal Server Error", 500);
};

app.onError(appErrorHandler);

app.use(logger());
app.use(async (c, next) => {
  // `/uploads/*` o'zining CSP sandbox + nosniff + CORP header'larini pastda
  // o'rnatadi (media rasmlarni web origin'idan <img> bilan yuklash uchun
  // `Cross-Origin-Resource-Policy: cross-origin` kerak). `secureHeaders()`
  // header'larni `next()`dan KEYIN `ctx.res.headers.set(...)` bilan qo'yadi —
  // bu ichkarida o'rnatilgan qiymatlarni har doim qayta yozib yuboradi
  // (masalan CORP'ni yana `same-origin`ga qaytaradi). Shu sabab bu marshrut
  // uchun global secureHeaders() umuman ishlatilmaydi, qolgan hamma joyda esa
  // avvalgidek qat'iy sozlamalar saqlanadi.
  if (c.req.path.startsWith("/uploads/")) return next();
  return secureHeaders()(c, next);
});
app.use(
  "*",
  cors({
    origin: config.WEB_ORIGIN,
    credentials: true,
    // Brauzer cross-origin javobda faqat shu header'larni JS'ga ko'rsatadi: admin panel
    // 429 javobidagi `Retry-After`ni o'qib, "qancha kutish kerak"ligini aytadi.
    exposeHeaders: ["Retry-After"],
  }),
);

// Claude konnektori (MCP) qo'riqchilari — faqat MCP_ENABLED=true; o'chiq bo'lsa hech narsa ro'yxatga olinmaydi.
// (dinamik import: bayroq o'chiq bo'lsa MCP modullari umuman yuklanmaydi)
const mcpHttp = config.MCP_ENABLED ? await import("./lib/mcp/http.js") : null;
mcpHttp?.mountMcpPreAuth(app);

app.on(["GET", "POST"], "/api/auth/*", (c) => handleAuthRequest(c));

app.use("/uploads/*", async (c, next) => {
  // SVG upload'lar (sharp orqali o'tmaydigan passthrough fayllar) shu papkadan
  // to'g'ridan-to'g'ri xizmat qilinadi — yuklashda tozalangan bo'lsa ham
  // (lib/media/store.ts), qo'shimcha himoya qatlami sifatida ijro etuvchi
  // kontekstni butunlay o'chirib qo'yamiz (sandbox + strict CSP).
  c.header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  );
  c.header("X-Content-Type-Options", "nosniff");
  // Global `secureHeaders()` (yuqorida) `Cross-Origin-Resource-Policy: same-origin`
  // qo'yadi, bu esa web (localhost:3000) dan API (localhost:4000) orqali
  // xizmat qilinadigan rasmlarni <img> bilan yuklashni bloklaydi
  // (ERR_BLOCKED_BY_RESPONSE.NotSameOrigin). Media faqat shu marshrut uchun
  // cross-origin qiladi — boshqa marshrutlarda global qat'iy qiymat saqlanadi.
  c.header("Cross-Origin-Resource-Policy", "cross-origin");
  await next();
});
app.use(
  "/uploads/*",
  serveStatic({
    root: uploadsDir,
    rewriteRequestPath: (path) => path.replace(/^\/uploads/, ""),
  }),
);

app.route("/health", healthRoute);
app.route("/me", meRoute);
app.route("/posts", postsRoute);
app.route("/posts", postCommentsRoute);
app.route("/comments", commentItemRoute);
app.route("/tags", tagsRoute);
app.route("/site", siteRoute);
app.route("/staff/invites", staffInvitesRoute);
app.route("/admin", adminRoute);
// Video: GitHub runner endpoints (`VIDEO_ENABLED=true` va `VIDEO_RUNNER=github`); o'chiq bo'lsa marshrut ham, modul ham yo'q.
if (config.VIDEO_ENABLED && config.VIDEO_RUNNER === "github") {
  const { runnerVideoRoute } = await import("./routes/runner-video.js");
  app.route("/runner/video", runnerVideoRoute);
}
mountTelegramWebhook(app);
mcpHttp?.mountMcp(app);

export type AppType = typeof app;
