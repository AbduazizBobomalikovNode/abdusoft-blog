import { z } from "zod";
import { PostSettingsSchema } from "./post-settings.js";
import { TELEGRAM_LIMITS } from "./telegram-limits.js";

export const TagSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  color: z.string().nullable(),
});
export type Tag = z.infer<typeof TagSchema>;

export const TagWithCountSchema = TagSchema.extend({
  postsCount: z.number(),
});
export type TagWithCount = z.infer<typeof TagWithCountSchema>;

export const TocItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  level: z.union([z.literal(2), z.literal(3)]),
});
export type TocItem = z.infer<typeof TocItemSchema>;

export const PostListItemSchema = z.object({
  slug: z.string(),
  title: z.string(),
  excerpt: z.string().nullable(),
  publishedAt: z.string().nullable(),
  readingTime: z.number().nullable(),
  pinned: z.boolean(),
  tags: z.array(TagSchema),
  counts: z.object({
    views: z.number(),
    likes: z.number(),
    dislikes: z.number(),
    comments: z.number(),
  }),
});
export type PostListItem = z.infer<typeof PostListItemSchema>;

export const PostListResponseSchema = z.object({
  items: z.array(PostListItemSchema),
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  hasMore: z.boolean(),
});
export type PostListResponse = z.infer<typeof PostListResponseSchema>;

export const AdjacentPostSchema = z
  .object({
    slug: z.string(),
    title: z.string(),
  })
  .nullable();
export type AdjacentPost = z.infer<typeof AdjacentPostSchema>;

/** Postning asosiy videosi (tayyor render ishining surati). `jobId` faqat admin/MCP javobida; ommaviy javobda bo'lmasligi mumkin. */
export const PostMainVideoSchema = z.object({
  jobId: z.string().optional(),
  /** `render` — video xizmati ishi, `upload` — egasi o'zi yuklagan MP4. Eski qiymatlarda yo'q (= render). */
  source: z.enum(["render", "upload"]).optional(),
  /** Saqlash qatlamidagi kalit (faqat `upload`); admin/MCP javobida bor, ommaviy javobda yo'q. */
  key: z.string().optional(),
  url: z.string(),
  posterUrl: z.string().nullable().default(null),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  seconds: z.number().nonnegative(),
  mime: z.literal("video/mp4").default("video/mp4"),
});
export type PostMainVideo = z.infer<typeof PostMainVideoSchema>;

export const PostDetailSchema = z.object({
  slug: z.string(),
  title: z.string(),
  excerpt: z.string().nullable(),
  html: z.string(),
  toc: z.array(TocItemSchema),
  coverUrl: z.string().nullable(),
  /** Asosiy video (bo'lsa post sahifasida muqova o'rnida ko'rsatiladi); eski javoblarda yo'q. */
  mainVideo: PostMainVideoSchema.nullable().default(null),
  publishedAt: z.string().nullable(),
  readingTime: z.number().nullable(),
  pinned: z.boolean(),
  tags: z.array(TagSchema),
  settings: PostSettingsSchema,
  counts: z.object({
    views: z.number(),
    likes: z.number(),
    dislikes: z.number(),
    comments: z.number(),
    /** Kanalning muhokama guruhidan olingan (Telegram manbali) izohlar soni — `comments.telegramDisplay !== 'admin_only'` bo'lsa meta-qatorga qo'shiladi. */
    tgComments: z.number().default(0),
  }),
  adjacent: z.object({
    prev: AdjacentPostSchema,
    next: AdjacentPostSchema,
  }),
  related: z.array(PostListItemSchema),
  telegraphUrl: z.string().nullable().default(null),
});
export type PostDetail = z.infer<typeof PostDetailSchema>;

export const PostFeedItemSchema = z.object({
  slug: z.string(),
  title: z.string(),
  excerpt: z.string().nullable(),
  html: z.string(),
  publishedAt: z.string().nullable(),
  tags: z.array(TagSchema),
});
export type PostFeedItem = z.infer<typeof PostFeedItemSchema>;

export const PostFeedResponseSchema = z.object({
  items: z.array(PostFeedItemSchema),
});
export type PostFeedResponse = z.infer<typeof PostFeedResponseSchema>;

export const RoleSchema = z.union([z.literal("admin"), z.literal("staff"), z.literal("user")]);
export type Role = z.infer<typeof RoleSchema>;

export const MeSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: RoleSchema,
  /** Faqat admin uchun va faqat `DISTRIBUTION_ENABLED=true` bo'lganda `true` (o'chiq bo'lsa maydon umuman yo'q). */
  distributionEnabled: z.boolean().optional(),
  /** Admin va `VIDEO_ENABLED` yoqilgandagina `true`; aks holda maydon umuman yo'q (web alohida so'rov yubormaydi). */
  videoEnabled: z.boolean().optional(),
});
export type Me = z.infer<typeof MeSchema>;

// ---------------------------------------------------------------------------
// Admin: Posts
// ---------------------------------------------------------------------------

export const AdminPostStatusSchema = z.union([
  z.literal("draft"),
  z.literal("in_review"),
  z.literal("changes_requested"),
  z.literal("scheduled"),
  z.literal("published"),
  z.literal("archived"),
]);
export type AdminPostStatus = z.infer<typeof AdminPostStatusSchema>;

export const AdminPostCountsSchema = z.object({
  views: z.number(),
  likes: z.number(),
  dislikes: z.number(),
  comments: z.number(),
});

export const PostAuthorRefSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
});
export type PostAuthorRef = z.infer<typeof PostAuthorRefSchema>;

export const AdminPostListItemSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  status: AdminPostStatusSchema,
  publishedAt: z.string().nullable(),
  scheduledAt: z.string().nullable(),
  updatedAt: z.string(),
  pinned: z.boolean(),
  counts: AdminPostCountsSchema,
  tags: z.array(TagSchema),
  /** Postni yaratgan xodim/admin — faqat admin panelda ko'rinadi, ochiq saytda hech qachon. */
  createdBy: PostAuthorRefSchema.nullable().default(null),
  /** `changes_requested` holatida admin qoldirgan izoh. */
  reviewNote: z.string().nullable().default(null),
  /** Rejalashtirilgan post uchun kanal rejasi mavjudmi ("→ kanal" belgisi). */
  hasChannelPlan: z.boolean().default(false),
  /** Postda belgilangan kanal versiyasi bormi (ro'yxatdagi ★ belgisi). */
  hasChannelChoice: z.boolean().default(false),
});
export type AdminPostListItem = z.infer<typeof AdminPostListItemSchema>;

export const AdminPostTotalsSchema = z.object({
  all: z.number(),
  draft: z.number(),
  in_review: z.number(),
  changes_requested: z.number(),
  scheduled: z.number(),
  published: z.number(),
  archived: z.number(),
});
export type AdminPostTotals = z.infer<typeof AdminPostTotalsSchema>;

export const AdminPostListResponseSchema = z.object({
  items: z.array(AdminPostListItemSchema),
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  hasMore: z.boolean(),
  totals: AdminPostTotalsSchema,
});
export type AdminPostListResponse = z.infer<typeof AdminPostListResponseSchema>;

export const CreatePostBodySchema = z.object({
  title: z.string().min(1).optional(),
});
export type CreatePostBody = z.infer<typeof CreatePostBodySchema>;

export const CreatePostResponseSchema = z.object({
  id: z.string(),
  slug: z.string(),
});
export type CreatePostResponse = z.infer<typeof CreatePostResponseSchema>;

export const TelegramRefSchema = z.object({
  telegraphUrl: z.string().nullable(),
  telegraphPath: z.string().nullable(),
  channelMessageId: z.number().nullable(),
});
export type TelegramRef = z.infer<typeof TelegramRefSchema>;

// ---------------------------------------------------------------------------
// Admin: "Kanalga yuborish" (manual channel send) dialog
// ---------------------------------------------------------------------------

/** 🖼 Rasmli (kover/rasmlar bilan, caption) yoki 📝 Rasmsiz (oddiy matn xabari). */
export const ChannelModeSchema = z.union([z.literal("media"), z.literal("text")]);
export type ChannelMode = z.infer<typeof ChannelModeSchema>;

/** Qisqa / O'rtacha / Batafsil / Maksimal — uzunlik varianti (qaysi variantlar ruxsat etilishi rejimga bog'liq, `CHANNEL_MODE_VARIANTS`ga qarang). */
export const ChannelVariantSchema = z.union([z.literal("s"), z.literal("m"), z.literal("l"), z.literal("xl")]);
export type ChannelVariant = z.infer<typeof ChannelVariantSchema>;

