import { z } from "zod";
import { findUrls, graphemes, measureSocialText, type DistributionProviderId } from "./distribution.js";
import { splitThreadsChain, splitXThread, THREADS_CHAIN_MAX_PARTS, X_THREAD_MAX_PARTS } from "./x-thread.js";

/**
 * Tarqatish variantlari (presetlar) va `options` modeli. Hammasi SOF funksiya: web ko'rinishi va API yuborishi bir xil matnni oladi
 * (`splitXThread` namunasi bo'yicha). Serverda AI yo'q: matn sarlavha, excerpt, maqola sarlavhalari, birinchi xatboshilar va teglardan
 * deterministik quriladi va provayderning O'Z o'lchovida (`measureSocialText`) chegaraga sig'diriladi (gap oxirida kesiladi).
 * Telegram bu tizimga kirmaydi (alohida `s/m/l/xl` tizimi).
 */

// --- Sxema ---

export const DISTRIBUTION_LENGTHS = ["s", "m", "l"] as const;
export type DistributionLength = (typeof DISTRIBUTION_LENGTHS)[number];

export const DISTRIBUTION_LINK_PLACEMENTS = ["text", "card", "attachment", "reply", "bio", "none"] as const;
export type DistributionLinkPlacement = (typeof DISTRIBUTION_LINK_PLACEMENTS)[number];

export const DISTRIBUTION_MEDIA_KINDS = ["none", "image", "images", "video"] as const;
export const DISTRIBUTION_MEDIA_SOURCES = ["auto", "cover", "og", "content"] as const;
export const DISTRIBUTION_MEDIA_ITEM_KINDS = ["cover", "og", "content", "video"] as const;
export const DISTRIBUTION_MEDIA_LAYOUTS = ["single", "carousel"] as const;
/** Instagram caption'idagi hashtag chegarasi (2026-12-08 da telefonda kuzatilgan: 5 tadan ortig'ining `#` belgisi yo'qoladi). */
export const INSTAGRAM_HASHTAG_LIMIT = 5;
export const DISTRIBUTION_HASHTAGS_MAX = 30;
/** Instagram karuseli (Meta API): 2..20 element. UI 10 ta bilan cheklanadi (Telegram tanlagichi kabi); avtomatik tanlov ham 10 tagacha. */
export const INSTAGRAM_CAROUSEL_MIN = 2;
export const INSTAGRAM_CAROUSEL_MAX = 20;
export const INSTAGRAM_CAROUSEL_AUTO_MAX = 10;
/** Threads karuseli (Meta API): 2..20 element (faqat rasm; video element hozircha rad etiladi). Avtomatik tanlov 10 tagacha. */
export const THREADS_CAROUSEL_MIN = 2;
export const THREADS_CAROUSEL_MAX = 20;
export const THREADS_CAROUSEL_AUTO_MAX = 10;
/**
 * X (Twitter) bir postdagi rasmlar soni: 2..4 (`media_ids` <= 4; 1 ta rasm — `image` rejimi). Aralash (rasm + video) yo'q (UNVERIFIED: docs.x.com "up to 4 images, or 1 video, or 1 GIF").
 * Video: <= 512 MB, <= 140 s (oddiy akkaunt; UNVERIFIED), H.264/AAC.
 */
export const X_IMAGES_MIN = 2;
export const X_IMAGES_MAX = 4;
export const X_VIDEO_MAX_BYTES = 512 * 1024 * 1024;
export const X_VIDEO_MAX_SECONDS = 140;
/** Threads "Mavzu tegi" (`topic_tag`) uzunligi: 1..50 belgi. */
export const THREADS_TOPIC_TAG_MAX = 50;

/** Karusel elementlari soni chegarasi provayder bo'yicha (Instagram va Threads: 2..20; X: 2..4). */
export function carouselBounds(provider: DistributionProviderId): { min: number; max: number; autoMax: number } {
  if (provider === "threads") return { min: THREADS_CAROUSEL_MIN, max: THREADS_CAROUSEL_MAX, autoMax: THREADS_CAROUSEL_AUTO_MAX };
  if (provider === "x") return { min: X_IMAGES_MIN, max: X_IMAGES_MAX, autoMax: X_IMAGES_MAX };
  return { min: INSTAGRAM_CAROUSEL_MIN, max: INSTAGRAM_CAROUSEL_MAX, autoMax: INSTAGRAM_CAROUSEL_AUTO_MAX };
}

const LengthSchema = z.enum(DISTRIBUTION_LENGTHS);
const PlacementSchema = z.enum(DISTRIBUTION_LINK_PLACEMENTS);
const MediaItemSchema = z.object({ url: z.string().min(1).max(2000), kind: z.enum(DISTRIBUTION_MEDIA_ITEM_KINDS) }).strict();
const HashtagMaxSchema = z.number().int().min(0).max(DISTRIBUTION_HASHTAGS_MAX);

/** To'liq sxema (2-fazada ham o'zgarmaydi). 1-fazada `media`ning bir qismi API qatlamida "hali qo'llanmaydi" deb rad etiladi, sxemada emas. */
export const DistributionOptionsSchema = z
  .object({
    length: LengthSchema,
    link: z.object({ include: z.boolean(), placement: PlacementSchema }).strict(),
    hashtags: z.object({ max: HashtagMaxSchema }).strict(),
    thread: z.object({ enabled: z.boolean(), numbering: z.boolean() }).strict().optional(),
    media: z
      .object({
        kind: z.enum(DISTRIBUTION_MEDIA_KINDS),
        source: z.enum(DISTRIBUTION_MEDIA_SOURCES),
        items: z.array(MediaItemSchema).max(20).optional(),
        layout: z.enum(DISTRIBUTION_MEDIA_LAYOUTS).optional(),
      })
      .strict(),
  })
  .strict();
