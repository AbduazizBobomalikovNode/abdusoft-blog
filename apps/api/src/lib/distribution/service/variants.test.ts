import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { buildSocialVariant, findDistributionPreset, DISTRIBUTION_PRESETS, measureSocialText } from "@blog/shared";
import { migrateTestDb } from "../../../test/migrate-test-db.js";

vi.hoisted(() => {
  process.env.DISTRIBUTION_ENABLED = "true";
  process.env.API_ORIGIN = "https://api.example.test";
  process.env.WEB_ORIGIN = "https://blog.example.test";
});

let presets: typeof import("./presets.js");
let prepare: typeof import("./prepare.js");
let plans: typeof import("./plans.js");
let actions: typeof import("./actions.js");
let versions: typeof import("./versions.js");
let runner: typeof import("./runner.js");
let env: typeof import("./env.js");
let fx: typeof import("./fixtures.js");
let sup: typeof import("./test-support.js");
let life: typeof import("../../posts/lifecycle.js");
let postSource: typeof import("./post-source.js");
let db: typeof import("../../../db/index.js").db;
let s: typeof import("../../../db/schema.js");
let mock: ReturnType<typeof import("./test-support.js").createPlatformMock>;
const NOW = new Date("2026-11-26T10:00:00Z");
const A = () => fx.ADMIN_ACTOR;
const CONTENT = Array.from({ length: 6 }, (_, i) => `Bu ${i + 1}-xatboshi: maqola matni haqida ancha uzun va batafsil gap. Ikkinchi gap ham shu yerda. Uchinchi gap oxirida keladi!`).join("\n");

beforeAll(async () => {
  await migrateTestDb();
  presets = await import("./presets.js");
  prepare = await import("./prepare.js");
  plans = await import("./plans.js");
  actions = await import("./actions.js");
  versions = await import("./versions.js");
  runner = await import("./runner.js");
  env = await import("./env.js");
  fx = await import("./fixtures.js");
  sup = await import("./test-support.js");
  life = await import("../../posts/lifecycle.js");
  postSource = await import("./post-source.js");
  ({ db } = await import("../../../db/index.js"));
  s = await import("../../../db/schema.js");
  mock = sup.createPlatformMock();
  env.setDistributionFetch(mock.fetch);
  env.setDistributionClock(() => NOW);
  env.setDistributionSleep(async () => undefined);
  const images = await import("./images.js");
  images.setSocialImageLoader((url) => sup.fakePreparedImage(url));
});
afterAll(() => {
  env.setDistributionFetch(null);
  env.setDistributionClock(null);
});
beforeEach(async () => {
  mock.reset();
  await fx.clearAll();
});

const post = (over: Partial<typeof import("../../../db/schema.js").posts.$inferInsert> = {}) => fx.insertPost({ contentText: CONTENT, toc: [{ id: "a", text: "Kirish", level: 2 }, { id: "b", text: "Xulosa", level: 2 }], ...over });
const rowOf = async (postId: string, provider: string) => (await db.select().from(s.distributions).where(eq(s.distributions.postId, postId))).filter((r) => r.provider === provider).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!;
const urlOf = (p: { slug: string }) => `https://blog.example.test/${p.slug}`;