/** Telegramning qattiq (haqiqiy API) chegaralari — variant byudjetlari doim shundan past. */
export const CHANNEL_CAPTION_HARD_LIMIT: number = TELEGRAM_LIMITS.captionMaxChars;
export const CHANNEL_TEXT_HARD_LIMIT: number = TELEGRAM_LIMITS.textMaxChars;

/** Har bir rejim uchun ruxsat etilgan variantlar (tartib — UI tugmalari tartibi bilan mos). */
export const CHANNEL_MODE_VARIANTS: Record<ChannelMode, readonly ChannelVariant[]> = {
  media: ["m", "l"],
  text: ["s", "m", "l", "xl"],
};

/**
 * Har bir rejim+variant uchun "ko'rinadigan" belgi byudjeti (builder shu
 * qiymatgacha to'ldiradi, sig'masa shu chegarada kesadi). Web oldindan
 * ko'rish shu jadvaldan "N / limit" hisoblagichini chizadi.
 */
export const CHANNEL_VARIANT_BUDGETS: Record<ChannelMode, Partial<Record<ChannelVariant, number>>> = {
  media: { m: 650, l: CHANNEL_CAPTION_HARD_LIMIT - 20 },
  text: { s: 400, m: 800, l: 1500, xl: CHANNEL_TEXT_HARD_LIMIT - 100 },
};

export function isChannelComboValid(mode: ChannelMode, variant: ChannelVariant): boolean {
  return (CHANNEL_MODE_VARIANTS[mode] as readonly ChannelVariant[]).includes(variant);
}

/** `mode`+`variant` uchun belgi byudjetini qaytaradi — kombinatsiya noto'g'ri bo'lsa `undefined`. */
export function channelVariantBudget(mode: ChannelMode, variant: ChannelVariant): number | undefined {
  return CHANNEL_VARIANT_BUDGETS[mode][variant];
}

/**
 * Rejalashtirilgan postning kanal rejasi — post saytga chiqqach, `delayMinutes`
 * daqiqadan keyin kanalga yuboriladi: yo avtomatik `variant` bilan, yo
 * `versionId` (maxsus versiya, `channel_post_versions`) bilan. `attempts` —
 * scheduler'ning (server tomonidagi) qayta urinishlar hisoblagichi.
 */
export const ChannelPlanSchema = z
  .object({
    /** `useChoice: true` bo'lsa kerak emas (yuborish paytida belgilangan versiyadan olinadi). */
    mode: ChannelModeSchema.optional(),
    variant: ChannelVariantSchema.optional(),
    versionId: z.string().uuid().optional(),
    /** `true` — yuborish paytidagi JORIY belgilangan versiya (`posts.channel_choice`) ishlatiladi. */
    useChoice: z.boolean().optional(),
    /** `sendAt` bo'lsa ahamiyatsiz va `0` bo'lishi shart (kechikish va aniq vaqt bir-birini inkor etadi). */
    delayMinutes: z.number().int().min(0).max(10080),
    /**
     * ABSOLUT yuborish vaqti (ISO, UTC): bo'lsa reja "saytga chiqqach N daqiqa" emas, aynan shu paytda yuboriladi.
     * `delayMinutes` bu holda `0`. Eski mijozlar uchun qo'shimcha maydon (ixtiyoriy).
     */
    sendAt: z.string().datetime({ offset: true }).optional(),
    attempts: z.number().int().min(0).max(100).optional(),
  })
  .refine((plan) => plan.sendAt === undefined || plan.delayMinutes === 0, {
    message: "Aniq vaqt bilan kechikish birga bo'lmaydi",
    path: ["sendAt"],
  })
  .refine(
    (plan) =>
      plan.useChoice === true ||
      (plan.versionId ? plan.mode !== undefined : plan.variant !== undefined && plan.mode !== undefined && isChannelComboValid(plan.mode, plan.variant)),
    {
      message: "Bu uzunlik ushbu rejim uchun mos emas",
      path: ["variant"],
    },
  );
export type ChannelPlan = z.infer<typeof ChannelPlanSchema>;

/** Aniq vaqtga (ABSOLUT) mo'ljallangan reja (`sendAt` bor) — `delayMinutes` bu holda ishlatilmaydi. */
export function isAbsoluteChannelPlan(plan: Pick<ChannelPlan, "sendAt"> | null | undefined): plan is Pick<ChannelPlan, "sendAt"> & { sendAt: string } {
  return typeof plan?.sendAt === "string";
}

/** Aniq vaqt eng ko'pi bilan shuncha kun keyinga qo'yiladi. */
export const CHANNEL_SEND_AT_MAX_DAYS = 365;


/** Yuborish/ko'rish tanlovi: avtomatik `{mode, variant}` yoki maxsus `{versionId}`. */
export const ChannelAutoSelectionSchema = z
  .object({ mode: ChannelModeSchema, variant: ChannelVariantSchema })
  .refine((v) => isChannelComboValid(v.mode, v.variant), {
    message: "Bu uzunlik ushbu rejim uchun mos emas",
    path: ["variant"],
  });
export const ChannelVersionSelectionSchema = z.object({ versionId: z.string().uuid() });
export const ChannelSelectionSchema = z.union([ChannelVersionSelectionSchema, ChannelAutoSelectionSchema]);
export type ChannelSelection = z.infer<typeof ChannelSelectionSchema>;

export const ChannelMessageTypeSchema = z.union([z.literal("text"), z.literal("photo"), z.literal("album")]);
export type ChannelMessageTypeValue = z.infer<typeof ChannelMessageTypeSchema>;

export const ChannelMediaKindSchema = z.union([z.literal("cover"), z.literal("content")]);
export type ChannelMediaKind = z.infer<typeof ChannelMediaKindSchema>;

export const ChannelMediaItemSchema = z.object({
  url: z.string(),
  kind: ChannelMediaKindSchema,
  alt: z.string().nullable(),
});
export type ChannelMediaItem = z.infer<typeof ChannelMediaItemSchema>;

export const ChannelAlreadySentSchema = z
  .object({
    at: z.string(),
    mode: ChannelModeSchema,
    /** Avtomatik variant bilan yuborilgan bo'lsa; maxsus versiya bilan yuborilgan bo'lsa `null`. */
    variant: ChannelVariantSchema.nullable(),
    versionId: z.string().nullable().default(null),
    versionName: z.string().nullable().default(null),
    messageUrl: z.string().nullable(),
  })
  .nullable();
export type ChannelAlreadySent = z.infer<typeof ChannelAlreadySentSchema>;

export const ChannelPreviewRequestSchema = ChannelSelectionSchema;
export type ChannelPreviewRequest = z.infer<typeof ChannelPreviewRequestSchema>;

export const ChannelInfoSchema = z.object({
  /** `getChat` dan kanal nomi — topilmasa `null` (UI sozlangan id'ni ko'rsatadi). */
  title: z.string().nullable(),
  username: z.string().nullable(),
});
export type ChannelInfo = z.infer<typeof ChannelInfoSchema>;

export const ChannelPreviewResponseSchema = z.object({
  mode: ChannelModeSchema,
  variant: ChannelVariantSchema.nullable(),
  versionId: z.string().nullable().default(null),
  captionHtml: z.string(),
  visibleLength: z.number(),
  limit: z.number(),
  truncated: z.boolean(),
  media: z.array(ChannelMediaItemSchema),
  alreadySent: ChannelAlreadySentSchema,
  channel: ChannelInfoSchema,
});
export type ChannelPreviewResponse = z.infer<typeof ChannelPreviewResponseSchema>;

export const ChannelSendRequestSchema = z.union([
  z.object({ versionId: z.string().uuid(), replaceExisting: z.boolean().optional() }),
  z.object({ mode: ChannelModeSchema, variant: ChannelVariantSchema, replaceExisting: z.boolean().optional() }),
]);
export type ChannelSendRequest = z.infer<typeof ChannelSendRequestSchema>;

export const ChannelSendResponseSchema = z.object({
  mode: ChannelModeSchema,
  variant: ChannelVariantSchema.nullable(),
  versionId: z.string().nullable().default(null),
  messageType: ChannelMessageTypeSchema,
  messageIds: z.array(z.number()),
  messageUrl: z.string().nullable(),
  sentAt: z.string(),
});
export type ChannelSendResponse = z.infer<typeof ChannelSendResponseSchema>;

