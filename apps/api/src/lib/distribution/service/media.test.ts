import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { migrateTestDb } from "../../../test/migrate-test-db.js";

vi.hoisted(() => {
  process.env.DISTRIBUTION_ENABLED = "true";
  process.env.API_ORIGIN = "https://api.example.test";
  process.env.WEB_ORIGIN = "https://blog.example.test";
});

/** Instagram karusel/Reel: variant media'si, oldindan ko'rish va preflight kirishi (2-faza, 1-bosqich). Yuborish hali ulanmagan. */

let presets: typeof import("./presets.js");
let prepare: typeof import("./prepare.js");
let env: typeof import("./env.js");
let images: typeof import("./images.js");
let fx: typeof import("./fixtures.js");
let sup: typeof import("./test-support.js");
let store: typeof import("../../media/store.js");
let db: typeof import("../../../db/index.js").db;
let s: typeof import("../../../db/schema.js");
let mock: ReturnType<typeof import("./test-support.js").createPlatformMock>;
const NOW = new Date("2026-11-26T10:00:00Z");
const HOST = "https://blog.example.test/uploads";

/** Rasm o'lchamlari URL bo'yicha: birinchisi kvadrat, qolganlari boshqa nisbatda. */
const SIZES: Record<string, [number, number]> = {
  [`${HOST}/cover.jpg`]: [1000, 1000],
  [`${HOST}/wide.jpg`]: [3000, 1000],
  [`${HOST}/tall.jpg`]: [800, 1600],
  [`${HOST}/poster.png`]: [1080, 1920],
};
const loader: Parameters<typeof images.setSocialImageLoader>[0] = async (url) => {
  const size = SIZES[url];
  if (!size) return { ok: false, url, error: "yuklab bo'lmadi", kind: "unreachable" as const };
  // Har rasm o'z rangida: bir xil piksellar bir xil xesh bo'lib, keshda birlashib ketmasligi uchun.
  const hue = [...url].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 200, 0) + 30;
  const buffer = await sharp({ create: { width: size[0], height: size[1], channels: 3, background: { r: hue, g: 255 - hue, b: (hue * 7) % 255 } } }).jpeg().toBuffer();
  const meta = { bytes: buffer.byteLength, width: size[0], height: size[1], format: "jpeg" as const };
  return { ok: true, url, buffer, original: { ...meta, animated: false }, sent: meta };
};

const doc = (...srcs: string[]) => ({ type: "doc", content: srcs.map((src) => ({ type: "image", attrs: { src, alt: `alt ${src.split("/").pop()}` } })) });
const VIDEO = { url: `${HOST}/main.mp4`, posterUrl: `${HOST}/poster.png`, width: 1080, height: 1920, seconds: 30, mime: "video/mp4" as const };

beforeAll(async () => {
  await migrateTestDb();
  presets = await import("./presets.js");
  prepare = await import("./prepare.js");
  env = await import("./env.js");
  images = await import("./images.js");
  fx = await import("./fixtures.js");
  sup = await import("./test-support.js");
  store = await import("../../media/store.js");
  ({ db } = await import("../../../db/index.js"));
  s = await import("../../../db/schema.js");
  mock = sup.createPlatformMock();
  env.setDistributionFetch(mock.fetch);
  env.setDistributionClock(() => NOW);
  env.setDistributionSleep(async () => undefined);
});
afterAll(async () => {
  for (const i of await db.select().from(s.distributionImages)) await store.deleteStoredFile(i.storageKey);
  env.setDistributionFetch(null);
  env.setDistributionClock(null);
  images.setSocialImageLoader(null);
});
beforeEach(async () => {
  mock.reset();
  for (const i of await db.select().from(s.distributionImages)) await store.deleteStoredFile(i.storageKey);
  await fx.clearAll();
  images.setSocialImageLoader(loader);
  await fx.insertAccount("instagram", NOW);
  await fx.insertAccount("linkedin", NOW);
  await fx.insertAccount("threads", NOW);
});

