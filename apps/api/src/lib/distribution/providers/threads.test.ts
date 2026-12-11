import { describe, expect, it } from "vitest";
import { createThreadsProvider, THREADS_VIDEO_MAX_BYTES } from "./threads.js";
import { formOf, json, makeDeps, mockFetch, POST_FIXTURE, SECRET, type RecordedCall, type Responder } from "../test-utils.js";
import type { PartialRefs, PublishStep } from "../errors.js";
import type { ConnectedAccount, PublishInput } from "../types.js";

const p = createThreadsProvider();
const account: ConnectedAccount = {
  provider: "threads", externalId: "100", displayName: "Owner", username: "owner", accessToken: SECRET, refreshToken: null,
  accessTokenExpiresAt: new Date("2027-01-01T00:00:00Z"), refreshTokenExpiresAt: null, scopes: [],
  issuedAt: new Date("2026-11-01T00:00:00Z"), connectedAt: new Date("2026-11-01T00:00:00Z"),
};
const CDN = "https://cdn.abdusoft.uz";

/** Yo'l bo'yicha javob beruvchi: POST /threads -> ketma-ket id'lar; threads_publish -> ketma-ket post id'lar; GET -> status navbati. */
function server(opts: { containers?: string[]; posts?: string[]; statuses?: Record<string, unknown[]>; failCreate?: (n: number, call: RecordedCall) => Response | undefined } = {}) {
  const containers = [...(opts.containers ?? ["201", "202", "203", "204", "205", "206"])];
  const posts = [...(opts.posts ?? ["301", "302", "303", "304"])];
  const statuses: Record<string, unknown[]> = Object.fromEntries(Object.entries(opts.statuses ?? {}).map(([k, v]) => [k, [...v]]));
  let created = 0;
  const responder: Responder = (call) => {
    const u = new URL(call.url);
    if (call.method === "POST" && u.pathname.endsWith("/threads_publish")) return json({ id: posts.shift() ?? "399" });
    if (call.method === "POST" && u.pathname.endsWith("/threads")) {
      const fail = opts.failCreate?.(created++, call);
      if (fail) return fail;
      return json({ id: containers.shift() ?? "299" });
    }
    const id = u.pathname.split("/").pop() as string;
    if (u.searchParams.get("fields") === "permalink") return json({ permalink: `https://www.threads.com/@owner/post/${id}` });
    const q = statuses[id];
    return json(q && q.length ? (q.length > 1 ? q.shift() : q[0]) : { status: "FINISHED" });
  };
  return mockFetch(responder);
}
const posts = (calls: RecordedCall[]) => calls.filter((c) => c.method === "POST" && new URL(c.url).pathname.endsWith("/threads")).map(formOf);
const publishes = (calls: RecordedCall[]) => calls.filter((c) => c.url.includes("/threads_publish")).map(formOf);

function chain(extra: Partial<PublishInput> = {}, thread: Partial<NonNullable<PublishInput["thread"]>> = {}): PublishInput {
  const parts = thread.parts ?? ["bir", "ikki", "uch"];
  return { post: POST_FIXTURE, text: parts[0] as string, thread: { parts, posted: [], links: parts.map(() => null), ...thread }, ...extra };
}

