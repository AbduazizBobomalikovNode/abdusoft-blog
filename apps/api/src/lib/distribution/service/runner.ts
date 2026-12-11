import { and, eq, inArray, isNull, lte, lt, or, sql } from "drizzle-orm";
import { splitXThread, xPublishParts, type DistributionLinkMode, type DistributionOptions } from "@blog/shared";
import { config } from "../../../config.js";
import { db } from "../../../db/index.js";
import { distributionAccounts, distributions } from "../../../db/schema.js";
import { recordAuditSafe } from "../../audit.js";
import { SCHEDULER_ACTOR } from "../../posts/types.js";
import { DistributionError, isDistributionError } from "../errors.js";
import type { PartialRefs, PublishStep } from "../errors.js";
import type { ImageInput, ProviderId, PublishInput } from "../types.js";
import { PROVIDER_LABEL, ensureFreshAccount, getActiveAccount, safeErrorMessage, toConnected } from "./accounts.js";
import { distNow, getProvider, providerDeps } from "./env.js";
import { escapeHtml, notifyOwner } from "./notify.js";
import { resolvePlan } from "./prepare.js";
import { latestPublishedPosts, loadPostForDistribution, toDistributionPost } from "./post-source.js";
import { getDistribution, type DistributionRow } from "./rows.js";

/** Avtomatik urinishlar chegarasi (birinchi urinish bilan birga). Undan keyin `failed` — odam qayta urinadi. */
export const MAX_AUTO_ATTEMPTS = 5;
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
const RATE_LIMIT_MIN_MS = 60_000;
const RATE_LIMIT_MAX_MS = 6 * 3_600_000;
const RATE_LIMIT_DEFAULT_MS = 15 * 60_000;
/** `sending` holatida shuncha vaqt turib qolsa — jarayon o'lgan; noaniq natija sifatida "tekshirish kerak". */
export const STALE_SENDING_MS = 20 * 60_000;
/** Instagram konteyneri (`processing`): shuncha vaqtdan keyin qayta so'ralmaydi — `containerCreatedAt`dan hisoblanadi. */
export const PROCESSING_DEADLINE_MS = 30 * 60_000;
/** `processing` dan keyin qayta so'rash oralig'i (Meta: konteyner holatini daqiqada bir martadan ko'p so'ramang). */
export const PROCESSING_RETRY_MS = 60_000;
/** Konteyner muddati xabari provayder nomi bilan (Instagram va Threads — ikkalasi ham Meta). */
export const processingDeadlineMessage = (label: string): string =>
  label === PROVIDER_LABEL.x
    ? `${label} videosi 30 daqiqada qayta ishlanmadi — keyinroq qayta urinsangiz o'sha yuklangan videodan davom etiladi (yuklash qayta boshlanmaydi)`
    : `${label} konteyneri 30 daqiqada tayyor bo'lmadi — keyinroq qayta urinsangiz o'sha konteynerdan davom etiladi (Meta uni 24 soat saqlaydi)`;
export const PROCESSING_DEADLINE_MESSAGE = processingDeadlineMessage("Instagram");
/** Media/konteyner resume (step + partial) va `processing` ishlaydigan provayderlar. */
const MEDIA_RESUME_PROVIDERS: ReadonlySet<string> = new Set(["instagram", "threads"]);
/** Step'lari: shu bosqichlarda uzilgan yuborishda platformada post YARATILMAGAN — xavfsiz qayta rejalanadi. */
const SAFE_RESUME_STEPS = ["children", "container", "poll"];

export const ACCOUNT_CHANGED_MESSAGE = "Rejalashtirilgandan keyin bu kanalga BOSHQA akkaunt ulangan — yangi akkauntga yuborilmadi. Bekor qilib, qaytadan rejalashtiring (yoki yuboring)";

/** Tiklash belgisi: bu xabar bilan `needs_checking`ga o'tgan qatorga kech tugagan yuborishning natijasi yoziladi (qarang `finishSent`). */
export const RECOVERED_MESSAGE = "Yuborish jarayoni to'xtab qoldi (server qayta ishga tushgan bo'lishi mumkin). Platformada tekshiring.";

