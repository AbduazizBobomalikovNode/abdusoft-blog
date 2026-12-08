import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { migrateTestDb } from "../../test/migrate-test-db.js";
import { createTestUser, type TestUser } from "../../test/auth-test-helpers.js";

vi.hoisted(() => {
  process.env.VIDEO_ENABLED = "false";
});

const revalidate = vi.hoisted(() => ({ calls: [] as string[][] }));
vi.mock("../revalidate.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../revalidate.js")>();
  return { ...real, revalidateWeb: (paths: string[]) => void revalidate.calls.push(paths) };
});

/** Saqlash qatlami xotirada: R2 yo'q, tarmoq yo'q. */
const store = vi.hoisted(() => ({
  r2: true,
  objects: new Map<string, { buf: Buffer; contentType: string | null; modifiedAt: Date }>(),
  deleted: [] as string[],
}));
vi.mock("../media/store.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../media/store.js")>();
  return {
    ...real,
    isR2Enabled: async () => store.r2,
    presignPut: async ({ key, size }: { key: string; size: number }) => (store.r2 ? { url: `https://r2.test/bucket/${key}?X-Amz-Signature=x&size=${size}`, headers: { "Content-Type": "video/mp4" }, expiresAt: new Date(Date.now() + 1_800_000) } : null),
    publicUrlForKey: async (key: string) => `https://cdn.test/${key}`,
    headStored: async (key: string) => {
      const o = store.objects.get(key);
      return o ? { size: o.buf.length, contentType: o.contentType } : null;
    },
    readStoredRange: async (key: string, offset: number, length: number) => {
      const o = store.objects.get(key);
      if (!o) throw new Error("missing");
      return o.buf.subarray(offset, offset + length);
    },
    copyStored: async (src: string, dest: string) => {
      const o = store.objects.get(src);
      if (!o) throw new Error("missing");
      store.objects.set(dest, { ...o, modifiedAt: new Date() });
    },
    deleteStoredFile: async (key: string) => {
      store.deleted.push(key);
      store.objects.delete(key);
    },
    listStoredObjects: async (prefix: string) => [...store.objects.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, modifiedAt: o.modifiedAt })),
  };
});

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../test/fixtures");
const GOOD = readFileSync(path.join(fixtures, "tiny-h264-aac.mp4"));

let app: Hono;
let admin: TestUser;
let admin2: TestUser;
let staff: TestUser;
let db: typeof import("../../db/index.js").db;
let s: typeof import("../../db/schema.js");
let up: typeof import("./main-video-upload.js");
let seq = 0;

const send = (p: string, who: TestUser | null, method: string, json?: unknown) =>
  app.request(p, { method, headers: { ...(who ? { cookie: who.cookie } : {}), ...(json !== undefined ? { "content-type": "application/json" } : {}) }, ...(json !== undefined ? { body: JSON.stringify(json) } : {}) });

async function newPost(status: "draft" | "published" = "draft"): Promise<{ id: string; slug: string }> {
  const slug = `mvu-post-${++seq}`;
  const [row] = await db
    .insert(s.posts)
    .values({ slug, title: slug, contentJson: { type: "doc", content: [] }, contentHtml: "<p>x</p>", toc: [], status, publishedAt: status === "published" ? new Date() : null } as never)
    .returning();
  return { id: (row as { id: string }).id, slug };
}
const stored = async (id: string) => ((await db.select().from(s.posts).where(eq(s.posts.id, id)))[0] ?? null) as { mainVideo: Record<string, unknown> | null; updatedAt: Date; deletedAt: Date | null } | null;
const start = async (id: string, size: number, who: TestUser = admin) => send(`/admin/posts/${id}/main-video/upload`, who, "POST", { size });
const complete = (id: string, body: unknown, who: TestUser = admin) => send(`/admin/posts/${id}/main-video/upload/complete`, who, "POST", body);
const keyOf = (token: string): string => (JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as { k: string }).k;

