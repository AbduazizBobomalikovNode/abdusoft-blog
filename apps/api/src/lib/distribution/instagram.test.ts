import { describe, expect, it } from "vitest";
import { contentKeyOf, createInstagramProvider, INSTAGRAM_CAPTION_MAX } from "./providers/instagram.js";
import { formOf, json, makeDeps, mockFetch, POST_FIXTURE, SECRET } from "./test-utils.js";
import type { ConnectedAccount, PublishInput } from "./types.js";
const withKey = (i: PublishInput): PublishInput => ({ ...i, resume: { ...i.resume, contentKey: contentKeyOf(i) } });


const p = createInstagramProvider();
const creds = { clientId: "metaapp", clientSecret: "metasecret", redirectUri: "https://api.example/cb", configId: "CFG123" };
const account: ConnectedAccount = {
  provider: "instagram", externalId: "IG1", displayName: "owner", accessToken: SECRET, refreshToken: null,
  accessTokenExpiresAt: new Date("2027-01-01T00:00:00Z"), refreshTokenExpiresAt: null, scopes: [],
  issuedAt: new Date("2026-11-01T00:00:00Z"), connectedAt: new Date("2026-11-01T00:00:00Z"),
};
const IMG = "https://cdn.abdusoft.uz/cover.jpg";

const okToken = () => json({ access_token: "SUAT-1234567890", token_type: "bearer" });
const okAccounts = (data: unknown[] = [{ id: "17841400000000001", username: "owner" }]) => json({ data });
const okMe = () => json({ id: "SU1", client_business_id: "BIZ777" });

