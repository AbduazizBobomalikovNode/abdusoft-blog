import { and, eq } from "drizzle-orm";
import type { DistributionChoiceDto, DistributionProviderId } from "@blog/shared";
import { db } from "../../../db/index.js";
import { distributionChoices, distributionVersions } from "../../../db/schema.js";
import { distNow } from "./env.js";

/**
 * "Asosiy" tanlov (preset yoki nomli versiya) — post + kanal uchun YAGONA manba (`distribution_choices`). Eski `distribution_versions.is_primary`
 * ustuni endi o'qilmaydi va yozilmaydi. Bu fayl `prepare.ts`dan import qilinadi, shuning uchun `versions.ts`/`prepare.ts`ga bog'liq emas.
 */

export type ChoiceRow = typeof distributionChoices.$inferSelect;

export function toChoiceDto(row: ChoiceRow): DistributionChoiceDto {
  return {
    postId: row.postId,
    provider: row.provider as DistributionProviderId,
    kind: row.kind === "version" ? "version" : "preset",
    presetKey: row.presetKey,
    versionId: row.versionId,
    setBy: row.setBy,
    setAt: row.setAt.toISOString(),
  };
}

export async function getChoice(postId: string, provider: string): Promise<ChoiceRow | null> {
  const [row] = await db
    .select()
    .from(distributionChoices)
    .where(and(eq(distributionChoices.postId, postId), eq(distributionChoices.provider, provider)))
    .limit(1);
  return row ?? null;
}

export async function listChoices(postId: string): Promise<ChoiceRow[]> {
  return db.select().from(distributionChoices).where(eq(distributionChoices.postId, postId));
}

/** Tanlangan versiya (kanal tanlovi `version` bo'lsa). Tanlov versiya o'chirilganda CASCADE bilan o'chadi. */
export async function getChosenVersion(postId: string, provider: string): Promise<{ choice: ChoiceRow; version: typeof distributionVersions.$inferSelect } | null> {
  const choice = await getChoice(postId, provider);
  if (!choice || choice.kind !== "version" || !choice.versionId) return null;
  const [version] = await db.select().from(distributionVersions).where(eq(distributionVersions.id, choice.versionId)).limit(1);
  return version && version.postId === postId && version.provider === provider ? { choice, version } : null;
}

export async function upsertChoice(
  postId: string,
  provider: string,
  value: { kind: "preset"; presetKey: string } | { kind: "version"; versionId: string },
  setBy: string | null,
): Promise<ChoiceRow> {
  const values = {
    postId,
    provider,
    kind: value.kind,
    presetKey: value.kind === "preset" ? value.presetKey : null,
    versionId: value.kind === "version" ? value.versionId : null,
    setBy,
    setAt: distNow(),
  };
  const [row] = await db
    .insert(distributionChoices)
    .values(values)
    .onConflictDoUpdate({ target: [distributionChoices.postId, distributionChoices.provider], set: { kind: values.kind, presetKey: values.presetKey, versionId: values.versionId, setBy, setAt: values.setAt } })
    .returning();
  return row!;
}

export async function deleteChoice(postId: string, provider: string, kind?: "preset" | "version"): Promise<ChoiceRow | null> {
  const [row] = await db
    .delete(distributionChoices)
    .where(and(eq(distributionChoices.postId, postId), eq(distributionChoices.provider, provider), ...(kind ? [eq(distributionChoices.kind, kind)] : [])))
    .returning();
  return row ?? null;
}