// --- Preflight ("Telegram cheklovlari") ---

export const ChannelCheckStatusSchema = z.union([z.literal("ok"), z.literal("warn"), z.literal("error")]);
export type ChannelCheckStatus = z.infer<typeof ChannelCheckStatusSchema>;

/** UI guruhlari: Matn / Rasmlar / Albom / Sozlamalar. */
export const ChannelCheckGroupSchema = z.union([
  z.literal("text"),
  z.literal("media"),
  z.literal("album"),
  z.literal("config"),
]);
export type ChannelCheckGroup = z.infer<typeof ChannelCheckGroupSchema>;

export const ChannelCheckSchema = z.object({
  /** Barqaror kalit, masalan `media.aspect`, `text.length`. */
  id: z.string(),
  group: ChannelCheckGroupSchema,
  status: ChannelCheckStatusSchema,
  /** Qisqa sarlavha (masalan "Nisbat"). */
  title: z.string(),
  /** Qisqa o'zbekcha xabar (masalan "nisbat 24:1, ruxsat 20:1 — rasmni qirqing"). */
  message: z.string(),
  /** Joriy qiymat (inson o'qiydigan matn) va ruxsat etilgan chegara. */
  value: z.string().nullable(),
  limit: z.string().nullable(),
  /** Rasm bilan bog'liq tekshiruvlar uchun rasm URL'i. */
  imageUrl: z.string().nullable(),
});
export type ChannelCheck = z.infer<typeof ChannelCheckSchema>;

export const ChannelMediaFileInfoSchema = z.object({
  bytes: z.number(),
  width: z.number(),
  height: z.number(),
  format: z.string(),
});

export const ChannelMediaReportSchema = z.object({
  url: z.string(),
  /** Fayl nomi (UI uchun), masalan "cover.webp". */
  name: z.string(),
  kind: ChannelMediaKindSchema,
  original: ChannelMediaFileInfoSchema.extend({ animated: z.boolean() }).nullable(),
  sent: ChannelMediaFileInfoSchema.nullable(),
  error: z.string().nullable(),
});
export type ChannelMediaReport = z.infer<typeof ChannelMediaReportSchema>;

export const ChannelPreflightResponseSchema = z.object({
  canSend: z.boolean(),
  checks: z.array(ChannelCheckSchema),
  media: z.array(ChannelMediaReportSchema),
  text: z.object({ visibleLength: z.number(), limit: z.number() }),
  /** Albom bo'yicha jami yuklanadigan bayt (JPEG'ga aylantirilgandan keyin). */
  totalUploadBytes: z.number(),
  errorCount: z.number(),
  warnCount: z.number(),
});
export type ChannelPreflightResponse = z.infer<typeof ChannelPreflightResponseSchema>;

/** Preflight rad etganda 422 javobi. */
export const ChannelPreflightFailedSchema = z.object({
  error: z.string(),
  preflight: ChannelPreflightResponseSchema,
});
export type ChannelPreflightFailed = z.infer<typeof ChannelPreflightFailedSchema>;

// --- Belgilangan (asosiy) kanal versiyasi ---

/** Postning bitta tanlangan kanal ko'rinishi: avtomatik `{mode, variant}` yoki maxsus versiya. */
export const ChannelChoiceSchema = z.union([
  z
    .object({ kind: z.literal("auto"), mode: ChannelModeSchema, variant: ChannelVariantSchema })
    .refine((v) => isChannelComboValid(v.mode, v.variant), {
      message: "Bu uzunlik ushbu rejim uchun mos emas",
      path: ["variant"],
    }),
  z.object({ kind: z.literal("version"), versionId: z.string().uuid() }),
]);
export type ChannelChoice = z.infer<typeof ChannelChoiceSchema>;

/** `PUT /admin/posts/:id/channel/choice` tanasi. */
export const SetChannelChoiceBodySchema = ChannelChoiceSchema;
export type SetChannelChoiceBody = ChannelChoice;

/** Belgilangan tanlov + hisoblangan ma'lumotlar (yorliq, uzunlik, preflight o'tadimi, kim belgilagan). */
export const ResolvedChannelChoiceSchema = z.object({
  choice: ChannelChoiceSchema,
  label: z.string(),
  mode: ChannelModeSchema,
  visibleLength: z.number(),
  limit: z.number(),
  /** Telegram cheklovlari (rejalashtirish semantikasi) bo'yicha yuborib bo'ladimi. */
  passes: z.boolean(),
  setBy: PostAuthorRefSchema.nullable(),
  setAt: z.string().nullable(),
  /** Xodim belgilagan va admin hali o'zgartirmagan/tasdiqlamagan. */
  suggestedByStaff: z.boolean(),
});
export type ResolvedChannelChoice = z.infer<typeof ResolvedChannelChoiceSchema>;

/** `POST /admin/posts/:id/publish` va `/approve` ixtiyoriy tanasi. */
/**
 * Ixtiyoriy "optimistic concurrency" token: mijoz oxirgi olgan `updatedAt` qiymatini (ISO satr, aynan serverdan
 * kelgan) qaytarib yuboradi. Server bazadagi qiymat bilan MILLISEKUND aniqligida solishtiradi; farq qilsa `409`.
 */
export const ExpectedUpdatedAtSchema = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), { message: "Noto'g'ri sana" });

/** Egasi o'z MP4 videosini yuklashni boshlash: `POST /admin/posts/:id/main-video/upload`. */
export const MainVideoUploadStartBodySchema = z.object({ size: z.number().int().positive() });
export type MainVideoUploadStartBody = z.infer<typeof MainVideoUploadStartBodySchema>;

export const MainVideoUploadStartResponseSchema = z.object({
  putUrl: z.string(),
  headers: z.record(z.string(), z.string()),
  uploadToken: z.string(),
  expiresAt: z.string(),
  maxBytes: z.number(),
});
export type MainVideoUploadStartResponse = z.infer<typeof MainVideoUploadStartResponseSchema>;

/** Yuklashni yakunlash: `POST /admin/posts/:id/main-video/upload/complete` (token + oxirgi o'qilgan `updatedAt`). */
export const MainVideoUploadCompleteBodySchema = z.object({
  uploadToken: z.string().min(1).max(2048),
  expectedUpdatedAt: ExpectedUpdatedAtSchema,
});
export type MainVideoUploadCompleteBody = z.infer<typeof MainVideoUploadCompleteBodySchema>;

export interface MainVideoUploadCompleteResponse {
  updatedAt: string;
  mainVideo: PostMainVideo;
  warnings: string[];
  alreadyApplied: boolean;
}

/** Faqat `expectedUpdatedAt` qabul qiladigan holat o'tishlari (unpublish, archive, submit, trash, restore, ...) tanasi. */
export const ExpectedUpdatedAtBodySchema = z.object({
  expectedUpdatedAt: ExpectedUpdatedAtSchema.optional(),
});
export type ExpectedUpdatedAtBody = z.infer<typeof ExpectedUpdatedAtBodySchema>;

/**
 * `PUT /admin/posts/:id/channel/schedule` — CHOP ETILGAN postni kanalga aniq vaqtda yuborishga rejalashtirish.
 * Tanlov berilmasa — yuborish paytidagi joriy belgi (`useChoice`).
 */
export const ChannelScheduleBodySchema = z.object({
  sendAt: z.string().datetime({ offset: true }),
  mode: ChannelModeSchema.optional(),
  variant: ChannelVariantSchema.optional(),
  versionId: z.string().uuid().optional(),
  useChoice: z.boolean().optional(),
  expectedUpdatedAt: ExpectedUpdatedAtSchema.optional(),
});
export type ChannelScheduleBody = z.infer<typeof ChannelScheduleBodySchema>;

/** `GET /admin/posts/:id/channel/status` — faqat o'qish uchun Telegram holati (posts + telegram_refs). */
export const ChannelStatusSchema = z.object({
  /** none — reja ham yuborish ham yo'q; planned — kutmoqda; sending — hozir yuborilmoqda; sent — yuborilgan. */
  state: z.enum(["none", "planned", "sending", "sent"]),
  plan: z.object({ kind: z.enum(["delay", "at"]), delayMinutes: z.number().int().nullable(), attempts: z.number().int() }).nullable(),
  /** Rejalashtirilgan yuborish vaqti (ISO) — faqat kutayotgan reja uchun. */
  sendAt: z.string().nullable(),
  sentAt: z.string().nullable(),
  messageIds: z.array(z.number()),
  attempts: z.number().int(),
  /** Oxirgi muvaffaqiyatsiz yuborish urinishi (qisqa, tozalangan matn); muvaffaqiyatli yuborishda `null`. */
  lastError: z.object({ message: z.string(), at: z.string().nullable() }).nullable().default(null),
});
export type ChannelStatus = z.infer<typeof ChannelStatusSchema>;

