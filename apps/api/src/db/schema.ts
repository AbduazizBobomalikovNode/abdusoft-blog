import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { DistributionOptions } from "@blog/shared";
import { user } from "./auth-schema.js";

export const postStatusEnum = pgEnum("post_status", [
  "draft",
  "in_review",
  "changes_requested",
  "scheduled",
  "published",
  "archived",
]);

export const commentStatusEnum = pgEnum("comment_status", [
  "visible",
  "pending",
  "hidden",
  "deleted",
]);

export const commentSourceEnum = pgEnum("comment_source", ["web", "telegram"]);

export const channelMessageTypeEnum = pgEnum("channel_message_type", ["text", "photo", "album"]);

/** Kanalga yuborilgan post varianti — "Kanalga yuborish" dialogidagi uzunlik tugmalari (`xl` faqat 📝 Rasmsiz rejimda). */
export const channelVariantEnum = pgEnum("channel_variant", ["s", "m", "l", "xl"]);

/** Kanalga yuborilgan post rejimi — 🖼 Rasmli (kover/rasmlar + caption) yoki 📝 Rasmsiz (oddiy matn). Eski qatorlarda `null` (legacy — `channelMessageType`ga qarab aniqlanadi). */
export const channelModeEnum = pgEnum("channel_mode", ["media", "text"]);

export const reactionTargetEnum = pgEnum("reaction_target_type", ["post", "comment"]);
export const reactionTypeEnum = pgEnum("reaction_type", ["like", "dislike"]);

export const posts = pgTable(
  "posts",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    excerpt: text("excerpt"),
    contentJson: jsonb("content_json").notNull(),
    contentHtml: text("content_html").notNull(),
    contentText: text("content_text").notNull().default(""),
    toc: jsonb("toc").notNull(),
    readingTime: integer("reading_time"),
    coverUrl: text("cover_url"),
    /** Postning asosiy videosi: tayyor render ishining surati (`PostMainVideoSchema`). Bo'sh — video yo'q. Revision'larga kirmaydi. */
    mainVideo: jsonb("main_video"),
    status: postStatusEnum("status").notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    pinned: boolean("pinned").notNull().default(false),
    /** Rejalashtirilgan postning kanal rejasi: `{ mode, variant, delayMinutes, attempts? }` (`ChannelPlanSchema`). */
    channelPlan: jsonb("channel_plan"),
    /** Post chop etilgach kanalga yuboriladigan vaqt — scheduler shu ustun bo'yicha ishlaydi. */
    channelSendAt: timestamp("channel_send_at", { withTimezone: true }),
    /** Kanalga yuborishning OXIRGI muvaffaqiyatsiz urinishi: qisqa, tozalangan xabar (<= 500 belgi, token yo'q). Muvaffaqiyatli yuborishda NULL. */
    channelLastError: text("channel_last_error"),
    channelLastErrorAt: timestamp("channel_last_error_at", { withTimezone: true }),
    /** Belgilangan (asosiy) kanal versiyasi: `{ kind: 'auto', mode, variant }` | `{ kind: 'version', versionId }` (`ChannelChoiceSchema`). */
    channelChoice: jsonb("channel_choice"),
    /** Belgini qo'ygan foydalanuvchi (xodim taklifi bo'lishi mumkin). */
    channelChoiceBy: text("channel_choice_by").references(() => user.id, { onDelete: "set null" }),
    channelChoiceAt: timestamp("channel_choice_at", { withTimezone: true }),
    settings: jsonb("settings").notNull().default({}),
    viewsCount: integer("views_count").notNull().default(0),
    likesCount: integer("likes_count").notNull().default(0),
    dislikesCount: integer("dislikes_count").notNull().default(0),
    commentsCount: integer("comments_count").notNull().default(0),
    /** Telegram muhokama guruhidan olingan izohlar soni — `posts.commentsCount`dan alohida hisoblanadi (faqat web izohlar u yerda). */
    tgCommentsCount: integer("tg_comments_count").notNull().default(0),
    /** Postni yaratgan foydalanuvchi (admin yoki xodim/staff) — foydalanuvchi o'chirilsa `null` (post saqlanib qoladi). */
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    /** Postni oxirgi marta o'zgartirgan foydalanuvchi. */
    updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
    /** Oxirgi o'zgartirish qaysi kanaldan kelgan: `web` | `mcp` | `telegram` | `scheduler` | `system` (eski qatorlarda `null`). */
    updatedVia: text("updated_via"),
    /**
     * Chiqindi qutisi: `null` — post jonli; qiymat bor — post chiqindi qutisida (status O'ZGARMAYDI, shu sabab "qaytarish"
     * avvalgi holatga qaytaradi). Chiqindiga tushganda slug bo'shatiladi (`original_slug`da saqlanadi). Hamma o'qish so'rovlari `deleted_at is null`ni tekshiradi.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: text("deleted_by").references(() => user.id, { onDelete: "set null" }),
    /** Chiqindiga tushganda asl slug shu yerga ko'chadi (`slug` esa `_trash_<id>`ga o'zgaradi va boshqa postga bo'shaydi). */
    originalSlug: text("original_slug"),
    /** Admin "Qaytarish" (`changes_requested`) bosganda qoldirgan izohi — xodimga ko'rinadi. */
    reviewNote: text("review_note"),
    /** Xodim "Ko'rib chiqishga yuborish" bosgan payt (`in_review`ga o'tganda). */
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    /** Ko'rib chiqqan (approve/request-changes) admin. */
    reviewedBy: text("reviewed_by").references(() => user.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("posts_channel_send_at_idx").on(table.channelSendAt),
    index("posts_search_idx").using(
      "gin",
      sql`to_tsvector('simple', coalesce(${table.title}, '') || ' ' || coalesce(${table.contentText}, ''))`,
    ),
  ],
);

