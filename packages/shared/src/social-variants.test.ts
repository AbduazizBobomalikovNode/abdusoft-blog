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
  INSTAGRAM_HASHTAG_LIMIT,
  mergeDistributionOptions,
  SOCIAL_TEXT_LIMITS,
  toHashtags,
  validateDistributionOptions,
  type SocialPostInput,
} from "./social-variants.js";
import { splitXThread, X_THREAD_MAX_PARTS } from "./x-thread.js";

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
            const split = splitXThread(v.text, { numbering: preset.options.thread.numbering });
            expect(split.anyOver, v.text).toBe(false);
            expect(split.tooMany).toBe(false);
            expect(split.count).toBeLessThanOrEqual(8);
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
  it("per-provider placements and the Instagram hashtag cap", () => {
    const li = defaultDistributionOptions("linkedin");
    expect(validateDistributionOptions("x", { ...li, link: { include: true, placement: "card" } })).toMatch(/card/);
    expect(validateDistributionOptions("linkedin", { ...li, link: { include: true, placement: "attachment" } })).toMatch(/attachment/);
    expect(validateDistributionOptions("threads", { ...li, link: { include: true, placement: "attachment" } })).toBeNull();
    expect(validateDistributionOptions("instagram", { ...li, link: { include: true, placement: "bio" } })).toBeNull();
    expect(validateDistributionOptions("linkedin", { ...li, link: { include: true, placement: "bio" } })).toMatch(/bio/);
    expect(validateDistributionOptions("x", { ...li, link: { include: true, placement: "reply" } })).toMatch(/reply/);
    expect(validateDistributionOptions("instagram", { ...li, link: { include: false, placement: "none" }, hashtags: { max: 6 } })).toMatch(/5/);
    expect(validateDistributionOptions("linkedin", { ...li, thread: { enabled: true, numbering: false } })).toMatch(/X/);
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
