import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { auditLog, bannedDevices, comments, posts } from "../db/schema.js";
import { createTestUser, type TestUser } from "../test/auth-test-helpers.js";
import { migrateTestDb } from "../test/migrate-test-db.js";

// `app` migratsiyadan KEYIN dinamik import qilinadi (modul yuklashda DB o'qiydi).
let app: Hono;
let admin: TestUser;
let postId: string;
let seq = 0;

const ORIGIN = config.WEB_ORIGIN;
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method,
    headers: {
      cookie: admin.cookie,
      origin: ORIGIN,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
const get = (path: string) => call("GET", path);

async function addComment(
  over: Partial<typeof comments.$inferInsert> & { pid?: string } = {},
): Promise<typeof comments.$inferSelect> {
  const { pid, ...rest } = over;
  const n = ++seq;
  const [row] = await db
    .insert(comments)
    .values({
      postId: pid ?? postId,
      path: String(n).padStart(6, "0"),
      depth: 0,
      authorName: `Muallif ${n}`,
      body: `izoh ${n}`,
      bodyHtml: `<p>izoh ${n}</p>`,
      authorTokenHash: `tok-${n}-${Date.now()}`,
      ipHash: `ip-${n}`,
      ...rest,
    })
    .returning();
  return row!;
}

async function newPost(title: string, deleted = false) {
  const [p] = await db
    .insert(posts)
    .values({
      slug: `adm-c-${Date.now()}-${++seq}`,
      title,
      contentJson: { type: "doc", content: [] },
      contentHtml: "<p></p>",
      contentText: "",
      toc: [],
      status: "published",
      deletedAt: deleted ? new Date() : null,
    })
    .returning();
  return p!.id;
}

beforeAll(async () => {
  await migrateTestDb();
  ({ app } = await import("../app.js"));
  admin = await createTestUser({ role: "admin", name: "Admin" });
  postId = await newPost("Asosiy post");
});

describe("CSRF (hono/csrf) on /admin", () => {
  it("rejects a cross-origin text/plain POST with 403 and does nothing", async () => {
    const c = await addComment();
    const res = await app.request(`/admin/comments/${c.id}/ban`, {
      method: "POST",
      headers: { cookie: admin.cookie, origin: "https://evil.example", "content-type": "text/plain" },
      body: "{}",
    });
    expect(res.status).toBe(403);
    expect(await db.select().from(bannedDevices).where(eq(bannedDevices.deviceHash, c.authorTokenHash!))).toHaveLength(0);
  });

  it("rejects a body-less cross-origin DELETE (no content-type counts as form-like)", async () => {
    const c = await addComment();
    const res = await app.request(`/admin/comments/${c.id}`, {
      method: "DELETE",
      headers: { cookie: admin.cookie, origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(await db.select().from(comments).where(eq(comments.id, c.id))).toHaveLength(1);
  });

  it("rejects a cross-site browser request that carries only Sec-Fetch-Site; a cookie request with neither header is checked too; cookie-less requests pass", async () => {
    const c = await addComment();
    const crossSite = await app.request(`/admin/comments/${c.id}`, {
      method: "DELETE",
      headers: { cookie: admin.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);
    // Origin'siz eski brauzer formasi: cookie bor -> tekshiriladi va rad etiladi.
    const oldBrowserForm = await app.request(`/admin/comments/${c.id}/ban`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "text/plain" },
      body: "{}",
    });
    expect(oldBrowserForm.status).toBe(403);
    // Cookie'siz (curl/server) -> CSRF tekshiruvi yo'q; sessiya yo'q bo'lgani uchun 401.
    const noCookie = await app.request(`/admin/comments/${c.id}/ban`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    });
    expect(noCookie.status).toBe(401);
  });

  it("skips the CSRF check for Authorization: Bearer without a cookie (mobile app), but not when a cookie is also sent", async () => {
    const c = await addComment();
    const headers = { origin: "https://evil.example", "content-type": "text/plain", authorization: "Bearer some-token" };
    const bearer = await app.request(`/admin/comments/${c.id}/ban`, { method: "POST", headers, body: "{}" });
    // CSRF o'tdi; token yaroqsiz bo'lgani uchun avtorizatsiya 401 beradi (403 emas).
    expect(bearer.status).toBe(401);
    const withCookie = await app.request(`/admin/comments/${c.id}/ban`, {
      method: "POST",
      headers: { ...headers, cookie: admin.cookie },
      body: "{}",
    });
    expect(withCookie.status).toBe(403);
  });

  it("allows a JSON request from the web origin", async () => {
    const c = await addComment();
    const res = await call("PATCH", `/admin/comments/${c.id}`, { status: "hidden" });
    expect(res.status).toBe(200);
  });

  it("allows a body-less DELETE from the web origin", async () => {
    const c = await addComment();
    expect((await call("DELETE", `/admin/comments/${c.id}`)).status).toBe(200);
  });
});

describe("id and filter validation", () => {
  it("returns 400 (not 500) for a malformed :id on every comment/ban route", async () => {
    expect((await call("PATCH", "/admin/comments/not-a-uuid", { status: "hidden" })).status).toBe(400);
    expect((await call("DELETE", "/admin/comments/not-a-uuid")).status).toBe(400);
    expect((await call("POST", "/admin/comments/not-a-uuid/reply", { body: "x" })).status).toBe(400);
    expect((await call("POST", "/admin/comments/not-a-uuid/ban", {})).status).toBe(400);
    expect((await call("POST", "/admin/comments/not-a-uuid/send-to-telegram")).status).toBe(400);
    expect((await call("DELETE", "/admin/bans/not-a-uuid")).status).toBe(400);
    const res = await call("PATCH", "/admin/comments/not-a-uuid", { status: "hidden" });
    expect(((await res.json()) as { error: string }).error).toBeTruthy();
  });

  it("returns 400 for a bad postId filter and an over-long q; 404 for an unknown valid id", async () => {
    expect((await get("/admin/comments?postId=nope")).status).toBe(400);
    expect((await get(`/admin/comments?q=${"a".repeat(201)}`)).status).toBe(400);
    expect((await get(`/admin/comments?q=${"a".repeat(200)}`)).status).toBe(200);
    expect((await call("PATCH", `/admin/comments/${UNKNOWN_ID}`, { status: "hidden" })).status).toBe(404);
  });

  it("rejects bulk ids that are not uuids or exceed 100", async () => {
    expect((await call("POST", "/admin/comments/bulk", { ids: ["x"], status: "hidden" })).status).toBe(400);
    const many = Array.from({ length: 101 }, () => crypto.randomUUID());
    expect((await call("POST", "/admin/comments/bulk", { ids: many, status: "hidden" })).status).toBe(400);
  });

  it("maps a Postgres 22P02 error raised inside a handler to 400, other errors stay 500", async () => {
    const { sql } = await import("drizzle-orm");
    const { appErrorHandler } = await import("../app.js");
    const mini = new Hono()
      .onError(appErrorHandler)
      .get("/22p02", async () => {
        await db.execute(sql`select 'x'::uuid`);
        return new Response("unreachable");
      })
      .get("/boom", () => {
        throw new Error("boom");
      });
    expect((await mini.request("/22p02")).status).toBe(400);
    const silence = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await mini.request("/boom")).status).toBe(500);
    silence.mockRestore();
  });
});

describe("bulk status", () => {
  it("dedupes ids and records per-id previous status in the audit log", async () => {
    const a = await addComment({ status: "pending" });
    const b = await addComment({ status: "visible" });
    const res = await call("POST", "/admin/comments/bulk", { ids: [a.id, a.id, b.id], status: "hidden" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { updated: number }).updated).toBe(2);

    const rows = await db.select().from(comments).where(eq(comments.postId, postId));
    expect(rows.find((r) => r.id === a.id)!.status).toBe("hidden");

    const logs = await db.select().from(auditLog).where(eq(auditLog.action, "comment.bulk_status"));
    const meta = logs.map((l) => l.meta as { previousStatuses?: Record<string, string> }).find((m) => m.previousStatuses?.[a.id]);
    expect(meta?.previousStatuses).toMatchObject({ [a.id]: "pending", [b.id]: "visible" });
  });

  it("recounts the post once and marks deletedAt for deleted", async () => {
    const pid = await newPost("Hisob post");
    const a = await addComment({ pid });
    const b = await addComment({ pid });
    await call("POST", "/admin/comments/bulk", { ids: [a.id, b.id], status: "visible" });
    const [p1] = await db.select().from(posts).where(eq(posts.id, pid));
    expect(p1!.commentsCount).toBe(2);
    await call("POST", "/admin/comments/bulk", { ids: [a.id, b.id], status: "deleted" });
    const [p2] = await db.select().from(posts).where(eq(posts.id, pid));
    expect(p2!.commentsCount).toBe(0);
    const [row] = await db.select().from(comments).where(eq(comments.id, a.id));
    expect(row!.deletedAt).not.toBeNull();
  });
});

describe("single PATCH audit meta", () => {
  it("includes previousStatus", async () => {
    const c = await addComment({ status: "pending" });
    expect((await call("PATCH", `/admin/comments/${c.id}`, { status: "visible" })).status).toBe(200);
    const [log] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "comment.status"), eq(auditLog.entityId, c.id)));
    expect(log!.meta).toMatchObject({ status: "visible", previousStatus: "pending" });
  });
});