export const tags = pgTable("tags", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  color: text("color"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const postTags = pgTable(
  "post_tags",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.postId, table.tagId] })],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => comments.id),
    path: text("path").notNull(),
    depth: integer("depth").notNull().default(0),
    authorName: text("author_name").notNull(),
    authorTokenHash: text("author_token_hash"),
    authorUserId: text("author_user_id").references(() => user.id),
    body: text("body").notNull(),
    bodyHtml: text("body_html").notNull(),
    status: commentStatusEnum("status").notNull().default("visible"),
    likesCount: integer("likes_count").notNull().default(0),
    dislikesCount: integer("dislikes_count").notNull().default(0),
    ipHash: text("ip_hash"),
    /** Izoh manbai — 'web' (sayt/panel) yoki 'telegram' (kanalga bog'langan muhokama guruhi). */
    source: commentSourceEnum("source").notNull().default("web"),
    tgChatId: bigint("tg_chat_id", { mode: "number" }),
    tgMessageId: bigint("tg_message_id", { mode: "number" }),
    tgUsername: text("tg_username"),
    /** Telegram foydalanuvchi id'si — moderatsiyada `banChatMember` chaqirish uchun SHART (schema'da alohida ustun sifatida qo'shildi, spec matnidagi "author_tg_id" shuning uchun). */
    tgUserId: bigint("tg_user_id", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("comments_post_path_idx").on(table.postId, table.path),
    uniqueIndex("comments_tg_chat_message_idx").on(table.tgChatId, table.tgMessageId),
    // Admin "Fikrlar" ro'yxati: status bo'yicha filtr + yangi-eskilik tartibi, ota-bola va muallif/Telegram foydalanuvchi qidiruvlari.
    index("comments_status_created_idx").on(table.status, table.createdAt.desc()),
    index("comments_created_idx").on(table.createdAt.desc()),
    index("comments_parent_idx").on(table.parentId),
    index("comments_author_token_idx").on(table.authorTokenHash).where(sql`${table.authorTokenHash} is not null`),
    index("comments_tg_user_idx").on(table.tgUserId).where(sql`${table.tgUserId} is not null`),
  ],
);

export const reactions = pgTable(
  "reactions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    targetType: reactionTargetEnum("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    deviceHash: text("device_hash").notNull(),
    type: reactionTypeEnum("type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("reactions_target_device_idx").on(
      table.targetType,
      table.targetId,
      table.deviceHash,
    ),
  ],
);

