import { describe, expect, it } from "vitest";
import { X_IMAGES_MAX, X_VIDEO_MAX_BYTES, X_VIDEO_MAX_SECONDS } from "@blog/shared";
import { buildMultipartBody, buildXTweetBody, createXProvider, X_MEDIA_RESUME_MS, X_VIDEO_CHUNK_BYTES, xImagesContentKey, xVideoContentKey } from "./providers/x.js";
import { DistributionError, type PartialRefs, type PublishStep } from "./errors.js";
import { json, makeDeps, mockFetch, POST_FIXTURE, SECRET, type RecordedCall } from "./test-utils.js";
import type { ConnectedAccount, ImageInput, PreflightInput, PreflightMedia, VideoByteSource } from "./types.js";

/** X media (4-faza): rasmlar (media_ids), chunked video (INIT/APPEND/FINALIZE/STATUS), resume va preflight. Hamma so'rov soxta fetch orqali. */

const p = createXProvider();
/** Va'da rad etilishini kutadi va xatoni qaytaradi. */
async function failure(promise: Promise<unknown>): Promise<DistributionError> {
  try {
    await promise;
  } catch (e) {
    return e as DistributionError;
  }
  throw new Error("TEST: rad etilishi kutilgan edi");
}
const NOW = new Date("2026-11-25T10:00:00Z");
const account: ConnectedAccount = {
  provider: "x", externalId: "42", displayName: "Owner", username: "owner", accessToken: SECRET, refreshToken: "REFRESH-OLD-123456",
  accessTokenExpiresAt: new Date("2026-11-25T12:00:00Z"), refreshTokenExpiresAt: null, scopes: ["tweet.write"],
  issuedAt: NOW, connectedAt: new Date("2026-11-20T10:00:00Z"),
};
const img = (n: number): ImageInput => ({ bytes: new Uint8Array([n, n + 1, n + 2]), mime: "image/jpeg", width: 800, height: 600, sizeBytes: 3 });
const MB = 1024 * 1024;
const path = (c: RecordedCall) => new URL(c.url).pathname;
const bodyStr = (c: RecordedCall) => (typeof c.body === "string" ? c.body : Buffer.from(c.body ?? new Uint8Array()).toString("latin1"));
const tweetBody = (c: RecordedCall) => JSON.parse(bodyStr(c)) as { text: string; media?: { media_ids: string[] }; reply?: { in_reply_to_tweet_id: string } };
const segmentOf = (c: RecordedCall) => /name="segment_index"\r\n\r\n(\d+)\r\n/.exec(bodyStr(c))?.[1];

/** Soxta video manbasi: o'qishlar yoziladi (offset/length) — hech qachon butun fayl o'qilmaganini tekshirish uchun. */
function videoSource(size: number, id = "upload-video/2026/12/a.mp4"): VideoByteSource & { reads: { offset: number; length: number }[]; failReadAt?: number } {
  const reads: { offset: number; length: number }[] = [];
  const src: VideoByteSource & { reads: typeof reads; failReadAt?: number } = {
    id, sizeBytes: size, mime: "video/mp4", reads,
    async read(offset, length) {
      reads.push({ offset, length });
      if (src.failReadAt !== undefined && offset === src.failReadAt) throw new Error("R2 down");
      return new Uint8Array(length).fill((offset / X_VIDEO_CHUNK_BYTES) % 256);
    },
  };
  return src;
}

