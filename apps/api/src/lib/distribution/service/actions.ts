import { and, eq, inArray } from "drizzle-orm";
import { DISTRIBUTION_IMAGE_CHOICES, DISTRIBUTION_PRESET_KEY_MAX, findDistributionPreset, type DistributionImageChoice, type DistributionOptions, type DistributionOptionsPatch, type DistributionItemDto, type DistributionLinkMode, type DistributionPostResponse } from "@blog/shared";
import { db } from "../../../db/index.js";
import { distributions } from "../../../db/schema.js";
import { recordAuditSafe } from "../../audit.js";
import { fail, ok, type Actor, type ServiceResult } from "../../posts/types.js";
import { parsePublicHttpsUrl } from "../checks.js";
import { isDistributionError } from "../errors.js";
import type { ProviderId } from "../types.js";
import { PROVIDER_LABEL, ensureFreshAccount, getActiveAccount, safeErrorMessage, toConnected } from "./accounts.js";
import { listChannels } from "./channels.js";
import { listChoices, toChoiceDto } from "./choices.js";
import { legacyColumnsFromOptions, resolveExplicitOptions, syncLegacyIntoOptions } from "./variant-options.js";
import { distNow, getProvider, providerDeps } from "./env.js";
import { resolvePlan, type PlanOverrides, type ResolvedPlan } from "./prepare.js";
import { loadPostForDistribution } from "./post-source.js";
import { getVersion, listVersionRowsForPost, toVersionDto, versionOverrides } from "./versions.js";
import { getActiveDistribution, getDistribution, listForPost, toItemDto, type DistributionRow } from "./rows.js";
import { kickDistribution } from "./runner.js";

const MAX_TEXT_CHARS = 20_000;
const MIN_SCHEDULE_LEAD_MS = 30_000;
const MAX_SCHEDULE_AHEAD_MS = 366 * 86_400_000;

export interface DraftInput {
  /** `null` — qo'lda tahrirni olib tashlab, standart shablonga qaytish. `undefined` — o'zgarmaydi. */
  text?: string | null | undefined;
  imageChoice?: DistributionImageChoice | undefined;
  linkMode?: DistributionLinkMode | null | undefined;
  /** Faqat X: zanjir (thread) rejimi va " i/n" raqamlash. `undefined` — o'zgarmaydi. */
  xThread?: boolean | undefined;
  xThreadNumbering?: boolean | undefined;
  /** Variant: preset kaliti va/yoki qisman `options`. `null` — variantni olib tashlash (eski standart shablon). `undefined` — o'zgarmaydi. */
  presetKey?: string | null | undefined;
  options?: DistributionOptionsPatch | null | undefined;
}

function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code ?? e?.cause?.code;
}

export const THREAD_FROZEN_MESSAGE = "Zanjirning bir qismi allaqachon yuborilgan — matn va zanjir rejimi o'zgartirilmaydi (qayta urinish qolgan qismlardan davom etadi)";

/** Zanjirning kamida bitta tvitu platformada: matn/rejim MUZLATILGAN, qayta urinish keyingi bo'lakdan davom etadi. */
export function hasPostedThreadParts(row: Pick<DistributionRow, "threadIds"> | null | undefined): boolean {
  return (row?.threadIds?.length ?? 0) > 0;
}

export function validateDraft(provider: ProviderId, input: DraftInput): string | null {
  if (typeof input.text === "string" && input.text.length > MAX_TEXT_CHARS) return `Matn juda uzun (${MAX_TEXT_CHARS} belgidan oshmasin)`;
  if (typeof input.text === "string" && provider === "github") return "GitHub README bloki avtomatik yig'iladi — matn tahrirlanmaydi";
  if (input.imageChoice !== undefined && !DISTRIBUTION_IMAGE_CHOICES.includes(input.imageChoice)) return "Noto'g'ri rasm tanlovi";
  if (input.linkMode !== undefined && input.linkMode !== null && provider !== "linkedin") return "Havola rejimi faqat LinkedIn uchun";
  if ((input.xThread === true || input.xThreadNumbering === true) && provider !== "x") return "Zanjir (thread) rejimi faqat X uchun";
  if (typeof input.presetKey === "string") {
    if (provider === "github") return "GitHub README bloki avtomatik yig'iladi — variantlar yo'q";
    if (input.presetKey.length > DISTRIBUTION_PRESET_KEY_MAX || !findDistributionPreset(provider, input.presetKey)) return `Noma'lum preset: ${input.presetKey.slice(0, DISTRIBUTION_PRESET_KEY_MAX)}`;
  }
  if (input.options && typeof input.options === "object" && provider === "github") return "GitHub README bloki avtomatik yig'iladi — variantlar yo'q";
  return null;
}