describe("Threads carousel", () => {
  const media = { kind: "carousel" as const, items: [{ imageUrl: `${CDN}/1.jpg`, alt: "bir" }, { imageUrl: `${CDN}/2.jpg` }, { imageUrl: `${CDN}/3.jpg` }] };

  it("3 images: children (is_carousel_item) then CAROUSEL parent with topic_tag, no link_attachment", async () => {
    const m = server();
    const steps: [PublishStep, PartialRefs][] = [];
    const r = await p.publish({ deps: makeDeps(m.fetch), account }, chain({ media, onProgress: async (s, pr) => void steps.push([s, pr]) }, { parts: ["Karusel"], links: ["https://abdusoft.uz/blog/node-uzbek"], topicTag: "Node" }));
    const f = posts(m.calls);
    expect(f).toHaveLength(4);
    expect(f[0]).toEqual({ media_type: "IMAGE", image_url: `${CDN}/1.jpg`, is_carousel_item: "true", alt_text: "bir", access_token: SECRET });
    expect(f[1]).toMatchObject({ media_type: "IMAGE", image_url: `${CDN}/2.jpg`, is_carousel_item: "true" });
    expect(f[3]).toEqual({ media_type: "CAROUSEL", children: "201,202,203", text: "Karusel", topic_tag: "Node", access_token: SECRET });
    expect(publishes(m.calls)).toEqual([{ creation_id: "204", access_token: SECRET }]);
    expect(steps.map((s) => s[0])).toEqual(["children", "children", "children", "container", "publish"]);
    expect(steps[2]![1].childIds).toEqual(["201", "202", "203"]);
    expect(steps[3]![1]).toMatchObject({ containerId: "204", containerCreatedAt: expect.any(String), contentKey: expect.any(String) });
    expect(r).toEqual({ externalId: "301", url: "https://www.threads.com/@owner/post/301" });
  });

  it("child failure keeps created childIds; resume continues from them without recreating", async () => {
    const saved: PartialRefs[] = [];
    const bad = server({ failCreate: (n) => (n === 2 ? json({ error: { message: "bad image", code: 100 } }, { status: 400 }) : undefined) });
    const err = await p.publish({ deps: makeDeps(bad.fetch), account }, chain({ media, onProgress: async (_s, pr) => void saved.push(pr) }, { parts: ["K"] })).catch((e: unknown) => e);
    expect(err).toMatchObject({ step: "children", partial: { childIds: ["201", "202"], contentKey: expect.any(String) } });
    const resume = (err as { partial: PartialRefs }).partial;
    const ok = server({ containers: ["203", "204"] });
    await p.publish({ deps: makeDeps(ok.fetch), account }, chain({ media, resume: { ...resume, childrenCreatedAt: "2026-11-25T09:00:00.000Z" } }, { parts: ["K"] }));
    const f = posts(ok.calls);
    expect(f).toHaveLength(2);
    expect(f[0]).toMatchObject({ image_url: `${CDN}/3.jpg`, is_carousel_item: "true" });
    expect(f[1]).toMatchObject({ media_type: "CAROUSEL", children: "201,202,203" });
  });

  it("resume with a different content key is dropped (recreated), but after step publish it is outcome_unknown", async () => {
    const stale: PartialRefs = { containerId: "555", containerCreatedAt: "2026-11-25T09:00:00.000Z", contentKey: "other" };
    const m = server();
    await p.publish({ deps: makeDeps(m.fetch), account }, chain({ media, resume: stale }, { parts: ["K"] }));
    expect(posts(m.calls).length).toBe(4);
    const m2 = server();
    await expect(p.publish({ deps: makeDeps(m2.fetch), account }, chain({ media, resume: stale, resumeStep: "publish" }, { parts: ["K"] }))).rejects.toMatchObject({ kind: "outcome_unknown" });
    expect(m2.calls).toHaveLength(0);
  });
});

