import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { migrateTestDb } from "../test/migrate-test-db.js";
import { createTestUser, TEST_ORIGIN, type TestUser } from "../test/auth-test-helpers.js";
import { AUTH_TOKEN_RESPONSE_HEADER, MOBILE_CLIENT_HEADER, MOBILE_CLIENT_VALUE, buildAuthRateLimit } from "./auth-options.js";
import { DEVICE_CLIENT_ID, USER_CODE_ALPHABET } from "./device-login.js";

/**
 * Qurilma kodi bilan kirish (RFC 8628): kod berish, admin tasdig'i, imzolangan bearer token, rol tekshiruvlari.
 */

let app: Hono;
let admin: TestUser;
let staff: TestUser;
let db: typeof import("../db/index.js").db;
let schema: typeof import("../db/auth-schema.js");
let auditLog: typeof import("../db/schema.js").auditLog;

const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const mobile = { [MOBILE_CLIENT_HEADER]: MOBILE_CLIENT_VALUE };
const json = { "content-type": "application/json" };

beforeAll(async () => {
  await migrateTestDb();
  ({ app } = await import("../app.js"));
  ({ db } = await import("../db/index.js"));
  schema = await import("../db/auth-schema.js");
  ({ auditLog } = await import("../db/schema.js"));
  admin = await createTestUser({ role: "admin" });
  staff = await createTestUser({ role: "staff" });
});

interface CodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

async function requestCode(headers: Record<string, string> = mobile, clientId = DEVICE_CLIENT_ID): Promise<Response> {
  return app.request("/api/auth/device/code", { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify({ client_id: clientId }) });
}

async function newCode(): Promise<CodeResponse> {
  const res = await requestCode();
  expect(res.status).toBe(200);
  return (await res.json()) as CodeResponse;
}

async function poll(deviceCode: string, headers: Record<string, string> = mobile): Promise<Response> {
  return app.request("/api/auth/device/token", {
    method: "POST",
    headers: { ...json, ...headers },
    body: JSON.stringify({ grant_type: GRANT, device_code: deviceCode, client_id: DEVICE_CLIENT_ID }),
  });
}

/** Interval (5 s) tekshiruvini aylanib o'tish: oxirgi so'rov vaqtini o'tmishga suramiz. */
async function allowPoll(deviceCode: string): Promise<void> {
  await db.update(schema.deviceCode).set({ lastPolledAt: new Date(Date.now() - 60_000) }).where(eq(schema.deviceCode.deviceCode, deviceCode));
}

async function adminPost(path: string, user: TestUser, userCode: string, extra: Record<string, string> = { origin: TEST_ORIGIN }): Promise<Response> {
  return app.request(`/api/auth/device/${path}`, {
    method: "POST",
    headers: { ...json, cookie: user.cookie, ...extra },
    body: JSON.stringify({ userCode }),
  });
}

async function verify(user: TestUser, userCode: string, extra: Record<string, string> = { origin: TEST_ORIGIN }): Promise<Response> {
  return app.request(`/api/auth/device?user_code=${encodeURIComponent(userCode)}`, { headers: { cookie: user.cookie, ...extra } });
}

async function approve(code: CodeResponse): Promise<void> {
  expect((await verify(admin, code.user_code)).status).toBe(200);
  expect((await adminPost("approve", admin, code.user_code)).status).toBe(200);
}

