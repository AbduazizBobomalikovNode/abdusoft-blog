import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import { migrateTestDb } from "../../test/migrate-test-db.js";
import { createTestUser, TEST_USER_PASSWORD, type TestUser } from "../../test/auth-test-helpers.js";
import { callTool, connect, mcpCall, type Json } from "../../test/mcp-harness.js";

vi.hoisted(() => {
  process.env.MCP_ENABLED = "true";
  process.env.MCP_WRITE_TOOLS_ENABLED = "true";
  process.env.MCP_REGISTRATION_RATE_LIMIT_MAX = "1000";
  process.env.MCP_REGISTRATION_RATE_LIMIT_GLOBAL_MAX = "1000";
  process.env.MCP_WRITE_LIMIT_UPLOADS_PER_HOUR = "3";
  process.env.VIDEO_ENABLED = "false";
});

const store = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), deleted: [] as string[] }));
vi.mock("../revalidate.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../revalidate.js")>()), revalidateWeb: () => undefined }));
vi.mock("../media/store.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../media/store.js")>();
  return {
    ...real,
    isR2Enabled: async () => true,
    presignPut: async ({ key }: { key: string }) => ({ url: `https://r2.test/${key}?sig=x`, headers: { "Content-Type": "video/mp4" }, expiresAt: new Date(Date.now() + 1_800_000) }),
    publicUrlForKey: async (key: string) => `https://cdn.test/${key}`,
    headStored: async (key: string) => (store.objects.has(key) ? { size: store.objects.get(key)!.length, contentType: "video/mp4" } : null),
    readStoredRange: async (key: string, offset: number, length: number) => store.objects.get(key)!.subarray(offset, offset + length),
    copyStored: async (src: string, dest: string) => void store.objects.set(dest, store.objects.get(src)!),
    deleteStoredFile: async (key: string) => void store.deleted.push(key),
  };
});

const GOOD = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../test/fixtures/tiny-h264-aac.mp4"));

let app: Hono;
let admin: TestUser;
let full: string;
let noMedia: string;
let postId: string;
let db: typeof import("../../db/index.js").db;
let s: typeof import("../../db/schema.js");

const call = (t: string, name: string, args: Record<string, unknown> = {}) => callTool(app, t, name, args);
const token = async () => ((await call(full, "get_post", { id: postId })).json as Json).post.updatedAt as string;

beforeAll(async () => {
  await migrateTestDb();
  ({ app } = await import("../../app.js"));
  ({ db } = await import("../../db/index.js"));
  s = await import("../../db/schema.js");
  admin = await createTestUser({ role: "admin", name: "Owner" });
  const creds = { email: admin.email, password: TEST_USER_PASSWORD };
  full = (await connect(app, creds, { scope: "blog:read posts:write media:upload offline_access" })).tokens.access_token;
  noMedia = (await connect(app, creds, { scope: "blog:read posts:write offline_access" })).tokens.access_token;
  const [row] = await db.insert(s.posts).values({ slug: "mcp-own-video", title: "t", contentJson: { type: "doc", content: [] }, contentHtml: "", toc: [], status: "draft" } as never).returning();
  postId = (row as { id: string }).id;
});

describe("create_main_video_upload / complete_main_video_upload", () => {
  it("are listed with their schemas", async () => {
    const tools = (await mcpCall(app, full, "tools/list")).body.result.tools as Json[];
    expect(tools.find((t) => t.name === "create_main_video_upload")!.inputSchema.properties).toHaveProperty("size_bytes");
    expect(tools.find((t) => t.name === "complete_main_video_upload")!.inputSchema.required).toContain("expected_updated_at");
  });

  it("need media:upload on top of posts:write", async () => {
    const r = await call(noMedia, "create_main_video_upload", { id: postId, size_bytes: 1000 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("media:upload");
    const c = await call(noMedia, "complete_main_video_upload", { id: postId, upload_token: "x", expected_updated_at: await token() });
    expect(c.isError).toBe(true);
  });

  it("full flow: curl command, then verify and attach; repeating is safe", async () => {
    const created = await call(full, "create_main_video_upload", { id: postId, size_bytes: GOOD.length });
    expect(created.isError, created.text).toBe(false);
    const j = created.json as Json;
    expect(j.put_url).toMatch(/^https:\/\/r2\.test\/upload-video\//);
    expect(j.headers).toEqual({ "Content-Type": "video/mp4" });
    expect(j.curl).toContain('curl -T file.mp4 -H "Content-Type: video/mp4"');
    expect(j.curl).toContain(j.put_url);
    const key = new URL(j.put_url as string).pathname.slice(1);
    store.objects.set(key, GOOD);

    const done = await call(full, "complete_main_video_upload", { id: postId, upload_token: j.upload_token, expected_updated_at: await token() });
    expect(done.isError, done.text).toBe(false);
    expect(done.json.post.mainVideo).toMatchObject({ source: "upload", width: 128, height: 96 });
    expect(done.json.post.mainVideo.key).not.toBe(key);
    expect(done.json.post.mainVideo.key).toMatch(/^upload-video\//);
    const got = (await call(full, "get_post", { id: postId })).json as Json;
    expect(got.post.mainVideo).toMatchObject({ source: "upload" });

    const again = await call(full, "complete_main_video_upload", { id: postId, upload_token: j.upload_token, expected_updated_at: await token() });
    expect(again.isError, again.text).toBe(false);
    expect(again.json.alreadyApplied).toBe(true);

    const removed = await call(full, "update_post", { id: postId, expected_updated_at: await token(), main_video_job_id: null });
    expect(removed.isError, removed.text).toBe(false);
    expect(((await call(full, "get_post", { id: postId })).json as Json).post.mainVideo).toBeNull();
  });

  it("a bad file is rejected with a code and deleted; a stale token is a conflict", async () => {
    const created = (await call(full, "create_main_video_upload", { id: postId, size_bytes: 40 })).json as Json;
    const key = new URL(created.put_url as string).pathname.slice(1);
    store.objects.set(key, Buffer.alloc(40, 1));
    const bad = await call(full, "complete_main_video_upload", { id: postId, upload_token: created.upload_token, expected_updated_at: await token() });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("bad_structure");
    expect(store.deleted).toContain(key);

    const created2 = (await call(full, "create_main_video_upload", { id: postId, size_bytes: GOOD.length })).json as Json;
    store.objects.set(new URL(created2.put_url as string).pathname.slice(1), GOOD);
    const conflict = await call(full, "complete_main_video_upload", { id: postId, upload_token: created2.upload_token, expected_updated_at: "2020-01-01T00:00:00.000Z" });
    expect(conflict.isError).toBe(true);
    expect(conflict.text.toLowerCase()).toContain("conflict");
  });

  it("starting uploads counts toward the upload rate limit", async () => {
    let limited = false;
    for (let i = 0; i < 4 && !limited; i++) {
      const r = await call(full, "create_main_video_upload", { id: postId, size_bytes: 1000 });
      limited = r.isError && r.text.includes("rate_limited");
    }
    expect(limited).toBe(true);
  });
});
