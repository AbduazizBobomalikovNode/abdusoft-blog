import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { migrateTestDb } from "../../../test/migrate-test-db.js";

vi.hoisted(() => {
  process.env.DISTRIBUTION_ENABLED = "true";
  process.env.API_ORIGIN = "https://api.example.test";
  process.env.WEB_ORIGIN = "https://blog.example.test";
});

/** Instagram karusel/Reel: runner (processing, muddat, progress, tiklash) va rasm keshi tozalash (2-faza, 2–3-bosqich). Hamma so'rov soxta fetch orqali. */

let runner: typeof import("./runner.js");
let tick: typeof import("./tick.js");
let actions: typeof import("./actions.js");
let env: typeof import("./env.js");
let images: typeof import("./images.js");
let fx: typeof import("./fixtures.js");
let sup: typeof import("./test-support.js");
let store: typeof import("../../media/store.js");
let db: typeof import("../../../db/index.js").db;
let s: typeof import("../../../db/schema.js");
let mock: ReturnType<typeof import("./test-support.js").createPlatformMock>;
const T0 = Date.parse("2026-11-26T10:00:00Z");
let nowMs = T0;
const now = () => new Date(nowMs);
const HOST = "https://blog.example.test/uploads";
const GRAPH = "/v27.0";

const loader: Parameters<typeof images.setSocialImageLoader>[0] = async (url) => {
  const hue = [...url].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 200, 0) + 30;
  const buffer = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: { r: hue, g: 255 - hue, b: (hue * 7) % 255 } } }).jpeg().toBuffer();
  const meta = { bytes: buffer.byteLength, width: 1000, height: 1000, format: "jpeg" as const };
  return { ok: true, url, buffer, original: { ...meta, animated: false }, sent: meta };
};
const doc = (...srcs: string[]) => ({ type: "doc", content: srcs.map((src) => ({ type: "image", attrs: { src, alt: "alt" } })) });
const VIDEO = { url: `${HOST}/main.mp4`, posterUrl: `${HOST}/poster.png`, width: 1080, height: 1920, seconds: 30, mime: "video/mp4" as const };
const rowOf = async (id: string) => (await db.select().from(s.distributions).where(eq(s.distributions.id, id)))[0]!;
const A = () => fx.ADMIN_ACTOR;

beforeAll(async () => {
  await migrateTestDb();
  runner = await import("./runner.js");
  tick = await import("./tick.js");
  actions = await import("./actions.js");
  env = await import("./env.js");
  images = await import("./images.js");
  fx = await import("./fixtures.js");
  sup = await import("./test-support.js");
  store = await import("../../media/store.js");
  ({ db } = await import("../../../db/index.js"));
  s = await import("../../../db/schema.js");
  mock = sup.createPlatformMock();
  env.setDistributionFetch(mock.fetch);
  env.setDistributionClock(now);
  env.setDistributionSleep(async () => undefined);
});
afterAll(async () => {
  for (const i of await db.select().from(s.distributionImages)) await store.deleteStoredFile(i.storageKey);
  env.setDistributionFetch(null);
  env.setDistributionClock(null);
  images.setSocialImageLoader(null);
});
beforeEach(async () => {
  nowMs = T0;
  mock.reset();
  for (const i of await db.select().from(s.distributionImages)) await store.deleteStoredFile(i.storageKey);
  await fx.clearAll();
  images.setSocialImageLoader(loader);
  await fx.insertAccount("instagram", now());
});

