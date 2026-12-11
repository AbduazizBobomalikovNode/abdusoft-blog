import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { migrateTestDb } from "../../test/migrate-test-db.js";
import { createTestUser, TEST_USER_PASSWORD, type TestUser } from "../../test/auth-test-helpers.js";
import { ALL_BLOG_SCOPES, API, authorize, callTool, connect, exchangeCode, mcpCall, type Json } from "../../test/mcp-harness.js";

vi.hoisted(() => {
  process.env.MCP_ENABLED = "true";
  process.env.MCP_WRITE_TOOLS_ENABLED = "true";
  process.env.DISTRIBUTION_ENABLED = "true";
  process.env.MCP_REGISTRATION_RATE_LIMIT_MAX = "1000";
  process.env.MCP_REGISTRATION_RATE_LIMIT_GLOBAL_MAX = "1000";
});

let app: Hono;
let admin: TestUser;
let full: string;
let readOnly: string;
let telegramOnly: string;
let socialOnly: string;
let db: typeof import("../../db/index.js").db;
let s: typeof import("../../db/schema.js");
let fx: typeof import("../distribution/service/fixtures.js");
let sup: typeof import("../distribution/service/test-support.js");
let env: typeof import("../distribution/service/env.js");
let runner: typeof import("../distribution/service/runner.js");
let mock: ReturnType<typeof import("../distribution/service/test-support.js").createPlatformMock>;
const NOW = new Date("2026-11-26T10:00:00Z");

const WRITE_NAMES = ["save_distribution_text", "send_distribution", "schedule_distribution", "cancel_distribution", "retry_distribution", "remove_distribution_from_platform", "create_distribution_version", "update_distribution_version", "delete_distribution_version", "set_distribution_primary", "set_distribution_plan", "clear_distribution_plan", "set_distribution_choice", "clear_distribution_choice"];
const READ_NAMES = ["list_distribution_channels", "preview_distribution", "list_post_distributions", "get_distribution_status", "list_distribution_versions", "list_distribution_presets"];

const call = (name: string, args: Record<string, unknown> = {}, t = full) => callTool(app, t, name, args);
const ok = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await call(name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return r.json as Json;
};
const fails = async (name: string, args: Record<string, unknown>, code: string, t = full) => {
  const r = await call(name, args, t);
  expect(r.isError, `${name} should fail: ${r.text}`).toBe(true);
  expect(r.json.error.code, r.text).toBe(code);
  return r.json.error as Json;
};

/** Sxema darajasidagi (SDK) rad etish: `isError` true, har qanday xabar bilan. */
const rejected = async (name: string, args: Record<string, unknown>) => {
  const r = await call(name, args);
  expect(r.isError, `${name} should be rejected: ${r.text}`).toBe(true);
};

beforeAll(async () => {
  await migrateTestDb();
  ({ app } = await import("../../app.js"));
  ({ db } = await import("../../db/index.js"));
  s = await import("../../db/schema.js");
  fx = await import("../distribution/service/fixtures.js");
  sup = await import("../distribution/service/test-support.js");
  env = await import("../distribution/service/env.js");
  runner = await import("../distribution/service/runner.js");
  const images = await import("../distribution/service/images.js");
  mock = sup.createPlatformMock();
  env.setDistributionFetch(mock.fetch);
  env.setDistributionClock(() => NOW);
  images.setSocialImageLoader((url) => sup.fakePreparedImage(url));
  admin = await createTestUser({ role: "admin" });
  const creds = { email: admin.email, password: TEST_USER_PASSWORD };
  // `social:post` — ijtimoiy tarmoqqa post chiqarishning ALOHIDA ruxsati (Telegram `channels:send`dan mustaqil).
  full = (await connect(app, creds, { scope: `${ALL_BLOG_SCOPES} social:post` })).tokens.access_token;
  telegramOnly = (await connect(app, creds, { scope: ALL_BLOG_SCOPES })).tokens.access_token; // channels:send BOR, social:post YO'Q
  socialOnly = (await connect(app, creds, { scope: "blog:read posts:publish social:post offline_access" })).tokens.access_token; // channels:send YO'Q
  readOnly = (await connect(app, { email: admin.email, password: TEST_USER_PASSWORD }, { scope: "blog:read offline_access" })).tokens.access_token;
  // Provayderlar maqola havolasi https bo'lishini talab qiladi; ulanish oqimi (localhost) tugagach veb-origin almashtiriladi.
  const { config } = await import("../../config.js");
  config.WEB_ORIGIN = "https://blog.example.test";
});

afterAll(() => {
  env.setDistributionFetch(null);
  env.setDistributionClock(null);
});

beforeEach(async () => {
  mock.reset();
  await fx.clearAll();
});

describe("registry", () => {
  it("lists the 6 read and 14 write distribution tools; nothing about connecting accounts, credentials or tokens", async () => {
    const tools = (await mcpCall(app, full, "tools/list")).body.result.tools as Json[];
    const names = tools.map((t) => t.name);
    for (const n of [...READ_NAMES, ...WRITE_NAMES]) expect(names).toContain(n);
    const dist = tools.filter((t) => [...READ_NAMES, ...WRITE_NAMES].includes(t.name));
    expect(dist.map((t) => t.name).filter((n) => /connect|credential|token|account|secret/i.test(n))).toEqual([]);
    for (const t of dist) {
      const props = Object.keys((t.inputSchema as Json).properties ?? {});
      expect(props.filter((p) => /token|secret|credential|client/i.test(p)), t.name).toEqual([]);
      expect((t.inputSchema as Json).additionalProperties, t.name).toBe(false);
    }
  });
  it("annotations: read tools are closed-world read-only; send/schedule/retry/remove act on the open (public) world", async () => {
    const tools = (await mcpCall(app, full, "tools/list")).body.result.tools as Json[];
    const by = (n: string) => tools.find((t) => t.name === n)!.annotations as Json;
    for (const n of READ_NAMES) expect(by(n), n).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    for (const n of ["send_distribution", "schedule_distribution", "retry_distribution", "remove_distribution_from_platform"]) expect(by(n).openWorldHint, n).toBe(true);
    expect(by("remove_distribution_from_platform").destructiveHint).toBe(true);
    expect(by("send_distribution").readOnlyHint).toBe(false);
    const send = tools.find((t) => t.name === "send_distribution")!;
    expect(send.description).toMatch(/PUBLIC INTERNET/);
    expect(send.description).toMatch(/EVERY TIME/);
    expect(send.description).toMatch(/Nothing is ever sent automatically/);
  });
  it("is gated by the write switch for write tools (read tools stay with the flag)", async () => {
    const { config } = await import("../../config.js");
    const { getTools } = await import("./tools/index.js");
    config.MCP_WRITE_TOOLS_ENABLED = false;
    try {
      const names = getTools().map((t) => t.name);
      for (const n of READ_NAMES) expect(names).toContain(n);
      for (const n of WRITE_NAMES) expect(names).not.toContain(n);
    } finally {
      config.MCP_WRITE_TOOLS_ENABLED = true;
    }
  });
});

