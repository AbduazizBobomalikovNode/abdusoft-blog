/**
 * MP4 tuzilishi va ichki ma'lumotlarini (davomiylik, o'lcham, kodek) FAYL BAYTLARIDAN tekshiradi — e'lon qilingan turga ishonilmaydi.
 * Fayl `read(offset, length)` orqali o'qiladi: mahalliy fayl ham, R2 `Range` o'qishi ham ishlaydi; hech qachon butun fayl xotiraga olinmaydi
 * (faqat 16 baytlik sarlavhalar, `ftyp` va `moov`; `moov` <= 32 MB).
 */

export type ReadFn = (offset: number, length: number) => Promise<Buffer>;

export const MAX_MOOV_BYTES = 32 * 1024 * 1024;
export const MAX_SECONDS = 3600;
export const MIN_PIXELS = 16;
export const MAX_PIXELS = 4096;
const MAX_FTYP_BYTES = 4096;
const MAX_DEPTH = 8;
const MAX_MOOV_BOXES = 20_000;
const MAX_TOP_BOXES = 64;
const MAX_STSD_ENTRIES = 8;
const BRANDS = new Set(["isom", "iso2", "avc1", "mp41", "mp42"]);
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

export type Mp4ProbeCode =
  | "bad_structure"
  | "bad_brand"
  | "moov_too_large"
  | "bad_moov"
  | "no_video_track"
  | "multiple_video_tracks"
  | "unsupported_video_codec"
  | "unsupported_audio_codec"
  | "rotated"
  | "bad_dimensions"
  | "bad_duration"
  | "too_long";

export class Mp4ProbeError extends Error {
  readonly code: Mp4ProbeCode;
  constructor(code: Mp4ProbeCode, message?: string) {
    super(message ?? code);
    this.name = "Mp4ProbeError";
    this.code = code;
  }
}

export interface Mp4Info {
  width: number;
  height: number;
  seconds: number;
  /** `moov` birinchi `mdat`dan oldin (brauzer yuklab bo'lmasdan o'ynata oladi). */
  faststart: boolean;
  warnings: string[];
  videoCodec: string;
  audioCodec: string | null;
}

interface TopLevel {
  ftyp: { offset: number; size: number } | null;
  moov: { offset: number; size: number; headerLen: number } | null;
  firstMdat: number | null;
}