describe("presets are computed on every call and never stored", () => {
  it("lists every preset with text, measured length, limit, checks and canSend; creates no rows", async () => {
    const p = await post();
    await fx.insertAccount("linkedin", NOW);
    const r = await presets.listPresetPreviews(p.id, "linkedin");
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.presets.map((x) => x.key)).toEqual(DISTRIBUTION_PRESETS.linkedin.map((x) => x.key));
    for (const pr of r.data.presets) {
      expect(pr.length).toBe(measureSocialText("linkedin", pr.text));
      expect(pr.limit).toBe(3000);
      expect(pr.length).toBeLessThanOrEqual(3000);
      expect(pr.canSend).toBe(pr.errorCount === 0);
      expect(pr.checks.length).toBeGreaterThan(0);
    }
    expect(r.data.presets.find((x) => x.key === "short-card")!.text).not.toContain(urlOf(p));
    expect(r.data.presets.find((x) => x.key === "medium-text")!.text).toContain(urlOf(p));
    expect(r.data.choice).toBeNull();
    expect(await db.select().from(s.distributions)).toHaveLength(0);
    expect(await db.select().from(s.distributionChoices)).toHaveLength(0);
    expect(mock.calls).toHaveLength(0);
  });
  it("the API text equals the shared builder (web/API parity) for every provider preset", async () => {
    const p = await post();
    for (const provider of ["linkedin", "x", "threads", "instagram"] as const) {
      const r = await presets.listPresetPreviews(p.id, provider);
      if (!r.ok) throw new Error(r.error.message);
      const loaded = (await postSource.loadPostForDistribution(p.id))!;
      for (const pr of r.data.presets) expect(pr.text).toBe(buildSocialVariant(provider, postSource.toSocialPostInput(loaded), findDistributionPreset(provider, pr.key)!.options).text);
    }
  });
  it("with a real document (blocks) the API text equals the shared builder and keeps headings on their own line", async () => {
    const p = await post();
    const t = (text: string) => ({ type: "text", text });
    const para = (text: string) => ({ type: "paragraph", content: [t(text)] });
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [t("Birinchi bo'lim")] },
        para("Bu birinchi xatboshi: maqola matni haqida ancha uzun va batafsil gap. Ikkinchi gap ham shu yerda."),
        para("Bu ikkinchi xatboshi: yana ancha uzun va batafsil gap. Ikkinchi gap ham shu yerda."),
        { type: "codeBlock", content: [t("const KOD = 1; // ko'rinmasin")] },
      ],
    };
    await db.update(s.posts).set({ contentJson: doc }).where(eq(s.posts.id, p.id));
    const loaded = (await postSource.loadPostForDistribution(p.id))!;
    expect(loaded.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "paragraph"]);
    for (const provider of ["linkedin", "instagram", "threads"] as const) {
      const r = await presets.listPresetPreviews(p.id, provider);
      if (!r.ok) throw new Error(r.error.message);
      for (const pr of r.data.presets) {
        expect(pr.text).toBe(buildSocialVariant(provider, postSource.toSocialPostInput(loaded), findDistributionPreset(provider, pr.key)!.options).text);
        expect(pr.text).not.toContain("KOD");
      }
    }
    const ig = await presets.listPresetPreviews(p.id, "instagram");
    if (!ig.ok) throw new Error(ig.error.message);
    expect(ig.data.presets.find((x) => x.key === "full")!.text).toMatch(/Birinchi boʻlim\nBu birinchi xatboshi:[^\n]*\n\nBu ikkinchi xatboshi/);
  });
  it("rejects github, unknown post and refreshes after the post is edited", async () => {
    const p = await post();
    const gh = await presets.listPresetPreviews(p.id, "github");
    expect(!gh.ok && gh.error.kind).toBe("bad_request");
    const missing = await presets.listPresetPreviews("00000000-0000-4000-8000-000000000000", "x");
    expect(!missing.ok && missing.error.kind).toBe("not_found");
    const before = await presets.listPresetPreviews(p.id, "instagram");
    await db.update(s.posts).set({ title: "Yangi sarlavha" }).where(eq(s.posts.id, p.id));
    const after = await presets.listPresetPreviews(p.id, "instagram");
    expect(before.ok && after.ok && before.data.presets[0]!.text !== after.data.presets[0]!.text).toBe(true);
    expect(after.ok && after.data.presets[0]!.text).toContain("Yangi sarlavha");
  });
});

describe("source order: explicit options -> row -> choice -> provider default", () => {
  it("a row without options behaves exactly as before (default template, source 'default')", async () => {
    const p = await post();
    const pv = await prepare.buildPreview(p.id, "x");
    expect(pv).toMatchObject({ variantSource: "default", options: null, presetKey: null, edited: false });
    expect(pv!.text).toBe(pv!.defaultText);
    expect(pv!.text).toContain(urlOf(p));
  });
  it("choice (preset) applies when nothing else is given; row beats choice; explicit beats row; explicit text beats choice", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    expect((await presets.setChoice(A(), p.id, "x", { kind: "preset", presetKey: "no-link" })).ok).toBe(true);
    const viaChoice = await prepare.buildPreview(p.id, "x");
    expect(viaChoice).toMatchObject({ variantSource: "choice", presetKey: "no-link" });
    expect(viaChoice!.text).not.toContain(urlOf(p));

    const saved = await actions.saveDraft(A(), p.id, "x", { presetKey: "short" });
    expect(saved.ok && saved.data).toMatchObject({ presetKey: "short", options: expect.objectContaining({ length: "s" }) });
    const viaRow = await prepare.buildPreview(p.id, "x");
    expect(viaRow).toMatchObject({ variantSource: "row", presetKey: "short" });
    expect(viaRow!.text).toContain(urlOf(p));

    const viaExplicit = await prepare.buildPreview(p.id, "x", { overrides: { presetKey: "no-link" } });
    expect(viaExplicit).toMatchObject({ variantSource: "explicit", presetKey: "no-link" });
    expect(viaExplicit!.text).not.toContain(urlOf(p));

    const text = await prepare.buildPreview(p.id, "x", { overrides: { text: "Qo'lda matn " + urlOf(p) } });
    expect(text).toMatchObject({ edited: true, text: "Qo'lda matn " + urlOf(p) });
    // presetKey/options null — variantsiz (eski standart shablon).
    const cleared = await prepare.buildPreview(p.id, "x", { overrides: { presetKey: null } });
    expect(cleared).toMatchObject({ variantSource: "default", options: null });
  });
  it("choice (version) supplies the version's text and image choice", async () => {
    const p = await post();
    const v = await versions.createVersion(A(), p.id, "threads", { text: "Tanlangan versiya matni", imageChoice: "none" });
    if (!v.ok) throw new Error("setup");
    await versions.setPrimary(A(), v.data.id);
    const pv = await prepare.buildPreview(p.id, "threads");
    expect(pv).toMatchObject({ variantSource: "choice", text: "Tanlangan versiya matni", imageChoice: "none", edited: true });
    // Tanlov o'chirilsa — standart shablon.
    await presets.clearChoice(A(), p.id, "threads");
    expect((await prepare.buildPreview(p.id, "threads"))!.variantSource).toBe("default");
  });
  it("deleting the chosen version removes the choice (ON DELETE CASCADE)", async () => {
    const p = await post();
    const v = await versions.createVersion(A(), p.id, "x", { text: "a", makePrimary: true });
    if (!v.ok) throw new Error("setup");
    expect(await db.select().from(s.distributionChoices)).toHaveLength(1);
    await versions.deleteVersion(A(), v.data.id);
    expect(await db.select().from(s.distributionChoices)).toHaveLength(0);
  });
});