describe("Instagram auth (Unified Login)", () => {
  it("dialog URL: facebook.com/dialog/oauth with client_id, config_id, redirect_uri, response_type=code, state — and NO scope", () => {
    const u = new URL(p.auth.buildAuthorizationUrl!({ creds, state: "st-1" }));
    expect(u.origin + u.pathname).toBe("https://www.facebook.com/dialog/oauth");
    expect(Object.fromEntries(u.searchParams)).toEqual({ client_id: "metaapp", config_id: "CFG123", redirect_uri: "https://api.example/cb", response_type: "code", state: "st-1" });
    expect(u.searchParams.has("scope")).toBe(false);
  });
  it("dialog URL without a Config ID is refused with its own reason", () => {
    const noCfg = { clientId: creds.clientId, clientSecret: creds.clientSecret, redirectUri: creds.redirectUri };
    expect(() => p.auth.buildAuthorizationUrl!({ creds: noCfg, state: "s" })).toThrowError(expect.objectContaining({ reason: "config_invalid" }));
  });
  it("exchange: GET graph.facebook.com/<ver>/oauth/access_token with client_id, client_secret, code and redirect_uri; then accounts and client_business_id", async () => {
    const m = mockFetch([okToken, () => okAccounts(), okMe]);
    const acc = await p.auth.exchangeCode!(makeDeps(m.fetch), { creds, code: "CODE-XYZ" });
    const t = new URL(m.calls[0]!.url);
    expect(m.calls[0]!.method).toBe("GET");
    expect(t.origin + t.pathname).toBe("https://graph.facebook.com/v27.0/oauth/access_token");
    expect(Object.fromEntries(t.searchParams)).toEqual({ client_id: "metaapp", client_secret: "metasecret", code: "CODE-XYZ", redirect_uri: "https://api.example/cb" });
    const l = new URL(m.calls[1]!.url);
    expect(l.pathname).toBe("/v27.0/me/assigned_instagram_accounts");
    expect(l.searchParams.get("fields")).toBe("id,username");
    expect(l.searchParams.get("access_token")).toBe("SUAT-1234567890");
    const me = new URL(m.calls[2]!.url);
    expect(me.pathname).toBe("/v27.0/me");
    expect(me.searchParams.get("fields")).toBe("client_business_id");
    expect(acc).toMatchObject({ provider: "instagram", externalId: "17841400000000001", username: "owner", displayName: "owner", accessToken: "SUAT-1234567890", refreshToken: null, accessTokenExpiresAt: null });
    expect(acc.meta).toEqual({ clientBusinessId: "BIZ777" });
    expect(acc.scopes).toEqual(["instagram_basic", "instagram_manage_messages", "instagram_content_publish"]);
  });
  it("exchange without redirect_uri when the option is off", async () => {
    const m = mockFetch([okToken, () => okAccounts(), okMe]);
    await createInstagramProvider({ exchangeRedirectUri: false }).auth.exchangeCode!(makeDeps(m.fetch), { creds, code: "C1234" });
    expect(new URL(m.calls[0]!.url).searchParams.has("redirect_uri")).toBe(false);
  });
  it("the Graph version is one setting; an invalid value falls back to v27.0", async () => {
    const m = mockFetch([okToken, () => okAccounts(), okMe]);
    await createInstagramProvider({ graphVersion: "v28.0" }).auth.exchangeCode!(makeDeps(m.fetch), { creds, code: "C1234" });
    expect(m.calls.map((c) => new URL(c.url).pathname.split("/")[1])).toEqual(["v28.0", "v28.0", "v28.0"]);
    const m2 = mockFetch([okToken, () => okAccounts(), okMe]);
    await createInstagramProvider({ graphVersion: "../evil" }).auth.exchangeCode!(makeDeps(m2.fetch), { creds, code: "C1234" });
    expect(new URL(m2.calls[0]!.url).pathname).toBe("/v27.0/oauth/access_token");
  });
  it("token lifetime: expires_in present -> expiry is stored; absent -> never expires (null)", async () => {
    const now = new Date("2026-11-26T10:00:00Z");
    const m = mockFetch([() => json({ access_token: "SUAT-1234567890", expires_in: 5184000 }), () => okAccounts(), okMe]);
    const acc = await p.auth.exchangeCode!(makeDeps(m.fetch, now), { creds, code: "C1234" });
    expect(acc.accessTokenExpiresAt).toEqual(new Date(now.getTime() + 5184000 * 1000));
    const st = p.tokenStatus(acc, new Date(now.getTime() + 3 * 86_400_000));
    expect(st).toMatchObject({ state: "ok", canRefresh: false, refreshDue: false });
    expect(p.tokenPolicy.refresh).toBe("none");
    expect(p.auth.refresh).toBeUndefined();
  });
  it("a token without expiry is always ok: no expiry, no reminder, no refresh", () => {
    const never = { ...account, accessTokenExpiresAt: null };
    expect(p.tokenStatus(never, new Date("2040-01-01T00:00:00Z"))).toEqual({ state: "ok", expiresAt: null, canRefresh: false, refreshDue: false, remindAt: null, daysLeft: null });
  });
  it("account discovery: several accounts -> refused (nothing stored, no further request); empty list -> distinct error", async () => {
    const m = mockFetch([okToken, () => okAccounts([{ id: "111", username: "first" }, { id: "222", username: "second" }]), okMe]);
    const err = await p.auth.exchangeCode!(makeDeps(m.fetch), { creds, code: "C1234" }).then(() => null, (e: unknown) => e as { kind: string; reason?: string; message: string });
    expect(err).toMatchObject({ kind: "validation_rejected", reason: "multiple_instagram_accounts" });
    expect(err!.message).toContain("@first");
    expect(m.calls).toHaveLength(2);
    const empty = mockFetch([okToken, () => okAccounts([])]);
    await expect(p.auth.exchangeCode!(makeDeps(empty.fetch), { creds, code: "C1234" })).rejects.toMatchObject({ kind: "validation_rejected", reason: "no_instagram_account" });
    expect(empty.calls).toHaveLength(2);
  });
  it("client_business_id failure does not stop the connection", async () => {
    const m = mockFetch([okToken, () => okAccounts(), () => json({ error: { message: "nope", code: 100 } }, { status: 400 })]);
    const acc = await p.auth.exchangeCode!(makeDeps(m.fetch), { creds, code: "C1234" });
    expect(acc.meta).toEqual({});
  });
  it("error classes: token exchange, wrong config_id, account lookup are told apart", async () => {
    const ex = mockFetch(() => json({ error: { message: "Invalid verification code format.", code: 100, type: "OAuthException" } }, { status: 400 }));
    const e1 = await p.auth.exchangeCode!(makeDeps(ex.fetch), { creds, code: "C1234" }).then(() => null, (e: unknown) => e as { kind: string; reason?: string });
    expect(e1).toMatchObject({ kind: "validation_rejected" });
    expect(e1?.reason).toBeUndefined();
    const cfg = mockFetch(() => json({ error: { message: "Invalid config_id: 999", code: 100 } }, { status: 400 }));
    await expect(p.auth.exchangeCode!(makeDeps(cfg.fetch), { creds, code: "C1234" })).rejects.toMatchObject({ reason: "config_invalid" });
    const look = mockFetch([okToken, () => json({ error: { message: "(#10) permission denied", code: 10 } }, { status: 403 })]);
    await expect(p.auth.exchangeCode!(makeDeps(look.fetch), { creds, code: "C1234" })).rejects.toMatchObject({ kind: "permission_missing", reason: "account_lookup_failed" });
  });
  it("token, secret and code never appear in error messages", async () => {
    const m = mockFetch(() => json({ error: { message: "bad code CODE-SECRET-777 secret metasecret" } }, { status: 400 }));
    const e = (await p.auth.exchangeCode!(makeDeps(m.fetch), { creds, code: "CODE-SECRET-777" }).then(() => null, (x: unknown) => x)) as Error & { platformMessage?: string };
    expect(JSON.stringify([e.message, e.platformMessage])).not.toMatch(/CODE-SECRET-777|metasecret/);
  });
  it("only graph.facebook.com is allowed", async () => {
    const { INSTAGRAM_HOSTS } = await import("./providers/instagram.js");
    expect([...INSTAGRAM_HOSTS]).toEqual(["graph.facebook.com"]);
  });
});