export function backoffFor(attempt: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempt - 1, 0), BACKOFF_MS.length - 1)]!;
}

export function rateLimitDelay(retryAt: Date | undefined, now: Date): number {
  if (!retryAt) return RATE_LIMIT_DEFAULT_MS;
  return Math.min(Math.max(retryAt.getTime() - now.getTime(), RATE_LIMIT_MIN_MS), RATE_LIMIT_MAX_MS);
}

/** `distributions.partial` faqat satrlarni saqlaydi: `childIds` (Instagram) va `mediaIds` (X rasmlari) vergul bilan birlashtiriladi. */
const LIST_PARTIAL_KEYS = ["childIds", "mediaIds"] as const;
function partialToStrings(p: PartialRefs | undefined): Record<string, string> | null {
  if (!p) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) {
    if (typeof v === "string" && v) out[k] = v;
    else if ((LIST_PARTIAL_KEYS as readonly string[]).includes(k) && Array.isArray(v) && v.length > 0) out[k] = v.join(",");
  }
  return Object.keys(out).length > 0 ? out : null;
}

function partialFromStrings(p: Record<string, string>): PartialRefs {
  const { childIds, mediaIds, ...rest } = p;
  return { ...rest, ...(childIds ? { childIds: childIds.split(",").filter(Boolean) } : {}), ...(mediaIds ? { mediaIds: mediaIds.split(",").filter(Boolean) } : {}) };
}

/** Orqa fonda darhol ishga tushirish (so'rov kutmaydi). Testlarda o'chiq — testlar `runDistribution`ni o'zi chaqiradi. */
export function kickDistribution(id: string): void {
  if (config.NODE_ENV === "test") return;
  setTimeout(() => {
    runDistribution(id).catch((error: unknown) => console.error("Tarqatishni ishga tushirishda xato:", error instanceof Error ? error.message : "noma'lum"));
  }, 0);
}

async function claim(id: string, now: Date): Promise<DistributionRow | null> {
  const [row] = await db
    .update(distributions)
    // `step` tozalanadi: tiklash (recover) faqat SHU urinish yozgan bosqichga qaraydi.
    .set({ status: "sending", attempts: sql`${distributions.attempts} + 1`, step: null, updatedAt: now })
    .where(
      and(
        eq(distributions.id, id),
        eq(distributions.status, "scheduled"),
        or(isNull(distributions.scheduledAt), lte(distributions.scheduledAt, now)),
        or(isNull(distributions.nextAttemptAt), lte(distributions.nextAttemptAt, now)),
      ),
    )
    .returning();
  return row ?? null;
}

function secretsOf(account: Awaited<ReturnType<typeof getActiveAccount>>): string[] {
  if (!account) return [];
  const c = toConnected(account);
  return [c.accessToken, c.refreshToken ?? ""].filter(Boolean);
}

/**
 * Har bir "claim" o'z belgisiga ega: claim qatorning `updatedAt`ini `now`ga qo'yadi va bu qiymat shu urinish tugaguncha o'zgarmaydi
 * (`sending` holatidagi qatorni hech qanday boshqa yozuv o'zgartirmaydi; tiklash ham uni saqlab qoladi). Natija yozuvlari shu belgini
 * talab qiladi: eski urinishning kech natijasi (qayta urinish `attempts`ni nolga qaytargan) yangi urinishni bosib ketmaydi.
 */
const claimed = (row: DistributionRow) => eq(distributions.updatedAt, row.updatedAt);

