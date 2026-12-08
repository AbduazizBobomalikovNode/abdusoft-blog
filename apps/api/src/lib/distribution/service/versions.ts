import { and, asc, eq } from "drizzle-orm";
import {
  buildSocialVariant,
  DISTRIBUTION_IMAGE_CHOICES,
  DISTRIBUTION_PRESET_KEY_MAX,
  findDistributionPreset,
  DISTRIBUTION_VERSION_MAX_PER_CHANNEL,
  DISTRIBUTION_VERSION_NAME_MAX,
  DISTRIBUTION_VERSION_TEXT_MAX,
  type CreateDistributionVersionBody,
  type DistributionImageChoice,
  type DistributionLinkMode,
  type DistributionOptions,
  type DistributionOptionsPatch,
  type DistributionProviderId,
  type DistributionVersionDto,
  type UpdateDistributionVersionBody,
} from "@blog/shared";
import { db } from "../../../db/index.js";
import { distributionVersions } from "../../../db/schema.js";
import { recordAuditSafe } from "../../audit.js";
import { fail, ok, type Actor, type ServiceResult } from "../../posts/types.js";
import type { ProviderId } from "../types.js";
import { PROVIDER_LABEL } from "./accounts.js";
import { distNow } from "./env.js";
import { deleteChoice, getChoice, upsertChoice } from "./choices.js";
import { loadPostForDistribution, toSocialPostInput } from "./post-source.js";
import { legacyColumnsFromOptions, resolveExplicitOptions, syncLegacyIntoOptions } from "./variant-options.js";
import { resolvePlan, type PlanOverrides } from "./prepare.js";

/**
 * Nomli matn versiyalari (Telegram kanal versiyalariga o'xshash). "Asosiy" belgisi `distribution_choices`da (yagona manba; `is_primary`
 * ustuni endi o'qilmaydi/yozilmaydi). Versiya matn/rasm/rejim va (ixtiyoriy) `options`ni SAQLAYDI: yuborish yo'li
 * (`actions.ts`) o'zgarmagan — yuboriladigan matn har doim so'rovdagi matn, versiya id'si esa faqat `distributions.version_id`ga yoziladi.
 */

export type VersionRow = typeof distributionVersions.$inferSelect;