export type DistributionOptions = z.infer<typeof DistributionOptionsSchema>;

/** Qisman (patch) shakl: API/MCP tanasida faqat o'zgartirilayotgan maydonlar; qolgani preset yoki provayder standartidan olinadi. */
export const DistributionOptionsPatchSchema = z
  .object({
    length: LengthSchema.optional(),
    link: z.object({ include: z.boolean().optional(), placement: PlacementSchema.optional() }).strict().optional(),
    hashtags: z.object({ max: HashtagMaxSchema.optional() }).strict().optional(),
    thread: z.object({ enabled: z.boolean().optional(), numbering: z.boolean().optional() }).strict().optional(),
    media: z
      .object({
        kind: z.enum(DISTRIBUTION_MEDIA_KINDS).optional(),
        source: z.enum(DISTRIBUTION_MEDIA_SOURCES).optional(),
        items: z.array(MediaItemSchema).max(20).optional(),
        layout: z.enum(DISTRIBUTION_MEDIA_LAYOUTS).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type DistributionOptionsPatch = z.infer<typeof DistributionOptionsPatchSchema>;

export const DISTRIBUTION_PRESET_KEY_MAX = 40;

export function mergeDistributionOptions(base: DistributionOptions, patch: DistributionOptionsPatch | null | undefined): DistributionOptions {
  if (!patch) return base;
  const thread = patch.thread ? { enabled: false, numbering: false, ...base.thread, ...stripUndefined(patch.thread) } : base.thread;
  return {
    length: patch.length ?? base.length,
    link: { ...base.link, ...stripUndefined(patch.link ?? {}) },
    hashtags: { ...base.hashtags, ...stripUndefined(patch.hashtags ?? {}) },
    ...(thread ? { thread } : {}),
    media: mergeMedia(base.media, patch.media),
  };
}

/** Media turi o'zgarsa, eski turdan qolgan `items`/`layout` ko'chmaydi (masalan karusel -> video): faqat patchda aniq berilgani qoladi. */
function mergeMedia(base: DistributionOptions["media"], patch: DistributionOptionsPatch["media"]): DistributionOptions["media"] {
  const p = stripUndefined(patch ?? {});
  if (p.kind !== undefined && p.kind !== base.kind) {
    return { kind: base.kind, source: base.source, ...p };
  }
  return { ...base, ...p };
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

// --- Provayder qoidalari ---

/** Matn chegaralari (API provayderlarining `limits.textMax` bilan bir xil; API testi tengligini tekshiradi). */
export const SOCIAL_TEXT_LIMITS: Record<Exclude<DistributionProviderId, "github">, number> = { linkedin: 3000, x: 280, threads: 500, instagram: 2200 };

/** Har provayder uchun ruxsat etilgan havola joylari. `reply` — asosiy postga javob (Threads: 3-faza, `threads_manage_replies` kerak; X: 4-faza, havola alohida javob tvitida). */
export const PROVIDER_LINK_PLACEMENTS: Record<DistributionProviderId, readonly DistributionLinkPlacement[]> = {
  linkedin: ["text", "card", "none"],
  x: ["text", "reply", "none"],
  threads: ["text", "attachment", "reply", "none"],
  instagram: ["text", "bio", "none"],
  github: ["none"],
};

export const DISTRIBUTION_PLACEMENT_LABELS: Record<DistributionLinkPlacement, string> = {
  text: "Matnda",
  card: "Karta",
  attachment: "Havola kartasi (ilova)",
  reply: "Javobda",
  bio: "Bio'da",
  none: "Havolasiz",
};

export function defaultDistributionOptions(provider: DistributionProviderId): DistributionOptions {
  const image = { kind: "image", source: "auto" } as const;
  switch (provider) {
    case "linkedin":
      return { length: "m", link: { include: true, placement: "card" }, hashtags: { max: 3 }, media: image };
    case "x":
      return { length: "m", link: { include: true, placement: "text" }, hashtags: { max: 2 }, thread: { enabled: false, numbering: false }, media: image };
    case "threads":
      return { length: "m", link: { include: true, placement: "attachment" }, hashtags: { max: 0 }, media: image };
    case "instagram":
      return { length: "m", link: { include: false, placement: "none" }, hashtags: { max: INSTAGRAM_HASHTAG_LIMIT }, media: image };
    default:
      return { length: "s", link: { include: false, placement: "none" }, hashtags: { max: 0 }, media: { kind: "none", source: "auto" } };
  }
}

/** Provayderga xos qoidalar (sxemadan tashqari). `null` — yaroqli. 1-faza media cheklovi BU YERDA emas (API qatlamida). */
export function validateDistributionOptions(provider: DistributionProviderId, o: DistributionOptions): string | null {
  if (provider === "github") return "GitHub README bloki avtomatik yig'iladi — variantlar yo'q";
  if (o.link.include && !PROVIDER_LINK_PLACEMENTS[provider].includes(o.link.placement)) {
    return `Havola joyi «${o.link.placement}» bu kanalda qo'llanmaydi (ruxsat: ${PROVIDER_LINK_PLACEMENTS[provider].join(", ")})`;
  }
  if (provider === "instagram" && o.hashtags.max > INSTAGRAM_HASHTAG_LIMIT) return `Instagram: ko'pi bilan ${INSTAGRAM_HASHTAG_LIMIT} ta hashtag (ko'pi ishlamaydi)`;
  if (o.thread?.enabled && provider !== "x" && provider !== "threads") return "Zanjir (thread) rejimi faqat X va Threads uchun";
  if (o.thread?.numbering && provider !== "x" && provider !== "threads") return "Zanjir raqamlash faqat X va Threads uchun";
  return validateMediaOptions(provider, o.media);
}

/**
 * `media` ning ichki izchilligi (provayderdan mustaqil): karusel 2..20 rasm, video — 0 yoki 1 ta `video` element.
 * `images`da `items` yo'q bo'lsa — postdagi rasmlardan avtomatik tanlanadi (soni API qatlamida tekshiriladi).
 * Karusel soni chegarasi provayderga qarab (`carouselBounds`: Instagram va Threads 2..20); karusel elementi video bo'lmaydi (hamma provayderda).
 * Qaysi provayderda media ruxsat borligi (Instagram, Threads) API qatlamida (`unsupportedMediaMessage`).
 */
function validateMediaOptions(provider: DistributionProviderId, m: DistributionOptions["media"]): string | null {
  const items = m.items ?? [];
  if (m.kind === "images") {
    const { min, max } = carouselBounds(provider);
    if (m.layout !== "carousel") return "Bir nechta rasm uchun layout «carousel» bo'lishi shart";
    if (m.items !== undefined && (items.length < min || items.length > max)) {
      return `Karusel uchun ${min}–${max} ta rasm kerak (berilgan: ${items.length})`;
    }
    if (items.some((i) => i.kind === "video")) return "Karusel elementi video bo'lmaydi (faqat rasm)";
    if (new Set(items.map((i) => i.url)).size !== items.length) return "Karuselda bir rasm ikki marta tanlangan";
    return null;
  }
  if (m.kind === "video") {
    if (items.length > 1 || items.some((i) => i.kind !== "video")) return "Video uchun ko'pi bilan 1 ta video element beriladi";
    if (m.layout !== undefined && m.layout !== "single") return "Video uchun layout faqat «single»";
    return null;
  }
  if (m.layout === "carousel") return "Layout «carousel» faqat rasmlar (images) uchun";
  if (items.some((i) => i.kind === "video")) return "Video element faqat media.kind «video» bilan";
  return null;
}

/** `options.media` -> eski `imageChoice` (moslik: yuborish yo'li hamon `imageChoice` bilan ishlaydi). 1-faza: faqat none|image + auto|cover|og. */
export function mediaToImageChoice(media: DistributionOptions["media"]): "auto" | "cover" | "og" | "none" {
  if (media.kind === "none") return "none";
  if (media.kind === "images" || media.kind === "video") return "auto";
  return media.source === "cover" || media.source === "og" ? media.source : "auto";
}

export function imageChoiceToMedia(choice: "auto" | "cover" | "og" | "none"): DistributionOptions["media"] {
  return choice === "none" ? { kind: "none", source: "auto" } : { kind: "image", source: choice };
}

/**
 * Amalda ishlatiladigan havola joyi. Threads: media (rasm/karusel/video) bor postda `link_attachment` ishlamaydi (faqat TEXT postda)
 * -> `attachment` matnga tushadi (`text`); `reply` -> `reply` (havola alohida javob postida). Zanjirda (`thread.enabled`) media yo'q bo'lsa
 * `attachment` saqlanadi: havola OXIRGI TEXT qismga `link_attachment` bo'lib biriktiriladi (`threadsPublishParts`).
 */
export function effectiveLinkPlacement(provider: DistributionProviderId, o: DistributionOptions): DistributionLinkPlacement {
  if (!o.link.include) return "none";
  if (provider === "threads" && o.link.placement === "attachment" && o.media.kind !== "none") return "text";
  return o.link.placement;
}

/** LinkedIn: `card` — article kartasi (havola matnda emas), qolganlari — "matn + havola" rejimi. */
export function variantLinkMode(o: DistributionOptions): "article" | "text" {
  return o.link.include && o.link.placement === "card" ? "article" : "text";
}

// --- Presetlar ---

export interface DistributionPreset {
  key: string;
  label: string;
  description: string;
  options: DistributionOptions;
}

const IMG = { kind: "image", source: "auto" } as const;
const NO_IMG = { kind: "none", source: "auto" } as const;

export const DISTRIBUTION_PRESETS: Record<DistributionProviderId, readonly DistributionPreset[]> = {
  linkedin: [
    { key: "short-card", label: "Qisqa + karta", description: "Qisqa matn va maqola kartasi (havola kartada).", options: { length: "s", link: { include: true, placement: "card" }, hashtags: { max: 3 }, media: IMG } },
    { key: "medium-text", label: "O'rta matn", description: "~1200 belgi, havola matnda.", options: { length: "m", link: { include: true, placement: "text" }, hashtags: { max: 3 }, media: IMG } },
    { key: "full-text", label: "To'liq matn", description: "~2800 belgi, 3 ta hashtag, havola matnda.", options: { length: "l", link: { include: true, placement: "text" }, hashtags: { max: 3 }, media: IMG } },
  ],
  x: [
    { key: "short", label: "Qisqa", description: "Sarlavha va havola.", options: { length: "s", link: { include: true, placement: "text" }, hashtags: { max: 0 }, thread: { enabled: false, numbering: false }, media: IMG } },
    { key: "no-link", label: "Havolasiz", description: "Havolasiz (arzon) post.", options: { length: "m", link: { include: false, placement: "none" }, hashtags: { max: 2 }, thread: { enabled: false, numbering: false }, media: IMG } },
    { key: "thread", label: "Zanjir", description: "5–8 tvitli zanjir, havola oxirgi tvitda.", options: { length: "l", link: { include: true, placement: "text" }, hashtags: { max: 2 }, thread: { enabled: true, numbering: true }, media: IMG } },
    { key: "images", label: "Rasmlar", description: "Postdagi 2–4 rasm bitta tvitda (kesilmaydi); 2 ta rasm kerak. Havolasiz (arzon).", options: { length: "m", link: { include: false, placement: "none" }, hashtags: { max: 2 }, thread: { enabled: false, numbering: false }, media: { kind: "images", source: "auto", layout: "carousel" } } },
    { key: "video", label: "Video", description: "Postning asosiy videosi (<= 140 s, <= 512 MB); asosiy video kerak. Havolasiz (arzon).", options: { length: "m", link: { include: false, placement: "none" }, hashtags: { max: 2 }, thread: { enabled: false, numbering: false }, media: { kind: "video", source: "auto" } } },
  ],
  threads: [
    { key: "short-link", label: "Qisqa + havola", description: "Matn va havola kartasi (link_attachment).", options: { length: "s", link: { include: true, placement: "attachment" }, hashtags: { max: 0 }, media: NO_IMG } },
    { key: "medium-image", label: "Rasm + matn", description: "Rasm va o'rta matn; havola matnda.", options: { length: "m", link: { include: true, placement: "text" }, hashtags: { max: 0 }, media: IMG } },
    { key: "long", label: "Uzun", description: "500 gacha uzun matn, havola kartasi.", options: { length: "l", link: { include: true, placement: "attachment" }, hashtags: { max: 0 }, media: NO_IMG } },
    { key: "carousel", label: "Karusel", description: "Postdagi rasmlar (muqova + matn ichidagi, 10 tagacha) karusel sifatida, kesilmaydi; 2 ta rasm kerak. Havola javob postida (karta); birinchi teg — mavzu tegi.", options: { length: "m", link: { include: true, placement: "reply" }, hashtags: { max: 1 }, media: { kind: "images", source: "auto", layout: "carousel" } } },
    { key: "video", label: "Video", description: "Postning asosiy videosi; asosiy video kerak. Havola javob postida (karta); birinchi teg — mavzu tegi.", options: { length: "m", link: { include: true, placement: "reply" }, hashtags: { max: 1 }, media: { kind: "video", source: "auto" } } },
    { key: "chain", label: "Zanjir", description: "Ketma-ket javob postlari zanjiri (ko'pi bilan 10), havola oxirgi postda karta bo'lib; birinchi teg — mavzu tegi.", options: { length: "l", link: { include: true, placement: "attachment" }, hashtags: { max: 1 }, thread: { enabled: true, numbering: false }, media: NO_IMG } },
  ],
  instagram: [
    { key: "short", label: "Qisqa", description: "~300 belgi, 5 hashtag, havolasiz.", options: { length: "s", link: { include: false, placement: "none" }, hashtags: { max: INSTAGRAM_HASHTAG_LIMIT }, media: IMG } },
    { key: "medium", label: "O'rta", description: "~1000 belgi, 5 hashtag, havolasiz.", options: { length: "m", link: { include: false, placement: "none" }, hashtags: { max: INSTAGRAM_HASHTAG_LIMIT }, media: IMG } },
    { key: "full", label: "To'liq", description: "~2100 belgi, 5 hashtag, havolasiz.", options: { length: "l", link: { include: false, placement: "none" }, hashtags: { max: INSTAGRAM_HASHTAG_LIMIT }, media: IMG } },
    { key: "carousel", label: "Karusel", description: "Postdagi rasmlar (muqova + matn ichidagi, 10 tagacha) karusel sifatida; 2 ta rasm kerak. Hammasi birinchi rasm nisbatiga kesiladi.", options: { length: "m", link: { include: false, placement: "none" }, hashtags: { max: INSTAGRAM_HASHTAG_LIMIT }, media: { kind: "images", source: "auto", layout: "carousel" } } },
    { key: "reel", label: "Reels", description: "Postning asosiy videosi Reels sifatida (feedga ham chiqadi); asosiy video kerak.", options: { length: "m", link: { include: false, placement: "none" }, hashtags: { max: INSTAGRAM_HASHTAG_LIMIT }, media: { kind: "video", source: "auto" } } },
  ],
  github: [],
};

export function findDistributionPreset(provider: DistributionProviderId, key: string): DistributionPreset | null {
  return DISTRIBUTION_PRESETS[provider].find((p) => p.key === key) ?? null;
}

// --- Matn qurish ---

export interface SocialPostInput {
  title: string;
  excerpt: string | null;
  /** Maqolaning to'liq https URL'i. */
  url: string;
  tags: readonly string[];
  /** Maqolaning oddiy matni (`posts.content_text`): birinchi xatboshilar shundan olinadi. */
  contentText?: string | null | undefined;
  /** Maqola sarlavhalari (TOC), tartib bilan. */
  headings?: readonly string[] | undefined;
  /** Maqola hujjatidan (`socialBlocksFromDoc`) olingan haqiqiy tuzilma: bor bo'lsa, `contentText`/`headings` o'rniga ishlatiladi. */
  blocks?: readonly SocialBlock[] | undefined;
}

export interface SocialVariant {
  text: string;
  /** X va Threads zanjiri: bo'laklar (matn `---` ajratgichlari bilan shulardan yig'ilgan). */
  threadParts: string[] | null;
  linkPlacement: DistributionLinkPlacement;
  /** Matnga yozilgan hashtag'lar (Threads'da hech qachon: u `topicTag` ishlatadi). */
  hashtags: string[];
  /** Faqat Threads: `topic_tag` (`hashtags.max > 0` bo'lsa va postda teg bo'lsa), aks holda `null`. */
  topicTag: string | null;
  /** Havola (URL) matnning o'zida bormi. */
  urlInText: boolean;
}

/** Matn uzunligi maqsadi (provayder o'lchovida); chegaradan oshmaydi. */
const TARGETS: Record<Exclude<DistributionProviderId, "github">, Record<DistributionLength, number>> = {
  linkedin: { s: 300, m: 1200, l: 2800 },
  x: { s: 280, m: 280, l: 280 },
  threads: { s: 200, m: 380, l: 480 },
  instagram: { s: 300, m: 1000, l: 2100 },
};

const APOSTROPHES = "'`´‘’ʻʼ′‵";
const UZ_APOS = new RegExp(`(\\p{L})[${APOSTROPHES}](?=\\p{L})`, "gu");

/** O'zbek lotin apostroflari (API `text.ts` bilan bir xil; API testi tengligini tekshiradi). */
export function normalizeUzbekApostrophes(text: string): string {
  return text.replace(UZ_APOS, (_m, prev: string) => (/[oOgG]/.test(prev) ? `${prev}ʻ` : `${prev}ʼ`));
}

export function toHashtag(tag: string): string | null {
  const parts = tag
    .normalize("NFC")
    .replace(new RegExp(`(?<=\\p{L})[${APOSTROPHES}](?=\\p{L})`, "gu"), "")
    .split(/[^\p{L}\p{N}]+/u)
    .map((p) => p.replace(/[ʻʼ]/g, ""))
    .filter(Boolean);
  if (parts.length === 0) return null;
  const word = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
  if (/^\p{N}+$/u.test(word)) return null;
  return `#${word}`;
}

/**
 * Threads `topic_tag`: postning BIRINCHI tegi; `#` boshidan olinadi, `.` va `&` (Meta taqiqlagan) o'chiriladi, kesiladi,
 * ko'pi bilan `THREADS_TOPIC_TAG_MAX` (50) belgi (grafema chegarasida); bo'sh qolsa `null`.
 */
export function toThreadsTopicTag(tags: readonly string[]): string | null {
  const first = tags[0];
  if (first === undefined) return null;
  const cleaned = first.normalize("NFC").replace(/^[\s#]+/u, "").replace(/[.&]/g, "").replace(/\s+/gu, " ").trim();
  const tag = graphemes(cleaned).slice(0, THREADS_TOPIC_TAG_MAX).join("").trim();
  return tag || null;
}

export function toHashtags(tags: readonly string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (max <= 0) return out;
  for (const t of tags) {
    const h = toHashtag(t);
    if (!h || seen.has(h.toLowerCase())) continue;
    seen.add(h.toLowerCase());
    out.push(h);
    if (out.length >= max) break;
  }
  return out;
}

type Measure = (s: string) => number;

/** Oxiridan "…" bilan, grafema chegarasida, URL ichida kesmasdan qisqartiradi (API `truncateTo` bilan bir xil). */
export function truncateSocialText(text: string, limit: number, counter: Measure): string {
  if (counter(text) <= limit) return text;
  const gs = graphemes(text);
  const urls = findUrls(text);
  const build = (n: number) => {
    let prefix = gs.slice(0, n).join("");
    for (const u of urls) {
      if (u.start < prefix.length && prefix.length < u.end) {
        prefix = text.slice(0, u.start);
        break;
      }
    }
    return `${prefix.trimEnd()}…`;
  };
  let lo = 0;
  let hi = gs.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (counter(build(mid)) <= limit) lo = mid;
    else hi = mid - 1;
  }
  return lo === 0 ? "" : build(lo);
}

function splitSentences(text: string): string[] {
  // Gap oxiri: tinish belgisi + bo'shliq/oxir ("Node.js"dagi nuqta gapni bo'lmaydi).
  const m = text.match(/.+?(?:[.!?…]+["'»”’)\]]*(?=\s|$)|$)/gsu);
  return (m ?? [text]).map((s) => s.trim()).filter(Boolean);
}

/** Gap chegarasida sig'dirish: avval to'liq gaplar, birinchi gapning o'zi sig'masa — so'z chegarasida "…" bilan. */
function fitSentences(text: string, budget: number, counter: Measure): string {
  if (budget <= 0) return "";
  if (counter(text) <= budget) return text;
  let acc = "";
  for (const s of splitSentences(text)) {
    const next = acc ? `${acc} ${s}` : s;
    if (counter(next) > budget) break;
    acc = next;
  }
  return acc || truncateSocialText(text, budget, counter);
}

export interface SocialBlock {
  type: "heading" | "paragraph";
  level?: 2 | 3;
  text: string;
}

interface SocialDocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: SocialDocNode[];
}

const SKIPPED_NODES = new Set(["codeBlock", "image", "horizontalRule", "table", "video", "iframe", "embed", "figure"]);

function inlineText(node: SocialDocNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return " ";
  if (node.type && SKIPPED_NODES.has(node.type)) return "";
  return (node.content ?? []).map(inlineText).join("");
}

/**
 * Tiptap hujjatidan ijtimoiy matn bloklari (SOF funksiya): h2/h3 -> sarlavha; paragraf, sitata (callout ham), ro'yxat elementi ("• ") -> xatboshi.
 * Kod bloklari, rasm, jadval, video/embed va gorizontal chiziq tashlab ketiladi. Bo'shliqlar faqat blok ICHIDA yig'iladi.
 */
export function socialBlocksFromDoc(doc: unknown): SocialBlock[] {
  const out: SocialBlock[] = [];
  const clean = (n: SocialDocNode) => inlineText(n).replace(/\s+/g, " ").trim();
  const walk = (node: SocialDocNode, listPrefix: boolean): void => {
    const type = node.type;
    if (!type || SKIPPED_NODES.has(type)) return;
    if (type === "heading") {
      const level = node.attrs?.level;
      const text = clean(node);
      if (text && (level === 2 || level === 3)) out.push({ type: "heading", level, text });
      else if (text) out.push({ type: "paragraph", text });
      return;
    }
    if (type === "paragraph") {
      const text = clean(node);
      if (text) out.push({ type: "paragraph", text: listPrefix ? `• ${text}` : text });
      return;
    }
    const isItem = type === "listItem" || type === "taskItem";
    let prefixed = false;
    for (const child of node.content ?? []) {
      // Element ichidagi birinchi xatboshigina "• " oladi; ichma-ich ro'yxatlar o'z elementlarida oladi.
      const first = isItem && !prefixed && child.type === "paragraph";
      if (first) prefixed = true;
      walk(child, first || (listPrefix && !isItem));
    }
  };
  if (doc && typeof doc === "object") walk(doc as SocialDocNode, false);
  return out;
}

interface ContentUnit {
  /** Shu xatboshidan oldin kelgan maqola sarlavhasi (bo'lsa). */
  heading: string | null;
  text: string;
}

function unitsFromBlocks(post: SocialPostInput, norm: (s: string) => string): ContentUnit[] {
  const title = norm(post.title.trim()).toLowerCase();
  const excerpt = post.excerpt ? norm(post.excerpt.trim()).toLowerCase() : "";
  const out: ContentUnit[] = [];
  let pending: string | null = null;
  let list: string[] = [];
  const push = (text: string) => {
    const low = text.toLowerCase();
    if (text.length < 40 || (excerpt && (excerpt.startsWith(low) || low.startsWith(excerpt)))) return;
    out.push({ heading: pending, text });
    pending = null;
  };
  const flushList = () => {
    if (list.length > 0) push(list.join("\n"));
    list = [];
  };
  for (const b of post.blocks ?? []) {
    const text = norm(b.text.replace(/\s+/g, " ").trim());
    if (!text) continue;
    if (b.type === "heading") {
      flushList();
      if (text.toLowerCase() !== title) pending = text;
      continue;
    }
    if (text.startsWith("• ")) {
      list.push(text);
      continue;
    }
    flushList();
    push(text);
  }
  flushList();
  return out;
}

function flatParagraphs(post: SocialPostInput, norm: (s: string) => string): string[] {
  const text = (post.contentText ?? "").replace(/\r\n?/g, "\n");
  const known = new Set([post.title, ...(post.headings ?? [])].map((s) => norm(s.trim()).toLowerCase()));
  const excerpt = post.excerpt ? norm(post.excerpt.trim()).toLowerCase() : "";
  const out: string[] = [];
  for (const raw of text.split(/\n+/)) {
    const p = norm(raw.replace(/\s+/g, " ").trim());
    if (p.length < 40) continue;
    const low = p.toLowerCase();
    if (known.has(low) || (excerpt && (excerpt.startsWith(low) || low.startsWith(excerpt)))) continue;
    out.push(p);
  }
  return out;
}

/** Hujjat bloklari bo'lsa — sarlavhali xatboshilar; bo'lmasa — eski yassi `contentText` (sarlavhasiz). */
function contentUnitsOf(post: SocialPostInput, norm: (s: string) => string): ContentUnit[] {
  if (post.blocks && post.blocks.length > 0) return unitsFromBlocks(post, norm);
  return flatParagraphs(post, norm).map((text) => ({ heading: null, text }));
}

function paragraphsOf(post: SocialPostInput, norm: (s: string) => string): string[] {
  return contentUnitsOf(post, norm).map((u) => u.text);
}

/** Ro'yxat ("• " qatorlari) qatorma-qator, qolgani gap chegarasida sig'diriladi. */
function fitBlock(text: string, budget: number, counter: Measure): string {
  if (!text.includes("\n")) return fitSentences(text, budget, counter);
  if (counter(text) <= budget) return text;
  let acc = "";
  for (const line of text.split("\n")) {
    const next = acc ? `${acc}\n${line}` : line;
    if (counter(next) > budget) break;
    acc = next;
  }
  return acc;
}

const FOLLOW_PHRASE = "To'liq maqola:";
const BIO_PHRASE = "Havola profil havolasida (bio).";

function composeTail(provider: DistributionProviderId, post: SocialPostInput, o: DistributionOptions, placement: DistributionLinkPlacement, withTags: boolean): { text: string; hashtags: string[]; urlInText: boolean } {
  // Threads: hashtag matnga yozilmaydi (Meta `topic_tag` afzal) — `SocialVariant.topicTag`.
  const hashtags = withTags && provider !== "threads" ? toHashtags(post.tags, o.hashtags.max) : [];
  const link = placement === "text" ? post.url : placement === "bio" ? BIO_PHRASE : "";
  return { text: [hashtags.join(" "), link].filter(Boolean).join("\n\n"), hashtags, urlInText: placement === "text" };
}

function topicTagFor(provider: DistributionProviderId, post: SocialPostInput, o: DistributionOptions): string | null {
  return provider === "threads" && o.hashtags.max > 0 ? toThreadsTopicTag(post.tags) : null;
}

function buildSingle(provider: Exclude<DistributionProviderId, "github">, post: SocialPostInput, o: DistributionOptions, placement: DistributionLinkPlacement): SocialVariant {
  const norm = normalizeUzbekApostrophes;
  const measure: Measure = (s) => measureSocialText(provider, s);
  const limit = SOCIAL_TEXT_LIMITS[provider];
  const target = Math.min(TARGETS[provider][o.length], limit);
  const title = norm(post.title.trim());
  const excerpt = post.excerpt ? norm(post.excerpt.trim()) : "";

  const attempt = (withTags: boolean) => {
    const tail = composeTail(provider, post, o, placement, withTags);
    const tailCost = tail.text ? measure(`\n\n${tail.text}`) : 0;
    const budget = target - tailCost;
    return { tail, budget };
  };
  let { tail, budget } = attempt(true);
  // Sarlavhaga ham joy qolmasa: avval hashtag'lar tashlanadi.
  if (budget < Math.min(measure(title), 24) && tail.hashtags.length > 0) ({ tail, budget } = attempt(false));
  const room = Math.max(0, budget);
  let body = measure(title) <= room ? title : truncateSocialText(title, room, measure);

  const addBlock = (block: string): boolean => {
    if (!block) return true;
    const sep = body ? "\n\n" : "";
    const free = room - measure(`${body}${sep}`);
    if (measure(block) <= free) {
      body = `${body}${sep}${block}`;
      return true;
    }
    const fitted = fitBlock(block, free, measure);
    if (fitted && measure(fitted) >= 40) body = `${body}${sep}${fitted}`;
    return false;
  };

  /** Sarlavha o'z qatorida, xatboshi shu qatordan keyin; xatboshi sig'masa yetim sarlavha qo'shilmaydi. */
  const addUnit = (u: ContentUnit): boolean => {
    if (!u.heading) return addBlock(u.text);
    const sep = body ? "\n\n" : "";
    const head = `${sep}${u.heading}\n`;
    const free = room - measure(`${body}${head}`);
    if (measure(u.text) <= free) {
      body = `${body}${head}${u.text}`;
      return true;
    }
    const fitted = fitBlock(u.text, free, measure);
    if (fitted && measure(fitted) >= 40) body = `${body}${head}${fitted}`;
    return false;
  };

  const fullTitle = measure(title) <= room;
  if (fullTitle) {
    const wantsMore = provider === "x" ? o.length !== "s" : true;
    if (wantsMore) {
      let go = addBlock(excerpt);
      const units = contentUnitsOf(post, norm);
      if (go && o.length !== "s") {
        const headings = (post.headings ?? []).map((h) => norm(h.trim())).filter(Boolean);
        if (o.length === "l" && provider !== "x" && !post.blocks?.length && headings.length >= 2) {
          const lines: string[] = [];
          for (const h of headings.slice(0, 6)) {
            const next = [...lines, `• ${h}`].join("\n");
            if (measure(`${body}\n\n${next}`) > room) break;
            lines.push(`• ${h}`);
          }
          if (lines.length >= 2) body = `${body}\n\n${lines.join("\n")}`;
        }
        const maxParas = o.length === "m" ? 6 : 30;
        for (const u of units.slice(0, maxParas)) {
          go = addUnit(u);
          if (!go) break;
        }
      }
    }
  }
  let text = [body, tail.text].filter(Boolean).join("\n\n");
  if (measure(text) > limit) text = truncateSocialText(text, limit, measure);
  return { text, threadParts: null, linkPlacement: placement, hashtags: tail.hashtags, topicTag: topicTagFor(provider, post, o), urlInText: tail.urlInText && text.includes(post.url) };
}

/**
 * Zanjir (X yoki Threads): provayderning o'lchovi, chegarasi va bo'laklar soni bilan. X: " i/n" <= 5 vazn, ko'pi bilan 8 bo'lak;
 * Threads: " i/n" <= 6 (10/10), ko'pi bilan `THREADS_CHAIN_MAX_PARTS`. Havola `text` bo'lsa oxirgi bo'lakda "To'liq maqola: URL";
 * Threads'da `attachment` bo'lsa oxirgi bo'lakka matnsiz (`link_attachment`, `threadsPublishParts`); hashtag Threads'da yozilmaydi.
 */
function buildThreadChain(provider: "x" | "threads", post: SocialPostInput, o: DistributionOptions, placement: DistributionLinkPlacement): SocialVariant {
  const norm = normalizeUzbekApostrophes;
  const limit = SOCIAL_TEXT_LIMITS[provider];
  const numbering = o.thread?.numbering === true;
  // Raqamlash yoqilgan bo'lsa har bir bo'lakdan " i/n" uchun joy ajratib qo'yiladi.
  const partLimit = limit - (numbering ? (provider === "x" ? 5 : 6) : 0);
  const maxPartsOut = provider === "x" ? 8 : THREADS_CHAIN_MAX_PARTS;
  const measure: Measure = (s) => measureSocialText(provider, s);
  const title = norm(post.title.trim());
  const excerpt = post.excerpt ? norm(post.excerpt.trim()) : "";
  const maxMiddle = o.length === "s" ? 2 : o.length === "m" ? 4 : 6;

  const first = excerpt && measure(`${title}\n\n${excerpt}`) <= partLimit ? `${title}\n\n${excerpt}` : measure(title) <= partLimit ? title : truncateSocialText(title, partLimit, measure);
  const middle: string[] = [];
  if (excerpt && first === title) {
    const fitted = fitSentences(excerpt, partLimit, measure);
    if (fitted && fitted !== title) middle.push(fitted);
  }
  const headings = (post.headings ?? []).map((h) => norm(h.trim())).filter(Boolean);
  if (o.length === "l" && headings.length >= 2) {
    const lines: string[] = [];
    for (const h of headings.slice(0, 6)) {
      if (measure([...lines, `• ${h}`].join("\n")) > partLimit) break;
      lines.push(`• ${h}`);
    }
    if (lines.length >= 2) middle.push(lines.join("\n"));
  }
  for (const para of paragraphsOf(post, norm)) {
    if (middle.length >= maxMiddle) break;
    let acc = "";
    for (const s of splitSentences(para)) {
      const next = acc ? `${acc} ${s}` : s;
      if (measure(next) > partLimit) {
        if (acc) {
          if (middle.length < maxMiddle) middle.push(acc);
          acc = measure(s) <= partLimit ? s : truncateSocialText(s, partLimit, measure);
        } else acc = truncateSocialText(s, partLimit, measure);
        if (middle.length >= maxMiddle) {
          acc = "";
          break;
        }
      } else acc = next;
    }
    if (acc && middle.length < maxMiddle) middle.push(acc);
  }

  const hashtags = provider === "threads" ? [] : toHashtags(post.tags, o.hashtags.max);
  const closing: string[] = [];
  if (placement === "text") closing.push(`${FOLLOW_PHRASE} ${post.url}`);
  if (hashtags.length > 0) closing.push(hashtags.join(" "));
  let last = closing.join("\n\n");
  if (last && measure(last) > partLimit) last = placement === "text" ? `${FOLLOW_PHRASE} ${post.url}` : "";
  if (last && measure(last) > partLimit) last = post.url;
  const parts = [first, ...middle.slice(0, maxMiddle), ...(last ? [last] : [])].slice(0, maxPartsOut);
  const text = parts.join("\n\n---\n\n");
  return { text, threadParts: parts, linkPlacement: placement, hashtags: last.includes("#") ? hashtags : [], topicTag: topicTagFor(provider, post, o), urlInText: placement === "text" && last.includes(post.url) };
}

/**
 * Variant matnini deterministik quradi. Natija provayderning o'z o'lchovida chegaradan oshmaydi (tekshiruv: `social-variants.test.ts`).
 * X va Threads zanjir rejimida matn `---` ajratgichli bo'laklardan iborat (`splitXThread` / `splitThreadsChain` bilan mos).
 */
export function buildSocialVariant(provider: DistributionProviderId, post: SocialPostInput, options: DistributionOptions): SocialVariant {
  if (provider === "github") return { text: "", threadParts: null, linkPlacement: "none", hashtags: [], topicTag: null, urlInText: false };
  const placement = effectiveLinkPlacement(provider, options);
  if ((provider === "x" || provider === "threads") && options.thread?.enabled) return buildThreadChain(provider, post, options, placement);
  return buildSingle(provider, post, options, placement);
}

/**
 * X yuborish bo'laklari (SOF): `parts[0]` — asosiy tvit, qolganlari — ketma-ket javoblar (`reply.in_reply_to_tweet_id`).
 * Zanjir yoqilgan bo'lsa `splitXThread` bo'laklari, aks holda butun matn bitta tvit. Havola joyi `reply` (va havola bor) bo'lsa oxiriga
 * "To'liq maqola: URL" javob tviti qo'shiladi (`link.include=false` yoki `postUrl` bo'sh — qo'shilmaydi). Web ko'rinishi va API runner'i bir xil funksiyadan foydalanadi.
 * Qo'shimcha havola tviti `X_THREAD_MAX_PARTS` sanog'iga KIRADI (preflight umumiy sonni tekshiradi).
 */
export function xPublishParts(text: string, options: DistributionOptions, postUrl: string): { parts: string[]; linkReply: boolean } {
  const base = options.thread?.enabled ? splitXThread(text, { numbering: options.thread.numbering, maxParts: X_THREAD_MAX_PARTS }).parts.map((p) => p.text) : text.trim() ? [text] : [];
  const url = postUrl.trim();
  const linkReply = base.length > 0 && effectiveLinkPlacement("x", options) === "reply" && url !== "";
  return { parts: linkReply ? [...base, `${FOLLOW_PHRASE} ${url}`] : base, linkReply };
}

/** Zanjir bo'laklari sonini tekshirish uchun yordamchi (X). */
export function xThreadPartCount(text: string, numbering: boolean): number {
  return splitXThread(text, { numbering, maxParts: X_THREAD_MAX_PARTS }).count;
}

export interface ThreadsPublishPart {
  text: string;
  /** `link_attachment` URL'i (faqat TEXT post/javobda ishlaydi) yoki `null`. */
  linkAttachment: string | null;
}

/**
 * Threads yuborish bo'laklari (SOF, deterministik): `parts[0]` — asosiy post, qolganlari — ketma-ket javoblar (`reply_to_id`).
 * Web ko'rinishi (preview) va API runner'i AYNAN shu funksiyadan foydalanadi; `text` — muzlatilgan variant matni.
 *
 *  - Bo'laklar: `options.thread.enabled` bo'lsa `splitThreadsChain(text, {numbering})`, aks holda butun matn bitta post.
 *    Matn bo'sh bo'lsa (bo'laklar yo'q) `[]` qaytadi.
 *  - Havola joyi `effectiveLinkPlacement` bo'yicha; `hasMedia` (haqiqatda media bor) bo'lsa `attachment` ham `text` hisoblanadi
 *    (matnda allaqachon URL bor, `link_attachment` qo'shilmaydi).
 *  - `attachment`: OXIRGI bo'lakka `linkAttachment = postUrl` (zanjirda oxirgi TEXT javob; bitta postda — o'sha post, media bo'lmaganda).
 *  - `reply`: oxiriga qo'shimcha javob bo'lagi: matni "To'liq maqola:", `linkAttachment = postUrl`. Bu bo'lak `THREADS_CHAIN_MAX_PARTS`
 *    sanog'iga kirmaydi (preflight uni hisobga olishi kerak).
 *  - `text`/`none`/boshqa joy yoki `link.include = false` yoki `postUrl` bo'sh: `linkAttachment` hammasida `null`.
 */
export function threadsPublishParts(text: string, options: DistributionOptions, postUrl: string, hasMedia: boolean): ThreadsPublishPart[] {
  const texts = options.thread?.enabled ? splitThreadsChain(text, { numbering: options.thread.numbering }).parts.map((p) => p.text) : text.trim() ? [text] : [];
  if (texts.length === 0) return [];
  let placement = effectiveLinkPlacement("threads", options);
  if (hasMedia && placement === "attachment") placement = "text";
  const url = postUrl.trim();
  const parts: ThreadsPublishPart[] = texts.map((t, i) => ({ text: t, linkAttachment: placement === "attachment" && url && i === texts.length - 1 ? url : null }));
  if (placement === "reply" && url) parts.push({ text: FOLLOW_PHRASE, linkAttachment: url });
  return parts;
}
