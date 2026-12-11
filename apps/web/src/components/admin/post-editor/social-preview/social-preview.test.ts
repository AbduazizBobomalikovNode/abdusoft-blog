import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MessageCircle, Repeat2 } from "lucide-react";
import { ActionRow } from "./parts";
import { splitXThread, type DistributionMediaPreview } from "@blog/shared";
import { SocialPreview, type SocialPreviewModel } from ".";
import { instagramMediaView, instagramPreviewAspect } from "./instagram-preview-card";
import { threadsMediaView, threadsPostsOf } from "./threads-preview-card";

const base: SocialPreviewModel = {
  provider: "linkedin",
  text: "Yangi maqola https://abdusoft.uz/blog/x #nextjs @abdusoft",
  limit: 3000,
  authorName: "Abduaziz",
  authorHandle: "@abdusoft",
  postUrl: "https://abdusoft.uz/blog/x",
  postTitle: "Maqola sarlavhasi",
  imageUrl: "https://abdusoft.uz/cover.jpg",
  linkMode: "article",
};
const render = (over: Partial<SocialPreviewModel>) => renderToStaticMarkup(createElement(SocialPreview, { model: { ...base, ...over } }));
const long = "Birinchi qator uzun matn. ".repeat(20);

describe("SocialPreview", () => {
  it("LinkedIn article mode shows the link card with title and domain", () => {
    const html = render({});
    expect(html).toContain("social-preview-linkedin");
    expect(html).toContain("social-link-card");
    expect(html).toContain("Maqola sarlavhasi");
    expect(html).toContain("abdusoft.uz");
    expect(html).toContain("#nextjs");
  });

  it("LinkedIn text mode has no link card but still shows the image", () => {
    const html = render({ linkMode: "text" });
    expect(html).not.toContain("social-link-card");
    expect(html).toContain("cover.jpg");
  });

  it("LinkedIn collapses long text with a see-more control", () => {
    const html = render({ text: long });
    expect(html).toContain("social-see-more");
    expect(html).toContain("ko&#x27;proq");
  });

  it("X shows the image, or a link card without one", () => {
    expect(render({ provider: "x", limit: 280 })).toContain("social-x-image");
    const noImage = render({ provider: "x", limit: 280, imageUrl: null });
    expect(noImage).not.toContain("social-x-image");
    expect(noImage).toContain("social-link-card");
  });

  it("X marks overflow and shows the notice", () => {
    const html = render({ provider: "x", limit: 20, text: "a".repeat(30) });
    expect(html).toContain("data-over");
    expect(html).toContain("social-over-notice");
    expect(html).toContain("10 birlik");
  });

  it("Threads renders full text (no see-more) and falls back to a link card", () => {
    const html = render({ provider: "threads", limit: 500, text: long, imageUrl: null });
    expect(html).toContain("social-preview-threads");
    expect(html).not.toContain("social-see-more");
    expect(html).toContain("social-link-card");
  });

  it("Instagram keeps urls as plain text, collapses captions and warns without an image", () => {
    const html = render({ provider: "instagram", limit: 2200, imageUrl: null, text: `${long} https://abdusoft.uz/x #tag` });
    expect(html).toContain("social-ig-no-image");
    expect(html).toContain("social-see-more");
    const short = render({ provider: "instagram", limit: 2200, text: "qarang https://abdusoft.uz/x #tag" });
    expect(short).not.toContain("text-sky-600 dark:text-sky-400\">https://");
    expect(short).toContain("#tag");
    expect(short).not.toContain("social-ig-no-image");
  });

  it("Instagram preview keeps the real aspect ratio clamped to 4:5..1.91:1 (no square crop)", () => {
    expect(instagramPreviewAspect(1280, 720)).toBeCloseTo(1.78, 2);
    expect(instagramPreviewAspect(1000, 1000)).toBe(1);
    expect(instagramPreviewAspect(2000, 1000)).toBe(1.91);
    expect(instagramPreviewAspect(500, 1000)).toBe(4 / 5);
    expect(instagramPreviewAspect(0, 0)).toBe(1.91);
    const html = render({ provider: "instagram", limit: 2200, text: "qarang #tag" });
    expect(html).toContain("social-ig-image");
    expect(html).not.toContain("aspect-square");
    expect(html).not.toContain("aspect-[4/5]");
  });

  it("GitHub renders the markdown list", () => {
    const html = render({ provider: "github", limit: null, text: "- [Birinchi](https://abdusoft.uz/a) — 2026-11-01\n- [Ikkinchi](https://abdusoft.uz/b)" });
    expect(html).toContain("social-github-list");
    expect(html).toContain("Birinchi");
    expect(html).toContain("README.md");
    expect(html).not.toContain("BLOG-POSTS:START");
  });

  it("shows an empty-text placeholder", () => {
    expect(render({ text: "" })).toContain("Matn bo&#x27;sh");
  });

  it("X thread renders stacked tweets with connectors and per-part weights; no single-tweet over notice", () => {
    const thread = splitXThread("Birinchi tvit\n---\nIkkinchi tvit\n---\nUchinchi", { numbering: true });
    const html = render({ provider: "x", text: "Birinchi tvit\n---\nIkkinchi tvit\n---\nUchinchi", limit: 280, thread });
    expect(html).toContain("social-x-thread");
    expect(html.match(/social-x-thread-part/g)).toHaveLength(3);
    expect(html.match(/social-x-thread-connector/g)).toHaveLength(2);
    expect(html).toContain("Birinchi tvit 1/3");
    expect(html).toContain("3/3 · ");
    expect(html).not.toContain("social-over-notice");
    // rasm faqat birinchi tvitda
    expect(html.match(/social-x-image/g)).toHaveLength(1);
  });

  it("X without thread keeps the single-tweet card", () => {
    const html = render({ provider: "x", text: "Oddiy", limit: 280, thread: null });
    expect(html).not.toContain("social-x-thread");
    expect(html).toContain("social-preview-x");
  });
});

