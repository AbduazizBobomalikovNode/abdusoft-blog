import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChannelPostImageOption } from "@blog/shared";
import { describe, expect, it } from "vitest";
import { ImageOrderPicker, moveImageUrl, toggleImageUrl } from "./image-order-picker";

const img = (n: number, kind: ChannelPostImageOption["kind"] = "content"): ChannelPostImageOption => ({ url: `https://x.uz/${n}.jpg`, kind, alt: null });
const u = (n: number) => `https://x.uz/${n}.jpg`;

describe("toggleImageUrl", () => {
  it("adds in selection order and removes keeping the rest in order", () => {
    expect(toggleImageUrl([u(1)], u(3), 10)).toEqual([u(1), u(3)]);
    expect(toggleImageUrl([u(1), u(2), u(3)], u(2), 10)).toEqual([u(1), u(3)]);
  });
  it("does not exceed the cap but still allows removing at the cap", () => {
    expect(toggleImageUrl([u(1), u(2)], u(3), 2)).toEqual([u(1), u(2)]);
    expect(toggleImageUrl([u(1), u(2)], u(2), 2)).toEqual([u(1)]);
  });
});

describe("moveImageUrl", () => {
  it("swaps neighbours and ignores moves past the ends", () => {
    expect(moveImageUrl([u(1), u(2), u(3)], 1, -1)).toEqual([u(2), u(1), u(3)]);
    expect(moveImageUrl([u(1), u(2), u(3)], 1, 1)).toEqual([u(1), u(3), u(2)]);
    expect(moveImageUrl([u(1), u(2)], 0, -1)).toEqual([u(1), u(2)]);
    expect(moveImageUrl([u(1), u(2)], 1, 1)).toEqual([u(1), u(2)]);
  });
});

describe("ImageOrderPicker", () => {
  const render = (selected: string[], over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(ImageOrderPicker, { available: [img(1, "cover"), img(2), img(3)], selected, max: 2, min: 2, onChange: () => undefined, ...over }));

  it("shows count against the cap, order numbers and the cover marker", () => {
    const html = render([u(1), u(2)]);
    expect(html).toContain("2 / 2");
    expect(html).toContain("1. 1.jpg (kover)");
    expect(html).toContain("2. 2.jpg");
  });
  it("warns below the minimum and disables adding at the cap", () => {
    expect(render([u(1)])).toContain("Kamida 2 ta rasm tanlang");
    const full = render([u(1), u(2)]);
    expect(full).not.toContain("Kamida 2");
    expect(full).toMatch(/disabled[^>]*aria-label="3\.jpg ni qo&#x27;shish"|aria-label="3\.jpg ni qo&#x27;shish"[^>]*disabled/);
  });
  it("keeps the Telegram single-image wording when min is 1", () => {
    expect(render([], { min: 1, max: 10 })).toContain("Rasmli rejim uchun kamida bitta rasm tanlang");
  });
});
