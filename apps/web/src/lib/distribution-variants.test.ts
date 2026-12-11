import { describe, expect, it } from "vitest";
import { defaultDistributionOptions, type DistributionChoiceDto, type DistributionMediaPreview, type DistributionOptions, type DistributionPresetPreview, type DistributionVersionDto } from "@blog/shared";
import {
  carouselChangeFor, carouselSelection, changeOptions, choiceActionLabel, mediaKindChoices, reelAspectNotice, reelVideoLine, customVersionName, hasUnsavedManualEdits, hashtagMaxFor, isChosenPreset, isChosenVersion, legacyFromOptions, linkPlacementsFor, optionsEqual,
  optionsFromLegacy, placementLabel, presetCardView, supportsMultiMedia, variantBody,
} from "./distribution-variants";
import { isVersionDirty } from "./distribution-versions";

const preset = (over: Partial<DistributionPresetPreview> = {}): DistributionPresetPreview => ({
  key: "short", label: "Qisqa", description: "d", options: defaultDistributionOptions("instagram"), text: "t", length: 120, limit: 2200, unit: "characters" as DistributionPresetPreview["unit"],
  threadParts: null, linkPlacement: "none", hashtagCount: 5, checks: [], errorCount: 0, warnCount: 0, canSend: true, ...over,
});
const choice = (over: Partial<DistributionChoiceDto> = {}): DistributionChoiceDto => ({ postId: "p", provider: "x", kind: "preset", presetKey: "short", versionId: null, setBy: null, setAt: "2026-12-08T10:00:00Z", ...over });

describe("link placements and hashtag limits per provider", () => {
  it("offers only placements allowed for the provider (no 'none': off is include=false)", () => {
    expect(linkPlacementsFor("linkedin")).toEqual(["text", "card"]);
    expect(linkPlacementsFor("x")).toEqual(["text", "reply"]);
    expect(linkPlacementsFor("threads")).toEqual(["text", "attachment", "reply"]);
    expect(linkPlacementsFor("instagram")).toEqual(["text", "bio"]);
  });

  it("caps hashtags at 5 on Instagram and 10 elsewhere", () => {
    expect(hashtagMaxFor("instagram")).toBe(5);
    expect(hashtagMaxFor("linkedin")).toBe(10);
  });

  it("Threads has a single topic tag (0 or 1) and labels the reply placement for Threads", () => {
    expect(hashtagMaxFor("threads")).toBe(1);
    const t = defaultDistributionOptions("threads");
    expect(changeOptions("threads", t, { kind: "hashtags", value: 7 }).hashtags.max).toBe(1);
    expect(placementLabel("reply", "threads")).toBe("Javob postida");
    expect(placementLabel("reply")).toBe("Javobda");
  });

  it("labels placements in Uzbek; unknown values pass through", () => {
    expect(placementLabel("card")).toBe("Karta");
    expect(placementLabel("none")).toBe("Havolasiz");
    expect(placementLabel("zzz")).toBe("zzz");
  });
});