/** `409` javobi: post boshqa joyda o'zgargan — joriy `updatedAt`, kim va qaysi kanaldan oxirgi marta o'zgartirgani. */
export const PostConflictResponseSchema = z.object({
  error: z.string(),
  /** Bazadagi joriy `updatedAt` (ISO). */
  updatedAt: z.string(),
  updatedBy: PostAuthorRefSchema.nullable(),
  /** `web` | `mcp` | `telegram` | `scheduler` | `system`; eski qatorlarda `null`. */
  via: z.string().nullable(),
});
export type PostConflictResponse = z.infer<typeof PostConflictResponseSchema>;

/** Chop etishda saqlangan Telegram rejasi nima bo'lgani: yo'q / navbatga qo'yildi (`at`) / tashlandi (sababi bilan). */
export const ChannelPublishOutcomeSchema = z.union([
  z.object({ state: z.literal("none") }),
  z.object({ state: z.literal("armed"), at: z.string() }),
  z.object({ state: z.literal("dropped"), reason: z.enum(["past_time", "already_sent", "no_permission", "invalid"]) }),
]);
export type ChannelPublishOutcome = z.infer<typeof ChannelPublishOutcomeSchema>;

export const PublishPostBodySchema = z.object({
  /** `true` — chop etilgach belgilangan versiyani kanalga ham yuborish (Telegraph'dan keyin). */
  sendToChannel: z.boolean().optional(),
  expectedUpdatedAt: ExpectedUpdatedAtSchema.optional(),
});
export type PublishPostBody = z.infer<typeof PublishPostBodySchema>;

export const PublishChannelSendResultSchema = z.object({
  /** `sent` — yuborildi; `failed` — yuborilmadi (sababi `error`); `pending` — fonda davom etmoqda. */
  state: z.union([z.literal("sent"), z.literal("failed"), z.literal("pending")]),
  messageUrl: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
});
export type PublishChannelSendResult = z.infer<typeof PublishChannelSendResultSchema>;

// --- Maxsus (custom) kanal versiyalari ---

export const CHANNEL_VERSION_NAME_MAX = 80;

export const ChannelVersionSchema = z.object({
  id: z.string(),
  postId: z.string(),
  name: z.string(),
  mode: ChannelModeSchema,
  /** Cheklangan Tiptap hujjati (paragraph, hardBreak, bold/italic/underline/strike/code/link, blockquote, ro'yxatlar). */
  contentJson: z.unknown(),
  textHtml: z.string(),
  visibleLength: z.number(),
  /** Rejimga mos Telegram qattiq chegarasi (1024 / 4096). */
  limit: z.number(),
  overLimit: z.boolean(),
  imageUrls: z.array(z.string()),
  baseVariant: ChannelVariantSchema.nullable(),
  /** Manba post versiyadan keyin o'zgargan ("post o'zgargan" ishorasi). */
  postChanged: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ChannelVersion = z.infer<typeof ChannelVersionSchema>;

/** Postdagi tanlanishi mumkin bo'lgan rasmlar (kover birinchi). */
export const ChannelPostImageOptionSchema = z.object({
  url: z.string(),
  kind: ChannelMediaKindSchema,
  alt: z.string().nullable(),
});
export type ChannelPostImageOption = z.infer<typeof ChannelPostImageOptionSchema>;

export const ChannelVersionsResponseSchema = z.object({
  versions: z.array(ChannelVersionSchema),
  /** Avtomatik variantlar xulosasi (UI "Avtomatik" bo'limi uchun). */
  autoVariants: z.array(z.object({ mode: ChannelModeSchema, variant: ChannelVariantSchema, limit: z.number() })),
  /** Postdagi rasmlar (kover + kontent) — rasm tanlagich uchun. */
  postImages: z.array(ChannelPostImageOptionSchema),
  /** Joriy belgilangan versiya (yo'q bo'lsa `null`). */
  choice: ResolvedChannelChoiceSchema.nullable().default(null),
});
export type ChannelVersionsResponse = z.infer<typeof ChannelVersionsResponseSchema>;

export const CreateChannelVersionBodySchema = z.object({
  mode: ChannelModeSchema,
  fromVariant: ChannelVariantSchema.optional(),
  fromVersionId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(CHANNEL_VERSION_NAME_MAX).optional(),
});
export type CreateChannelVersionBody = z.infer<typeof CreateChannelVersionBodySchema>;

export const UpdateChannelVersionBodySchema = z.object({
  name: z.string().trim().min(1).max(CHANNEL_VERSION_NAME_MAX).optional(),
  contentJson: z.unknown().optional(),
  imageUrls: z.array(z.string()).max(TELEGRAM_LIMITS.mediaGroupMaxItems).optional(),
  mode: ChannelModeSchema.optional(),
});
export type UpdateChannelVersionBody = z.infer<typeof UpdateChannelVersionBodySchema>;

export const AdminPostDetailSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  excerpt: z.string().nullable(),
  contentJson: z.unknown(),
  coverUrl: z.string().nullable(),
  /** Asosiy video (`jobId` bilan); yo'q bo'lsa `null`. */
  mainVideo: PostMainVideoSchema.nullable().default(null),
  status: AdminPostStatusSchema,
  publishedAt: z.string().nullable(),
  scheduledAt: z.string().nullable(),
  /** Rejalashtirilgan post uchun kanal rejasi (yo'q bo'lsa `null`). */
  channelPlan: ChannelPlanSchema.nullable().default(null),
  /** Post chop etilgach kanalga yuborish vaqti (hali yuborilmagan bo'lsa). */
  channelSendAt: z.string().nullable().default(null),
  /** Belgilangan kanal versiyasi (yo'q bo'lsa `null`). */
  channelChoice: ResolvedChannelChoiceSchema.nullable().default(null),
  pinned: z.boolean(),
  settings: PostSettingsSchema,
  tags: z.array(TagSchema),
  readingTime: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  counts: AdminPostCountsSchema,
  telegram: TelegramRefSchema.nullable().default(null),
  createdBy: PostAuthorRefSchema.nullable().default(null),
  updatedBy: PostAuthorRefSchema.nullable().default(null),
  /** Oxirgi o'zgarish qaysi kanaldan (`web` | `mcp` | `telegram` | `scheduler` | `system`); eski qatorlarda `null`. */
  updatedVia: z.string().nullable().default(null),
  reviewNote: z.string().nullable().default(null),
  submittedAt: z.string().nullable().default(null),
  reviewedBy: PostAuthorRefSchema.nullable().default(null),
  reviewedAt: z.string().nullable().default(null),
});
export type AdminPostDetail = z.infer<typeof AdminPostDetailSchema>;

export const UpdatePostBodySchema = z.object({
  title: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
  excerpt: z.string().nullable().optional(),
  contentJson: z.unknown().optional(),
  coverUrl: z.string().nullable().optional(),
  /** Faqat admin: shu postning tayyor render ishi — asosiy video qilib o'rnatiladi; `null` — olib tashlaydi. */
  mainVideoJobId: z.string().uuid().nullable().optional(),
  tagSlugs: z.array(z.string()).optional(),
  settings: PostSettingsSchema.partial().optional(),
  pinned: z.boolean().optional(),
  scheduledAt: z.string().nullable().optional(),
  /** Faqat admin; rejalashtirilgan postda kanal rejasini o'rnatadi/`null` bilan o'chiradi. */
  channelPlan: ChannelPlanSchema.nullable().optional(),
  /** Ixtiyoriy: oxirgi olingan `updatedAt`; bazadagidan farq qilsa `409` va hech narsa o'zgarmaydi. */
  expectedUpdatedAt: ExpectedUpdatedAtSchema.optional(),
  /**
   * Ixtiyoriy: `true` — "meniki bilan almashtirish" niyati. `expectedUpdatedAt`siz yuborilganda yozishdan oldin joriy holat
   * (oraliq/aktyor qoidasidan qat'i nazar) `overwrite` sababli revision sifatida saqlanadi — lekin bir aktyor uchun qisqa
   * oraliqda (60 soniya) bittadan ortiq emas (tarix cheklovini to'ldirib yubormaslik uchun). Maydon EMAS.
   */
  overwrite: z.boolean().optional(),
});
export type UpdatePostBody = z.infer<typeof UpdatePostBodySchema>;

