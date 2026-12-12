import { describe, expect, it } from "vitest";
import { describeUserAgent, sortSessions } from "./sessions";

describe("describeUserAgent", () => {
  it("Android ilovani okhttp bo'yicha taniydi", () => {
    expect(describeUserAgent("okhttp/4.12.0")).toBe("Android ilova");
  });
  it("Chrome/Windows", () => {
    expect(
      describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"),
    ).toBe("Chrome · Windows");
  });
  it("Edge Chrome'dan oldin aniqlanadi", () => {
    expect(describeUserAgent("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0")).toBe("Edge · Windows");
  });
  it("Safari/iOS", () => {
    expect(
      describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1"),
    ).toBe("Safari · iOS");
  });
  it("Firefox/Linux", () => {
    expect(describeUserAgent("Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0")).toBe("Firefox · Linux");
  });
  it("bo'sh yoki noma'lum", () => {
    expect(describeUserAgent(null)).toBe("Noma'lum qurilma");
    expect(describeUserAgent("curl/8")).toBe("Noma'lum qurilma");
  });
});

describe("sortSessions", () => {
  const mk = (id: string, updatedAt: string) => ({ id, token: `t-${id}`, createdAt: updatedAt, updatedAt });
  it("joriy sessiya birinchi, qolganlari yangisi oldin", () => {
    const out = sortSessions([mk("a", "2026-01-01"), mk("b", "2026-03-01"), mk("c", "2026-02-01")], "c");
    expect(out.map((s) => s.id)).toEqual(["c", "b", "a"]);
  });
});