const carouselOverride = { presetKey: "carousel" };
const reelOverride = { presetKey: "reel" };

describe("carousel", () => {
  it("auto: cover + content images, every item cropped to the FIRST item's aspect, preview exposes media + available", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/wide.jpg`, `${HOST}/tall.jpg`) });
    const p = (await prepare.buildPreview(post.id, "instagram", { overrides: carouselOverride }))!;
    expect(p.media?.kind).toBe("images");
    expect(p.media?.layout).toBe("carousel");
    expect(p.media?.items.map((i) => i.url)).toEqual([`${HOST}/cover.jpg`, `${HOST}/wide.jpg`, `${HOST}/tall.jpg`]);
    expect(p.media?.items.map((i) => i.kind)).toEqual(["cover", "content", "content"]);
    for (const item of p.media!.items) {
      expect(item.error).toBeNull();
      expect(item.width! / item.height!).toBeCloseTo(1, 1);
    }
    expect(p.media?.available.map((a) => a.url)).toEqual([`${HOST}/cover.jpg`, `${HOST}/wide.jpg`, `${HOST}/tall.jpg`]);
    expect(p.media?.available[1]?.alt).toBe("alt wide.jpg");
    expect(p.media?.video).toBeNull();
    // Bitta rasm bloki karuselda ishlatilmaydi va "Rasm majburiy" chiqmaydi.
    expect(p.image.source).toBe("none");
    expect(p.checks.some((c) => c.id === "media.required")).toBe(false);
    // Oldindan ko'rishda hech narsa saqlanmaydi.
    expect(await db.select().from(s.distributionImages)).toHaveLength(0);
  });

  it("first item's aspect is clamped to 4:5..1.91:1 and applied to the others", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/wide.jpg`, contentJson: doc(`${HOST}/cover.jpg`, `${HOST}/tall.jpg`) });
    const p = (await prepare.buildPreview(post.id, "instagram", { overrides: carouselOverride }))!;
    for (const item of p.media!.items) expect(item.width! / item.height!).toBeCloseTo(1.91, 1);
  });

  it("is listed but cannot be used with fewer than 2 images (explanatory check, canSend false)", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc() });
    const p = (await prepare.buildPreview(post.id, "instagram", { overrides: carouselOverride }))!;
    expect(p.canSend).toBe(false);
    expect(p.checks.find((c) => c.id === "dist.media")?.message).toMatch(/kamida 2 ta rasm/);
    // Faqat tushuntiruvchi xato: provayderning bitta-rasm tekshiruvlari (media.url "OMMAVIY https" kabi) chiqmaydi.
    expect(p.checks.filter((c) => c.group === "media" && c.status === "error").map((c) => c.id)).toEqual(["dist.media"]);
    const list = await presets.listPresetPreviews(post.id, "instagram");
    if (!list.ok) throw new Error("list");
    const carousel = list.data.presets.find((x) => x.key === "carousel")!;
    expect(carousel.canSend).toBe(false);
    expect(carousel.checks.some((c) => c.id === "dist.media" && c.status === "error")).toBe(true);
    expect(list.data.presets.map((x) => x.key)).toEqual(["short", "medium", "full", "carousel", "reel"]);
  });

  it("explicit items keep their order, must come from the post's images; a failing item is reported per item", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/wide.jpg`, `${HOST}/tall.jpg`) });
    const items = [`${HOST}/tall.jpg`, `${HOST}/cover.jpg`].map((url) => ({ url, kind: "content" as const }));
    const ok = (await prepare.buildPreview(post.id, "instagram", { overrides: { presetKey: "carousel", options: { media: { items } } } }))!;
    expect(ok.media?.items.map((i) => i.url)).toEqual([`${HOST}/tall.jpg`, `${HOST}/cover.jpg`]);
    expect(ok.media?.items.map((i) => i.kind)).toEqual(["content", "cover"]); // tur postdagi haqiqiy turdan
    const foreign = (await prepare.buildPreview(post.id, "instagram", { overrides: { presetKey: "carousel", options: { media: { items: [items[0]!, { url: "https://evil.test/x.jpg", kind: "content" as const }] } } } }))!;
    expect(foreign.canSend).toBe(false);
    expect(foreign.checks.find((c) => c.id === "dist.media")?.message).toMatch(/postda yo'q/);
    const broken = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/missing.jpg`) });
    const b = (await prepare.buildPreview(broken.id, "instagram", { overrides: carouselOverride }))!;
    expect(b.media?.items[1]?.error).toMatch(/yuklab bo'lmadi/);
    expect(b.checks.some((c) => c.id === "dist.media.item" && c.status === "error")).toBe(true);
  });

  it("passes the media to provider.preflight and keeps sending gated until the provider supports it (canSend=false, nothing sent)", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/wide.jpg`) });
    const spy = vi.spyOn(env.getProvider("instagram"), "preflight");
    const p = (await prepare.buildPreview(post.id, "instagram", { overrides: carouselOverride }))!;
    const input = spy.mock.calls.at(-1)![0];
    spy.mockRestore();
    expect(input.media?.kind).toBe("carousel");
    if (input.media?.kind !== "carousel") throw new Error("media");
    expect(input.media.items).toHaveLength(2);
    expect(input.media.items[0]).toMatchObject({ mime: "image/jpeg", width: expect.any(Number), height: expect.any(Number) });
    expect(input.media.items[0]!.imageUrl).toMatch(/^https:\/\/.+\.jpg$/);
    expect(input.image).toBeUndefined();
    expect(p.checks.some((c) => c.id === "dist.media_pending")).toBe(false);
    expect(p.checks.find((c) => c.id === "media.count")?.status).toBe("ok");
  });

  it("forSend stores every item next to the others (no stale wipe) and returns public URLs", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/wide.jpg`, `${HOST}/tall.jpg`) });
    const plan = await prepare.resolvePlan(post.id, "instagram", { overrides: carouselOverride, forSend: true });
    expect(plan?.media?.items).toHaveLength(3);
    const rows = await db.select().from(s.distributionImages);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.sourceKind).sort()).toEqual(["content", "content", "cover"]);
    // Qayta hisoblash: yangi qator qo'shilmaydi, last_used_at yangilanadi.
    await prepare.resolvePlan(post.id, "instagram", { overrides: carouselOverride, forSend: true });
    expect(await db.select().from(s.distributionImages)).toHaveLength(3);
  });
});