/**
 * Variant (`presetKey`/`options`) berilgan bo'lsa: to'liq sozlamani hisoblaydi, TEKSHIRADI (provayder qoidalari + 1-faza media cheklovi) va
 * yoziladigan maydonlarni qaytaradi (`options`, `preset_key` va ulardan kelib chiqadigan eski ustunlar). Variant tanlansa qo'lda tahrir
 * (`text`) tozalanadi (matn presetdan hisoblanadi) — aniq `text` berilmagan bo'lsa. Variant berilmagan bo'lsa — hech narsa o'zgarmaydi.
 */
export function variantWrite(
  provider: ProviderId,
  input: DraftInput,
  existing: { options: DistributionOptions | null; presetKey: string | null } | null,
): { ok: true; fields: Partial<typeof distributions.$inferInsert> } | { ok: false; error: string } {
  if (input.presetKey === undefined && input.options === undefined) {
    // Variant berilmadi, lekin qatorda saqlangan options bor: eski maydonlar (rasm/havola/zanjir) ularga ham yoziladi — aks holda options ustun keladi.
    const legacy = { imageChoice: input.imageChoice, linkMode: input.linkMode, xThread: input.xThread, xThreadNumbering: input.xThreadNumbering };
    if (!existing?.options || Object.values(legacy).every((v) => v === undefined)) return { ok: true, fields: {} };
    const options = syncLegacyIntoOptions(provider, existing.options, legacy);
    return { ok: true, fields: { options, ...legacyColumnsFromOptions(provider, options) } };
  }
  if (input.presetKey === null || input.options === null) return { ok: true, fields: { options: null, presetKey: null, ...(input.text === undefined ? { text: null } : {}) } };
  const r = resolveExplicitOptions(provider, input, existing);
  if (!r.ok) return r;
  const options = syncLegacyIntoOptions(provider, r.options, { imageChoice: input.imageChoice, linkMode: input.linkMode, xThread: input.xThread, xThreadNumbering: input.xThreadNumbering });
  return { ok: true, fields: { options, presetKey: r.presetKey, ...legacyColumnsFromOptions(provider, options), ...(input.text === undefined ? { text: null } : {}) } };
}

export function draftFields(input: DraftInput): Partial<typeof distributions.$inferInsert> {
  const f: Partial<typeof distributions.$inferInsert> = {};
  if (input.text !== undefined) f.text = input.text === null || input.text.trim() === "" ? null : input.text;
  if (input.imageChoice !== undefined) f.imageChoice = input.imageChoice;
  if (input.linkMode !== undefined) f.linkMode = input.linkMode;
  if (input.xThread !== undefined) f.xThread = input.xThread;
  if (input.xThreadNumbering !== undefined) f.xThreadNumbering = input.xThreadNumbering;
  return f;
}

const CONTENT_COLUMNS = ["text", "imageChoice", "options", "presetKey", "linkMode"] as const;

/**
 * Kontent (matn/variant/rasm tanlovi) HAQIQATAN o'zgarsa, oldingi urinishdan qolgan `step`/`partial` (Instagram konteyner/child id'lari)
 * tozalanadi: ular eski kontentni ko'taradi, Instagram'da esa o'chirish yo'q. O'zgarishsiz qayta urinishda saqlanadi (resume).
 * Asosiy himoya — provayderdagi `contentKey` barmoq izi; bu yerda qo'shimcha qatlam.
 */
function staleProgressReset(row: DistributionRow, fields: Partial<typeof distributions.$inferInsert>): { step: null; partial: null } | Record<string, never> {
  const changed = CONTENT_COLUMNS.some((k) => k in fields && JSON.stringify(fields[k] ?? null) !== JSON.stringify(row[k] ?? null));
  return changed ? { step: null, partial: null } : {};
}

