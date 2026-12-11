import {
  DISTRIBUTION_PLACEMENT_LABELS,
  DISTRIBUTION_VERSION_NAME_MAX,
  INSTAGRAM_HASHTAG_LIMIT,
  PROVIDER_LINK_PLACEMENTS,
  X_IMAGES_MAX,
  X_IMAGES_MIN,
  carouselBounds,
  defaultDistributionOptions,
  imageChoiceToMedia,
  mediaToImageChoice,
  variantLinkMode,
  type ChannelPostImageOption,
  type DistributionChoiceDto,
  type DistributionImageChoice,
  type DistributionMediaPreview,
  type DistributionMediaVideoPreview,
  type DistributionLength,
  type DistributionLinkMode,
  type DistributionLinkPlacement,
  type DistributionOptions,
  type DistributionPresetPreview,
  type DistributionProviderId,
} from "@blog/shared";

import { formatBytes } from "./video-labels";

/** Ijtimoiy tarmoq paneli: variantlar (presetlar), sozlamalar (`options`) va tanlov uchun sof yordamchilar (React'siz, sinovga qulay). */

export const LENGTH_LABEL: Record<DistributionLength, string> = { s: "Kichik", m: "O'rta", l: "To'liq" };
export const LENGTH_KEYS: readonly DistributionLength[] = ["s", "m", "l"];

/** Tahrirlagichda tanlangan variant: preset (bo'lsa) + to'liq sozlamalar. `null` — variantsiz (eski standart shablon). */
export interface VariantSelection {
  presetKey: string | null;
  options: DistributionOptions;
}

/** Hashtag soni yuqori chegarasi (UI): Instagram 5 (kuzatilgan chegara), Threads 1 (`topic_tag`: "Mavzu tegi" yoqilgan/o'chiq), qolganlarida 10. */
export function hashtagMaxFor(provider: DistributionProviderId): number {
  if (provider === "threads") return 1;
  return provider === "instagram" ? INSTAGRAM_HASHTAG_LIMIT : 10;
}

/** Karusel / video (asosiy video) tanlovi bor kanallar: Instagram, Threads va X (X: 2–4 rasm yoki 1 video, birinchi tvitda). */
export function supportsMultiMedia(provider: DistributionProviderId): boolean {
  return provider === "instagram" || provider === "threads" || provider === "x";
}

/** Zanjir (thread) rejimi bor kanallar: X va Threads. */
export function supportsThreadChain(provider: DistributionProviderId): boolean {
  return provider === "x" || provider === "threads";
}

/** Havola joylari, faqat shu kanal uchun ruxsat etilganlari ("none" yo'q: o'chirish `include=false` bilan). */
export function linkPlacementsFor(provider: DistributionProviderId): DistributionLinkPlacement[] {
  return PROVIDER_LINK_PLACEMENTS[provider].filter((p) => p !== "none");
}

export function placementLabel(placement: string, provider?: DistributionProviderId): string {
  if (provider === "threads" && placement === "reply") return "Javob postida";
  if (provider === "x" && placement === "reply") return "Javob tvitida";
  return Object.prototype.hasOwnProperty.call(DISTRIBUTION_PLACEMENT_LABELS, placement) ? DISTRIBUTION_PLACEMENT_LABELS[placement as DistributionLinkPlacement] : placement;
}

export type UiMediaKind = "none" | "image" | "images" | "video";

export const UI_MEDIA_KIND_LABEL: Record<UiMediaKind, string> = { none: "Hech narsa", image: "Rasm", images: "Rasmlar (karusel)", video: "Video (Reel)" };

/** Media turi yorlig'i kanal bo'yicha: Instagram videosi "Reel", Threads va X'da oddiy "Video"; X rasmlari "Rasmlar (2–4)". */
export function mediaKindLabel(provider: DistributionProviderId, kind: UiMediaKind): string {
  if (provider === "x" && kind === "images") return `Rasmlar (${X_IMAGES_MIN}–${X_IMAGES_MAX})`;
  return kind === "video" && (provider === "threads" || provider === "x") ? "Video" : UI_MEDIA_KIND_LABEL[kind];
}

/** Postdagi rasm turi -> karusel elementi turi (`video` bo'lmaydi: rasm sifatida muqova yoki matn ichidagi rasm). */
function carouselItemKind(kind: ChannelPostImageOption["kind"]): "cover" | "og" | "content" {
  return kind === "cover" ? "cover" : "content";
}

export type OptionsChange =
  | { kind: "length"; value: DistributionLength }
  | { kind: "linkInclude"; value: boolean }
  | { kind: "linkPlacement"; value: DistributionLinkPlacement }
  | { kind: "hashtags"; value: number }
  | { kind: "threadEnabled"; value: boolean }
  | { kind: "threadNumbering"; value: boolean }
  | { kind: "image"; value: DistributionImageChoice }
  /** Instagram va Threads: media turi. `images` uchun `available` berilsa, birinchi rasmlar (ko'pi bilan 10) oldindan tanlanadi. */
  | { kind: "mediaKind"; value: UiMediaKind; available?: readonly ChannelPostImageOption[] }
  /** Instagram/Threads karuseli: tanlangan rasmlar tartib bilan (kerak bo'lsa 10 tagacha kesiladi, takrorlar tashlanadi). */
  | { kind: "mediaImages"; value: readonly { url: string; kind: "cover" | "og" | "content" }[] };