/** Fields a `staff` role account is allowed to touch via `PATCH /admin/posts/:id`. */
export const STAFF_EDITABLE_POST_FIELDS = ["title", "slug", "excerpt", "contentJson", "coverUrl", "tagSlugs"] as const;

export const SubmitPostResponseSchema = z.object({
  id: z.string(),
  status: AdminPostStatusSchema,
  submittedAt: z.string().nullable(),
  /** Yuborishdan keyingi `updatedAt` — mijoz keyingi so'rovlarda `expectedUpdatedAt` sifatida ishlatadi. */
  updatedAt: z.string().optional(),
});
export type SubmitPostResponse = z.infer<typeof SubmitPostResponseSchema>;

export const RequestChangesBodySchema = z.object({
  note: z.string().trim().min(1).max(2000),
  expectedUpdatedAt: ExpectedUpdatedAtSchema.optional(),
});
export type RequestChangesBody = z.infer<typeof RequestChangesBodySchema>;

export const StaffPostsSummarySchema = z.object({
  counts: z.object({
    draft: z.number(),
    in_review: z.number(),
    changes_requested: z.number(),
    published: z.number(),
    archived: z.number(),
  }),
  recent: z.array(AdminPostListItemSchema),
});
export type StaffPostsSummary = z.infer<typeof StaffPostsSummarySchema>;

export const UpdatePostResponseSchema = z.object({
  updatedAt: z.string(),
});
export type UpdatePostResponse = z.infer<typeof UpdatePostResponseSchema>;

export const SchedulePostBodySchema = z.object({
  scheduledAt: z.string(),
  /** Yo'q (berilmagan) — saqlangan Telegram rejasi QOLADI; `null` — reja o'chiriladi. */
  channelPlan: ChannelPlanSchema.nullable().optional(),
  expectedUpdatedAt: ExpectedUpdatedAtSchema.optional(),
});
export type SchedulePostBody = z.infer<typeof SchedulePostBodySchema>;

export const AdminPostPreviewSchema = PostDetailSchema.omit({ publishedAt: true }).extend({
  status: AdminPostStatusSchema,
  publishedAt: z.string().nullable(),
});
export type AdminPostPreview = z.infer<typeof AdminPostPreviewSchema>;

// ---------------------------------------------------------------------------
// Admin: Media
// ---------------------------------------------------------------------------

export const MediaSchema = z.object({
  id: z.string(),
  key: z.string(),
  url: z.string(),
  mime: z.string(),
  size: z.number(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  alt: z.string().nullable(),
  createdAt: z.string(),
});
export type Media = z.infer<typeof MediaSchema>;

export const MediaListResponseSchema = z.object({
  items: z.array(MediaSchema),
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  hasMore: z.boolean(),
});
export type MediaListResponse = z.infer<typeof MediaListResponseSchema>;

// ---------------------------------------------------------------------------
// Admin: Tags
// ---------------------------------------------------------------------------

export const CreateTagBodySchema = z.object({
  name: z.string().min(1),
  slug: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
});
export type CreateTagBody = z.infer<typeof CreateTagBodySchema>;

export const UpdateTagBodySchema = z.object({
  name: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
});
export type UpdateTagBody = z.infer<typeof UpdateTagBodySchema>;

// ---------------------------------------------------------------------------
// Site settings
// ---------------------------------------------------------------------------

export const SocialLinksSchema = z.object({
  telegram: z.string().nullable().default(null),
  github: z.string().nullable().default(null),
  x: z.string().nullable().default(null),
  email: z.string().nullable().default(null),
});
export type SocialLinks = z.infer<typeof SocialLinksSchema>;

export const DEFAULT_SOCIAL_LINKS: SocialLinks = {
  telegram: null,
  github: null,
  x: null,
  email: null,
};

export const AboutContentSchema = z.object({
  json: z.unknown().nullable(),
  html: z.string(),
});
export type AboutContent = z.infer<typeof AboutContentSchema>;

/** Telegram izohlari sahifada qayerda ko'rinishi — admin panelda /admin/sozlamalar orqali boshqariladi. */
export const TelegramDisplayModeSchema = z.union([
  z.literal("admin_only"),
  z.literal("separate"),
  z.literal("mixed"),
]);
export type TelegramDisplayMode = z.infer<typeof TelegramDisplayModeSchema>;

export const TelegramSettingsSchema = z.object({
  notifyComments: z.boolean().default(true),
  digestEnabled: z.boolean().default(false),
  /** Bot aniqlagan muhokama guruhi id'si — faqat o'qish uchun (admin panelda ko'rsatiladi), avtomatik to'ldiriladi. */
  discussionGroupId: z.number().nullable().default(null),
  /** Telegram'dan kelgan izohlar sahifada qanday ko'rsatilishi — standart: faqat admin panelda. */
  telegramDisplay: TelegramDisplayModeSchema.default("admin_only"),
});
export type TelegramSettings = z.infer<typeof TelegramSettingsSchema>;

export const DEFAULT_TELEGRAM_SETTINGS: TelegramSettings = {
  notifyComments: true,
  digestEnabled: false,
  discussionGroupId: null,
  telegramDisplay: "admin_only",
};

export const SiteSettingsAdminSchema = z.object({
  about: AboutContentSchema,
  social: SocialLinksSchema,
  defaultPostSettings: PostSettingsSchema,
  telegram: TelegramSettingsSchema,
});
export type SiteSettingsAdmin = z.infer<typeof SiteSettingsAdminSchema>;

export const UpdateSiteSettingsBodySchema = z.object({
  about: z.object({ json: z.unknown() }).optional(),
  social: SocialLinksSchema.partial().optional(),
  defaultPostSettings: PostSettingsSchema.partial().optional(),
  telegram: TelegramSettingsSchema.partial().optional(),
});
export type UpdateSiteSettingsBody = z.infer<typeof UpdateSiteSettingsBodySchema>;

// ---------------------------------------------------------------------------
// Admin: Telegram (Phase 6)
// ---------------------------------------------------------------------------

export const TelegramStatusSchema = z.union([
  z.object({ configured: z.literal(false) }),
  z.object({
    configured: z.literal(true),
    me: z.object({ id: z.number(), username: z.string().nullable(), firstName: z.string() }).nullable(),
    webhook: z
      .object({
        url: z.string(),
        hasCustomCertificate: z.boolean().optional(),
        pendingUpdateCount: z.number().optional(),
        lastErrorDate: z.number().optional(),
        lastErrorMessage: z.string().optional(),
      })
      .nullable(),
    channel: z.string().nullable(),
    adminChat: z.string().nullable(),
  }),
]);
export type TelegramStatus = z.infer<typeof TelegramStatusSchema>;

export const PublicSiteConfigSchema = z.object({
  siteName: z.string(),
  siteDescription: z.string(),
  turnstileSiteKey: z.string(),
  umamiScriptUrl: z.string(),
  umamiWebsiteId: z.string(),
  githubLoginEnabled: z.boolean(),
  // `githubLoginEnabled` sharhlovchi (commenter) toggle'iga bog'liq — xodimlar
  // uchun "GitHub bilan kirish" tugmasi shu bayroqdan MUSTAQIL, faqat
  // clientId/clientSecret sozlanganiga qarab ko'rsatiladi.
  githubConfigured: z.boolean().default(false),
  // Default — eski API versiyasi bu maydonni qaytarmasa ham web ishlasin (deploy tartibi).
  telegramDisplay: TelegramDisplayModeSchema.default("admin_only"),
});
export type PublicSiteConfig = z.infer<typeof PublicSiteConfigSchema>;

export const PublicSiteSchema = z.object({
  about: z.object({ html: z.string() }),
  social: SocialLinksSchema,
  config: PublicSiteConfigSchema,
});
export type PublicSite = z.infer<typeof PublicSiteSchema>;

// ---------------------------------------------------------------------------
// Admin: Integration settings (Phase 8 — admin-managed, env-or-db precedence)
// ---------------------------------------------------------------------------

export const SettingSourceSchema = z.union([z.literal("env"), z.literal("db"), z.literal("none")]);
export type SettingSource = z.infer<typeof SettingSourceSchema>;

/** Har bir maydon uchun: joriy qiymat (parol bo'lsa maskalangan), qayerdan kelgani va sozlanganmi. */
function adminField<T extends z.ZodTypeAny>(value: T) {
  return z.object({
    value,
    source: SettingSourceSchema,
    isSet: z.boolean(),
    envVar: z.string().nullable(),
  });
}
export interface AdminField<T> {
  value: T;
  source: SettingSource;
  isSet: boolean;
  envVar: string | null;
}

/** Parol maydonlari o'zgarmagan holda qayta yuborilsa (mask ko'rinishi), server buni "o'zgartirmaslik" belgisi deb qabul qiladi. */
export const SECRET_KEEP_PREFIX = "••••";

export const TelegramSettingsAdminSchema = z.object({
  botToken: adminField(z.string()),
  webhookSecret: adminField(z.string()),
  adminChatId: adminField(z.string()),
  adminUserIds: adminField(z.string()),
  channelId: adminField(z.string()),
  apiRoot: adminField(z.string()),
  notifyComments: adminField(z.boolean()),
  digestEnabled: adminField(z.boolean()),
  telegramDisplay: adminField(TelegramDisplayModeSchema),
  /** Faqat o'qish uchun — bot avtomatik aniqlaydi (muhokama guruhida forward xabarini ko'rgach), UI'da patch qilinmaydi. */
  discussionGroupId: z.number().nullable(),
  enabled: z.boolean(),
  disabledReason: z.string().nullable(),
});
export type TelegramSettingsAdmin = z.infer<typeof TelegramSettingsAdminSchema>;

export const TelegraphSettingsAdminSchema = z.object({
  enabled: adminField(z.boolean()),
  accessToken: adminField(z.string()),
});
export type TelegraphSettingsAdmin = z.infer<typeof TelegraphSettingsAdminSchema>;

export const TurnstileSettingsAdminSchema = z.object({
  siteKey: adminField(z.string()),
  secretKey: adminField(z.string()),
  required: adminField(z.boolean()),
});
export type TurnstileSettingsAdmin = z.infer<typeof TurnstileSettingsAdminSchema>;

export const R2SettingsAdminSchema = z.object({
  accountId: adminField(z.string()),
  accessKeyId: adminField(z.string()),
  secretAccessKey: adminField(z.string()),
  bucket: adminField(z.string()),
  publicUrl: adminField(z.string()),
});
export type R2SettingsAdmin = z.infer<typeof R2SettingsAdminSchema>;

export const UmamiSettingsAdminSchema = z.object({
  apiUrl: adminField(z.string()),
  websiteId: adminField(z.string()),
  scriptUrl: adminField(z.string()),
  apiKey: adminField(z.string()),
  username: adminField(z.string()),
  password: adminField(z.string()),
});
export type UmamiSettingsAdmin = z.infer<typeof UmamiSettingsAdminSchema>;

export const GithubSettingsAdminSchema = z.object({
  clientId: adminField(z.string()),
  clientSecret: adminField(z.string()),
  loginEnabled: adminField(z.boolean()),
  restartRequired: z.boolean(),
  callbackUrl: z.string(),
});
export type GithubSettingsAdmin = z.infer<typeof GithubSettingsAdminSchema>;

export const GeneralSettingsAdminSchema = z.object({
  siteName: adminField(z.string()),
  siteDescription: adminField(z.string()),
});
export type GeneralSettingsAdmin = z.infer<typeof GeneralSettingsAdminSchema>;

export const SettingsAdminSchema = z.object({
  telegram: TelegramSettingsAdminSchema,
  telegraph: TelegraphSettingsAdminSchema,
  turnstile: TurnstileSettingsAdminSchema,
  r2: R2SettingsAdminSchema,
  umami: UmamiSettingsAdminSchema,
  github: GithubSettingsAdminSchema,
  general: GeneralSettingsAdminSchema,
});
export type SettingsAdmin = z.infer<typeof SettingsAdminSchema>;

export const TelegramSettingsPatchSchema = z.object({
  botToken: z.string().optional(),
  webhookSecret: z.string().optional(),
  adminChatId: z.string().optional(),
  adminUserIds: z.string().optional(),
  channelId: z.string().optional(),
  apiRoot: z.string().optional(),
  notifyComments: z.boolean().optional(),
  digestEnabled: z.boolean().optional(),
  telegramDisplay: TelegramDisplayModeSchema.optional(),
});
export type TelegramSettingsPatch = z.infer<typeof TelegramSettingsPatchSchema>;

export const TelegraphSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  accessToken: z.string().optional(),
});
export type TelegraphSettingsPatch = z.infer<typeof TelegraphSettingsPatchSchema>;

