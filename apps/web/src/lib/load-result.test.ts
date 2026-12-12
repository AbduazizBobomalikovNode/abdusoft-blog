import { describe, expect, it } from "vitest";
import { hasSettingsFailure, isLoadFailure, settingsLoadFailures } from "./load-result";

describe("isLoadFailure", () => {
  it("null xato, bo'sh massiv xato emas", () => {
    expect(isLoadFailure(null)).toBe(true);
    expect(isLoadFailure([])).toBe(false);
  });
});

describe("settingsLoadFailures", () => {
  it("bayroq o'chiq bo'lsa tarqatish null bo'lishi xato emas", () => {
    const f = settingsLoadFailures({ site: {}, integrations: {}, distribution: null, distributionEnabled: false });
    expect(hasSettingsFailure(f)).toBe(false);
  });
  it("bayroq yoniq va null — xato", () => {
    const f = settingsLoadFailures({ site: {}, integrations: null, distribution: null, distributionEnabled: true });
    expect(f).toEqual({ site: false, integrations: true, distribution: true });
    expect(hasSettingsFailure(f)).toBe(true);
  });
});
