import { describe, expect, it } from "vitest";
import { measureSocialText, type DistributionProviderId } from "./distribution.js";
import {
  buildSocialVariant,
  defaultDistributionOptions,
  DISTRIBUTION_PRESETS,
  DistributionOptionsPatchSchema,
  DistributionOptionsSchema,
  effectiveLinkPlacement,
  findDistributionPreset,
  INSTAGRAM_CAROUSEL_MAX,
  INSTAGRAM_HASHTAG_LIMIT,
  THREADS_CAROUSEL_MAX,
  THREADS_CAROUSEL_MIN,
  mediaToImageChoice,
  mergeDistributionOptions,
  normalizeUzbekApostrophes,
  socialBlocksFromDoc,
  SOCIAL_TEXT_LIMITS,
  threadsPublishParts,
  carouselBounds,
  xPublishParts,
  X_IMAGES_MAX,
  X_IMAGES_MIN,
  toHashtags,
  toThreadsTopicTag,
  validateDistributionOptions,
  type SocialPostInput,
} from "./social-variants.js";
import { splitThreadsChain, splitXThread, THREADS_CHAIN_MAX_PARTS, X_THREAD_MAX_PARTS } from "./x-thread.js";

const URL = "https://blog.example.test/maqola-slug";
const paragraph = (n: number) => `Bu ${n}-xatboshi: Node.js va sun'iy intellekt haqida ancha uzun, batafsil matn. Ikkinchi gap ham bor va u ham yetarlicha uzun. Uchinchi gap esa oxirida keladi!`;
const LONG_CONTENT = Array.from({ length: 12 }, (_, i) => paragraph(i + 1)).join("\n");

const POSTS: Record<string, SocialPostInput> = {
  normal: { title: "Node.js'da oʻzbekcha matn", excerpt: "Qisqa tavsif: g'oya va ma'no.", url: URL, tags: ["node-js", "o'zbek", "ai", "mobil", "iot", "web", "api"], contentText: LONG_CONTENT, headings: ["Kirish", "Asosiy qism", "Xulosa", "Qo'shimcha"] },
  longTitle: { title: "Juda uzun sarlavha ".repeat(40).trim(), excerpt: "Tavsif ".repeat(120).trim(), url: URL, tags: ["a", "b", "c"], contentText: LONG_CONTENT, headings: [] },
  emoji: { title: "🚀 Yangi reliz 🇺🇿 👩‍👩‍👧‍👦 chiqdi", excerpt: "Emoji bilan 🎉🎉🎉 tavsif " + "🔥".repeat(60), url: URL, tags: ["reliz"], contentText: "🎉 ".repeat(200) + "\n" + paragraph(1), headings: ["🚀 Boshlanish", "🎯 Maqsad"] },
  cyrillic: { title: "Ўзбекистон ва ғоя: кирилл ёзувидаги сарлавҳа", excerpt: "Кирилл матн билан қисқа тавсиф. " + "Ўзбек тили ".repeat(40), url: URL, tags: ["Ўзбек", "ғоя"], contentText: Array.from({ length: 8 }, () => "Бу кирилл ёзувидаги узун ҳамда батафсил хатбоши. Иккинчи гап ҳам бор. Учинчи гап эса охирида келади.").join("\n"), headings: ["Кириш", "Хулоса"] },
  noTags: { title: "Teglarsiz maqola", excerpt: "Tavsif bor.", url: URL, tags: [], contentText: LONG_CONTENT, headings: ["A", "B"] },
  noExcerpt: { title: "Tavsifsiz maqola", excerpt: null, url: URL, tags: ["x"], contentText: LONG_CONTENT, headings: [] },
  veryShort: { title: "Q", excerpt: null, url: URL, tags: [], contentText: "Qisqa.", headings: [] },
  empty: { title: "Faqat sarlavha", excerpt: "", url: URL, tags: ["teg"], contentText: "", headings: undefined },
  noContentField: { title: "Maydonsiz", excerpt: "x", url: URL, tags: [] },
};

const PROVIDERS = (Object.keys(DISTRIBUTION_PRESETS) as DistributionProviderId[]).filter((p) => p !== "github");