describe("choice validation", () => {
  it("rejects unknown presets, foreign versions and github", async () => {
    const p = await post();
    const other = await post();
    const foreign = await versions.createVersion(A(), other.id, "x", { text: "begona" });
    if (!foreign.ok) throw new Error("setup");
    expect((await presets.setChoice(A(), p.id, "x", { kind: "preset", presetKey: "yoq" })).ok).toBe(false);
    expect((await presets.setChoice(A(), p.id, "x", { kind: "preset", presetKey: "short-card" })).ok).toBe(false); // LinkedIn preseti X'da yo'q
    expect((await presets.setChoice(A(), p.id, "x", { kind: "version", versionId: foreign.data.id })).ok).toBe(false);
    expect((await presets.setChoice(A(), p.id, "github", { kind: "preset", presetKey: "short" })).ok).toBe(false);
    expect(await db.select().from(s.distributionChoices)).toHaveLength(0);
  });
  it("upserts: a second choice replaces the first (one row per post+channel); set_primary replaces a preset choice", async () => {
    const p = await post();
    await presets.setChoice(A(), p.id, "x", { kind: "preset", presetKey: "short" });
    await presets.setChoice(A(), p.id, "x", { kind: "preset", presetKey: "thread" });
    expect((await db.select().from(s.distributionChoices)).map((c) => c.presetKey)).toEqual(["thread"]);
    const v = await versions.createVersion(A(), p.id, "x", { text: "v" });
    if (!v.ok) throw new Error("setup");
    await versions.setPrimary(A(), v.data.id);
    expect((await db.select().from(s.distributionChoices)).map((c) => [c.kind, c.presetKey, c.versionId])).toEqual([["version", null, v.data.id]]);
  });
});