describe("read tools", () => {
  it("list_distribution_channels: state per channel, Telegram read-only, no token fields", async () => {
    await fx.insertAccount("linkedin", NOW);
    const r = await call("list_distribution_channels");
    expect(r.isError).toBe(false);
    const j = r.json as Json;
    expect(j.autoPost).toBe(false);
    expect(j.channels.map((c: Json) => c.id)).toEqual(["linkedin", "x", "threads", "instagram", "github", "telegram"]);
    expect(j.channels[0]).toMatchObject({ connected: true, ready: true, account: { displayName: "Test Owner", tokenState: "ok" } });
    expect(j.channels[1]).toMatchObject({ connected: false, ready: false });
    expect(j.channels.at(-1)).toMatchObject({ id: "telegram", readOnly: true });
    for (const t of Object.values(sup.TOKENS)) expect(r.text).not.toContain(t);
    expect(r.text).not.toMatch(/accessToken|refreshToken|clientSecret/);
  });
  it("preview_distribution / send_distribution: x_thread returns the tweet parts; send stores the mode; default stays a single tweet", async () => {
    const post = await fx.insertPost();
    await fx.insertAccount("x", NOW);
    const text = "Birinchi\n---\nIkkinchi";
    const single = await ok("preview_distribution", { post_id: post.id, channel: "x", text: "Oddiy" });
    expect(single).toMatchObject({ xThread: false });
    expect(single.threadParts).toBeUndefined();
    const j = await ok("preview_distribution", { post_id: post.id, channel: "x", text, x_thread: true, x_thread_numbering: true });
    expect(j).toMatchObject({ xThread: true, xThreadNumbering: true, threadPartCount: 2, threadMaxParts: 15, canSend: true });
    expect(j.threadParts.map((p: Json) => p.text)).toEqual(["Birinchi 1/2", "Ikkinchi 2/2"]);
    expect(j.untrustedFields).toContain("threadParts[].text");
    const d = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), text, x_thread: true, dry_run: true });
    expect(d.threadPartCount).toBe(2);
    const sent = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), text, x_thread: true, x_thread_numbering: true });
    expect(sent.distribution).toMatchObject({ xThread: true, xThreadNumbering: true, threadPosted: 0 });
    expect(mock.calls).toHaveLength(0);
  });

  it("preview_distribution: text, platform-counted length, image, checks; read-only (nothing saved, no platform call)", async () => {
    const post = await fx.insertPost();
    await fx.insertAccount("x", NOW);
    const j = await ok("preview_distribution", { post_id: post.id, channel: "x", text: "Salom https://blog.example.test/x" });
    expect(j).toMatchObject({ canSend: true, limit: 280, unit: "weighted", length: 29 });
    expect(j.image.source).toBe("cover");
    expect(j.checks.some((c: Json) => c.message && c.status)).toBe(true);
    expect(j.untrusted).toBe(true);
    expect(j.untrustedFields).toContain("text");
    expect(await db.select().from(s.distributions)).toHaveLength(0);
    expect(mock.calls).toHaveLength(0);
    const over = await ok("preview_distribution", { post_id: post.id, channel: "x", text: "a".repeat(281) });
    expect(over.canSend).toBe(false);
  });
  it("list_post_distributions and get_distribution_status; needs_checking tells the assistant not to retry", async () => {
    const post = await fx.insertPost();
    const [d] = await db.insert(s.distributions).values({ postId: post.id, provider: "x", status: "needs_checking", lastErrorKind: "outcome_unknown", lastErrorMessage: "noaniq" }).returning();
    const list = await ok("list_post_distributions", { post_id: post.id });
    expect(list.distributions).toHaveLength(1);
    const st = await ok("get_distribution_status", { distribution_id: d!.id });
    expect(st.distribution.status).toBe("needs_checking");
    expect(st.needsHuman).toMatch(/owner must verify/);
    expect(st.untrusted).toBe(true);
    await fails("get_distribution_status", { distribution_id: "00000000-0000-4000-8000-000000000000" }, "not_found");
    await rejected("get_distribution_status", { distribution_id: "nope" });
  });
});