describe("every preset x sample post stays within the provider limit (own measure)", () => {
  for (const provider of PROVIDERS) {
    for (const preset of DISTRIBUTION_PRESETS[provider]) {
      for (const [name, post] of Object.entries(POSTS)) {
        it(`${provider}/${preset.key} - ${name}`, () => {
          const v = buildSocialVariant(provider, post, preset.options);
          const limit = SOCIAL_TEXT_LIMITS[provider as keyof typeof SOCIAL_TEXT_LIMITS];
          expect(v.text.length).toBeGreaterThan(0);
          if (preset.options.thread?.enabled) {
            // Zanjir: har bir bo'lak alohida chegarada; umumiy matn `---` bilan yig'ilgan.
            const numbering = preset.options.thread.numbering;
            const split = provider === "threads" ? splitThreadsChain(v.text, { numbering }) : splitXThread(v.text, { numbering });
            expect(split.anyOver, v.text).toBe(false);
            expect(split.tooMany).toBe(false);
            expect(split.count).toBeLessThanOrEqual(provider === "threads" ? THREADS_CHAIN_MAX_PARTS : 8);
            expect(split.count).toBeLessThanOrEqual(X_THREAD_MAX_PARTS);
            expect(v.threadParts).not.toBeNull();
          } else {
            expect(measureSocialText(provider, v.text), v.text).toBeLessThanOrEqual(limit);
          }
          // Instagram: hech qachon havola iborasi yoki URL yo'q; hashtag <= 5.
          if (provider === "instagram") {
            expect(v.text).not.toContain("http");
            expect(v.text).not.toMatch(/bio/i);
            expect((v.text.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length).toBeLessThanOrEqual(INSTAGRAM_HASHTAG_LIMIT);
          }
        });
      }
    }
  }
});

describe("link placement and hashtags follow the options", () => {
  const post = POSTS.normal!;
  const build = (p: DistributionProviderId, key: string) => buildSocialVariant(p, post, findDistributionPreset(p, key)!.options);

  it("LinkedIn: card keeps the URL out of the text; text presets include it; full-text has 3 hashtags and ~2800 chars", () => {
    expect(build("linkedin", "short-card").text).not.toContain(URL);
    expect(build("linkedin", "medium-text").text).toContain(URL);
    const full = build("linkedin", "full-text");
    expect(full.text.endsWith(URL)).toBe(true);
    expect(full.hashtags).toHaveLength(3);
    expect(measureSocialText("linkedin", full.text)).toBeGreaterThan(1500);
    expect(measureSocialText("linkedin", full.text)).toBeLessThanOrEqual(2800 + 200);
    expect(measureSocialText("linkedin", build("linkedin", "medium-text").text)).toBeLessThanOrEqual(1200 + 100);
  });
  it("X: short = title + link; no-link has no URL; thread puts the link in the last part", () => {
    const short = build("x", "short").text;
    expect(short).toContain(URL);
    expect(short).toContain("Node.js");
    expect(build("x", "no-link").text).not.toContain(URL);
    const thread = build("x", "thread");
    expect(thread.threadParts!.length).toBeGreaterThanOrEqual(5);
    expect(thread.threadParts!.length).toBeLessThanOrEqual(8);
    expect(thread.threadParts!.slice(0, -1).some((p) => p.includes(URL))).toBe(false);
    expect(thread.threadParts![thread.threadParts!.length - 1]).toContain(URL);
  });
  it("Threads: attachment keeps the URL out of the text; an image forces it into the text", () => {
    expect(build("threads", "short-link").text).not.toContain(URL);
    expect(build("threads", "long").text).not.toContain(URL);
    expect(build("threads", "medium-image").text).toContain(URL);
    const o = { ...findDistributionPreset("threads", "short-link")!.options, media: { kind: "image", source: "auto" } as const };
    expect(effectiveLinkPlacement("threads", o)).toBe("text");
    expect(buildSocialVariant("threads", post, o).text).toContain(URL);
  });
  it("Instagram: the bio phrase appears only when placement 'bio' is chosen", () => {
    const base = findDistributionPreset("instagram", "medium")!.options;
    expect(buildSocialVariant("instagram", post, base).text).not.toMatch(/bio/);
    const bio = buildSocialVariant("instagram", post, { ...base, link: { include: true, placement: "bio" } });
    expect(bio.text).toMatch(/bio/);
    expect(bio.text).not.toContain("http");
  });
  it("lengths grow s <= m <= l for a rich post", () => {
    for (const p of ["linkedin", "instagram", "threads"] as const) {
      const base = defaultDistributionOptions(p);
      const len = (l: "s" | "m" | "l") => measureSocialText(p, buildSocialVariant(p, post, { ...base, length: l }).text);
      expect(len("s")).toBeLessThanOrEqual(len("m"));
      expect(len("m")).toBeLessThanOrEqual(len("l"));
    }
  });
  it("is deterministic", () => {
    const o = findDistributionPreset("linkedin", "full-text")!.options;
    expect(buildSocialVariant("linkedin", post, o)).toEqual(buildSocialVariant("linkedin", post, o));
  });
  it("hashtags.max 0 yields no hashtags and github builds nothing", () => {
    const o = { ...defaultDistributionOptions("linkedin"), hashtags: { max: 0 } };
    expect(buildSocialVariant("linkedin", post, o).text).not.toContain("#");
    expect(buildSocialVariant("github", post, defaultDistributionOptions("github")).text).toBe("");
    expect(toHashtags(["a", "A", "node-js"], 5)).toEqual(["#A", "#NodeJs"]);
  });
});

describe("options schema and rules", () => {
  it("every preset and default is a valid options object and passes provider rules", () => {
    for (const provider of PROVIDERS) {
      expect(DistributionOptionsSchema.safeParse(defaultDistributionOptions(provider)).success).toBe(true);
      expect(validateDistributionOptions(provider, defaultDistributionOptions(provider))).toBeNull();
      for (const preset of DISTRIBUTION_PRESETS[provider]) {
        expect(DistributionOptionsSchema.safeParse(preset.options).success, preset.key).toBe(true);
        expect(validateDistributionOptions(provider, preset.options), `${provider}/${preset.key}`).toBeNull();
      }
    }
    expect(DISTRIBUTION_PRESETS.github).toEqual([]);
  });
  it("the full media schema is accepted (phase 2 only lifts the API gate)", () => {
    const o = { ...defaultDistributionOptions("instagram"), media: { kind: "images", source: "content", items: [{ url: "https://x.test/a.jpg", kind: "content" }], layout: "carousel" } };
    expect(DistributionOptionsSchema.safeParse(o).success).toBe(true);
    expect(DistributionOptionsPatchSchema.safeParse({ media: { kind: "video" } }).success).toBe(true);
    expect(DistributionOptionsPatchSchema.safeParse({ bogus: 1 }).success).toBe(false);
    expect(DistributionOptionsPatchSchema.safeParse({ hashtags: { max: 31 } }).success).toBe(false);
  });
  it("Instagram presets include carousel (images/carousel/auto) and reel (video/auto) with valid options", () => {
    const keys = DISTRIBUTION_PRESETS.instagram.map((p) => p.key);
    expect(keys).toEqual(["short", "medium", "full", "carousel", "reel"]);
    expect(findDistributionPreset("instagram", "carousel")?.options.media).toEqual({ kind: "images", source: "auto", layout: "carousel" });
    expect(findDistributionPreset("instagram", "reel")?.options.media).toEqual({ kind: "video", source: "auto" });
    expect(DISTRIBUTION_PRESETS.linkedin.some((p) => p.options.media.kind === "images" || p.options.media.kind === "video")).toBe(false);
    expect(mediaToImageChoice({ kind: "images", source: "cover", layout: "carousel" })).toBe("auto");
    expect(mediaToImageChoice({ kind: "video", source: "og" })).toBe("auto");
  });
  it("media validation: carousel needs layout carousel and 2..20 distinct image items; video takes 0 or 1 video item", () => {
    const base = defaultDistributionOptions("instagram");
    const img = (n: number) => ({ url: `https://x.test/${n}.jpg`, kind: "content" as const });
    const withMedia = (media: DistributionOptionsInput) => ({ ...base, media });
    type DistributionOptionsInput = (typeof base)["media"];
    const carousel = (items?: DistributionOptionsInput["items"]): DistributionOptionsInput => ({ kind: "images", source: "auto", layout: "carousel", ...(items ? { items } : {}) });
    expect(validateDistributionOptions("instagram", withMedia(carousel()))).toBeNull();
    expect(validateDistributionOptions("instagram", withMedia(carousel([img(1), img(2)])))).toBeNull();
    expect(validateDistributionOptions("instagram", withMedia(carousel(Array.from({ length: INSTAGRAM_CAROUSEL_MAX }, (_, i) => img(i)))))).toBeNull();
    expect(validateDistributionOptions("instagram", withMedia(carousel([img(1)])))).toMatch(/2/);
    expect(validateDistributionOptions("instagram", withMedia(carousel(Array.from({ length: INSTAGRAM_CAROUSEL_MAX + 1 }, (_, i) => img(i)))))).toMatch(/20/);
    expect(validateDistributionOptions("instagram", withMedia(carousel([img(1), img(1)])))).toMatch(/ikki marta/);
    expect(validateDistributionOptions("instagram", withMedia(carousel([img(1), { url: "https://x.test/v.mp4", kind: "video" }])))).toMatch(/video/i);
    expect(validateDistributionOptions("instagram", withMedia({ kind: "images", source: "auto" }))).toMatch(/carousel/);
    expect(validateDistributionOptions("instagram", withMedia({ kind: "images", source: "auto", layout: "single" }))).toMatch(/carousel/);
    expect(validateDistributionOptions("instagram", withMedia({ kind: "image", source: "auto", layout: "carousel" }))).toMatch(/images/);
    expect(validateDistributionOptions("instagram", withMedia({ kind: "video", source: "auto" }))).toBeNull();
    expect(validateDistributionOptions("instagram", withMedia({ kind: "video", source: "auto", items: [{ url: "https://x.test/v.mp4", kind: "video" }] }))).toBeNull();
    expect(validateDistributionOptions("instagram", withMedia({ kind: "video", source: "auto", items: [{ url: "https://x.test/v.mp4", kind: "video" }, { url: "https://x.test/w.mp4", kind: "video" }] }))).toMatch(/1 ta/);
    expect(validateDistributionOptions("instagram", withMedia({ kind: "video", source: "auto", items: [img(1)] }))).toMatch(/1 ta/);
    expect(validateDistributionOptions("instagram", withMedia({ kind: "video", source: "auto", layout: "carousel" }))).toMatch(/single/);
    expect(validateDistributionOptions("instagram", withMedia({ kind: "none", source: "auto", items: [{ url: "https://x.test/v.mp4", kind: "video" }] }))).toMatch(/video/);
  });
  it("merge: changing media.kind drops items/layout inherited from the old kind", () => {
    const base = { ...defaultDistributionOptions("instagram"), media: { kind: "images" as const, source: "auto" as const, layout: "carousel" as const, items: [{ url: "https://x.test/1.jpg", kind: "content" as const }, { url: "https://x.test/2.jpg", kind: "content" as const }] } };
    expect(mergeDistributionOptions(base, { media: { kind: "video" } }).media).toEqual({ kind: "video", source: "auto" });
    expect(mergeDistributionOptions(base, { media: { kind: "image" } }).media).toEqual({ kind: "image", source: "auto" });
    expect(mergeDistributionOptions(base, { media: { source: "cover" } }).media).toEqual({ ...base.media, source: "cover" });
    expect(mergeDistributionOptions(defaultDistributionOptions("instagram"), { media: { kind: "images", layout: "carousel" } }).media).toEqual({ kind: "images", source: "auto", layout: "carousel" });
  });
  it("per-provider placements and the Instagram hashtag cap", () => {
    const li = defaultDistributionOptions("linkedin");
    expect(validateDistributionOptions("x", { ...li, link: { include: true, placement: "card" } })).toMatch(/card/);
    expect(validateDistributionOptions("linkedin", { ...li, link: { include: true, placement: "attachment" } })).toMatch(/attachment/);
    expect(validateDistributionOptions("threads", { ...li, link: { include: true, placement: "attachment" } })).toBeNull();
    expect(validateDistributionOptions("instagram", { ...li, link: { include: true, placement: "bio" } })).toBeNull();
    expect(validateDistributionOptions("linkedin", { ...li, link: { include: true, placement: "bio" } })).toMatch(/bio/);
    expect(validateDistributionOptions("x", { ...li, link: { include: true, placement: "reply" } })).toBeNull();
    expect(validateDistributionOptions("x", { ...li, link: { include: true, placement: "attachment" } })).toMatch(/attachment/);
    expect(validateDistributionOptions("instagram", { ...li, link: { include: false, placement: "none" }, hashtags: { max: 6 } })).toMatch(/5/);
    expect(validateDistributionOptions("linkedin", { ...li, thread: { enabled: true, numbering: false } })).toMatch(/X/);
    expect(validateDistributionOptions("instagram", { ...li, link: { include: false, placement: "none" }, thread: { enabled: false, numbering: true } })).toMatch(/X/);
    expect(validateDistributionOptions("threads", { ...li, link: { include: true, placement: "reply" }, thread: { enabled: true, numbering: true } })).toBeNull();
    expect(validateDistributionOptions("x", { ...li, link: { include: true, placement: "text" }, thread: { enabled: true, numbering: true } })).toBeNull();
    expect(validateDistributionOptions("github", li)).not.toBeNull();
  });
  it("merge: patch overrides leaf fields only", () => {
    const base = defaultDistributionOptions("x");
    const m = mergeDistributionOptions(base, { link: { include: false }, thread: { enabled: true } });
    expect(m.link).toEqual({ include: false, placement: "text" });
    expect(m.thread).toEqual({ enabled: true, numbering: false });
    expect(m.media).toEqual(base.media);
    expect(mergeDistributionOptions(base, null)).toBe(base);
  });
});

describe("socialBlocksFromDoc and block-based variants", () => {
  const t = (text: string) => ({ type: "text", text });
  const p = (text: string) => ({ type: "paragraph", content: [t(text)] });
  const h = (level: number, text: string) => ({ type: "heading", attrs: { level }, content: [t(text)] });
  const sentence = (n: number, k: number) => `Bu ${n}-xatboshining ${k}-gapi: Node.js haqida yetarlicha uzun va batafsil matn keladi.`;
  const para = (n: number) => [1, 2, 3].map((k) => sentence(n, k)).join(" ");
  const DOC = {
    type: "doc",
    content: [
      h(2, "Birinchi bo'lim sarlavhasi"),
      p(para(1)),
      p(para(2)),
      h(3, "Ikkinchi bo'lim ichida yurish kerak"),
      p(para(3)),
      { type: "bulletList", content: [{ type: "listItem", content: [p("Birinchi band: tez va oson usul")] }, { type: "listItem", content: [p("Ikkinchi band: ishonchli va xavfsiz")] }] },
      { type: "codeBlock", attrs: { language: "ts" }, content: [t("const SECRET_CODE = 42; // kod ko'rinmasligi kerak")] },
      { type: "horizontalRule" },
      { type: "blockquote", content: [p("ℹ️ Muhim eslatma: sitata ham xatboshi sifatida olinadi va uzunligi yetarli.")] },
      h(2, "Uchinchi bo'lim"),
      p(para(4)),
    ],
  };
  const blocks = socialBlocksFromDoc(DOC);
  const post: SocialPostInput = { title: "Hujjatli maqola", excerpt: "Qisqa tavsif.", url: URL, tags: ["ai"], contentText: "eski yassi matn ".repeat(30), headings: ["Eski sarlavha"], blocks };
  const opts = (provider: DistributionProviderId, length: "s" | "m" | "l") => ({ ...defaultDistributionOptions(provider), length, link: { include: false, placement: "none" as const } });

  it("extracts headings and paragraphs, prefixes list items, skips code and rules", () => {
    expect(blocks.filter((b) => b.type === "heading").map((b) => [b.level, b.text])).toEqual([[2, "Birinchi bo'lim sarlavhasi"], [3, "Ikkinchi bo'lim ichida yurish kerak"], [2, "Uchinchi bo'lim"]]);
    expect(blocks.some((b) => b.text.includes("SECRET_CODE"))).toBe(false);
    expect(blocks.filter((b) => b.text.startsWith("• ")).map((b) => b.text)).toEqual(["• Birinchi band: tez va oson usul", "• Ikkinchi band: ishonchli va xavfsiz"]);
    expect(blocks.find((b) => b.text.startsWith("ℹ️"))?.type).toBe("paragraph");
    expect(socialBlocksFromDoc(null)).toEqual([]);
  });

  it("every provider and length: headings on their own line, real paragraphs separated by blank lines, code skipped, limit respected", () => {
    for (const provider of ["instagram", "linkedin", "threads"] as const) {
      for (const length of ["s", "m", "l"] as const) {
        const { text } = buildSocialVariant(provider, post, opts(provider, length));
        expect(measureSocialText(provider, text)).toBeLessThanOrEqual(SOCIAL_TEXT_LIMITS[provider]);
        expect(text).not.toContain("SECRET_CODE");
        expect(text).not.toContain("eski yassi");
        for (const hd of ["Birinchi boʻlim sarlavhasi", "Ikkinchi boʻlim ichida yurish kerak", "Uchinchi boʻlim"]) {
          const idx = text.indexOf(hd);
          if (idx >= 0) {
            expect(idx === 0 || text[idx - 1] === "\n").toBe(true);
            expect(text[idx + hd.length]).toBe("\n");
          }
        }
      }
    }
    const full = buildSocialVariant("instagram", post, opts("instagram", "l")).text;
    expect(full).toContain(`Birinchi boʻlim sarlavhasi\n${normalizeUzbekApostrophes(para(1))}\n\n${normalizeUzbekApostrophes(para(2))}\n\n`);
    expect(full).toContain("Ikkinchi boʻlim ichida yurish kerak\n");
    expect(full).toContain("• Birinchi band: tez va oson usul\n• Ikkinchi band: ishonchli va xavfsiz");
  });

  it("drops a heading whose first paragraph does not fit", () => {
    const tight: SocialPostInput = { ...post, excerpt: null, blocks: [{ type: "heading", level: 2, text: "Yetim sarlavha" }, { type: "paragraph", text: para(1).repeat(20) }] };
    const { text } = buildSocialVariant("threads", tight, { ...opts("threads", "s"), length: "m" });
    expect(measureSocialText("threads", text)).toBeLessThanOrEqual(500);
    const withHeading = text.includes("Yetim sarlavha");
    if (withHeading) expect(text).toMatch(/Yetim sarlavha\n\S/);
  });

  it("Cyrillic and emoji documents fit the limit", () => {
    const cyr = { type: "doc", content: [h(2, "Кириш қисми"), p("Бу кирилл ёзувидаги узун ҳамда батафсил хатбоши. Иккинчи гап ҳам бор. Учинчи гап эса охирида келади."), p("Иккинчи хатбоши: " + "Ўзбек тили ".repeat(30)), p("🎉 Эмоджи билан хатбоши " + "🔥".repeat(80))] };
    const cyrPost: SocialPostInput = { title: "Кирилл сарлавҳа 🚀", excerpt: null, url: URL, tags: ["Ўзбек"], blocks: socialBlocksFromDoc(cyr) };
    for (const provider of ["instagram", "linkedin", "threads"] as const) {
      for (const length of ["s", "m", "l"] as const) {
        const { text } = buildSocialVariant(provider, cyrPost, opts(provider, length));
        expect(measureSocialText(provider, text)).toBeLessThanOrEqual(SOCIAL_TEXT_LIMITS[provider]);
      }
    }
    expect(buildSocialVariant("instagram", cyrPost, opts("instagram", "l")).text).toContain("Кириш қисми\nБу кирилл");
  });

  it("without blocks it falls back to the flat contentText", () => {
    const { text } = buildSocialVariant("instagram", { ...post, blocks: undefined }, opts("instagram", "m"));
    expect(text).toContain("eski yassi");
  });
});

describe("Threads: presets, placements, topic tag and media rules", () => {
  const post = POSTS.normal!;
  const threadsOptions = (key: string) => findDistributionPreset("threads", key)!.options;

  it("presets: carousel, video and chain exist with the planned options", () => {
    expect(DISTRIBUTION_PRESETS.threads.map((p) => p.key)).toEqual(["short-link", "medium-image", "long", "carousel", "video", "chain"]);
    expect(threadsOptions("carousel")).toMatchObject({ link: { include: true, placement: "reply" }, media: { kind: "images", layout: "carousel" } });
    expect(threadsOptions("video")).toMatchObject({ link: { include: true, placement: "reply" }, media: { kind: "video" } });
    expect(threadsOptions("chain")).toMatchObject({ length: "l", link: { include: true, placement: "attachment" }, thread: { enabled: true, numbering: false } });
  });
  it("every Threads preset x sample post: every part <= 500 units and no hashtags in the text", () => {
    for (const preset of DISTRIBUTION_PRESETS.threads) {
      for (const [name, p] of Object.entries(POSTS)) {
        const v = buildSocialVariant("threads", p, preset.options);
        const parts = v.threadParts ?? [v.text];
        for (const part of parts) expect(measureSocialText("threads", part), `${preset.key}/${name}`).toBeLessThanOrEqual(500);
        expect(v.hashtags).toEqual([]);
        expect(v.text).not.toMatch(/(^|\s)#[\p{L}\p{N}]/u);
      }
    }
  });
  it("chain preset: several parts, link is NOT in the text (goes to link_attachment on the last part)", () => {
    const v = buildSocialVariant("threads", post, threadsOptions("chain"));
    expect(v.threadParts!.length).toBeGreaterThanOrEqual(3);
    expect(v.threadParts!.length).toBeLessThanOrEqual(THREADS_CHAIN_MAX_PARTS);
    expect(v.text).not.toContain(URL);
    expect(v.linkPlacement).toBe("attachment");
    expect(v.urlInText).toBe(false);
  });
  it("chain with text placement puts the link in the last part", () => {
    const v = buildSocialVariant("threads", post, { ...threadsOptions("chain"), link: { include: true, placement: "text" } });
    expect(v.threadParts![v.threadParts!.length - 1]).toContain(URL);
    expect(v.threadParts!.slice(0, -1).some((p) => p.includes(URL))).toBe(false);
  });
  it("effectiveLinkPlacement: media + attachment -> text; reply stays reply; chain without media keeps attachment", () => {
    const short = threadsOptions("short-link");
    expect(effectiveLinkPlacement("threads", short)).toBe("attachment");
    expect(effectiveLinkPlacement("threads", { ...short, media: { kind: "image", source: "auto" } })).toBe("text");
    expect(effectiveLinkPlacement("threads", { ...short, media: { kind: "video", source: "auto" } })).toBe("text");
    expect(effectiveLinkPlacement("threads", threadsOptions("carousel"))).toBe("reply");
    expect(effectiveLinkPlacement("threads", threadsOptions("video"))).toBe("reply");
    expect(effectiveLinkPlacement("threads", threadsOptions("chain"))).toBe("attachment");
    expect(effectiveLinkPlacement("threads", { ...threadsOptions("carousel"), link: { include: false, placement: "reply" } })).toBe("none");
  });
  it("reply placement: URL is not in the main text", () => {
    const v = buildSocialVariant("threads", post, threadsOptions("carousel"));
    expect(v.text).not.toContain(URL);
    expect(v.linkPlacement).toBe("reply");
  });
  it("reply placement is allowed on Threads only", () => {
    const li = defaultDistributionOptions("linkedin");
    expect(validateDistributionOptions("threads", { ...li, link: { include: true, placement: "reply" } })).toBeNull();
    expect(validateDistributionOptions("instagram", { ...li, link: { include: true, placement: "reply" } })).toMatch(/reply/);
    expect(validateDistributionOptions("linkedin", { ...li, link: { include: true, placement: "reply" } })).toMatch(/reply/);
  });

  it("toThreadsTopicTag: first tag, strips #, removes . and &, trims, <= 50 chars, null when empty", () => {
    expect(toThreadsTopicTag(["node-js", "ai"])).toBe("node-js");
    expect(toThreadsTopicTag(["#Node.js & Co"])).toBe("Nodejs Co");
    expect(toThreadsTopicTag(["  ##AI  "])).toBe("AI");
    expect(toThreadsTopicTag(["x".repeat(80)])).toBe("x".repeat(50));
    expect(Array.from(toThreadsTopicTag(["😀".repeat(60)])!)).toHaveLength(50);
    expect(toThreadsTopicTag([])).toBeNull();
    expect(toThreadsTopicTag(["."])).toBeNull();
    expect(toThreadsTopicTag(["#&."])).toBeNull();
    expect(toThreadsTopicTag(["", "second"])).toBeNull();
  });
  it("topicTag follows hashtags.max > 0 (any positive value counts as enabled) and only for Threads", () => {
    const base = threadsOptions("short-link");
    expect(buildSocialVariant("threads", post, { ...base, hashtags: { max: 0 } }).topicTag).toBeNull();
    expect(buildSocialVariant("threads", post, { ...base, hashtags: { max: 1 } }).topicTag).toBe("node-js");
    expect(buildSocialVariant("threads", post, { ...base, hashtags: { max: 5 } }).topicTag).toBe("node-js");
    expect(buildSocialVariant("threads", POSTS.noTags!, { ...base, hashtags: { max: 1 } }).topicTag).toBeNull();
    expect(buildSocialVariant("x", post, defaultDistributionOptions("x")).topicTag).toBeNull();
    expect(buildSocialVariant("instagram", post, defaultDistributionOptions("instagram")).topicTag).toBeNull();
    expect(buildSocialVariant("threads", post, { ...base, hashtags: { max: 5 } }).text).not.toContain("#");
  });

  it("media validation: Threads carousel 2..20, video items still rejected, video/images allowed", () => {
    const base = defaultDistributionOptions("threads");
    const img = (n: number) => ({ url: `https://x.test/${n}.jpg`, kind: "content" as const });
    const carousel = (items: { url: string; kind: "content" | "video" }[]) => ({ ...base, media: { kind: "images" as const, source: "auto" as const, layout: "carousel" as const, items } });
    expect(THREADS_CAROUSEL_MIN).toBe(2);
    expect(THREADS_CAROUSEL_MAX).toBe(20);
    expect(validateDistributionOptions("threads", { ...base, media: { kind: "images", source: "auto", layout: "carousel" } })).toBeNull();
    expect(validateDistributionOptions("threads", carousel([img(1), img(2)]))).toBeNull();
    expect(validateDistributionOptions("threads", carousel(Array.from({ length: 20 }, (_, i) => img(i))))).toBeNull();
    expect(validateDistributionOptions("threads", carousel([img(1)]))).toMatch(/2/);
    expect(validateDistributionOptions("threads", carousel(Array.from({ length: 21 }, (_, i) => img(i))))).toMatch(/20/);
    expect(validateDistributionOptions("threads", carousel([img(1), { url: "https://x.test/v.mp4", kind: "video" }]))).toMatch(/video/i);
    expect(validateDistributionOptions("threads", { ...base, media: { kind: "video", source: "auto" } })).toBeNull();
  });

  describe("threadsPublishParts", () => {
    const o = (key: string) => threadsOptions(key);
    it("plain post: one part, no link attachment (placement text)", () => {
      const r = threadsPublishParts("Salom", { ...o("medium-image") }, URL, false);
      expect(r).toEqual([{ text: "Salom", linkAttachment: null }]);
    });
    it("attachment placement without media: link_attachment on the single post", () => {
      expect(threadsPublishParts("Salom", o("short-link"), URL, false)).toEqual([{ text: "Salom", linkAttachment: URL }]);
    });
    it("attachment placement with real media downgrades to text: no attachment", () => {
      expect(threadsPublishParts("Salom", o("short-link"), URL, true)).toEqual([{ text: "Salom", linkAttachment: null }]);
      const withImage = { ...o("short-link"), media: { kind: "image", source: "auto" } as const };
      expect(threadsPublishParts("Salom", withImage, URL, false)).toEqual([{ text: "Salom", linkAttachment: null }]);
    });
    it("reply placement: extra reply part with the fixed phrase and link_attachment", () => {
      expect(threadsPublishParts("Karusel matni", o("carousel"), URL, true)).toEqual([
        { text: "Karusel matni", linkAttachment: null },
        { text: "To'liq maqola:", linkAttachment: URL },
      ]);
      expect(threadsPublishParts("Video matni", o("video"), URL, true).map((p) => p.linkAttachment)).toEqual([null, URL]);
    });
    it("chain with attachment: link_attachment only on the last part", () => {
      const r = threadsPublishParts("Bir\n---\nIkki\n---\nUch", o("chain"), URL, false);
      expect(r.map((p) => p.text)).toEqual(["Bir", "Ikki", "Uch"]);
      expect(r.map((p) => p.linkAttachment)).toEqual([null, null, URL]);
    });
    it("chain with numbering, and chain + reply placement appends the reply part after the chain", () => {
      const n = { ...o("chain"), thread: { enabled: true, numbering: true } };
      expect(threadsPublishParts("A\n---\nB", n, URL, false).map((p) => p.text)).toEqual(["A 1/2", "B 2/2"]);
      const r = threadsPublishParts("A\n---\nB", { ...o("chain"), link: { include: true, placement: "reply" } }, URL, false);
      expect(r.map((p) => p.text)).toEqual(["A", "B", "To'liq maqola:"]);
      expect(r.map((p) => p.linkAttachment)).toEqual([null, null, URL]);
    });
    it("no link, empty url or empty text", () => {
      expect(threadsPublishParts("A", { ...o("short-link"), link: { include: false, placement: "attachment" } }, URL, false)).toEqual([{ text: "A", linkAttachment: null }]);
      expect(threadsPublishParts("A", o("carousel"), "", true)).toEqual([{ text: "A", linkAttachment: null }]);
      expect(threadsPublishParts("  ", o("carousel"), URL, true)).toEqual([]);
    });
    it("without thread mode a --- line is not a separator (one post)", () => {
      expect(threadsPublishParts("A\n---\nB", o("medium-image"), URL, false)).toHaveLength(1);
    });
    it("round-trips the built chain variant: parts equal threadParts, attachment on the last", () => {
      const v = buildSocialVariant("threads", post, o("chain"));
      const r = threadsPublishParts(v.text, o("chain"), URL, false);
      expect(r.map((p) => p.text)).toEqual(v.threadParts);
      expect(r[r.length - 1]!.linkAttachment).toBe(URL);
    });
  });
});

describe("X: media rules and the reply link", () => {
  const x = defaultDistributionOptions("x");
  const carousel = { kind: "images" as const, source: "auto" as const, layout: "carousel" as const };

  it("image count bounds are 2..4 for X (Instagram/Threads unchanged)", () => {
    expect(carouselBounds("x")).toEqual({ min: X_IMAGES_MIN, max: X_IMAGES_MAX, autoMax: X_IMAGES_MAX });
    expect([X_IMAGES_MIN, X_IMAGES_MAX]).toEqual([2, 4]);
    expect(carouselBounds("instagram").max).toBe(INSTAGRAM_CAROUSEL_MAX);
    const items = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `https://a.test/${i}.jpg`, kind: "content" as const }));
    expect(validateDistributionOptions("x", { ...x, media: { ...carousel, items: items(4) } })).toBeNull();
    expect(validateDistributionOptions("x", { ...x, media: { ...carousel, items: items(5) } })).toMatch(/2–4/);
    expect(validateDistributionOptions("x", { ...x, media: { ...carousel, items: items(1) } })).toMatch(/2–4/);
    expect(validateDistributionOptions("x", { ...x, media: { kind: "video", source: "auto" } })).toBeNull();
  });

  it("X presets: images / video are media-only, linkless (cheap), no thread", () => {
    for (const key of ["images", "video"]) {
      const preset = findDistributionPreset("x", key)!;
      expect(preset.options.link).toEqual({ include: false, placement: "none" });
      expect(preset.options.thread?.enabled).toBe(false);
      expect(validateDistributionOptions("x", preset.options)).toBeNull();
    }
    expect(findDistributionPreset("x", "images")!.options.media).toMatchObject({ kind: "images", layout: "carousel" });
    expect(findDistributionPreset("x", "video")!.options.media.kind).toBe("video");
  });

  it("reply placement: the text has NO url; xPublishParts appends one reply tweet with the url (single post or chain)", () => {
    const opts = { ...x, link: { include: true, placement: "reply" as const } };
    const v = buildSocialVariant("x", POSTS.normal!, opts);
    expect(v.text).not.toContain(URL);
    expect(v.urlInText).toBe(false);
    const single = xPublishParts(v.text, opts, URL);
    expect(single.linkReply).toBe(true);
    expect(single.parts).toEqual([v.text, `To'liq maqola: ${URL}`]);
    const chain = { ...opts, thread: { enabled: true, numbering: false } };
    const cv = buildSocialVariant("x", POSTS.normal!, chain);
    const parts = xPublishParts(cv.text, chain, URL);
    expect(parts.parts).toHaveLength(cv.threadParts!.length + 1);
    expect(parts.parts.at(-1)).toBe(`To'liq maqola: ${URL}`);
    expect(parts.parts.slice(0, -1).every((t) => !t.includes(URL))).toBe(true);
  });

  it("no reply tweet for text/none placements, include=false, an empty text or an empty url", () => {
    expect(xPublishParts("Salom", x, URL)).toEqual({ parts: ["Salom"], linkReply: false });
    expect(xPublishParts("Salom", { ...x, link: { include: false, placement: "reply" } }, URL).linkReply).toBe(false);
    expect(xPublishParts("Salom", { ...x, link: { include: true, placement: "reply" } }, " ").linkReply).toBe(false);
    expect(xPublishParts("  ", { ...x, link: { include: true, placement: "reply" } }, URL)).toEqual({ parts: [], linkReply: false });
    expect(xPublishParts("A\n---\nB", { ...x, thread: { enabled: true, numbering: false } }, URL).parts).toEqual(["A", "B"]);
  });
});