export const TurnstileSettingsPatchSchema = z.object({
  siteKey: z.string().optional(),
  secretKey: z.string().optional(),
  required: z.boolean().optional(),
});
export type TurnstileSettingsPatch = z.infer<typeof TurnstileSettingsPatchSchema>;

export const R2SettingsPatchSchema = z.object({
  accountId: z.string().optional(),
  accessKeyId: z.string().optional(),
  secretAccessKey: z.string().optional(),
  bucket: z.string().optional(),
  publicUrl: z.string().optional(),
});
export type R2SettingsPatch = z.infer<typeof R2SettingsPatchSchema>;

export const UmamiSettingsPatchSchema = z.object({
  apiUrl: z.string().optional(),
  websiteId: z.string().optional(),
  scriptUrl: z.string().optional(),
  apiKey: z.string().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
});
export type UmamiSettingsPatch = z.infer<typeof UmamiSettingsPatchSchema>;

export const GithubSettingsPatchSchema = z.object({
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  loginEnabled: z.boolean().optional(),
});
export type GithubSettingsPatch = z.infer<typeof GithubSettingsPatchSchema>;

export const GeneralSettingsPatchSchema = z.object({
  siteName: z.string().optional(),
  siteDescription: z.string().optional(),
});
export type GeneralSettingsPatch = z.infer<typeof GeneralSettingsPatchSchema>;

export const SettingsPatchSchema = z.object({
  telegram: TelegramSettingsPatchSchema.optional(),
  telegraph: TelegraphSettingsPatchSchema.optional(),
  turnstile: TurnstileSettingsPatchSchema.optional(),
  r2: R2SettingsPatchSchema.optional(),
  umami: UmamiSettingsPatchSchema.optional(),
  github: GithubSettingsPatchSchema.optional(),
  general: GeneralSettingsPatchSchema.optional(),
});
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const SettingsSectionSchema = z.union([
  z.literal("telegram"),
  z.literal("telegraph"),
  z.literal("turnstile"),
  z.literal("r2"),
  z.literal("umami"),
  z.literal("github"),
]);
export type SettingsSection = z.infer<typeof SettingsSectionSchema>;

export const SettingsTestResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type SettingsTestResult = z.infer<typeof SettingsTestResultSchema>;

export const GenerateSecretResponseSchema = z.object({ secret: z.string() });
export type GenerateSecretResponse = z.infer<typeof GenerateSecretResponseSchema>;

// ---------------------------------------------------------------------------
// Device identity (Phase 4)
// ---------------------------------------------------------------------------

export const DeviceMeUserSchema = z.object({
  name: z.string().nullable(),
  image: z.string().nullable(),
  role: z.union([z.literal("admin"), z.literal("user")]),
});
export type DeviceMeUser = z.infer<typeof DeviceMeUserSchema>;

export const DeviceMeSchema = z.object({
  device: z.boolean(),
  user: DeviceMeUserSchema.nullable(),
});
export type DeviceMe = z.infer<typeof DeviceMeSchema>;

// ---------------------------------------------------------------------------
// Comments & reactions (Phase 4)
// ---------------------------------------------------------------------------

export const CommentSortSchema = z.union([z.literal("new"), z.literal("top")]);
export type CommentSort = z.infer<typeof CommentSortSchema>;

export const ReactionTypeSchema = z.union([z.literal("like"), z.literal("dislike")]);
export type ReactionType = z.infer<typeof ReactionTypeSchema>;

export const CommentSourceSchema = z.union([z.literal("web"), z.literal("telegram")]);
export type CommentSourceValue = z.infer<typeof CommentSourceSchema>;

export interface CommentNode {
  id: string;
  parentId: string | null;
  depth: number;
  authorName: string;
  authorImage: string | null;
  authorIsAdmin: boolean;
  authorVerified: boolean;
  isMine: boolean;
  editableUntil: string | null;
  body: string;
  bodyHtml: string;
  pending: boolean;
  deleted: boolean;
  createdAt: string;
  editedAt: string | null;
  likes: number;
  dislikes: number;
  replies: CommentNode[];
  /** 'web' — sayt/panel orqali yozilgan; 'telegram' — kanalning muhokama guruhidan olingan. */
  source: CommentSourceValue;
  /** `source === 'telegram'` bo'lsa Telegram username (bo'lsa) — badge uchun. */
  tgUsername: string | null;
}