interface XServer {
  initCalls: number;
  /** FINALIZE javobidagi processing_info (yoki `undefined` — tayyor). */
  finalizeInfo?: Record<string, unknown>;
  /** STATUS javoblari ketma-ket (oxirgisi takrorlanadi). */
  statuses: Record<string, unknown>[];
  failAppendAt?: number;
  failFinalize?: boolean;
  responder: (c: RecordedCall) => Response;
}
function xServer(over: Partial<Pick<XServer, "finalizeInfo" | "statuses" | "failAppendAt" | "failFinalize">> = {}): XServer {
  const st: XServer = { initCalls: 0, statuses: [{ state: "succeeded" }], ...over, responder: () => json({}) };
  let statusIdx = 0;
  st.responder = (c) => {
    const pt = path(c);
    if (pt === "/2/media/upload/initialize") {
      st.initCalls += 1;
      return json({ data: { id: `vid-${st.initCalls}`, media_key: "7_x" } });
    }
    if (/^\/2\/media\/upload\/[^/]+\/append$/.test(pt)) {
      if (st.failAppendAt !== undefined && Number(segmentOf(c)) === st.failAppendAt) {
        st.failAppendAt = undefined; // bir martalik xato
        return json({ title: "Service Unavailable" }, { status: 503 });
      }
      return json({ data: { expires_at: 1 } });
    }
    if (/^\/2\/media\/upload\/[^/]+\/finalize$/.test(pt)) {
      if (st.failFinalize) return json({ title: "Bad" }, { status: 400 });
      return json({ data: { id: "vid-1", ...(st.finalizeInfo ? { processing_info: st.finalizeInfo } : {}) } });
    }
    if (pt === "/2/media/upload" && c.method === "GET") {
      const s = st.statuses[Math.min(statusIdx++, st.statuses.length - 1)]!;
      return json({ data: { id: "vid-1", processing_info: s } });
    }
    if (pt === "/2/media/upload" && c.method === "POST") return json({ data: { id: `img-${++imgCount}` } });
    if (pt === "/2/tweets") return json({ data: { id: "tw-1" } }, { status: 201 });
    return json({}, { status: 599 });
  };
  return st;
}
let imgCount = 0;

describe("buildMultipartBody / buildXTweetBody", () => {
  it("multipart: text fields then ONE file part, boundary matches the header", () => {
    const { body, contentType } = buildMultipartBody({ segment_index: "3" }, { field: "media", filename: "v.mp4", contentType: "video/mp4", bytes: new Uint8Array([1, 2, 3]) });
    const boundary = /boundary=(.+)$/.exec(contentType)![1]!;
    const text = Buffer.from(body).toString("latin1");
    expect(text.startsWith(`--${boundary}\r\n`)).toBe(true);
    expect(text.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true);
    expect(text).toContain('name="segment_index"\r\n\r\n3\r\n');
    expect(text).toContain('name="media"; filename="v.mp4"\r\nContent-Type: video/mp4\r\n\r\n\u0001\u0002\u0003\r\n');
  });
  it("tweet body takes one id or a list (media_ids)", () => {
    expect(buildXTweetBody("a", ["m1", "m2", "m3", "m4"])).toEqual({ text: "a", media: { media_ids: ["m1", "m2", "m3", "m4"] } });
    expect(buildXTweetBody("a", [])).toEqual({ text: "a" });
  });
});

