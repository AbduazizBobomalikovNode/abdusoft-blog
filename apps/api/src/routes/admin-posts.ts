import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ChannelPreviewRequestSchema,
  ChannelScheduleBodySchema,
  ChannelPlanSchema,
  ChannelSelectionSchema,
  ChannelSendRequestSchema,
  CreateChannelVersionBodySchema,
  CreatePostBodySchema,
  ExpectedUpdatedAtSchema,
  MainVideoUploadCompleteBodySchema,
  MainVideoUploadStartBodySchema,
  PublishPostBodySchema,
  RequestChangesBodySchema,
  SchedulePostBodySchema,
  SetChannelChoiceBodySchema,
  TrashListQuerySchema,
  UpdateChannelVersionBodySchema,
  UpdatePostBodySchema,
} from "@blog/shared";
import { requireRole } from "../lib/require-admin.js";
import { adminDocBodyLimit, chain } from "../lib/body-limit.js";
import {
  actorFromAdminUser,
  approvePost,
  archivePost,
  authorizeEdit,
  cancelChannelSend,
  scheduleChannelSend,
  createPost,
  findPost,
  getPostDetail,
  getRevision,
  listRevisions,
  restoreRevision,
  listPosts,
  listTrash,
  purgePost,
  restoreFromTrash,
  trashPost,
  mineSummary,
  previewPost,
  publishPost,
  requestPostChanges,
  requireAdminActor,
  schedulePost,
  submitPostForReview,
  unpublishPost,
  updatePost,
  type Actor,
  type PostRow,
} from "../lib/posts/index.js";
import type { SendChannelPostResult } from "../telegram/channel-send.js";
import { computeChannelPreflight, summarizePreflightErrors } from "../telegram/channel-preflight.js";
import { parseStoredChoice } from "../telegram/channel-choice.js";
import {
  clearChannelChoiceAudited,
  createChannelVersionAudited,
  deleteChannelVersionAudited,
  resyncChannelCaptionAudited,
  setChannelChoiceAudited,
  updateChannelVersionAudited,
} from "../telegram/channel-admin.js";
import { previewChannelPost, queueChannelSend, sendToChannelAudited } from "../telegram/channel-actions.js";
import { getChannelStatus } from "../lib/posts/channel-status.js";
import { listChannelVersions } from "../telegram/channel-version-service.js";
import { getTelegramRefForPost, refreshTelegraphMirror } from "../telegram/publish.js";
import { completeMainVideoUpload, startMainVideoUpload } from "../lib/posts/main-video-upload.js";
import { errorResponse } from "./service-response.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function actorOf(c: Context): Actor {
  return actorFromAdminUser(c.get("adminUser"), "web");
}

/**
 * Holat o'tishlarining ixtiyoriy `expectedUpdatedAt`i (tana yoki — DELETE uchun — query). Tana yo'q/boshqa shaklda
 * bo'lsa e'tiborsiz qoldiriladi (eski mijozlar o'zgarmaydi); faqat BERILGAN lekin noto'g'ri qiymat `400`.
 */
async function readExpectedUpdatedAt(c: Context): Promise<{ expectedUpdatedAt?: string } | { response: Response }> {
  const raw = await c.req.json().catch(() => null);
  const fromBody =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>).expectedUpdatedAt
      : undefined;
  const candidate = fromBody ?? c.req.query("expectedUpdatedAt");
  if (candidate === undefined || candidate === null) return {};
  const parsed = ExpectedUpdatedAtSchema.safeParse(candidate);
  if (!parsed.success) return { response: c.json({ error: "Noto'g'ri so'rov tanasi" }, 400) };
  return { expectedUpdatedAt: parsed.data };
}

/** Kanal endpoint'lari uchun post qidiruvi (404 tekshiruvi chaqiruvchida). */
function loadPostOr404(id: string) {
  return findPost(id);
}


/**
 * Hono'ning fluent (zanjirlangan) marshrut tur chiqarishini buzmaslik uchun
 * (middleware'ni `.post(path, middleware, handler)` ko'rinishida uchinchi
 * argument sifatida berish `c.req.param()` turini `string | undefined`ga
 * kengaytirib yuborardi) — admin-only tekshiruvi alohida middleware EMAS,
 * handler ICHIDA chaqiriladigan oddiy tekshiruv sifatida amalga oshiriladi.
 */
