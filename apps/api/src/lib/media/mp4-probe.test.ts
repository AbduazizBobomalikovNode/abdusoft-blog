import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_MOOV_BYTES, Mp4ProbeError, probeMp4, verifyMp4StructureWith, type ReadFn } from "./mp4-probe.js";

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../test/fixtures");
const faststart = readFileSync(path.join(fixtures, "tiny-h264-aac.mp4"));
const plain = readFileSync(path.join(fixtures, "tiny-h264-noaudio-nofaststart.mp4"));

const reader = (buf: Buffer): ReadFn => async (offset, length) => buf.subarray(offset, Math.min(buf.length, offset + length));
const probe = (buf: Buffer) => probeMp4(reader(buf), buf.length);
const codeOf = async (buf: Buffer): Promise<string> => {
  try {
    await probe(buf);
    return "ok";
  } catch (error) {
    if (error instanceof Mp4ProbeError) return error.code;
    throw error;
  }
};
const patched = (src: Buffer, edit: (b: Buffer) => void): Buffer => {
  const copy = Buffer.from(src);
  edit(copy);
  return copy;
};
const indexAfter = (b: Buffer, needle: string, from = 0): number => {
  const i = b.indexOf(needle, from, "latin1");
  if (i < 0) throw new Error(`${needle} not found`);
  return i;
};

describe("probeMp4 on real ffmpeg files", () => {
  it("reads size, duration and codecs of an H.264/AAC faststart file", async () => {
    const info = await probe(faststart);
    expect(info).toMatchObject({ width: 128, height: 96, faststart: true, warnings: [], videoCodec: "avc1", audioCodec: "mp4a" });
    expect(info.seconds).toBeGreaterThan(0.9);
    expect(info.seconds).toBeLessThan(1.2);
  });

  it("accepts a video without audio; moov at the end is only a warning", async () => {
    const info = await probe(plain);
    expect(info).toMatchObject({ width: 128, height: 96, faststart: false, audioCodec: null });
    expect(info.warnings).toEqual(["not_faststart"]);
  });

  it("the light structure check accepts both files", async () => {
    expect(await verifyMp4StructureWith(reader(faststart), faststart.length)).toBe(true);
    expect(await verifyMp4StructureWith(reader(plain), plain.length)).toBe(true);
  });
});

describe("probeMp4 refuses bad files", () => {
  it("wrong brand (QuickTime / unknown)", async () => {
    expect(await codeOf(patched(faststart, (b) => b.write("qt  ", 8, "latin1")))).toBe("bad_brand");
    expect(await codeOf(patched(faststart, (b) => b.write("heic", 8, "latin1")))).toBe("bad_brand");
  });

  it("HEVC video and non-AAC audio", async () => {
    const moov = indexAfter(faststart, "moov");
    expect(await codeOf(patched(faststart, (b) => b.write("hvc1", indexAfter(b, "avc1", moov), "latin1")))).toBe("unsupported_video_codec");
    expect(await codeOf(patched(faststart, (b) => b.write("ac-3", indexAfter(b, "mp4a", moov), "latin1")))).toBe("unsupported_audio_codec");
  });

  it("truncated file and trailing garbage", async () => {
    expect(await codeOf(faststart.subarray(0, faststart.length - 100))).toBe("bad_structure");
    expect(await codeOf(Buffer.concat([faststart, Buffer.alloc(40)]))).toBe("bad_structure");
    expect(await codeOf(Buffer.alloc(0))).toBe("bad_structure");
  });

  it("absurd box sizes (top level and inside moov)", async () => {
    expect(await codeOf(patched(faststart, (b) => b.writeUInt32BE(0x7fffffff, indexAfter(b, "mdat") - 4)))).toBe("bad_structure");
    const trak = indexAfter(faststart, "trak");
    expect(await codeOf(patched(faststart, (b) => b.writeUInt32BE(0x00ffffff, trak - 4)))).toBe("bad_moov");
  });

  it("rotated or mirrored video (non-identity matrix)", async () => {
    const tkhd = indexAfter(faststart, "tkhd") + 4;
    const matrixAt = tkhd + 40;
    expect(await codeOf(patched(faststart, (b) => { b.writeInt32BE(0, matrixAt); b.writeInt32BE(0x10000, matrixAt + 4); b.writeInt32BE(-0x10000, matrixAt + 12); b.writeInt32BE(0, matrixAt + 16); }))).toBe("rotated");
  });

  it("dimensions outside 16..4096 and durations over an hour", async () => {
    const tkhd = indexAfter(faststart, "tkhd") + 4;
    expect(await codeOf(patched(faststart, (b) => b.writeUInt32BE(8 << 16, tkhd + 76)))).toBe("bad_dimensions");
    expect(await codeOf(patched(faststart, (b) => b.writeUInt32BE(5000 << 16, tkhd + 76)))).toBe("bad_dimensions");
    const mvhd = indexAfter(faststart, "mvhd") + 4;
    const timescale = faststart.readUInt32BE(mvhd + 12);
    expect(await codeOf(patched(faststart, (b) => b.writeUInt32BE(timescale * 3601, mvhd + 16)))).toBe("too_long");
    expect(await codeOf(patched(faststart, (b) => b.writeUInt32BE(0, mvhd + 12)))).toBe("bad_duration");
  });

  it("an oversized moov is refused without reading it", async () => {
    const ftyp = Buffer.alloc(16);
    ftyp.writeUInt32BE(16, 0);
    ftyp.write("ftyp", 4, "latin1");
    ftyp.write("isom", 8, "latin1");
    const moovSize = MAX_MOOV_BYTES + 1;
    const moovHead = Buffer.alloc(8);
    moovHead.writeUInt32BE(moovSize, 0);
    moovHead.write("moov", 4, "latin1");
    const mdatHead = Buffer.alloc(8);
    mdatHead.writeUInt32BE(8, 0);
    mdatHead.write("mdat", 4, "latin1");
    const total = 16 + moovSize + 8;
    const reads: number[] = [];
    const read: ReadFn = async (offset, length) => {
      reads.push(length);
      if (offset === 0) return Buffer.concat([ftyp, moovHead]).subarray(0, length);
      if (offset === 16) return moovHead;
      if (offset === 16 + moovSize) return mdatHead;
      return Buffer.alloc(0);
    };
    await expect(probeMp4(read, total)).rejects.toMatchObject({ code: "moov_too_large" });
    expect(Math.max(...reads)).toBeLessThanOrEqual(4096);
  });

  it("a flood of top-level boxes is bounded", async () => {
    const ftyp = Buffer.alloc(16);
    ftyp.writeUInt32BE(16, 0);
    ftyp.write("ftyp", 4, "latin1");
    ftyp.write("isom", 8, "latin1");
    const free = Buffer.alloc(8);
    free.writeUInt32BE(8, 0);
    free.write("free", 4, "latin1");
    const file = Buffer.concat([ftyp, ...Array.from({ length: 500 }, () => free)]);
    expect(await codeOf(file)).toBe("bad_structure");
  });
});