/** `isPrimary` — `distribution_choices`dan (versiya tanlangan bo'lsa true); `distribution_versions.is_primary` ustuni ishlatilmaydi. */
export function toVersionDto(row: VersionRow, isPrimary: boolean): DistributionVersionDto {
  return {
    id: row.id,
    postId: row.postId,
    provider: row.provider as DistributionProviderId,
    name: row.name,
    text: row.text,
    imageChoice: row.imageChoice as DistributionImageChoice,
    linkMode: (row.linkMode as DistributionLinkMode | null) ?? null,
    options: row.options ?? null,
    basePreset: row.basePreset,
    isPrimary,
    createdBy: row.createdBy,
    createdVia: row.createdVia,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getVersion(id: string): Promise<VersionRow | null> {
  const [row] = await db.select().from(distributionVersions).where(eq(distributionVersions.id, id)).limit(1);
  return row ?? null;
}

/** Versiyaning matni va sozlamalari (yuborish/reja uchun): yuboriladigan narsa va yozib qo'yiladigan `version_id` mos bo'lsin. */
export function versionOverrides(version: VersionRow): PlanOverrides {
  return {
    text: version.text.trim() === "" ? null : version.text,
    imageChoice: version.imageChoice as PlanOverrides["imageChoice"] & string,
    ...(version.provider === "linkedin" ? { linkMode: version.linkMode as "article" | "text" | null } : {}),
    ...(version.options ? { options: version.options } : {}),
  };
}

export async function listVersionRowsForPost(postId: string, provider?: string): Promise<VersionRow[]> {
  return db
    .select()
    .from(distributionVersions)
    .where(provider ? and(eq(distributionVersions.postId, postId), eq(distributionVersions.provider, provider)) : eq(distributionVersions.postId, postId))
    .orderBy(asc(distributionVersions.createdAt), asc(distributionVersions.id));
}

export async function listVersions(postId: string, provider: ProviderId): Promise<ServiceResult<DistributionVersionDto[]>> {
  const post = await loadPostForDistribution(postId);
  if (!post) return fail("not_found", "Post topilmadi");
  const [rows, choice] = await Promise.all([listVersionRowsForPost(postId, provider), getChoice(postId, provider)]);
  return ok(rows.map((r) => toVersionDto(r, choice?.kind === "version" && choice.versionId === r.id)));
}

function validateFields(provider: ProviderId, f: { name?: string | undefined; text?: string | undefined; imageChoice?: DistributionImageChoice | undefined; linkMode?: DistributionLinkMode | null | undefined; presetKey?: string | undefined }): string | null {
  if (provider === "github") return "GitHub README bloki avtomatik yig'iladi — versiya yo'q";
  if (f.name !== undefined && (f.name.trim() === "" || f.name.trim().length > DISTRIBUTION_VERSION_NAME_MAX)) return `Versiya nomi 1–${DISTRIBUTION_VERSION_NAME_MAX} belgi bo'lsin`;
  if (f.text !== undefined && f.text.length > DISTRIBUTION_VERSION_TEXT_MAX) return `Matn juda uzun (${DISTRIBUTION_VERSION_TEXT_MAX} belgidan oshmasin)`;
  if (f.imageChoice !== undefined && !DISTRIBUTION_IMAGE_CHOICES.includes(f.imageChoice)) return "Noto'g'ri rasm tanlovi";
  if (f.linkMode !== undefined && f.linkMode !== null && provider !== "linkedin") return "Havola rejimi faqat LinkedIn uchun";
  if (f.presetKey !== undefined && (f.presetKey.length > DISTRIBUTION_PRESET_KEY_MAX || !findDistributionPreset(provider, f.presetKey))) return `Noma'lum preset: ${f.presetKey.slice(0, DISTRIBUTION_PRESET_KEY_MAX)}`;
  return null;
}

/** "N-versiya" — hali band bo'lmagan eng kichik N (mavjud soni + 1 dan boshlab). */
export function nextDefaultVersionName(existing: readonly { name: string }[]): string {
  const names = new Set(existing.map((r) => r.name));
  let n = existing.length + 1;
  while (names.has(`${n}-versiya`)) n += 1;
  return `${n}-versiya`;
}

function auditEntry(action: string, row: VersionRow, summary: string, meta: Record<string, unknown> = {}) {
  return { action, entityType: "distribution_version", entityId: row.id, summary: `${PROVIDER_LABEL[row.provider as ProviderId]}: ${summary}`, meta: { postId: row.postId, provider: row.provider, ...meta } };
}

export async function createVersion(actor: Actor, postId: string, provider: ProviderId, body: CreateDistributionVersionBody): Promise<ServiceResult<DistributionVersionDto>> {
  const post = await loadPostForDistribution(postId);
  if (!post || post.deletedAt) return fail("not_found", "Post topilmadi");
  const invalid = validateFields(provider, body);
  if (invalid) return fail("bad_request", invalid);
  if (body.fromVersionId && body.text !== undefined) return fail("bad_request", "text va fromVersionId birga berilmaydi");

  const existing = await listVersionRowsForPost(postId, provider);
  if (existing.length >= DISTRIBUTION_VERSION_MAX_PER_CHANNEL) return fail("conflict", `Bitta kanal uchun ko'pi bilan ${DISTRIBUTION_VERSION_MAX_PER_CHANNEL} ta versiya`);

  let text = body.text;
  let imageChoice = body.imageChoice;
  let linkMode = body.linkMode;
  let options: DistributionOptions | null = null;
  let basePreset: string | null = null;
  if (body.fromVersionId) {
    const from = existing.find((v) => v.id === body.fromVersionId);
    if (!from) return fail("not_found", "Nusxa olinadigan versiya topilmadi");
    text = from.text;
    imageChoice ??= from.imageChoice as DistributionImageChoice;
    if (linkMode === undefined) linkMode = (from.linkMode as DistributionLinkMode | null) ?? null;
    options = from.options ?? null;
    basePreset = from.basePreset;
  }
  if (body.presetKey !== undefined || body.options !== undefined) {
    const r = resolveExplicitOptions(provider, { presetKey: body.presetKey, options: body.options }, { options, presetKey: basePreset });
    if (!r.ok) return fail("bad_request", r.error);
    options = syncLegacyIntoOptions(provider, r.options, { imageChoice: body.imageChoice, linkMode: body.linkMode });
    basePreset = r.presetKey;
    const cols = legacyColumnsFromOptions(provider, options);
    imageChoice = body.imageChoice ?? cols.imageChoice;
    if (provider === "linkedin" && body.linkMode === undefined) linkMode = cols.linkMode ?? null;
  }
  if (text === undefined) {
    if (options) {
      // Matn variantdan (preset/options) deterministik quriladi; Custom versiya shu matnni boshlang'ich qiymat qilib oladi.
      const post2 = await loadPostForDistribution(postId);
      if (!post2) return fail("not_found", "Post topilmadi");
      text = buildSocialVariant(provider, toSocialPostInput(post2), options).text;
    } else {
      const plan = await resolvePlan(postId, provider, { overrides: { text: null, presetKey: null, ...(linkMode !== undefined ? { linkMode } : {}) } });
      if (!plan) return fail("not_found", "Post topilmadi");
      text = plan.defaultText;
    }
  }
  const name = body.name?.trim() || nextDefaultVersionName(existing);
  const now = distNow();
  const values = {
    postId,
    provider,
    name,
    text,
    imageChoice: imageChoice ?? "auto",
    linkMode: provider === "linkedin" ? (linkMode ?? null) : null,
    options,
    basePreset,
    // "Asosiy" — egasining ongli tanlovi (`distribution_choices`); `is_primary` ustuni yozilmaydi.
    createdBy: actor.userId,
    createdVia: actor.via === "mcp" ? "mcp" : "web",
    // `createdAt` — bazaning `now()`i (mikrosekund: tartiblash aniq); `updatedAt` — JS Date (ms), optimistik taqqoslash uchun aniq mos keladi.
    updatedAt: now,
  };
  const [row] = await db.insert(distributionVersions).values(values).returning();
  if (!row) return fail("conflict", "Versiyani yaratib bo'lmadi");
  await recordAuditSafe(actor, auditEntry("distribution.version_create", row, `versiya yaratildi: ${row.name}`));
  if (body.makePrimary) return setPrimary(actor, row.id);
  return ok(toVersionDto(row, false));
}

export async function updateVersion(actor: Actor, id: string, body: UpdateDistributionVersionBody): Promise<ServiceResult<DistributionVersionDto>> {
  const row = await getVersion(id);
  if (!row) return fail("not_found", "Versiya topilmadi");
  const invalid = validateFields(row.provider as ProviderId, body);
  if (invalid) return fail("bad_request", invalid);
  if (body.expectedUpdatedAt !== undefined && new Date(body.expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
    return fail("conflict", "Versiya boshqa joyda o'zgargan — yangilab qayta urinib ko'ring", { reason: "stale_version", currentUpdatedAt: row.updatedAt.toISOString() });
  }
  const set: Partial<typeof distributionVersions.$inferInsert> = { updatedAt: distNow() };
  if (body.options !== undefined) {
    const r = resolveExplicitOptions(row.provider as ProviderId, { options: body.options as DistributionOptionsPatch }, { options: row.options ?? null, presetKey: row.basePreset });
    if (!r.ok) return fail("bad_request", r.error);
    const merged = syncLegacyIntoOptions(row.provider as ProviderId, r.options, { imageChoice: body.imageChoice, linkMode: body.linkMode });
    set.options = merged;
    const cols = legacyColumnsFromOptions(row.provider as ProviderId, merged);
    if (body.imageChoice === undefined) set.imageChoice = cols.imageChoice;
    if (row.provider === "linkedin" && body.linkMode === undefined) set.linkMode = cols.linkMode ?? null;
  }
  if (body.name !== undefined) set.name = body.name.trim();
  if (body.text !== undefined) set.text = body.text;
  if (body.imageChoice !== undefined) set.imageChoice = body.imageChoice;
  if (body.linkMode !== undefined) set.linkMode = body.linkMode;
  // Optimistik: o'qilgan `updatedAt` hali o'zgarmagan bo'lsagina yozamiz (ikki bir vaqtdagi saqlash bir-birini bosmasin).
  const [updated] = await db
    .update(distributionVersions)
    .set(set)
    .where(and(eq(distributionVersions.id, id), eq(distributionVersions.updatedAt, row.updatedAt)))
    .returning();
  if (!updated) return fail("conflict", "Versiya boshqa joyda o'zgargan — yangilab qayta urinib ko'ring");
  await recordAuditSafe(actor, auditEntry("distribution.version_update", updated, `versiya saqlandi: ${updated.name}`, { fields: Object.keys(body).filter((k) => k !== "expectedUpdatedAt") }));
  const choice = await getChoice(updated.postId, updated.provider);
  return ok(toVersionDto(updated, choice?.versionId === updated.id));
}

export async function deleteVersion(actor: Actor, id: string): Promise<ServiceResult<{ id: string; wasPrimary: boolean }>> {
  const row = await getVersion(id);
  if (!row) return fail("not_found", "Versiya topilmadi");
  const choice = await getChoice(row.postId, row.provider);
  const wasPrimary = choice?.versionId === id;
  // `distributions.version_id` ON DELETE SET NULL: o'tgan yuborishlar saqlanadi, faqat bog'lanish uziladi.
  // `distribution_choices.version_id` ON DELETE CASCADE: tanlangan versiya o'chsa tanlov ham o'chadi.
  await db.delete(distributionVersions).where(eq(distributionVersions.id, id));
  await recordAuditSafe(actor, auditEntry("distribution.version_delete", row, `versiya o'chirildi: ${row.name}`, { wasPrimary }));
  return ok({ id, wasPrimary });
}

/** Versiyani asosiy qiladi: shu post+kanal tanlovini (preset bo'lsa ham) `version` bilan almashtiradi. `is_primary` ustuni yozilmaydi. */
export async function setPrimary(actor: Actor, id: string): Promise<ServiceResult<DistributionVersionDto>> {
  const row = await getVersion(id);
  if (!row) return fail("not_found", "Versiya topilmadi");
  const current = await getChoice(row.postId, row.provider);
  if (current?.kind === "version" && current.versionId === id) return ok(toVersionDto(row, true));
  await upsertChoice(row.postId, row.provider, { kind: "version", versionId: id }, actor.userId);
  await recordAuditSafe(actor, auditEntry("distribution.version_primary", row, `asosiy versiya: ${row.name}`));
  return ok(toVersionDto(row, true));
}

/** Asosiy versiya belgisini olib tashlaydi (tanlov `version` bo'lsa o'chadi; preset tanlovi va versiyalarning o'zi qoladi). */
export async function clearPrimary(actor: Actor, postId: string, provider: ProviderId): Promise<ServiceResult<{ cleared: number }>> {
  const post = await loadPostForDistribution(postId);
  if (!post) return fail("not_found", "Post topilmadi");
  const removed = await deleteChoice(postId, provider, "version");
  if (removed?.versionId) {
    const row = await getVersion(removed.versionId);
    if (row) await recordAuditSafe(actor, auditEntry("distribution.version_primary_clear", row, "asosiy belgisi olib tashlandi"));
  }
  return ok({ cleared: removed ? 1 : 0 });
}