function forbidUnlessAdmin(c: Context): Response | null {
  const adminUser = c.get("adminUser");
  if (adminUser.role !== "admin") {
    return c.json({ error: "Forbidden" }, 403);
  }
  return null;
}

/**
 * Kanal versiyalarini TAYYORLASH (ro'yxat/yaratish/tahrirlash/o'chirish, ko'rinish, preflight, belgi)
 * ruxsati: admin — doim; xodim — FAQAT o'z posti uchun, yozish amallari esa faqat `draft`/`changes_requested`
 * holatida (`in_review`da versiyalar xodim uchun faqat o'qish). Kanalga YUBORISH bu yerda hech qachon xodimga ochilmaydi.
 */
function guardChannelPrep(c: Context, post: PostRow, access: "read" | "write"): Response | null {
  const me = c.get("adminUser");
  if (me.role === "admin") return null;
  if (post.createdBy !== me.id) {
    return c.json({ error: "Faqat o'z postlaringiz uchun kanal versiyasini tayyorlay olasiz" }, 403);
  }
  if (access === "write" && post.status !== "draft" && post.status !== "changes_requested") {
    return c.json({ error: "Post ko'rib chiqishda yoki chop etilgan — kanal versiyalari hozir faqat o'qish uchun" }, 409);
  }
  return null;
}

const STATUS_VALUES = [
  "all",
  "draft",
  "in_review",
  "changes_requested",
  "scheduled",
  "published",
  "archived",
] as const;

const ListQuerySchema = z.object({
  status: z.enum(STATUS_VALUES).default("all"),
  q: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(MAX_LIMIT).default(DEFAULT_LIMIT),
});