/** Yuklashni boshlaydi va `buf`ni "R2"ga qo'yadi (curl PUT o'rnida). */
async function startAndPut(id: string, buf: Buffer, opts: { declared?: number; contentType?: string | null } = {}): Promise<{ token: string; key: string }> {
  const res = await start(id, opts.declared ?? buf.length);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { uploadToken: string };
  const key = keyOf(body.uploadToken);
  store.objects.set(key, { buf, contentType: opts.contentType === undefined ? "video/mp4" : opts.contentType, modifiedAt: new Date() });
  return { token: body.uploadToken, key };
}

beforeAll(async () => {
  await migrateTestDb();
  ({ app } = await import("../../app.js"));
  ({ db } = await import("../../db/index.js"));
  s = await import("../../db/schema.js");
  up = await import("./main-video-upload.js");
  admin = await createTestUser({ role: "admin", name: "Owner" });
  admin2 = await createTestUser({ role: "admin", name: "Owner2" });
  staff = await createTestUser({ role: "staff", name: "Staff" });
});

beforeEach(() => {
  store.r2 = true;
  store.objects.clear();
  store.deleted.length = 0;
  revalidate.calls.length = 0;
});

describe("authorization", () => {
  it("staff get 403 and anonymous 401 on both routes", async () => {
    const { id } = await newPost();
    expect((await start(id, 1000, staff)).status).toBe(403);
    expect((await complete(id, { uploadToken: "x", expectedUpdatedAt: new Date().toISOString() }, staff)).status).toBe(403);
    expect((await send(`/admin/posts/${id}/main-video/upload`, null, "POST", { size: 10 })).status).toBe(401);
    expect((await send(`/admin/posts/${id}/main-video/upload/complete`, null, "POST", {})).status).toBe(401);
  });

  it("unknown post is 404, a malformed body is 400", async () => {
    expect((await start("00000000-0000-4000-8000-000000000000", 1000)).status).toBe(404);
    const { id } = await newPost();
    expect((await send(`/admin/posts/${id}/main-video/upload`, admin, "POST", { size: "big" })).status).toBe(400);
    expect((await send(`/admin/posts/${id}/main-video/upload/complete`, admin, "POST", {})).status).toBe(400);
  });
});

describe("start", () => {
  it("returns a PUT url, headers and a token whose key is under upload-video/ (never video/)", async () => {
    const { id } = await newPost();
    const res = await start(id, 123456);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { putUrl: string; headers: Record<string, string>; uploadToken: string; expiresAt: string; maxBytes: number };
    expect(body.headers).toEqual({ "Content-Type": "video/mp4" });
    expect(body.maxBytes).toBe(314_572_800);
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());
    const key = keyOf(body.uploadToken);
    expect(key).toMatch(/^upload-video\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.mp4$/);
    expect(body.putUrl).toContain(key);
  });

  it("refuses a size over the limit, a bad size, and local storage (r2_required)", async () => {
    const { id } = await newPost();
    const big = await start(id, 314_572_801);
    expect(big.status).toBe(400);
    expect(await big.json()).toMatchObject({ code: "too_large" });
    expect((await start(id, 0)).status).toBe(400);
    store.r2 = false;
    const local = await start(id, 1000);
    expect(local.status).toBe(409);
    expect(await local.json()).toMatchObject({ code: "r2_required" });
  });

  it("is rate limited per user", async () => {
    const { id } = await newPost();
    const limited = await createTestUser({ role: "admin", name: "Limited" });
    let last = 200;
    for (let i = 0; i < 32; i++) last = (await start(id, 1000, limited)).status;
    expect(last).toBe(429);
  });
});

describe("token", () => {
  const exp = () => Math.floor(Date.now() / 1000) + 600;
  const payload = { p: "p", k: "upload-video/2026/12/abc.mp4", s: 5, u: "u" };

  it("round-trips, and any tamper or foreign signature is rejected", () => {
    const t = up.signUploadToken({ ...payload, e: exp() });
    expect(up.verifyUploadToken(t)).toMatchObject(payload);
    const [body, sig] = t.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify({ v: 1, ...payload, s: 6, e: exp() })).toString("base64url");
    expect(up.verifyUploadToken(`${forged}.${sig}`)).toBeNull();
    expect(up.verifyUploadToken(`${body}.${sig.slice(0, -2)}AA`)).toBeNull();
    expect(up.verifyUploadToken(`${body}`)).toBeNull();
    expect(up.verifyUploadToken("")).toBeNull();
  });

  it("refuses keys outside upload-video/ even with a valid signature", () => {
    expect(up.verifyUploadToken(up.signUploadToken({ ...payload, k: "video/2026/12/abc.mp4", e: exp() }))).toBeNull();
    expect(up.verifyUploadToken(up.signUploadToken({ ...payload, k: "upload-video/../x.mp4", e: exp() }))).toBeNull();
  });
});