describe("ban availability", () => {
  it("409 and no banned_devices row for a web comment without token/ip hash", async () => {
    const c = await addComment({ authorTokenHash: null, ipHash: null });
    const before = await db.select().from(bannedDevices);
    const res = await call("POST", `/admin/comments/${c.id}/ban`, {});
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("bloklab bo'lmaydi");
    expect(await db.select().from(bannedDevices)).toHaveLength(before.length);
  });

  it("409 for an admin-authored comment; canBan=false in the list", async () => {
    const c = await addComment({ authorUserId: admin.id, authorName: "Admin" });
    expect((await call("POST", `/admin/comments/${c.id}/ban`, {})).status).toBe(409);
    const list = (await (await get(`/admin/comments?postId=${postId}&limit=100`)).json()) as {
      items: { id: string; canBan: boolean }[];
    };
    expect(list.items.find((i) => i.id === c.id)!.canBan).toBe(false);
  });

  it("bans a normal web author, hides their visible comments", async () => {
    const hash = `ban-me-${Date.now()}`;
    const a = await addComment({ authorTokenHash: hash });
    const b = await addComment({ authorTokenHash: hash });
    const res = await call("POST", `/admin/comments/${a.id}/ban`, { reason: "spam" });
    expect(res.status).toBe(200);
    expect(await db.select().from(bannedDevices).where(eq(bannedDevices.deviceHash, hash))).toHaveLength(1);
    const [rowB] = await db.select().from(comments).where(eq(comments.id, b.id));
    expect(rowB!.status).toBe("hidden");
  });
});