/** Bitta boshqaruv o'zgarishini sozlamalarga qo'llaydi; natija har doim shu kanal uchun yaroqli (joy, chegara, zanjir faqat X va Threads). */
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
      if (!supportsThreadChain(provider)) return o;
      return { ...o, thread: { enabled: change.value, numbering: o.thread?.numbering ?? false } };
    case "threadNumbering":
      if (!supportsThreadChain(provider)) return o;
      return { ...o, thread: { enabled: o.thread?.enabled ?? false, numbering: change.value } };
    case "image":
      return { ...o, media: imageChoiceToMedia(change.value) };
    case "mediaKind": {
      if (!supportsMultiMedia(provider)) return o;
      switch (change.value) {
        case "none":
          return { ...o, media: { kind: "none", source: "auto" } };
        case "image":
          return { ...o, media: { kind: "image", source: o.media.kind === "image" ? o.media.source : "auto" } };
        case "images": {
          if (o.media.kind === "images") return o;
          const bounds = carouselBounds(provider);
          const items = (change.available ?? []).slice(0, bounds.autoMax).map((i) => ({ url: i.url, kind: carouselItemKind(i.kind) }));
          return { ...o, media: { kind: "images", source: "auto", layout: "carousel", ...(items.length >= bounds.min ? { items } : {}) } };
        }
        case "video":
          return { ...o, media: { kind: "video", source: "auto", layout: "single" } };
      }
    }
    case "mediaImages": {
      if (!supportsMultiMedia(provider) || o.media.kind !== "images") return o;
      const seen = new Set<string>();
      const items = change.value.filter((i) => (seen.has(i.url) ? false : (seen.add(i.url), true))).slice(0, carouselBounds(provider).autoMax).map((i) => ({ url: i.url, kind: i.kind }));
      return { ...o, media: { ...o.media, items } };
    }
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
  const keepMedia = b.media.kind === "images" || b.media.kind === "video";
  let out: DistributionOptions = { ...b, media: keepMedia ? b.media : imageChoiceToMedia(legacy.imageChoice) };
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

export interface MediaKindChoice {
  value: UiMediaKind;
  label: string;
  disabled: boolean;
  /** Tanlab bo'lmasa sababi. */
  reason: string | null;
}

/** Media tanlovi (Instagram va Threads): "Hech narsa / Rasm / Rasmlar (karusel) / Video". Karusel (>= min rasm) va video (asosiy video) postda bo'lmasa o'chiq, sababi bilan. */
export function mediaKindChoices(provider: DistributionProviderId, media: DistributionMediaPreview | null): MediaKindChoice[] {
  const min = carouselBounds(provider).min;
  const imageCount = media?.available.length ?? 0;
  const carouselReason = imageCount >= min ? null : `Postda kamida ${min} ta rasm kerak (hozir: ${imageCount})`;
  const videoReason = media?.video ? null : "Postda asosiy video yo'q — avval videoni yuklang";
  return [
    { value: "none", label: mediaKindLabel(provider, "none"), disabled: false, reason: null },
    { value: "image", label: mediaKindLabel(provider, "image"), disabled: false, reason: null },
    { value: "images", label: mediaKindLabel(provider, "images"), disabled: carouselReason !== null, reason: carouselReason },
    { value: "video", label: mediaKindLabel(provider, "video"), disabled: videoReason !== null, reason: videoReason },
  ];
}

/** Karuselning haqiqiy tanlangan rasmlari (URL, tartib bilan). `items` yo'q bo'lsa — server avtomatik tanlaydi: postdagi rasmlarning birinchi 10 tasi. */
export function carouselSelection(o: DistributionOptions, media: DistributionMediaPreview | null, provider: DistributionProviderId = "instagram"): string[] {
  if (o.media.kind !== "images") return [];
  if (o.media.items) return o.media.items.map((i) => i.url);
  return (media?.available ?? []).slice(0, carouselBounds(provider).autoMax).map((i) => i.url);
}

/** Karusel tanlovi uchun `mediaImages` o'zgarishi: URL'lar -> `{url, kind}` (turi postdagi rasmdan). */
export function carouselChangeFor(urls: readonly string[], available: readonly ChannelPostImageOption[]): Extract<OptionsChange, { kind: "mediaImages" }> {
  return { kind: "mediaImages", value: urls.map((url) => ({ url, kind: carouselItemKind(available.find((i) => i.url === url)?.kind ?? "content") })) };
}

function aspectName(w: number, h: number): string {
  if (!(w > 0) || !(h > 0)) return "";
  const r = w / h;
  if (Math.abs(r - 16 / 9) < 0.03) return "16:9";
  if (Math.abs(r - 9 / 16) < 0.03) return "9:16";
  if (Math.abs(r - 1) < 0.03) return "1:1";
  if (Math.abs(r - 4 / 3) < 0.03) return "4:3";
  if (Math.abs(r - 3 / 4) < 0.03) return "3:4";
  return r.toFixed(2);
}

/** Reel videosi qisqacha: "0:42 · 12.3 MB · 1920×1080 (16:9)". */
export function reelVideoLine(video: DistributionMediaVideoPreview): string {
  const total = Math.max(0, Math.round(video.seconds));
  const dur = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  const size = video.sizeBytes !== null ? ` · ${formatBytes(video.sizeBytes)}` : "";
  return `${dur}${size} · ${video.width}×${video.height} (${aspectName(video.width, video.height)})`;
}

/** Reel 9:16 emas (gorizontal): Instagram kvadrat/yonlarida qora chiziqlar bilan ko'rsatadi — ogohlantirish matni (aks holda `null`). */
export function reelAspectNotice(video: DistributionMediaVideoPreview, provider: DistributionProviderId = "instagram"): string | null {
  if (provider === "threads" || provider === "x") return null;
  return video.width > video.height ? "Video gorizontal (16:9): Reelda tepa va pastda qora chiziqlar bilan chiqadi. Vertikal (9:16) video yaxshiroq ko'rinadi." : null;
}