describe("complete", () => {
  it("success: sets mainVideo (source upload), keeps the key out of the public page, snapshots, audits, revalidates", async () => {
    const { id, slug } = await newPost("published");
    const { token, key } = await startAndPut(id, GOOD);
    const before = (await stored(id))!;
    const res = await complete(id, { uploadToken: token, expectedUpdatedAt: before.updatedAt.toISOString() });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as { alreadyApplied: boolean; mainVideo: Record<string, unknown>; updatedAt: string; warnings: string[] };
    expect(body.alreadyApplied).toBe(false);
    const row = (await stored(id))!;
    const finalKey = up.finalKeyFor(key);
    expect(finalKey).not.toBe(key);
    expect(finalKey.slice(0, 19)).toBe(key.slice(0, 19)); // same upload-video/YYYY/MM/ prefix
    expect(finalKey).toMatch(/^upload-video\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.mp4$/);
    expect(row.mainVideo).toMatchObject({ source: "upload", key: finalKey, url: `https://cdn.test/${finalKey}`, posterUrl: null, width: 128, height: 96, mime: "video/mp4" });
    expect(row.mainVideo).not.toHaveProperty("jobId");
    expect(Number(row.mainVideo!.seconds)).toBeGreaterThan(0.9);
    expect(row.updatedAt.toISOString()).toBe(body.updatedAt);
    // the verified bytes live under the new key; the (still presigned) upload key is gone, so a late PUT cannot alter them
    expect(store.objects.has(finalKey)).toBe(true);
    expect(store.objects.has(key)).toBe(false);
    expect(store.deleted).toEqual([key]);
    expect(revalidate.calls.flat().some((p) => p.includes(slug))).toBe(true);

    const revisions = await db.select().from(s.postRevisions).where(eq(s.postRevisions.postId, id));
    expect(revisions.length).toBeGreaterThan(0);
    const audit = await db.select().from(s.auditLog).where(eq(s.auditLog.entityId, id));
    expect(audit.some((a) => a.action === "post.update" && JSON.stringify(a.meta).includes("mainVideo"))).toBe(true);

    const pub = (await (await send(`/posts/${slug}`, null, "GET")).json()) as { mainVideo: Record<string, unknown> | null };
    expect(pub.mainVideo).toMatchObject({ source: "upload", url: `https://cdn.test/${finalKey}`, width: 128 });
    expect(pub.mainVideo).not.toHaveProperty("key");
    expect(pub.mainVideo).not.toHaveProperty("jobId");

    const adminView = (await (await send(`/admin/posts/${id}`, admin, "GET")).json()) as { mainVideo?: Record<string, unknown> | null };
    expect(adminView.mainVideo).toMatchObject({ source: "upload", key: finalKey });
  });

  it("is idempotent: the same token again changes nothing, even with a stale expectedUpdatedAt or an expired token", async () => {
    const { id } = await newPost();
    const { token, key } = await startAndPut(id, GOOD);
    const first = (await stored(id))!.updatedAt.toISOString();
    expect((await complete(id, { uploadToken: token, expectedUpdatedAt: first })).status).toBe(200);
    const after = (await stored(id))!;
    const again = await complete(id, { uploadToken: token, expectedUpdatedAt: first });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ alreadyApplied: true });
    expect((await stored(id))!.updatedAt.getTime()).toBe(after.updatedAt.getTime());
    expect(store.deleted).toEqual([key]); // only the promoted upload key, once
    expect(store.objects.has(up.finalKeyFor(key))).toBe(true);
  });

  it("a size that differs from the declared one deletes the object (422 size_mismatch)", async () => {
    const { id } = await newPost();
    const { token, key } = await startAndPut(id, GOOD, { declared: GOOD.length + 10 });
    const res = await complete(id, { uploadToken: token, expectedUpdatedAt: (await stored(id))!.updatedAt.toISOString() });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "size_mismatch" });
    expect(store.deleted).toEqual([key]);
    expect((await stored(id))!.mainVideo).toBeNull();
  });

  it("a wrong content type deletes the object (422 bad_type)", async () => {
    const { id } = await newPost();
    const { token, key } = await startAndPut(id, GOOD, { contentType: "text/html" });
    const res = await complete(id, { uploadToken: token, expectedUpdatedAt: (await stored(id))!.updatedAt.toISOString() });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "bad_type" });
    expect(store.deleted).toEqual([key]);
  });

  it("a file that fails the probe is deleted and not attached (HEVC, truncated, not an MP4)", async () => {
    const hevc = Buffer.from(GOOD);
    hevc.write("hvc1", hevc.indexOf("avc1", hevc.indexOf("moov", 0, "latin1"), "latin1"), "latin1");
    for (const [buf, code] of [
      [hevc, "unsupported_video_codec"],
      [GOOD.subarray(0, GOOD.length - 50), "bad_structure"],
      [Buffer.from("<html>not a video</html>".repeat(10)), "bad_structure"],
    ] as const) {
      const { id } = await newPost();
      const { token, key } = await startAndPut(id, Buffer.from(buf));
      const res = await complete(id, { uploadToken: token, expectedUpdatedAt: (await stored(id))!.updatedAt.toISOString() });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code });
      expect(store.deleted).toContain(key);
      expect((await stored(id))!.mainVideo).toBeNull();
    }
  });

  it("an object that was never uploaded is 409 upload_missing (nothing to delete)", async () => {
    const { id } = await newPost();
    const res = await start(id, GOOD.length);
    const { uploadToken } = (await res.json()) as { uploadToken: string };
    const done = await complete(id, { uploadToken, expectedUpdatedAt: (await stored(id))!.updatedAt.toISOString() });
    expect(done.status).toBe(409);
    expect(await done.json()).toMatchObject({ code: "upload_missing" });
    expect(store.deleted).toEqual([]);
  });

  it("tampered, expired, other-post and other-user tokens are refused and delete nothing", async () => {
    const { id } = await newPost();
    const other = await newPost();
    const { token, key } = await startAndPut(id, GOOD);
    const expected = (await stored(id))!.updatedAt.toISOString();
    const [body, sig] = token.split(".") as [string, string];

    const flipped = `${body}.${sig.slice(0, -2)}${sig.endsWith("AA") ? "BB" : "AA"}`;
    expect(await (await complete(id, { uploadToken: flipped, expectedUpdatedAt: expected })).json()).toMatchObject({ code: "bad_token" });

    const expired = up.signUploadToken({ p: id, k: key, s: GOOD.length, u: admin.id, e: Math.floor(Date.now() / 1000) - 5 });
    const exp = await complete(id, { uploadToken: expired, expectedUpdatedAt: expected });
    expect(exp.status).toBe(400);
    expect(await exp.json()).toMatchObject({ code: "token_expired" });

    const wrongPost = await complete(other.id, { uploadToken: token, expectedUpdatedAt: (await stored(other.id))!.updatedAt.toISOString() });
    expect(wrongPost.status).toBe(403);
    expect(await wrongPost.json()).toMatchObject({ code: "token_mismatch" });

    const wrongUser = await complete(id, { uploadToken: token, expectedUpdatedAt: expected }, admin2);
    expect(wrongUser.status).toBe(403);
    expect(await wrongUser.json()).toMatchObject({ code: "token_mismatch" });

    expect(store.deleted).toEqual([]);
    expect(store.objects.has(key)).toBe(true);
    expect((await stored(id))!.mainVideo).toBeNull();
  });

  it("a stale expectedUpdatedAt is a 409 conflict; the object stays so the caller can retry", async () => {
    const { id } = await newPost();
    const { token, key } = await startAndPut(id, GOOD);
    const stale = (await stored(id))!.updatedAt.toISOString();
    expect((await send(`/admin/posts/${id}`, admin, "PATCH", { title: "changed", expectedUpdatedAt: stale })).status).toBe(200);
    const res = await complete(id, { uploadToken: token, expectedUpdatedAt: stale });
    expect(res.status).toBe(409);
    expect(store.deleted).toEqual([]);
    const retry = await complete(id, { uploadToken: token, expectedUpdatedAt: (await stored(id))!.updatedAt.toISOString() });
    expect(retry.status).toBe(200);
    expect((await stored(id))!.mainVideo).toMatchObject({ key: up.finalKeyFor(key) });
  });

  it("unrelated edits keep the uploaded video; mainVideoJobId null removes it", async () => {
    const { id } = await newPost();
    const { token, key } = await startAndPut(id, GOOD);
    await complete(id, { uploadToken: token, expectedUpdatedAt: (await stored(id))!.updatedAt.toISOString() });
    const before = (await stored(id))!.mainVideo;
    expect((await send(`/admin/posts/${id}`, admin, "PATCH", { title: "new title", excerpt: "e" })).status).toBe(200);
    expect((await stored(id))!.mainVideo).toEqual(before);
    expect((await send(`/admin/posts/${id}`, admin, "PATCH", { mainVideoJobId: null })).status).toBe(200);
    expect((await stored(id))!.mainVideo).toBeNull();
    // Obyekt endi hech kimga ishora qilmaydi: tozalash uni (6 soatdan keyin) oladi.
    const removed = await up.sweepUploadedVideos(new Date(Date.now() + 7 * 3_600_000));
    expect(removed).toBe(1);
    expect(store.deleted).toEqual([key, up.finalKeyFor(key)]);
  });
});