describe("list: parent, replies, counts", () => {
  it("fills parent, replyCount and hasAdminReply", async () => {
    const pid = await newPost("Zanjir post");
    const long = "x".repeat(250);
    const parent = await addComment({ pid, body: long, authorName: "Ota" });
    const child1 = await addComment({ pid, parentId: parent.id, path: `${parent.path}.000001`, depth: 1, status: "hidden" });
    await addComment({ pid, parentId: parent.id, path: `${parent.path}.000002`, depth: 1, authorUserId: admin.id });

    const list = (await (await get(`/admin/comments?postId=${pid}&limit=100`)).json()) as {
      items: {
        id: string;
        parent: { id: string; authorName: string; excerpt: string; status: string } | null;
        replyCount: number;
        hasAdminReply: boolean;
      }[];
    };
    const p = list.items.find((i) => i.id === parent.id)!;
    expect(p).toMatchObject({ parent: null, replyCount: 2, hasAdminReply: true });
    const c1 = list.items.find((i) => i.id === child1.id)!;
    expect(c1.replyCount).toBe(0);
    expect(c1.hasAdminReply).toBe(false);
    expect(c1.parent).toMatchObject({ id: parent.id, authorName: "Ota", status: "visible" });
    expect(c1.parent!.excerpt).toHaveLength(201);
    expect(c1.parent!.excerpt.endsWith("…")).toBe(true);
  });

  it("counts respect the active filters except status/source; total respects all", async () => {
    const pid = await newPost("Hisob filtr");
    await addComment({ pid, status: "pending" });
    await addComment({ pid, status: "pending", source: "telegram", tgChatId: -1001, tgMessageId: 9100 + seq });
    await addComment({ pid, status: "visible" });
    await addComment({ pid, status: "hidden" });

    const res = (await (await get(`/admin/comments?postId=${pid}&status=pending`)).json()) as {
      total: number;
      counts: Record<string, number>;
      sourceCounts: Record<string, number>;
    };
    expect(res.total).toBe(2);
    expect(res.counts).toMatchObject({ all: 4, pending: 2, visible: 1, hidden: 1, deleted: 0 });
    expect(res.sourceCounts).toMatchObject({ all: 2, web: 1, telegram: 1 });

    const web = (await (await get(`/admin/comments?postId=${pid}&source=web`)).json()) as typeof res;
    expect(web.total).toBe(3);
    expect(web.counts).toMatchObject({ all: 3, pending: 1 });
    expect(web.sourceCounts).toMatchObject({ all: 4, web: 3, telegram: 1 });
  });
});

describe("GET /admin/comments/posts", () => {
  it("lists posts with comments (not trashed), pending first, and is not captured by /:id", async () => {
    const quiet = await newPost("Jim post");
    await addComment({ pid: quiet, status: "visible" });
    const busy = await newPost("Band post");
    await addComment({ pid: busy, status: "pending" });
    await addComment({ pid: busy, status: "visible" });
    const trashed = await newPost("Chiqindi post", true);
    await addComment({ pid: trashed });
    await newPost("Izohsiz post");

    const res = await get("/admin/comments/posts");
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: { id: string; title: string; total: number; pending: number }[] };
    const ids = items.map((i) => i.id);
    expect(ids).toContain(busy);
    expect(ids).toContain(quiet);
    expect(ids).not.toContain(trashed);
    expect(items.find((i) => i.id === busy)).toMatchObject({ title: "Band post", total: 2, pending: 1 });
    expect(ids.indexOf(busy)).toBeLessThan(ids.indexOf(quiet));
    expect(items.length).toBeLessThanOrEqual(200);
  });
});

describe("POST /admin/comments/:id/reply response", () => {
  it("returns { id, item } with the created reply as a list item", async () => {
    const parent = await addComment({ authorName: "Savolchi", body: "Savol?" });
    const res = await call("POST", `/admin/comments/${parent.id}/reply`, { body: "Javob" });
    expect(res.status).toBe(201);
    const data = (await res.json()) as {
      id: string;
      item: { id: string; body: string; authorIsAdmin: boolean; parent: { id: string; excerpt: string } | null; replyCount: number };
    };
    expect(data.item.id).toBe(data.id);
    expect(data.item).toMatchObject({ body: "Javob", authorIsAdmin: true, replyCount: 0 });
    expect(data.item.parent).toMatchObject({ id: parent.id, excerpt: "Savol?" });
  });
});