describe("Instagram id validation (ids go into URL paths)", () => {
  it("a non-digit account id from discovery is refused before anything is stored or requested", async () => {
    for (const id of ["../me", "12/34", "abc", "1".repeat(40), "12 3"]) {
      const m = mockFetch([okToken, () => okAccounts([{ id, username: "x" }]), okMe]);
      await expect(p.auth.exchangeCode!(makeDeps(m.fetch), { creds, code: "C1234" })).rejects.toMatchObject({ kind: "validation_rejected", reason: "account_lookup_failed" });
      expect(m.calls).toHaveLength(2);
    }
  });
  it("a malformed container id is validation_rejected and no further request is made", async () => {
    for (const id of ["../x", "12/3", "a1", "9".repeat(40)]) {
      const m = mockFetch([() => json({ id })]);
      await expect(p.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", imageUrl: IMG })).rejects.toMatchObject({ kind: "validation_rejected", step: "container" });
      expect(m.calls).toHaveLength(1);
    }
  });
  it("a malformed resume container id is refused without any request", async () => {
    const m = mockFetch(() => json({}));
    await expect(p.publish({ deps: makeDeps(m.fetch), account }, withKey({ post: POST_FIXTURE, text: "c", resume: { containerId: "../evil" } }))).rejects.toMatchObject({ kind: "validation_rejected" });
    expect(m.calls).toHaveLength(0);
  });
  it("a malformed post id after media_publish is outcome_unknown (the post may exist): never retried, never used in a path", async () => {
    const m = mockFetch([() => json({ id: "123" }), () => json({ status_code: "FINISHED" }), () => json({ id: "../x" })]);
    await expect(p.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", imageUrl: IMG })).rejects.toMatchObject({ kind: "outcome_unknown", step: "publish" });
    expect(m.calls).toHaveLength(3);
  });
});

describe("Instagram publish", () => {
  it("container -> poll status_code -> media_publish", async () => {
    const m = mockFetch([
      () => json({ id: "1001" }),
      () => json({ status_code: "IN_PROGRESS" }),
      () => json({ status_code: "FINISHED" }),
      () => json({ id: "9009" }),
      () => json({ permalink: "https://www.instagram.com/p/XYZ/" }),
    ]);
    const deps = makeDeps(m.fetch);
    const r = await p.publish({ deps, account }, { post: POST_FIXTURE, text: "caption", imageUrl: IMG });
    expect(r).toEqual({ externalId: "9009", url: "https://www.instagram.com/p/XYZ/" });
    expect(m.calls[0]).toMatchObject({ method: "POST", url: "https://graph.facebook.com/v27.0/IG1/media" });
    expect(formOf(m.calls[0]!)).toEqual({ image_url: IMG, caption: "caption", access_token: SECRET });
    expect(m.calls[1]?.url).toContain("/v27.0/1001?fields=status_code");
    expect(m.calls[3]).toMatchObject({ method: "POST", url: "https://graph.facebook.com/v27.0/IG1/media_publish" });
    expect(formOf(m.calls[3]!)).toEqual({ creation_id: "1001", access_token: SECRET });
    expect(deps.slept).toEqual([5000]);
  });
  it("bounded wait: gives up after the schedule without publishing", async () => {
    const m = mockFetch([() => json({ id: "1001" }), () => json({ status_code: "IN_PROGRESS" })]);
    const deps = makeDeps(m.fetch);
    await expect(p.publish({ deps, account }, { post: POST_FIXTURE, text: "c", imageUrl: IMG })).rejects.toMatchObject({ kind: "transient" });
    expect(deps.slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(5 * 60_000);
    expect(m.calls.some((c) => c.url.includes("media_publish"))).toBe(false);
  });
  it("ERROR / EXPIRED -> validation_rejected", async () => {
    for (const code of ["ERROR", "EXPIRED"]) {
      const m = mockFetch([() => json({ id: "1001" }), () => json({ status_code: code })]);
      await expect(p.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", imageUrl: IMG })).rejects.toMatchObject({ kind: "validation_rejected" });
    }
  });
  it("requires a public image URL and times out safely on media_publish", async () => {
    await expect(p.publish({ deps: makeDeps(mockFetch(() => json({})).fetch), account }, { post: POST_FIXTURE, text: "c" })).rejects.toMatchObject({ kind: "validation_rejected" });
    const m = mockFetch([() => json({ id: "1001" }), () => json({ status_code: "FINISHED" }), () => new Error("reset")]);
    await expect(p.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", imageUrl: IMG })).rejects.toMatchObject({ kind: "outcome_unknown" });
  });
  it("remove throws a typed not_supported error (API cannot delete) and says why", async () => {
    expect(p.capabilities.delete).toBe(false);
    expect(p.capabilities.notes?.delete).toBeTruthy();
    await expect(p.remove({ deps: makeDeps(mockFetch(() => json({})).fetch), account }, "1")).rejects.toMatchObject({ kind: "not_supported" });
  });
  it("maps Graph errors", async () => {
    const run = (status: number, code: number) =>
      p.publish({ deps: makeDeps(mockFetch(() => json({ error: { message: "m", code } }, { status })).fetch), account }, { post: POST_FIXTURE, text: "c", imageUrl: IMG }).then(() => { throw new Error("expected rejection"); }, (e: unknown) => e as { kind: string });
    expect(await run(400, 190)).toMatchObject({ kind: "auth_expired" });
    expect(await run(400, 4)).toMatchObject({ kind: "rate_limited" });
    expect(await run(400, 10)).toMatchObject({ kind: "permission_missing" });
  });
});

describe("Instagram preflight", () => {
  const img = (over = {}) => ({ mime: "image/jpeg", width: 1080, height: 1080, sizeBytes: 500_000, ...over });
  const errs = (input: Parameters<typeof p.preflight>[0]) => p.preflight(input).filter((c) => c.status === "error").map((c) => c.id).sort();
  it("passes with a public https JPEG", () => {
    expect(errs({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img() })).toEqual([]);
  });
  it("requires a public https URL", () => {
    expect(errs({ post: POST_FIXTURE, text: "c", image: img() })).toContain("media.url");
    for (const bad of ["http://cdn.uz/a.jpg", "https://localhost/a.jpg", "https://192.168.1.5/a.jpg", "https://10.0.0.1/a.jpg", "not a url"]) {
      expect(errs({ post: POST_FIXTURE, text: "c", imageUrl: bad, image: img() })).toContain("media.url");
    }
  });
  it("requires JPEG and reports the conversion needed", () => {
    const c = p.preflight({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img({ mime: "image/png" }) }).find((x) => x.id === "media.format");
    expect(c?.status).toBe("error");
    expect(c?.message).toContain("JPEG");
  });
  it("checks aspect ratio 4:5..1.91:1, size and width", () => {
    expect(errs({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img({ width: 1000, height: 1500 }) })).toContain("media.aspect"); // 0.67
    expect(errs({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img({ width: 1910, height: 1000 }) })).not.toContain("media.aspect"); // 1.91
    expect(errs({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img({ width: 2100, height: 1000 }) })).toContain("media.aspect");
    expect(errs({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img({ width: 800, height: 1000 }) })).not.toContain("media.aspect"); // 0.8
    expect(errs({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img({ sizeBytes: 9 * 1024 * 1024 }) })).toContain("media.size");
    expect(p.preflight({ post: POST_FIXTURE, text: "c", imageUrl: IMG, image: img({ width: 2000, height: 2000 }) }).find((c) => c.id === "media.width")?.status).toBe("warn");
  });
  it("explains that links are not clickable, and checks caption and hashtag limits", () => {
    const withUrl = p.preflight({ post: POST_FIXTURE, text: "see https://a.uz", imageUrl: IMG, image: img() }).find((c) => c.id === "text.links");
    expect(withUrl?.status).toBe("warn");
    expect(withUrl?.message).toMatch(/bosilmaydi/);
    expect(p.preflight({ post: POST_FIXTURE, text: "no url", imageUrl: IMG, image: img() }).find((c) => c.id === "text.links")?.message).toMatch(/bosilmaydi/);
    expect(errs({ post: POST_FIXTURE, text: "a".repeat(INSTAGRAM_CAPTION_MAX + 1), imageUrl: IMG, image: img() })).toContain("text.length");
    expect(errs({ post: POST_FIXTURE, text: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" "), imageUrl: IMG, image: img() })).toContain("text.hashtags");
  });
  it("default caption excludes the URL unless asked; at most 30 hashtags", () => {
    expect(p.renderDefaultText({ ...POST_FIXTURE, tags: [...POST_FIXTURE.tags] })).not.toContain("https://");
    expect(p.renderDefaultText({ ...POST_FIXTURE, tags: [...POST_FIXTURE.tags] }, { includeUrl: true })).toContain(POST_FIXTURE.url);
    const many = Array.from({ length: 50 }, (_, i) => `tag${i}a`);
    expect((p.renderDefaultText({ ...POST_FIXTURE, tags: many }, { maxHashtags: 99 }).match(/#/g) ?? []).length).toBeLessThanOrEqual(30);
  });
});

describe("Instagram carousel / Reel publish", () => {
  const pr = createInstagramProvider({ reelPollScheduleMs: [5000, 30000, 60000] });
  const U = (n: number) => `https://cdn.abdusoft.uz/c${n}.jpg`;
  const items3 = [1, 2, 3].map((n) => ({ imageUrl: U(n), ...(n === 2 ? { alt: "ikkinchi" } : {}) }));
  const forms = (m: { calls: Parameters<typeof formOf>[0][] }) => m.calls.filter((c) => c.method === "POST" && c.url.endsWith("/IG1/media")).map(formOf);

  /** Yo'l bo'yicha javoblar: `IG1/media` har safar yangi id (children, keyin ota); holat so'rovlari `statuses` bo'yicha. */
  function router(opts: { statuses?: string[]; failCreateAt?: number; detail?: string } = {}) {
    let n = 0;
    let s = 0;
    return mockFetch((c) => {
      if (c.url.endsWith("/IG1/media")) {
        n += 1;
        return opts.failCreateAt === n ? json({ error: { message: "temporary", code: 2 } }, { status: 500 }) : json({ id: String(2000 + n) });
      }
      if (c.url.endsWith("/IG1/media_publish")) return json({ id: "9009" });
      if (c.url.includes("fields=status_code")) {
        const code = opts.statuses ? opts.statuses[Math.min(s++, opts.statuses.length - 1)]! : "FINISHED";
        return json({ status_code: code, ...(opts.detail ? { status: opts.detail } : {}) });
      }
      return json({ permalink: "https://www.instagram.com/p/CAR/" });
    });
  }

  it("carousel of 3: children (image_url, is_carousel_item, alt_text) -> parent CAROUSEL -> poll -> publish; progress in order, 'publish' BEFORE media_publish", async () => {
    const m = router();
    const events: Array<[string, unknown]> = [];
    const onProgress = async (step: string, partial: unknown) => {
      events.push([step, structuredClone(partial)]);
      // 'publish' chaqirilganda media_publish hali yuborilmagan bo'lishi kerak
      if (step === "publish") expect(m.calls.some((c) => c.url.endsWith("/media_publish"))).toBe(false);
    };
    const r = await pr.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "cap", media: { kind: "carousel", items: items3 }, onProgress: onProgress as never });
    expect(r).toEqual({ externalId: "9009", url: "https://www.instagram.com/p/CAR/" });
    const f = forms(m);
    expect(f[0]).toEqual({ image_url: U(1), is_carousel_item: "true", access_token: SECRET });
    expect(f[1]).toEqual({ image_url: U(2), is_carousel_item: "true", alt_text: "ikkinchi", access_token: SECRET });
    expect(f[3]).toEqual({ media_type: "CAROUSEL", children: "2001,2002,2003", caption: "cap", access_token: SECRET });
    expect(events.map((e) => e[0])).toEqual(["children", "children", "children", "container", "poll", "publish"]);
    expect(events[2]![1]).toMatchObject({ childIds: ["2001", "2002", "2003"] });
    expect(events[3]![1]).toMatchObject({ childIds: ["2001", "2002", "2003"], containerId: "2004", containerCreatedAt: "2026-11-25T10:00:00.000Z" });
    expect(formOf(m.calls.find((c) => c.url.endsWith("/media_publish"))!)).toEqual({ creation_id: "2004", access_token: SECRET });
  });

  it("a failing child carries the already created childIds; resume creates only the missing ones", async () => {
    const m = router({ failCreateAt: 3 });
    const err = await pr.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", media: { kind: "carousel", items: items3 } }).then(() => null, (e: unknown) => e as { kind: string; step: string; partial: unknown });
    expect(err).toMatchObject({ kind: "transient", step: "children", partial: { childIds: ["2001", "2002"] } });
    const m2 = router();
    await pr.publish({ deps: makeDeps(m2.fetch), account }, withKey({ post: POST_FIXTURE, text: "c", media: { kind: "carousel", items: items3 }, resume: { childIds: ["1001", "1002"] } }));
    const f = forms(m2);
    expect(f).toHaveLength(2);
    expect(f[0]).toMatchObject({ image_url: U(3) });
    expect(f[1]).toMatchObject({ media_type: "CAROUSEL", children: "1001,1002,2001" });
  });

  it("resume with containerId skips every create and goes straight to the poll", async () => {
    const m = router();
    await pr.publish({ deps: makeDeps(m.fetch), account }, withKey({ post: POST_FIXTURE, text: "c", media: { kind: "carousel", items: items3 }, resume: { containerId: "3001", childIds: ["1", "2", "3"] } }));
    expect(forms(m)).toHaveLength(0);
    expect(m.calls[0]!.url).toContain("/3001?fields=status_code");
  });

  it("carousel parent still IN_PROGRESS -> retryable-free `processing` carrying the partial (no media_publish)", async () => {
    const m = router({ statuses: ["IN_PROGRESS"] });
    await expect(pr.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", media: { kind: "carousel", items: items3 } })).rejects.toMatchObject({ kind: "processing", step: "poll", partial: { containerId: "2004", childIds: ["2001", "2002", "2003"] } });
    expect(m.calls.some((c) => c.url.endsWith("/media_publish"))).toBe(false);
  });

  it("carousel size and URLs are validated before any request", async () => {
    const m = router();
    await expect(pr.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", media: { kind: "carousel", items: items3.slice(0, 1) } })).rejects.toMatchObject({ kind: "validation_rejected" });
    await expect(pr.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", media: { kind: "carousel", items: [{ imageUrl: "http://x.test/a.jpg" }, { imageUrl: U(2) }] } })).rejects.toMatchObject({ kind: "validation_rejected" });
    expect(m.calls).toHaveLength(0);
  });

  const reel = { kind: "reel" as const, videoUrl: "https://cdn.abdusoft.uz/main.mp4", coverUrl: "https://cdn.abdusoft.uz/cover.jpg", shareToFeed: true as const };

  it("Reel: REELS container (video_url, caption, share_to_feed, cover_url); IN_PROGRESS then FINISHED within the short poll", async () => {
    const m = router({ statuses: ["IN_PROGRESS", "IN_PROGRESS", "FINISHED"] });
    const deps = makeDeps(m.fetch);
    const events: Array<[string, unknown]> = [];
    const r = await pr.publish({ deps, account }, { post: POST_FIXTURE, text: "reel cap", media: reel, onProgress: (async (st: string, pa: unknown) => void events.push([st, pa])) as never });
    expect(r.externalId).toBe("9009");
    expect(forms(m)[0]).toEqual({ media_type: "REELS", video_url: reel.videoUrl, caption: "reel cap", share_to_feed: "true", cover_url: reel.coverUrl, access_token: SECRET });
    expect(events[0]).toEqual(["container", { containerId: "2001", containerCreatedAt: "2026-11-25T10:00:00.000Z", contentKey: expect.any(String) }]);
    expect(events.at(-1)![0]).toBe("publish");
    expect(deps.slept).toEqual([5000, 30000]);
  });

  it("Reel without a cover omits cover_url", async () => {
    const m = router();
    await pr.publish({ deps: makeDeps(m.fetch), account }, { post: POST_FIXTURE, text: "c", media: { kind: "reel", videoUrl: reel.videoUrl, shareToFeed: true } });
    expect(forms(m)[0]).not.toHaveProperty("cover_url");
  });

  it("Reel still IN_PROGRESS after [5s,30s,60s] -> `processing` (not retryable, carries container + creation time)", async () => {
    const m = router({ statuses: ["IN_PROGRESS"] });
    const deps = makeDeps(m.fetch);
    const err = await pr.publish({ deps, account }, { post: POST_FIXTURE, text: "c", media: reel }).then(() => null, (e: unknown) => e as { kind: string; retryable: boolean; partial: unknown });
    expect(err).toMatchObject({ kind: "processing", retryable: false, partial: { containerId: "2001", containerCreatedAt: "2026-11-25T10:00:00.000Z" } });
    expect(deps.slept).toEqual([5000, 30000, 60000]);
    expect(m.calls.some((c) => c.url.endsWith("/media_publish"))).toBe(false);
  });

  it("Reel ERROR -> validation_rejected with Meta's message and no container left to reuse; EXPIRED -> empty partial", async () => {
    const e1 = await pr.publish({ deps: makeDeps(router({ statuses: ["ERROR"], detail: "Video codec unsupported" }).fetch), account }, { post: POST_FIXTURE, text: "c", media: reel }).then(() => null, (e: unknown) => e as { kind: string; message: string; partial: unknown });
    expect(e1).toMatchObject({ kind: "validation_rejected", partial: {} });
    expect(e1!.message).toContain("Video codec unsupported");
    const e2 = await pr.publish({ deps: makeDeps(router({ statuses: ["EXPIRED"] }).fetch), account }, withKey({ post: POST_FIXTURE, text: "c", media: reel, resume: { containerId: "4001", containerCreatedAt: "2026-11-24T00:00:00.000Z" } })).then(() => null, (e: unknown) => e as { kind: string; partial: unknown });
    expect(e2).toMatchObject({ kind: "validation_rejected", partial: {} });
  });

  it("a PUBLISHED container that we did not publish -> outcome_unknown (never retried)", async () => {
    await expect(pr.publish({ deps: makeDeps(router({ statuses: ["PUBLISHED"] }).fetch), account }, withKey({ post: POST_FIXTURE, text: "c", media: reel, resume: { containerId: "4001" } }))).rejects.toMatchObject({ kind: "outcome_unknown" });
  });

  it("a malformed resume childIds entry is refused without a request", async () => {
    const m = router();
    await expect(pr.publish({ deps: makeDeps(m.fetch), account }, withKey({ post: POST_FIXTURE, text: "c", media: { kind: "carousel", items: items3 }, resume: { childIds: ["../evil"] } }))).rejects.toMatchObject({ kind: "validation_rejected" });
    expect(m.calls).toHaveLength(0);
  });
});

describe("Instagram media preflight", () => {
  const jpg = (over: Partial<{ imageUrl: string; mime: string; width: number; height: number; sizeBytes: number }> = {}) => ({ imageUrl: "https://cdn.abdusoft.uz/a.jpg", mime: "image/jpeg", width: 1080, height: 1080, sizeBytes: 200_000, ...over });
  const reelBase = { kind: "reel" as const, videoUrl: "https://cdn.abdusoft.uz/m.mp4", seconds: 30, width: 1080, height: 1920, sizeBytes: 50_000_000, mime: "video/mp4", shareToFeed: true as const };
  const run = (media: Parameters<typeof p.preflight>[0]["media"]) => p.preflight({ post: POST_FIXTURE, text: "caption", media });
  const st = (cs: ReturnType<typeof run>, id: string) => cs.find((c) => c.id === id)?.status;

  it("carousel: 2..20 items, JPEG, <= 8 MB, aspect 4:5..1.91; no single-image errors", () => {
    const ok = run({ kind: "carousel", items: [jpg(), jpg()] });
    expect(ok.filter((c) => c.status === "error")).toEqual([]);
    expect(ok.some((c) => c.id === "media.required")).toBe(false);
    expect(st(run({ kind: "carousel", items: [jpg()] }), "media.count")).toBe("error");
    expect(st(run({ kind: "carousel", items: Array.from({ length: 21 }, () => jpg()) }), "media.count")).toBe("error");
    expect(st(run({ kind: "carousel", items: Array.from({ length: 20 }, () => jpg()) }), "media.count")).toBe("ok");
    expect(st(run({ kind: "carousel", items: [jpg(), jpg({ mime: "image/png" })] }), "media.item.format")).toBe("error");
    expect(st(run({ kind: "carousel", items: [jpg(), jpg({ sizeBytes: 9 * 1024 * 1024 })] }), "media.item.size")).toBe("error");
    expect(st(run({ kind: "carousel", items: [jpg(), jpg({ width: 3000, height: 1000 })] }), "media.item.aspect")).toBe("error");
    expect(st(run({ kind: "carousel", items: [jpg(), jpg({ imageUrl: "http://x.test/a.jpg" })] }), "media.item.url")).toBe("error");
  });

  it("reel: 9:16 ok; 16:9 is only a warning; duration/size are errors; width > 1920 and unknown size warn; format must be mp4", () => {
    const ok = run(reelBase);
    expect(ok.filter((c) => c.status === "error")).toEqual([]);
    expect(st(ok, "media.aspect")).toBe("ok");
    const wide = run({ ...reelBase, width: 1920, height: 1080 });
    expect(st(wide, "media.aspect")).toBe("warn");
    expect(wide.filter((c) => c.status === "error")).toEqual([]);
    expect(st(run({ ...reelBase, seconds: 2 }), "media.duration")).toBe("error");
    expect(st(run({ ...reelBase, seconds: 901 }), "media.duration")).toBe("error");
    expect(st(run({ ...reelBase, seconds: 900 }), "media.duration")).toBe("ok");
    expect(st(run({ ...reelBase, sizeBytes: 301 * 1024 * 1024 }), "media.size")).toBe("error");
    expect(st(run({ ...reelBase, sizeBytes: null }), "media.size")).toBe("warn");
    expect(st(run({ ...reelBase, width: 2160, height: 3840 }), "media.width")).toBe("warn");
    expect(st(run({ ...reelBase, mime: "video/quicktime" }), "media.format")).toBe("error");
    expect(st(run({ ...reelBase, videoUrl: "http://cdn.test/m.mp4" }), "media.url")).toBe("error");
    expect(st(run({ ...reelBase, cover: jpg({ mime: "image/png" }) }), "media.cover.format")).toBe("error");
  });

  it("hashtag cap of 5 is unchanged in media mode", () => {
    const cs = p.preflight({ post: POST_FIXTURE, text: "a #a #b #c #d #e #f", media: reelBase });
    expect(st(cs, "text.hashtags")).toBe("error");
  });
});
