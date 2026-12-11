import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { migrateTestDb } from "../../../test/migrate-test-db.js";

vi.hoisted(() => {
  process.env.DISTRIBUTION_ENABLED = "true";
  process.env.API_ORIGIN = "https://api.example.test";
  process.env.WEB_ORIGIN = "https://blog.example.test";
});

/** X media (4-faza): rasmlar, chunked video (saqlashdan Range o'qish), resume/processing/tiklash, havola javobi. Hamma so'rov soxta fetch orqali. */

let runner: typeof import("./runner.js");
let actions: typeof import("./actions.js");
let env: typeof import("./env.js");
let images: typeof import("./images.js");
let prepare: typeof import("./prepare.js");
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
const MB = 1024 * 1024;
const KEY_DIR = "upload-video/xtest";
const A = () => fx.ADMIN_ACTOR;
const rowOf = async (id: string) => (await db.select().from(s.distributions).where(eq(s.distributions.id, id)))[0]!;
const pathOf = (c: { url: string }) => new URL(c.url).pathname;
const doc = (...srcs: string[]) => ({ type: "doc", content: srcs.map((src) => ({ type: "image", attrs: { src, alt: "alt" } })) });
const bodyStr = (c: { body: string | Uint8Array | undefined }) => (typeof c.body === "string" ? c.body : Buffer.from(c.body ?? new Uint8Array()).toString("latin1"));
const segmentOf = (c: { body: string | Uint8Array | undefined }) => /name="segment_index"\r\n\r\n(\d+)\r\n/.exec(bodyStr(c))?.[1];
const tweets = () => mock.calls.filter((c) => pathOf(c) === "/2/tweets" && c.method === "POST").map((c) => JSON.parse(bodyStr(c)) as { text: string; media?: { media_ids: string[] }; reply?: { in_reply_to_tweet_id: string } });
const calls = (re: RegExp) => mock.calls.filter((c) => re.test(pathOf(c)));
let fileN = 0;

/** 9 MiB soxta video faylini mahalliy saqlashga yozadi (R2 o'chiq: `readStoredRange` mahalliy fayldan o'qiydi). */
async function videoFile(size = 9 * MB): Promise<{ key: string; size: number }> {
  fileN += 1;
  const key = `${KEY_DIR}/v${fileN}.mp4`;
  const full = path.join(store.uploadsDir, key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, Buffer.alloc(size, 7));
  return { key, size };
}
const mainVideo = (key: string, over: Record<string, unknown> = {}) => ({ source: "upload" as const, key, url: `${HOST}/${key}`, posterUrl: null, width: 1280, height: 720, seconds: 60, mime: "video/mp4" as const, ...over });

