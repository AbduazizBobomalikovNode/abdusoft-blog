import { describe, expect, it, vi } from "vitest";

vi.mock("../settings.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../settings.js")>();
  return {
    ...real,
    getSettings: async () => ({ r2: { enabled: true, accountId: "acct123", accessKeyId: "AKIAFAKEFAKEFAKE", secretAccessKey: "fake-secret-fake-secret", bucket: "blogbucket", publicUrl: "https://cdn.test" } }),
  };
});

describe("presignPut", () => {
  it("signs content-type and content-length, expires in 30 minutes, key under upload-video/", async () => {
    const { presignPut, newUploadVideoKey } = await import("./store.js");
    const key = newUploadVideoKey();
    expect(key).toMatch(/^upload-video\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.mp4$/);
    const signed = await presignPut({ key, size: 123456 });
    expect(signed).not.toBeNull();
    const url = new URL(signed!.url);
    expect(url.host).toBe("blogbucket.acct123.r2.cloudflarestorage.com");
    expect(url.pathname).toBe(`/${key}`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("1800");
    const signedHeaders = (url.searchParams.get("X-Amz-SignedHeaders") ?? "").split(";");
    expect(signedHeaders).toEqual(["content-length", "content-type", "host"]);
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    // SDK default checksums (CRC of an empty body) would make R2 reject the real upload with BadDigest
    for (const k of url.searchParams.keys()) expect(k.toLowerCase()).not.toMatch(/^x-amz-(checksum|sdk-checksum-algorithm)/);
    expect(signed!.headers).toEqual({ "Content-Type": "video/mp4" });
    expect(Math.abs(signed!.expiresAt.getTime() - (Date.now() + 1_800_000))).toBeLessThan(5000);
    expect(url.toString()).not.toContain("fake-secret");
  });
});
