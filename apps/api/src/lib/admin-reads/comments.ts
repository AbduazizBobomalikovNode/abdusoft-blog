import { alias } from "drizzle-orm/pg-core";
import { and, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/index.js";
import { comments, posts } from "../../db/schema.js";
import { user } from "../../db/auth-schema.js";
import { shortHash } from "../comments.js";
import { isBanAvailable } from "../comments-admin.js";
import { postNotTrashed } from "../posts/live.js";
import { escapeLike } from "../like.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const STATUS_VALUES = ["all", "pending", "visible", "hidden", "deleted"] as const;
const SOURCE_VALUES = ["all", "web", "telegram"] as const;
/** `YYYY-MM-DD` — sana input'idan (`<input type="date">`) keladi. */
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const AdminCommentListQuerySchema = z.object({
  status: z.enum(STATUS_VALUES).default("all"),
  source: z.enum(SOURCE_VALUES).default("all"),
  postId: z.string().uuid().optional(),
  q: z.string().trim().min(1).max(200).optional(),
  from: z.string().regex(DATE_ONLY_RE).optional(),
  to: z.string().regex(DATE_ONLY_RE).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

/** Ota izoh (admin javoblari "Telegramga yuborish" mumkinligini aniqlash uchun). */
const parentComment = alias(comments, "parent_comment");

const adminCommentColumns = {
  id: comments.id,
  postId: comments.postId,
  parentId: comments.parentId,
  authorName: comments.authorName,
  authorUserId: comments.authorUserId,
  body: comments.body,
  bodyHtml: comments.bodyHtml,
  status: comments.status,
  likesCount: comments.likesCount,
  dislikesCount: comments.dislikesCount,
  ipHash: comments.ipHash,
  authorTokenHash: comments.authorTokenHash,
  createdAt: comments.createdAt,
  editedAt: comments.editedAt,
  deletedAt: comments.deletedAt,
  postSlug: posts.slug,
  postTitle: posts.title,
  userImage: user.image,
  userRole: user.role,
  source: comments.source,
  tgUsername: comments.tgUsername,
  tgChatId: comments.tgChatId,
  tgMessageId: comments.tgMessageId,
  tgUserId: comments.tgUserId,
  parentSource: parentComment.source,
  parentTgMessageId: parentComment.tgMessageId,
  parentAuthorName: parentComment.authorName,
  parentBody: parentComment.body,
  parentStatus: parentComment.status,
} as const;

type AdminCommentRow = {
  id: string;
  postId: string;
  parentId: string | null;
  authorName: string;
  authorUserId: string | null;
  body: string;
  bodyHtml: string;
  status: "visible" | "pending" | "hidden" | "deleted";
  likesCount: number;
  dislikesCount: number;
  ipHash: string | null;
  authorTokenHash: string | null;
  createdAt: Date;
  editedAt: Date | null;
  deletedAt: Date | null;
  postSlug: string;
  postTitle: string;
  userImage: string | null;
  userRole: string | null;
  source: "web" | "telegram";
  tgUsername: string | null;
  tgChatId: number | null;
  tgMessageId: number | null;
  tgUserId: number | null;
  parentSource: "web" | "telegram" | null;
  parentTgMessageId: number | null;
  parentAuthorName: string | null;
  parentBody: string | null;
  parentStatus: "visible" | "pending" | "hidden" | "deleted" | null;
};

type ReplyStats = { replyCount: number; hasAdminReply: boolean };

const PARENT_EXCERPT_MAX = 200;

/** Ota izoh matni (`body`, oddiy matn) — bo'shliqlar siqiladi, 200 belgidan oshsa "…" bilan kesiladi. */
function toExcerpt(body: string): string {
  const text = body.replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  return chars.length > PARENT_EXCERPT_MAX ? `${chars.slice(0, PARENT_EXCERPT_MAX).join("")}…` : text;
}

/** Guruhdagi (odatda xususiy) izoh xabariga to'g'ridan-to'g'ri ochish havolasi — `t.me/c/<ichki_id>/<message_id>` (a'zo bo'lmagan brauzerda ochilmasligi mumkin, lekin Telegram ilovasida ishlaydi). */
function tgThreadUrlFor(chatId: number | null, messageId: number | null): string | null {
  if (!chatId || !messageId) return null;
  const idStr = String(chatId);
  const internal = idStr.startsWith("-100") ? idStr.slice(4) : idStr.replace(/^-/, "");
  return `https://t.me/c/${internal}/${messageId}`;
}

function toAdminItem(row: AdminCommentRow, stats: ReplyStats = { replyCount: 0, hasAdminReply: false }) {
  return {
    id: row.id,
    postId: row.postId,
    postSlug: row.postSlug,
    postTitle: row.postTitle,
    parentId: row.parentId,
    authorName: row.authorName,
    authorUserId: row.authorUserId,
    authorIsAdmin: row.userRole === "admin",
    authorImage: row.userImage,
    body: row.body,
    bodyHtml: row.bodyHtml,
    status: row.status,
    likes: row.likesCount,
    dislikes: row.dislikesCount,
    ipHashShort: shortHash(row.ipHash),
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    source: row.source,
    tgUsername: row.tgUsername,
    tgThreadUrl: row.source === "telegram" ? tgThreadUrlFor(row.tgChatId, row.tgMessageId) : null,
    canBan: isBanAvailable({ ...row, authorIsAdmin: row.userRole === "admin" }),
    canSendToTelegram:
      row.source === "web" &&
      row.userRole === "admin" &&
      row.status === "visible" &&
      row.parentSource === "telegram" &&
      Boolean(row.parentTgMessageId),
    parent:
      row.parentId && row.parentStatus
        ? {
            id: row.parentId,
            authorName: row.parentAuthorName ?? "",
            excerpt: toExcerpt(row.parentBody ?? ""),
            status: row.parentStatus,
          }
        : null,
    replyCount: stats.replyCount,
    hasAdminReply: stats.hasAdminReply,
  };
}

/** Sahifadagi izohlar uchun bevosita javoblar soni va admin javobi borligi — bitta guruhlangan so'rov. */
async function loadReplyStats(ids: string[]): Promise<Map<string, ReplyStats>> {
  const stats = new Map<string, ReplyStats>();
  if (ids.length === 0) return stats;
  const rows = await db
    .select({
      parentId: comments.parentId,
      replyCount: sql<number>`count(*)::int`,
      hasAdminReply: sql<boolean>`coalesce(bool_or(${user.role} = 'admin'), false)`,
    })
    .from(comments)
    .leftJoin(user, eq(comments.authorUserId, user.id))
    .where(inArray(comments.parentId, ids))
    .groupBy(comments.parentId);
  for (const row of rows) {
    if (row.parentId) stats.set(row.parentId, { replyCount: row.replyCount, hasAdminReply: row.hasAdminReply });
  }
  return stats;
}

export type AdminCommentListQuery = z.infer<typeof AdminCommentListQuerySchema>;

/** Bitta izohni ro'yxat elementi ko'rinishida o'qiydi (masalan, yaratilgan javobni qaytarish uchun). */
export async function getAdminCommentItem(id: string) {
  const [row] = await db
    .select(adminCommentColumns)
    .from(comments)
    .innerJoin(posts, eq(comments.postId, posts.id))
    .leftJoin(user, eq(comments.authorUserId, user.id))
    .leftJoin(parentComment, eq(comments.parentId, parentComment.id))
    .where(eq(comments.id, id))
    .limit(1);
  if (!row) return null;
  const stats = await loadReplyStats([id]);
  return toAdminItem(row as AdminCommentRow, stats.get(id));
}

/** `GET /admin/comments/posts`: kamida bitta izohi bor postlar (chiqindi qutisidagilarsiz) — kutilayotganlar birinchi, keyin oxirgi izoh bo'yicha. */
export async function listAdminCommentPosts() {
  const rows = await db
    .select({
      id: posts.id,
      title: posts.title,
      total: sql<number>`count(*)::int`,
      pending: sql<number>`(count(*) filter (where ${comments.status} = 'pending'))::int`,
    })
    .from(comments)
    .innerJoin(posts, eq(comments.postId, posts.id))
    .where(postNotTrashed(comments.postId))
    .groupBy(posts.id, posts.title)
    .orderBy(
      desc(sql`count(*) filter (where ${comments.status} = 'pending')`),
      desc(sql`max(${comments.createdAt})`),
    )
    .limit(200);
  return { items: rows };
}

/**
 * `GET /admin/comments` va MCP `list_comments` uchun umumiy ro'yxat (chiqindi qutisidagi postlarning izohlari chiqmaydi).
 * Sanoqlar BITTA `GROUP BY status, source` so'rovidan olinadi va status/manba bo'yicha tanlangan filtrdan tashqari barcha filtrlarni hisobga oladi:
 * `counts` — tanlangan manba ichida statuslar, `sourceCounts` — tanlangan status ichida manbalar, `total` — ikkala filtr bo'yicha.
 */
export async function listAdminComments(query: AdminCommentListQuery) {
  const { status, source, postId, q, from, to, page, limit } = query;
  const offset = (page - 1) * limit;

  // Chiqindi qutisidagi postlarning izohlari ro'yxatda ham, sanoqlarda ham ko'rinmaydi.
  const baseConditions = [postNotTrashed(comments.postId)];
  if (postId) baseConditions.push(eq(comments.postId, postId));
  if (q) {
    const like = `%${escapeLike(q)}%`;
    baseConditions.push(or(ilike(comments.body, like), ilike(comments.authorName, like))!);
  }
  if (from) baseConditions.push(gte(comments.createdAt, new Date(`${from}T00:00:00.000Z`)));
  if (to) baseConditions.push(lte(comments.createdAt, new Date(`${to}T23:59:59.999Z`)));

  const conditions = [...baseConditions];
  if (status !== "all") conditions.push(eq(comments.status, status));
  if (source !== "all") conditions.push(eq(comments.source, source));
  const whereClause = and(...conditions);

  const [rows, groupRows] = await Promise.all([
    db
      .select(adminCommentColumns)
      .from(comments)
      .innerJoin(posts, eq(comments.postId, posts.id))
      .leftJoin(user, eq(comments.authorUserId, user.id))
      .leftJoin(parentComment, eq(comments.parentId, parentComment.id))
      .where(whereClause)
      .orderBy(desc(comments.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ status: comments.status, source: comments.source, count: sql<number>`count(*)::int` })
      .from(comments)
      .where(and(...baseConditions))
      .groupBy(comments.status, comments.source),
  ]);

  const counts = { all: 0, pending: 0, visible: 0, hidden: 0, deleted: 0 };
  const sourceCounts = { all: 0, web: 0, telegram: 0 };
  let total = 0;
  for (const row of groupRows) {
    const sourceMatches = source === "all" || row.source === source;
    const statusMatches = status === "all" || row.status === status;
    if (sourceMatches) {
      counts[row.status] += row.count;
      counts.all += row.count;
    }
    if (statusMatches) {
      sourceCounts[row.source] += row.count;
      sourceCounts.all += row.count;
    }
    if (sourceMatches && statusMatches) total += row.count;
  }

  const stats = await loadReplyStats(rows.map((row) => row.id));

  return {
    items: rows.map((row) => toAdminItem(row as AdminCommentRow, stats.get(row.id))),
    page,
    limit,
    total,
    hasMore: page * limit < total,
    counts,
    sourceCounts,
  };
}