describe("ActionRow keys", () => {
  it("does not emit duplicate-key warnings when several actions have empty labels", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderToStaticMarkup(createElement(ActionRow, { items: [{ icon: MessageCircle, label: "" }, { icon: Repeat2, label: "" }, { icon: MessageCircle, label: "" }] }));
    const duplicate = spy.mock.calls.some((call) => String(call[0]).includes("same key"));
    spy.mockRestore();
    expect(duplicate).toBe(false);
  });
});

describe("Instagram carousel and Reel preview", () => {
  const item = (n: number, w: number | null = 1000, h: number | null = 1000, error: string | null = null) => ({ url: `https://x.uz/${n}.jpg`, kind: "content" as const, width: w, height: h, sizeBytes: 1, error });
  const carousel: DistributionMediaPreview = { kind: "images", layout: "carousel", items: [item(1, 1080, 1350), item(2, 1080, 1350), item(3, 1080, 1350)], available: [], video: null };
  const reel = (w: number, h: number): DistributionMediaPreview => ({ kind: "video", layout: "single", items: [{ url: "https://x.uz/poster.jpg", kind: "cover" as const, width: w, height: h, sizeBytes: 1, error: null }], available: [], video: { url: "v", posterUrl: null, width: w, height: h, seconds: 42, sizeBytes: null } });

  it("model: carousel uses the first item's real clamped aspect and counts items", () => {
    expect(instagramMediaView(carousel)).toMatchObject({ mode: "carousel", firstUrl: "https://x.uz/1.jpg", aspect: 4 / 5, count: 3 });
    expect(instagramMediaView({ ...carousel, items: [item(1, 3000, 1000), item(2, 3000, 1000)] })).toMatchObject({ aspect: 1.91 });
    expect(instagramMediaView({ ...carousel, items: [item(1, null, null), item(2)] })).toMatchObject({ aspect: null });
  });

  it("model: reel takes the poster and flags a landscape video as letterboxed; empty or none falls back to single", () => {
    expect(instagramMediaView(reel(1920, 1080))).toMatchObject({ mode: "reel", posterUrl: "https://x.uz/poster.jpg", letterboxed: true, seconds: 42 });
    expect(instagramMediaView(reel(1080, 1920))).toMatchObject({ letterboxed: false });
    expect(instagramMediaView(null)).toEqual({ mode: "single" });
    expect(instagramMediaView({ ...carousel, kind: "image", layout: "single" })).toEqual({ mode: "single" });
    expect(instagramMediaView({ ...carousel, items: [item(1, null, null, "yuklanmadi")] })).toEqual({ mode: "single" });
  });

  it("card renders carousel dots and count, and a 9:16 Reel frame with the poster", () => {
    const c = render({ provider: "instagram", limit: 2200, imageUrl: null, media: carousel });
    expect(c).toContain("social-ig-carousel");
    expect(c).toContain("1/3");
    expect(c).not.toContain("social-ig-no-image");
    expect(c).toContain("aspect-ratio:0.8");
    const r = render({ provider: "instagram", limit: 2200, imageUrl: null, media: reel(1920, 1080) });
    expect(r).toContain("social-ig-reel");
    expect(r).toContain("poster.jpg");
    expect(r).toContain("9 / 16");
    expect(r).toContain("data-letterboxed");
    expect(r).toContain("Reel · 0:42");
  });
});

