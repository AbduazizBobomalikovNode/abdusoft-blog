import {
  DISTRIBUTION_PRESETS,
  defaultDistributionOptions,
  effectiveLinkPlacement,
  findDistributionPreset,
  splitXThread,
  type DistributionChoiceDto,
  type DistributionPresetPreview,
  type DistributionPresetsResponse,
  type SetDistributionChoiceBody,
} from "@blog/shared";
import { recordAuditSafe } from "../../audit.js";
import { fail, ok, type Actor, type ServiceResult } from "../../posts/types.js";
import type { ProviderId } from "../types.js";
import { PROVIDER_LABEL } from "./accounts.js";
import { capabilitiesDto } from "./channels.js";
import { deleteChoice, getChoice, toChoiceDto, upsertChoice } from "./choices.js";
import { loadPostForDistribution } from "./post-source.js";
import { resolvePlan, type PlanCache } from "./prepare.js";
import { getActiveDistribution } from "./rows.js";
import { getVersion } from "./versions.js";

/**
 * Presetlar: HAR SAFAR hisoblanadi (hech narsa saqlanmaydi) — post tahrirlansa yangilanadi. Tanlov (choice) esa saqlanadi.
 * Hech narsa avtomatik yuborilmaydi.
 */

export async function listPresetPreviews(postId: string, provider: ProviderId): Promise<ServiceResult<DistributionPresetsResponse>> {
  const post = await loadPostForDistribution(postId);
  if (!post || post.deletedAt) return fail("not_found", "Post topilmadi");
  if (provider === "github") return fail("bad_request", "GitHub README bloki avtomatik yig'iladi — variantlar yo'q");
  const caps = capabilitiesDto(provider);
  const presets: DistributionPresetPreview[] = [];
  // Post, qator va akkaunt bir marta o'qiladi; rasm tanlovi bo'yicha bir marta tayyorlanadi.
  const row = await getActiveDistribution(postId, provider);
  const cache: PlanCache = { post };
  for (const preset of DISTRIBUTION_PRESETS[provider]) {
    // `presetKey` aniq beriladi: qator va tanlov ustidan ustun, hech narsa yozilmaydi.
    const plan = await resolvePlan(postId, provider, { overrides: { presetKey: preset.key }, row, cache });
    if (!plan) return fail("not_found", "Post topilmadi");
    const options = plan.options ?? preset.options;
    presets.push({
      key: preset.key,
      label: preset.label,
      description: preset.description,
      options,
      text: plan.text,
      length: plan.provider.measureText(plan.text),
      limit: caps.textMax,
      unit: caps.textUnit,
      threadParts: plan.xThread ? splitXThread(plan.text, { numbering: plan.xThreadNumbering }).parts : null,
      ...(provider === "threads" ? { threadsParts: plan.threadsParts, topicTag: plan.topicTag } : {}),
      linkPlacement: effectiveLinkPlacement(provider, options),
      hashtagCount: (plan.text.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length,
      checks: plan.checks,
      errorCount: plan.errorCount,
      warnCount: plan.warnCount,
      canSend: plan.errorCount === 0,
    });
  }
  const choice = await getChoice(postId, provider);
  return ok({ provider, postId, presets, choice: choice ? toChoiceDto(choice) : null, defaultOptions: defaultDistributionOptions(provider) });
}

export async function setChoice(actor: Actor, postId: string, provider: ProviderId, body: SetDistributionChoiceBody): Promise<ServiceResult<DistributionChoiceDto>> {
  const post = await loadPostForDistribution(postId);
  if (!post || post.deletedAt) return fail("not_found", "Post topilmadi");
  if (provider === "github") return fail("bad_request", "GitHub README bloki avtomatik yig'iladi — variantlar yo'q");
  if (body.kind === "preset") {
    if (!findDistributionPreset(provider, body.presetKey)) return fail("bad_request", `Noma'lum preset: ${body.presetKey.slice(0, 40)}`);
  } else {
    const version = await getVersion(body.versionId);
    if (!version || version.postId !== postId || version.provider !== provider) return fail("bad_request", "Versiya topilmadi yoki bu post/kanalga tegishli emas");
  }
  const row = await upsertChoice(postId, provider, body.kind === "preset" ? { kind: "preset", presetKey: body.presetKey } : { kind: "version", versionId: body.versionId }, actor.userId);
  await recordAuditSafe(actor, {
    action: "distribution.choice_set",
    entityType: "distribution_choice",
    entityId: row.id,
    summary: `${PROVIDER_LABEL[provider]}: asosiy tanlov — ${body.kind === "preset" ? `preset ${body.presetKey}` : "nomli versiya"}`,
    meta: { postId, provider, kind: body.kind },
  });
  return ok(toChoiceDto(row));
}

export async function clearChoice(actor: Actor, postId: string, provider: ProviderId): Promise<ServiceResult<{ cleared: boolean }>> {
  const post = await loadPostForDistribution(postId);
  if (!post) return fail("not_found", "Post topilmadi");
  const removed = await deleteChoice(postId, provider);
  if (removed) {
    await recordAuditSafe(actor, { action: "distribution.choice_clear", entityType: "distribution_choice", entityId: removed.id, summary: `${PROVIDER_LABEL[provider]}: asosiy tanlov olib tashlandi`, meta: { postId, provider, kind: removed.kind } });
  }
  return ok({ cleared: Boolean(removed) });
}
