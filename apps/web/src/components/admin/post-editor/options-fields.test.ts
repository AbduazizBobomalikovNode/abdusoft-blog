import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultDistributionOptions } from "@blog/shared";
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
});