describe("Threads video", () => {
  const media = { kind: "video" as const, videoUrl: `${CDN}/v.mp4` };
  const one = (extra: Partial<PublishInput> = {}) => chain({ media, ...extra }, { parts: ["Video"], links: ["https://abdusoft.uz/blog/node-uzbek"], topicTag: "AI" });

  it("IN_PROGRESS -> FINISHED uses the media schedule; VIDEO container has no link_attachment", async () => {
    const m = server({ statuses: { "201": [{ status: "IN_PROGRESS" }, { status: "FINISHED" }] } });
    const deps = makeDeps(m.fetch);
    const r = await p.publish({ deps, account }, one());
    expect(posts(m.calls)[0]).toEqual({ media_type: "VIDEO", video_url: `${CDN}/v.mp4`, text: "Video", topic_tag: "AI", access_token: SECRET });
    expect(deps.slept).toEqual([5000]);
    expect(r.externalId).toBe("301");
  });
  it("ERROR carries Meta error_message and an empty partial; EXPIRED too", async () => {
    for (const status of ["ERROR", "EXPIRED"]) {
      const m = server({ statuses: { "201": [{ status, error_message: "FAILED_DOWNLOADING_VIDEO" }] } });
      const err = await p.publish({ deps: makeDeps(m.fetch), account }, one()).catch((e: unknown) => e);
      expect(err).toMatchObject({ kind: "validation_rejected", partial: {}, platformMessage: "FAILED_DOWNLOADING_VIDEO" });
      expect((err as Error).message).toContain("FAILED_DOWNLOADING_VIDEO");
      expect(publishes(m.calls)).toHaveLength(0);
    }
  });
  it("PUBLISHED before our publish -> outcome_unknown", async () => {
    const m = server({ statuses: { "201": [{ status: "PUBLISHED" }] } });
    await expect(p.publish({ deps: makeDeps(m.fetch), account }, one())).rejects.toMatchObject({ kind: "outcome_unknown" });
    expect(publishes(m.calls)).toHaveLength(0);
  });
  it("still IN_PROGRESS after the media schedule -> processing with partial", async () => {
    const m = server({ statuses: { "201": [{ status: "IN_PROGRESS" }] } });
    const deps = makeDeps(m.fetch);
    const err = await p.publish({ deps, account }, one()).catch((e: unknown) => e);
    expect(deps.slept).toEqual([5000, 30000, 60000]);
    expect(err).toMatchObject({ kind: "processing", step: "poll", partial: { containerId: "201", contentKey: expect.any(String) } });
  });
});

describe("Threads chain", () => {
  it("3 parts: reply_to_id chain, topic_tag only on part 0, link_attachment only on TEXT parts that have one", async () => {
    const m = server();
    const progress: string[][] = [];
    const link = POST_FIXTURE.url;
    const r = await p.publish({ deps: makeDeps(m.fetch), account }, chain({}, { links: [null, null, link], topicTag: "Tag", onProgress: async (ids) => void progress.push([...ids]) }));
    const f = posts(m.calls);
    expect(f[0]).toEqual({ media_type: "TEXT", text: "bir", topic_tag: "Tag", access_token: SECRET });
    expect(f[1]).toEqual({ media_type: "TEXT", text: "ikki", reply_to_id: "301", access_token: SECRET });
    expect(f[2]).toEqual({ media_type: "TEXT", text: "uch", reply_to_id: "302", link_attachment: link, access_token: SECRET });
    expect(progress).toEqual([["301"], ["301", "302"], ["301", "302", "303"]]);
    expect(r).toEqual({ externalId: "301", url: "https://www.threads.com/@owner/post/301", threadIds: ["301", "302", "303"] });
  });

  it("image part 0 never carries link_attachment even if links[0] is set", async () => {
    const m = server();
    await p.publish({ deps: makeDeps(m.fetch), account }, chain({ imageUrl: `${CDN}/i.jpg` }, { parts: ["Rasm"], links: [POST_FIXTURE.url] }));
    expect(posts(m.calls)[0]).toEqual({ media_type: "IMAGE", image_url: `${CDN}/i.jpg`, text: "Rasm", access_token: SECRET });
  });

  it("failure on part 2 reports 'k ta post chiqdi'; resume from posted does not resend part 1", async () => {
    const saved: string[][] = [];
    const bad = server({ failCreate: (n) => (n === 1 ? json({ error: { message: "oops", code: 1 } }, { status: 500 }) : undefined) });
    const err = await p.publish({ deps: makeDeps(bad.fetch), account }, chain({}, { onProgress: async (ids) => void saved.push([...ids]) })).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "transient" });
    expect((err as Error).message).toContain("1 ta post chiqdi");
    expect(saved).toEqual([["301"]]);
    const ok = server({ containers: ["211", "212"], posts: ["302", "303"] });
    const r = await p.publish({ deps: makeDeps(ok.fetch), account }, chain({}, { posted: ["301"] }));
    const f = posts(ok.calls);
    expect(f.map((x) => x.text)).toEqual(["ikki", "uch"]);
    expect(f[0]!.reply_to_id).toBe("301");
    expect(f[0]!.topic_tag).toBeUndefined();
    expect(r.threadIds).toEqual(["301", "302", "303"]);
    expect(r.externalId).toBe("301");
  });

  it("resume applies only to the first unposted part", async () => {
    const first = server();
    let key = "";
    await p.publish({ deps: makeDeps(first.fetch), account }, chain({ onProgress: async (s, pr) => void (s === "container" && !key && (key = pr.contentKey as string)) }, { parts: ["bir", "ikki"], posted: ["301"] }));
    const m = server({ containers: ["212"], posts: ["302"] });
    await p.publish({ deps: makeDeps(m.fetch), account }, chain({ resume: { containerId: "211", containerCreatedAt: "2026-11-25T09:00:00.000Z", contentKey: key } }, { parts: ["bir", "ikki"], posted: ["301"] }));
    expect(posts(m.calls)).toHaveLength(0);
    expect(publishes(m.calls)).toEqual([{ creation_id: "211", access_token: SECRET }]);
  });

  it("thread.onProgress failure -> outcome_unknown (post is live, not retried)", async () => {
    const m = server();
    const err = await p.publish({ deps: makeDeps(m.fetch), account }, chain({}, { onProgress: async () => { throw new Error("db down"); } })).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "outcome_unknown" });
    expect((err as Error).message).toContain("301");
    expect(posts(m.calls)).toHaveLength(1);
  });
});

