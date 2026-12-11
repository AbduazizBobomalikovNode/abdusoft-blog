import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import { migrateTestDb } from "../test/migrate-test-db.js";
import { createTestUser, type TestUser, TEST_ORIGIN } from "../test/auth-test-helpers.js";

vi.hoisted(() => {
  process.env.DISTRIBUTION_ENABLED = "true";
  process.env.API_ORIGIN = "https://api.example.test";
  process.env.WEB_ORIGIN = "https://blog.example.test";
  process.env.ADMIN_WRITE_RATE_LIMIT_MAX = "0";
});

let app: Hono;
let admin: TestUser;
let staff: TestUser;
let fx: typeof import("../lib/distribution/service/fixtures.js");
let env: typeof import("../lib/distribution/service/env.js");

async function call(path: string, cookie: string | null, init: { method?: string; body?: unknown } = {}) {
  return app.request(`/admin/distribution${path}`, {
    method: init.method ?? "GET",
    headers: { ...(cookie ? { cookie, origin: TEST_ORIGIN } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}
const json = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;

beforeAll(async () => {
  await migrateTestDb();
  ({ app } = await import("../app.js"));
  fx = await import("../lib/distribution/service/fixtures.js");
  env = await import("../lib/distribution/service/env.js");
  const sup = await import("../lib/distribution/service/test-support.js");
  const mock = sup.createPlatformMock();
  env.setDistributionFetch(mock.fetch);
  const images = await import("../lib/distribution/service/images.js");
  images.setSocialImageLoader((url) => sup.fakePreparedImage(url));
  admin = await createTestUser({ role: "admin", name: "Admin" });
  staff = await createTestUser({ role: "staff", name: "Staff" });
});
afterAll(() => env.setDistributionFetch(null));
beforeEach(async () => {
  await fx.clearAll();
});

describe("GET presets", () => {
  it("returns computed presets (admin only), nothing stored, github/bad ids refused", async () => {
    const post = await fx.insertPost({ contentText: "Bu maqola matnining birinchi xatboshisi ancha uzun va batafsil yozilgan. Ikkinchi gap ham bor." });
    const url = `/posts/${post.id}/instagram/presets`;
    expect((await call(url, null)).status).toBe(401);
    expect((await call(url, staff.cookie)).status).toBe(403);
    const res = await call(url, admin.cookie);
    expect(res.status).toBe(200);
    const body = await json<{ provider: string; presets: Array<{ key: string; text: string; length: number; limit: number; checks: unknown[]; canSend: boolean; options: { hashtags: { max: number } } }>; choice: unknown; defaultOptions: { hashtags: { max: number } } }>(res);
    expect(body.presets.map((p) => p.key)).toEqual(["short", "medium", "full", "carousel", "reel"]);
    for (const p of body.presets) {
      expect(p.limit).toBe(2200);
      expect(p.length).toBeLessThanOrEqual(2200);
      expect(p.options.hashtags.max).toBe(5);
      expect(p.text).not.toContain("http");
      expect(p.checks.length).toBeGreaterThan(0);
    }
    expect(body.choice).toBeNull();
    expect(body.defaultOptions.hashtags.max).toBe(5);
    expect((await call(`/posts/${post.id}/github/presets`, admin.cookie)).status).toBe(400);
    expect((await call(`/posts/${post.id}/nope/presets`, admin.cookie)).status).toBe(404);
    expect((await call(`/posts/not-a-uuid/x/presets`, admin.cookie)).status).toBe(404);
    expect((await call(`/posts/00000000-0000-4000-8000-000000000000/x/presets`, admin.cookie)).status).toBe(404);
  });
});

describe("choice endpoints", () => {
  it("PUT sets a preset or version choice, DELETE clears it; reflected in presets and the post response", async () => {
    const post = await fx.insertPost();
    const base = `/posts/${post.id}/x/choice`;
    expect((await call(base, null, { method: "PUT", body: { kind: "preset", presetKey: "no-link" } })).status).toBe(401);
    expect((await call(base, staff.cookie, { method: "PUT", body: { kind: "preset", presetKey: "no-link" } })).status).toBe(403);
    expect((await call(base, admin.cookie, { method: "PUT", body: { kind: "preset", presetKey: "bogus" } })).status).toBe(400);
    expect((await call(base, admin.cookie, { method: "PUT", body: { kind: "preset" } })).status).toBe(400);
    expect((await call(base, admin.cookie, { method: "PUT", body: { kind: "preset", presetKey: "no-link", extra: 1 } })).status).toBe(400);
    const ok = await call(base, admin.cookie, { method: "PUT", body: { kind: "preset", presetKey: "no-link" } });
    expect(ok.status).toBe(200);
    expect(await json(ok)).toMatchObject({ kind: "preset", presetKey: "no-link", versionId: null, provider: "x" });

    const listed = await json<{ choice: { presetKey: string } | null }>(await call(`/posts/${post.id}/x/presets`, admin.cookie));
    expect(listed.choice).toMatchObject({ presetKey: "no-link" });
    const ver = await json<{ id: string }>(await call(`/posts/${post.id}/x/versions`, admin.cookie, { method: "POST", body: { text: "Versiya" } }));
    expect((await call(base, admin.cookie, { method: "PUT", body: { kind: "version", versionId: ver.id } })).status).toBe(200);
    const all = await json<{ choices: Array<{ kind: string; versionId: string | null }>; versions: Array<{ id: string; isPrimary: boolean }> }>(await call(`/posts/${post.id}`, admin.cookie));
    expect(all.choices).toEqual([expect.objectContaining({ kind: "version", versionId: ver.id })]);
    expect(all.versions).toEqual([expect.objectContaining({ id: ver.id, isPrimary: true })]);

    expect(await json(await call(base, admin.cookie, { method: "DELETE" }))).toEqual({ cleared: true });
    expect(await json(await call(base, admin.cookie, { method: "DELETE" }))).toEqual({ cleared: false });
    expect((await call(`/posts/${post.id}/github/choice`, admin.cookie, { method: "PUT", body: { kind: "preset", presetKey: "short" } })).status).toBe(400);
  });
});

describe("presetKey / options in request bodies", () => {
  it("preview accepts presetKey and options; invalid ones are 400; unsupported media is a clear error", async () => {
    const post = await fx.insertPost();
    await fx.insertAccount("x", new Date());
    const pv = await call(`/posts/${post.id}/x/preview`, admin.cookie, { method: "POST", body: { presetKey: "no-link" } });
    expect(pv.status).toBe(200);
    const body = await json<{ text: string; variantSource: string; presetKey: string; options: { link: { include: boolean } } }>(pv);
    expect(body).toMatchObject({ variantSource: "explicit", presetKey: "no-link", options: { link: { include: false } } });
    expect(body.text).not.toContain("https://");
    const legacy = await json<{ variantSource: string; options: unknown }>(await call(`/posts/${post.id}/x/preview`, admin.cookie, { method: "POST", body: {} }));
    expect(legacy).toMatchObject({ variantSource: "default", options: null });
    expect((await call(`/posts/${post.id}/x/preview`, admin.cookie, { method: "POST", body: { options: { bogus: 1 } } })).status).toBe(400);
    expect((await call(`/posts/${post.id}/x/preview`, admin.cookie, { method: "POST", body: { options: { hashtags: { max: 99 } } } })).status).toBe(400);
    const media = await call(`/posts/${post.id}/linkedin/draft`, admin.cookie, { method: "PUT", body: { options: { media: { kind: "video" } } } });
    expect(media.status).toBe(400);
    expect((await json<{ error: string }>(media)).error).toMatch(/hali qo'llanmaydi/);
    const draft = await call(`/posts/${post.id}/x/draft`, admin.cookie, { method: "PUT", body: { presetKey: "thread" } });
    expect(draft.status).toBe(200);
    expect(await json(draft)).toMatchObject({ presetKey: "thread", xThread: true, xThreadNumbering: true, text: null });
    const sch = await call(`/posts/${post.id}/x/schedule`, admin.cookie, { method: "POST", body: { scheduledAt: new Date(Date.now() + 3_600_000).toISOString(), presetKey: "no-link" } });
    expect(sch.status).toBe(200);
    expect(await json(sch)).toMatchObject({ status: "scheduled", presetKey: "no-link" });
  });

  it("plan with presetKey; versions accept presetKey/options and expose basePreset/options", async () => {
    const post = await fx.insertPost({ status: "draft", publishedAt: null });
    const plan = await call(`/posts/${post.id}/threads/plan`, admin.cookie, { method: "PUT", body: { delayMinutes: 30, presetKey: "short-link" } });
    expect(plan.status).toBe(200);
    expect(await json(plan)).toMatchObject({ presetKey: "short-link", planDelayMinutes: 30 });
    const ver = await call(`/posts/${post.id}/threads/versions`, admin.cookie, { method: "POST", body: { presetKey: "medium-image", name: "Custom" } });
    expect(ver.status).toBe(201);
    const v = await json<{ id: string; basePreset: string; options: { media: { kind: string } }; updatedAt: string }>(ver);
    expect(v).toMatchObject({ basePreset: "medium-image", options: { media: { kind: "image" } } });
    const patched = await call(`/versions/${v.id}`, admin.cookie, { method: "PATCH", body: { options: { length: "l" } } });
    expect(patched.status).toBe(200);
    expect(await json(patched)).toMatchObject({ options: { length: "l" } });
    expect((await call(`/versions/${v.id}`, admin.cookie, { method: "PATCH", body: { options: { media: { kind: "images" } } } })).status).toBe(400);
  });
});