describe("options validation (phase 1 media gate, provider rules)", () => {
  it("rejects media kinds/sources that are not supported yet with a clear message (images/video: Instagram and Threads only)", async () => {
    const p = await post();
    const carousel = { kind: "images" as const, source: "auto" as const, layout: "carousel" as const };
    // LinkedIn: 1-faza rad etishi saqlanadi (X: karusel/video 4-fazada ruxsat etildi).
    for (const provider of ["linkedin"] as const) {
      for (const options of [{ media: carousel }, { media: { kind: "video" as const } }]) {
        const r = await actions.saveDraft(A(), p.id, provider, { options });
        expect(!r.ok && r.error.message, `${provider} ${JSON.stringify(options)}`).toMatch(/hali qo'llanmaydi/);
      }
    }
    // Threads: karusel/video endi ruxsat etilgan (3-faza); X: ham (4-faza).
    for (const provider of ["threads", "x"] as const) {
      for (const options of [{ media: carousel }, { media: { kind: "video" as const } }]) expect((await actions.saveDraft(A(), p.id, provider, { options })).ok, `${provider} ${JSON.stringify(options)}`).toBe(true);
    }
    // Instagram: bitta rasm rejimida source/items hamon rad etiladi.
    for (const options of [{ media: { source: "content" as const } }, { media: { items: [{ url: "https://x.test/a.jpg", kind: "content" as const }] } }]) {
      const r = await actions.saveDraft(A(), p.id, "instagram", { options });
      expect(!r.ok && r.error.message, JSON.stringify(options)).toMatch(/hali qo'llanmaydi/);
    }
    // Instagram: layout'siz images va bitta rasm + carousel layout izchil emas.
    expect((await actions.saveDraft(A(), p.id, "instagram", { options: { media: { kind: "images" } } })).ok).toBe(false);
    expect((await actions.saveDraft(A(), p.id, "instagram", { options: { media: { layout: "carousel" } } })).ok).toBe(false);
    expect((await prepare.buildPreview(p.id, "linkedin", { overrides: { options: { media: { kind: "video" } } } }))!.checks.some((c) => c.id === "dist.options" && c.status === "error")).toBe(true);
    // Instagram: karusel va Reel qabul qilinadi.
    expect((await actions.saveDraft(A(), p.id, "instagram", { options: { media: carousel } })).ok).toBe(true);
    expect((await actions.saveDraft(A(), p.id, "instagram", { options: { media: { kind: "video" } } })).ok).toBe(true);
    expect((await actions.saveDraft(A(), p.id, "instagram", { options: { media: { kind: "image", source: "og" } } })).ok).toBe(true);
    expect((await actions.saveDraft(A(), p.id, "instagram", { options: { media: { kind: "none" } } })).ok).toBe(true);
  });
  it("rejects placements the provider does not support, unknown presets and options on github", async () => {
    const p = await post();
    expect((await actions.saveDraft(A(), p.id, "x", { options: { link: { placement: "card" } } })).ok).toBe(false);
    expect((await actions.saveDraft(A(), p.id, "linkedin", { options: { link: { placement: "attachment" } } })).ok).toBe(false);
    expect((await actions.saveDraft(A(), p.id, "instagram", { presetKey: "short-card" })).ok).toBe(false);
    expect((await actions.saveDraft(A(), p.id, "github", { presetKey: "short" })).ok).toBe(false);
    expect((await actions.saveDraft(A(), p.id, "instagram", { options: { hashtags: { max: 6 } } })).ok).toBe(false);
    expect((await actions.saveDraft(A(), p.id, "linkedin", { options: { thread: { enabled: true } } })).ok).toBe(false);
  });
});

describe("X without a link", () => {
  it("link.include=false: no URL in the text, a cost note, canSend, and the tweet goes out without a URL", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    const pv = await prepare.buildPreview(p.id, "x", { overrides: { options: { link: { include: false } } } });
    expect(pv!.text).not.toContain(urlOf(p));
    expect(pv!.canSend).toBe(true);
    expect(pv!.checks.some((c) => c.id === "config.cost")).toBe(false); // URL'li post narxi ogohlantirishi yo'q
    expect(pv!.checks.find((c) => c.id === "config.cost.nolink")).toMatchObject({ status: "ok" });
    const d = await actions.sendNow(A(), p.id, "x", { options: { link: { include: false } } });
    if (!d.ok) throw new Error(d.error.message);
    expect(d.data.options).toMatchObject({ link: { include: false } });
    expect(await runner.runDistribution(d.data.id)).toBe("sent");
    const tweet = mock.calls.find((c) => new URL(c.url).pathname === "/2/tweets");
    expect(JSON.parse(tweet!.body as string).text).not.toContain("https://");
    const row = await rowOf(p.id, "x");
    expect(row.renderedText).not.toContain(urlOf(p));
  });
  it("the thread preset puts the link only in the last part and sends the chain", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    const d = await actions.sendNow(A(), p.id, "x", { presetKey: "thread" });
    if (!d.ok) throw new Error(d.error.message);
    expect(d.data).toMatchObject({ xThread: true, xThreadNumbering: true, presetKey: "thread" });
    expect(await runner.runDistribution(d.data.id)).toBe("sent");
    const tweets = mock.calls.filter((c) => new URL(c.url).pathname === "/2/tweets").map((c) => JSON.parse(c.body as string).text as string);
    expect(tweets.length).toBeGreaterThanOrEqual(2);
    expect(tweets.slice(0, -1).some((t) => t.includes("https://blog.example.test"))).toBe(false);
    expect(tweets[tweets.length - 1]).toContain(urlOf(p));
    expect(tweets[0]).toMatch(/ 1\/\d+$/);
  });
});

