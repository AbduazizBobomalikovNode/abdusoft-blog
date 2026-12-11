import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultDistributionOptions, type DistributionMediaPreview, type DistributionOptions } from "@blog/shared";
import { describe, expect, it } from "vitest";
import { OptionsFields } from "./options-fields";

const props = { provider: "instagram" as const, options: defaultDistributionOptions("instagram"), imageSupported: true, disabled: false, threadFrozen: false, threadMaxParts: 15, onChange: () => undefined };

describe("OptionsFields", () => {
  it("shows length and hashtag controls for a variant", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, props));
    expect(html).toContain("dist-opt-length");
    expect(html).toContain("dist-opt-hashtags");
    expect(html).not.toContain("dist-opt-legacy-note");
  });

  it("legacy ('Standart') state does not claim a length or hashtag count the template was not built with", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...props, legacy: true }));
    expect(html).not.toContain("dist-opt-length");
    expect(html).not.toContain("dist-opt-hashtags");
    expect(html).toContain("dist-opt-legacy-note");
    expect(html).toContain("dist-opt-image");
  });

  const imgs = [1, 2, 3].map((n) => ({ url: `https://x.uz/${n}.jpg`, kind: n === 1 ? ("cover" as const) : ("content" as const), alt: null }));
  const media = (over: Partial<DistributionMediaPreview> = {}): DistributionMediaPreview => ({ kind: "image", layout: "single", items: [], available: imgs, video: null, ...over });
  const video = { url: "https://x.uz/v.mp4", posterUrl: null, width: 1920, height: 1080, seconds: 42, sizeBytes: 12 * 1024 * 1024 };
  const withMedia = (m: DistributionOptions["media"]): DistributionOptions => ({ ...props.options, media: m });

  it("Instagram media selector offers four kinds; carousel and Reel are disabled with a reason", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...props, media: media({ available: [imgs[0]!] }) }));
    expect(html).toContain("dist-opt-media");
    for (const l of ["Hech narsa", "Rasm", "Rasmlar (karusel)", "Video (Reel)"]) expect(html).toContain(l);
    expect(html).toContain("Postda kamida 2 ta rasm kerak");
    expect(html).toContain("Postda asosiy video yo");
  });

  it("other providers have no media selector", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...props, provider: "linkedin", options: defaultDistributionOptions("linkedin"), media: media() }));
    expect(html).not.toContain("dist-opt-media");
  });

  it("carousel shows the picker (cap 10, min 2) fed by available images; the single-image select is hidden", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...props, media: media(), options: withMedia({ kind: "images", source: "auto", layout: "carousel", items: [{ url: imgs[1]!.url, kind: "content" }] }) }));
    expect(html).toContain("dist-opt-carousel");
    expect(html).toContain("1 / 10");
    expect(html).toContain("Karusel uchun kamida 2 ta rasm tanlang");
    expect(html).not.toContain("dist-opt-image");
  });

  it("carousel without explicit items shows the automatic first-10 selection", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...props, media: media(), options: withMedia({ kind: "images", source: "auto", layout: "carousel" }) }));
    expect(html).toContain("3 / 10");
  });

  it("Reel shows duration, size and aspect, with the 16:9 note", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...props, media: media({ video }), options: withMedia({ kind: "video", source: "auto", layout: "single" }) }));
    expect(html).toContain("0:42 · 12.0 MB · 1920×1080 (16:9)");
    expect(html).toContain("dist-opt-reel-aspect");
    expect(html).not.toContain("dist-opt-image");
  });

  it("Reel without a main video explains why it cannot be sent", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...props, media: media(), options: withMedia({ kind: "video", source: "auto", layout: "single" }) }));
    expect(html).toContain("dist-opt-reel-missing");
  });

  const tOpts = (o: Partial<DistributionOptions> = {}): DistributionOptions => ({ ...defaultDistributionOptions("threads"), ...o });
  const tProps = { ...props, provider: "threads" as const, options: tOpts() };

  it("Threads: 'Mavzu tegi' toggle instead of the hashtag slider; media selector labels video 'Video'", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...tProps, media: media({ video }) }));
    expect(html).toContain("dist-opt-topic-tag-toggle");
    expect(html).toContain("Mavzu tegi");
    expect(html).toContain("birinchi tegi");
    expect(html).not.toContain("dist-opt-hashtags");
    expect(html).toContain("dist-opt-media");
    expect(html).toContain(">Video<");
    expect(html).not.toContain("Video (Reel)");
  });

  it("Threads: chain toggle uses 'post' wording; numbering appears when enabled; X keeps 'tvit'", () => {
    const off = renderToStaticMarkup(createElement(OptionsFields, { ...tProps, threadMaxParts: 10 }));
    expect(off).toContain("dist-threads-chain-toggle");
    expect(off).toContain("javob postlariga");
    expect(off).toContain("ko&#x27;pi bilan 10 ta");
    expect(off).not.toContain("dist-threads-chain-numbering");
    const on = renderToStaticMarkup(createElement(OptionsFields, { ...tProps, options: tOpts({ thread: { enabled: true, numbering: false } }) }));
    expect(on).toContain("dist-threads-chain-numbering");
    expect(on).toContain("har bir post oxiriga");
    const x = renderToStaticMarkup(createElement(OptionsFields, { ...props, provider: "x", options: { ...defaultDistributionOptions("x"), thread: { enabled: true, numbering: false } } }));
    expect(x).toContain("dist-x-thread-toggle");
    expect(x).toContain("javob tvitlariga");
    expect(x).toContain("har bir tvit oxiriga");
  });

  it("Threads: reply placement is labelled 'Javob postida' and explained", () => {
    const html = renderToStaticMarkup(createElement(OptionsFields, { ...tProps, options: tOpts({ link: { include: true, placement: "reply" } }) }));
    expect(html).toContain("Javob postida");
    expect(html).toContain("dist-opt-reply-note");
  });

  it("Threads carousel uses Threads bounds (picker min 2) and the video note says it is not cropped", () => {
    const c = renderToStaticMarkup(createElement(OptionsFields, { ...tProps, media: media(), options: tOpts({ media: { kind: "images", source: "auto", layout: "carousel", items: [{ url: imgs[1]!.url, kind: "content" }] } }) }));
    expect(c).toContain("dist-opt-carousel");
    expect(c).toContain("Karusel uchun kamida 2 ta rasm tanlang");
    const v = renderToStaticMarkup(createElement(OptionsFields, { ...tProps, media: media({ video }), options: tOpts({ media: { kind: "video", source: "auto", layout: "single" } }) }));
    expect(v).toContain("0:42");
    expect(v).not.toContain("dist-opt-reel-aspect");
    expect(v).toContain("kesilmaydi");
  });
});
