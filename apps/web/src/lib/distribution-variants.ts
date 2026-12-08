import {
  DISTRIBUTION_PLACEMENT_LABELS,
  DISTRIBUTION_VERSION_NAME_MAX,
  INSTAGRAM_HASHTAG_LIMIT,
  PROVIDER_LINK_PLACEMENTS,
  defaultDistributionOptions,
  imageChoiceToMedia,
  mediaToImageChoice,
  variantLinkMode,
  type DistributionChoiceDto,
  type DistributionImageChoice,
  type DistributionLength,
  type DistributionLinkMode,
  type DistributionLinkPlacement,
  type DistributionOptions,
  type DistributionPresetPreview,
  type DistributionProviderId,
} from "@blog/shared";

/** Ijtimoiy tarmoq paneli: variantlar (presetlar), sozlamalar (`options`) va tanlov uchun sof yordamchilar (React'siz, sinovga qulay). */

export const LENGTH_LABEL: Record<DistributionLength, string> = { s: "Kichik", m: "O'rta", l: "To'liq" };
export const LENGTH_KEYS: readonly DistributionLength[] = ["s", "m", "l"];

/** Tahrirlagichda tanlangan variant: preset (bo'lsa) + to'liq sozlamalar. `null` — variantsiz (eski standart shablon). */
export interface VariantSelection {
  presetKey: string | null;
  options: DistributionOptions;
}

/** Hashtag soni yuqori chegarasi (UI): Instagram 5 (kuzatilgan chegara), qolganlarida 10. */
export function hashtagMaxFor(provider: DistributionProviderId): number {
  return provider === "instagram" ? INSTAGRAM_HASHTAG_LIMIT : 10;
}

/** Havola joylari, faqat shu kanal uchun ruxsat etilganlari ("none" yo'q: o'chirish `include=false` bilan). */
export function linkPlacementsFor(provider: DistributionProviderId): DistributionLinkPlacement[] {
  return PROVIDER_LINK_PLACEMENTS[provider].filter((p) => p !== "none");
}

export function placementLabel(placement: string): string {
  return Object.prototype.hasOwnProperty.call(DISTRIBUTION_PLACEMENT_LABELS, placement) ? DISTRIBUTION_PLACEMENT_LABELS[placement as DistributionLinkPlacement] : placement;
}

export type OptionsChange =
  | { kind: "length"; value: DistributionLength }
  | { kind: "linkInclude"; value: boolean }
  | { kind: "linkPlacement"; value: DistributionLinkPlacement }
  | { kind: "hashtags"; value: number }
  | { kind: "threadEnabled"; value: boolean }
  | { kind: "threadNumbering"; value: boolean }
  | { kind: "image"; value: DistributionImageChoice };

/** Bitta boshqaruv o'zgarishini sozlamalarga qo'llaydi; natija har doim shu kanal uchun yaroqli (joy, chegara, zanjir faqat X). */
export function changeOptions(provider: DistributionProviderId, o: DistributionOptions, change: OptionsChange): DistributionOptions {
  const allowed = linkPlacementsFor(provider);
  switch (change.kind) {
    case "length":
      return { ...o, length: change.value };
    case "linkInclude": {
      if (!change.value) return { ...o, link: { include: false, placement: "none" } };
      const placement = allowed.includes(o.link.placement) ? o.link.placement : (allowed[0] ?? "none");
      return { ...o, link: { include: placement !== "none", placement } };
    }
    case "linkPlacement":
      if (!allowed.includes(change.value)) return o;
      return { ...o, link: { include: true, placement: change.value } };
    case "hashtags": {
      const max = hashtagMaxFor(provider);
      const n = Number.isFinite(change.value) ? Math.round(change.value) : 0;
      return { ...o, hashtags: { max: Math.min(Math.max(n, 0), max) } };
    }
    case "threadEnabled":
      if (provider !== "x") return o;
      return { ...o, thread: { enabled: change.value, numbering: o.thread?.numbering ?? false } };
    case "threadNumbering":
      if (provider !== "x") return o;
      return { ...o, thread: { enabled: o.thread?.enabled ?? false, numbering: change.value } };
    case "image":
      return { ...o, media: imageChoiceToMedia(change.value) };
  }
}

export interface LegacyEditorState {
  imageChoice: DistributionImageChoice;
  linkMode: DistributionLinkMode;
  xThread: boolean;
  xThreadNumbering: boolean;
}