describe("Threads", () => {
  it("image + link: the URL is in the text (no link_attachment); text-only keeps link_attachment; placement none drops it", async () => {
    const p = await post();
    await fx.insertAccount("threads", NOW);
    const img = await actions.sendNow(A(), p.id, "threads", { presetKey: "medium-image" });
    if (!img.ok) throw new Error(img.error.message);
    expect(await runner.runDistribution(img.data.id)).toBe("sent");
    const form = Object.fromEntries(new URLSearchParams(mock.calls.find((c) => new URL(c.url).pathname === "/v1.0/T1/threads")!.body as string));
    expect(form.media_type).toBe("IMAGE");
    expect(form.text).toContain(urlOf(p));
    expect(form.link_attachment).toBeUndefined();

    mock.reset();
    const q = await post();
    const txt = await actions.sendNow(A(), q.id, "threads", { presetKey: "short-link" });
    if (!txt.ok) throw new Error(txt.error.message);
    await runner.runDistribution(txt.data.id);
    const f2 = Object.fromEntries(new URLSearchParams(mock.calls.find((c) => new URL(c.url).pathname === "/v1.0/T1/threads")!.body as string));
    expect(f2.media_type).toBe("TEXT");
    expect(f2.link_attachment).toBe(urlOf(q));
    expect(f2.text).not.toContain(urlOf(q));

    mock.reset();
    const r = await post();
    const none = await actions.sendNow(A(), r.id, "threads", { presetKey: "short-link", options: { link: { include: false } } });
    if (!none.ok) throw new Error(none.error.message);
    await runner.runDistribution(none.data.id);
    const f3 = Object.fromEntries(new URLSearchParams(mock.calls.find((c) => new URL(c.url).pathname === "/v1.0/T1/threads")!.body as string));
    expect(f3.link_attachment).toBeUndefined();
  });
  it("legacy default (no options): an image post carries the URL in the text (link_attachment does not work with images); a text post keeps link_attachment", async () => {
    const p = await post();
    const pv = await prepare.buildPreview(p.id, "threads");
    expect(pv!.text).toContain(urlOf(p));
    expect(pv!.text).toBe(pv!.defaultText);
    expect(pv!.edited).toBe(false);
    expect(pv!.options).toBeNull();
    const textOnly = await prepare.buildPreview(p.id, "threads", { overrides: { imageChoice: "none" } });
    expect(textOnly!.text).not.toContain(urlOf(p));
    // Muzlatilgan matn (renderedText) o'zgarmaydi: URL qo'shilmaydi.
    const frozen = await prepare.buildPreview(p.id, "threads", { overrides: { text: textOnly!.text } });
    expect(frozen!.text).toBe(textOnly!.text);
  });
  it("chain preset: threadsParts/topicTag in preview and presets list; reply scope error only when replies are needed", async () => {
    const p = await post();
    await fx.insertAccount("threads", NOW, { scopes: ["threads_basic", "threads_content_publish"] });
    const loaded = (await postSource.loadPostForDistribution(p.id))!;
    const chain = findDistributionPreset("threads", "chain")!.options;
    const pv = (await prepare.buildPreview(p.id, "threads", { overrides: { presetKey: "chain" } }))!;
    expect(pv.threadsParts!.length).toBeGreaterThan(1);
    expect(pv.threadsParts!.every((x) => x.units > 0 && !x.over)).toBe(true);
    expect(pv.threadsParts!.at(-1)!.linkAttachment).toBe(urlOf(p));
    expect(pv.topicTag ?? null).toBe(buildSocialVariant("threads", postSource.toSocialPostInput(loaded), chain).topicTag);
    expect(pv.checks.find((c) => c.id === "dist.scope.replies")).toMatchObject({ status: "error", message: "Threads: javob yozish ruxsati yo'q — akkauntni qayta ulang" });
    expect(pv.canSend).toBe(false);
    // `reply` joylashuvi ham javob ruxsatini talab qiladi (qo'shimcha "To'liq maqola:" posti).
    const reply = (await prepare.buildPreview(p.id, "threads", { overrides: { presetKey: "short-link", options: { link: { include: true, placement: "reply" } } } }))!;
    expect(reply.threadsParts).toHaveLength(2);
    expect(reply.checks.some((c) => c.id === "dist.scope.replies")).toBe(true);
    // Bitta post, javob kerak emas: ruxsat tekshirilmaydi.
    const single = (await prepare.buildPreview(p.id, "threads", { overrides: { presetKey: "short-link" } }))!;
    expect(single.threadsParts).toHaveLength(1);
    expect(single.checks.some((c) => c.id === "dist.scope.replies")).toBe(false);
    // Ruxsat bor: xato yo'q.
    await fx.insertAccount("threads", NOW, { scopes: ["threads_basic", "threads_content_publish", "threads_manage_replies"] });
    const ok = (await prepare.buildPreview(p.id, "threads", { overrides: { presetKey: "chain" } }))!;
    expect(ok.checks.some((c) => c.id === "dist.scope.replies")).toBe(false);
    const list = await presets.listPresetPreviews(p.id, "threads");
    if (!list.ok) throw new Error(list.error.message);
    const row = list.data.presets.find((x) => x.key === "chain")!;
    expect(row.threadsParts).toEqual(ok.threadsParts);
    expect(row.topicTag ?? null).toBe(ok.topicTag ?? null);
    // Variantsiz (eski) Threads: qismlar yo'q.
    expect((await prepare.buildPreview(p.id, "threads"))!.threadsParts).toBeNull();
  });
});