export const bannedDevices = pgTable(
  "banned_devices",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    deviceHash: text("device_hash"),
    ipHash: text("ip_hash"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("banned_devices_device_idx").on(table.deviceHash),
    index("banned_devices_ip_idx").on(table.ipHash),
  ],
);

export const postViewsDaily = pgTable(
  "post_views_daily",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    views: integer("views").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.postId, table.day] })],
);

export const postViewDedupe = pgTable(
  "post_view_dedupe",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    deviceHash: text("device_hash").notNull(),
    day: date("day").notNull(),
  },
  (table) => [primaryKey({ columns: [table.postId, table.deviceHash, table.day] })],
);

export const media = pgTable("media", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  key: text("key").notNull(),
  url: text("url").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  width: integer("width"),
  height: integer("height"),
  alt: text("alt"),
  /** Yuklagan foydalanuvchi — xodim (staff) faqat o'z media fayllarini ko'radi/o'chiradi. */
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Bir martalik xodim (staff) taklif havolalari — `/admin/xodimlar` sahifasi
 * yaratadi, `/taklif/[token]` sahifasi GitHub orqali kirgandan keyin
 * qabul qiladi. Xom `token` HECH QAYERDA saqlanmaydi — faqat sha256 hash.
 */
export const staffInvites = pgTable(
  "staff_invites",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    tokenHash: text("token_hash").notNull().unique(),
    note: text("note"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    usedBy: text("used_by").references(() => user.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("staff_invites_token_hash_idx").on(table.tokenHash)],
);

/**
 * "Kanalga yuborish" uchun maxsus (custom) post versiyalari — avtomatik
 * variantlardan tashqari, admin qo'lda tahrirlagan matn + tanlangan rasmlar.
 * Manba post keyin o'zgarsa ham versiya AVTOMATIK o'zgarmaydi.
 */
export const channelPostVersions = pgTable(
  "channel_post_versions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mode: channelModeEnum("mode").notNull(),
    /** Cheklangan Tiptap hujjati. */
    contentJson: jsonb("content_json").notNull(),
    /** `contentJson`dan hosil qilingan Telegram HTML. */
    textHtml: text("text_html").notNull().default(""),
    visibleLength: integer("visible_length").notNull().default(0),
    /** Tanlangan rasmlar (tartib bilan); `text` rejimida bo'sh. */
    imageUrls: jsonb("image_urls").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Qaysi avtomatik variantdan nusxa olingan (bo'lsa). */
    baseVariant: channelVariantEnum("base_variant"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("channel_post_versions_post_idx").on(table.postId)],
);

export const telegramRefs = pgTable("telegram_refs", {
  postId: uuid("post_id")
    .primaryKey()
    .references(() => posts.id, { onDelete: "cascade" }),
  telegraphPath: text("telegraph_path"),
  telegraphUrl: text("telegraph_url"),
  /** Bosh (captioned/birinchi) kanal xabari — orqaga moslik uchun saqlanadi (album bo'lsa ham birinchi element). */
  channelMessageId: bigint("channel_message_id", { mode: "number" }),
  /** Kanal xabari qanday yuborilgani — 'text' (sendMessage/editMessageText), 'photo' (sendPhoto/editMessageCaption) yoki 'album' (sendMediaGroup, faqat caption tahrirlanadi). Eski qatorlarda `null` (legacy — coverUrl bor-yo'qligiga qarab aniqlanadi). */
  channelMessageType: channelMessageTypeEnum("channel_message_type"),
  /** "Kanalga yuborish" dialogida tanlangan variant (qisqa/o'rtacha/batafsil/maksimal) — tahrirlashda caption/matn shu variant bilan qayta quriladi. */
  channelVariant: channelVariantEnum("channel_variant"),
  /** "Kanalga yuborish" dialogida tanlangan rejim (rasmli/rasmsiz) — resync shu rejim bilan qayta quradi. Eski qatorlarda `null`. */
  channelMode: channelModeEnum("channel_mode"),
  /** Kanalga maxsus versiyadan yuborilgan bo'lsa — shu versiya (`channelVariant` bu holda `null`); `post.updated`da caption qayta sinxronlanmaydi. */
  channelVersionId: uuid("channel_version_id").references(() => channelPostVersions.id, { onDelete: "set null" }),
  /** Kanalga yuborilgan BARCHA xabar id'lari (album bo'lsa bir nechta) — hujjat tartibida, `channelMessageId` shularning birinchisi. */
  channelMessageIds: jsonb("channel_message_ids").$type<number[]>(),
  /** "Kanalga yuborish" bosilgan payt — `null` bo'lsa hali qo'lda yuborilmagan. */
  channelSentAt: timestamp("channel_sent_at", { withTimezone: true }),
  /** Kanalga bog'langan muhokama guruhi va shu postning o'sha guruhga avtomatik forward qilingan xabari — Telegram izohlarini shu postga bog'lash uchun. */
  discussionChatId: bigint("discussion_chat_id", { mode: "number" }),
  discussionMessageId: bigint("discussion_message_id", { mode: "number" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const siteSettings = pgTable("site_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
});

/**
 * Admin amallari jurnali — kim, qaysi kanaldan (`via`), nima qildi. `meta` — kichik jsonb
 * (o'zgargan maydon nomlari, holat from -> to); HECH QACHON to'liq kontent yoki sirlar emas.
 * `entity_id` ataylab FK emas: post butunlay o'chirilsa ham jurnal saqlanadi.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Foydalanuvchi o'chirilsa `null` (jurnal qoladi); scheduler/tizim amallarida ham `null`. */
    actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    /** `admin` | `staff` | `system`. */
    actorRole: text("actor_role").notNull(),
    /** `web` | `mcp` | `telegram` | `scheduler` | `system`. */
    via: text("via").notNull(),
    /** Masalan `post.publish`, `comment.delete`, `tag.create`. */
    action: text("action").notNull(),
    /** `post` | `comment` | `tag` | `media` | `settings` | `ban` | `site`. */
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    summary: text("summary").notNull(),
    meta: jsonb("meta").notNull().default({}),
  },
  (table) => [
    index("audit_log_created_at_idx").on(table.createdAt),
    index("audit_log_entity_idx").on(table.entityType, table.entityId),
    index("audit_log_actor_idx").on(table.actorUserId),
    index("audit_log_action_idx").on(table.action),
  ],
);

/**
 * Post tarixi (revision) — o'zgartirishdan OLDINGI holat suratlari. Avtosaqlash har ~1.5 soniyada yozadi,
 * shu sabab oddiy tahrirlar faqat oraliq (`POST_REVISION_INTERVAL_MINUTES`) o'tganda yoki aktyor/kanal
 * almashganda suratga olinadi (`lib/posts/revisions.ts`). `seq` — tartib uchun (created_at bir tranzaksiyada teng bo'lishi mumkin).
 */
export const postRevisions = pgTable(
  "post_revisions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    slug: text("slug").notNull(),
    excerpt: text("excerpt"),
    contentJson: jsonb("content_json").notNull(),
    coverUrl: text("cover_url"),
    /** Surat paytidagi teg slug'lari (tartiblangan). */
    tagSlugs: jsonb("tag_slugs").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    settings: jsonb("settings").notNull().default({}),
    /** Surat paytidagi post holati. */
    status: postStatusEnum("status").notNull(),
    /** Suratga sabab bo'lgan yozuvni bajargan foydalanuvchi (scheduler/tizim uchun `null`). */
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    via: text("via").notNull(),
    /** `update` | `publish` | `unpublish` | `archive` | `schedule` | `trash` | `restore-revision`. */
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("post_revisions_post_seq_idx").on(table.postId, table.seq)],
);

/**
 * Claude konnektori: yaratuvchi vositalar uchun idempotentlik kalitlari. Bir xil (klient, kalit) bilan takroriy chaqiruv
 * ikkinchi nusxa YARATMAYDI, birinchi natijani qaytaradi. `response` NULL — hali bajarilmoqda. 7 kundan keyin tozalanadi.
 */
export const mcpIdempotency = pgTable(
  "mcp_idempotency",
  {
    clientId: text("client_id").notNull(),
    key: text("key").notNull(),
    tool: text("tool").notNull(),
    /** Kirish argumentlarining SHA-256 xeshi: shu kalit boshqa argumentlar bilan ishlatilsa rad etiladi. */
    argsHash: text("args_hash").notNull(),
    response: jsonb("response"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.clientId, table.key] }), index("mcp_idempotency_created_idx").on(table.createdAt)],
);

export const motionJobKindEnum = pgEnum("motion_job_kind", ["preview", "render", "gif"]);
export const motionJobStatusEnum = pgEnum("motion_job_status", ["queued", "running", "ready", "failed", "cancelled"]);

/**
 * Video render xizmati (`VIDEO_ENABLED`): storyboard -> ko'rik kadrlari / MP4 / GIF ishlari. Render API jarayonida EMAS,
 * alohida ishchi jarayonda bajariladi; navbat shu jadval (atomik "claim": `queued -> running`). `storyboard` — tekshirilgan,
 * ishonchsiz kiritma (saqlashdan oldin, ishchi ishga tushishidan oldin va ishchi ichida qayta tekshiriladi).
 */
export const motionJobs = pgTable(
  "motion_jobs",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    kind: motionJobKindEnum("kind").notNull(),
    status: motionJobStatusEnum("status").notNull().default("queued"),
    /** Ixtiyoriy post. Post butunlay o'chirilsa ish postsiz qoladi va saqlash qoidasi (TTL) bilan fayllari bilan birga tozalanadi (fayllar yetim qolmasin). */
    postId: uuid("post_id").references(() => posts.id, { onDelete: "set null" }),
    storyboard: jsonb("storyboard").notNull(),
    /** Ishga xos tanlovlar: `at` (soniyalar), `scene`, `from`/`to`/`loop`. */
    options: jsonb("options").notNull().default({}),
    /** Storyboard davomiyligi (soniya) — taxmin va kvotalar uchun. */
    durationSeconds: real("duration_seconds").notNull(),
    /** 0..100. */
    progress: integer("progress").notNull().default(0),
    phase: text("phase"),
    message: text("message"),
    /** Xavfsiz xato (tizim yo'llari, stack, sirlarsiz): `errorCode` mashina uchun, `errorMessage` odam uchun. */
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    /** Ishchi jarayon guruhining pid'i (API qulab tushsa, qolib ketganini topib o'ldirish uchun). Faqat `local` backend. */
    workerPid: integer("worker_pid"),
    /** Kim render qiladi: `github` (GitHub Actions) yoki `local` (server ichidagi ishchi). `queued` paytida bo'sh. */
    runner: text("runner"),
    /** GitHub Actions run id (dispatch javobidan, keyin ishchining `claim`idan). Bekor qilish uchun. */
    runnerRunId: text("runner_run_id"),
    runnerAttempt: integer("runner_attempt"),
    /** Dispatch muvaffaqiyatli yuborilgan payt; bo'sh bo'lsa (API qulagan/vaqtinchalik xato) navbat kuzatuvchisi qayta yuboradi. */
    runnerDispatchedAt: timestamp("runner_dispatched_at", { withTimezone: true }),
    /** Ishchi `claim` qilgan payt (bir martalik): shundan keyin render muddati hisoblanadi. */
    runnerClaimedAt: timestamp("runner_claimed_at", { withTimezone: true }),
    dispatchAttempts: integer("dispatch_attempts").notNull().default(0),
    /** Vaqtinchalik dispatch xatosidan keyin eng erta qayta urinish. */
    dispatchAfter: timestamp("dispatch_after", { withTimezone: true }),
    /** Kim va qaysi yo'l bilan so'ragan. */
    requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
    via: text("via").notNull(),
    clientName: text("client_name"),
    /** Vaqtlar va o'lchovlar: `queueMs`, `renderMs`, `wallMs`, `peakRssMb`. */
    timings: jsonb("timings").notNull().default({}),
    /** Ko'rik kadrlari uchun: shu vaqtdan keyin fayllar tozalanadi. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("motion_jobs_status_created_idx").on(table.status, table.createdAt),
    index("motion_jobs_post_created_idx").on(table.postId, table.createdAt),
    // Bir postga bitta faol render/GIF: tekshiruvdagi poyga bo'lsa ham bazaning o'zi ikkinchisini rad etadi.
    uniqueIndex("motion_jobs_one_active_per_post_idx")
      .on(table.postId)
      .where(sql`${table.postId} is not null and ${table.kind} in ('render', 'gif') and ${table.status} in ('queued', 'running')`),
  ],
);

/**
 * Kunlik kvota hisobi: har bir yaratilgan ish uchun BITTA qator, ish bilan bir tranzaksiyada yoziladi va ish o'chirilganda
 * o'chmaydi (jobs jadvaliga bog'lanmagan). Eski qatorlar (2 kundan eski) tozalash vaqtida olib tashlanadi.
 */
export const motionUsage = pgTable(
  "motion_usage",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    /** `render` (MP4 + GIF) yoki `preview`. */
    bucket: text("bucket").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("motion_usage_bucket_created_idx").on(table.bucket, table.createdAt)],
);

/** Ish natijasi fayllari (media jadvalidan alohida: rasm kutubxonasiga aralashmasin). Fayl saqlash qatlami (R2 yoki mahalliy) orqali. */
export const motionAssets = pgTable(
  "motion_assets",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid("job_id")
      .notNull()
      .references(() => motionJobs.id, { onDelete: "cascade" }),
    /** `mp4` | `gif` | `still`. */
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    url: text("url").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    /** Video/GIF uchun davomiylik; kadr uchun — storyboarddagi soniya. */
    seconds: real("seconds"),
    /** Kadr uchun: sahna tartib raqami (0-dan) va turi. */
    sceneIndex: integer("scene_index"),
    sceneType: text("scene_type"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("motion_assets_job_idx").on(table.jobId)],
);

/**
 * Ijtimoiy tarqatish: ulangan platforma akkauntlari. Tokenlar `lib/crypto.ts` (`encryptSecret`) bilan SHIFRLANGAN holda
 * saqlanadi va hech qaysi marshrut/vosita ularni qaytarmaydi. Bir provider uchun bitta faol akkaunt yetarli, lekin jadval
 * ikkinchisini imkonsiz qilmaydi (`unique(provider, external_id)`; faol akkaunt — eng oxirgi ulangan `active`/`reauth_required`).
 */
export const distributionAccounts = pgTable(
  "distribution_accounts",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    /** `linkedin` | `x` | `threads` | `instagram` | `github`. */
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    displayName: text("display_name").notNull(),
    username: text("username"),
    accessTokenEnc: text("access_token_enc").notNull(),
    refreshTokenEnc: text("refresh_token_enc"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    meta: jsonb("meta").$type<Record<string, string>>().notNull().default({}),
    /** `active` | `reauth_required` (token yaroqsiz — qayta ulash kerak) | `inactive` (shu provider uchun yangi akkaunt ulangan). */
    status: text("status").notNull().default("active"),
    /** Token yangilash natijasi noma'lum bo'lgan payt (`refresh_ambiguous`): keyingi yangilash ham xato bersa — qayta ulash. */
    refreshAmbiguousAt: timestamp("refresh_ambiguous_at", { withTimezone: true }),
    lastRefreshAt: timestamp("last_refresh_at", { withTimezone: true }),
    /** Muddat eslatmasi (Telegram) oxirgi marta qachon yuborilgan — kuniga ko'pi bilan bitta. */
    lastReminderAt: timestamp("last_reminder_at", { withTimezone: true }),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    connectedBy: text("connected_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("distribution_accounts_provider_external_idx").on(table.provider, table.externalId), index("distribution_accounts_provider_idx").on(table.provider)],
);

/** OAuth `state` + PKCE verifier (server tomonida; bir martalik, muddatli). `code_verifier_enc` shifrlangan. */
export const distributionOauthStates = pgTable(
  "distribution_oauth_states",
  {
    state: text("state").primaryKey(),
    provider: text("provider").notNull(),
    codeVerifierEnc: text("code_verifier_enc"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("distribution_oauth_states_expires_idx").on(table.expiresAt)],
);

export const distributionStatusEnum = pgEnum("distribution_status", ["draft", "scheduled", "sending", "sent", "failed", "needs_checking", "cancelled"]);

/**
 * Bitta postning bitta kanalga tarqatilishi. Faol (`draft/scheduled/sending/failed/needs_checking`) tarqatish bir post+kanal
 * uchun ko'pi bilan bitta (qisman unique indeks) — ikki marta yuborilishdan himoya.
 */
export const distributions = pgTable(
  "distributions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    /** Kanal (provider id). */
    provider: text("provider").notNull(),
    accountId: uuid("account_id").references(() => distributionAccounts.id, { onDelete: "set null" }),
    status: distributionStatusEnum("status").notNull().default("draft"),
    /** Qo'lda tahrirlangan matn; `null` — provayderning standart shabloni (yuborish paytida hisoblanadi). */
    text: text("text"),
    /** Haqiqatda yuborilgan matn. */
    sentText: text("sent_text"),
    /** `auto` | `cover` | `og` | `none`. */
    imageChoice: text("image_choice").notNull().default("auto"),
    /** LinkedIn: `article` | `text`. */
    linkMode: text("link_mode"),
    /**
     * Rejalashtirish/yuborish paytida KO'RSATILGAN (render qilingan) matn. Qo'lda tahrirlanmagan tarqatish ham keyinroq postning
     * o'zgarishidan qayta hisoblangan matnni emas, aynan shu matnni yuboradi. `null` — GitHub (blok har safar qayta yig'iladi) va qoralamalar.
     */
    renderedText: text("rendered_text"),
    /** Rejalashtirish paytidagi akkauntning platformadagi id'si: keyin BOSHQA akkaunt ulansa, yuborish rad etiladi. */
    accountExternalId: text("account_external_id"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    /** Avtomatik qayta urinish (transient/rate_limited) uchun keyingi urinish vaqti. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastErrorKind: text("last_error_kind"),
    /** Xavfsiz (sirsiz, qisqartirilgan) xabar. */
    lastErrorMessage: text("last_error_message"),
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    /** Ko'p bosqichli yuborishda to'xtagan bosqich va tayyor narsalar (qayta urinishda `resume`). */
    step: text("step"),
    partial: jsonb("partial").$type<Record<string, string>>(),
    /** Yuborish/rejalashtirishda tanlangan nomli versiya (`distribution_versions`); versiya o'chirilsa `null`. Matn baribir `rendered_text`da. */
    versionId: uuid("version_id").references((): AnyPgColumn => distributionVersions.id, { onDelete: "set null" }),
    /** Variant sozlamalari (`DistributionOptionsSchema`); `null` — eski qator: hozirgi xatti-harakat (standart shablon). */
    options: jsonb("options").$type<DistributionOptions>(),
    /** Qaysi presetdan boshlangani (`DISTRIBUTION_PRESETS` kaliti); faqat ma'lumot — amalda `options` ishlatiladi. */
    presetKey: text("preset_key"),
    /**
     * "Saytga chiqqach N daqiqadan keyin" rejasi (0..10080): post chop etilganda `chop etilgan vaqt + N daqiqa`ga aylanadi (`scheduled_at`).
     * `null` — reja yo'q. Reja qatorning o'zida saqlanadi (faol qator + `version_id`/matn/rasm tanlovi); holatlar enum'i o'zgarmagan.
     */
    /** Faqat X: "zanjir" (thread) rejimi — matn `---` satrlari va avtomatik bo'lish bilan ketma-ket javob tvitlariga bo'linadi. Standart: bitta tvit. */
    xThread: boolean("x_thread").notNull().default(false),
    /** Faqat X zanjiri: har bir tvitga " i/n" qo'shiladi (vazni hisobga olinadi). */
    xThreadNumbering: boolean("x_thread_numbering").notNull().default(false),
    /** Zanjirning platformaga YUBORILGAN tvit id'lari (tartib bilan). Har tvitdan keyin saqlanadi: qayta urinish keyingi qismdan davom etadi; olib tashlashda hammasi o'chiriladi. */
    threadIds: jsonb("thread_ids").$type<string[]>(),
    planDelayMinutes: integer("plan_delay_minutes"),
    /** Reja haqiqiy `scheduled_at`ga aylantirilgan (yoki xato bilan yopilgan) vaqt; `null` — hali chop etilmagan (kutmoqda). Idempotentlik belgisi. */
    planMaterializedAt: timestamp("plan_materialized_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    /** `web` | `mcp` | `scheduler`. */
    createdVia: text("created_via").notNull().default("web"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("distributions_active_post_provider_idx")
      .on(table.postId, table.provider)
      .where(sql`${table.status} in ('draft', 'scheduled', 'sending', 'failed', 'needs_checking')`),
    index("distributions_due_idx").on(table.status, table.scheduledAt),
    index("distributions_post_idx").on(table.postId),
  ],
);

/**
 * Bitta post + kanal uchun nomli matn versiyalari (Telegram `channel_post_versions`ga o'xshash). Ko'pi bilan bittasi "asosiy"
 * (qisman unique indeks). Yuborish yo'li o'zgarmagan: yuboriladigan matn tahrirlagichdagi matn; versiya faqat uni saqlaydi.
 */
export const distributionVersions = pgTable(
  "distribution_versions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    name: text("name").notNull(),
    text: text("text").notNull().default(""),
    imageChoice: text("image_choice").notNull().default("auto"),
    /** Faqat LinkedIn: `article` | `text`. */
    linkMode: text("link_mode"),
    /** ESKI: kod endi o'qimaydi va yozmaydi (yagona manba — `distribution_choices`); ustun keyingi tozalash migratsiyasida olib tashlanadi. */
    isPrimary: boolean("is_primary").notNull().default(false),
    /** Variant sozlamalari; `null` — eski versiya (faqat matn/rasm/rejim). */
    options: jsonb("options").$type<DistributionOptions>(),
    /** Qaysi presetdan nusxa olingan (`custom qilish`). */
    basePreset: text("base_preset"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    /** `web` | `mcp`. */
    createdVia: text("created_via").notNull().default("web"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("distribution_versions_post_provider_idx").on(table.postId, table.provider),
    uniqueIndex("distribution_versions_primary_idx").on(table.postId, table.provider).where(sql`${table.isPrimary}`),
  ],
);

/**
 * Post + kanal uchun "asosiy" tanlov: preset (hisoblanadigan variant) yoki nomli versiya. Telegram `posts.channel_choice`ning ijtimoiy
 * kanallardagi ekvivalenti va `distribution_versions.is_primary` o'rnini bosuvchi YAGONA manba.
 * Versiya o'chirilsa tanlov ham o'chadi (ON DELETE CASCADE): "versiya tanlovi, lekin versiya yo'q" holati bo'lmaydi — xavfsizroq,
 * chunki osilib qolgan tanlov jimgina boshqa matn yuborishi mumkin edi (eski xatti-harakat bilan bir xil: asosiy o'chirilsa asosiy yo'q).
 */
export const distributionChoices = pgTable(
  "distribution_choices",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    /** `preset` | `version`. */
    kind: text("kind").notNull(),
    presetKey: text("preset_key"),
    versionId: uuid("version_id").references(() => distributionVersions.id, { onDelete: "cascade" }),
    setBy: text("set_by").references(() => user.id, { onDelete: "set null" }),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("distribution_choices_post_provider_idx").on(table.postId, table.provider),
    check(
      "distribution_choices_kind_chk",
      sql`(${table.kind} = 'preset' and ${table.presetKey} is not null and ${table.versionId} is null) or (${table.kind} = 'version' and ${table.versionId} is not null and ${table.presetKey} is null)`,
    ),
  ],
);

/** Ijtimoiy rasm keshi (post bo'yicha): Instagram/Threads uchun ommaviy JPEG URL (blogning o'z media saqlashida). */
export const distributionImages = pgTable(
  "distribution_images",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    /** `cover` | `og` | `content` | `reel_cover`. */
    sourceKind: text("source_kind").notNull(),
    sourceUrl: text("source_url").notNull(),
    /** Tayyor JPEG baytlarining SHA-256 xeshi — bir xil rasm qayta saqlanmaydi. */
    fingerprint: text("fingerprint").notNull(),
    storageKey: text("storage_key").notNull(),
    url: text("url").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Oxirgi ishlatilgan vaqt: eski keshni tozalash (48 soatdan eski qatorlar, keyingi bosqich) shu bo'yicha; yuborishda yangilanadi. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("distribution_images_post_fp_idx").on(table.postId, table.fingerprint)],
);