/** Faol qatorni topadi yoki yaratadi (unique indeks bir vaqtdagi ikki yaratishni to'xtatadi). */
export async function ensureActiveRow(actor: Actor, postId: string, provider: ProviderId): Promise<DistributionRow> {
  const existing = await getActiveDistribution(postId, provider);
  if (existing) return existing;
  const account = await getActiveAccount(provider);
  try {
    const [row] = await db
      .insert(distributions)
      .values({ postId, provider, accountId: account?.id ?? null, status: "draft", createdBy: actor.userId, createdVia: actor.via })
      .returning();
    if (row) return row;
  } catch (error) {
    if (pgCode(error) !== "23505") throw error;
  }
  const again = await getActiveDistribution(postId, provider);
  if (!again) throw new Error("Tarqatish qatorini yaratib bo'lmadi");
  return again;
}

export async function guardPost(postId: string) {
  const post = await loadPostForDistribution(postId);
  if (!post || post.deletedAt) return null;
  return post;
}

export function auditEntry(action: string, row: DistributionRow, summary: string, meta: Record<string, unknown> = {}) {
  return { action, entityType: "distribution", entityId: row.id, summary: `${PROVIDER_LABEL[row.provider as ProviderId]}: ${summary}`, meta: { postId: row.postId, provider: row.provider, ...meta } };
}

/**
 * Post savatda bo'lsa ham ro'yxat qaytadi (`postDeleted: true`): yuborilgan postlarni platformadan olib tashlash mumkin bo'lishi
 * uchun. Savatdagi postga yangi yuborish/rejalashtirish baribir mumkin emas (`guardPost`).
 */
export async function listPostDistributions(postId: string): Promise<ServiceResult<DistributionPostResponse>> {
  const post = await loadPostForDistribution(postId);
  if (!post) return fail("not_found", "Post topilmadi");
  const [channels, rows, versions, choices] = await Promise.all([listChannels(), listForPost(postId), listVersionRowsForPost(postId), listChoices(postId)]);
  const primaryIds = new Set(choices.filter((c) => c.kind === "version").map((c) => c.versionId));
  return ok({ channels, distributions: rows.map(toItemDto), versions: versions.map((v) => toVersionDto(v, primaryIds.has(v.id))), choices: choices.map(toChoiceDto), autoPost: false, ...(post.deletedAt ? { postDeleted: true as const } : {}) });
}

/** Matn/rasm tanlovini saqlaydi (qoralama). Hech narsa yuborilmaydi. */
export async function saveDraft(actor: Actor, postId: string, provider: ProviderId, input: DraftInput): Promise<ServiceResult<DistributionItemDto>> {
  if (!(await guardPost(postId))) return fail("not_found", "Post topilmadi");
  const invalid = validateDraft(provider, input);
  if (invalid) return fail("bad_request", invalid);
  const row = await ensureActiveRow(actor, postId, provider);
  if (!["draft", "failed", "scheduled"].includes(row.status)) {
    return fail("conflict", row.status === "sending" ? "Hozir yuborilmoqda — tahrirlab bo'lmaydi" : "Avval «tekshirish kerak» holatini hal qiling");
  }
  const variant = variantWrite(provider, input, row);
  if (!variant.ok) return fail("bad_request", variant.error);
  if (hasPostedThreadParts(row) && (input.text !== undefined || input.xThread !== undefined || input.xThreadNumbering !== undefined || input.presetKey !== undefined || input.options !== undefined)) return fail("conflict", THREAD_FROZEN_MESSAGE);
  // Rejalashtirilgan tarqatishning matni o'zgarsa, "muzlatilgan" matn ham yangi ko'rsatilgan matnga yangilanadi.
  let frozen: Partial<typeof distributions.$inferInsert> = {};
  if (row.status === "scheduled" && provider !== "github") {
    const plan = await resolvePlan(postId, provider, { overrides: toOverrides(input), row });
    if (plan) frozen = { renderedText: plan.text };
  }
  const [updated] = await db
    .update(distributions)
    .set({ ...variant.fields, ...draftFields(input), ...frozen, ...staleProgressReset(row, { ...variant.fields, ...draftFields(input) }), updatedAt: distNow() })
    .where(and(eq(distributions.id, row.id), inArray(distributions.status, ["draft", "failed", "scheduled"])))
    .returning();
  if (!updated) return fail("conflict", "Holat o'zgargan — qayta urinib ko'ring");
  await recordAuditSafe(actor, auditEntry("distribution.save_text", updated, "matn/rasm saqlandi", { edited: updated.text !== null, imageChoice: updated.imageChoice }));
  return ok(toItemDto(updated));
}