async function finishSent(row: DistributionRow, result: { externalId: string; url: string | null; threadIds?: string[] }, text: string, titleForNotice: string): Promise<void> {
  const now = distNow();
  const sentFields = { status: "sent" as const, sentText: text, externalId: result.externalId, externalUrl: result.url, ...(result.threadIds ? { threadIds: result.threadIds } : {}), sentAt: now, lastErrorKind: null, lastErrorMessage: null, step: null, partial: null, nextAttemptAt: null, updatedAt: now };
  let [updated] = await db
    .update(distributions)
    .set(sentFields)
    .where(and(eq(distributions.id, row.id), eq(distributions.status, "sending"), claimed(row)))
    .returning();
  let late = false;
  if (!updated) {
    // Deploy kesishuvi: qator yuborish paytida (boshqa jarayon) "tekshirish kerak"ga o'tkazilgan bo'lishi mumkin. Platforma post'ni
    // yaratgani ANIQ bo'lgani uchun natija yoziladi — faqat tiklash belgisi turgan, shu urinishning qatoriga (odam hal qilgan qatorga tegilmaydi).
    [updated] = await db
      .update(distributions)
      .set(sentFields)
      .where(and(eq(distributions.id, row.id), eq(distributions.status, "needs_checking"), eq(distributions.lastErrorMessage, RECOVERED_MESSAGE), claimed(row)))
      .returning();
    late = Boolean(updated);
  }
  if (!updated) {
    await reportIgnoredLateSuccess(row, result, titleForNotice);
    return;
  }
  await recordAuditSafe(SCHEDULER_ACTOR, {
    action: "distribution.sent",
    entityType: "distribution",
    entityId: row.id,
    summary: `${PROVIDER_LABEL[row.provider as ProviderId]}: yuborildi`,
    meta: { postId: row.postId, provider: row.provider, attempts: row.attempts, via: row.createdVia, ...(late ? { recordedAfterRecovery: true } : {}) },
  });
}

/**
 * Platforma post chop etilganini xabar qildi, lekin qator bu urinishga tegishli emas (egasi "yuborilmagan" deb yopgan yoki bilib turib
 * qayta urindi). Egasining qarori saqlanadi, lekin platformadagi post jimgina yo'qolmasligi uchun audit yozuvi va bildirishnoma.
 */
async function reportIgnoredLateSuccess(row: DistributionRow, result: { externalId: string; url: string | null }, titleForNotice: string): Promise<void> {
  const current = await getDistribution(row.id);
  if (!current || current.status === "sent") return;
  const label = PROVIDER_LABEL[row.provider as ProviderId];
  const closed = current.status === "cancelled";
  await recordAuditSafe(SCHEDULER_ACTOR, {
    action: "distribution.late_result",
    entityType: "distribution",
    entityId: row.id,
    summary: `${label}: platforma postni chop etilgan deb xabar qildi, lekin yozuv boshqa holatda (${current.status}) — qo'lda tekshiring`,
    meta: { postId: row.postId, provider: row.provider, status: current.status, externalId: result.externalId, url: result.url },
  });
  const where = result.url ? ` ${escapeHtml(result.url)}` : ` (id: ${escapeHtml(result.externalId)})`;
  await notifyOwner(
    `⚠️ <b>${escapeHtml(label)}</b>: «${escapeHtml(titleForNotice)}» platformada chop etilgani xabar qilindi${where}, lekin panelda ${closed ? "«yuborilmadi» deb yopilgan edi" : "yozuv boshqa holatda"}. Qarori o'zgarmadi — postni platformada tekshiring.`,
  );
}