export const CommentNodeSchema: z.ZodType<CommentNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    parentId: z.string().nullable(),
    depth: z.number(),
    authorName: z.string(),
    authorImage: z.string().nullable(),
    authorIsAdmin: z.boolean(),
    authorVerified: z.boolean(),
    isMine: z.boolean(),
    editableUntil: z.string().nullable(),
    body: z.string(),
    bodyHtml: z.string(),
    pending: z.boolean(),
    deleted: z.boolean(),
    createdAt: z.string(),
    editedAt: z.string().nullable(),
    likes: z.number(),
    dislikes: z.number(),
    replies: z.array(CommentNodeSchema),
    source: CommentSourceSchema,
    tgUsername: z.string().nullable(),
  }),
);

export const CommentsMeSchema = z.object({
  deviceOk: z.boolean(),
  reactions: z.record(z.string(), ReactionTypeSchema),
  postReaction: ReactionTypeSchema.nullable(),
  ownIds: z.array(z.string()),
});
export type CommentsMe = z.infer<typeof CommentsMeSchema>;

export const CommentsListResponseSchema = z.object({
  items: z.array(CommentNodeSchema),
  nextCursor: z.string().nullable(),
  total: z.number(),
  me: CommentsMeSchema,
  /** `comments.telegramDisplay === 'separate'` bo'lsagina to'ldiriladi — Telegram daraxti web daraxtdan alohida. */
  telegram: z.array(CommentNodeSchema).optional(),
  telegramTotal: z.number().optional(),
  /** Telegram muhokama guruhidagi post xabariga to'g'ridan-to'g'ri havola (izohlar ochiladi) — aniqlanmasa `null`. */
  telegramThreadUrl: z.string().nullable().optional(),
});
export type CommentsListResponse = z.infer<typeof CommentsListResponseSchema>;

export const CreateCommentBodySchema = z.object({
  parentId: z.string().nullable().optional(),
  authorName: z.string().trim().min(2).max(40).optional(),
  body: z.string().min(1).max(4000),
  turnstileToken: z.string().optional(),
  website: z.string().optional(),
});
export type CreateCommentBody = z.infer<typeof CreateCommentBodySchema>;

export const CreateCommentResponseSchema = z.object({
  comment: CommentNodeSchema,
});
export type CreateCommentResponse = z.infer<typeof CreateCommentResponseSchema>;

export const UpdateCommentBodySchema = z.object({
  body: z.string().min(1).max(4000),
});
export type UpdateCommentBody = z.infer<typeof UpdateCommentBodySchema>;

export const ReactionBodySchema = z.object({
  type: ReactionTypeSchema.nullable(),
});
export type ReactionBody = z.infer<typeof ReactionBodySchema>;

export const ReactionResponseSchema = z.object({
  likes: z.number(),
  dislikes: z.number(),
  mine: ReactionTypeSchema.nullable(),
});
export type ReactionResponse = z.infer<typeof ReactionResponseSchema>;

export const ReactionMeResponseSchema = z.object({
  mine: ReactionTypeSchema.nullable(),
});
export type ReactionMeResponse = z.infer<typeof ReactionMeResponseSchema>;

// ---------------------------------------------------------------------------
// Admin: comments & bans
// ---------------------------------------------------------------------------

export const AdminCommentStatusSchema = z.union([
  z.literal("visible"),
  z.literal("pending"),
  z.literal("hidden"),
  z.literal("deleted"),
]);
export type AdminCommentStatus = z.infer<typeof AdminCommentStatusSchema>;

export const AdminCommentItemSchema = z.object({
  id: z.string(),
  postId: z.string(),
  postSlug: z.string(),
  postTitle: z.string(),
  parentId: z.string().nullable(),
  authorName: z.string(),
  authorUserId: z.string().nullable(),
  authorIsAdmin: z.boolean(),
  authorImage: z.string().nullable(),
  body: z.string(),
  bodyHtml: z.string(),
  status: AdminCommentStatusSchema,
  likes: z.number(),
  dislikes: z.number(),
  ipHashShort: z.string().nullable(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  source: CommentSourceSchema,
  tgUsername: z.string().nullable(),
  /** Telegram guruhidagi ushbu izoh xabariga ochish havolasi ("Telegram'da ochish") — faqat `source==='telegram'` va aniqlansa. */
  tgThreadUrl: z.string().nullable(),
  /** Muallifni bloklash mumkinmi (Telegram izohlarida `tg_user_id` bo'lmasa — yo'q). */
  canBan: z.boolean(),
  /** Tuzatishdan oldingi admin javobi (web manbali, ota izohi Telegram'da) — "Telegramga yuborish" mumkin. */
  canSendToTelegram: z.boolean(),
  /** Javob bo'lsa: ota izoh konteksti (excerpt `body`dan olinadi, oddiy matn, 200 belgigacha). */
  parent: z
    .object({
      id: z.string(),
      authorName: z.string(),
      excerpt: z.string(),
      status: AdminCommentStatusSchema,
    })
    .nullable(),
  /** Bevosita javoblar soni (barcha statuslar). */
  replyCount: z.number(),
  /** Bevosita javoblar orasida admin javobi bormi. */
  hasAdminReply: z.boolean(),
});
export type AdminCommentItem = z.infer<typeof AdminCommentItemSchema>;

export const AdminCommentCountsSchema = z.object({
  all: z.number(),
  pending: z.number(),
  visible: z.number(),
  hidden: z.number(),
  deleted: z.number(),
});
export type AdminCommentCounts = z.infer<typeof AdminCommentCountsSchema>;

export const AdminCommentSourceCountsSchema = z.object({
  all: z.number(),
  web: z.number(),
  telegram: z.number(),
});
export type AdminCommentSourceCounts = z.infer<typeof AdminCommentSourceCountsSchema>;

export const AdminCommentSourceFilterSchema = z.union([
  z.literal("all"),
  z.literal("web"),
  z.literal("telegram"),
]);
export type AdminCommentSourceFilter = z.infer<typeof AdminCommentSourceFilterSchema>;

export const AdminCommentListResponseSchema = z.object({
  items: z.array(AdminCommentItemSchema),
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  hasMore: z.boolean(),
  counts: AdminCommentCountsSchema,
  sourceCounts: AdminCommentSourceCountsSchema,
});
export type AdminCommentListResponse = z.infer<typeof AdminCommentListResponseSchema>;

export const AdminCommentUpdateBodySchema = z.object({
  status: z.union([z.literal("visible"), z.literal("hidden"), z.literal("deleted")]),
});
export type AdminCommentUpdateBody = z.infer<typeof AdminCommentUpdateBodySchema>;

export const AdminCommentBulkBodySchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
  status: z.union([z.literal("visible"), z.literal("hidden"), z.literal("deleted")]),
});
export type AdminCommentBulkBody = z.infer<typeof AdminCommentBulkBodySchema>;

/** `GET /admin/comments/posts`: izohi bor postlar (filtrdagi combobox uchun). */
export const AdminCommentPostOptionSchema = z.object({
  id: z.string(),
  title: z.string(),
  total: z.number(),
  pending: z.number(),
});
export type AdminCommentPostOption = z.infer<typeof AdminCommentPostOptionSchema>;

export const AdminCommentPostsResponseSchema = z.object({
  items: z.array(AdminCommentPostOptionSchema),
});
export type AdminCommentPostsResponse = z.infer<typeof AdminCommentPostsResponseSchema>;

/** `POST /admin/comments/:id/reply` javobi: yaratilgan javob ro'yxat elementi ko'rinishida. */
export const AdminCommentReplyResponseSchema = z.object({
  id: z.string(),
  item: AdminCommentItemSchema,
});
export type AdminCommentReplyResponse = z.infer<typeof AdminCommentReplyResponseSchema>;

export const AdminCommentReplyBodySchema = z.object({
  body: z.string().min(1).max(4000),
});
export type AdminCommentReplyBody = z.infer<typeof AdminCommentReplyBodySchema>;

export const AdminCommentBanBodySchema = z.object({
  reason: z.string().max(500).optional(),
});
export type AdminCommentBanBody = z.infer<typeof AdminCommentBanBodySchema>;