describe("permissions", () => {
  it("write tools need social:post (not the Telegram channels:send); read tools only blog:read", async () => {
    const post = await fx.insertPost();
    await ok("list_distribution_channels");
    expect((await call("list_distribution_channels", {}, readOnly)).isError).toBe(false);
    // Salohiyatsiz token: yozuv vositalari ro'yxatda ham yo'q, chaqirsa ham rad
    const r = await call("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString() }, readOnly);
    expect(r.isError).toBe(true);
  });
});

describe("write tools", () => {
  async function ready(provider: "x" | "linkedin" = "x") {
    const post = await fx.insertPost();
    await fx.insertAccount(provider, NOW);
    return post;
  }

  it("send_distribution: strict inputs, expected_updated_at required, queued in the background (no platform call in the request), audit via mcp", async () => {
    const post = await ready();
    await rejected("send_distribution", { post_id: post.id, channel: "x" });
    await rejected("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), surprise: 1 });
    await rejected("send_distribution", { post_id: post.id, channel: "myspace", expected_updated_at: post.updatedAt.toISOString() });
    await fails("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: "2020-01-01T00:00:00.000Z" }, "conflict");
    const j = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), text: "Assistent yozgan matn" });
    expect(j.distribution).toMatchObject({ status: "scheduled", text: "Assistent yozgan matn", createdVia: "mcp" });
    expect(j.summary).toMatch(/background/);
    expect(j.untrusted).toBe(true);
    expect(mock.calls).toHaveLength(0);
    const audit = (await db.select().from(s.auditLog).where(eq(s.auditLog.action, "distribution.send")))[0]!;
    expect(audit.via).toBe("mcp");
    expect(audit.meta).toMatchObject({ tool: "send_distribution" });
    expect((audit.meta as Json).client).toBeTruthy();
    // keyin scheduler yuboradi
    expect(await runner.runDistribution(j.distribution.id)).toBe("sent");
  });

  it("dry_run reports checks and what would happen; nothing queued, not counted by the limit", async () => {
    const post = await ready();
    const j = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), dry_run: true });
    expect(j).toMatchObject({ dryRun: true, canSend: true });
    expect(j.wouldDo).toMatch(/publicly/);
    expect(await db.select().from(s.distributions)).toHaveLength(0);
    expect(await db.select().from(s.auditLog).where(eq(s.auditLog.action, "distribution.send"))).toHaveLength(0);
    const blocked = await ok("send_distribution", { post_id: post.id, channel: "linkedin", expected_updated_at: post.updatedAt.toISOString(), dry_run: true });
    expect(blocked.canSend).toBe(false);
    expect(blocked.failingChecks.length).toBeGreaterThan(0);
  });

  it("preflight failure: unprocessable with the checklist, nothing queued", async () => {
    const post = await fx.insertPost();
    const e = await fails("send_distribution", { post_id: post.id, channel: "linkedin", expected_updated_at: post.updatedAt.toISOString() }, "unprocessable");
    expect(e.failingChecks.length).toBeGreaterThan(0);
    expect(await db.select().from(s.distributions)).toHaveLength(0);
  });

  it("idempotency_key: the same call twice queues once; a different payload with the same key is rejected", async () => {
    const post = await ready();
    const args = { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), idempotency_key: "send-key-0001" };
    const a = await ok("send_distribution", args);
    const b = await ok("send_distribution", args);
    expect(b.idempotentReplay).toBe(true);
    expect(b.distribution.id).toBe(a.distribution.id);
    expect(await db.select().from(s.distributions)).toHaveLength(1);
    await fails("send_distribution", { ...args, text: "boshqa" }, "invalid_input");
  });

  it("only a published post; unknown post", async () => {
    const draft = await fx.insertPost({ status: "draft", publishedAt: null });
    await fx.insertAccount("x", NOW);
    await fails("send_distribution", { post_id: draft.id, channel: "x", expected_updated_at: draft.updatedAt.toISOString() }, "conflict");
    await fails("send_distribution", { post_id: "00000000-0000-4000-8000-000000000000", channel: "x", expected_updated_at: NOW.toISOString() }, "not_found");
  });

  it("schedule_distribution: needs a future time; cancel_distribution cancels; save_distribution_text keeps a draft", async () => {
    const post = await ready();
    const base = { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString() };
    await rejected("schedule_distribution", base);
    await fails("schedule_distribution", { ...base, scheduled_at: "2020-01-01T00:00:00Z" }, "invalid_input");
    const saved = await ok("save_distribution_text", { post_id: post.id, channel: "x", text: "qoralama matn" });
    expect(saved.distribution).toMatchObject({ status: "draft", text: "qoralama matn" });
    expect(saved.summary).toMatch(/Nothing was sent/);
    const sch = await ok("schedule_distribution", { ...base, scheduled_at: "2026-12-01T09:00:00+05:00" });
    expect(sch.distribution).toMatchObject({ status: "scheduled", scheduledAt: "2026-12-01T04:00:00.000Z", text: "qoralama matn" });
    const dry = await ok("cancel_distribution", { distribution_id: sch.distribution.id, dry_run: true });
    expect(dry.canCancel).toBe(true);
    const c = await ok("cancel_distribution", { distribution_id: sch.distribution.id });
    expect(c.distribution.status).toBe("cancelled");
    expect(mock.calls).toHaveLength(0);
  });

  it("retry_distribution works for failed (resumes) and REFUSES needs_checking", async () => {
    const post = await ready("linkedin");
    mock.use((c) => (c.path === "/rest/posts" && c.method === "POST" ? new Response("{}", { status: 403 }) : undefined));
    const q = await ok("send_distribution", { post_id: post.id, channel: "linkedin", expected_updated_at: post.updatedAt.toISOString() });
    await runner.runDistribution(q.distribution.id);
    const st = await ok("get_distribution_status", { distribution_id: q.distribution.id });
    expect(st.distribution).toMatchObject({ status: "failed", lastErrorKind: "permission_missing", canResume: true });
    expect((await ok("retry_distribution", { distribution_id: q.distribution.id, dry_run: true })).canRetry).toBe(true);
    const r = await ok("retry_distribution", { distribution_id: q.distribution.id });
    expect(r.distribution.status).toBe("scheduled");

    const post2 = await ready("linkedin");
    const [nc] = await db.insert(s.distributions).values({ postId: post2.id, provider: "x", status: "needs_checking" }).returning();
    const e = await fails("retry_distribution", { distribution_id: nc!.id }, "conflict");
    expect(e.message).toMatch(/needs-checking|«hal qilish»|tekshiring|avval/i);
  });

  it("remove_distribution_from_platform: destructive, only for sent posts, supported platforms", async () => {
    const post = await ready("linkedin");
    const q = await ok("send_distribution", { post_id: post.id, channel: "linkedin", expected_updated_at: post.updatedAt.toISOString() });
    await fails("remove_distribution_from_platform", { distribution_id: q.distribution.id }, "conflict");
    await runner.runDistribution(q.distribution.id);
    mock.calls.length = 0;
    const dry = await ok("remove_distribution_from_platform", { distribution_id: q.distribution.id, dry_run: true });
    expect(dry.dryRun).toBe(true);
    expect(mock.calls).toHaveLength(0);
    const r = await ok("remove_distribution_from_platform", { distribution_id: q.distribution.id });
    expect(r.distribution.status).toBe("cancelled");
    expect(mock.calls.map((c) => c.method)).toEqual(["DELETE"]);
  });

  it("write limits: the social-send limit counts distribution sends (dry runs excluded)", async () => {
    const { config } = await import("../../config.js");
    const before = config.MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY;
    config.MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY = 1;
    try {
      const p1 = await ready();
      const p2 = await fx.insertPost();
      await ok("send_distribution", { post_id: p1.id, channel: "x", expected_updated_at: p1.updatedAt.toISOString(), dry_run: true });
      await ok("send_distribution", { post_id: p1.id, channel: "x", expected_updated_at: p1.updatedAt.toISOString() });
      const e = await fails("send_distribution", { post_id: p2.id, channel: "x", expected_updated_at: p2.updatedAt.toISOString() }, "rate_limited");
      expect(e.limit.category).toBe("social");
      expect(e.hint).toContain("MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY");
    } finally {
      config.MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY = before;
    }
  });

  it("no tool output ever contains a token or secret", async () => {
    const post = await ready();
    const q = await call("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString() });
    await runner.runDistribution((q.json as Json).distribution.id);
    const outputs = [q.text, (await call("list_distribution_channels")).text, (await call("list_post_distributions", { post_id: post.id })).text];
    for (const o of outputs) for (const t of Object.values(sup.TOKENS)) expect(o).not.toContain(t);
  });
});