describe("changeOptions", () => {
  const ig = defaultDistributionOptions("instagram");
  const x = defaultDistributionOptions("x");

  it("length and image map to options", () => {
    expect(changeOptions("instagram", ig, { kind: "length", value: "l" }).length).toBe("l");
    expect(changeOptions("instagram", ig, { kind: "image", value: "none" }).media).toEqual({ kind: "none", source: "auto" });
    expect(changeOptions("instagram", ig, { kind: "image", value: "og" }).media).toEqual({ kind: "image", source: "og" });
  });

  it("hashtags are clamped to 0..max (Instagram 5)", () => {
    expect(changeOptions("instagram", ig, { kind: "hashtags", value: 9 }).hashtags.max).toBe(5);
    expect(changeOptions("instagram", ig, { kind: "hashtags", value: -2 }).hashtags.max).toBe(0);
    expect(changeOptions("linkedin", defaultDistributionOptions("linkedin"), { kind: "hashtags", value: 7 }).hashtags.max).toBe(7);
  });

  it("turning the link on picks an allowed placement; off sets placement none", () => {
    const on = changeOptions("instagram", ig, { kind: "linkInclude", value: true });
    expect(on.link).toEqual({ include: true, placement: "text" });
    expect(changeOptions("instagram", on, { kind: "linkInclude", value: false }).link).toEqual({ include: false, placement: "none" });
    // joriy joy ruxsat etilgan bo'lsa saqlanadi
    const card = { ...defaultDistributionOptions("linkedin") };
    expect(changeOptions("linkedin", card, { kind: "linkInclude", value: true }).link.placement).toBe("card");
  });

  it("refuses a placement the provider does not allow", () => {
    expect(changeOptions("x", x, { kind: "linkPlacement", value: "card" })).toBe(x);
    expect(changeOptions("linkedin", defaultDistributionOptions("linkedin"), { kind: "linkPlacement", value: "text" }).link).toEqual({ include: true, placement: "text" });
  });

  it("thread is X and Threads only and keeps numbering", () => {
    expect(changeOptions("x", x, { kind: "threadEnabled", value: true }).thread).toEqual({ enabled: true, numbering: false });
    const numbered = changeOptions("x", changeOptions("x", x, { kind: "threadEnabled", value: true }), { kind: "threadNumbering", value: true });
    expect(numbered.thread).toEqual({ enabled: true, numbering: true });
    expect(changeOptions("linkedin", defaultDistributionOptions("linkedin"), { kind: "threadEnabled", value: true }).thread).toBeUndefined();
    expect(changeOptions("instagram", defaultDistributionOptions("instagram"), { kind: "threadNumbering", value: true }).thread).toBeUndefined();
    const t = changeOptions("threads", defaultDistributionOptions("threads"), { kind: "threadEnabled", value: true });
    expect(t.thread).toEqual({ enabled: true, numbering: false });
    expect(changeOptions("threads", t, { kind: "threadNumbering", value: true }).thread).toEqual({ enabled: true, numbering: true });
  });
});

describe("legacy <-> options", () => {
  it("overlays the row's old fields on the provider default", () => {
    const o = optionsFromLegacy("x", null, { imageChoice: "none", linkMode: "article", xThread: true, xThreadNumbering: true });
    expect(o.media.kind).toBe("none");
    expect(o.thread).toEqual({ enabled: true, numbering: true });
    const li = optionsFromLegacy("linkedin", defaultDistributionOptions("linkedin"), { imageChoice: "auto", linkMode: "text", xThread: false, xThreadNumbering: false });
    expect(li.link).toEqual({ include: true, placement: "text" });
  });

  it("derives the old fields from options", () => {
    const o: DistributionOptions = { ...defaultDistributionOptions("x"), media: { kind: "image", source: "cover" }, thread: { enabled: true, numbering: false } };
    expect(legacyFromOptions("x", o)).toMatchObject({ imageChoice: "cover", xThread: true, xThreadNumbering: false });
    expect(legacyFromOptions("linkedin", { ...defaultDistributionOptions("linkedin"), link: { include: false, placement: "none" } }).linkMode).toBe("text");
    expect(legacyFromOptions("linkedin", defaultDistributionOptions("linkedin")).linkMode).toBe("article");
    expect(legacyFromOptions("instagram", defaultDistributionOptions("instagram")).xThread).toBe(false);
  });
});

describe("variantBody / optionsEqual", () => {
  it("sends only presetKey+options when a variant is selected, nothing otherwise", () => {
    const options = defaultDistributionOptions("instagram");
    expect(variantBody(null)).toEqual({});
    expect(variantBody({ presetKey: "short", options })).toEqual({ presetKey: "short", options });
    expect(variantBody({ presetKey: null, options })).toEqual({ options });
    expect("imageChoice" in variantBody({ presetKey: "short", options })).toBe(false);
  });

  it("compares options regardless of key order", () => {
    const a = defaultDistributionOptions("linkedin");
    const b: DistributionOptions = { media: a.media, hashtags: a.hashtags, link: { placement: a.link.placement, include: a.link.include }, length: a.length };
    expect(optionsEqual(a, b)).toBe(true);
    expect(optionsEqual(a, { ...b, length: "l" })).toBe(false);
    expect(optionsEqual(null, undefined)).toBe(true);
    expect(optionsEqual(a, null)).toBe(false);
  });
});