function toLifecycleSummary(post: PostRow) {
  return {
    id: post.id,
    slug: post.slug,
    status: post.status,
    publishedAt: post.publishedAt?.toISOString() ?? null,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    pinned: post.pinned,
    updatedAt: post.updatedAt.toISOString(),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `sendPostToChannel`/`sendVersionToChannel` xatosini HTTP javobiga aylantiradi. */
function sendFailureResponse(c: Context, result: Extract<SendChannelPostResult, { ok: false }>): Response {
  switch (result.reason) {
    case "not_found":
      return c.json({ error: "Topilmadi" }, 404);
    case "version_not_found":
      return c.json({ error: "Versiya topilmadi" }, 404);
    case "not_published":
      return c.json({ error: "Faqat chop etilgan post kanalga yuboriladi" }, 409);
    case "telegram_disabled":
      return c.json({ error: "Telegram bot yoki kanal sozlanmagan" }, 409);
    case "invalid_combo":
      return c.json({ error: "Bu uzunlik ushbu rejim uchun mos emas" }, 400);
    case "no_media":
      return c.json({ error: "🖼 Rasmli rejim uchun postda kover yoki band ichida rasm bo'lishi kerak" }, 400);
    case "preflight_failed":
      return c.json(
        {
          error: `Telegram cheklovlari bajarilmagan: ${result.preflight ? summarizePreflightErrors(result.preflight) : ""}`,
          preflight: result.preflight,
        },
        422,
      );
    default:
      return c.json({ error: "Post allaqachon kanalga yuborilgan — replaceExisting bilan qayta yuboring" }, 409);
  }
}


/** `publish`/`approve` ixtiyoriy tanasi: `sendToChannel: true` bo'lsa postda belgilangan versiya bo'lishi shart (aks holda 400). */
async function parsePublishBody(
  c: Context,
  postId: string,
): Promise<{ sendToChannel: boolean; expectedUpdatedAt?: string } | { response: Response }> {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = PublishPostBodySchema.safeParse(raw ?? {});
  if (!parsed.success) return { response: c.json({ error: "Noto'g'ri so'rov tanasi" }, 400) };
  const expectedUpdatedAt = parsed.data.expectedUpdatedAt;
  if (!parsed.data.sendToChannel) return { sendToChannel: false, expectedUpdatedAt };
  const post = await loadPostOr404(postId);
  if (post && !parseStoredChoice(post.channelChoice)) {
    return { response: c.json({ error: "Postda belgilangan kanal versiyasi yo'q" }, 400) };
  }
  return { sendToChannel: true, expectedUpdatedAt };
}

/** Hujjat tashiydigan so'rovlar: `PATCH /:id` (post tahriri) va kanal versiyasini yaratish/tahrirlash. Qolganlariga chegara qo'llanmaydi. */
const CARRIES_DOCUMENT = (c: Context): boolean => {
  const path = new URL(c.req.url).pathname.replace(/\/+$/, "");
  if (c.req.method === "PATCH") return /^\/admin\/posts\/[^/]+$/.test(path) || /^\/admin\/posts\/[^/]+\/channel\/versions\/[^/]+$/.test(path);
  return c.req.method === "POST" && /^\/admin\/posts\/[^/]+\/channel\/versions$/.test(path);
};

const POSTS_GUARD = requireRole("admin", "staff");
const POSTS_BODY_LIMIT = adminDocBodyLimit(CARRIES_DOCUMENT);

export const adminPostsRoute = new Hono()
  // Bitta middleware (rol tekshiruvi + hujjat tanasi chegarasi): marshrut jadvali `main` bilan bir xil qoladi.
  .use("*", chain(POSTS_GUARD, POSTS_BODY_LIMIT))
  .get("/mine/summary", async (c) => c.json(await mineSummary(actorOf(c))))
  // Chiqindi qutisi (faqat admin): `/trash` marshrutlari `/:id`dan OLDIN ro'yxatga olinadi.
  .get("/trash", async (c) => {
    const parsed = TrashListQuerySchema.safeParse({ page: c.req.query("page"), limit: c.req.query("limit") });
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov parametrlari" }, 400);
    const result = await listTrash(actorOf(c), parsed.data);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/trash/:id/restore", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Topilmadi" }, 404);
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const result = await restoreFromTrash(actor, id, expected);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .delete("/trash/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Topilmadi" }, 404);
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const result = await purgePost(actor, id, expected);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json({ ok: true });
  })
  .get("/", async (c) => {
    const parsed = ListQuerySchema.safeParse({
      status: c.req.query("status") ?? undefined,
      q: c.req.query("q"),
      page: c.req.query("page"),
      limit: c.req.query("limit"),
    });

    if (!parsed.success) {
      return c.json({ error: "Noto'g'ri so'rov parametrlari" }, 400);
    }

    return c.json(await listPosts(actorOf(c), parsed.data));
  })
  .post("/", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CreatePostBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Noto'g'ri so'rov tanasi" }, 400);
    }

    const result = await createPost(actorOf(c), { title: parsed.data.title });
    if (!result.ok) return c.json({ error: result.error.message }, 500);
    return c.json(result.data, 201);
  })
  .get("/:id", async (c) => {
    const result = await getPostDetail(actorOf(c), c.req.param("id"));
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/:id/telegram/telegraph", async (c) => {
    const forbidden = forbidUnlessAdmin(c);
    if (forbidden) return forbidden;
    const id = c.req.param("id");
    const post = await loadPostOr404(id);
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    if (post.status !== "published") {
      return c.json({ error: "Faqat chop etilgan post uchun Telegraph mirror yaratiladi" }, 409);
    }

    await refreshTelegraphMirror(id);
    const ref = await getTelegramRefForPost(id);
    return c.json({ telegraphUrl: ref?.telegraphUrl ?? null });
  })
  .post("/:id/channel/preview", async (c) => {
    const id = c.req.param("id");
    const prepPost = await loadPostOr404(id);
    if (!prepPost) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, prepPost, "read");
    if (forbidden) return forbidden;
    const body = await c.req.json().catch(() => null);
    const parsed = ChannelPreviewRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "mode va variant (yoki versionId) majburiy (mode: media|text)" }, 400);

    // Rejalashtirish paytida post hali chop etilmagan bo'ladi — ko'rinish baribir quriladi.
    const preview = await previewChannelPost(id, parsed.data);
    if (!preview.ok) {
      if (preview.reason === "not_found") return c.json({ error: "Topilmadi" }, 404);
      if (preview.reason === "version_not_found") return c.json({ error: "Versiya topilmadi" }, 404);
      if (preview.reason === "not_published") {
        return c.json({ error: "Faqat chop etilgan post uchun kanal ko'rinishi tayyorlanadi" }, 409);
      }
      if (preview.reason === "invalid_combo") {
        return c.json({ error: "Bu uzunlik ushbu rejim uchun mos emas" }, 400);
      }
      // no_media
      return c.json({ error: "🖼 Rasmli rejim uchun postda kover yoki band ichida rasm bo'lishi kerak" }, 400);
    }

    return c.json({
      mode: preview.computed.mode,
      variant: preview.computed.variant,
      versionId: preview.computed.versionId,
      captionHtml: preview.computed.captionHtml,
      visibleLength: preview.computed.visibleLength,
      limit: preview.computed.limit,
      truncated: preview.computed.truncated,
      media: preview.computed.media,
      alreadySent: preview.alreadySent,
      channel: preview.channel,
    });
  })
  .post("/:id/channel/preflight", async (c) => {
    const id = c.req.param("id");
    const prepPost = await loadPostOr404(id);
    if (!prepPost) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, prepPost, "read");
    if (forbidden) return forbidden;
    const body = await c.req.json().catch(() => null);
    const parsed = ChannelSelectionSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "mode va variant (yoki versionId) majburiy" }, 400);

    // `forPlan: true` — rejalashtirish tekshiruvi: post chop etilgan bo'lishi shart emas, avtomatik rejada rasm yo'qligi ogohlantirish.
    const forPlan = (body as { forPlan?: unknown } | null)?.forPlan === true;
    const result = await computeChannelPreflight(id, parsed.data, {
      requirePublished: !forPlan,
      planFallback: forPlan && !("versionId" in parsed.data),
    });
    if (!result.ok) {
      if (result.reason === "not_found") return c.json({ error: "Topilmadi" }, 404);
      if (result.reason === "version_not_found") return c.json({ error: "Versiya topilmadi" }, 404);
      return c.json({ error: "Bu uzunlik ushbu rejim uchun mos emas" }, 400);
    }
    return c.json(result.preflight);
  })
  .get("/:id/channel/status", async (c) => {
    const post = await loadPostOr404(c.req.param("id"));
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, post, "read");
    if (forbidden) return forbidden;
    return c.json(await getChannelStatus(post));
  })
  .put("/:id/channel/schedule", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const body = await c.req.json().catch(() => null);
    const parsed = ChannelScheduleBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi", issues: parsed.error.issues }, 400);
    const { expectedUpdatedAt, ...selection } = parsed.data;
    const hasSelection = selection.useChoice !== undefined || selection.mode !== undefined || selection.variant !== undefined || selection.versionId !== undefined;
    const plan = ChannelPlanSchema.safeParse({ ...(hasSelection ? selection : { sendAt: selection.sendAt, useChoice: true }), delayMinutes: 0 });
    if (!plan.success) return c.json({ error: "Noto'g'ri kanal rejasi", issues: plan.error.issues }, 400);
    const result = await scheduleChannelSend(actor, c.req.param("id"), { plan: plan.data, expectedUpdatedAt });
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .delete("/:id/channel/schedule", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const result = await cancelChannelSend(actor, c.req.param("id"), expected);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .get("/:id/channel/versions", async (c) => {
    const post = await loadPostOr404(c.req.param("id"));
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, post, "read");
    if (forbidden) return forbidden;
    return c.json(await listChannelVersions(post));
  })
  .post("/:id/channel/versions", async (c) => {
    const post = await loadPostOr404(c.req.param("id"));
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, post, "write");
    if (forbidden) return forbidden;
    const body = await c.req.json().catch(() => null);
    const parsed = CreateChannelVersionBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi", issues: parsed.error.issues }, 400);
    const result = await createChannelVersionAudited(actorOf(c), post, parsed.data);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json(result.data, 201);
  })
  .patch("/:id/channel/versions/:vid", async (c) => {
    const vid = c.req.param("vid");
    if (!UUID_RE.test(vid)) return c.json({ error: "Versiya topilmadi" }, 404);
    const post = await loadPostOr404(c.req.param("id"));
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, post, "write");
    if (forbidden) return forbidden;
    const body = await c.req.json().catch(() => null);
    const parsed = UpdateChannelVersionBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi", issues: parsed.error.issues }, 400);
    const result = await updateChannelVersionAudited(actorOf(c), post, vid, parsed.data);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json(result.data);
  })
  .delete("/:id/channel/versions/:vid", async (c) => {
    const vid = c.req.param("vid");
    if (!UUID_RE.test(vid)) return c.json({ error: "Versiya topilmadi" }, 404);
    const post = await loadPostOr404(c.req.param("id"));
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, post, "write");
    if (forbidden) return forbidden;
    const result = await deleteChannelVersionAudited(actorOf(c), post, vid);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true, clearedChoice: result.data.clearedChoice });
  })
  .put("/:id/channel/choice", async (c) => {
    const post = await loadPostOr404(c.req.param("id"));
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, post, "write");
    if (forbidden) return forbidden;
    const body = await c.req.json().catch(() => null);
    const parsed = SetChannelChoiceBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri tanlov", issues: parsed.error.issues }, 400);
    const result = await setChannelChoiceAudited(actorOf(c), post, parsed.data, c.get("adminUser").id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ choice: result.choice });
  })
  .delete("/:id/channel/choice", async (c) => {
    const post = await loadPostOr404(c.req.param("id"));
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const forbidden = guardChannelPrep(c, post, "write");
    if (forbidden) return forbidden;
    await clearChannelChoiceAudited(actorOf(c), post);
    return c.json({ ok: true });
  })
  .post("/:id/channel/send", async (c) => {
    const forbidden = forbidUnlessAdmin(c);
    if (forbidden) return forbidden;
    const id = c.req.param("id");
    const post = await loadPostOr404(id);
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    if (post.status !== "published") {
      return c.json({ error: "Faqat chop etilgan post kanalga yuboriladi" }, 409);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = ChannelSendRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "mode va variant (yoki versionId) majburiy (mode: media|text)" }, 400);

    // Preflight `sendPostToChannel`/`sendVersionToChannel` ichida server tomonida ishlaydi — o'tmasa 422 va HECH NARSA yuborilmaydi.
    const result = await sendToChannelAudited(actorOf(c), id, parsed.data);

    if (!result.ok) return sendFailureResponse(c, result);
    return c.json(result);
  })
  .post("/:id/channel/resync-caption", async (c) => {
    const forbidden = forbidUnlessAdmin(c);
    if (forbidden) return forbidden;
    const id = c.req.param("id");
    const post = await loadPostOr404(id);
    if (!post) return c.json({ error: "Topilmadi" }, 404);

    // Post hali kanalga yuborilmagan bo'lsa — jimgina hech narsa qilmaydi
    // (`editChannelCaptionForPost` ichida tekshiriladi), shu sabab bu yerda
    // 409 tashlamaymiz: tugma faqat "allaqachon yuborilgan" holatda ko'rinadi.
    await resyncChannelCaptionAudited(actorOf(c), id);
    return c.json({ ok: true });
  })
  .get("/:id/preview", async (c) => {
    const result = await previewPost(actorOf(c), c.req.param("id"));
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .get("/:id/revisions", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Topilmadi" }, 404);
    const result = await listRevisions(actorOf(c), id);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .get("/:id/revisions/:rid", async (c) => {
    const id = c.req.param("id");
    const rid = c.req.param("rid");
    if (!UUID_RE.test(id)) return c.json({ error: "Topilmadi" }, 404);
    if (!UUID_RE.test(rid)) return c.json({ error: "Revision topilmadi" }, 404);
    const result = await getRevision(actorOf(c), id, rid);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/:id/revisions/:rid/restore", async (c) => {
    const id = c.req.param("id");
    const rid = c.req.param("rid");
    if (!UUID_RE.test(id)) return c.json({ error: "Topilmadi" }, 404);
    if (!UUID_RE.test(rid)) return c.json({ error: "Revision topilmadi" }, 404);
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const rawBody = await c.req.json().catch(() => null);
    const restoreSlug =
      rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>).restoreSlug
        : undefined;
    if (restoreSlug !== undefined && typeof restoreSlug !== "boolean") {
      return c.json({ error: "Noto'g'ri so'rov tanasi" }, 400);
    }
    const result = await restoreRevision(actorOf(c), id, rid, { ...expected, restoreSlug });
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  // Egasi o'z MP4 videosi (faqat admin; staff 403): R2'ga to'g'ridan-to'g'ri yuklash uchun imzolangan URL va yakunlash.
  .post("/:id/main-video/upload", async (c) => {
    const denied = forbidUnlessAdmin(c);
    if (denied) return denied;
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Topilmadi" }, 404);
    const parsed = MainVideoUploadStartBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi", issues: parsed.error.issues }, 400);
    const result = await startMainVideoUpload(actorOf(c), id, parsed.data.size);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/:id/main-video/upload/complete", async (c) => {
    const denied = forbidUnlessAdmin(c);
    if (denied) return denied;
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Topilmadi" }, 404);
    const parsed = MainVideoUploadCompleteBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi", issues: parsed.error.issues }, 400);
    const result = await completeMainVideoUpload(actorOf(c), id, parsed.data);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .patch("/:id", async (c) => {
    const actor = actorOf(c);
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const parsed = UpdatePostBodySchema.safeParse(body);
    if (!parsed.success) {
      // Eski tartib: avval 404/403/409, keyin 400.
      const access = await authorizeEdit(actor, id);
      if (!access.ok) return errorResponse(c, access.error);
      // `issues` — debug uchun: qaysi maydon nega rad etilganini ko'rsatadi
      // (masalan avtosaqlash bo'sh `slug` yuborsa, `zod` xatosi shu yerda ko'rinadi).
      return c.json({ error: "Noto'g'ri so'rov tanasi", issues: parsed.error.issues }, 400);
    }

    // `overwrite` — maydon emas, parametr: xodim cheklovi va jurnal "maydonlar" ro'yxatiga kirmaydi. Faqat `expectedUpdatedAt`siz
    // (haqiqiy "almashtirish") va tezlik cheklovi bilan hisobga olinadi (qarang `OVERWRITE_SNAPSHOT_WINDOW_MS`).
    const { overwrite, ...fields } = parsed.data;
    const result = await updatePost(actor, id, fields, overwrite && !fields.expectedUpdatedAt ? { overwriteSnapshot: true } : {});
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/:id/submit", async (c) => {
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const result = await submitPostForReview(actorOf(c), c.req.param("id"), expected);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json({
      id: result.data.id,
      status: result.data.status,
      submittedAt: result.data.submittedAt?.toISOString() ?? null,
      updatedAt: result.data.updatedAt.toISOString(),
    });
  })
  .post("/:id/approve", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const id = c.req.param("id");
    const wants = await parsePublishBody(c, id);
    if ("response" in wants) return wants.response;
    const result = await approvePost(actor, id, { expectedUpdatedAt: wants.expectedUpdatedAt });
    if (!result.ok) return errorResponse(c, result.error);

    const channelSend = wants.sendToChannel ? await queueChannelSend(id) : undefined;
    return c.json({ ...toLifecycleSummary(result.data), channel: result.data.channel, ...(channelSend ? { channelSend } : {}) });
  })
  .post("/:id/request-changes", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const body = await c.req.json().catch(() => null);
    const parsed = RequestChangesBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Izoh (note) majburiy" }, 400);

    const result = await requestPostChanges(actor, c.req.param("id"), parsed.data.note, {
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
    });
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/:id/publish", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const id = c.req.param("id");
    const post = await loadPostOr404(id);
    if (!post) return c.json({ error: "Topilmadi" }, 404);
    const wants = await parsePublishBody(c, id);
    if ("response" in wants) return wants.response;

    const result = await publishPost(actor, id, { expectedUpdatedAt: wants.expectedUpdatedAt });
    if (!result.ok) return errorResponse(c, result.error);

    // Belgilangan versiyani Telegraph ko'zgusidan KEYIN yuborish (ixtiyoriy; standart — qo'lda yuborish).
    const channelSend = wants.sendToChannel ? await queueChannelSend(id) : undefined;
    return c.json({ ...result.data, ...(channelSend ? { channelSend } : {}) });
  })
  .post("/:id/unpublish", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const result = await unpublishPost(actor, c.req.param("id"), expected);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/:id/archive", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const result = await archivePost(actor, c.req.param("id"), expected);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .post("/:id/schedule", async (c) => {
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const id = c.req.param("id");
    const post = await loadPostOr404(id);
    if (!post) return c.json({ error: "Topilmadi" }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = SchedulePostBodySchema.safeParse(body);
    if (!parsed.success) {
      const planInvalid = parsed.error.issues.some((issue) => issue.path[0] === "channelPlan");
      return c.json(
        { error: planInvalid ? "Noto'g'ri kanal rejasi" : "scheduledAt majburiy", issues: parsed.error.issues },
        400,
      );
    }

    const result = await schedulePost(actor, id, parsed.data);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json(result.data);
  })
  .delete("/:id", async (c) => {
    // Eski nom saqlangan, lekin endi post chiqindi qutisiga ko'chadi (qaytarish mumkin).
    const actor = actorOf(c);
    const denied = requireAdminActor(actor);
    if (denied) return errorResponse(c, denied.error);
    const expected = await readExpectedUpdatedAt(c);
    if ("response" in expected) return expected.response;
    const result = await trashPost(actor, c.req.param("id"), expected);
    if (!result.ok) return errorResponse(c, result.error);
    return c.json({ ok: true });
  });
