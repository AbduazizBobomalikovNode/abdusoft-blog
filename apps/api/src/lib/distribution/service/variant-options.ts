import {
  defaultDistributionOptions,
  findDistributionPreset,
  imageChoiceToMedia,
  mediaToImageChoice,
  mergeDistributionOptions,
  validateDistributionOptions,
  variantLinkMode,
  type DistributionImageChoice,
  type DistributionLinkMode,
  type DistributionOptions,
  type DistributionOptionsPatch,
} from "@blog/shared";
import type { ProviderId } from "../types.js";

/**
 * Variant sozlamalarini (`options`/`presetKey`) tekshirish va yozish uchun maydonlarga aylantirish. Sof funksiyalar (DB yo'q).
 */

/** Karusel/video (`images`/`video`) qo'llanadigan provayderlar (X: 2-4 rasm yoki 1 video, baytlar bizdan yuklanadi). */
export const MEDIA_PROVIDERS: ReadonlySet<ProviderId> = new Set<ProviderId>(["instagram", "threads", "x"]);

/**
 * Media cheklovi (provayderga bog'liq). Hamma provayderda: `media.kind` none|image va `source` auto|cover|og (1-faza qoidasi).
 * FAQAT Instagram, Threads va X (`MEDIA_PROVIDERS`): `images` (karusel; `source` content, `items`, `layout: carousel`) va `video` (Instagram: Reel; Threads: video post; `items` — bitta video). Boshqalarda "hali qo'llanmaydi".
 */
export function unsupportedMediaMessage(provider: ProviderId, o: DistributionOptions): string | null {
  const m = o.media;
  if (MEDIA_PROVIDERS.has(provider) && (m.kind === "images" || m.kind === "video")) return null;
  if (m.kind === "images" || m.kind === "video") return `media.kind «${m.kind}» hali qo'llanmaydi (2-faza)`;
  if (m.source === "content") return "media.source «content» hali qo'llanmaydi (2-faza)";
  if (m.items !== undefined && m.items.length > 0) return "media.items hali qo'llanmaydi (2-faza)";
  if (m.layout !== undefined && m.layout !== "single") return `media.layout «${m.layout}» hali qo'llanmaydi (2-faza)`;
  return null;
}

/** Aniq berilgan variantni (preset + qisman options) to'liq sozlamaga aylantiradi; xato bo'lsa o'zbekcha sabab. */
export function resolveExplicitOptions(
  provider: ProviderId,
  input: { presetKey?: string | null | undefined; options?: DistributionOptionsPatch | null | undefined },
  existing: { options: DistributionOptions | null; presetKey: string | null } | null,
): { ok: true; options: DistributionOptions; presetKey: string | null } | { ok: false; error: string } {
  if (provider === "github") return { ok: false, error: "GitHub README bloki avtomatik yig'iladi — variantlar yo'q" };
  let base: DistributionOptions;
  let presetKey = input.presetKey ?? existing?.presetKey ?? null;
  if (input.presetKey) {
    const preset = findDistributionPreset(provider, input.presetKey);
    if (!preset) return { ok: false, error: `Noma'lum preset: ${input.presetKey}` };
    base = preset.options;
    presetKey = preset.key;
  } else {
    base = existing?.options ?? defaultDistributionOptions(provider);
  }
  const options = mergeDistributionOptions(base, input.options ?? undefined);
  const bad = validateDistributionOptions(provider, options) ?? unsupportedMediaMessage(provider, options);
  return bad ? { ok: false, error: bad } : { ok: true, options, presetKey };
}

/** Eski maydonlarni (`imageChoice`, `linkMode`, X zanjiri) `options`ga sinxronlaydi: aniq berilgani ustun. */
export function syncLegacyIntoOptions(
  provider: ProviderId,
  options: DistributionOptions,
  legacy: { imageChoice?: DistributionImageChoice | undefined; linkMode?: DistributionLinkMode | null | undefined; xThread?: boolean | undefined; xThreadNumbering?: boolean | undefined },
): DistributionOptions {
  let out = options;
  if (legacy.imageChoice !== undefined) out = { ...out, media: { ...out.media, ...imageChoiceToMedia(legacy.imageChoice) } };
  if (provider === "linkedin" && legacy.linkMode !== undefined && legacy.linkMode !== null) {
    out = { ...out, link: legacy.linkMode === "article" ? { include: true, placement: "card" } : { include: true, placement: out.link.placement === "card" || out.link.placement === "none" ? "text" : out.link.placement } };
  }
  if (provider === "x" && (legacy.xThread !== undefined || legacy.xThreadNumbering !== undefined)) {
    out = { ...out, thread: { enabled: legacy.xThread ?? out.thread?.enabled ?? false, numbering: legacy.xThreadNumbering ?? out.thread?.numbering ?? false } };
  }
  return out;
}

/** Yozish uchun: `options` dan kelib chiqadigan eski ustunlar (`image_choice`, `link_mode`, `x_thread*`). */
export function legacyColumnsFromOptions(provider: ProviderId, o: DistributionOptions): { imageChoice: DistributionImageChoice; linkMode?: DistributionLinkMode; xThread?: boolean; xThreadNumbering?: boolean } {
  return {
    imageChoice: mediaToImageChoice(o.media),
    ...(provider === "linkedin" ? { linkMode: variantLinkMode(o) } : {}),
    ...(provider === "x" ? { xThread: o.thread?.enabled ?? false, xThreadNumbering: o.thread?.numbering ?? false } : {}),
  };
}
