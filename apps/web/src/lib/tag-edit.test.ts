import { describe, expect, it } from "vitest";
import { validateTagName, validateTagSlug } from "./tag-edit";

describe("validateTagName", () => {
  it("bo'sh nomni rad etadi", () => {
    expect(validateTagName("   ").ok).toBe(false);
  });
  it("bo'shliqlarni kesadi", () => {
    expect(validateTagName("  AI ")).toEqual({ ok: true, value: "AI" });
  });
});

describe("validateTagSlug", () => {
  it("tozalangan slug qaytaradi", () => {
    expect(validateTagSlug("Mening Tegim!")).toEqual({ ok: true, value: "mening-tegim" });
    expect(validateTagSlug("o'zbek")).toEqual({ ok: true, value: "ozbek" });
  });
  it("faqat belgilardan iborat slug'ni rad etadi", () => {
    expect(validateTagSlug("!!!").ok).toBe(false);
    expect(validateTagSlug("").ok).toBe(false);
  });
});