/** Meta soxtasi: har `IG1/media` chaqiruvi yangi id (7001, 7002, ...); `status` — konteyner holati; `failMediaAt` — n-chaqiruvda 5xx emas, `transient` (code 2). */
function meta(opts: { status?: () => string; failMediaAt?: number } = {}) {
  let created = 0;
  const state = { created: () => created };
  mock.use((c) => {
    if (c.host !== "graph.facebook.com") return undefined;
    if (c.path === `${GRAPH}/IG1/media` && c.method === "POST") {
      created += 1;
      if (opts.failMediaAt === created) return new Response(JSON.stringify({ error: { message: "temporary", code: 2 } }), { status: 500, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ id: String(7000 + created) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (c.method === "GET" && /^\/v27\.0\/70\d\d$/.test(c.path)) return new Response(JSON.stringify({ id: "x", status_code: opts.status?.() ?? "FINISHED", status: "Meta: video processing failed" }), { status: 200, headers: { "content-type": "application/json" } });
    return undefined;
  });
  return state;
}

async function queue(kind: "carousel" | "reel", over: Parameters<typeof fx.insertPost>[0] = {}) {
  const post = await fx.insertPost(kind === "carousel" ? { coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/a.jpg`, `${HOST}/b.jpg`), ...over } : { mainVideo: VIDEO, ...over });
  const r = await actions.sendNow(A(), post.id, "instagram", { presetKey: kind });
  if (!r.ok) throw new Error(r.error.message);
  return r.data.id;
}
const mediaPosts = () => mock.calls.filter((c) => c.method === "POST" && new URL(c.url).pathname === `${GRAPH}/IG1/media`);

describe("carousel through the runner", () => {
  it("children -> parent -> poll -> media_publish; sent; progress cleared", async () => {
    meta();
    const id = await queue("carousel");
    expect(await runner.runDistribution(id, now())).toBe("sent");
    const form = mediaPosts().map((c) => Object.fromEntries(new URLSearchParams(String(c.body))));
    expect(form).toHaveLength(4);
    expect(form[0]).toMatchObject({ is_carousel_item: "true" });
    expect(form[3]).toMatchObject({ media_type: "CAROUSEL", children: "7001,7002,7003" });
    expect(await rowOf(id)).toMatchObject({ status: "sent", step: null, partial: null, attempts: 1 });
  });

  it("a child failure keeps created children (step children); the retry creates only the missing ones", async () => {
    const m = meta({ failMediaAt: 3 });
    const id = await queue("carousel");
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect(await rowOf(id)).toMatchObject({ status: "scheduled", step: "children", partial: { childIds: "7001,7002" }, attempts: 1 });
    expect(m.created()).toBe(3);
    nowMs += 120_000;
    mock.calls.length = 0;
    expect(await runner.runDistribution(id, now())).toBe("sent");
    // 3-element karusel: faqat 3-child (7004) + ota konteyner; birinchi ikkitasi qayta yaratilmaydi.
    const forms = mediaPosts().map((c) => Object.fromEntries(new URLSearchParams(String(c.body))));
    expect(forms).toHaveLength(2);
    expect(forms[1]).toMatchObject({ media_type: "CAROUSEL", children: "7001,7002,7004" });
  });
});

describe("processing (Reel IN_PROGRESS)", () => {
  it("reschedules ~60 s later WITHOUT consuming an attempt; keeps the container; later FINISHED publishes the same container", async () => {
    let status = "IN_PROGRESS";
    meta({ status: () => status });
    const id = await queue("reel");
    expect(await runner.runDistribution(id, now())).toBe("retry");
    const r1 = await rowOf(id);
    expect(r1).toMatchObject({ status: "scheduled", attempts: 0, step: "poll", partial: { containerId: "7001", containerCreatedAt: now().toISOString() } });
    expect(r1.nextAttemptAt!.getTime()).toBe(T0 + 60_000);
    // 60 s dan oldin olinmaydi
    expect(await runner.runDueDistributions(now())).toBe(0);
    nowMs += 60_000;
    status = "FINISHED";
    mock.calls.length = 0;
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(mediaPosts()).toHaveLength(0);
    expect(mock.calls.find((c) => c.url.endsWith("/IG1/media_publish"))).toBeTruthy();
    expect(await rowOf(id)).toMatchObject({ status: "sent", attempts: 1 });
  });

  it("repeated processing never reaches the attempt limit", async () => {
    meta({ status: () => "IN_PROGRESS" });
    const id = await queue("reel");
    for (let i = 0; i < 7; i++) {
      expect(await runner.runDistribution(id, now())).toBe("retry");
      nowMs += 60_000;
    }
    expect((await rowOf(id)).attempts).toBe(0);
  });

  it("after 30 minutes since containerCreatedAt -> failed (container kept for a later retry)", async () => {
    let status = "IN_PROGRESS";
    meta({ status: () => status });
    const id = await queue("reel");
    expect(await runner.runDistribution(id, now())).toBe("retry");
    nowMs += 29 * 60_000;
    expect(await runner.runDistribution(id, now())).toBe("retry");
    nowMs += 90_000;
    expect(await runner.runDistribution(id, now())).toBe("failed");
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "failed", lastErrorMessage: runner.PROCESSING_DEADLINE_MESSAGE });
    expect(row.partial).toMatchObject({ containerId: "7001" });
    // Retry shu konteynerdan davom etadi (yangisi yaratilmaydi).
    const r = await actions.retry(A(), id);
    if (!r.ok) throw new Error(r.error.message);
    status = "FINISHED";
    mock.calls.length = 0;
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(mediaPosts()).toHaveLength(0);
  });

  it("ERROR fails with Meta's message and drops the container; EXPIRED drops it too (retry creates a NEW container)", async () => {
    for (const code of ["ERROR", "EXPIRED"]) {
      mock.reset();
      await fx.clearAll();
      await fx.insertAccount("instagram", now());
      meta({ status: () => code });
      const id = await queue("reel");
      expect(await runner.runDistribution(id, now())).toBe("failed");
      const row = await rowOf(id);
      expect(row.status).toBe("failed");
      expect(row.partial?.containerId).toBeUndefined();
      if (code === "ERROR") expect(row.lastErrorMessage).toContain("video processing failed");
    }
  });
});

describe("progress safety and recovery", () => {
  it("onProgress does not touch updatedAt; a lost claim stops the run and nothing is overwritten (row stays sending)", async () => {
    meta();
    const id = await queue("reel");
    const before = await rowOf(id);
    let stolen = false;
    mock.use(async (c) => {
      // Konteyner yaratilgach (javobdan oldin) boshqa urinish qatorni egallaydi: `updatedAt` o'zgaradi.
      if (!stolen && c.path === `${GRAPH}/IG1/media`) {
        stolen = true;
        await db.update(s.distributions).set({ updatedAt: new Date(T0 + 5_000) }).where(eq(s.distributions.id, id));
      }
      return undefined;
    });
    await runner.runDistribution(id, now());
    const row = await rowOf(id);
    // Eski urinishning kech natijasi yangi urinishni bosib ketmadi: qator `sending`da qoldi (`failed`ga o'tmadi), step/partial yozilmadi,
    // xato yozuvi ham yo'q. (Qaytgan RunOutcome qatorning holati emas, shuning uchun u tekshirilmaydi.)
    expect(row).toMatchObject({ status: "sending", step: null, partial: null, lastErrorKind: null });
    expect(row.updatedAt.getTime()).toBe(T0 + 5_000);
    expect(before.status).toBe("scheduled");
  });

  it("onProgress keeps the claim stamp (updatedAt) while writing step/partial", async () => {
    let seen: Date | null = null;
    meta({ status: () => "IN_PROGRESS" });
    mock.use(async (c) => {
      if (c.method === "GET" && /\/70\d\d$/.test(c.path) && !seen) {
        const [r] = await db.select().from(s.distributions);
        seen = r!.updatedAt;
        expect(r).toMatchObject({ status: "sending", step: "poll", partial: { containerId: "7001" } });
      }
      return undefined;
    });
    const id = await queue("reel");
    await runner.runDistribution(id, now());
    expect(seen).not.toBeNull();
    expect(seen!.getTime()).toBe(T0);
    void id;
  });

  /** Haqiqiy kod yo'li: so'rov uchish paytida (deploy kesishuvi kabi) jarayon to'xtaydi — `step`ni runner'ning o'zi yozgan. */
  const interruptedAt = async (when: (c: { path: string; method: string; body?: unknown }) => boolean, kind: "carousel" | "reel", status = "IN_PROGRESS") => {
    meta({ status: () => status });
    let flipped = 0;
    let snap: typeof s.distributions.$inferSelect | undefined;
    mock.use(async (c) => {
      if (!flipped && when(c as never)) {
        flipped = await runner.recoverInterruptedDistributions(now(), true);
        snap = (await db.select().from(s.distributions))[0];
      }
      return undefined;
    });
    const id = await queue(kind);
    await runner.runDistribution(id, now());
    expect(flipped).toBe(1);
    return snap!; // qatorning tiklashdan KEYINGI holati (eski urinishning kech natijasi alohida mavzu)
  };

  it("restart while children/container/poll was the LAST step the runner wrote -> scheduled with partial kept; at publish -> needs_checking", async () => {
    const poll = await interruptedAt((c) => c.method === "GET" && /\/70\d\d$/.test(c.path), "reel");
    expect(poll).toMatchObject({ status: "scheduled", step: "poll", partial: { containerId: "7001" } });
    await fx.clearAll();
    await fx.insertAccount("instagram", now());
    mock.reset();
    let n = 0;
    const children = await interruptedAt((c) => c.method === "POST" && c.path === `${GRAPH}/IG1/media` && ++n === 2, "carousel");
    expect(children).toMatchObject({ status: "scheduled", step: "children", partial: { childIds: "7001" } });
    await fx.clearAll();
    await fx.insertAccount("instagram", now());
    mock.reset();
    const publish = await interruptedAt((c) => c.path === `${GRAPH}/IG1/media_publish`, "reel", "FINISHED");
    expect(publish).toMatchObject({ status: "needs_checking", lastErrorKind: "outcome_unknown" });
  });

  it("a fresh sending row and a sending row with no step are handled safely (fresh untouched; stale unknown -> needs_checking)", async () => {
    const post = await fx.insertPost();
    const [fresh] = await db.insert(s.distributions).values({ postId: post.id, provider: "instagram", status: "sending", step: "poll", updatedAt: new Date(T0 - 60_000) }).returning();
    const post2 = await fx.insertPost();
    const [unknown] = await db.insert(s.distributions).values({ postId: post2.id, provider: "instagram", status: "sending", step: null, updatedAt: new Date(T0 - 25 * 60_000) }).returning();
    expect(await runner.recoverInterruptedDistributions(now())).toBe(1);
    expect((await rowOf(fresh!.id)).status).toBe("sending");
    expect(await rowOf(unknown!.id)).toMatchObject({ status: "needs_checking" });
  });

  it("a non-Instagram row carrying an old poll/container step (written before the Instagram-only rule) still goes to needs_checking", async () => {
    const post = await fx.insertPost();
    const [d] = await db.insert(s.distributions).values({ postId: post.id, provider: "threads", status: "sending", step: "poll", partial: { containerId: "9001" }, updatedAt: new Date(T0 - 25 * 60_000) }).returning();
    expect(await runner.recoverInterruptedDistributions(now())).toBe(1);
    expect(await rowOf(d!.id)).toMatchObject({ status: "needs_checking", lastErrorKind: "outcome_unknown" });
  });
});

describe("recovery: Threads rows", () => {
  it("a Threads row with contentKey at a safe step is rescheduled; the same row at publish goes to needs_checking", async () => {
    const post = await fx.insertPost();
    const post2 = await fx.insertPost();
    const [safe] = await db.insert(s.distributions).values({ postId: post.id, provider: "threads", status: "sending", step: "container", partial: { containerId: "9001", contentKey: "k" }, updatedAt: new Date(T0 - 25 * 60_000) }).returning();
    const [pub] = await db.insert(s.distributions).values({ postId: post2.id, provider: "threads", status: "sending", step: "publish", partial: { containerId: "9002", contentKey: "k" }, updatedAt: new Date(T0 - 25 * 60_000) }).returning();
    expect(await runner.recoverInterruptedDistributions(now())).toBe(2);
    expect(await rowOf(safe!.id)).toMatchObject({ status: "scheduled", step: "container" });
    expect(await rowOf(pub!.id)).toMatchObject({ status: "needs_checking" });
  });
});

describe("stale container safety (Instagram cannot delete)", () => {
  /** Eski `meta()` hisoblagichi davom etadi (yangi id'lar 7005+); faqat holat FINISHED bo'ladi. */
  const finished = () => mock.use((c) => (c.method === "GET" && /^\/v27\.0\/70\d\d$/.test(c.path) ? new Response(JSON.stringify({ id: "x", status_code: "FINISHED" }), { status: 200, headers: { "content-type": "application/json" } }) : undefined));
  const form = (c: { body?: unknown }) => Object.fromEntries(new URLSearchParams(String(c.body)));
  /** Karuselni 30 daqiqalik muddatda `failed` qiladi (konteyner 7004, child'lar 7001-7003 saqlanadi). */
  async function failedCarousel() {
    const m = meta({ status: () => "IN_PROGRESS" });
    const id = await queue("carousel");
    expect(await runner.runDistribution(id, now())).toBe("retry");
    nowMs += 31 * 60_000;
    expect(await runner.runDistribution(id, now())).toBe("failed");
    expect(await rowOf(id)).toMatchObject({ status: "failed", partial: { containerId: "7004", childIds: "7001,7002,7003" } });
    return { id, m };
  }

  it("caption changed behind the saved container (resume would publish the OLD caption) -> the retry builds NEW children + container with the new caption", async () => {
    const { id } = await failedCarousel();
    await db.update(s.distributions).set({ text: "Yangi caption" }).where(eq(s.distributions.id, id)); // saveDraft'ni chetlab: faqat barmoq izi himoyasi
    const r = await actions.retry(A(), id);
    if (!r.ok) throw new Error(r.error.message);
    mock.calls.length = 0;
    finished();
    expect(await runner.runDistribution(id, now())).toBe("sent");
    const forms = mediaPosts().map(form);
    expect(forms).toHaveLength(4);
    expect(forms[3]).toMatchObject({ media_type: "CAROUSEL", caption: "Yangi caption" });
    expect(String(mock.calls.find((c) => c.url.endsWith("/IG1/media_publish"))!.body)).toContain("creation_id=7008");
  });

  it("carousel switched to a reel behind the saved container -> the old carousel is NOT published; a reel container is created", async () => {
    const { id } = await failedCarousel();
    const [row] = await db.select().from(s.distributions).where(eq(s.distributions.id, id));
    await db.update(s.posts).set({ mainVideo: VIDEO } as never).where(eq(s.posts.id, row!.postId)).catch(() => undefined);
    const reel = (await import("@blog/shared")).findDistributionPreset("instagram", "reel");
    await db.update(s.distributions).set({ presetKey: "reel", options: reel!.options as never }).where(eq(s.distributions.id, id));
    const r = await actions.retry(A(), id);
    if (!r.ok) throw new Error(r.error.message);
    mock.calls.length = 0;
    finished();
    await runner.runDistribution(id, now());
    expect(mediaPosts().map(form).some((f) => f.media_type === "REELS")).toBe(true);
    expect(String(mock.calls.find((c) => c.url.endsWith("/IG1/media_publish"))?.body ?? "")).not.toContain("creation_id=7004");
  });

  it("saveDraft clears step/partial when the text really changes, keeps them when it does not", async () => {
    const { id } = await failedCarousel();
    const row = await rowOf(id);
    const same = await actions.saveDraft(A(), row.postId, "instagram", { text: row.text });
    if (!same.ok) throw new Error(same.error.message);
    expect((await rowOf(id)).partial).toMatchObject({ containerId: "7004" });
    const changed = await actions.saveDraft(A(), row.postId, "instagram", { text: "Boshqa matn" });
    if (!changed.ok) throw new Error(changed.error.message);
    expect(await rowOf(id)).toMatchObject({ step: null, partial: null });
  });

  it("changed content + stored step publish -> needs_checking, nothing is created", async () => {
    meta({ status: () => "FINISHED" });
    mock.use((c) => (c.path === `${GRAPH}/IG1/media_publish` ? new Response(JSON.stringify({ error: { message: "bad", code: 100 } }), { status: 400, headers: { "content-type": "application/json" } }) : undefined));
    const id = await queue("carousel");
    expect(await runner.runDistribution(id, now())).toBe("failed");
    expect(await rowOf(id)).toMatchObject({ status: "failed", step: "publish" });
    await db.update(s.distributions).set({ text: "Boshqa caption" }).where(eq(s.distributions.id, id));
    const r = await actions.retry(A(), id);
    if (!r.ok) throw new Error(r.error.message);
    mock.calls.length = 0;
    expect(await runner.runDistribution(id, now())).toBe("needs_checking");
    expect(mediaPosts()).toHaveLength(0);
    expect(mock.calls.some((c) => c.url.endsWith("/IG1/media_publish"))).toBe(false);
  });

  it("parent container rejected with 4xx drops the children (they would be stuck); the retry recreates them", async () => {
    meta();
    mock.use((c) => (c.method === "POST" && c.path === `${GRAPH}/IG1/media` && String(c.body).includes("media_type=CAROUSEL") ? new Response(JSON.stringify({ error: { message: "bad children", code: 100 } }), { status: 400, headers: { "content-type": "application/json" } }) : undefined));
    const id = await queue("carousel");
    expect(await runner.runDistribution(id, now())).toBe("failed");
    const row = await rowOf(id);
    expect(row.partial?.childIds).toBeUndefined();
    expect(row.partial?.containerId).toBeUndefined();
  });

  it("ERROR status drops the children as well as the container", async () => {
    meta({ status: () => "ERROR" });
    const id = await queue("carousel");
    expect(await runner.runDistribution(id, now())).toBe("failed");
    const row = await rowOf(id);
    expect(row.partial?.childIds).toBeUndefined();
    expect(row.partial?.containerId).toBeUndefined();
  });

  it("stored ids older than ~23 h are not reused (children expire after 24 h)", async () => {
    const { id } = await failedCarousel();
    nowMs += 24 * 3600_000;
    const r = await actions.retry(A(), id);
    if (!r.ok) throw new Error(r.error.message);
    mock.calls.length = 0;
    finished();
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(mediaPosts()).toHaveLength(4);
  });

  it("a resumed attempt records step 'poll' before waiting (restart during processing reschedules)", async () => {
    let status = "IN_PROGRESS";
    meta({ status: () => status });
    const id = await queue("reel");
    expect(await runner.runDistribution(id, now())).toBe("retry");
    nowMs += 60_000;
    let seen: string | null | undefined;
    mock.use(async (c) => {
      if (seen === undefined && c.method === "GET" && /\/70\d\d$/.test(c.path)) seen = (await rowOf(id)).step;
      return undefined;
    });
    status = "FINISHED";
    await runner.runDistribution(id, now());
    expect(seen).toBe("poll");
  });

  it("a transient image-preparation failure while a container is processing does not fail the row (reschedules, container kept)", async () => {
    meta({ status: () => "IN_PROGRESS" });
    const id = await queue("carousel");
    expect(await runner.runDistribution(id, now())).toBe("retry");
    nowMs += 60_000;
    await db.delete(s.distributionImages); // keshni bekor qiladi: media qayta yuklanadi
    images.setSocialImageLoader(async (url) => ({ ok: false, url, error: "fetch failed" }) as never);
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect(await rowOf(id)).toMatchObject({ status: "scheduled", attempts: 0, partial: { containerId: "7004" } });
  });
});

describe("tick: distribution image cache cleanup", () => {
  const put = async (postId: string, tag: string, lastUsedAt: Date) => {
    const buffer = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: tag.length * 20, g: 5, b: 5 } } }).jpeg().toBuffer();
    const stored = await store.storeProcessedFile({ buffer, ext: "jpg", mime: "image/jpeg", width: 10, height: 10 });
    await db.insert(s.distributionImages).values({ postId, sourceKind: "content", sourceUrl: `${HOST}/${tag}.jpg`, fingerprint: tag, storageKey: stored.key, url: stored.url, width: 10, height: 10, sizeBytes: buffer.byteLength, lastUsedAt });
    return stored.key;
  };

  it("deletes rows (and stored files) unused for > 48 h unless the post has a scheduled/sending distribution", async () => {
    const old = new Date(T0 - 49 * 3_600_000);
    const recent = new Date(T0 - 47 * 3_600_000);
    const p1 = await fx.insertPost();
    const p2 = await fx.insertPost();
    const oldKey = await put(p1.id, "old", old);
    const recentKey = await put(p1.id, "recent", recent);
    const activeKey = await put(p2.id, "active-old", old);
    await db.insert(s.distributions).values({ postId: p2.id, provider: "instagram", status: "scheduled", scheduledAt: new Date(T0 + 3_600_000) });
    const res = await tick.runDistributionTick(now());
    expect(res.imagesCleaned).toBe(1);
    expect((await db.select().from(s.distributionImages)).map((r) => r.fingerprint).sort()).toEqual(["active-old", "recent"]);
    expect(await store.headStored(oldKey)).toBeNull();
    expect(await store.headStored(recentKey)).not.toBeNull();
    expect(await store.headStored(activeKey)).not.toBeNull();
    // Faol tarqatish tugagach (sent) keyingi tick uni ham tozalaydi.
    await db.update(s.distributions).set({ status: "sent" }).where(eq(s.distributions.postId, p2.id));
    expect(await tick.cleanupDistributionImages(now())).toBe(1);
  });
});
