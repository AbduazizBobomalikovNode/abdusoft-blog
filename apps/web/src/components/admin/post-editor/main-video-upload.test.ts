import { describe, expect, it } from "vitest";
import { MAIN_VIDEO_MAX_BYTES, validateVideoFile } from "./main-video-upload";

describe("validateVideoFile", () => {
  it("accepts an MP4 within the limit (by type or by .mp4 extension when the type is empty)", () => {
    expect(validateVideoFile({ name: "a.mp4", type: "video/mp4", size: 1000 })).toBeNull();
    expect(validateVideoFile({ name: "A.MP4", type: "", size: 1000 })).toBeNull();
    expect(validateVideoFile({ name: "a.mp4", type: "video/mp4", size: MAIN_VIDEO_MAX_BYTES })).toBeNull();
  });

  it("refuses other types, empty and oversized files", () => {
    expect(validateVideoFile({ name: "a.mov", type: "video/quicktime", size: 1000 })).toMatch(/MP4/);
    expect(validateVideoFile({ name: "a.webm", type: "video/webm", size: 1000 })).toMatch(/MP4/);
    expect(validateVideoFile({ name: "a.mp4", type: "video/mp4", size: 0 })).toMatch(/bo'sh/);
    expect(validateVideoFile({ name: "a.mp4", type: "video/mp4", size: MAIN_VIDEO_MAX_BYTES + 1 })).toMatch(/juda katta/);
  });
});