/** Variantsiz (eski) holatda boshqaruvlarda ko'rsatiladigan sozlamalar: provayder standarti + qatorning eski maydonlari. */
export function optionsFromLegacy(provider: DistributionProviderId, base: DistributionOptions | null, legacy: LegacyEditorState): DistributionOptions {
  const b = base ?? defaultDistributionOptions(provider);
  let out: DistributionOptions = { ...b, media: imageChoiceToMedia(legacy.imageChoice) };
  if (provider === "x") out = { ...out, thread: { enabled: legacy.xThread, numbering: legacy.xThreadNumbering } };
  if (provider === "linkedin") {
    out = { ...out, link: legacy.linkMode === "article" ? { include: true, placement: "card" } : { include: true, placement: b.link.placement === "card" || b.link.placement === "none" ? "text" : b.link.placement } };
  }
  return out;
}

/** Sozlamalardan eski maydonlar (tahrirlagichning eski holati variant bilan bir xil bo'lib turishi uchun). */
export function legacyFromOptions(provider: DistributionProviderId, o: DistributionOptions): LegacyEditorState {
  return {
    imageChoice: mediaToImageChoice(o.media),
    linkMode: provider === "linkedin" && variantLinkMode(o) === "text" ? "text" : "article",
    xThread: provider === "x" && (o.thread?.enabled ?? false),
    xThreadNumbering: provider === "x" && (o.thread?.numbering ?? false),
  };
}

/**
 * So'rov tanasining variant qismi. Variant bor bo'lsa FAQAT `presetKey`/`options` ketadi (eski `imageChoice`/`linkMode`/zanjir
 * maydonlari serverda variantni qayta yozib yuborardi); yo'q bo'lsa — hech narsa (eski yo'l).
 */
export function variantBody(sel: VariantSelection | null): { presetKey?: string; options?: DistributionOptions } {
  if (!sel) return {};
  return { ...(sel.presetKey ? { presetKey: sel.presetKey } : {}), options: sel.options };
}

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, stable(x)]));
  return v;
}

/** Kalit tartibiga bog'liq bo'lmagan teng-tengligi (server javobi va mahalliy obyekt solishtiriladi). */
export function optionsEqual(a: DistributionOptions | null | undefined, b: DistributionOptions | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}

/**
 * Preset tanlanganda serverdagi saqlanmagan qo'lda matn yo'qoladi. Saqlanmagan deb hisoblanadi: nomli versiya tanlanmagan va matn
 * variant matnidan farq qiladi (qo'lda tahrir yoki qoralamada saqlangan matn); yoki tanlangan versiyaning o'zgarishi hali avtomatik saqlanmagan.
 */
export function hasUnsavedManualEdits(s: { text: string; defaultText: string; versionSelected: boolean; versionDirty: boolean }): boolean {
  if (s.versionSelected) return s.versionDirty;
  return s.text.trim() !== "" && s.text !== s.defaultText;
}

export type PresetTone = "ok" | "warn" | "error";

export interface PresetCardView {
  key: string;
  label: string;
  /** "N/limit" (chegarasiz kanalda faqat N). */
  counter: string;
  linkLabel: string;
  hashtagLabel: string;
  tone: PresetTone;
  toneLabel: string;
  over: boolean;
}

export function presetCardView(p: DistributionPresetPreview): PresetCardView {
  const tone: PresetTone = p.errorCount > 0 ? "error" : p.warnCount > 0 ? "warn" : "ok";
  const over = p.limit !== null && p.length > p.limit;
  return {
    key: p.key,
    label: p.label,
    counter: p.limit !== null ? `${p.length}/${p.limit}` : String(p.length),
    linkLabel: p.linkPlacement === "none" ? "Havolasiz" : `Havola: ${placementLabel(p.linkPlacement)}`,
    hashtagLabel: p.hashtagCount === 0 ? "Hashtagsiz" : `${p.hashtagCount} ta hashtag`,
    tone,
    toneLabel: tone === "error" ? "Xato bor" : tone === "warn" ? "Ogohlantirish" : "Tayyor",
    over: over || tone === "error",
  };
}

export const PRESET_TONE_CLASS: Record<PresetTone, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  error: "bg-destructive",
};

export function isChosenPreset(choice: DistributionChoiceDto | null, key: string): boolean {
  return choice?.kind === "preset" && choice.presetKey === key;
}

export function isChosenVersion(choice: DistributionChoiceDto | null, versionId: string | null): boolean {
  return versionId !== null && choice?.kind === "version" && choice.versionId === versionId;
}

/** "Custom qilish" uchun versiya nomi: preset nomi + "(custom)", versiya nomi chegarasida. */
export function customVersionName(label: string): string {
  const suffix = " (custom)";
  return `${label.slice(0, DISTRIBUTION_VERSION_NAME_MAX - suffix.length)}${suffix}`;
}

/** Preset tugmasi matni: tanlangan bo'lsa tanlovni olib tashlash, aks holda "Asosiy qilish". */
export function choiceActionLabel(chosen: boolean): string {
  return chosen ? "Asosiylikni olib tashlash" : "Asosiy qilish";
}