describe("X multi-image publish (media_ids)", () => {
  it("uploads every image, then ONE tweet with all media_ids; progress saved after each upload", async () => {
    const srv = xServer();
    imgCount = 0;
    const m = mockFetch(srv.responder);
    const progress: [PublishStep, PartialRefs][] = [];
    const r = await p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images: [img(1), img(10), img(20)], onProgress: async (s, pr) => void progress.push([s, pr]) });
    expect(r).toMatchObject({ externalId: "tw-1" });
    const uploads = m.calls.filter((c) => path(c) === "/2/media/upload");
    expect(uploads).toHaveLength(3);
    expect(m.calls.filter((c) => path(c) === "/2/tweets")).toHaveLength(1);
    expect(tweetBody(m.calls.at(-1)!).media).toEqual({ media_ids: ["img-1", "img-2", "img-3"] });
    expect(progress.map(([s]) => s)).toEqual(["media", "media", "media", "publish"]);
    expect(progress[1]![1].mediaIds).toEqual(["img-1", "img-2"]);
  });

  it("an image failure keeps the ones already uploaded (partial.mediaIds); resume uploads only the rest", async () => {
    imgCount = 0;
    const images = [img(1), img(10), img(20)];
    let uploads = 0;
    const m = mockFetch((c) => {
      if (path(c) === "/2/media/upload") {
        uploads += 1;
        if (uploads === 2) return json({ title: "Bad Gateway" }, { status: 502 });
        return json({ data: { id: `img-${uploads}` } });
      }
      return json({ data: { id: "tw-1" } }, { status: 201 });
    });
    const err = await failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images }));
    expect(err).toBeInstanceOf(DistributionError);
    expect(err).toMatchObject({ kind: "transient", step: "media", partial: { mediaIds: ["img-1"], contentKey: xImagesContentKey(images) } });
    const m2 = mockFetch((c) => (path(c) === "/2/media/upload" ? json({ data: { id: "img-B" } }) : json({ data: { id: "tw-9" } }, { status: 201 })));
    const ok = await p.publish({ deps: makeDeps(m2.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images, resume: err.partial });
    expect(ok.externalId).toBe("tw-9");
    expect(m2.calls.filter((c) => path(c) === "/2/media/upload")).toHaveLength(2); // faqat 2- va 3-rasm
    expect(tweetBody(m2.calls.at(-1)!).media).toEqual({ media_ids: ["img-1", "img-B", "img-B"] });
  });

  it("resume from a DIFFERENT set of images (contentKey mismatch) is ignored", async () => {
    imgCount = 0;
    const srv = xServer();
    const m = mockFetch(srv.responder);
    const resume: PartialRefs = { mediaIds: ["old-1", "old-2"], contentKey: "x-img:other" };
    await p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images: [img(1), img(2)], resume });
    expect(m.calls.filter((c) => path(c) === "/2/media/upload")).toHaveLength(2);
    expect(tweetBody(m.calls.at(-1)!).media?.media_ids).toEqual(["img-1", "img-2"]);
  });

  it("thread: media only on the FIRST tweet; no upload once the first tweet is out", async () => {
    imgCount = 0;
    const srv = xServer();
    let n = 0;
    const m = mockFetch((c) => (path(c) === "/2/tweets" ? json({ data: { id: `tw-${++n}` } }, { status: 201 }) : srv.responder(c)));
    const r = await p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images: [img(1), img(2)], thread: { parts: ["a", "b", "c"], posted: [] } });
    expect(r.threadIds).toEqual(["tw-1", "tw-2", "tw-3"]);
    const tweets = m.calls.filter((c) => path(c) === "/2/tweets").map(tweetBody);
    expect(tweets[0]!.media?.media_ids).toEqual(["img-1", "img-2"]);
    expect(tweets[1]!.media).toBeUndefined();
    expect(tweets[2]!.reply).toEqual({ in_reply_to_tweet_id: "tw-2" });
    // qayta urinish: birinchi tvit allaqachon chiqqan -> media yuklanmaydi
    const m2 = mockFetch(() => json({ data: { id: "tw-x" } }, { status: 201 }));
    await p.publish({ deps: makeDeps(m2.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images: [img(1), img(2)], thread: { parts: ["a", "b", "c"], posted: ["tw-1"] } });
    expect(m2.calls.every((c) => path(c) === "/2/tweets")).toBe(true);
    expect(m2.calls).toHaveLength(2);
  });
});