function failChecks(plan: ResolvedPlan): ReturnType<typeof fail> {
  const first = plan.checks.filter((c) => c.status === "error").map((c) => c.message).slice(0, 3).join("; ");
  return fail("unprocessable", `Tekshiruv o'tmadi, hech narsa yuborilmadi: ${first}`, { checks: plan.checks, errorCount: plan.errorCount, warnCount: plan.warnCount });
}

export interface QueueInput extends DraftInput {
  /** Tanlangan nomli versiya (faqat qayd uchun: `distributions.version_id`). Yuboriladigan matn baribir `text`/standart. */
  versionId?: string | undefined;
  /** Avval yuborilgan postni yana yuborishga rozilik (dublikat). */
  again?: boolean | undefined;
}

async function queue(
  actor: Actor,
  postId: string,
  provider: ProviderId,
  input: QueueInput,
  when: Date,
  kind: "send" | "schedule",
): Promise<ServiceResult<DistributionItemDto>> {
  const post = await guardPost(postId);
  if (!post) return fail("not_found", "Post topilmadi");
  const invalid = validateDraft(provider, input);
  if (invalid) return fail("bad_request", invalid);
  const existing = await getActiveDistribution(postId, provider);
  if (existing && !["draft", "failed", "scheduled"].includes(existing.status)) {
    return fail("conflict", existing.status === "sending" ? "Hozir yuborilmoqda" : "Natijasi noma'lum yuborish bor — avval uni hal qiling (tekshirish kerak)");
  }
  // Zanjirning bir qismi allaqachon yuborilgan: matn/rejim muzlatilgan qiymatlardan olinadi (kiritilgani e'tiborsiz), davom etadi.
  const resumeThread = hasPostedThreadParts(existing);
  if (resumeThread) input = { imageChoice: input.imageChoice, versionId: input.versionId, again: true };
  // Tanlangan versiya tekshiriladi (post/kanalga tegishli) va matn/variant berilmasa — yuboriladigan narsa aynan shu versiya (yozilgan `version_id` bilan mos).
  let versionId: string | null = null;
  let version: Awaited<ReturnType<typeof getVersion>> = null;
  if (input.versionId) {
    version = await getVersion(input.versionId);
    if (!version || version.postId !== postId || version.provider !== provider) return fail("bad_request", "Versiya topilmadi yoki bu post/kanalga tegishli emas");
    versionId = version.id;
  }
  const useVersion = version !== null && !resumeThread && provider !== "github" && input.text === undefined && input.presetKey === undefined && input.options === undefined;
  const overrides: PlanOverrides = resumeThread
    ? { text: existing?.renderedText ?? null, ...(input.imageChoice !== undefined ? { imageChoice: input.imageChoice } : {}) }
    : useVersion
      ? { ...versionOverrides(version!), ...toOverrides(input) }
      : toOverrides(input);
  const plan = await resolvePlan(postId, provider, { overrides, row: existing, useChoice: true });
  if (!plan) return fail("not_found", "Post topilmadi");
  if (plan.errorCount > 0) return failChecks(plan);
  if (provider !== "github" && !input.again) {
    const sent = await db.select().from(distributions).where(and(eq(distributions.postId, postId), eq(distributions.provider, provider), eq(distributions.status, "sent"))).limit(1);
    if (sent.length > 0) return fail("conflict", "Bu post shu kanalga allaqachon yuborilgan. Yana yuborish dublikat yaratadi — tasdiqlang (again).", { code: "already_sent", previous: toItemDto(sent[0]!) });
  }
  const row = await ensureActiveRow(actor, postId, provider);
  const variant = variantWrite(provider, input, row);
  if (!variant.ok) return fail("bad_request", variant.error);
  // Variant (options/preset) ishlatilgan bo'lsa (aniq, qator yoki tanlovdan): amalda qo'llangani qatorga yoziladi — runner/qayta urinish bir xil sozlama bilan ishlasin.
  const planVariant: Partial<typeof distributions.$inferInsert> =
    !resumeThread && provider !== "github" && (plan.options || plan.variantSource === "choice" || useVersion)
      ? {
          ...(plan.options ? { options: plan.options, presetKey: plan.presetKey } : {}),
          imageChoice: plan.imageChoice,
          ...(provider === "linkedin" ? { linkMode: plan.linkMode } : {}),
          ...(provider === "x" ? { xThread: plan.xThread, xThreadNumbering: plan.xThreadNumbering } : {}),
        }
      : {};
  const account = await getActiveAccount(provider);
  const [updated] = await db
    .update(distributions)
    .set({
      ...variant.fields,
      ...planVariant,
      ...draftFields(input),
      ...staleProgressReset(row, { ...variant.fields, ...planVariant, ...draftFields(input) }),
      versionId,
      // Qo'lda yuborish/rejalashtirish "saytga chiqqach" rejasini almashtiradi (reja bilan birga ikki marta yuborilmaydi).
      planDelayMinutes: null,
      planMaterializedAt: null,
      status: "scheduled",
      // Ko'rsatilgan matn va akkaunt "muzlatiladi": yuborish paytida postning keyingi o'zgarishi yoki boshqa akkaunt ta'sir qilmaydi.
      renderedText: provider === "github" ? null : plan.text,
      accountExternalId: account?.externalId ?? null,
      scheduledAt: when,
      nextAttemptAt: null,
      attempts: 0,
      lastErrorKind: null,
      lastErrorMessage: null,
      accountId: account?.id ?? row.accountId,
      createdBy: row.createdBy ?? actor.userId,
      updatedAt: distNow(),
    })
    .where(and(eq(distributions.id, row.id), inArray(distributions.status, ["draft", "failed", "scheduled"])))
    .returning();
  if (!updated) return fail("conflict", "Holat o'zgargan (boshqa so'rov oldinroq) — qayta urinib ko'ring");
  await recordAuditSafe(actor, auditEntry(kind === "send" ? "distribution.send" : "distribution.schedule", updated, kind === "send" ? "yuborish navbatga qo'yildi" : "yuborish rejalashtirildi", { scheduledAt: when.toISOString(), imageChoice: updated.imageChoice }));
  if (kind === "send") kickDistribution(updated.id);
  return ok(toItemDto(updated));
}