describe("separate social-posting permission (social:post)", () => {
  async function ready(provider: "x" | "linkedin" = "x") {
    const post = await fx.insertPost();
    await fx.insertAccount(provider, NOW);
    return post;
  }
  const writeArgs = (postId: string, distId: string): Record<string, Record<string, unknown>> => ({
    save_distribution_text: { post_id: postId, channel: "x", text: "Salom" },
    send_distribution: { post_id: postId, channel: "x", expected_updated_at: new Date().toISOString() },
    schedule_distribution: { post_id: postId, channel: "x", expected_updated_at: new Date().toISOString(), scheduled_at: "2027-01-01T09:00:00+05:00" },
    cancel_distribution: { distribution_id: distId },
    retry_distribution: { distribution_id: distId },
    remove_distribution_from_platform: { distribution_id: distId },
    create_distribution_version: { post_id: postId, channel: "x", text: "a" },
    update_distribution_version: { version_id: distId, text: "a" },
    delete_distribution_version: { version_id: distId },
    set_distribution_primary: { version_id: distId },
    set_distribution_plan: { post_id: postId, channel: "x", delay_minutes: 5 },
    clear_distribution_plan: { post_id: postId, channel: "x" },
    set_distribution_choice: { post_id: postId, channel: "x", kind: "preset", preset_key: "short" },
    clear_distribution_choice: { post_id: postId, channel: "x" },
  });

  it("a connection approved only for the Telegram channel (channels:send) cannot use ANY social write tool; nothing is created or contacted", async () => {
    const post = await ready();
    const [d] = await db.insert(s.distributions).values({ postId: post.id, provider: "x", status: "sent", externalId: "123", externalUrl: "https://x.com/a/status/123" }).returning();
    const before = await db.select().from(s.distributions);
    for (const name of WRITE_NAMES) {
      const e = await fails(name, writeArgs(post.id, d!.id)[name]!, "insufficient_scope", telegramOnly);
      expect(e.requiredScope, name).toBe("social:post");
      expect(e.grantedScopes, name).toContain("channels:send");
      expect(e.grantedScopes, name).not.toContain("social:post");
    }
    expect(await db.select().from(s.distributions)).toEqual(before);
    expect(mock.calls).toHaveLength(0);
  });

  it("the same Telegram-only connection still uses the read tools (blog:read) and Telegram's own tool keeps its permission", async () => {
    await ready();
    for (const n of READ_NAMES) {
      const r = await call(n, n === "list_distribution_channels" ? {} : n === "get_distribution_status" ? { distribution_id: "00000000-0000-4000-8000-000000000000" } : { post_id: "00000000-0000-4000-8000-000000000000", channel: "x" }, telegramOnly);
      expect(r.json?.error?.code, n).not.toBe("insufficient_scope");
      expect(r.text, n).not.toMatch(/requires the 'social:post'/);
    }
    // Telegram tomoni o'zgarmagan: send_to_channel hamon `channels:send`ni talab qiladi, social:post unga yetmaydi.
    const post = await fx.insertPost();
    const r = await call("send_to_channel", { id: post.id, expected_updated_at: post.updatedAt.toISOString() }, socialOnly);
    expect(r.json.error).toMatchObject({ code: "insufficient_scope", requiredScope: "channels:send" });
  });

  it("a connection with social:post but WITHOUT channels:send can post socially", async () => {
    const post = await ready();
    const j = (await call("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), text: "Faqat ijtimoiy" }, socialOnly)).json as Json;
    expect(j.ok).toBe(true);
    expect(j.distribution).toMatchObject({ status: "scheduled", text: "Faqat ijtimoiy" });
    const who = (await call("whoami", {}, socialOnly)).json as Json;
    expect(who.grantedScopes.map((g: Json) => g.id)).toEqual(expect.arrayContaining(["social:post"]));
    expect(who.grantedScopes.map((g: Json) => g.id)).not.toContain("channels:send");
  });

  it("whoami: the permission has its own description; the social limit is reported (flag on)", async () => {
    const who = (await call("whoami")).json as Json;
    const social = who.grantedScopes.find((g: Json) => g.id === "social:post");
    expect(social.description).toMatch(/LinkedIn.*X.*Threads.*Instagram/s);
    expect(who.server.writeLimits).toMatchObject({ channelSendsPerDay: 10, socialPostsPerDay: 5 });
  });

  it("limits are separate: exhausting the Telegram channel limit does not block social sends, and social sends do not use up Telegram's", async () => {
    const { config } = await import("../../config.js");
    const { WRITE_LIMITS } = await import("./write-limits.js");
    expect(config.MCP_WRITE_LIMIT_CHANNEL_SENDS_PER_DAY).toBe(10);
    expect(config.MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY).toBe(5);
    expect(WRITE_LIMITS.social.envName).toBe("MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY");
    expect(WRITE_LIMITS.channel.actions).toEqual(["post.channel_send", "post.channel_replace"]);
    expect(WRITE_LIMITS.social.actions).toEqual(["distribution.send", "distribution.schedule", "distribution.retry", "distribution.plan_set"]);
    const beforeCh = config.MCP_WRITE_LIMIT_CHANNEL_SENDS_PER_DAY;
    const beforeSo = config.MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY;
    config.MCP_WRITE_LIMIT_CHANNEL_SENDS_PER_DAY = 1;
    config.MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY = 2;
    try {
      const posts = [await ready(), await fx.insertPost(), await fx.insertPost()];
      // Telegram limiti 1 bo'lsa ham, ikkita ijtimoiy yuborish o'tadi (hisoblar alohida); uchinchisi ijtimoiy limitga uradi.
      await ok("send_distribution", { post_id: posts[0]!.id, channel: "x", expected_updated_at: posts[0]!.updatedAt.toISOString() });
      await ok("send_distribution", { post_id: posts[1]!.id, channel: "x", expected_updated_at: posts[1]!.updatedAt.toISOString() });
      const e = await fails("send_distribution", { post_id: posts[2]!.id, channel: "x", expected_updated_at: posts[2]!.updatedAt.toISOString() }, "rate_limited");
      expect(e.limit).toMatchObject({ category: "social", max: 2, used: 2 });
    } finally {
      config.MCP_WRITE_LIMIT_CHANNEL_SENDS_PER_DAY = beforeCh;
      config.MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY = beforeSo;
    }
  });

  it("asking for social:post later forces a fresh consent (a Telegram-only approval does not cover it) and it is not pre-ticked-by-default server side", async () => {
    const creds = { email: admin.email, password: TEST_USER_PASSWORD };
    const first = await connect(app, creds, { scope: ALL_BLOG_SCOPES });
    expect(first.tokens.scope.split(" ")).not.toContain("social:post");
    const again = await authorize(app, { clientId: first.clientId, ...creds, scope: `${ALL_BLOG_SCOPES} social:post`, browser: first.authorize.browser, stopAtConsent: true });
    expect(again.steps).toContain("consent-page");
    expect(again.consentUrl).toContain("social%3Apost");
    // Ruxsat berilganda ham faqat tanlangani beriladi:
    const picked = await authorize(app, { clientId: first.clientId, ...creds, scope: `${ALL_BLOG_SCOPES} social:post`, browser: first.authorize.browser, consentScope: "blog:read channels:send offline_access" });
    const tok = await exchangeCode(app, picked);
    expect(tok.body.scope.split(" ")).not.toContain("social:post");
    expect(tok.body.scope.split(" ")).toContain("channels:send");
  });

  it("is advertised in discovery and in the 401 challenge when both switches are on", async () => {
    const meta = (await (await app.request(`${API}/.well-known/oauth-authorization-server/api/auth`)).json()) as Json;
    expect(meta.scopes_supported).toContain("social:post");
    expect(Object.keys(meta.scope_descriptions)).toContain("social:post");
    const ch = await mcpCall(app, undefined, "initialize");
    expect(ch.www).toContain("social:post");
  });
});

describe("untrusted-field labelling covers every platform-/third-party-originated string", () => {
  it("preview_distribution labels previouslySent.url and checks[].value (and the old fields)", async () => {
    const post = await fx.insertPost();
    await fx.insertAccount("x", NOW);
    await db.insert(s.distributions).values({ postId: post.id, provider: "x", status: "sent", externalId: "t9", externalUrl: "https://x.com/o/status/t9", sentAt: NOW });
    const j = await ok("preview_distribution", { post_id: post.id, channel: "x" });
    expect(j.previouslySent.url).toBe("https://x.com/o/status/t9");
    expect(j.checks.some((c: Json) => c.value === "https://x.com/o/status/t9")).toBe(true); // "Avval yuborilgan" tekshiruvi qiymati
    expect(j.untrusted).toBe(true);
    expect(j.untrustedFields).toEqual(expect.arrayContaining(["post.title", "text", "defaultText", "checks[].value", "previouslySent.url", "distribution.text", "distribution.lastErrorMessage"]));
  });
});

describe("named distribution versions (social:post)", () => {
  it("create / list / update / set primary / delete round-trip; read needs only blog:read, writes need social:post", async () => {
    const post = await fx.insertPost();
    const created = await ok("create_distribution_version", { post_id: post.id, channel: "x", name: "Qisqa", text: "Salom dunyo" });
    expect(created.version).toMatchObject({ name: "Qisqa", text: "Salom dunyo", isPrimary: false, provider: "x", createdVia: "mcp" });
    expect(created.untrusted).toBe(true);
    const defaulted = await ok("create_distribution_version", { post_id: post.id, channel: "x", make_primary: true });
    expect(defaulted.version.name).toBe("2-versiya");
    expect(defaulted.version.isPrimary).toBe(true);
    expect(defaulted.version.text.length).toBeGreaterThan(0); // standart shablon
    const cloned = await ok("create_distribution_version", { post_id: post.id, channel: "x", from_version_id: created.version.id });
    expect(cloned.version.text).toBe("Salom dunyo");

    const listed = await ok("list_distribution_versions", { post_id: post.id, channel: "x" });
    expect(listed.versions).toHaveLength(3);
    expect(listed.primaryId).toBe(defaulted.version.id);
    expect((await call("list_distribution_versions", { post_id: post.id, channel: "x" }, readOnly)).isError).toBe(false);

    const upd = await ok("update_distribution_version", { version_id: created.version.id, text: "Yangi", name: "Qisqa 2", expected_version_updated_at: created.version.updatedAt });
    expect(upd.version).toMatchObject({ text: "Yangi", name: "Qisqa 2" });
    await fails("update_distribution_version", { version_id: created.version.id, text: "Eski", expected_version_updated_at: "2020-01-01T00:00:00.000Z" }, "conflict");

    const prim = await ok("set_distribution_primary", { version_id: created.version.id });
    expect(prim.version.isPrimary).toBe(true);
    expect((await ok("list_distribution_versions", { post_id: post.id, channel: "x" })).primaryId).toBe(created.version.id);
    const cleared = await ok("set_distribution_primary", { clear: true, post_id: post.id, channel: "x" });
    expect(cleared.cleared).toBe(1);
    await fails("set_distribution_primary", {}, "invalid_input");

    expect((await ok("delete_distribution_version", { version_id: cloned.version.id })).ok).toBe(true);
    await fails("delete_distribution_version", { version_id: cloned.version.id }, "not_found");
    expect((await ok("list_distribution_versions", { post_id: post.id, channel: "x" })).versions).toHaveLength(2);
  });

  it("dry_run changes nothing; github is not a valid channel; write tools are refused without social:post", async () => {
    const post = await fx.insertPost();
    const dry = await ok("create_distribution_version", { post_id: post.id, channel: "linkedin", dry_run: true });
    expect(dry.dryRun).toBe(true);
    expect(await db.select().from(s.distributionVersions)).toHaveLength(0);
    await rejected("create_distribution_version", { post_id: post.id, channel: "github" });
    const denied = await call("create_distribution_version", { post_id: post.id, channel: "x", text: "a" }, telegramOnly);
    expect(denied.isError).toBe(true);
    expect(await db.select().from(s.distributionVersions)).toHaveLength(0);
  });

  it("send_distribution records version_id (text still comes from the call)", async () => {
    const post = await fx.insertPost();
    await fx.insertAccount("x", NOW);
    const v = await ok("create_distribution_version", { post_id: post.id, channel: "x", text: "Versiya matni" });
    const sent = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), text: "Versiya matni", version_id: v.version.id, idempotency_key: "ver-key-1" });
    expect(sent.distribution.versionId).toBe(v.version.id);
    expect(sent.distribution.text).toBe("Versiya matni");
  });
});