describe("X chunked video upload", () => {
  const SIZE = 9 * MB; // 4 + 4 + 1 MiB -> 3 qism

  it("INIT -> APPEND x3 (<= 4 MiB each, indexed) -> FINALIZE -> STATUS polling -> tweet; bytes read in ranges, never whole", async () => {
    const srv = xServer({ finalizeInfo: { state: "pending", check_after_secs: 3 }, statuses: [{ state: "in_progress", check_after_secs: 99 }, { state: "succeeded" }] });
    const m = mockFetch(srv.responder);
    const deps = makeDeps(m.fetch, NOW);
    const src = videoSource(SIZE);
    const progress: [PublishStep, PartialRefs][] = [];
    const r = await p.publish({ deps, account }, { post: POST_FIXTURE, text: "t", video: src, onProgress: async (s, pr) => void progress.push([s, pr]) });
    expect(r.externalId).toBe("tw-1");
    expect(m.calls.map((c) => path(c))).toEqual([
      "/2/media/upload/initialize",
      "/2/media/upload/vid-1/append", "/2/media/upload/vid-1/append", "/2/media/upload/vid-1/append",
      "/2/media/upload/vid-1/finalize",
      "/2/media/upload", "/2/media/upload",
      "/2/tweets",
    ]);
    const init = JSON.parse(bodyStr(m.calls[0]!)) as Record<string, unknown>;
    expect(init).toEqual({ media_type: "video/mp4", total_bytes: SIZE, media_category: "tweet_video" });
    const appends = m.calls.filter((c) => path(c).endsWith("/append"));
    expect(appends.map(segmentOf)).toEqual(["0", "1", "2"]);
    for (const a of appends) {
      expect(a.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
      expect(Buffer.byteLength(bodyStr(a), "latin1")).toBeLessThan(X_VIDEO_CHUNK_BYTES + 1024); // butun fayl (9 MiB) emas, bitta bo'lak
    }
    // Oqim: faqat Range o'qishlar, har biri <= bo'lak, ketma-ket, jami = fayl hajmi
    expect(src.reads).toEqual([{ offset: 0, length: 4 * MB }, { offset: 4 * MB, length: 4 * MB }, { offset: 8 * MB, length: 1 * MB }]);
    expect(src.reads.every((rd) => rd.length <= X_VIDEO_CHUNK_BYTES)).toBe(true);
    // STATUS kutish: FINALIZE'dagi check_after_secs=3, keyin 99 -> 10 s ga cheklangan
    expect(deps.slept).toEqual([3000, 10_000]);
    expect(m.calls[5]!.url).toContain("command=STATUS&media_id=vid-1");
    expect(tweetBody(m.calls.at(-1)!).media).toEqual({ media_ids: ["vid-1"] });
    // progress: upload (init), upload x3, poll (finalize), publish
    expect(progress.map(([s]) => s)).toEqual(["upload", "upload", "upload", "upload", "poll", "publish"]);
    expect(progress[0]![1]).toMatchObject({ mediaId: "vid-1", nextSegment: "0", contentKey: xVideoContentKey(src) });
    expect(progress[3]![1]).toMatchObject({ nextSegment: "3" });
    expect(progress[4]![1]).toMatchObject({ uploadFinalized: "1", containerCreatedAt: NOW.toISOString() });
  });

  it("no processing_info after FINALIZE = ready immediately (no STATUS call)", async () => {
    const srv = xServer();
    const m = mockFetch(srv.responder);
    await p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: videoSource(1 * MB) });
    expect(m.calls.map((c) => path(c))).toEqual(["/2/media/upload/initialize", "/2/media/upload/vid-1/append", "/2/media/upload/vid-1/finalize", "/2/tweets"]);
  });

  it("a segment failure keeps media_id + nextSegment; the retry does NOT re-INIT and continues from that segment", async () => {
    const srv = xServer({ failAppendAt: 1 });
    const m = mockFetch(srv.responder);
    const src = videoSource(SIZE);
    const err = await failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src }));
    expect(err).toBeInstanceOf(DistributionError);
    expect(err).toMatchObject({ kind: "transient", step: "upload", partial: { mediaId: "vid-1", nextSegment: "1", contentKey: xVideoContentKey(src) } });
    expect(m.calls.some((c) => path(c) === "/2/tweets")).toBe(false);

    const src2 = videoSource(SIZE);
    const m2 = mockFetch(srv.responder);
    const ok = await p.publish({ deps: makeDeps(m2.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src2, resume: err.partial });
    expect(ok.externalId).toBe("tw-1");
    expect(srv.initCalls).toBe(1); // qayta INIT yo'q
    expect(m2.calls.filter((c) => path(c).endsWith("/append")).map(segmentOf)).toEqual(["1", "2"]); // 0-qism qayta yuborilmadi
    expect(src2.reads.map((rd) => rd.offset)).toEqual([4 * MB, 8 * MB]);
    expect(m2.calls.some((c) => path(c).endsWith("/finalize"))).toBe(true);
  });

  it("a storage read failure is transient with the partial kept (no re-upload of earlier segments)", async () => {
    const srv = xServer();
    const m = mockFetch(srv.responder);
    const src = videoSource(SIZE);
    src.failReadAt = 4 * MB;
    const err = await failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src }));
    expect(err).toMatchObject({ kind: "transient", step: "upload", partial: { mediaId: "vid-1", nextSegment: "1" } });
  });

  it("STATUS failed -> validation_rejected, partial CLEARED (a retry starts a fresh upload)", async () => {
    const srv = xServer({ finalizeInfo: { state: "pending", check_after_secs: 1 }, statuses: [{ state: "failed", error: { message: "InvalidMedia: unsupported codec" } }] });
    const m = mockFetch(srv.responder);
    const err = await failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: videoSource(1 * MB) }));
    expect(err).toMatchObject({ kind: "validation_rejected", step: "poll", partial: {} });
    expect(err.message).toContain("unsupported codec");
    expect(m.calls.some((c) => path(c) === "/2/tweets")).toBe(false);
  });

  it("STATUS never finishes -> `processing` (not an error, not a duplicate): partial keeps media_id + finalized; the resume only polls STATUS then tweets", async () => {
    const srv = xServer({ finalizeInfo: { state: "pending", check_after_secs: 1 }, statuses: [{ state: "in_progress", check_after_secs: 1 }] });
    const m = mockFetch(srv.responder);
    const src = videoSource(1 * MB);
    const err = await failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src }));
    expect(err).toMatchObject({ kind: "processing", step: "poll", partial: { mediaId: "vid-1", uploadFinalized: "1", nextSegment: "1", containerCreatedAt: NOW.toISOString(), contentKey: xVideoContentKey(src) } });
    expect(err.retryable).toBe(false); // darhol qayta urinilmaydi (runner 60 soniyadan keyin)

    const srv2 = xServer({ statuses: [{ state: "succeeded" }] });
    const m2 = mockFetch(srv2.responder);
    const ok = await p.publish({ deps: makeDeps(m2.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: videoSource(1 * MB), resume: err.partial });
    expect(ok.externalId).toBe("tw-1");
    expect(m2.calls.map((c) => path(c))).toEqual(["/2/media/upload", "/2/tweets"]); // INIT/APPEND/FINALIZE yo'q
    expect(tweetBody(m2.calls[1]!).media).toEqual({ media_ids: ["vid-1"] });
  });

  it("resume for a different file (contentKey) or an upload older than 23 h starts over", async () => {
    const srv = xServer();
    const src = videoSource(1 * MB);
    const base: PartialRefs = { mediaId: "old-vid", nextSegment: "1", uploadFinalized: "1", childrenCreatedAt: NOW.toISOString() };
    const other = mockFetch(srv.responder);
    await p.publish({ deps: makeDeps(other.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src, resume: { ...base, contentKey: "x-video:other.mp4:1" } });
    expect(srv.initCalls).toBe(1);
    const old = mockFetch(srv.responder);
    await p.publish({ deps: makeDeps(old.fetch, new Date(NOW.getTime() + X_MEDIA_RESUME_MS + 60_000)), account }, { post: POST_FIXTURE, text: "t", video: src, resume: { ...base, contentKey: xVideoContentKey(src), childrenCreatedAt: NOW.toISOString() } });
    expect(srv.initCalls).toBe(2);
  });

  it("INIT/FINALIZE failures carry steps; INIT without an id is rejected", async () => {
    const noId = mockFetch(() => json({ data: {} }));
    await expect(p.publish({ deps: makeDeps(noId.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: videoSource(1 * MB) })).rejects.toMatchObject({ kind: "validation_rejected", step: "init" });
    const srv = xServer({ failFinalize: true });
    const m = mockFetch(srv.responder);
    await expect(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: videoSource(1 * MB) })).rejects.toMatchObject({ step: "upload", partial: {} }); // doimiy 4xx: partial tozalanadi
  });

  it("tweet failure after a finished upload keeps the media for the retry (step publish); a rate limit is retryable", async () => {
    const srv = xServer();
    const m = mockFetch((c) => (path(c) === "/2/tweets" ? json({ title: "Too Many Requests" }, { status: 429, headers: { "x-rate-limit-reset": "1795600000" } }) : srv.responder(c)));
    const src = videoSource(1 * MB);
    const err = await failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src }));
    expect(err).toMatchObject({ kind: "rate_limited", step: "publish", partial: { mediaId: "vid-1", uploadFinalized: "1" } });
  });

  it("the video goes on the first tweet of a thread only", async () => {
    const srv = xServer();
    let n = 0;
    const m = mockFetch((c) => (path(c) === "/2/tweets" ? json({ data: { id: `tw-${++n}` } }, { status: 201 }) : srv.responder(c)));
    await p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: videoSource(1 * MB), thread: { parts: ["a", "b"], posted: [] } });
    const tweets = m.calls.filter((c) => path(c) === "/2/tweets").map(tweetBody);
    expect(tweets[0]!.media).toEqual({ media_ids: ["vid-1"] });
    expect(tweets[1]!.media).toBeUndefined();
  });
});