describe("Threads chain: long frozen text", () => {
  it("a chain whose joined text is far above 500 units but every part fits is sendable (real chain preset)", async () => {
    const p = await post();
    await fx.insertAccount("threads", NOW, { scopes: ["threads_basic", "threads_content_publish", "threads_manage_replies"] });
    const long = Array.from({ length: 4 }, (_, i) => `${i + 1}-qism ${"a".repeat(380)}`).join("\n---\n");
    const pv = (await prepare.buildPreview(p.id, "threads", { overrides: { presetKey: "chain", text: long } }))!;
    expect(pv.threadsParts!.length).toBeGreaterThanOrEqual(4);
    expect(pv.checks.filter((c) => c.status === "error")).toEqual([]);
    expect(pv.canSend).toBe(true);
  });
});

describe("Instagram hashtags: 5", () => {
  it("default render uses at most 5; preflight errors above 5 and accepts 5", async () => {
    const tags = ["a1", "b2", "c3", "d4", "e5", "f6", "g7", "h8"];
    const p = await post();
    await db.insert(s.tags).values(tags.map((t) => ({ name: t, slug: t }))).onConflictDoNothing();
    const allTags = await db.select().from(s.tags);
    await db.insert(s.postTags).values(allTags.filter((t) => tags.includes(t.name)).map((t) => ({ postId: p.id, tagId: t.id })));
    const def = await prepare.buildPreview(p.id, "instagram");
    expect((def!.text.match(/#\w+/g) ?? []).length).toBe(5);
    expect(def!.checks.find((c) => c.id === "text.hashtags")).toMatchObject({ status: "ok", limit: "5" });
    const six = await prepare.buildPreview(p.id, "instagram", { overrides: { text: "Matn #a #b #c #d #e #f" } });
    expect(six!.checks.find((c) => c.id === "text.hashtags")).toMatchObject({ status: "error", value: "6", limit: "5" });
    expect(six!.canSend).toBe(false);
    const five = await prepare.buildPreview(p.id, "instagram", { overrides: { text: "Matn #a #b #c #d #e" } });
    expect(five!.checks.find((c) => c.id === "text.hashtags")!.status).toBe("ok");
    for (const pr of (await presets.listPresetPreviews(p.id, "instagram") as { ok: true; data: { presets: Array<{ text: string; hashtagCount: number }> } }).data.presets) {
      expect(pr.hashtagCount).toBeLessThanOrEqual(5);
      expect(pr.text).not.toContain("http");
    }
  });
});

describe("plans by choice and rendered_text freezing", () => {
  it("setPlan without version/text/variant uses the chosen preset (pinned) or version; the text is frozen at publish", async () => {
    const p = await post({ status: "draft", publishedAt: null });
    await fx.insertAccount("x", NOW);
    await presets.setChoice(A(), p.id, "x", { kind: "preset", presetKey: "no-link" });
    const item = await plans.setPlan(A(), p.id, "x", { delayMinutes: 10 });
    expect(item.ok && item.data).toMatchObject({ presetKey: "no-link", versionId: null, planDelayMinutes: 10 });
    const r = await life.publishPost(A(), p.id);
    expect(r.ok).toBe(true);
    const row = await rowOf(p.id, "x");
    expect(row).toMatchObject({ status: "scheduled", presetKey: "no-link" });
    expect(row.renderedText).not.toContain(urlOf(p));
    expect(row.options).toMatchObject({ link: { include: false } });
    // rendered_text muzlatilgan: post sarlavhasi o'zgarsa ham o'zgarmaydi.
    const frozen = row.renderedText;
    await db.update(s.posts).set({ title: "Boshqa sarlavha" }).where(eq(s.posts.id, p.id));
    const plan = await prepare.resolvePlan(p.id, "x", { row, overrides: { text: row.renderedText } });
    expect(plan!.text).toBe(frozen);

    const q = await post({ status: "draft", publishedAt: null });
    const v = await versions.createVersion(A(), q.id, "x", { text: "Versiya matni", makePrimary: true });
    if (!v.ok) throw new Error("setup");
    const item2 = await plans.setPlan(A(), q.id, "x", { delayMinutes: 5 });
    expect(item2.ok && item2.data.versionId).toBe(v.data.id);
  });
  it("schedule with a preset freezes the rendered text; later saveDraft with other options updates the frozen text only for a scheduled row", async () => {
    const p = await post();
    await fx.insertAccount("linkedin", NOW);
    const at = new Date(NOW.getTime() + 3_600_000);
    const sch = await actions.schedule(A(), p.id, "linkedin", at, { presetKey: "medium-text" });
    if (!sch.ok) throw new Error(sch.error.message);
    const row = await rowOf(p.id, "linkedin");
    expect(row).toMatchObject({ status: "scheduled", presetKey: "medium-text", linkMode: "text", imageChoice: "auto" });
    expect(row.renderedText).toContain(urlOf(p));
    const frozen = row.renderedText;
    await db.update(s.posts).set({ title: "Boshqa" }).where(eq(s.posts.id, p.id));
    expect((await rowOf(p.id, "linkedin")).renderedText).toBe(frozen);
    await actions.saveDraft(A(), p.id, "linkedin", { presetKey: "short-card" });
    const after = await rowOf(p.id, "linkedin");
    expect(after.renderedText).not.toBe(frozen);
    expect(after.renderedText).not.toContain(urlOf(p));
  });
  it("flag/legacy: a scheduled legacy row (no options) still sends its frozen text untouched", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    const d = await actions.sendNow(A(), p.id, "x", { text: "Eski usul matni " + urlOf(p) });
    if (!d.ok) throw new Error(d.error.message);
    expect(d.data).toMatchObject({ options: null, presetKey: null });
    expect(await runner.runDistribution(d.data.id)).toBe("sent");
    expect(JSON.parse(mock.calls.find((c) => new URL(c.url).pathname === "/2/tweets")!.body as string).text).toBe("Eski usul matni " + urlOf(p));
  });
});

describe("custom versions from presets", () => {
  it("createVersion with presetKey stores base_preset, options and the computed text; update merges options without touching the text", async () => {
    const p = await post();
    const v = await versions.createVersion(A(), p.id, "instagram", { presetKey: "medium" });
    if (!v.ok) throw new Error(v.error.message);
    expect(v.data).toMatchObject({ basePreset: "medium", options: expect.objectContaining({ length: "m" }), isPrimary: false });
    const preview = await presets.listPresetPreviews(p.id, "instagram");
    expect(preview.ok && preview.data.presets.find((x) => x.key === "medium")!.text).toBe(v.data.text);
    const u = await versions.updateVersion(A(), v.data.id, { options: { hashtags: { max: 2 } } });
    expect(u.ok && u.data).toMatchObject({ text: v.data.text, options: expect.objectContaining({ hashtags: { max: 2 } }), basePreset: "medium" });
    expect((await versions.updateVersion(A(), v.data.id, { options: { hashtags: { max: 9 } } })).ok).toBe(false);
    const from = await versions.createVersion(A(), p.id, "instagram", { fromVersionId: v.data.id });
    expect(from.ok && from.data).toMatchObject({ basePreset: "medium", options: expect.objectContaining({ hashtags: { max: 2 } }) });
    expect((await versions.createVersion(A(), p.id, "instagram", { presetKey: "yoq" })).ok).toBe(false);
  });
});

describe("legacy overrides win over saved row options (runner sees what the owner chose)", () => {
  const planFromRow = async (postId: string, provider: "linkedin" | "x" | "threads") => {
    const row = await rowOf(postId, provider);
    return { row, plan: (await prepare.resolvePlan(postId, provider, { row, forSend: true, overrides: { text: row.renderedText } }))! };
  };
  it("Threads: preset with image, then send with image none -> the runner posts a TEXT container", async () => {
    const p = await post();
    await fx.insertAccount("threads", NOW);
    expect((await actions.saveDraft(A(), p.id, "threads", { presetKey: "medium-image" })).ok).toBe(true);
    const d = await actions.sendNow(A(), p.id, "threads", { imageChoice: "none" });
    if (!d.ok) throw new Error(d.error.message);
    const { row, plan } = await planFromRow(p.id, "threads");
    expect(row).toMatchObject({ imageChoice: "none" });
    expect(row.options!.media.kind).toBe("none");
    expect(plan.image).toBeNull();
    expect(await runner.runDistribution(d.data.id)).toBe("sent");
    const form = Object.fromEntries(new URLSearchParams(mock.calls.find((c) => new URL(c.url).pathname === "/v1.0/T1/threads")!.body as string));
    expect(form.media_type).toBe("TEXT");
    expect(form.image_url).toBeUndefined();
  });
  it("LinkedIn: link_mode text over a card preset", async () => {
    const p = await post();
    await fx.insertAccount("linkedin", NOW);
    expect((await actions.saveDraft(A(), p.id, "linkedin", { presetKey: "short-card" })).ok).toBe(true);
    const d = await actions.sendNow(A(), p.id, "linkedin", { linkMode: "text" });
    if (!d.ok) throw new Error(d.error.message);
    const { row, plan } = await planFromRow(p.id, "linkedin");
    expect(row.linkMode).toBe("text");
    expect(row.options!.link.placement).not.toBe("card");
    expect(plan.linkMode).toBe("text");
  });
  it("X: x_thread true over a preset with thread.enabled=false", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    expect((await actions.saveDraft(A(), p.id, "x", { presetKey: "short" })).ok).toBe(true);
    const d = await actions.sendNow(A(), p.id, "x", { xThread: true });
    if (!d.ok) throw new Error(d.error.message);
    const { row, plan } = await planFromRow(p.id, "x");
    expect(row.xThread).toBe(true);
    expect(row.options!.thread?.enabled).toBe(true);
    expect(plan.xThread).toBe(true);
  });
  it("save_distribution_text with only the image on a row with options is persisted into options", async () => {
    const p = await post();
    expect((await actions.saveDraft(A(), p.id, "threads", { presetKey: "medium-image" })).ok).toBe(true);
    expect((await actions.saveDraft(A(), p.id, "threads", { imageChoice: "none" })).ok).toBe(true);
    const row = await rowOf(p.id, "threads");
    expect(row.imageChoice).toBe("none");
    expect(row.options!.media.kind).toBe("none");
    const pv = await prepare.buildPreview(p.id, "threads");
    expect(pv).toMatchObject({ imageChoice: "none", variantSource: "row" });
  });
});

describe("choice lookup does not leak into retry / re-freeze", () => {
  it("retry of a legacy failed row sends the default template, not the chosen version's text", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    const def = (await prepare.buildPreview(p.id, "x", { overrides: { presetKey: null } }))!.text;
    await db.insert(s.distributions).values({ postId: p.id, provider: "x", status: "failed" });
    const v = await versions.createVersion(A(), p.id, "x", { text: "Tanlangan versiya matni", makePrimary: true });
    if (!v.ok) throw new Error("setup");
    const r = await actions.retry(A(), (await rowOf(p.id, "x")).id);
    if (!r.ok) throw new Error(r.error.message);
    const row = await rowOf(p.id, "x");
    expect(row.renderedText).toBe(def);
    expect(row.renderedText).not.toContain("Tanlangan");
    expect(row.options).toBeNull();
  });
  it("a scheduled legacy row: saving only imageChoice does not re-freeze rendered_text to the choice text", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    const def = (await prepare.buildPreview(p.id, "x", { overrides: { presetKey: null } }))!.text;
    await db.insert(s.distributions).values({ postId: p.id, provider: "x", status: "scheduled", scheduledAt: new Date(NOW.getTime() + 3_600_000), renderedText: "ESKI MUZLATILGAN" });
    const v = await versions.createVersion(A(), p.id, "x", { text: "Tanlangan versiya matni", makePrimary: true });
    if (!v.ok) throw new Error("setup");
    expect((await actions.saveDraft(A(), p.id, "x", { imageChoice: "none" })).ok).toBe(true);
    const row = await rowOf(p.id, "x");
    expect(row.renderedText).toBe(def);
    expect(row.renderedText).not.toContain("Tanlangan");
  });
});

