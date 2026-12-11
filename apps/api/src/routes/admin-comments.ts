import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  AdminCommentBanBodySchema,
  AdminCommentBulkBodySchema,
  AdminCommentReplyBodySchema,
  AdminCommentUpdateBodySchema,
} from "@blog/shared";
import {
  AdminCommentListQuerySchema,
  getAdminCommentItem,
  listAdminCommentPosts,
  listAdminComments,
} from "../lib/admin-reads/comments.js";
import { setCommentStatusMany, TelegramReplyError } from "../lib/comments-admin.js";
import { listBans, liftBan } from "../lib/bans-admin.js";
import { banCommenter, deleteComment, moderateComment, replyToComment, sendReplyToTelegram } from "../lib/comments-moderation.js";
import { errorResponse } from "./service-response.js";
import { requireAdmin } from "../lib/require-admin.js";
import { recordAuditSafe } from "../lib/audit.js";
import { actorFromAdminUser } from "../lib/posts/types.js";

const uuidSchema = z.string().uuid();

/** `:id` yo'l parametri UUID bo'lmasa 400 javobi (aks holda Postgres `22P02` xatosi 500 bo'lib chiqardi). */
function invalidId(c: Context, name = "id"): Response | null {
  return uuidSchema.safeParse(c.req.param(name)).success ? null : c.json({ error: "Noto'g'ri identifikator" }, 400);
}

export const adminCommentsRoute = new Hono()
  .use("*", requireAdmin)
  .get("/", async (c) => {
    const parsed = AdminCommentListQuerySchema.safeParse({
      status: c.req.query("status") ?? undefined,
      source: c.req.query("source") ?? undefined,
      postId: c.req.query("postId"),
      q: c.req.query("q"),
      from: c.req.query("from"),
      to: c.req.query("to"),
      page: c.req.query("page"),
      limit: c.req.query("limit"),
    });
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov parametrlari" }, 400);

    const { from, to } = parsed.data;
    if (from && to && from > to) {
      return c.json({ error: "'from' sanasi 'to' sanasidan keyin bo'lishi mumkin emas" }, 400);
    }

    return c.json(await listAdminComments(parsed.data));
  })
  // `/:id` marshrutlaridan OLDIN ro'yxatga olinadi, aks holda "posts" id deb tushunilardi.
  .get("/posts", async (c) => c.json(await listAdminCommentPosts()))
  .patch("/:id", async (c) => {
    const badId = invalidId(c);
    if (badId) return badId;
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const parsed = AdminCommentUpdateBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi" }, 400);

    const result = await moderateComment(actorFromAdminUser(c.get("adminUser")), id, parsed.data.status);
    if (!result.ok) return errorResponse(c, result.error);

    return c.json({ ok: true });
  })
  .post("/bulk", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = AdminCommentBulkBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi" }, 400);

    // Takroriy id'lar olib tashlanadi; bitta UPDATE, Telegram manbali izohlar uchun guruhdagi xabar ham o'chiriladi
    // (ko'pi bilan 4 parallel), hisoblagichlar har post uchun bir marta yangilanadi.
    const ids = [...new Set(parsed.data.ids)];
    const rows = await setCommentStatusMany(ids, parsed.data.status);

    await recordAuditSafe(actorFromAdminUser(c.get("adminUser")), {
      action: "comment.bulk_status",
      entityType: "comment",
      summary: `Izohlar holati o'zgardi (${rows.length} ta): ${parsed.data.status}`,
      meta: {
        status: parsed.data.status,
        count: rows.length,
        ids: rows.map((row) => row.id),
        previousStatuses: Object.fromEntries(rows.map((row) => [row.id, row.previousStatus])),
      },
    });

    return c.json({ ok: true, updated: rows.length });
  })
  .post("/:id/reply", async (c) => {
    const badId = invalidId(c);
    if (badId) return badId;
    const id = c.req.param("id");
    const adminUser = c.get("adminUser");

    const body = await c.req.json().catch(() => null);
    const parsed = AdminCommentReplyBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi" }, 400);

    try {
      const created = await replyToComment(actorFromAdminUser(adminUser), id, parsed.data.body, {
        id: adminUser.id,
        name: adminUser.name ?? adminUser.email,
      });
      if (!created.ok) return errorResponse(c, created.error);

      const item = await getAdminCommentItem(created.data.id);
      if (!item) return c.json({ error: "Topilmadi" }, 404);
      return c.json({ id: created.data.id, item }, 201);
    } catch (error) {
      if (error instanceof TelegramReplyError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  })
  .post("/:id/send-to-telegram", async (c) => {
    const badId = invalidId(c);
    if (badId) return badId;
    try {
      const sent = await sendReplyToTelegram(actorFromAdminUser(c.get("adminUser")), c.req.param("id"));
      if (!sent) return c.json({ error: "Topilmadi" }, 404);
      return c.json({ ok: true, id: sent.id });
    } catch (error) {
      if (error instanceof TelegramReplyError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  })
  .delete("/:id", async (c) => {
    const badId = invalidId(c);
    if (badId) return badId;
    const deleted = await deleteComment(actorFromAdminUser(c.get("adminUser")), c.req.param("id"));
    if (!deleted.ok) return errorResponse(c, deleted.error);
    return c.json({ ok: true });
  })
  .post("/:id/ban", async (c) => {
    const badId = invalidId(c);
    if (badId) return badId;
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const parsed = AdminCommentBanBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Noto'g'ri so'rov tanasi" }, 400);

    const banned = await banCommenter(actorFromAdminUser(c.get("adminUser")), id, parsed.data.reason);
    if (!banned.ok) return errorResponse(c, banned.error);

    return c.json({ ok: true });
  });

export const adminBansRoute = new Hono()
  .use("*", requireAdmin)
  .get("/", async (c) => c.json({ items: await listBans() }))
  .delete("/:id", async (c) => {
    const badId = invalidId(c);
    if (badId) return badId;
    await liftBan(actorFromAdminUser(c.get("adminUser")), c.req.param("id"));
    return c.json({ ok: true });
  });