describe("Threads chain: part published but onProgress failed", () => {
  it("the error carries the published part's partial; the retry resumes that container (no second container) and PUBLISHED -> outcome_unknown", async () => {
    const m = server();
    let saved: PartialRefs | undefined;
    const err = await p.publish({ deps: makeDeps(m.fetch), account }, chain({ onProgress: async (_s, pr) => void (saved = pr) }, { onProgress: async () => { throw new Error("db down"); } })).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "outcome_unknown", step: "publish", partial: { containerId: "201" } });
    expect(posts(m.calls)).toHaveLength(1);
    // Qayta urinish: saqlangan partial bilan — yangi konteyner YO'Q (Meta konteyner PUBLISHED deydi).
    const retry = server({ statuses: { "201": [{ status: "PUBLISHED" }] } });
    const err2 = await p.publish({ deps: makeDeps(retry.fetch), account }, chain({ resume: saved, resumeStep: "publish" })).catch((e: unknown) => e);
    expect(err2).toMatchObject({ kind: "outcome_unknown" });
    expect(posts(retry.calls)).toHaveLength(0);
    expect(publishes(retry.calls)).toHaveLength(0);
  });

  it("resumeStep=publish without a usable resume -> outcome_unknown, nothing is created", async () => {
    const m = server();
    const err = await p.publish({ deps: makeDeps(m.fetch), account }, chain({ resumeStep: "publish" })).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "outcome_unknown", step: "publish" });
    expect(posts(m.calls)).toHaveLength(0);
    expect(m.calls).toHaveLength(0);
  });
});

describe("Threads legacy single post", () => {
  it("without input.thread: TEXT + link_attachment as before, no reply_to_id/topic_tag", async () => {
    const m = server();
    const r = await p.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "Salom" });
    expect(posts(m.calls)[0]).toEqual({ media_type: "TEXT", text: "Salom", link_attachment: POST_FIXTURE.url, access_token: SECRET });
    expect(r).toEqual({ externalId: "301", url: "https://www.threads.com/@owner/post/301" });
  });
});