export function toOverrides(input: DraftInput): PlanOverrides {
  const o: PlanOverrides = {};
  if (input.text !== undefined) o.text = input.text === null || input.text.trim() === "" ? null : input.text;
  if (input.imageChoice !== undefined) o.imageChoice = input.imageChoice;
  if (input.linkMode !== undefined) o.linkMode = input.linkMode;
  if (input.xThread !== undefined) o.xThread = input.xThread;
  if (input.xThreadNumbering !== undefined) o.xThreadNumbering = input.xThreadNumbering;
  if (input.presetKey !== undefined) o.presetKey = input.presetKey;
  if (input.options !== undefined) o.options = input.options;
  return o;
}

/** "Yuborish": navbatga qo'yadi; haqiqiy yuborish so'rovdan TASHQARIDA (scheduler/orqa fon). */
export function sendNow(actor: Actor, postId: string, provider: ProviderId, input: QueueInput = {}) {
  return queue(actor, postId, provider, input, distNow(), "send");
}

export function schedule(actor: Actor, postId: string, provider: ProviderId, at: Date, input: QueueInput = {}) {
  const now = distNow().getTime();
  if (Number.isNaN(at.getTime())) return Promise.resolve(fail("bad_request", "Vaqt noto'g'ri"));
  if (at.getTime() < now + MIN_SCHEDULE_LEAD_MS) return Promise.resolve(fail("bad_request", "Vaqt kamida bir necha soniya kelajakda bo'lishi kerak"));
  if (at.getTime() > now + MAX_SCHEDULE_AHEAD_MS) return Promise.resolve(fail("bad_request", "Vaqt bir yildan uzoq bo'lmasin"));
  return queue(actor, postId, provider, input, at, "schedule");
}