describe("hasUnsavedManualEdits (preset switch confirmation)", () => {
  it("asks when the text differs from the variant text and no version is selected", () => {
    expect(hasUnsavedManualEdits({ text: "men yozdim", defaultText: "variant", versionSelected: false, versionDirty: false })).toBe(true);
    expect(hasUnsavedManualEdits({ text: "variant", defaultText: "variant", versionSelected: false, versionDirty: false })).toBe(false);
    expect(hasUnsavedManualEdits({ text: "  ", defaultText: "variant", versionSelected: false, versionDirty: false })).toBe(false);
    expect(hasUnsavedManualEdits({ text: "", defaultText: "", versionSelected: false, versionDirty: false })).toBe(false);
  });

  it("with a named version selected only an unsaved change counts (saved text is not lost)", () => {
    expect(hasUnsavedManualEdits({ text: "x", defaultText: "y", versionSelected: true, versionDirty: false })).toBe(false);
    expect(hasUnsavedManualEdits({ text: "x", defaultText: "y", versionSelected: true, versionDirty: true })).toBe(true);
  });
});

describe("preset cards", () => {
  it("shows N/limit, link and hashtag count", () => {
    const v = presetCardView(preset({ length: 280, limit: 280, linkPlacement: "text", hashtagCount: 2 }));
    expect(v.counter).toBe("280/280");
    expect(v.linkLabel).toBe("Havola: Matnda");
    expect(v.hashtagLabel).toBe("2 ta hashtag");
    expect(v.tone).toBe("ok");
    expect(presetCardView(preset({ linkPlacement: "none", hashtagCount: 0 }))).toMatchObject({ linkLabel: "Havolasiz", hashtagLabel: "Hashtagsiz" });
  });

  it("error beats warn; over-limit is flagged", () => {
    expect(presetCardView(preset({ errorCount: 1, warnCount: 2 })).tone).toBe("error");
    expect(presetCardView(preset({ warnCount: 1 })).tone).toBe("warn");
    expect(presetCardView(preset({ length: 3000, limit: 2200 })).over).toBe(true);
    expect(presetCardView(preset({ limit: null })).counter).toBe("120");
  });
});

describe("choice helpers", () => {
  it("matches the chosen preset or version", () => {
    expect(isChosenPreset(choice(), "short")).toBe(true);
    expect(isChosenPreset(choice(), "other")).toBe(false);
    expect(isChosenPreset(null, "short")).toBe(false);
    const vc = choice({ kind: "version", presetKey: null, versionId: "v1" });
    expect(isChosenVersion(vc, "v1")).toBe(true);
    expect(isChosenVersion(vc, null)).toBe(false);
    expect(isChosenPreset(vc, "short")).toBe(false);
  });

  it("labels the action and builds the custom version name within 80 chars", () => {
    expect(choiceActionLabel(false)).toBe("Asosiy qilish");
    expect(choiceActionLabel(true)).toBe("Asosiylikni olib tashlash");
    expect(customVersionName("Qisqa")).toBe("Qisqa (custom)");
    expect(customVersionName("x".repeat(200))).toHaveLength(80);
  });
});

describe("version dirty check with options", () => {
  const ver = (over: Partial<DistributionVersionDto> = {}): DistributionVersionDto => ({
    id: "v", postId: "p", provider: "instagram", name: "n", text: "t", imageChoice: "auto", linkMode: null, options: defaultDistributionOptions("instagram"), basePreset: "short", isPrimary: false,
    createdBy: null, createdVia: "web", createdAt: "2026-12-08T10:00:00Z", updatedAt: "2026-12-08T10:00:00Z", ...over,
  });

  it("compares options when the editor has them", () => {
    const o = defaultDistributionOptions("instagram");
    expect(isVersionDirty(ver(), { text: "t", imageChoice: "auto", linkMode: null, options: o })).toBe(false);
    expect(isVersionDirty(ver(), { text: "t", imageChoice: "auto", linkMode: null, options: { ...o, length: "l" } })).toBe(true);
    expect(isVersionDirty(ver({ options: null }), { text: "t", imageChoice: "auto", linkMode: null, options: o })).toBe(true);
    expect(isVersionDirty(ver(), { text: "u", imageChoice: "auto", linkMode: null, options: o })).toBe(true);
  });

  it("falls back to the old fields without options", () => {
    expect(isVersionDirty(ver({ options: null }), { text: "t", imageChoice: "auto", linkMode: null })).toBe(false);
    expect(isVersionDirty(ver({ options: null }), { text: "t", imageChoice: "og", linkMode: null })).toBe(true);
  });
});

