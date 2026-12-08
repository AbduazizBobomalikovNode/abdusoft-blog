import { afterEach, describe, expect, it, vi } from "vitest";
import { putWithProgress } from "./upload-xhr";

class FakeXhr {
  static last: FakeXhr;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  sent: unknown = null;
  status = 0;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.sent = body;
  }
  abort() {
    this.onabort?.();
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("putWithProgress", () => {
  it("PUTs the file with the given headers, reports progress and resolves on 2xx", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const file = new Blob(["abc"]);
    const seen: number[] = [];
    const p = putWithProgress({ url: "https://r2.test/k", file, headers: { "Content-Type": "video/mp4" }, onProgress: (f) => seen.push(f) });
    const x = FakeXhr.last;
    expect(x.method).toBe("PUT");
    expect(x.headers).toEqual({ "Content-Type": "video/mp4" });
    expect(x.sent).toBe(file);
    x.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
    x.status = 200;
    x.onload?.();
    await expect(p).resolves.toBeUndefined();
    expect(seen).toEqual([0.25, 1]);
  });

  it("rejects with a readable message on 403, other statuses and network errors", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const run = (status: number | "net") => {
      const p = putWithProgress({ url: "u", file: new Blob(["x"]), headers: {} });
      const x = FakeXhr.last;
      if (status === "net") x.onerror?.();
      else {
        x.status = status;
        x.onload?.();
      }
      return p;
    };
    await expect(run(403)).rejects.toThrow(/rad etdi/);
    await expect(run(500)).rejects.toThrow(/HTTP 500/);
    await expect(run("net")).rejects.toThrow(/CORS/);
  });
});