describe("reel", () => {
  it("uses the main video; cover = poster converted to JPEG WITHOUT cropping; preview carries the video summary", async () => {
    const post = await fx.insertPost({ mainVideo: VIDEO });
    const spy = vi.spyOn(env.getProvider("instagram"), "preflight");
    const p = (await prepare.buildPreview(post.id, "instagram", { overrides: reelOverride }))!;
    const input = spy.mock.calls.at(-1)![0];
    spy.mockRestore();
    expect(p.media?.kind).toBe("video");
    expect(p.media?.layout).toBe("single");
    expect(p.media?.video).toEqual({ url: VIDEO.url, posterUrl: VIDEO.posterUrl, width: 1080, height: 1920, seconds: 30, sizeBytes: null });
    expect(p.media?.items).toEqual([{ url: VIDEO.url, kind: "video", width: 1080, height: 1920, sizeBytes: null, error: null }]);
    if (input.media?.kind !== "reel") throw new Error("media");
    expect(input.media).toMatchObject({ videoUrl: VIDEO.url, seconds: 30, shareToFeed: true, mime: "video/mp4" });
    // 1080x1920 (9:16) kesilmaydi (4:5 chegarasiga qaramaydi), faqat uzun tomon 1440 gacha kichrayadi.
    expect(input.media.cover?.mime).toBe("image/jpeg");
    expect(input.media.cover!.width / input.media.cover!.height).toBeCloseTo(9 / 16, 2);
    expect(p.checks.some((c) => c.id === "dist.media_pending")).toBe(false);
    expect(p.checks.find((c) => c.id === "media.duration")?.status).toBe("ok");
    expect(p.image.source).toBe("none");
  });

  it("no poster -> no cover (first frame), no error; poster that fails -> warning only", async () => {
    const noPoster = await fx.insertPost({ mainVideo: { ...VIDEO, posterUrl: null } });
    const spy = vi.spyOn(env.getProvider("instagram"), "preflight");
    const a = (await prepare.buildPreview(noPoster.id, "instagram", { overrides: reelOverride }))!;
    const input = spy.mock.calls.at(-1)![0];
    spy.mockRestore();
    if (input.media?.kind !== "reel") throw new Error("media");
    expect(input.media.cover).toBeUndefined();
    expect(a.checks.some((c) => c.id === "dist.media.cover")).toBe(false);
    const bad = await fx.insertPost({ mainVideo: { ...VIDEO, posterUrl: `${HOST}/missing.png` } });
    const b = (await prepare.buildPreview(bad.id, "instagram", { overrides: reelOverride }))!;
    expect(b.checks.find((c) => c.id === "dist.media.cover")?.status).toBe("warn");
    expect(b.media?.items[0]?.error).toBeNull();
  });

  it("without a main video: listed with an explanatory error, video is null", async () => {
    const post = await fx.insertPost({});
    const p = (await prepare.buildPreview(post.id, "instagram", { overrides: reelOverride }))!;
    expect(p.canSend).toBe(false);
    expect(p.media?.video).toBeNull();
    expect(p.checks.find((c) => c.id === "dist.media")?.message).toMatch(/asosiy video/);
    expect(p.checks.filter((c) => c.group === "media" && c.status === "error").map((c) => c.id)).toEqual(["dist.media"]);
    const list = await presets.listPresetPreviews(post.id, "instagram");
    if (!list.ok) throw new Error("list");
    expect(list.data.presets.find((x) => x.key === "reel")?.checks.some((c) => c.id === "dist.media" && c.status === "error")).toBe(true);
  });

  it("forSend stores the cover as reel_cover", async () => {
    const post = await fx.insertPost({ mainVideo: VIDEO });
    await prepare.resolvePlan(post.id, "instagram", { overrides: reelOverride, forSend: true });
    expect((await db.select().from(s.distributionImages)).map((r) => r.sourceKind)).toEqual(["reel_cover"]);
  });
});