export async function cancel(actor: Actor, id: string): Promise<ServiceResult<DistributionItemDto>> {
  const row = await getDistribution(id);
  if (!row) return fail("not_found", "Topilmadi");
  const [updated] = await db
    .update(distributions)
    .set({ status: "cancelled", nextAttemptAt: null, updatedAt: distNow() })
    .where(and(eq(distributions.id, id), inArray(distributions.status, ["draft", "scheduled", "failed"])))
    .returning();
  if (!updated) {
    const msg =
      row.status === "sending" ? "Hozir yuborilmoqda — bekor qilib bo'lmaydi" : row.status === "needs_checking" ? "Natijasi noma'lum — «hal qilish» orqali yoping" : "Bu holatda bekor qilib bo'lmaydi";
    return fail("conflict", msg);
  }
  await recordAuditSafe(actor, auditEntry("distribution.cancel", updated, "bekor qilindi"));
  return ok(toItemDto(updated));
}

/** Qayta urinish: `failed` dan (resume `partial`dan). `needs_checking` dan — faqat `resolve(retry)` orqali, bilib turib. */
export async function retry(actor: Actor, id: string): Promise<ServiceResult<DistributionItemDto>> {
  const row = await getDistribution(id);
  if (!row) return fail("not_found", "Topilmadi");
  if (row.status === "needs_checking") return fail("conflict", "Natijasi noma'lum — avval platformada tekshiring; qayta urinish uchun «hal qilish → qayta urinish» (bilib turib)");
  if (row.status !== "failed") return fail("conflict", "Faqat xato bilan tugagan yuborishni qayta urinish mumkin");
  return requeue(actor, row, "distribution.retry", "qayta urinish navbatga qo'yildi");
}

async function requeue(actor: Actor, row: DistributionRow, action: string, summary: string): Promise<ServiceResult<DistributionItemDto>> {
  const resumeThread = hasPostedThreadParts(row);
  const plan = await resolvePlan(row.postId, row.provider as ProviderId, { row, ...(resumeThread ? { overrides: { text: row.renderedText } } : {}) });
  if (!plan) return fail("not_found", "Post topilmadi");
  if (plan.errorCount > 0) return failChecks(plan);
  const now = distNow();
  const [updated] = await db
    .update(distributions)
    .set({
      status: "scheduled",
      // Egasi boshlagan qayta urinish: yuboriladigan matn aynan hozir ko'rsatilgan (saqlangan tahrir bilan) matn. Avtomatik qayta urinish
      // (runner) bu yerdan o'tmaydi va avval muzlatilgan matnni saqlaydi. GitHub bloki har safar qayta yig'iladi.
      renderedText: row.provider === "github" ? null : resumeThread ? row.renderedText : plan.text,
      scheduledAt: now,
      nextAttemptAt: null,
      attempts: 0,
      updatedAt: now,
    })
    .where(and(eq(distributions.id, row.id), inArray(distributions.status, ["failed", "needs_checking"])))
    .returning();
  if (!updated) return fail("conflict", "Holat o'zgargan — qayta urinib ko'ring");
  await recordAuditSafe(actor, auditEntry(action, updated, summary, { resume: Boolean(updated.partial), step: updated.step }));
  kickDistribution(updated.id);
  return ok(toItemDto(updated));
}

export type ResolveInput =
  | { action: "mark_sent"; url: string; externalId?: string | undefined }
  | { action: "retry"; confirmDuplicateRisk: boolean }
  | { action: "not_posted" };

/** "Tekshirish kerak" ni odam hal qiladi. */
export async function resolveNeedsChecking(actor: Actor, id: string, input: ResolveInput): Promise<ServiceResult<DistributionItemDto>> {
  const row = await getDistribution(id);
  if (!row) return fail("not_found", "Topilmadi");
  if (row.status !== "needs_checking") return fail("conflict", "Bu yuborish «tekshirish kerak» holatida emas");
  const now = distNow();
  if (input.action === "mark_sent") {
    const u = parsePublicHttpsUrl(input.url);
    if (!u) return fail("bad_request", "Post havolasi ochiq https URL bo'lishi kerak");
    const [updated] = await db
      .update(distributions)
      .set({ status: "sent", externalUrl: u.href, externalId: input.externalId ?? row.externalId, sentAt: now, lastErrorKind: null, lastErrorMessage: null, step: null, partial: null, updatedAt: now })
      .where(and(eq(distributions.id, id), eq(distributions.status, "needs_checking")))
      .returning();
    if (!updated) return fail("conflict", "Holat o'zgargan");
    await recordAuditSafe(actor, auditEntry("distribution.resolve_sent", updated, "qo'lda «yuborilgan» deb belgilandi", { manual: true }));
    return ok(toItemDto(updated));
  }
  if (input.action === "not_posted") {
    const [updated] = await db
      .update(distributions)
      .set({ status: "cancelled", nextAttemptAt: null, updatedAt: now })
      .where(and(eq(distributions.id, id), eq(distributions.status, "needs_checking")))
      .returning();
    if (!updated) return fail("conflict", "Holat o'zgargan");
    await recordAuditSafe(actor, auditEntry("distribution.resolve_not_posted", updated, "platformada yo'q — yopildi"));
    return ok(toItemDto(updated));
  }
  if (!input.confirmDuplicateRisk) return fail("bad_request", "Qayta urinish dublikat yaratishi mumkin — tasdiqlang (platformada post yo'qligini tekshirganingizdan keyin)");
  return requeue(actor, row, "distribution.resolve_retry", "bilib turib qayta urinish navbatga qo'yildi");
}

