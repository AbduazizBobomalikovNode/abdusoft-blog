import { beforeAll, describe, expect, it } from "vitest";
import type { Hono } from "hono";
import { migrateTestDb } from "../test/migrate-test-db.js";
import { createTestUser, TEST_USER_PASSWORD, type TestUser } from "../test/auth-test-helpers.js";
import { AUTH_TOKEN_RESPONSE_HEADER, MOBILE_CLIENT_HEADER, MOBILE_CLIENT_VALUE } from "./auth-options.js";

/**
 * Mobil admin ilova: Better Auth bearer plagin'i (`requireSignature`) va `guardAuthToken`.
 * Token javob header'i faqat mobil so'rovga beriladi, brauzerga hech qachon; `/admin` bearer bilan ishlaydi.
 */

let app: Hono;
let webOrigin: string;
let admin: TestUser;
let guardAuthToken: typeof import("./auth-handler.js").guardAuthToken;
let staff: TestUser;

beforeAll(async () => {
  await migrateTestDb();
  ({ app } = await import("../app.js"));
  ({ guardAuthToken } = await import("./auth-handler.js"));
  webOrigin = (await import("../config.js")).config.WEB_ORIGIN;
  admin = await createTestUser({ role: "admin" });
  staff = await createTestUser({ role: "staff" });
});

async function signIn(email: string, extra: Record<string, string> = {}): Promise<Response> {
  return app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", ...extra },
    body: JSON.stringify({ email, password: TEST_USER_PASSWORD }),
  });
}

const mobile = { [MOBILE_CLIENT_HEADER]: MOBILE_CLIENT_VALUE };

describe("bearer sign-in", () => {
  it("mobile request gets the signed token header, not exposed to browser JS", async () => {
    const res = await signIn(admin.email, mobile);
    expect(res.status).toBe(200);
    const token = res.headers.get(AUTH_TOKEN_RESPONSE_HEADER);
    expect(token).toBeTruthy();
    expect(token).toContain(".");
    expect((res.headers.get("access-control-expose-headers") ?? "").toLowerCase()).not.toContain(AUTH_TOKEN_RESPONSE_HEADER);
  });

  it("browser sign-in (origin, no mobile header) never receives the token header", async () => {
    const res = await signIn(admin.email, { origin: webOrigin });
    expect(res.status).toBe(200);
    expect(res.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBeNull();
    expect((res.headers.get("access-control-expose-headers") ?? "").toLowerCase()).not.toContain(AUTH_TOKEN_RESPONSE_HEADER);
    expect(res.headers.getSetCookie().length).toBeGreaterThan(0);
  });

  it("a wrong mobile header value is treated as a browser", async () => {
    const res = await signIn(admin.email, { [MOBILE_CLIENT_HEADER]: "something-else" });
    expect(res.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBeNull();
  });
});

describe("bearer on admin routes", () => {
  async function tokenFor(user: TestUser): Promise<string> {
    const res = await signIn(user.email, mobile);
    return res.headers.get(AUTH_TOKEN_RESPONSE_HEADER)!;
  }

  it("admin token opens /admin/me and the comment list", async () => {
    const token = await tokenFor(admin);
    const me = await app.request("/admin/me", { headers: { authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    const list = await app.request("/admin/comments", { headers: { authorization: `Bearer ${token}` } });
    expect(list.status).toBe(200);
  });

  it("admin token can write without a cookie (CSRF skip for bearer)", async () => {
    const token = await tokenFor(admin);
    const res = await app.request("/admin/comments/bulk", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ids: ["00000000-0000-4000-8000-000000000000"], status: "hidden" }),
    });
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
  });

  it("staff token is refused on admin comment routes", async () => {
    const token = await tokenFor(staff);
    const res = await app.request("/admin/comments", { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
  });

  it("unsigned or tampered tokens are refused", async () => {
    const token = await tokenFor(admin);
    const unsigned = token.split(".")[0]!;
    const tampered = `${unsigned}x.${token.split(".")[1]}`;
    for (const t of [unsigned, tampered, "not-a-token"]) {
      const res = await app.request("/admin/me", { headers: { authorization: `Bearer ${t}` } });
      expect(res.status).toBe(401);
    }
  });

  it("sign-out with bearer ends the session", async () => {
    const token = await tokenFor(admin);
    const out = await app.request("/api/auth/sign-out", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...mobile },
      body: "{}",
    });
    expect(out.status).toBe(200);
    const me = await app.request("/admin/me", { headers: { authorization: `Bearer ${token}` } });
    expect(me.status).toBe(401);
  });
});

describe("guardAuthToken (unit)", () => {
  const req = (h: Record<string, string> = {}) => new Request("https://api.test/api/auth/x", { headers: h });

  it("strips the token and its expose entry for non-mobile requests, keeps other exposed headers", () => {
    const res = new Response("{}", {
      headers: { [AUTH_TOKEN_RESPONSE_HEADER]: "a.b", "Access-Control-Expose-Headers": "Retry-After, set-auth-token" },
    });
    const out = guardAuthToken(req(), res);
    expect(out.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBeNull();
    expect(out.headers.get("access-control-expose-headers")).toBe("Retry-After");
  });

  it("keeps the token for mobile but never exposes it", () => {
    const res = new Response("{}", {
      headers: { [AUTH_TOKEN_RESPONSE_HEADER]: "a.b", "Access-Control-Expose-Headers": "set-auth-token" },
    });
    const out = guardAuthToken(req(mobile), res);
    expect(out.headers.get(AUTH_TOKEN_RESPONSE_HEADER)).toBe("a.b");
    expect(out.headers.get("access-control-expose-headers")).toBeNull();
  });

  it("returns the same response when nothing needs changing", () => {
    const res = new Response("{}");
    expect(guardAuthToken(req(), res)).toBe(res);
  });
});