describe("kod berish", () => {
  it("mobil header va to'g'ri client_id bilan kod beradi", async () => {
    const body = await newCode();
    expect(body.user_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (const ch of body.user_code.replace("-", "")) expect(USER_CODE_ALPHABET).toContain(ch);
    expect(body.user_code).not.toMatch(/[01OIL]/);
    expect(body.expires_in).toBe(600);
    expect(body.interval).toBe(5);
    const origin = (await import("../config.js")).config.WEB_ORIGIN;
    expect(body.verification_uri).toBe(`${origin}/admin/qurilma`);
    expect(body.verification_uri_complete).toBe(`${origin}/admin/qurilma`);
    expect(body.verification_uri_complete).not.toContain(body.user_code);
    expect(body.verification_uri_complete).not.toContain("code=");
  });

  it("mobil header bo'lmasa rad etiladi", async () => {
    const res = await requestCode({});
    expect([400, 403]).toContain(res.status);
  });

  it("boshqa client_id rad etiladi", async () => {
    const res = await requestCode(mobile, "other-client");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_client");
  });

  it("oldindan bog'langan user_id rad etiladi", async () => {
    const res = await app.request("/api/auth/device/code", {
      method: "POST",
      headers: { ...json, ...mobile },
      body: JSON.stringify({ client_id: DEVICE_CLIENT_ID, user_id: admin.id }),
    });
    expect(res.status).toBe(400);
  });
});

describe("tasdiqlash va token", () => {
  it("kutish -> admin tasdiqlaydi -> imzolangan token header'da, tanada xom token yo'q, bearer ishlaydi", async () => {
    const code = await newCode();

    const pending = await poll(code.device_code);
    expect(pending.status).toBe(400);
    expect(((await pending.json()) as { error: string }).error).toBe("authorization_pending");

    // Interval ichida qayta so'rash
    const tooFast = await poll(code.device_code);
    expect(tooFast.status).toBe(400);
    expect(((await tooFast.json()) as { error: string }).error).toBe("slow_down");

    await approve(code);
    await allowPoll(code.device_code);

    const ok = await poll(code.device_code);
    expect(ok.status).toBe(200);
    const token = ok.headers.get(AUTH_TOKEN_RESPONSE_HEADER);
    expect(token).toBeTruthy();
    expect(token).toContain(".");
    expect((ok.headers.get("access-control-expose-headers") ?? "").toLowerCase()).not.toContain(AUTH_TOKEN_RESPONSE_HEADER);

    const text = await ok.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body.access_token).toBeUndefined();
    const raw = token!.split(".")[0]!;
    expect(text).not.toContain(raw);

    const me = await app.request("/admin/me", { headers: { authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    const list = await app.request("/admin/comments", { headers: { authorization: `Bearer ${token}` } });
    expect(list.status).toBe(200);

    // Xom (imzosiz) token bilan kirib bo'lmaydi
    const unsigned = await app.request("/admin/me", { headers: { authorization: `Bearer ${raw}` } });
    expect(unsigned.status).toBe(401);
  });

  it("kod defissiz va kichik harfda ham qabul qilinadi", async () => {
    const code = await newCode();
    const plain = code.user_code.replace("-", "").toLowerCase();
    const res = await verify(admin, plain);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("pending");
    expect((await adminPost("approve", admin, plain)).status).toBe(200);
    await allowPoll(code.device_code);
    expect((await poll(code.device_code)).status).toBe(200);
  });

  it("staff tasdiqlay olmaydi (403) va kodni o'ziga bog'lab ololmaydi", async () => {
    const code = await newCode();
    expect((await verify(staff, code.user_code)).status).toBe(403);
    expect((await adminPost("approve", staff, code.user_code)).status).toBe(403);
    expect((await adminPost("deny", staff, code.user_code)).status).toBe(403);
    await allowPoll(code.device_code);
    const res = await poll(code.device_code);
    expect(((await res.json()) as { error: string }).error).toBe("authorization_pending");
  });

  it("sessiyasiz so'rov 401", async () => {
    const code = await newCode();
    const res = await app.request(`/api/auth/device?user_code=${code.user_code}`, { headers: { origin: TEST_ORIGIN } });
    expect(res.status).toBe(401);
  });

  it("GET /device Origin'siz yoki brauzer navigatsiyasi bilan 403 (kod bog'lanmaydi)", async () => {
    const code = await newCode();
    expect((await verify(admin, code.user_code, {})).status).toBe(403);
    expect((await verify(admin, code.user_code, { origin: "https://evil.example" })).status).toBe(403);
    expect((await verify(admin, code.user_code, { origin: TEST_ORIGIN, "sec-fetch-mode": "navigate" })).status).toBe(403);
    const [row] = await db.select().from(schema.deviceCode).where(eq(schema.deviceCode.deviceCode, code.device_code));
    expect(row?.userId).toBeNull();
  });

  it("Authorization header bilan /device, approve, deny 403 (bearer bilan tasdiqlab bo'lmaydi)", async () => {
    const code = await newCode();
    const bearer = { authorization: "Bearer abc.def", origin: TEST_ORIGIN };
    expect((await verify(admin, code.user_code, bearer)).status).toBe(403);
    expect((await adminPost("approve", admin, code.user_code, bearer)).status).toBe(403);
    expect((await adminPost("deny", admin, code.user_code, bearer)).status).toBe(403);
    await allowPoll(code.device_code);
    expect(((await (await poll(code.device_code)).json()) as { error: string }).error).toBe("authorization_pending");
  });

  it("GET /device so'rov IP/UA/vaqtini qaytaradi (UA 200 belgigacha)", async () => {
    const res = await requestCode({ ...mobile, "user-agent": "X".repeat(500), "x-blog-client-ip": "203.0.113.7" });
    const code = (await res.json()) as CodeResponse;
    const info = await verify(admin, code.user_code);
    expect(info.status).toBe(200);
    const body = (await info.json()) as { requestIp: string; userAgent: string; createdAt: string; status: string };
    expect(body.status).toBe("pending");
    expect(typeof body.requestIp).toBe("string");
    expect(body.requestIp.length).toBeGreaterThan(0);
    expect(body.userAgent).toBe("X".repeat(200));
    expect(Math.abs(Date.now() - new Date(body.createdAt).getTime())).toBeLessThan(60_000);
  });

  it("Origin'siz (CSRF) admin cookie bilan tasdiqlash rad etiladi", async () => {
    const code = await newCode();
    expect((await verify(admin, code.user_code)).status).toBe(200);
    const res = await adminPost("approve", admin, code.user_code, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    await allowPoll(code.device_code);
    expect(((await (await poll(code.device_code)).json()) as { error: string }).error).toBe("authorization_pending");
  });

  it("rad etish -> access_denied", async () => {
    const code = await newCode();
    expect((await verify(admin, code.user_code)).status).toBe(200);
    expect((await adminPost("deny", admin, code.user_code)).status).toBe(200);
    await allowPoll(code.device_code);
    const res = await poll(code.device_code);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("access_denied");
    expect(res.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBeNull();
  });

  it("muddati o'tgan kod -> expired_token, tasdiqlab ham bo'lmaydi", async () => {
    const code = await newCode();
    await db.update(schema.deviceCode).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.deviceCode.deviceCode, code.device_code));
    const approveRes = await adminPost("approve", admin, code.user_code);
    expect(approveRes.status).toBe(400);
    const res = await poll(code.device_code);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("expired_token");
  });

  it("bir martalik: muvaffaqiyatdan keyin qayta ishlatib bo'lmaydi", async () => {
    const code = await newCode();
    await approve(code);
    await allowPoll(code.device_code);
    expect((await poll(code.device_code)).status).toBe(200);
    await allowPoll(code.device_code);
    const again = await poll(code.device_code);
    expect(again.status).toBe(400);
    expect(again.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBeNull();
  });

  it("tasdiqlagan foydalanuvchi admin bo'lmay qolsa token berilmaydi", async () => {
    const demoted = await createTestUser({ role: "admin" });
    const code = await newCode();
    expect((await verify(demoted, code.user_code)).status).toBe(200);
    expect((await adminPost("approve", demoted, code.user_code)).status).toBe(200);
    await db.update(schema.user).set({ role: "staff" }).where(eq(schema.user.id, demoted.id));
    await allowPoll(code.device_code);
    const res = await poll(code.device_code);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("access_denied");
    expect(res.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBeNull();
  });

  it("mobil header'siz /device/token token bermaydi", async () => {
    const code = await newCode();
    await approve(code);
    await allowPoll(code.device_code);
    const res = await poll(code.device_code, { origin: TEST_ORIGIN });
    expect([400, 403]).toContain(res.status);
    expect(res.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBeNull();
    // Kod sarflanmagan — mobil so'rov hali ham oladi
    await allowPoll(code.device_code);
    expect((await poll(code.device_code)).status).toBe(200);
  });
});

describe("audit va rate limit", () => {
  it("tasdiqlash/rad etish jurnalga kod prefiksi bilan yoziladi, sirlarsiz", async () => {
    const code = await newCode();
    await approve(code);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "device.approve"));
    const row = rows.find((r) => r.actorUserId === admin.id && (r.meta as { codePrefix?: string }).codePrefix === code.user_code.slice(0, 4));
    expect(row).toBeTruthy();
    const dump = JSON.stringify(row);
    expect(dump).not.toContain(code.device_code);
    expect(dump).not.toContain(code.user_code);
    expect(dump).not.toContain(code.user_code.replace("-", ""));
  });

  it("token berilganda device.token_issued jurnalga yoziladi (sessiya id, IP, UA, kod prefiksi; token/kodsiz)", async () => {
    const code = await newCode();
    await approve(code);
    await allowPoll(code.device_code);
    const ok = await poll(code.device_code);
    expect(ok.status).toBe(200);
    const token = ok.headers.get(AUTH_TOKEN_RESPONSE_HEADER)!;
    const raw = token.split(".")[0]!;
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "device.token_issued"));
    const row = rows.find((r) => (r.meta as { codePrefix?: string }).codePrefix === code.user_code.slice(0, 4) && r.actorUserId === admin.id);
    expect(row).toBeTruthy();
    const meta = row!.meta as { sessionId?: string; requestIp?: string };
    expect(meta.sessionId).toBeTruthy();
    expect(meta.requestIp).toBeTruthy();
    const dump = JSON.stringify(row);
    expect(dump).not.toContain(raw);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(code.device_code);
    expect(dump).not.toContain(code.user_code);
  });

  it("qurilma endpoint'lari uchun rate limit qoidalari sozlangan", () => {
    const rules = buildAuthRateLimit().customRules ?? {};
    expect(rules["/device/code"]).toMatchObject({ max: 5 });
    expect(rules["/device/token"]).toMatchObject({ max: 20 });
    for (const p of ["/device", "/device/approve", "/device/deny"]) expect(rules[p]).toMatchObject({ max: 10 });
  });
});
