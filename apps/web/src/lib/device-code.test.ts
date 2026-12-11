import { describe, expect, it } from "vitest";
import { describeAge, describeDeviceError, describeDeviceRequest, formatUserCode, isCompleteUserCode, normalizeUserCode } from "./device-code";

describe("device code helpers", () => {
  it("normalizes dash, spaces and case", () => {
    expect(normalizeUserCode("abcd-efgh")).toBe("ABCDEFGH");
    expect(normalizeUserCode(" ab cd - ef gh ")).toBe("ABCDEFGH");
    expect(normalizeUserCode("ABCDEFGHJK")).toBe("ABCDEFGH");
  });

  it("formats as XXXX-XXXX", () => {
    expect(formatUserCode("abcdefgh")).toBe("ABCD-EFGH");
    expect(formatUserCode("abc")).toBe("ABC");
    expect(formatUserCode("abcde")).toBe("ABCD-E");
  });

  it("knows when the code is complete", () => {
    expect(isCompleteUserCode("ABCD-EFGH")).toBe(true);
    expect(isCompleteUserCode("ABCD-EFG")).toBe(false);
  });

  it("describes errors in Uzbek", () => {
    expect(describeDeviceError(400, "expired_token")).toContain("muddati");
    expect(describeDeviceError(400, "invalid_request")).toContain("topilmadi");
    expect(describeDeviceError(403, "access_denied")).toContain("admin");
    expect(describeDeviceError(429, undefined)).toContain("ko'p");
  });
});

describe("device request description", () => {
  const now = Date.parse("2026-01-01T00:01:00Z");
  it("shows ip, device and age", () => {
    const text = describeDeviceRequest({ requestIp: "203.0.113.7", userAgent: "okhttp/4", createdAt: "2026-01-01T00:00:30Z" }, now);
    expect(text).toBe("So'rov: IP 203.0.113.7, qurilma okhttp/4, 30 soniya oldin");
  });
  it("falls back for missing data and formats minutes", () => {
    expect(describeDeviceRequest({}, now)).toContain("noma'lum");
    expect(describeAge("2026-01-01T00:00:00Z", now + 120_000)).toBe("3 daqiqa oldin");
  });
});