export const BannedDeviceSchema = z.object({
  id: z.string(),
  deviceHash: z.string().nullable(),
  ipHash: z.string().nullable(),
  reason: z.string().nullable(),
  createdAt: z.string(),
});
export type BannedDevice = z.infer<typeof BannedDeviceSchema>;

export const BansListResponseSchema = z.object({
  items: z.array(BannedDeviceSchema),
});
export type BansListResponse = z.infer<typeof BansListResponseSchema>;

// ---------------------------------------------------------------------------
// View counting & public stats (Phase 5)
// ---------------------------------------------------------------------------

/** `POST /posts/:slug/view` javobi — `counted` shu so'rov yangi ko'rish sifatida hisoblanganini bildiradi. */
export const PostViewResponseSchema = z.object({
  counted: z.boolean(),
  views: z.number(),
});
export type PostViewResponse = z.infer<typeof PostViewResponseSchema>;

/** `GET /posts/:slug/stats` — client-side meta qator uchun DB'dan yangi hisoblar. */
export const PostStatsSchema = z.object({
  views: z.number(),
  likes: z.number(),
  dislikes: z.number(),
  comments: z.number(),
  tgComments: z.number().default(0),
});
export type PostStats = z.infer<typeof PostStatsSchema>;

// ---------------------------------------------------------------------------
// Admin: statistika (Phase 5)
// ---------------------------------------------------------------------------

export const StatsRangeSchema = z.union([
  z.literal("7d"),
  z.literal("30d"),
  z.literal("90d"),
  z.literal("all"),
]);
export type StatsRange = z.infer<typeof StatsRangeSchema>;

export const StatsTotalsSchema = z.object({
  views: z.number(),
  likes: z.number(),
  dislikes: z.number(),
  comments: z.number(),
});
export type StatsTotals = z.infer<typeof StatsTotalsSchema>;

export const StatsSeriesPointSchema = z.object({
  day: z.string(),
  views: z.number(),
  likes: z.number(),
  dislikes: z.number(),
  comments: z.number(),
});
export type StatsSeriesPoint = z.infer<typeof StatsSeriesPointSchema>;

export const StatsTopPostSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  views: z.number(),
  likes: z.number(),
  dislikes: z.number(),
  comments: z.number(),
});
export type StatsTopPost = z.infer<typeof StatsTopPostSchema>;

export const StatsRecentCommentSchema = z.object({
  id: z.string(),
  postId: z.string(),
  postSlug: z.string(),
  postTitle: z.string(),
  authorName: z.string(),
  body: z.string(),
  status: AdminCommentStatusSchema,
  createdAt: z.string(),
  source: CommentSourceSchema,
});
export type StatsRecentComment = z.infer<typeof StatsRecentCommentSchema>;

export const AdminStatsOverviewSchema = z.object({
  range: StatsRangeSchema,
  totals: StatsTotalsSchema.extend({ publishedPosts: z.number() }),
  previousTotals: StatsTotalsSchema.nullable(),
  series: z.array(StatsSeriesPointSchema),
  topPosts: z.array(StatsTopPostSchema),
  recentComments: z.array(StatsRecentCommentSchema),
  pendingComments: z.number(),
});
export type AdminStatsOverview = z.infer<typeof AdminStatsOverviewSchema>;

export const AdminPostStatsSchema = z.object({
  range: StatsRangeSchema,
  post: z.object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    status: AdminPostStatusSchema,
  }),
  totals: StatsTotalsSchema,
  previousTotals: StatsTotalsSchema.nullable(),
  series: z.array(StatsSeriesPointSchema),
  allTime: StatsTotalsSchema,
  reactionsSplit: z.object({ likes: z.number(), dislikes: z.number() }),
  recentComments: z.array(StatsRecentCommentSchema),
});
export type AdminPostStats = z.infer<typeof AdminPostStatsSchema>;

export const AdminStatsSummarySchema = z.object({
  today: z.object({ views: z.number() }),
  last7d: StatsTotalsSchema,
  last30d: StatsTotalsSchema,
  pendingComments: z.number(),
  topPosts: z.array(z.object({ slug: z.string(), title: z.string(), views: z.number() })),
});
export type AdminStatsSummary = z.infer<typeof AdminStatsSummarySchema>;

// ---------------------------------------------------------------------------
// Admin: Umami proxy (Phase 5)
// ---------------------------------------------------------------------------

export const UmamiStatsSchema = z.object({
  pageviews: z.number(),
  visitors: z.number(),
  visits: z.number(),
  bounces: z.number(),
  totaltime: z.number(),
});
export type UmamiStats = z.infer<typeof UmamiStatsSchema>;

export const UmamiSeriesPointSchema = z.object({ t: z.string(), y: z.number() });
export type UmamiSeriesPoint = z.infer<typeof UmamiSeriesPointSchema>;

export const UmamiMetricRowSchema = z.object({ label: z.string(), count: z.number() });
export type UmamiMetricRow = z.infer<typeof UmamiMetricRowSchema>;

export const AdminUmamiStatsSchema = z.union([
  z.object({ configured: z.literal(false) }),
  z.object({
    configured: z.literal(true),
    error: z.string().optional(),
    stats: UmamiStatsSchema.optional(),
    previous: UmamiStatsSchema.optional(),
    pageviewsSeries: z.array(UmamiSeriesPointSchema).optional(),
    referrers: z.array(UmamiMetricRowSchema).optional(),
    countries: z.array(UmamiMetricRowSchema).optional(),
    browsers: z.array(UmamiMetricRowSchema).optional(),
    devices: z.array(UmamiMetricRowSchema).optional(),
    pages: z.array(UmamiMetricRowSchema).optional(),
  }),
]);
export type AdminUmamiStats = z.infer<typeof AdminUmamiStatsSchema>;

// ---------------------------------------------------------------------------
// Admin: Xodimlar (staff) & taklif (invite) — helper-staff review workflow
// ---------------------------------------------------------------------------

export const StaffMemberSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string(),
  image: z.string().nullable(),
  addedAt: z.string(),
  postsCount: z.number(),
});
export type StaffMember = z.infer<typeof StaffMemberSchema>;

export const StaffInviteStatusSchema = z.union([
  z.literal("active"),
  z.literal("used"),
  z.literal("expired"),
  z.literal("revoked"),
]);
export type StaffInviteStatus = z.infer<typeof StaffInviteStatusSchema>;

export const StaffInviteSchema = z.object({
  id: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  usedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  status: StaffInviteStatusSchema,
});
export type StaffInvite = z.infer<typeof StaffInviteSchema>;

export const StaffListResponseSchema = z.object({
  staff: z.array(StaffMemberSchema),
  invites: z.array(StaffInviteSchema),
});
export type StaffListResponse = z.infer<typeof StaffListResponseSchema>;

export const CreateStaffInviteBodySchema = z.object({
  note: z.string().trim().max(200).optional(),
});
export type CreateStaffInviteBody = z.infer<typeof CreateStaffInviteBodySchema>;

/** `token` faqat SHU javobda bir marta qaytadi — keyinroq hech qayerdan qayta o'qib bo'lmaydi. */
export const CreateStaffInviteResponseSchema = z.object({
  invite: StaffInviteSchema,
  token: z.string(),
  url: z.string(),
});
export type CreateStaffInviteResponse = z.infer<typeof CreateStaffInviteResponseSchema>;

/** `url` faqat SHU javobda bir marta qaytadi (token ichida) — jurnalga yoki boshqa joyga yozilmaydi. */
export const CreateStaffPasswordLinkResponseSchema = z.object({
  url: z.string(),
  expiresAt: z.string(),
});
export type CreateStaffPasswordLinkResponse = z.infer<typeof CreateStaffPasswordLinkResponseSchema>;

export const StaffInvitePublicStatusSchema = z.union([
  z.literal("valid"),
  z.literal("expired"),
  z.literal("used"),
  z.literal("revoked"),
  z.literal("not_found"),
]);
export type StaffInvitePublicStatus = z.infer<typeof StaffInvitePublicStatusSchema>;

/** `GET /staff/invites/:token` — token'ning o'zi ekspozitsiya qilinmaydi, faqat holat + note. */
export const StaffInvitePublicSchema = z.object({
  status: StaffInvitePublicStatusSchema,
  note: z.string().nullable(),
});
export type StaffInvitePublic = z.infer<typeof StaffInvitePublicSchema>;

export const AcceptStaffInviteResponseSchema = z.object({
  ok: z.literal(true),
  role: RoleSchema,
});
export type AcceptStaffInviteResponse = z.infer<typeof AcceptStaffInviteResponseSchema>;