/** Yuborilgan postni platformadan olib tashlash (provider qo'llasa). Sinxron (bitta DELETE so'rovi, 30 s timeout). */
export async function removeFromPlatform(actor: Actor, id: string): Promise<ServiceResult<DistributionItemDto>> {
  const row = await getDistribution(id);
  if (!row) return fail("not_found", "Topilmadi");
  const provider = getProvider(row.provider as ProviderId);
  if (row.status !== "sent" || !row.externalId) return fail("conflict", "Faqat yuborilgan (va platforma id'si ma'lum) post olib tashlanadi");
  if (!provider.capabilities.delete) return fail("unprocessable", provider.capabilities.notes?.delete ?? "Bu platforma postni API orqali o'chirishni qo'llamaydi");
  let account = await getActiveAccount(row.provider as ProviderId);
  if (!account) return fail("unprocessable", "Akkaunt ulanmagan — avval ulang");
  // Zanjir (X): barcha tvitlar TESKARI tartibda (oxirgi javobdan birinchisiga) o'chiriladi. Har bir muvaffaqiyatli o'chirishdan keyin
  // qolgan id'lar saqlanadi: xato bo'lsa keyingi urinish faqat qolganlarini o'chiradi. Ro'yxat bo'sh bo'lsa — faqat `externalId`.
  const ids = row.threadIds && row.threadIds.length > 0 ? [...row.threadIds] : [row.externalId];
  try {
    account = await ensureFreshAccount(account);
    const ctx = { deps: providerDeps(), account: toConnected(account) };
    for (let i = ids.length - 1; i >= 0; i--) {
      try {
        await provider.remove(ctx, ids[i] as string);
      } catch (error: unknown) {
        // Tvit allaqachon yo'q (qo'lda o'chirilgan): davom etamiz.
        if (!(isDistributionError(error) && error.status === 404)) throw error;
      }
      ids.pop();
      if (row.threadIds && row.threadIds.length > 0) await db.update(distributions).set({ threadIds: [...ids] }).where(and(eq(distributions.id, id), eq(distributions.status, "sent")));
    }
  } catch (error: unknown) {
    const safe = safeErrorMessage(error, account ? [toConnected(account).accessToken] : []);
    await recordAuditSafe(actor, auditEntry("distribution.remove_failed", row, "olib tashlash muvaffaqiyatsiz", { kind: safe.kind, remaining: ids.length }));
    const partialNote = row.threadIds && row.threadIds.length > 1 && ids.length < row.threadIds.length ? ` (zanjirdan ${row.threadIds.length - ids.length} ta tvit o'chirildi, ${ids.length} ta qoldi — qayta urinsangiz qolganlari o'chiriladi)` : "";
    return fail("unprocessable", `Olib tashlab bo'lmadi: ${safe.message}${partialNote}`);
  }
  const now = distNow();
  const [updated] = await db
    .update(distributions)
    .set({ status: "cancelled", removedAt: now, updatedAt: now })
    .where(and(eq(distributions.id, id), eq(distributions.status, "sent")))
    .returning();
  await recordAuditSafe(actor, auditEntry("distribution.remove", updated ?? row, "platformadan olib tashlandi"));
  return ok(toItemDto(updated ?? row));
}

export async function getDistributionDto(id: string): Promise<ServiceResult<DistributionItemDto>> {
  const row = await getDistribution(id);
  return row ? ok(toItemDto(row)) : fail("not_found", "Topilmadi");
}