describe("Threads preflight (media, chain, links)", () => {
  const ids = (cs: { id: string; status: string }[], status: string) => cs.filter((c) => c.status === status).map((c) => c.id).sort();
  const video = { kind: "video" as const, videoUrl: `${CDN}/v.mp4`, seconds: 30, width: 1080, height: 1920, sizeBytes: 5_000_000, mime: "video/mp4" };
  const run = (media: Parameters<typeof p.preflight>[0]["media"], extra: Partial<Parameters<typeof p.preflight>[0]> = {}) => p.preflight({ post: POST_FIXTURE, text: "x", media, ...extra });
  const img = (o: Partial<{ width: number; height: number; mime: string; sizeBytes: number }> = {}) => ({ imageUrl: `${CDN}/a.jpg`, mime: "image/jpeg", width: 1080, height: 1080, sizeBytes: 1000, ...o });

  it("video: ok baseline; mime/duration/size/aspect errors; size null and width warn; non-9:16 warns only", () => {
    expect(ids(run(video), "error")).toEqual([]);
    expect(ids(run({ ...video, mime: "video/webm" }), "error")).toEqual(["media.format"]);
    expect(ids(run({ ...video, mime: "video/quicktime" }), "error")).toEqual([]);
    expect(ids(run({ ...video, seconds: 0 }), "error")).toEqual(["media.duration"]);
    expect(ids(run({ ...video, seconds: 301 }), "error")).toEqual(["media.duration"]);
    expect(ids(run({ ...video, sizeBytes: THREADS_VIDEO_MAX_BYTES + 1 }), "error")).toEqual(["media.size"]);
    expect(ids(run({ ...video, sizeBytes: null }), "warn")).toContain("media.size");
    expect(ids(run({ ...video, width: 2160, height: 3840 }), "warn")).toContain("media.width");
    expect(ids(run({ ...video, width: 1000, height: 10 }), "error")).toEqual(["media.aspect"]);
    const wide = run({ ...video, width: 1920, height: 1080 });
    expect(ids(wide, "error")).toEqual([]);
    expect(ids(wide, "warn")).toContain("media.aspect.hint");
  });

  it("carousel: count 2..20, formats, 8 MB, 10:1; narrow width is a warning", () => {
    expect(ids(run({ kind: "carousel", items: [img(), img()] }), "error")).toEqual([]);
    expect(ids(run({ kind: "carousel", items: [img()] }), "error")).toEqual(["media.count"]);
    expect(ids(run({ kind: "carousel", items: Array.from({ length: 21 }, () => img()) }), "error")).toEqual(["media.count"]);
    expect(ids(run({ kind: "carousel", items: [img({ mime: "image/webp" }), img()] }), "error")).toEqual(["media.item.format"]);
    expect(ids(run({ kind: "carousel", items: [img({ sizeBytes: 9 * 1024 * 1024 }), img()] }), "error")).toEqual(["media.item.size"]);
    expect(ids(run({ kind: "carousel", items: [img({ width: 3000, height: 100 }), img()] }), "error")).toEqual(["media.item.aspect"]);
    const narrow = run({ kind: "carousel", items: [img({ width: 200, height: 200 }), img()] });
    expect(ids(narrow, "error")).toEqual([]);
    expect(ids(narrow, "warn")).toContain("media.item.width");
  });

  it("single image width < 320 is a warning, not an error", () => {
    const cs = p.preflight({ post: POST_FIXTURE, text: "x", imageUrl: `${CDN}/i.jpg`, image: { mime: "image/jpeg", width: 200, height: 200, sizeBytes: 10 } });
    expect(cs.find((c) => c.id === "media.width")?.status).toBe("warn");
    expect(ids(cs, "error")).toEqual([]);
  });

  it("chain parts: <= 500 units each, count <= 11 (10 + reply link part), 12 is an error", () => {
    const part = (t: string, l: string | null = null) => ({ text: t, linkAttachment: l });
    const eleven = Array.from({ length: 11 }, (_, i) => part(`p${i}`, i === 10 ? POST_FIXTURE.url : null));
    expect(ids(p.preflight({ post: POST_FIXTURE, text: "p0", threadsParts: eleven, replyLinkPart: true }), "error")).toEqual([]);
    const twelve = [...eleven, part("p11")];
    expect(ids(p.preflight({ post: POST_FIXTURE, text: "p0", threadsParts: twelve, replyLinkPart: true }), "error")).toEqual(["text.parts"]);
    const long = p.preflight({ post: POST_FIXTURE, text: "p0", threadsParts: [part("p0"), part("a".repeat(497) + "\u{1F600}")] });
    expect(ids(long, "error")).toEqual(["text.part.2"]);
  });

  it("a full-length chain (joined text far above 500) passes: text check uses parts[0], each part is checked on its own", () => {
    const part = (t: string) => ({ text: t, linkAttachment: null });
    const parts = Array.from({ length: 10 }, (_, i) => part(`${i}: ${"a".repeat(400)}`));
    const joined = parts.map((x) => x.text).join("\n---\n");
    expect(ids(p.preflight({ post: POST_FIXTURE, text: joined, threadsParts: parts }), "error")).toEqual([]);
    const bad = [part("a".repeat(501)), ...parts.slice(1)];
    expect(ids(p.preflight({ post: POST_FIXTURE, text: joined, threadsParts: bad }), "error")).toEqual(["text.length"]);
  });

  it("11 parts need the reply link part: attachment mode -> error, 10 parts + reply -> ok", () => {
    const part = (t: string, l: string | null = null) => ({ text: t, linkAttachment: l });
    const eleven = Array.from({ length: 11 }, (_, i) => part(`p${i}`, i === 10 ? POST_FIXTURE.url : null));
    expect(ids(p.preflight({ post: POST_FIXTURE, text: "p0", threadsParts: eleven }), "error")).toEqual(["text.parts"]);
    const tenPlusReply = [...eleven.slice(0, 10), part("To'liq maqola:", POST_FIXTURE.url)];
    expect(ids(p.preflight({ post: POST_FIXTURE, text: "p0", threadsParts: tenPlusReply, replyLinkPart: true }), "error")).toEqual([]);
  });

  it("part-0 link count uses parts[0], not the whole chain text", () => {
    const u = (n: number, k: number) => Array.from({ length: n }, (_, i) => `https://a.uz/${k}/${i}`);
    const parts = [0, 1, 2].map((k) => ({ text: u(3, k).join(" "), linkAttachment: null }));
    const joined = parts.map((x) => x.text).join("\n---\n");
    expect(ids(p.preflight({ post: POST_FIXTURE, text: joined, threadsParts: parts }), "error")).toEqual([]);
  });

  it("links: unique URLs per part (text + link_attachment) <= 5", () => {
    const u = (n: number) => Array.from({ length: n }, (_, i) => `https://a.uz/${i}`);
    const text5dup = [...u(5), ...u(5)].join(" ");
    expect(ids(p.preflight({ post: POST_FIXTURE, text: text5dup }), "error")).toEqual([]);
    expect(ids(p.preflight({ post: POST_FIXTURE, text: u(6).join(" ") }), "error")).toEqual(["text.links"]);
    // 5 noyob URL matnda + boshqa link_attachment = 6
    expect(ids(p.preflight({ post: POST_FIXTURE, text: u(5).join(" "), threadsParts: [{ text: u(5).join(" "), linkAttachment: "https://b.uz/x" }] }), "error")).toEqual(["text.links"]);
    // link_attachment matndagi URL bilan bir xil bo'lsa qo'shilmaydi
    expect(ids(p.preflight({ post: POST_FIXTURE, text: u(5).join(" "), threadsParts: [{ text: u(5).join(" "), linkAttachment: u(5)[0]! }] }), "error")).toEqual([]);
  });

  it("media.link is ok when the link sits in a reply part", () => {
    const withReply = run(video, { threadsParts: [{ text: "x", linkAttachment: null }, { text: "To'liq maqola:", linkAttachment: POST_FIXTURE.url }] });
    expect(withReply.find((c) => c.id === "media.link")?.status).toBe("ok");
    expect(run(video).find((c) => c.id === "media.link")?.status).toBe("warn");
  });
});