/** Yuqori darajali qutilarni sarlavhalari bo'yicha yuradi. Quti fayldan chiqib ketsa, fayl qutilar bilan tugamasa yoki `maxBoxes`dan ko'p bo'lsa — `null`. */
async function walkTopLevel(read: ReadFn, length: number, maxBoxes: number): Promise<TopLevel | null> {
  const out: TopLevel = { ftyp: null, moov: null, firstMdat: null };
  let offset = 0;
  let first = true;
  for (let boxes = 0; boxes < maxBoxes && offset < length; boxes++) {
    const header = await read(offset, 16);
    if (header.length < 8) return null;
    let size = header.readUInt32BE(0);
    let headerLen = 8;
    const type = header.subarray(4, 8).toString("latin1");
    if (size === 1) {
      if (header.length < 16) return null;
      const big = header.readBigUInt64BE(8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      size = Number(big);
      headerLen = 16;
    } else if (size === 0) {
      size = length - offset;
    }
    if (size < headerLen || offset + size > length) return null;
    // Quti turi 4 ta bosiladigan ASCII belgi bo'lishi shart (fayl oxiridagi nol/axlat "quti" sifatida o'tib ketmasin).
    if (!/^[ -~]{4}$/.test(type)) return null;
    if (first && type !== "ftyp") return null;
    first = false;
    if (type === "ftyp" && !out.ftyp) out.ftyp = { offset, size };
    if (type === "moov") {
      if (out.moov) return null;
      out.moov = { offset, size, headerLen };
    }
    if (type === "mdat" && out.firstMdat === null) out.firstMdat = offset;
    offset += size;
  }
  if (first || offset !== length || !out.moov || out.firstMdat === null) return null;
  return out;
}

/**
 * Eski, yengil tekshiruv (runner yuklamalari uchun): `ftyp` birinchi, `moov` va `mdat` bor, qutilar fayl oxirigacha aniq yetadi.
 * `maxBoxes` — yuqori darajadagi qutilar soni chegarasi.
 */
export async function verifyMp4StructureWith(read: ReadFn, length: number, maxBoxes = 10_000): Promise<boolean> {
  return (await walkTopLevel(read, length, maxBoxes)) !== null;
}

interface Box {
  type: string;
  /** Quti tarkibi boshlanishi (sarlavhadan keyin). */
  start: number;
  end: number;
}

function* boxesIn(buf: Buffer, from: number, to: number): Generator<Box> {
  let offset = from;
  while (offset < to) {
    if (offset + 8 > to) throw new Mp4ProbeError("bad_moov", "box header outside its parent");
    let size = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("latin1");
    let headerLen = 8;
    if (size === 1) {
      if (offset + 16 > to) throw new Mp4ProbeError("bad_moov", "box header outside its parent");
      const big = buf.readBigUInt64BE(offset + 8);
      if (big > BigInt(to)) throw new Mp4ProbeError("bad_moov", "absurd box size");
      size = Number(big);
      headerLen = 16;
    } else if (size === 0) {
      size = to - offset;
    }
    if (size < headerLen || offset + size > to) throw new Mp4ProbeError("bad_moov", "box does not fit its parent");
    yield { type, start: offset + headerLen, end: offset + size };
    offset += size;
  }
}

const IDENTITY = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

interface Track {
  handler: string | null;
  width: number;
  height: number;
  identity: boolean;
  formats: string[];
}

function need(buf: Buffer, offset: number, n: number): void {
  if (offset < 0 || offset + n > buf.length) throw new Mp4ProbeError("bad_moov", "truncated box");
}

function parseTkhd(buf: Buffer, box: Box, track: Track): void {
  need(buf, box.start, 4);
  const version = buf[box.start] ?? 0;
  const matrixAt = box.start + (version === 1 ? 52 : 40);
  const sizeAt = box.start + (version === 1 ? 88 : 76);
  if (version !== 0 && version !== 1) throw new Mp4ProbeError("bad_moov", "tkhd version");
  need(buf, matrixAt, 36);
  need(buf, sizeAt, 8);
  track.identity = IDENTITY.every((v, i) => buf.readInt32BE(matrixAt + i * 4) === v);
  track.width = buf.readUInt32BE(sizeAt) >>> 16;
  track.height = buf.readUInt32BE(sizeAt + 4) >>> 16;
}

function parseStsd(buf: Buffer, box: Box, track: Track): void {
  need(buf, box.start, 8);
  const count = Math.min(buf.readUInt32BE(box.start + 4), MAX_STSD_ENTRIES);
  let at = box.start + 8;
  for (let i = 0; i < count; i++) {
    need(buf, at, 8);
    const size = buf.readUInt32BE(at);
    if (size < 8 || at + size > box.end) throw new Mp4ProbeError("bad_moov", "stsd entry");
    track.formats.push(buf.subarray(at + 4, at + 8).toString("latin1"));
    at += size;
  }
}

/** `moov` tarkibini ({@link MAX_DEPTH} chuqurlik, {@link MAX_MOOV_BOXES} quti chegarasi bilan) tahlil qiladi. */
function parseMoov(buf: Buffer, from: number, to: number): { seconds: number; tracks: Track[] } {
  let seconds: number | null = null;
  const tracks: Track[] = [];
  let count = 0;

  const walk = (start: number, end: number, depth: number, track: Track | null): void => {
    if (depth > MAX_DEPTH) throw new Mp4ProbeError("bad_moov", "too deep");
    for (const box of boxesIn(buf, start, end)) {
      if (++count > MAX_MOOV_BOXES) throw new Mp4ProbeError("bad_moov", "too many boxes");
      if (box.type === "trak" && depth === 1) {
        const t: Track = { handler: null, width: 0, height: 0, identity: false, formats: [] };
        tracks.push(t);
        walk(box.start, box.end, depth + 1, t);
      } else if (CONTAINERS.has(box.type) && box.type !== "moov") {
        walk(box.start, box.end, depth + 1, track);
      } else if (box.type === "mvhd" && depth === 1) {
        need(buf, box.start, 4);
        const version = buf[box.start] ?? 0;
        let timescale: number;
        let duration: number;
        if (version === 1) {
          need(buf, box.start + 20, 12);
          timescale = buf.readUInt32BE(box.start + 20);
          const big = buf.readBigUInt64BE(box.start + 24);
          duration = big > BigInt(Number.MAX_SAFE_INTEGER) ? Number.POSITIVE_INFINITY : Number(big);
        } else if (version === 0) {
          need(buf, box.start + 12, 8);
          timescale = buf.readUInt32BE(box.start + 12);
          duration = buf.readUInt32BE(box.start + 16);
        } else throw new Mp4ProbeError("bad_moov", "mvhd version");
        if (timescale === 0) throw new Mp4ProbeError("bad_duration", "timescale is zero");
        seconds = duration / timescale;
      } else if (track && box.type === "tkhd") {
        parseTkhd(buf, box, track);
      } else if (track && box.type === "hdlr") {
        need(buf, box.start + 8, 4);
        track.handler = buf.subarray(box.start + 8, box.start + 12).toString("latin1");
      } else if (track && box.type === "stsd") {
        parseStsd(buf, box, track);
      }
    }
  };
  walk(from, to, 1, null);
  if (seconds === null) throw new Mp4ProbeError("bad_moov", "no mvhd");
  return { seconds, tracks };
}

/**
 * To'liq tekshiruv: tuzilma (qutilar fayl oxirigacha yetadi, `ftyp` birinchi, `moov` + `mdat`), brend, `moov` tahlili, kodeklar, o'lcham,
 * davomiylik. `faststart` bo'lmasa — rad etilmaydi, ogohlantirish (`warnings`). Xatoda {@link Mp4ProbeError} tashlaydi.
 */
export async function probeMp4(read: ReadFn, length: number): Promise<Mp4Info> {
  const top = await walkTopLevel(read, length, MAX_TOP_BOXES);
  if (!top || !top.ftyp || !top.moov || top.firstMdat === null) throw new Mp4ProbeError("bad_structure");

  if (top.ftyp.size < 16 || top.ftyp.size > MAX_FTYP_BYTES) throw new Mp4ProbeError("bad_brand", "ftyp size");
  const ftyp = await read(top.ftyp.offset, top.ftyp.size);
  if (ftyp.length < top.ftyp.size) throw new Mp4ProbeError("bad_structure");
  const major = ftyp.subarray(8, 12).toString("latin1");
  if (!BRANDS.has(major)) throw new Mp4ProbeError("bad_brand", `brand ${JSON.stringify(major)} is not allowed`);
  for (let i = 16; i + 4 <= ftyp.length; i += 4) {
    if (ftyp.subarray(i, i + 4).toString("latin1") === "qt  ") throw new Mp4ProbeError("bad_brand", "QuickTime brand is not allowed");
  }

  if (top.moov.size > MAX_MOOV_BYTES) throw new Mp4ProbeError("moov_too_large");
  const moov = await read(top.moov.offset, top.moov.size);
  if (moov.length < top.moov.size) throw new Mp4ProbeError("bad_structure");
  const parsed = parseMoov(moov, top.moov.headerLen, moov.length);

  const video = parsed.tracks.filter((t) => t.handler === "vide");
  if (video.length === 0) throw new Mp4ProbeError("no_video_track");
  if (video.length > 1) throw new Mp4ProbeError("multiple_video_tracks");
  const v = video[0]!;
  if (v.formats.length === 0 || !v.formats.every((f) => f === "avc1" || f === "avc3")) throw new Mp4ProbeError("unsupported_video_codec", `video codec ${v.formats.join(",") || "unknown"} (H.264 required)`);
  let audioCodec: string | null = null;
  for (const t of parsed.tracks.filter((x) => x.handler === "soun")) {
    if (t.formats.length === 0 || !t.formats.every((f) => f === "mp4a")) throw new Mp4ProbeError("unsupported_audio_codec", `audio codec ${t.formats.join(",") || "unknown"} (AAC required)`);
    audioCodec = "mp4a";
  }
  if (!v.identity) throw new Mp4ProbeError("rotated", "rotated or mirrored video is not supported");
  if (v.width < MIN_PIXELS || v.height < MIN_PIXELS || v.width > MAX_PIXELS || v.height > MAX_PIXELS) throw new Mp4ProbeError("bad_dimensions", `${v.width}x${v.height}`);
  if (!Number.isFinite(parsed.seconds) || parsed.seconds <= 0) throw new Mp4ProbeError("bad_duration");
  if (parsed.seconds > MAX_SECONDS) throw new Mp4ProbeError("too_long");

  const faststart = top.moov.offset < top.firstMdat;
  return {
    width: v.width,
    height: v.height,
    seconds: Math.round(parsed.seconds * 1000) / 1000,
    faststart,
    warnings: faststart ? [] : ["not_faststart"],
    videoCodec: v.formats[0]!,
    audioCodec,
  };
}