describe("X media preflight", () => {
  const post = POST_FIXTURE;
  const base: PreflightInput = { post, text: "Salom dunyo" };
  const carousel = (n: number, over: Partial<{ mime: string; sizeBytes: number }> = {}): PreflightMedia => ({
    kind: "carousel",
    items: Array.from({ length: n }, (_, i) => ({ imageUrl: `https://blog.example/uploads/${i}.jpg`, mime: "image/jpeg", width: 800, height: 600, sizeBytes: 100_000, ...over })),
  });
  const video = (over: Partial<Extract<PreflightMedia, { kind: "video" }>> = {}): PreflightMedia => ({
    kind: "video", videoUrl: "https://blog.example/uploads/v.mp4", seconds: 60, width: 1280, height: 720, sizeBytes: 20 * MB, mime: "video/mp4", codec: { video: "avc1", audio: "mp4a" }, ...over,
  });
  const byId = (checks: ReturnType<typeof p.preflight>, id: string) => checks.find((c) => c.id === id);

  it("images: 2..4 allowed; 1 or 5 is an error; format and 5 MB per image", () => {
    for (const n of [2, 3, X_IMAGES_MAX]) expect(byId(p.preflight({ ...base, media: carousel(n) }), "media.count")?.status).toBe("ok");
    for (const n of [1, X_IMAGES_MAX + 1]) expect(byId(p.preflight({ ...base, media: carousel(n) }), "media.count")?.status).toBe("error");
    expect(byId(p.preflight({ ...base, media: carousel(2, { mime: "image/avif" }) }), "media.item.format")?.status).toBe("error");
    expect(byId(p.preflight({ ...base, media: carousel(2, { sizeBytes: 6 * MB }) }), "media.item.size")?.status).toBe("error");
  });

  it("video: duration <= 140 s, size <= 512 MB, mp4; unknown size warns", () => {
    const ok = p.preflight({ ...base, media: video() });
    expect(["media.format", "media.duration", "media.size", "media.codec"].map((id) => byId(ok, id)?.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(byId(p.preflight({ ...base, media: video({ seconds: X_VIDEO_MAX_SECONDS + 1 }) }), "media.duration")?.status).toBe("error");
    expect(byId(p.preflight({ ...base, media: video({ sizeBytes: X_VIDEO_MAX_BYTES + 1 }) }), "media.size")?.status).toBe("error");
    expect(byId(p.preflight({ ...base, media: video({ sizeBytes: null }) }), "media.size")?.status).toBe("warn");
    expect(byId(p.preflight({ ...base, media: video({ mime: "video/quicktime" }) }), "media.format")?.status).toBe("error");
  });

  it("codec: H.264/AAC problem is an error; undetermined codec only warns", () => {
    expect(byId(p.preflight({ ...base, media: video({ codec: { video: null, audio: null, problem: "video codec hvc1 (H.264 required)" } }) }), "media.codec")?.status).toBe("error");
    expect(byId(p.preflight({ ...base, media: video({ codec: { video: null, audio: null } }) }), "media.codec")?.status).toBe("warn");
    const { codec: _omit, ...noCodec } = video() as Extract<PreflightMedia, { kind: "video" }>;
    void _omit;
    expect(byId(p.preflight({ ...base, media: noCodec }), "media.codec")?.status).toBe("warn");
  });

  it("price warning (UNVERIFIED) appears with media and never blocks; absent without media", () => {
    const withMedia = p.preflight({ ...base, media: video() });
    expect(byId(withMedia, "config.cost.media")).toMatchObject({ status: "warn", group: "config" });
    expect(byId(withMedia, "config.cost.media")?.message).toContain("UNVERIFIED");
    expect(withMedia.filter((c) => c.status === "error")).toHaveLength(0);
    expect(byId(p.preflight(base), "config.cost.media")).toBeUndefined();
  });

  it("link reply tweet counts toward the 15-tweet thread limit and raises the URL price warning", () => {
    const parts = Array.from({ length: 15 }, (_, i) => `Tvit ${i + 1}`).join("\n---\n");
    const full = p.preflight({ ...base, text: parts, xThread: { enabled: true, numbering: false } });
    expect(byId(full, "x.thread.count")?.status).toBe("ok");
    const withReply = p.preflight({ ...base, text: parts, xThread: { enabled: true, numbering: false }, replyLinkPart: true });
    expect(byId(withReply, "x.thread.count")?.status).toBe("error");
    const single = p.preflight({ ...base, replyLinkPart: true });
    expect(byId(single, "config.cost")?.message).toContain("javob tvitida");
  });

  it("no media: preflight is unchanged (no media/cost-media checks)", () => {
    const checks = p.preflight(base);
    expect(checks.filter((c) => c.group === "media")).toHaveLength(0);
    expect(byId(checks, "config.cost.media")).toBeUndefined();
  });
});

describe("X partial on permanent 4xx / expiry / lost FINALIZE (review fixes)", () => {
  const status = (st: number) => json({ title: "x" }, { status: st });

  it("4xx at APPEND, FINALIZE, STATUS and tweet create clears the partial; 5xx keeps it", async () => {
    const src = videoSource(1 * MB);
    const run = async (hit: (pt: string, c: RecordedCall) => boolean, st: number) => {
      const srv = xServer({ finalizeInfo: { state: "pending", check_after_secs: 1 } });
      const m = mockFetch((c) => (hit(path(c), c) ? status(st) : srv.responder(c)));
      return failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src }));
    };
    const isAppend = (pt: string) => /\/append$/.test(pt);
    const isFin = (pt: string) => /\/finalize$/.test(pt);
    const isStatus = (pt: string, c: RecordedCall) => pt === "/2/media/upload" && c.method === "GET";
    const isTweet = (pt: string) => pt === "/2/tweets";
    expect((await run(isAppend, 400)).partial).toEqual({});
    expect((await run(isFin, 400)).partial).toEqual({});
    expect((await run(isStatus, 400)).partial).toEqual({});
    const tw = await run(isTweet, 403);
    expect(tw.partial).toEqual({});
    // vaqtinchalik: partial saqlanadi
    expect((await run(isAppend, 503)).partial).toMatchObject({ mediaId: "vid-1" });
    expect((await run(isFin, 503)).partial).toMatchObject({ mediaId: "vid-1" });
    expect((await run(isTweet, 503)).partial).toMatchObject({ mediaId: "vid-1", uploadFinalized: "1" });
    expect((await run(isTweet, 429)).partial).toMatchObject({ mediaId: "vid-1" });
  });

  it("thread: a 4xx on the first tweet clears the media; after tweets went out the partial is an explicit empty object", async () => {
    imgCount = 0;
    const srv = xServer();
    const m = mockFetch((c) => (path(c) === "/2/tweets" ? status(400) : srv.responder(c)));
    const e1 = await failure(p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images: [img(1), img(2)], thread: { parts: ["a", "b"], posted: [] } }));
    expect(e1.partial).toEqual({});
    let n = 0;
    const m2 = mockFetch((c) => (path(c) === "/2/tweets" ? (++n === 2 ? status(503) : json({ data: { id: `tw-${n}` } }, { status: 201 })) : srv.responder(c)));
    const e2 = await failure(p.publish({ deps: makeDeps(m2.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images: [img(1), img(2)], thread: { parts: ["a", "b"], posted: [] } }));
    expect(e2.partial).toEqual({}); // `undefined` emas: runner eski claim partial'iga qaytmasin
  });

  it("image media ids: fresh resume is reused, older than the limit is re-uploaded; saved partial carries childrenCreatedAt", async () => {
    const images = [img(1), img(10)];
    const key = xImagesContentKey(images);
    const born = NOW.toISOString();
    const resume: PartialRefs = { mediaIds: ["m-old-1", "m-old-2"], contentKey: key, childrenCreatedAt: born };
    imgCount = 0;
    const m = mockFetch(xServer().responder);
    await p.publish({ deps: makeDeps(m.fetch, new Date(NOW.getTime() + 60_000)), account }, { post: POST_FIXTURE, text: "t", images, resume });
    expect(m.calls.filter((c) => path(c) === "/2/media/upload")).toHaveLength(0);
    expect(tweetBody(m.calls.at(-1)!).media?.media_ids).toEqual(["m-old-1", "m-old-2"]);

    imgCount = 0;
    const late = new Date(NOW.getTime() + X_MEDIA_RESUME_MS + 60_000);
    const progress: PartialRefs[] = [];
    const m2 = mockFetch(xServer().responder);
    await p.publish({ deps: makeDeps(m2.fetch, late), account }, { post: POST_FIXTURE, text: "t", images, resume, onProgress: async (_s, pr) => void progress.push(pr) });
    expect(m2.calls.filter((c) => path(c) === "/2/media/upload")).toHaveLength(2);
    expect(tweetBody(m2.calls.at(-1)!).media?.media_ids).toEqual(["img-1", "img-2"]);
    expect(progress[0]!.childrenCreatedAt).toBe(late.toISOString());
    // vaqt tamg'asi yo'q eski partial ham ishonchsiz
    imgCount = 0;
    const m3 = mockFetch(xServer().responder);
    await p.publish({ deps: makeDeps(m3.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", images, resume: { mediaIds: ["a", "b"], contentKey: key } });
    expect(m3.calls.filter((c) => path(c) === "/2/media/upload")).toHaveLength(2);
  });

  it("legacy single image: stale mediaId is discarded, fresh one reused", async () => {
    const image = img(5);
    const m = mockFetch(xServer().responder);
    await p.publish({ deps: makeDeps(m.fetch, new Date(NOW.getTime() + 60_000)), account }, { post: POST_FIXTURE, text: "t", image, resume: { mediaId: "old-1", childrenCreatedAt: NOW.toISOString() } });
    expect(m.calls.filter((c) => path(c) === "/2/media/upload")).toHaveLength(0);
    expect(tweetBody(m.calls.at(-1)!).media?.media_ids).toEqual(["old-1"]);
    imgCount = 0;
    const m2 = mockFetch(xServer().responder);
    await p.publish({ deps: makeDeps(m2.fetch, new Date(NOW.getTime() + X_MEDIA_RESUME_MS + 60_000)), account }, { post: POST_FIXTURE, text: "t", image, resume: { mediaId: "old-1", childrenCreatedAt: NOW.toISOString() } });
    expect(m2.calls.filter((c) => path(c) === "/2/media/upload")).toHaveLength(1);
    expect(tweetBody(m2.calls.at(-1)!).media?.media_ids).toEqual(["img-1"]);
  });

  it("resume with all segments sent but FINALIZE unknown: STATUS first; known -> no second FINALIZE, unknown (404) -> FINALIZE", async () => {
    const src = videoSource(1 * MB);
    const resume: PartialRefs = { mediaId: "vid-1", contentKey: xVideoContentKey(src), childrenCreatedAt: NOW.toISOString(), nextSegment: "1" };
    const srv = xServer();
    const m = mockFetch(srv.responder);
    const r = await p.publish({ deps: makeDeps(m.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src, resume });
    expect(r.externalId).toBe("tw-1");
    expect(m.calls.filter((c) => /\/finalize$/.test(path(c)))).toHaveLength(0);
    expect(m.calls.filter((c) => /\/append$/.test(path(c)))).toHaveLength(0);

    const srv2 = xServer();
    const m2 = mockFetch((c) => (path(c) === "/2/media/upload" && c.method === "GET" && m2.calls.filter((x) => x.method === "GET").length === 1 ? status(404) : srv2.responder(c)));
    await p.publish({ deps: makeDeps(m2.fetch, NOW), account }, { post: POST_FIXTURE, text: "t", video: src, resume });
    expect(m2.calls.filter((c) => /\/finalize$/.test(path(c)))).toHaveLength(1);
  });
});

describe("own media key / upload path safety", () => {
  it("ownMediaKey rejects a decoded backslash or NUL, accepts a normal key", async () => {
    const { ownMediaKey } = await import("../media/own-url.js");
    const { config } = await import("../../config.js");
    const base = `${config.API_ORIGIN.replace(/\/+$/, "")}/uploads/`;
    expect(await ownMediaKey(`${base}upload-video/a.mp4`)).toBe("upload-video/a.mp4");
    expect(await ownMediaKey(`${base}..%5Csecret.mp4`)).toBeNull();
    expect(await ownMediaKey(`${base}a%5Cb.mp4`)).toBeNull();
    expect(await ownMediaKey(`${base}a%00.mp4`)).toBeNull();
  });
  it("resolveUploadPath keeps keys inside the uploads dir", async () => {
    const { resolveUploadPath, uploadsDir } = await import("../media/store.js");
    expect(resolveUploadPath("a/b.mp4").startsWith(uploadsDir)).toBe(true);
    expect(() => resolveUploadPath("..\\x")).toThrow();
    expect(() => resolveUploadPath("../x")).toThrow();
    expect(() => resolveUploadPath("a\0b")).toThrow();
  });
});