async function finishFailed(row: DistributionRow, error: unknown, secrets: readonly string[], titleForNotice: string): Promise<void> {
  const now = distNow();
  const safe = safeErrorMessage(error, secrets);
  const err = isDistributionError(error) ? error : null;
  const step = err?.step ?? row.step ?? null;
  // `err.partial` aniq berilgan bo'lsa (bo'sh ham) u ustun: bo'sh partial saqlangan eski konteynerni o'chiradi (ERROR/EXPIRED).
  const partial = err?.partial !== undefined ? partialToStrings(err.partial) : row.partial ?? null;
  const base = { lastErrorKind: safe.kind, lastErrorMessage: safe.message, step, partial, updatedAt: now };
  const label = PROVIDER_LABEL[row.provider as ProviderId];

  if (err?.kind === "processing") {
    // Konteyner hali tayyorlanmoqda: xato emas, urinish HISOBLANMAYDI. Muddat (`containerCreatedAt`dan 30 daq) o'tsa — `failed`.
    const created = Date.parse(partial?.containerCreatedAt ?? "");
    if (Number.isFinite(created) && now.getTime() - created < PROCESSING_DEADLINE_MS) {
      const hit = await db
        .update(distributions)
        .set({ ...base, status: "scheduled", attempts: sql`GREATEST(${distributions.attempts} - 1, 0)`, nextAttemptAt: new Date(now.getTime() + PROCESSING_RETRY_MS) })
        .where(and(eq(distributions.id, row.id), eq(distributions.status, "sending"), claimed(row)))
        .returning();
      if (hit.length === 0) return;
      await recordAuditSafe(SCHEDULER_ACTOR, { action: "distribution.processing", entityType: "distribution", entityId: row.id, summary: `${label}: konteyner tayyorlanmoqda, 60 soniyadan keyin qayta tekshiriladi`, meta: { postId: row.postId, provider: row.provider, attempt: row.attempts } });
      return;
    }
    const deadlineMessage = processingDeadlineMessage(label);
    const hit = await db
      .update(distributions)
      .set({ ...base, lastErrorKind: "transient", lastErrorMessage: deadlineMessage, status: "failed", nextAttemptAt: null })
      .where(and(eq(distributions.id, row.id), eq(distributions.status, "sending"), claimed(row)))
      .returning();
    if (hit.length === 0) return;
    await recordAuditSafe(SCHEDULER_ACTOR, { action: "distribution.failed", entityType: "distribution", entityId: row.id, summary: `${label}: yuborilmadi (konteyner muddati)`, meta: { postId: row.postId, provider: row.provider, kind: "processing", attempts: row.attempts, step } });
    await notifyOwner(`❌ <b>${escapeHtml(label)}</b>: «${escapeHtml(titleForNotice)}» yuborilmadi — ${escapeHtml(deadlineMessage)}`);
    return;
  }

  if (err?.kind === "outcome_unknown") {
    // Noaniq natija: HECH QACHON avtomatik qayta urinilmaydi — odam platformani tekshiradi.
    const hit = await db.update(distributions).set({ ...base, status: "needs_checking", nextAttemptAt: null }).where(and(eq(distributions.id, row.id), eq(distributions.status, "sending"), claimed(row))).returning();
    if (hit.length === 0) return; // eski urinishning kech xatosi: yangi urinishga tegilmaydi
    await recordAuditSafe(SCHEDULER_ACTOR, { action: "distribution.needs_checking", entityType: "distribution", entityId: row.id, summary: `${label}: natija noma'lum — tekshirish kerak`, meta: { postId: row.postId, provider: row.provider, step } });
    await notifyOwner(`❓ <b>${escapeHtml(label)}</b>: «${escapeHtml(titleForNotice)}» yuborilgani noma'lum. Platformada tekshiring va panelda hal qiling (Tarqatish).`);
    return;
  }

  if (err?.retryable && row.attempts < MAX_AUTO_ATTEMPTS) {
    const delay = err.kind === "rate_limited" ? rateLimitDelay(err.retryAt, now) : backoffFor(row.attempts);
    const hit = await db.update(distributions).set({ ...base, status: "scheduled", nextAttemptAt: new Date(now.getTime() + delay) }).where(and(eq(distributions.id, row.id), eq(distributions.status, "sending"), claimed(row))).returning();
    if (hit.length === 0) return;
    await recordAuditSafe(SCHEDULER_ACTOR, { action: "distribution.retry_scheduled", entityType: "distribution", entityId: row.id, summary: `${label}: vaqtinchalik xato, qayta uriniladi`, meta: { postId: row.postId, provider: row.provider, kind: safe.kind, attempt: row.attempts, inSeconds: Math.round(delay / 1000) } });
    return;
  }

  const hit = await db.update(distributions).set({ ...base, status: "failed", nextAttemptAt: null }).where(and(eq(distributions.id, row.id), eq(distributions.status, "sending"), claimed(row))).returning();
  if (hit.length === 0) return;
  await recordAuditSafe(SCHEDULER_ACTOR, { action: "distribution.failed", entityType: "distribution", entityId: row.id, summary: `${label}: yuborilmadi (${safe.kind})`, meta: { postId: row.postId, provider: row.provider, kind: safe.kind, attempts: row.attempts, step } });
  await notifyOwner(`❌ <b>${escapeHtml(label)}</b>: «${escapeHtml(titleForNotice)}» yuborilmadi — ${escapeHtml(safe.message)}`);
}