describe("Instagram media options", () => {
  const ig = defaultDistributionOptions("instagram");
  const avail = Array.from({ length: 12 }, (_, i) => ({ url: `https://x.uz/${i}.jpg`, kind: i === 0 ? ("cover" as const) : ("content" as const), alt: null }));

  it("switching to carousel preselects the first 10 images (cover kind kept), video drops items", () => {
    const c = changeOptions("instagram", ig, { kind: "mediaKind", value: "images", available: avail });
    expect(c.media).toMatchObject({ kind: "images", layout: "carousel" });
    expect(c.media.items).toHaveLength(10);
    expect(c.media.items?.[0]).toEqual({ url: avail[0]!.url, kind: "cover" });
    const v = changeOptions("instagram", c, { kind: "mediaKind", value: "video" });
    expect(v.media).toEqual({ kind: "video", source: "auto", layout: "single" });
    expect(changeOptions("instagram", v, { kind: "mediaKind", value: "none" }).media).toEqual({ kind: "none", source: "auto" });
    expect(changeOptions("instagram", v, { kind: "mediaKind", value: "image" }).media).toEqual({ kind: "image", source: "auto" });
  });

  it("carousel without 2 available images has no items yet; other providers ignore media kinds", () => {
    expect(changeOptions("instagram", ig, { kind: "mediaKind", value: "images", available: avail.slice(0, 1) }).media.items).toBeUndefined();
    expect(changeOptions("linkedin", defaultDistributionOptions("linkedin"), { kind: "mediaKind", value: "video" }).media.kind).toBe("image");
  });

  it("mediaImages keeps order, drops duplicates and caps at 10", () => {
    const c = changeOptions("instagram", ig, { kind: "mediaKind", value: "images", available: avail.slice(0, 2) });
    const out = changeOptions("instagram", c, carouselChangeFor([...avail.map((a) => a.url), avail[0]!.url], avail));
    expect(out.media.items).toHaveLength(10);
    expect(out.media.items?.map((i) => i.url)).toEqual(avail.slice(0, 10).map((a) => a.url));
    expect(changeOptions("instagram", ig, carouselChangeFor([avail[1]!.url], avail))).toBe(ig);
  });

  it("carouselSelection falls back to the automatic first 10", () => {
    const c = changeOptions("instagram", ig, { kind: "mediaKind", value: "images" });
    const m: DistributionMediaPreview = { kind: "images", layout: "carousel", items: [], available: avail, video: null };
    expect(carouselSelection(c, { ...m, items: [] })).toHaveLength(10);
    expect(carouselSelection(ig, m)).toEqual([]);
  });

  it("mediaKindChoices disables carousel (<2 images) and Reel (no video) with reasons", () => {
    const base: DistributionMediaPreview = { kind: "image", layout: "single", items: [], available: avail.slice(0, 1), video: null };
    const ch = mediaKindChoices("instagram", base);
    expect(ch.map((c) => c.disabled)).toEqual([false, false, true, true]);
    expect(ch[3]!.reason).toMatch(/video/);
    expect(mediaKindChoices("instagram", { ...base, available: avail, video: { url: "u", posterUrl: null, width: 1080, height: 1920, seconds: 5, sizeBytes: null } }).every((c) => !c.disabled)).toBe(true);
  });

  it("Threads: video is labelled 'Video', carousel uses Threads bounds, chain/media change works", () => {
    const th = defaultDistributionOptions("threads");
    const base: DistributionMediaPreview = { kind: "image", layout: "single", items: [], available: avail, video: { url: "u", posterUrl: null, width: 1080, height: 1920, seconds: 5, sizeBytes: null } };
    expect(mediaKindChoices("threads", base).map((c) => c.label)).toEqual(["Hech narsa", "Rasm", "Rasmlar (karusel)", "Video"]);
    expect(mediaKindChoices("instagram", base)[3]!.label).toBe("Video (Reel)");
    expect(mediaKindChoices("threads", { ...base, available: avail.slice(0, 1) })[2]!.reason).toMatch(/kamida 2/);
    const c = changeOptions("threads", th, { kind: "mediaKind", value: "images", available: avail });
    expect(c.media).toMatchObject({ kind: "images", layout: "carousel" });
    expect(c.media.items).toHaveLength(10);
    expect(changeOptions("threads", c, { kind: "mediaKind", value: "video" }).media).toEqual({ kind: "video", source: "auto", layout: "single" });
    expect(carouselSelection(changeOptions("threads", th, { kind: "mediaKind", value: "images" }), { ...base, kind: "images" }, "threads")).toHaveLength(10);
    expect(reelAspectNotice({ url: "u", posterUrl: null, width: 1920, height: 1080, seconds: 5, sizeBytes: null }, "threads")).toBeNull();
    expect(supportsMultiMedia("threads")).toBe(true);
    expect(supportsMultiMedia("instagram")).toBe(true);
  });

  it("X: images 2-4 (auto picks at most 4), plain 'Video' label, no 9:16 notice, reply label, min 2 reason", () => {
    const x = defaultDistributionOptions("x");
    const base: DistributionMediaPreview = { kind: "image", layout: "single", items: [], available: avail, video: { url: "u", posterUrl: null, width: 1920, height: 1080, seconds: 5, sizeBytes: null } };
    expect(supportsMultiMedia("x")).toBe(true);
    expect(mediaKindChoices("x", base).map((c) => c.label)).toEqual(["Hech narsa", "Rasm", "Rasmlar (2–4)", "Video"]);
    expect(mediaKindChoices("x", { ...base, available: avail.slice(0, 1) })[2]!.reason).toMatch(/kamida 2/);
    const c = changeOptions("x", x, { kind: "mediaKind", value: "images", available: avail });
    expect(c.media).toMatchObject({ kind: "images", layout: "carousel" });
    expect(c.media.items).toHaveLength(4);
    expect(changeOptions("x", c, { kind: "mediaImages", value: avail.slice(0, 7).map((i) => ({ url: i.url, kind: "content" as const })) }).media.items).toHaveLength(4);
    expect(carouselSelection(changeOptions("x", x, { kind: "mediaKind", value: "images" }), { ...base, kind: "images" }, "x")).toHaveLength(4);
    expect(changeOptions("x", c, { kind: "mediaKind", value: "video" }).media).toEqual({ kind: "video", source: "auto", layout: "single" });
    expect(reelAspectNotice(base.video!, "x")).toBeNull();
    expect(placementLabel("reply", "x")).toBe("Javob tvitida");
    expect(changeOptions("x", x, { kind: "linkPlacement", value: "reply" }).link).toEqual({ include: true, placement: "reply" });
    expect(changeOptions("x", x, { kind: "linkPlacement", value: "card" })).toBe(x);
  });

  it("reel video line and 16:9 notice", () => {
    expect(reelVideoLine({ url: "u", posterUrl: null, width: 1080, height: 1920, seconds: 75, sizeBytes: null })).toBe("1:15 · 1080×1920 (9:16)");
    expect(reelAspectNotice({ url: "u", posterUrl: null, width: 1920, height: 1080, seconds: 5, sizeBytes: null })).toMatch(/16:9/);
    expect(reelAspectNotice({ url: "u", posterUrl: null, width: 1080, height: 1920, seconds: 5, sizeBytes: null })).toBeNull();
  });

  it("legacy state keeps a carousel/video from the base options", () => {
    const base = changeOptions("instagram", ig, { kind: "mediaKind", value: "video" });
    expect(optionsFromLegacy("instagram", base, { imageChoice: "auto", linkMode: "text", xThread: false, xThreadNumbering: false }).media.kind).toBe("video");
  });
});