describe("token window", () => {
  it("lets a slow PUT complete after the 30-minute presign expiry, and stays below the sweeper age", async () => {
    const { id } = await newPost();
    const res = await start(id, GOOD.length);
    const { uploadToken, expiresAt } = (await res.json()) as { uploadToken: string; expiresAt: string };
    const payload = up.verifyUploadToken(uploadToken)!;
    const window = payload.e * 1000 - Date.parse(expiresAt);
    expect(Math.abs(window - up.COMPLETE_GRACE_SECONDS * 1000)).toBeLessThan(1000); // `e` is whole seconds
    expect(payload.e * 1000 - Date.now()).toBeGreaterThan(1_800_000 + 3_600_000);
    expect(up.UPLOAD_TOKEN_WINDOW_MS).toBeLessThan(up.UPLOAD_ORPHAN_AGE_MS);
  });
});

describe("sweepUploadedVideos", () => {
  it("deletes only old, unreferenced upload-video objects (trashed posts still count as references)", async () => {
    const old = new Date(Date.now() - 7 * 3_600_000);
    const young = new Date(Date.now() - 3_600_000);
    const mk = (key: string, modifiedAt: Date) => store.objects.set(key, { buf: Buffer.alloc(4), contentType: "video/mp4", modifiedAt });
    mk("upload-video/2026/12/orphan-old.mp4", old);
    mk("upload-video/2026/12/orphan-young.mp4", young);
    mk("upload-video/2026/12/live.mp4", old);
    mk("upload-video/2026/12/trashed.mp4", old);
    mk("video/2026/12/render-output.mp4", old);
    const video = (key: string) => ({ source: "upload", key, url: `https://cdn.test/${key}`, posterUrl: null, width: 128, height: 96, seconds: 1, mime: "video/mp4" });
    const live = await newPost();
    const trashed = await newPost();
    await db.update(s.posts).set({ mainVideo: video("upload-video/2026/12/live.mp4") } as never).where(eq(s.posts.id, live.id));
    await db.update(s.posts).set({ mainVideo: video("upload-video/2026/12/trashed.mp4"), deletedAt: new Date() } as never).where(eq(s.posts.id, trashed.id));

    expect(await up.sweepUploadedVideos()).toBe(1);
    expect(store.deleted).toEqual(["upload-video/2026/12/orphan-old.mp4"]);
    expect([...store.objects.keys()].sort()).toEqual(["upload-video/2026/12/live.mp4", "upload-video/2026/12/orphan-young.mp4", "upload-video/2026/12/trashed.mp4", "video/2026/12/render-output.mp4"]);
  });
});