/** X media serveri: INIT id'lari vid-1, vid-2...; `statuses` — STATUS javoblari; `failAppend` — shu segmentda bir martalik 503. */
function xMedia(opts: { statuses?: () => Record<string, unknown> | undefined; failAppend?: { seg: number; times: number }; finalizeInfo?: Record<string, unknown> } = {}) {
  const st = { inits: 0, fail: opts.failAppend ? { ...opts.failAppend } : null };
  mock.use((c) => {
    if (c.host !== "api.x.com") return undefined;
    if (c.path === "/2/media/upload/initialize") return new Response(JSON.stringify({ data: { id: `vid-${++st.inits}` } }), { status: 200, headers: { "content-type": "application/json" } });
    if (/\/append$/.test(c.path)) {
      if (st.fail && st.fail.times > 0 && Number(segmentOf(c)) === st.fail.seg) {
        st.fail.times -= 1;
        return new Response(JSON.stringify({ title: "Service Unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/\/finalize$/.test(c.path)) return new Response(JSON.stringify({ data: { id: "vid-1", ...(opts.finalizeInfo ? { processing_info: opts.finalizeInfo } : {}) } }), { status: 200, headers: { "content-type": "application/json" } });
    if (c.path === "/2/media/upload" && c.method === "GET") {
      const info = opts.statuses?.();
      return new Response(JSON.stringify({ data: { id: "vid-1", ...(info ? { processing_info: info } : {}) } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return undefined;
  });
  return st;
}

beforeAll(async () => {
  await migrateTestDb();
  runner = await import("./runner.js");
  actions = await import("./actions.js");
  env = await import("./env.js");
  images = await import("./images.js");
  prepare = await import("./prepare.js");
  fx = await import("./fixtures.js");
  sup = await import("./test-support.js");
  store = await import("../../media/store.js");
  ({ db } = await import("../../../db/index.js"));
  s = await import("../../../db/schema.js");
  mock = sup.createPlatformMock();
  env.setDistributionFetch(mock.fetch);
  env.setDistributionClock(now);
  env.setDistributionSleep(async () => undefined);
  images.setSocialImageLoader((url) => sup.fakePreparedImage(url, 1000, 800));
});
afterAll(async () => {
  await rm(path.join(store.uploadsDir, KEY_DIR), { recursive: true, force: true });
  env.setDistributionFetch(null);
  env.setDistributionClock(null);
  images.setSocialImageLoader(null);
});
beforeEach(async () => {
  nowMs = T0;
  mock.reset();
  vi.restoreAllMocks();
  await fx.clearAll();
  await fx.insertAccount("x", now());
});

async function queue(preset: "images" | "video" | null, over: Parameters<typeof fx.insertPost>[0] = {}, input: Record<string, unknown> = {}) {
  const post = await fx.insertPost(over);
  const r = await actions.sendNow(A(), post.id, "x", { ...(preset ? { presetKey: preset } : {}), ...input });
  if (!r.ok) throw new Error(r.error.message);
  return { id: r.data.id, postId: post.id };
}

describe("X video through the runner", () => {
  it("INIT -> 3 APPEND (4+4+1 MiB, Range reads) -> FINALIZE -> tweet with media_ids; no media-less regression; row cleared", async () => {
    const v = await videoFile();
    xMedia();
    const ranges: number[] = [];
    const readRange = store.readStoredRange;
    const spy = vi.spyOn(store, "readStoredRange").mockImplementation(async (k, o, l) => {
      ranges.push(l);
      return readRange(k, o, l);
    });
    const readWhole = vi.spyOn(store, "readStoredFile");
    const { id } = await queue("video", { mainVideo: mainVideo(v.key) });
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(calls(/\/append$/).map(segmentOf)).toEqual(["0", "1", "2"]);
    expect(calls(/\/initialize$/)).toHaveLength(1);
    expect(tweets()).toHaveLength(1);
    expect(tweets()[0]!.media).toEqual({ media_ids: ["vid-1"] });
    // Oqim: butun fayl o'qilmadi; har bir o'qish <= 4 MiB
    expect(readWhole).not.toHaveBeenCalled();
    const bodyReads = ranges.filter((l) => l >= 1 * MB);
    expect(bodyReads).toEqual([4 * MB, 4 * MB, 1 * MB]);
    expect(Math.max(...ranges)).toBeLessThanOrEqual(4 * MB);
    spy.mockRestore();
    expect(await rowOf(id)).toMatchObject({ status: "sent", step: null, partial: null, attempts: 1 });
  });

  it("a segment failure -> scheduled retry with step upload + media_id/nextSegment; the retry continues (no second INIT, segment 0 not re-sent)", async () => {
    const v = await videoFile();
    const st = xMedia({ failAppend: { seg: 1, times: 1 } });
    const { id } = await queue("video", { mainVideo: mainVideo(v.key) });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect(await rowOf(id)).toMatchObject({ status: "scheduled", step: "upload", attempts: 1, partial: { mediaId: "vid-1", nextSegment: "1" } });
    expect(tweets()).toHaveLength(0);
    nowMs += 120_000;
    mock.calls.length = 0;
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(st.inits).toBe(1);
    expect(calls(/\/initialize$/)).toHaveLength(0);
    expect(calls(/\/append$/).map(segmentOf)).toEqual(["1", "2"]);
    expect(tweets()[0]!.media).toEqual({ media_ids: ["vid-1"] });
    expect(await rowOf(id)).toMatchObject({ status: "sent", step: null, partial: null });
  });

  it("STATUS timeout -> `processing`: rescheduled ~60 s later WITHOUT consuming an attempt; the later run only polls STATUS (no re-upload, no duplicate)", async () => {
    const v = await videoFile(5 * MB);
    let state: Record<string, unknown> | undefined = { state: "in_progress", check_after_secs: 1 };
    xMedia({ statuses: () => state, finalizeInfo: { state: "pending", check_after_secs: 1 } });
    const { id } = await queue("video", { mainVideo: mainVideo(v.key) });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    const r1 = await rowOf(id);
    expect(r1).toMatchObject({ status: "scheduled", attempts: 0, step: "poll", partial: { mediaId: "vid-1", uploadFinalized: "1", containerCreatedAt: now().toISOString() }, lastErrorKind: "processing" });
    expect(r1.nextAttemptAt!.getTime()).toBe(T0 + 60_000);
    expect(await runner.runDueDistributions(now())).toBe(0);
    nowMs += 60_000;
    state = undefined; // tayyor
    mock.calls.length = 0;
    expect(await runner.runDueDistributions(now())).toBe(1);
    expect(calls(/\/(initialize|append|finalize)$/)).toHaveLength(0);
    expect(tweets()).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ status: "sent", partial: null, attempts: 1 });
  });

  it("STATUS stuck past 30 minutes -> failed with the X-specific message (still no duplicate upload)", async () => {
    const v = await videoFile(5 * MB);
    xMedia({ statuses: () => ({ state: "in_progress", check_after_secs: 1 }), finalizeInfo: { state: "pending", check_after_secs: 1 } });
    const { id } = await queue("video", { mainVideo: mainVideo(v.key) });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    nowMs += 31 * 60_000;
    expect(await runner.runDistribution(id, now())).toBe("failed");
    const row = await rowOf(id);
    expect(row.lastErrorMessage).toContain("X videosi 30 daqiqada");
    expect(calls(/\/initialize$/)).toHaveLength(1);
  });

  it("STATUS failed -> failed, partial cleared; no tweet", async () => {
    const v = await videoFile(5 * MB);
    xMedia({ statuses: () => ({ state: "failed", error: { message: "bad codec" } }), finalizeInfo: { state: "pending", check_after_secs: 1 } });
    const { id } = await queue("video", { mainVideo: mainVideo(v.key) });
    expect(await runner.runDistribution(id, now())).toBe("failed");
    expect(await rowOf(id)).toMatchObject({ status: "failed", partial: null });
    expect(tweets()).toHaveLength(0);
  });

  it("render-source video (no key) is streamed by the key taken from its own-media URL; the unknown codec only warns", async () => {
    const v = await videoFile(5 * MB);
    xMedia();
    const post = await fx.insertPost({ mainVideo: mainVideo(v.key, { source: "render", key: undefined, url: `https://api.example.test/uploads/${v.key}` }) });
    const plan = await prepare.buildPreview(post.id, "x", { overrides: { presetKey: "video" } });
    expect(plan?.checks.find((c) => c.id === "media.codec")?.status).toBe("warn");
    expect(plan?.checks.some((c) => c.status === "error" && c.group === "media")).toBe(false);
    expect(plan?.media).toMatchObject({ kind: "video", video: { seconds: 60 } });
    const r = await actions.sendNow(A(), post.id, "x", { presetKey: "video" });
    if (!r.ok) throw new Error(r.error.message);
    expect(await runner.runDistribution(r.data.id, now())).toBe("sent");
    expect(calls(/\/append$/)).toHaveLength(2);
  });

  it("preflight blocks a too-long video and a missing/unreadable file; sending is refused", async () => {
    const v = await videoFile(2 * MB);
    const post = await fx.insertPost({ mainVideo: mainVideo(v.key, { seconds: 200 }) });
    const pv = await prepare.buildPreview(post.id, "x", { overrides: { presetKey: "video" } });
    expect(pv).toMatchObject({ canSend: false });
    expect(pv?.checks.find((c) => c.id === "media.duration")?.status).toBe("error");
    expect(pv?.checks.find((c) => c.id === "config.cost.media")?.status).toBe("warn");
    const gone = await fx.insertPost({ mainVideo: mainVideo(`${KEY_DIR}/missing.mp4`) });
    const pv2 = await prepare.buildPreview(gone.id, "x", { overrides: { presetKey: "video" } });
    expect(pv2?.canSend).toBe(false);
    expect(pv2?.checks.find((c) => c.id === "dist.media")?.status).toBe("error");
    const none = await fx.insertPost();
    expect((await prepare.buildPreview(none.id, "x", { overrides: { presetKey: "video" } }))?.checks.find((c) => c.id === "dist.media")?.message).toContain("asosiy video kerak");
  });
});

describe("X images (2-4) through the runner", () => {
  const four = { coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/a.jpg`, `${HOST}/b.jpg`, `${HOST}/c.jpg`, `${HOST}/d.jpg`) };

  it("auto-picks at most 4 post images, uploads each (no public URL stored), one tweet with 4 media_ids", async () => {
    const { id } = await queue("images", four);
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(calls(/^\/2\/media\/upload$/).filter((c) => c.method === "POST")).toHaveLength(4);
    expect(tweets()).toHaveLength(1);
    expect(tweets()[0]!.media!.media_ids).toEqual(["media-1", "media-1", "media-1", "media-1"]);
    expect(await db.select().from(s.distributionImages)).toHaveLength(0);
    expect(await rowOf(id)).toMatchObject({ status: "sent", step: null, partial: null });
  });

  it("an upload failure keeps uploaded ids; the retry uploads only the rest", async () => {
    let n = 0;
    mock.use((c) => {
      if (c.host === "api.x.com" && c.path === "/2/media/upload" && c.method === "POST") {
        n += 1;
        if (n === 3) return new Response(JSON.stringify({ title: "Bad Gateway" }), { status: 502, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ data: { id: `m${n}` } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return undefined;
    });
    const { id } = await queue("images", four);
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect(await rowOf(id)).toMatchObject({ status: "scheduled", step: "media", partial: { mediaIds: "m1,m2" } });
    nowMs += 120_000;
    mock.calls.length = 0;
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(calls(/^\/2\/media\/upload$/).filter((c) => c.method === "POST")).toHaveLength(2);
    expect(tweets()[0]!.media!.media_ids).toEqual(["m1", "m2", "m4", "m5"]);
  });

  it("fewer than 2 post images -> clear error, nothing sent", async () => {
    const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: { type: "doc", content: [] } });
    const pv = await prepare.buildPreview(post.id, "x", { overrides: { presetKey: "images" } });
    expect(pv?.canSend).toBe(false);
    expect(pv?.checks.find((c) => c.id === "dist.media")?.message).toContain("kamida 2 ta rasm");
  });

  it("explicit 5 items are refused by options validation (X max 4)", async () => {
    const post = await fx.insertPost(four);
    const items = [1, 2, 3, 4, 5].map((n) => ({ url: `${HOST}/${n}.jpg`, kind: "content" as const }));
    const r = await actions.saveDraft(A(), post.id, "x", { options: { media: { kind: "images", source: "content", layout: "carousel", items } } });
    expect(r.ok).toBe(false);
  });
});

describe("X link as a reply tweet", () => {
  it("placement `reply`: main tweet has no URL, a second reply tweet carries `To'liq maqola: URL`; threadIds saved; media stays on the first", async () => {
    const v = await videoFile(2 * MB);
    xMedia();
    let n = 0;
    mock.use((c) => (c.host === "api.x.com" && c.path === "/2/tweets" && c.method === "POST" ? new Response(JSON.stringify({ data: { id: `tw-${++n}` } }), { status: 201, headers: { "content-type": "application/json" } }) : undefined));
    const { id, postId } = await queue("video", { mainVideo: mainVideo(v.key) }, { options: { link: { include: true, placement: "reply" } } });
    const pv = await prepare.buildPreview(postId, "x", { overrides: { presetKey: "video", options: { link: { include: true, placement: "reply" } } } });
    expect(pv?.xLinkReply).toMatch(/^To'liq maqola: https:\/\//);
    expect(pv?.text).not.toContain("https://");
    expect(await runner.runDistribution(id, now())).toBe("sent");
    const t = tweets();
    expect(t).toHaveLength(2);
    expect(t[0]!.text).not.toContain("https://");
    expect(t[0]!.media).toEqual({ media_ids: ["vid-1"] });
    expect(t[1]!.text).toMatch(/^To'liq maqola: https:\/\//);
    expect(t[1]!.reply).toEqual({ in_reply_to_tweet_id: "tw-1" });
    expect(t[1]!.media).toBeUndefined();
    expect(await rowOf(id)).toMatchObject({ status: "sent", threadIds: ["tw-1", "tw-2"], step: null, partial: null });
  });

  it("a reply tweet failing after the first went out saves an EMPTY partial (no stale claim-time partial)", async () => {
    const v = await videoFile(2 * MB);
    xMedia();
    let n = 0;
    mock.use((c) => {
      if (!(c.host === "api.x.com" && c.path === "/2/tweets" && c.method === "POST")) return undefined;
      n += 1;
      if (n === 2) return new Response("{}", { status: 429, headers: { "content-type": "application/json", "x-rate-limit-reset": String(Math.floor(T0 / 1000) + 120) } });
      return new Response(JSON.stringify({ data: { id: `tw-${n}` } }), { status: 201, headers: { "content-type": "application/json" } });
    });
    const { id } = await queue("video", { mainVideo: mainVideo(v.key) }, { options: { link: { include: true, placement: "reply" } } });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect(await rowOf(id)).toMatchObject({ threadIds: ["tw-1"], partial: null });
  });

  it("a failing reply tweet does not re-post the main tweet on retry (thread resume)", async () => {
    let n = 0;
    let failReply = true;
    mock.use((c) => {
      if (!(c.host === "api.x.com" && c.path === "/2/tweets" && c.method === "POST")) return undefined;
      n += 1;
      if (n === 2 && failReply) {
        failReply = false;
        return new Response(JSON.stringify({ title: "Too Many Requests" }), { status: 429, headers: { "content-type": "application/json", "x-rate-limit-reset": String(Math.floor(T0 / 1000) + 120) } });
      }
      return new Response(JSON.stringify({ data: { id: `tw-${n}` } }), { status: 201, headers: { "content-type": "application/json" } });
    });
    const { id } = await queue(null, {}, { text: "Qisqa matn", options: { link: { include: true, placement: "reply" } } });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect((await rowOf(id)).threadIds).toEqual(["tw-1"]);
    nowMs += 3 * 60_000;
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(tweets().map((t) => t.reply?.in_reply_to_tweet_id)).toEqual([undefined, "tw-1", "tw-1"]);
    expect(await rowOf(id)).toMatchObject({ status: "sent", threadIds: ["tw-1", "tw-3"] });
  });
});

describe("X without media (regression) and recovery", () => {
  it("plain single tweet: no upload calls, no media, text unchanged", async () => {
    const { id } = await queue(null, { coverUrl: null }, { text: "Oddiy matn https://blog.example.test/x", imageChoice: "none" });
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(calls(/^\/2\/media\//)).toHaveLength(0);
    expect(tweets()).toEqual([{ text: "Oddiy matn https://blog.example.test/x" }]);
  });

  it("restart while uploading (step upload/poll + media_id) -> rescheduled with partial; at publish -> needs_checking", async () => {
    const p1 = await fx.insertPost();
    const p2 = await fx.insertPost();
    const stale = new Date(T0 - 25 * 60_000);
    const [up] = await db.insert(s.distributions).values({ postId: p1.id, provider: "x", status: "sending", step: "upload", partial: { mediaId: "vid-1", nextSegment: "2" }, updatedAt: stale }).returning();
    const [pub] = await db.insert(s.distributions).values({ postId: p2.id, provider: "x", status: "sending", step: "publish", partial: { mediaId: "vid-1" }, updatedAt: stale }).returning();
    await runner.recoverInterruptedDistributions(now());
    expect(await rowOf(up!.id)).toMatchObject({ status: "scheduled", step: "upload", partial: { mediaId: "vid-1", nextSegment: "2" } });
    expect(await rowOf(pub!.id)).toMatchObject({ status: "needs_checking" });
  });
});