describe("Threads carousel, video and chain preview", () => {
  const item = (n: number, w: number | null = 1000, h: number | null = 1000, error: string | null = null) => ({ url: `https://x.uz/${n}.jpg`, kind: "content" as const, width: w, height: h, sizeBytes: 1, error });
  const carousel: DistributionMediaPreview = { kind: "images", layout: "carousel", items: [item(1, 1600, 900), item(2, 800, 1200), item(3, null, null)], available: [], video: null };
  const video = (w: number, h: number): DistributionMediaPreview => ({ kind: "video", layout: "single", items: [], available: [], video: { url: "v", posterUrl: "https://x.uz/p.jpg", width: w, height: h, seconds: 75, sizeBytes: null } });
  const th = { provider: "threads", limit: 500, imageUrl: null } as const;

  it("model: carousel keeps each item's own aspect (no crop); video takes its own aspect and the poster", () => {
    const v = threadsMediaView(carousel);
    expect(v).toMatchObject({ mode: "carousel" });
    expect(v.mode === "carousel" && v.items.map((i) => i.aspect)).toEqual([1600 / 900, 800 / 1200, null]);
    expect(threadsMediaView(video(1080, 1920))).toMatchObject({ mode: "video", posterUrl: "https://x.uz/p.jpg", aspect: 1080 / 1920, seconds: 75 });
    expect(threadsMediaView(null)).toEqual({ mode: "single" });
    expect(threadsMediaView({ ...carousel, items: [item(1, null, null, "yuklanmadi")] })).toEqual({ mode: "single" });
  });

  it("card renders a horizontal carousel strip with every image", () => {
    const html = render({ ...th, media: carousel });
    expect(html).toContain("social-threads-carousel");
    expect(html.match(/social-threads-carousel-item/g)).toHaveLength(3);
    expect(html).toContain("aspect-ratio:1.77");
    expect(html).toContain("3 ta rasm");
    expect(html).not.toContain("social-link-card");
  });

  it("card renders the video frame with poster, own aspect and duration; placeholder without poster", () => {
    const html = render({ ...th, media: video(1920, 1080) });
    expect(html).toContain("social-threads-video");
    expect(html).toContain("p.jpg");
    expect(html).toContain("aspect-ratio:1.77");
    expect(html).toContain("Video · 1:15");
    const noPoster = render({ ...th, media: { ...video(1080, 1920), video: { url: "v", posterUrl: null, width: 1080, height: 1920, seconds: 5, sizeBytes: null } } });
    expect(noPoster).toContain("Muqova yo");
  });

  it("chain renders a vertical list; media and topic tag only on the first post, link card on the reply part", () => {
    const threadsParts = [
      { text: "Birinchi post", units: 13, over: false, linkAttachment: null },
      { text: "Ikkinchi post", units: 13, over: false, linkAttachment: null },
      { text: "To'liq maqola:", units: 14, over: false, linkAttachment: "https://abdusoft.uz/blog/x" },
    ];
    const html = render({ ...th, text: "Birinchi post", threadsParts, topicTag: "nextjs", media: carousel });
    expect(html).toContain("Threads zanjiri");
    expect(html.match(/social-threads-chain-part/g)).toHaveLength(3);
    expect(html.match(/social-threads-topic-tag/g)).toHaveLength(1);
    expect(html.match(/social-threads-carousel"/g)).toHaveLength(1);
    expect(html.match(/social-link-card/g)).toHaveLength(1);
    expect(html).toContain("3/3 · 14/500");
    expect(html).toContain("nextjs");
  });

  it("a single post with a link attachment shows the link card; with media and no attachment it does not", () => {
    const attach = render({ ...th, threadsParts: [{ text: "Matn", units: 4, over: false, linkAttachment: "https://abdusoft.uz/blog/x" }], imageUrl: "https://x.uz/c.jpg" });
    expect(attach).toContain("social-link-card");
    expect(attach).toContain("c.jpg");
    expect(render({ ...th, media: carousel })).not.toContain("social-link-card");
  });

  it("topic tag chip on a single post; chain posts are not 'over' flagged by the single-text notice", () => {
    expect(render({ ...th, topicTag: "ai" })).toContain("social-threads-topic-tag");
    expect(threadsPostsOf({ ...base, ...th, threadsParts: [] })).toMatchObject({ chain: false });
  });
});

describe("X images, video and link reply preview", () => {
  const item = (n: number) => ({ url: `https://x.uz/${n}.jpg`, kind: "content" as const, width: 1000, height: 800, sizeBytes: 1, error: null });
  const images = (n: number): DistributionMediaPreview => ({ kind: "images", layout: "carousel", items: Array.from({ length: n }, (_, i) => item(i + 1)), available: [], video: null });
  const video: DistributionMediaPreview = { kind: "video", layout: "single", items: [], available: [], video: { url: "v", posterUrl: "https://x.uz/p.jpg", width: 1920, height: 1080, seconds: 75, sizeBytes: null } };
  const x = { provider: "x", limit: 280, imageUrl: null } as const;

  it("renders a 2-4 image grid on the first tweet, a video poster with the duration, or the single image", () => {
    const four = render({ ...x, media: images(4) });
    expect(four).toContain("social-x-images");
    expect(four.match(/social-x-images-item/g)).toHaveLength(4);
    expect(render({ ...x, media: images(2) }).match(/social-x-images-item/g)).toHaveLength(2);
    const vid = render({ ...x, media: video });
    expect(vid).toContain("social-x-video");
    expect(vid).toContain("Video · 1:15");
    expect(render({ ...x, imageUrl: "https://x.uz/c.jpg" })).toContain("social-x-image");
  });

  it("media goes on the first tweet of a thread only; link reply tweet is drawn after the main post/thread", () => {
    const thread = { parts: [{ text: "Bir", weight: 3, over: false }, { text: "Ikki", weight: 4, over: false }], count: 2, numbered: false, tooMany: false, maxParts: 15 } as unknown as SocialPreviewModel["thread"];
    const html = render({ ...x, media: images(3), thread, xLinkReply: "To'liq maqola: https://blog.example.test/a" });
    expect(html.match(/social-x-images"/g)).toHaveLength(1);
    expect(html).toContain("social-x-link-reply");
    expect(html).toContain("To&#x27;liq maqola: https://blog.example.test/a");
    expect(render({ ...x, media: images(2) })).not.toContain("social-x-link-reply");
    const single = render({ ...x, xLinkReply: "To'liq maqola: https://blog.example.test/a" });
    expect(single).toContain("social-x-link-reply");
  });
});