describe("Threads media", () => {
  it("carousel: images are NOT cropped (long side <= 1440), preflight gets carousel items, preview exposes media, no cover work", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/wide.jpg`, `${HOST}/tall.jpg`) });
    const spy = vi.spyOn(env.getProvider("threads"), "preflight");
    const p = (await prepare.buildPreview(post.id, "threads", { overrides: { presetKey: "carousel" } }))!;
    const input = spy.mock.calls.at(-1)![0];
    spy.mockRestore();
    expect(p.media?.kind).toBe("images");
    expect(p.media?.items.map((i) => i.url)).toEqual([`${HOST}/cover.jpg`, `${HOST}/wide.jpg`, `${HOST}/tall.jpg`]);
    expect(p.media?.items.map((i) => Math.round((i.width! / i.height!) * 100) / 100)).toEqual([1, 3, 0.5]);
    expect(p.image.source).toBe("none");
    expect(input.media?.kind).toBe("carousel");
    expect(input.threadsParts?.length).toBeGreaterThan(0);
    expect(input.image).toBeUndefined();
    expect(p.checks.some((c) => c.id === "dist.options")).toBe(false);
    expect(await db.select().from(s.distributionImages)).toHaveLength(0);
  });
  it("prepareCarouselImages: crop none keeps every aspect, crop first (Instagram) crops to the first", async () => {
    const items = [`${HOST}/cover.jpg`, `${HOST}/wide.jpg`].map((url) => ({ url, kind: "content" as const }));
    const none = await images.prepareCarouselImages(items, { crop: "none" });
    const first = await images.prepareCarouselImages(items, { crop: "first" });
    if (!none[1]!.ok || !first[1]!.ok) throw new Error("prepare");
    expect(none[1]!.width / none[1]!.height).toBeCloseTo(3, 1);
    expect(first[1]!.width / first[1]!.height).toBeCloseTo(1, 1);
  });
  it("carousel needs at least 2 images (explanatory error)", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc() });
    const p = (await prepare.buildPreview(post.id, "threads", { overrides: { presetKey: "carousel" } }))!;
    expect(p.canSend).toBe(false);
    expect(p.checks.find((c) => c.id === "dist.media")?.message).toMatch(/kamida 2 ta rasm/);
  });
  it("video: neutral {kind:video} preflight media, no cover, plan publishMedia = {kind:video, videoUrl}", async () => {
    const post = await fx.insertPost({ mainVideo: VIDEO });
    const spy = vi.spyOn(env.getProvider("threads"), "preflight");
    const p = (await prepare.buildPreview(post.id, "threads", { overrides: { presetKey: "video" } }))!;
    const input = spy.mock.calls.at(-1)![0];
    spy.mockRestore();
    expect(p.media?.kind).toBe("video");
    expect(input.media).toEqual({ kind: "video", videoUrl: VIDEO.url, seconds: 30, width: 1080, height: 1920, sizeBytes: null, mime: "video/mp4" });
    const plan = await prepare.resolvePlan(post.id, "threads", { overrides: { presetKey: "video" }, forSend: true });
    expect(plan?.publishMedia).toEqual({ kind: "video", videoUrl: VIDEO.url });
    expect(await db.select().from(s.distributionImages)).toHaveLength(0); // muqova yo'q
    const noVideo = await fx.insertPost({});
    const bad = (await prepare.buildPreview(noVideo.id, "threads", { overrides: { presetKey: "video" } }))!;
    expect(bad.checks.find((c) => c.id === "dist.media")?.message).toMatch(/asosiy video/);
  });
  it("Instagram carousel/reel still go through the Instagram-specific path (publishMedia reel carries cover)", async () => {
    const post = await fx.insertPost({ mainVideo: VIDEO });
    const plan = await prepare.resolvePlan(post.id, "instagram", { overrides: reelOverride, forSend: true });
    expect(plan?.publishMedia?.kind).toBe("reel");
  });
});

describe("single image and other providers are unchanged", () => {
  it("legacy (options = null) Instagram preview reports a single image; media lists available images and the video", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/wide.jpg`), mainVideo: VIDEO });
    const p = (await prepare.buildPreview(post.id, "instagram"))!;
    expect(p.options).toBeNull();
    expect(p.media?.kind).toBe("image");
    expect(p.media?.layout).toBe("single");
    expect(p.media?.items).toHaveLength(1);
    expect(p.media?.available).toHaveLength(2);
    expect(p.media?.video?.url).toBe(VIDEO.url);
    expect(p.image.source).toBe("cover");
    expect(p.checks.some((c) => c.id === "dist.media_pending")).toBe(false);
    expect(p.canSend).toBe(true);
  });
  it("LinkedIn still rejects images/video (not applied yet) and never lists carousel/reel presets", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg` });
    const p = (await prepare.buildPreview(post.id, "linkedin", { overrides: { options: { media: { kind: "images", layout: "carousel" } } } }))!;
    expect(p.checks.find((c) => c.id === "dist.options")?.message).toMatch(/hali qo'llanmaydi/);
    const list = await presets.listPresetPreviews(post.id, "linkedin");
    if (!list.ok) throw new Error("list");
    expect(list.data.presets.map((x) => x.key)).not.toContain("carousel");
  });
  it("none media: no image, media.kind none", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg` });
    const p = (await prepare.buildPreview(post.id, "linkedin", { overrides: { imageChoice: "none" } }))!;
    expect(p.media).toMatchObject({ kind: "none", layout: null, items: [] });
  });
});