export type RunOutcome = "skipped" | "sent" | "retry" | "failed" | "needs_checking";

/**
 * Bitta tarqatishni ATOMIK "claim" qilib bajaradi (`scheduled` -> `sending`; ikki jarayon/tick bir vaqtda olmaydi).
 * Hech qachon `outcome_unknown`ni qayta urinmaydi; faqat `transient`/`rate_limited` chegaralangan sonda, kutish bilan.
 */
export async function runDistribution(id: string, now: Date = distNow()): Promise<RunOutcome> {
  // `claim` step'ni tozalaydi: oldingi urinishning oxirgi bosqichi (masalan `publish` = natija noma'lum) provayderga shundan OLDIN o'qib beriladi.
  const [prev] = await db.select({ step: distributions.step }).from(distributions).where(eq(distributions.id, id));
  const row = await claim(id, now);
  if (!row) return "skipped";
  const providerId = row.provider as ProviderId;
  const provider = getProvider(providerId);
  let title = "post";
  let account = await getActiveAccount(providerId);
  try {
    const post0 = await loadPostForDistribution(row.postId);
    if (!post0) throw new DistributionError({ kind: "validation_rejected", message: "Post topilmadi" });
    title = post0.title;
    if (post0.deletedAt || post0.status !== "published") throw new DistributionError({ kind: "validation_rejected", message: "Post chop etilmagan yoki o'chirilgan — yuborilmadi" });
    if (!account) throw new DistributionError({ kind: "auth_expired", message: "Akkaunt ulanmagan — Sozlamalar → Tarqatish kanallari" });
    // Rejalashtirilgan akkaunt almashtirilgan bo'lsa (boshqa akkaunt ulangan) — yangi akkauntga POST QILINMAYDI.
    if (row.accountExternalId && account.externalId !== row.accountExternalId) {
      throw new DistributionError({ kind: "validation_rejected", message: ACCOUNT_CHANGED_MESSAGE });
    }
    account = await ensureFreshAccount(account);

    // Yuborish paytida QAYTA tayyorlanadi (rasm saqlashga yoziladi, tekshiruvlar yangilanadi), lekin matn — rejalashtirish
    // paytida ko'rsatilgani (`renderedText`): postning keyingi tahriri yuboriladigan matnni jimgina o'zgartirmaydi.
    // Instagram: konteyner allaqachon yaratilgan bo'lsa, har 60 soniyada qayta tayyorlash paytidagi vaqtinchalik xato (rasm yuklanmadi va h.k.)
    // qatorni `failed`ga o'tkazmasin: konteyner saqlanadi, 30 daqiqa muddatigacha qayta tekshiriladi (urinish hisoblanmaydi).
    // Threads: faqat media konteyneri (karusel — child'lar bor, yoki video) va yangi shakldagi partial (`contentKey`) uchun. Eski qator (`containerCreatedAt`siz) va
    // TEXT zanjir qismlari bu yo'lga tushmaydi: aks holda haqiqiy xato o'rniga "konteyner 30 daqiqada tayyor bo'lmadi" chiqadi va qism 30 daqiqagacha aylanadi.
    const threadsMediaHold = providerId !== "threads" || (Boolean(row.partial?.contentKey) && (Boolean(row.partial?.childIds) || row.options?.media.kind === "video"));
    const holdingContainer = MEDIA_RESUME_PROVIDERS.has(providerId) && row.partial?.containerId && threadsMediaHold ? partialFromStrings(row.partial) : null;
    const hold = (message: string) => new DistributionError({ kind: "processing", step: "poll", partial: holdingContainer!, message });
    let plan: Awaited<ReturnType<typeof resolvePlan>>;
    try {
      plan = await resolvePlan(row.postId, providerId, { row, forSend: true, ...(row.renderedText !== null && providerId !== "github" ? { overrides: { text: row.renderedText } } : {}) });
    } catch (e) {
      if (holdingContainer) throw hold(`${PROVIDER_LABEL[providerId]}: media qayta tayyorlanmadi — mavjud konteyner bilan keyinroq davom etiladi`);
      throw e;
    }
    if (!plan) throw new DistributionError({ kind: "validation_rejected", message: "Post topilmadi" });
    if (plan.errorCount > 0) {
      const first = plan.checks.filter((c) => c.status === "error").map((c) => c.message).slice(0, 3).join("; ");
      if (holdingContainer) throw hold(`${PROVIDER_LABEL[providerId]}: tekshiruv vaqtincha o'tmadi (${first}) — mavjud konteyner bilan keyinroq davom etiladi`);
      throw new DistributionError({ kind: "validation_rejected", message: `Tekshiruv o'tmadi: ${first}` });
    }

    const img = plan.image && plan.image.ok ? plan.image : null;
    const image: ImageInput | undefined =
      img && (providerId === "linkedin" || providerId === "x") ? { bytes: img.buffer, mime: img.mime, width: img.width, height: img.height, sizeBytes: img.sizeBytes, alt: plan.post.title.slice(0, 400) } : undefined;
    // X zanjiri: bo'laklar MUZLATILGAN matndan (plan.text = renderedText) qayta hisoblanadi — web ko'rinishi bilan bir xil `splitXThread`.
    // `row.threadIds` — oldingi urinishlarda yuborilganlar: provider ularni qayta yubormaydi, keyingi bo'lakdan davom etadi.
    let thread: PublishInput["thread"];
    // X: variant bo'lsa bo'laklar `xPublishParts` bilan (havola `reply` bo'lsa oxirida alohida javob tviti — bitta tvitli postda ham zanjir); variantsiz eski qator — avvalgi `splitXThread`.
    const xOptions: DistributionOptions | null = providerId === "x" && plan.options ? { ...plan.options, thread: { enabled: row.xThread, numbering: row.xThreadNumbering } } : null;
    const xParts = xOptions ? xPublishParts(plan.text, xOptions, plan.post.url) : null;
    if (providerId === "x" && (row.xThread || xParts?.linkReply)) {
      const parts = xParts ? xParts.parts : splitXThread(plan.text, { numbering: row.xThreadNumbering }).parts.map((p) => p.text);
      const posted = row.threadIds ?? [];
      if (posted.length > parts.length) throw new DistributionError({ kind: "validation_rejected", message: "Zanjir bo'laklari soni yuborilganidan kam — matn o'zgargan; platformada tekshiring" });
      thread = {
        parts,
        posted,
        // Har bir tvitdan keyin darhol saqlanadi; media bosqichi (`step`/`partial`) tvit chiqqach kerak emas: tozalanadi (tiklash noto'g'ri "xavfsiz qayta rejalash"ga yo'l qo'ymasin). `updatedAt` O'ZGARTIRILMAYDI: u shu urinishning claim belgisi (`claimed`).
        onProgress: async (ids) => {
          const saved = await db
            .update(distributions)
            .set({ threadIds: [...ids], step: null, partial: null })
            .where(and(eq(distributions.id, row.id), inArray(distributions.status, ["sending", "needs_checking"]), claimed(row)))
            .returning();
          if (saved.length === 0) throw new Error("zanjir progressi saqlanmadi (qator boshqa urinishga o'tgan)");
        },
      };
    }
    // Threads: qismlar (`plan.threadsParts`) MUZLATILGAN matndan prepare'da hisoblangan; bitta qism uchun ham `thread` beriladi
    // (provider `links`/`topicTag`ni shu yerdan oladi). `threadsParts` bo'lmasa (eski qator) — `thread`siz, avvalgi xatti-harakat.
    if (providerId === "threads" && plan.threadsParts) {
      const parts = plan.threadsParts;
      const posted = row.threadIds ?? [];
      if (posted.length > parts.length) throw new DistributionError({ kind: "validation_rejected", message: "Zanjir bo'laklari soni yuborilganidan kam — matn o'zgargan; platformada tekshiring" });
      thread = {
        parts: parts.map((p) => p.text),
        links: parts.map((p) => p.linkAttachment),
        ...(plan.topicTag ? { topicTag: plan.topicTag } : {}),
        posted,
        // Har bir qismdan keyin darhol saqlanadi; qism tugagani uchun `step`/`partial` (keyingi qismning konteyneri) tozalanadi. `updatedAt` O'ZGARTIRILMAYDI (claim belgisi).
        onProgress: async (ids) => {
          const saved = await db
            .update(distributions)
            .set({ threadIds: [...ids], step: null, partial: null })
            .where(and(eq(distributions.id, row.id), inArray(distributions.status, ["sending", "needs_checking"]), claimed(row)))
            .returning();
          if (saved.length === 0) throw new Error("zanjir progressi saqlanmadi (qator boshqa urinishga o'tgan)");
        },
      };
    }
    const mediaResume = MEDIA_RESUME_PROVIDERS.has(providerId);
    // X: rasmlar/video baytlari (karusel/video rejimi). Resume: progress har bosqichdan keyin saqlanadi (`step` + `partial`).
    const xMedia = providerId === "x" && (plan.xImages || plan.xVideo);
    const onProgress = async (progressStep: PublishStep, refs: PartialRefs) => {
      const saved = await db
        .update(distributions)
        .set({ step: progressStep, partial: partialToStrings(refs) })
        .where(and(eq(distributions.id, row.id), eq(distributions.status, "sending"), claimed(row)))
        .returning();
      if (saved.length === 0) throw new Error("yuborish progressi saqlanmadi (qator boshqa urinishga o'tgan)");
    };
    const input: PublishInput = {
      post: toDistributionPost(plan.post),
      text: plan.text,
      ...(image ? { image } : {}),
      ...(plan.imageUrl && img ? { imageUrl: plan.imageUrl } : {}),
      ...(plan.linkMode ? { linkMode: plan.linkMode as DistributionLinkMode } : {}),
      ...(plan.linkAttachment === false ? { linkAttachment: false } : {}),
      ...(providerId === "github" ? { latestPosts: await latestPublishedPosts(config.DISTRIBUTION_GITHUB_README_POSTS) } : {}),
      ...(row.partial && Object.keys(row.partial).length > 0 ? { resume: partialFromStrings(row.partial) } : {}),
      ...(thread ? { thread } : {}),
      ...(xMedia && plan.xImages ? { images: plan.xImages } : {}),
      ...(xMedia && plan.xVideo ? { video: plan.xVideo } : {}),
      ...(providerId === "x" ? { onProgress } : {}),
      ...(mediaResume && plan.publishMedia ? { media: plan.publishMedia } : {}),
      ...(mediaResume && prev?.step ? { resumeStep: prev.step as PublishStep } : {}),
      // Har bosqichdan keyin darhol saqlanadi (step + partial). `updatedAt` O'ZGARTIRILMAYDI: u shu urinishning claim belgisi (`claimed`).
      ...(mediaResume ? { onProgress } : {}),
    };
    const result = await provider.publish({ deps: providerDeps(), account: toConnected(account) }, input);
    await finishSent(row, result, plan.text, title);
    return "sent";
  } catch (error: unknown) {
    // Token yaroqsizligi: akkaunt "qayta ulash kerak" holatiga o'tadi (keyingi yuborishlar ham aniq xabar bilan to'xtaydi).
    if (isDistributionError(error) && error.kind === "auth_expired" && account && account.status !== "reauth_required") {
      await db.update(distributionAccounts).set({ status: "reauth_required", updatedAt: distNow() }).where(eq(distributionAccounts.id, account.id));
    }
    await finishFailed(row, error, secretsOf(account), title);
    const after = await getDistribution(row.id);
    return after?.status === "needs_checking" ? "needs_checking" : after?.status === "scheduled" ? "retry" : "failed";
  }
}