describe("relative plan tools (set_distribution_plan / clear_distribution_plan, social:post)", () => {
  const draft = () => fx.insertPost({ status: "draft", publishedAt: null });

  it("set -> list shows the plan -> publish materialises it -> clear; reads need only blog:read; Telegram-only is refused", async () => {
    await fx.insertAccount("x", NOW);
    const post = await draft();
    const v = await ok("create_distribution_version", { post_id: post.id, channel: "x", text: "Reja versiyasi" });
    const set = await ok("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 15, version_id: v.version.id });
    expect(set.distribution).toMatchObject({ status: "draft", planDelayMinutes: 15, planMaterializedAt: null, versionId: v.version.id, createdVia: "mcp" });
    expect(set.summary).toMatch(/Nothing is sent now/);
    const listed = await ok("list_post_distributions", { post_id: post.id });
    expect(listed.distributions[0]).toMatchObject({ provider: "x", planDelayMinutes: 15 });
    expect((await call("list_post_distributions", { post_id: post.id }, readOnly)).isError).toBe(false);
    expect((await call("get_distribution_status", { distribution_id: set.distribution.id }, readOnly)).json.distribution.planDelayMinutes).toBe(15);

    const life = await import("../posts/lifecycle.js");
    expect((await life.publishPost(fx.ADMIN_ACTOR, post.id)).ok).toBe(true);
    const after = await ok("get_distribution_status", { distribution_id: set.distribution.id });
    expect(after.distribution).toMatchObject({ status: "scheduled", planDelayMinutes: 15 });
    expect(new Date(after.distribution.scheduledAt).getTime()).toBe(NOW.getTime() + 15 * 60_000);
    expect(mock.calls).toHaveLength(0);

    const cleared = await ok("clear_distribution_plan", { post_id: post.id, channel: "x" });
    expect(cleared.distribution.status).toBe("cancelled");
    expect((await ok("clear_distribution_plan", { post_id: post.id, channel: "x" })).alreadyInState).toBe(true);
  });

  it("dry_run saves nothing; published posts, bad delays and a missing post are refused; write scope required", async () => {
    await fx.insertAccount("x", NOW);
    const post = await draft();
    const dry = await ok("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 0, text: "Sinov", dry_run: true });
    expect(dry).toMatchObject({ dryRun: true, canSet: true });
    expect(dry.failingChecks).toEqual([]);
    expect(await db.select().from(s.distributions)).toHaveLength(0);
    const dryClear = await ok("clear_distribution_plan", { post_id: post.id, channel: "x", dry_run: true });
    expect(dryClear.hasPlan).toBe(false);

    await rejected("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 10081 });
    await rejected("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 1.5 });
    const published = await fx.insertPost();
    await fails("set_distribution_plan", { post_id: published.id, channel: "x", delay_minutes: 5 }, "conflict");
    expect((await ok("set_distribution_plan", { post_id: published.id, channel: "x", delay_minutes: 5, dry_run: true })).canSet).toBe(false);
    await fails("set_distribution_plan", { post_id: "00000000-0000-4000-8000-000000000000", channel: "x", delay_minutes: 5 }, "not_found");
    await fails("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 5 }, "insufficient_scope", telegramOnly);
    expect(await db.select().from(s.distributions)).toHaveLength(0);
  });
});

describe("variants: presets, choices, options", () => {
  const ready = async (provider: "x" | "linkedin" | "threads" | "instagram" = "x") => {
    const post = await fx.insertPost({ contentText: "Birinchi xatboshi: bu maqolaning ancha uzun va batafsil boshlanishi. Ikkinchi gap ham bor." });
    await fx.insertAccount(provider, NOW);
    return post;
  };

  it("list_distribution_presets: computed previews with text, length, limit, checks; read-only (read scope), nothing stored, no platform call", async () => {
    const post = await ready("linkedin");
    const j = await ok("list_distribution_presets", { post_id: post.id, channel: "linkedin" });
    expect(j.presets.map((p: Json) => p.key)).toEqual(["short-card", "medium-text", "full-text"]);
    for (const p of j.presets) expect(p).toMatchObject({ limit: 3000, canSend: true });
    expect(j.presets[1].text).toContain(`https://blog.example.test/${post.slug}`);
    expect(j.presets[0].text).not.toContain(`https://blog.example.test/${post.slug}`);
    expect(j.choice).toBeNull();
    expect(j.untrustedFields).toContain("presets[].text");
    expect(await db.select().from(s.distributions)).toHaveLength(0);
    expect(await db.select().from(s.distributionChoices)).toHaveLength(0);
    expect(mock.calls).toHaveLength(0);
    // oddiy o'qish ruxsati yetadi; github'da variant yo'q
    expect((await call("list_distribution_presets", { post_id: post.id, channel: "linkedin" }, readOnly)).isError).toBe(false);
    await rejected("list_distribution_presets", { post_id: post.id, channel: "github" });
  });

  it("set_distribution_choice / clear_distribution_choice: preset or version, validated, audited, scope social:post", async () => {
    const post = await ready("x");
    await rejected("set_distribution_choice", { post_id: post.id, channel: "x", kind: "preset" });
    await fails("set_distribution_choice", { post_id: post.id, channel: "x", kind: "preset", preset_key: "bogus" }, "invalid_input");
    await fails("set_distribution_choice", { post_id: post.id, channel: "x", kind: "preset", preset_key: "short" }, "insufficient_scope", readOnly);
    expect((await ok("set_distribution_choice", { post_id: post.id, channel: "x", kind: "preset", preset_key: "no-link", dry_run: true })).canSet).toBe(true);
    expect(await db.select().from(s.distributionChoices)).toHaveLength(0);
    const set = await ok("set_distribution_choice", { post_id: post.id, channel: "x", kind: "preset", preset_key: "no-link" });
    expect(set.choice).toMatchObject({ kind: "preset", presetKey: "no-link" });
    expect((await ok("list_distribution_presets", { post_id: post.id, channel: "x" })).choice).toMatchObject({ presetKey: "no-link" });
    const ver = await ok("create_distribution_version", { post_id: post.id, channel: "x", text: "Versiya" });
    await ok("set_distribution_choice", { post_id: post.id, channel: "x", kind: "version", version_id: ver.version.id });
    expect((await ok("list_distribution_versions", { post_id: post.id, channel: "x" })).primaryId).toBe(ver.version.id);
    expect((await db.select().from(s.distributionChoices)).map((c) => c.kind)).toEqual(["version"]);
    expect((await ok("clear_distribution_choice", { post_id: post.id, channel: "x" })).alreadyInState).toBe(false);
    expect((await ok("clear_distribution_choice", { post_id: post.id, channel: "x" })).alreadyInState).toBe(true);
    const audit = await db.select().from(s.auditLog);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["distribution.choice_set", "distribution.choice_clear"]));
  });

  it("set_distribution_choice dry_run: validates preset keys and refuses a version of another post or channel (same rule as the real call)", async () => {
    const post = await ready("x");
    const other = await ready("x");
    const foreign = await ok("create_distribution_version", { post_id: other.id, channel: "x", text: "Begona" });
    const own = await ok("create_distribution_version", { post_id: post.id, channel: "x", text: "O'zimniki" });
    mock.reset();
    expect((await ok("set_distribution_choice", { post_id: post.id, channel: "x", kind: "preset", preset_key: "bogus", dry_run: true })).canSet).toBe(false);
    expect((await ok("set_distribution_choice", { post_id: post.id, channel: "x", kind: "version", version_id: foreign.version.id, dry_run: true })).canSet).toBe(false);
    expect((await ok("set_distribution_choice", { post_id: post.id, channel: "x", kind: "version", version_id: own.version.id, dry_run: true })).canSet).toBe(true);
    await fails("set_distribution_choice", { post_id: post.id, channel: "x", kind: "version", version_id: foreign.version.id }, "invalid_input");
    expect(await db.select().from(s.distributionChoices)).toHaveLength(0);
  });

  it("send_distribution with version_id and no text posts that version's text (the recorded versionId matches what is sent)", async () => {
    const post = await ready("x");
    const ver = await ok("create_distribution_version", { post_id: post.id, channel: "x", text: "Versiya matni aynan shu" });
    const fresh = post.updatedAt.toISOString();
    const dry = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: fresh, version_id: ver.version.id, dry_run: true });
    expect(dry.text).toBe("Versiya matni aynan shu");
    await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: fresh, version_id: ver.version.id });
    const [row] = await db.select().from(s.distributions).where(eq(s.distributions.postId, post.id));
    expect(row).toMatchObject({ versionId: ver.version.id, renderedText: "Versiya matni aynan shu" });
  });

  it("set_distribution_primary writes a version choice (is_primary column untouched)", async () => {
    const post = await ready("x");
    const ver = await ok("create_distribution_version", { post_id: post.id, channel: "x", text: "Birlamchi" });
    const j = await ok("set_distribution_primary", { version_id: ver.version.id });
    expect(j.version.isPrimary).toBe(true);
    expect((await db.select().from(s.distributionChoices)).map((c) => [c.kind, c.versionId])).toEqual([["version", ver.version.id]]);
    expect((await db.select().from(s.distributionVersions)).filter((v) => v.isPrimary)).toEqual([]);
    expect((await ok("set_distribution_primary", { clear: true, post_id: post.id, channel: "x" })).cleared).toBe(1);
  });

  it("preview/send/schedule accept preset_key and options; the variant shows in the result; unsupported media is refused clearly", async () => {
    const post = await ready("x");
    const pv = await ok("preview_distribution", { post_id: post.id, channel: "x", preset_key: "no-link" });
    expect(pv.variant).toMatchObject({ source: "explicit", presetKey: "no-link" });
    expect(pv.text).not.toContain("https://");
    expect((await ok("preview_distribution", { post_id: post.id, channel: "x" })).variant).toMatchObject({ source: "default", options: null });
    await rejected("preview_distribution", { post_id: post.id, channel: "x", options: { bogus: true } });
    const dry = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), preset_key: "thread", dry_run: true });
    expect(dry.threadPartCount).toBeGreaterThanOrEqual(2);
    const bad = await fails("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), options: { media: { kind: "video" } } }, "unprocessable");
    expect(JSON.stringify(bad)).toMatch(/asosiy video kerak/);
    const li = await ready("linkedin");
    const badLinkedin = await fails("send_distribution", { post_id: li.id, channel: "linkedin", expected_updated_at: li.updatedAt.toISOString(), options: { media: { kind: "video" } } }, "unprocessable");
    expect(JSON.stringify(badLinkedin)).toMatch(/hali qo'llanmaydi/);
    const sent = await ok("send_distribution", { post_id: post.id, channel: "x", expected_updated_at: post.updatedAt.toISOString(), options: { link: { include: false } } });
    expect(sent.distribution).toMatchObject({ status: "scheduled", options: expect.objectContaining({ link: { include: false, placement: "text" } }) });
    expect(mock.calls).toHaveLength(0);
    const row = (await db.select().from(s.distributions))[0]!;
    expect(row.renderedText).not.toContain("https://");
    await fx.clearAll();
    const p2 = await ready("x");
    const sch = await ok("schedule_distribution", { post_id: p2.id, channel: "x", expected_updated_at: p2.updatedAt.toISOString(), scheduled_at: "2026-11-27T09:00:00+05:00", preset_key: "short" });
    expect(sch.distribution).toMatchObject({ status: "scheduled", presetKey: "short" });
  });

  describe("instagram media (carousel / reel)", () => {
    const HOST = "https://blog.example.test/uploads";
    const doc = (...srcs: string[]) => ({ type: "doc", content: srcs.map((src) => ({ type: "image", attrs: { src, alt: `alt ${src.split("/").pop()}` } })) });
    const VIDEO = { url: `${HOST}/main.mp4`, posterUrl: `${HOST}/poster.png`, width: 1080, height: 1920, seconds: 30, mime: "video/mp4" as const };

    it("preview_distribution: carousel returns media (items, available with URLs, no video); reel returns the video summary", async () => {
      const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/a.jpg`, `${HOST}/b.jpg`), mainVideo: VIDEO });
      await fx.insertAccount("instagram", NOW);
      const car = await ok("preview_distribution", { post_id: post.id, channel: "instagram", preset_key: "carousel" });
      expect(car.media).toMatchObject({ kind: "images", layout: "carousel" });
      expect(car.media.items.map((i: Json) => i.url)).toEqual([`${HOST}/cover.jpg`, `${HOST}/a.jpg`, `${HOST}/b.jpg`]);
      expect(car.media.available.map((i: Json) => [i.url, i.kind])).toEqual([[`${HOST}/cover.jpg`, "cover"], [`${HOST}/a.jpg`, "content"], [`${HOST}/b.jpg`, "content"]]);
      expect(car.untrustedFields).toContain("media.available[].alt");
      // Explicit items by URL: order is kept.
      const picked = await ok("preview_distribution", { post_id: post.id, channel: "instagram", preset_key: "carousel", options: { media: { items: [`${HOST}/b.jpg`, `${HOST}/cover.jpg`].map((url) => ({ url, kind: "content" })) } } });
      expect(picked.media.items.map((i: Json) => i.url)).toEqual([`${HOST}/b.jpg`, `${HOST}/cover.jpg`]);
      const reel = await ok("preview_distribution", { post_id: post.id, channel: "instagram", preset_key: "reel" });
      expect(reel.media).toMatchObject({ kind: "video", video: { url: VIDEO.url, width: 1080, height: 1920, seconds: 30 } });
      // LinkedIn: no media block. X (4-faza): media block with the post's images/video like Threads.
      expect((await ok("preview_distribution", { post_id: post.id, channel: "linkedin" })).media).toBeUndefined();
      const xImages = await ok("preview_distribution", { post_id: post.id, channel: "x", preset_key: "images" });
      expect(xImages.media).toMatchObject({ kind: "images", layout: "carousel" });
      expect(xImages.media.items.length).toBeGreaterThanOrEqual(2);
      expect(xImages.media.items.length).toBeLessThanOrEqual(4);
      expect(xImages.media.available.length).toBeGreaterThan(0);
      expect(await db.select().from(s.distributions)).toHaveLength(0);
      expect(mock.calls).toHaveLength(0);
    });

    it("threads: preview returns media, threadsParts and topicTag; presets list carousel/video/chain; X keeps threadParts only", async () => {
      const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/a.jpg`, `${HOST}/b.jpg`), mainVideo: VIDEO });
      await db.insert(s.tags).values({ name: "Mobil", slug: "mobil" }).onConflictDoNothing();
      const [tag] = await db.select().from(s.tags);
      await db.insert(s.postTags).values({ postId: post.id, tagId: tag!.id });
      await fx.insertAccount("threads", NOW, { scopes: ["threads_basic", "threads_content_publish", "threads_manage_replies"] });
      const car = await ok("preview_distribution", { post_id: post.id, channel: "threads", preset_key: "carousel" });
      expect(car.media).toMatchObject({ kind: "images", layout: "carousel" });
      expect(car.media.items.map((i: Json) => i.url)).toEqual([`${HOST}/cover.jpg`, `${HOST}/a.jpg`, `${HOST}/b.jpg`]);
      expect(Array.isArray(car.threadsParts)).toBe(true);
      expect(car.threadsParts.length).toBeGreaterThan(1);
      expect(car.threadsParts[0]).toMatchObject({ n: 1 });
      expect(car.threadsParts.at(-1).linkAttachment).toContain(post.slug);
      expect(car.topicTag).toBe("Mobil");
      expect(car.untrustedFields).toEqual(expect.arrayContaining(["threadsParts[].text", "topicTag"]));
      expect(car.threadParts).toBeUndefined();
      const vid = await ok("preview_distribution", { post_id: post.id, channel: "threads", preset_key: "video" });
      expect(vid.media).toMatchObject({ kind: "video", video: { url: VIDEO.url } });
      const chain = await ok("preview_distribution", { post_id: post.id, channel: "threads", preset_key: "chain" });
      expect(chain.threadsParts.length).toBeGreaterThanOrEqual(1);
      expect(chain.xThread).toBeUndefined();
      const presets = await ok("list_distribution_presets", { post_id: post.id, channel: "threads" });
      expect(presets.presets.map((p: Json) => p.key)).toEqual(expect.arrayContaining(["short-link", "medium-image", "long", "carousel", "video", "chain"]));
      // X keeps its own block (media like Threads, but no threadsParts/topicTag).
      const x = await ok("preview_distribution", { post_id: post.id, channel: "x" });
      expect(x.media).toMatchObject({ kind: "image" });
      expect(x.threadsParts).toBeUndefined();
      const xVideo = await ok("preview_distribution", { post_id: post.id, channel: "x", preset_key: "video" });
      expect(xVideo.media).toMatchObject({ kind: "video" });
      const xReply = await ok("preview_distribution", { post_id: post.id, channel: "x", options: { link: { include: true, placement: "reply" } } });
      expect(xReply.linkReply.text).toMatch(/^To'liq maqola: https:\/\//);
      expect(xReply.text).not.toContain("https://");
      expect(await db.select().from(s.distributions)).toHaveLength(0);
      expect(mock.calls).toHaveLength(0);
    });

    it("threads: a chain/reply without the threads_manage_replies scope surfaces the dist.scope.replies error and blocks canSend", async () => {
      const post = await fx.insertPost({ coverUrl: `${HOST}/cover.jpg`, contentJson: doc(`${HOST}/a.jpg`, `${HOST}/b.jpg`) });
      await fx.insertAccount("threads", NOW, { scopes: ["threads_basic", "threads_content_publish"] });
      const j = await ok("preview_distribution", { post_id: post.id, channel: "threads", preset_key: "carousel" });
      expect(j.canSend).toBe(false);
      expect(j.checks.find((c: Json) => c.title === "Javob yozish ruxsati")).toMatchObject({ status: "error" });
      expect(j.errors).toBeGreaterThan(0);
      const dry = await ok("send_distribution", { post_id: post.id, channel: "threads", expected_updated_at: post.updatedAt.toISOString(), preset_key: "carousel", dry_run: true });
      expect(dry.canSend).toBe(false);
      expect(JSON.stringify(dry)).toMatch(/javob yozish ruxsati yo'q/);
      expect(await db.select().from(s.distributions)).toHaveLength(0);
    });

    it("images/video on a non-Instagram channel are refused with the validation text; the options description documents the media fields", async () => {
      const post = await fx.insertPost({ mainVideo: VIDEO });
      await fx.insertAccount("linkedin", NOW);
      const bad = await fails("send_distribution", { post_id: post.id, channel: "linkedin", expected_updated_at: post.updatedAt.toISOString(), options: { media: { kind: "images", layout: "carousel" } } }, "unprocessable");
      expect(JSON.stringify(bad)).toMatch(/hali qo'llanmaydi/);
      const dry = await ok("send_distribution", { post_id: post.id, channel: "linkedin", expected_updated_at: post.updatedAt.toISOString(), options: { media: { kind: "video" } }, dry_run: true });
      expect(dry.canSend).toBe(false);
      expect(JSON.stringify(dry)).toMatch(/hali qo'llanmaydi/);
      const tools = (await mcpCall(app, full, "tools/list")).body.result.tools as Json[];
      const preview = (tools).find((t) => t.name === "preview_distribution");
      const desc = preview.inputSchema.properties.options.description as string;
      expect(desc).toMatch(/Instagram and Threads/);
      expect(desc).toMatch(/threads_manage_replies/);
      expect(desc).toMatch(/THREADS CHAIN/);
      expect(desc).toMatch(/topicTag/);
      expect(desc).toMatch(/2\.\.20/);
      expect(desc).toMatch(/media\.available/);
      expect(await db.select().from(s.distributions)).toHaveLength(0);
    });
  });

  it("set_distribution_plan uses the choice when no version/text/variant is passed; accepts preset_key; create/update version accept preset_key/options", async () => {
    await fx.insertAccount("x", NOW);
    const post = await fx.insertPost({ status: "draft", publishedAt: null });
    await ok("set_distribution_choice", { post_id: post.id, channel: "x", kind: "preset", preset_key: "no-link" });
    const plan = await ok("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 15 });
    expect(plan.distribution).toMatchObject({ presetKey: "no-link", planDelayMinutes: 15 });
    const plan2 = await ok("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 20, preset_key: "short" });
    expect(plan2.distribution).toMatchObject({ presetKey: "short", planDelayMinutes: 20 });
    expect((await ok("set_distribution_plan", { post_id: post.id, channel: "x", delay_minutes: 20, preset_key: "thread", dry_run: true })).canSet).toBe(true);

    const v = await ok("create_distribution_version", { post_id: post.id, channel: "x", preset_key: "no-link", name: "Custom" });
    expect(v.version).toMatchObject({ basePreset: "no-link", options: expect.objectContaining({ link: { include: false, placement: "none" } }) });
    expect(v.version.text).not.toContain("https://");
    const u = await ok("update_distribution_version", { version_id: v.version.id, options: { hashtags: { max: 1 } } });
    expect(u.version).toMatchObject({ text: v.version.text, options: expect.objectContaining({ hashtags: { max: 1 } }) });
    await fails("update_distribution_version", { version_id: v.version.id, options: { media: { kind: "images" } } }, "invalid_input");
    await fails("create_distribution_version", { post_id: post.id, channel: "x", preset_key: "nope" }, "invalid_input");
    expect(mock.calls).toHaveLength(0);
  });
});