describe("presets listing is cheap; unknown preset keys are errors; version sends use the version", () => {
  it("prepares the social image at most once per distinct image choice across all presets", async () => {
    const p = await post();
    await fx.insertAccount("linkedin", NOW);
    const images = await import("./images.js");
    let loads = 0;
    images.setSocialImageLoader((url) => {
      loads++;
      return sup.fakePreparedImage(url);
    });
    try {
      const r = await presets.listPresetPreviews(p.id, "linkedin");
      if (!r.ok) throw new Error(r.error.message);
      const withImage = new Set(r.data.presets.map((x) => x.options.media.kind === "none" ? "none" : x.options.media.source ?? "auto"));
      withImage.delete("none");
      expect(r.data.presets.length).toBeGreaterThan(1);
      expect(loads).toBeLessThanOrEqual(withImage.size);
    } finally {
      images.setSocialImageLoader((url) => sup.fakePreparedImage(url));
    }
  });
  it("an unknown preset key makes the preview/dry-run canSend=false", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    const pv = await prepare.buildPreview(p.id, "x", { overrides: { presetKey: "yoq-preset" } });
    expect(pv!.canSend).toBe(false);
    expect(pv!.checks.find((c) => c.id === "dist.preset")).toMatchObject({ status: "error" });
    expect((await prepare.buildPreview(p.id, "x", { overrides: { presetKey: "short" } }))!.canSend).toBe(true);
  });
  it("sendNow with versionId and no text sends the version's text and image choice; explicit text still wins", async () => {
    const p = await post();
    await fx.insertAccount("x", NOW);
    const v = await versions.createVersion(A(), p.id, "x", { text: "Versiya matni", imageChoice: "none" });
    if (!v.ok) throw new Error("setup");
    const d = await actions.sendNow(A(), p.id, "x", { versionId: v.data.id });
    if (!d.ok) throw new Error(d.error.message);
    expect(await rowOf(p.id, "x")).toMatchObject({ versionId: v.data.id, renderedText: "Versiya matni", imageChoice: "none" });
    const q = await post();
    const e = await actions.sendNow(A(), q.id, "x", { versionId: (await versions.createVersion(A(), q.id, "x", { text: "Versiya" }) as { ok: true; data: { id: string } }).data.id, text: "Qo'lda matn" });
    if (!e.ok) throw new Error(e.error.message);
    expect(await rowOf(q.id, "x")).toMatchObject({ renderedText: "Qo'lda matn" });
  });
});