/** Scheduler tick'i: vaqti kelgan tarqatishlar. */
export async function runDueDistributions(now: Date = distNow()): Promise<number> {
  const due = await db
    .select({ id: distributions.id })
    .from(distributions)
    .where(and(eq(distributions.status, "scheduled"), or(isNull(distributions.scheduledAt), lte(distributions.scheduledAt, now)), or(isNull(distributions.nextAttemptAt), lte(distributions.nextAttemptAt, now))));
  let n = 0;
  for (const { id } of due) {
    // Bitta tarqatishdagi xato (masalan claim/finish paytidagi baza xatosi) qolganlarini to'xtatmasin. Qator `sending`da qolsa,
    // tiklash uni "tekshirish kerak"ka o'tkazadi (hech qachon avtomatik qayta yuborilmaydi).
    try {
      const outcome = await runDistribution(id, now);
      if (outcome !== "skipped") n += 1;
    } catch (error: unknown) {
      console.error(`Tarqatishni bajarishda xato (${id}):`, error instanceof Error ? error.message : "noma'lum");
    }
  }
  return n;
}

/**
 * Jarayon `sending` paytida to'xtab qolgan bo'lsa (deploy/crash) — yaratish so'rovi ketgan bo'lishi mumkin, shu sabab bu
 * "natija noma'lum" (`needs_checking`): avtomatik qayta urinilmaydi. `all=true` — ishga tushishda (hech narsa yuborilmayapti).
 */
export async function recoverInterruptedDistributions(now: Date = distNow(), all = false): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_SENDING_MS);
  const stale = and(eq(distributions.status, "sending"), all ? undefined : lt(distributions.updatedAt, cutoff));
  // Instagram va Threads (Threads uchun faqat `contentKey`li qatorlar; eski deploydan qolgan `poll`/`container` bosqichli boshqa qatorlar oldingi xatti-harakatda qoladi: "tekshirish kerak"). Karusel/Reel/zanjir: konteyner bosqichlarida (children/container/poll) uzilish — post hali YARATILMAGAN: qayta rejalanadi
  // (`partial` saqlanadi, resume o'sha konteynerdan davom etadi). Qolgan hamma holat (publish bosqichi yoki noma'lum) — "tekshirish kerak".
  const resumed = await db
    .update(distributions)
    // `updatedAt` ataylab o'zgartirilmaydi (claim belgisi; qarang `claimed`).
    .set({ status: "scheduled", nextAttemptAt: null })
    .where(
      and(
        stale,
        or(
          and(
            inArray(distributions.step, SAFE_RESUME_STEPS),
            or(
              eq(distributions.provider, "instagram"),
              // Threads: faqat yangi (3-faza) qatorlar — `contentKey` yozilgan; eski `poll`/`container` qatorlari oldingi xatti-harakatda qoladi.
              and(eq(distributions.provider, "threads"), sql`${distributions.partial} ? 'contentKey'`),
            ),
          ),
          // X media (4-faza): video yuklash (`upload`: INIT/APPEND/FINALIZE) yoki qayta ishlash kutilishi (`poll`) — tvit hali YARATILMAGAN (`publish` bosqichi alohida), saqlangan `mediaId`dan davom etiladi.
          and(eq(distributions.provider, "x"), inArray(distributions.step, ["upload", "poll", "media"]), sql`(${distributions.partial} ? 'mediaId' OR ${distributions.partial} ? 'mediaIds')`),
        ),
      ),
    )
    .returning();
  for (const row of resumed) {
    await recordAuditSafe(SCHEDULER_ACTOR, { action: "distribution.recovered", entityType: "distribution", entityId: row.id, summary: "Yuborish to'xtab qoldi — o'sha konteynerdan qayta uriniladi", meta: { postId: row.postId, provider: row.provider, step: row.step, recovered: true } });
  }
  const rows = await db
    .update(distributions)
    // `updatedAt` ataylab o'zgartirilmaydi: u shu urinishning claim belgisi (qarang `claimed`).
    .set({ status: "needs_checking", lastErrorKind: "outcome_unknown", lastErrorMessage: RECOVERED_MESSAGE })
    .where(stale)
    .returning();
  for (const row of rows) {
    await recordAuditSafe(SCHEDULER_ACTOR, { action: "distribution.needs_checking", entityType: "distribution", entityId: row.id, summary: "Yuborish to'xtab qoldi — tekshirish kerak", meta: { postId: row.postId, provider: row.provider, recovered: true } });
  }
  return rows.length + resumed.length;
}
