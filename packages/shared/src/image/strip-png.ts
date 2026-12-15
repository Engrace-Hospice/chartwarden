// PNG: copy the chunks that carry the picture, byte for byte (the CRC stays valid because nothing inside a kept chunk changes),
// and drop everything else.
//
// KEPT: IHDR, PLTE, IDAT, IEND (critical), tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, pHYs, bKGD and the APNG chunks acTL, fcTL, fdAT.
// DROPPED: tEXt, zTXt, iTXt (XMP lives in iTXt "XML:com.adobe.xmp"), eXIf, tIME, every other ancillary chunk, and all bytes after IEND.
// REFUSED: an unknown CRITICAL chunk, a chunk type that is not four ASCII letters, a first chunk that is not IHDR, no IDAT, no IEND,
// a chunk that runs past the end of the file, a kept chunk whose length is not what its type defines (IEND is empty, pHYs 9, ...),
// and a once-only chunk (PLTE, tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, pHYs, bKGD, acTL) that repeats.
//
// O(n): every step consumes at least 12 bytes. The output is written into one buffer the size of the input.
import { bytesEqual, fail, u32 } from "./bytes";

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const CHUNK_OVERHEAD = 12; // length(4) + type(4) + crc(4)
const IHDR_DATA_BYTES = 13;
const ANCILLARY_BIT = 0x20;

const CRITICAL_KEPT = new Set(["IHDR", "PLTE", "IDAT", "IEND"]);
const ANCILLARY_KEPT = new Set([
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "sBIT",
  "pHYs",
  "bKGD",
  "acTL",
  "fcTL",
  "fdAT",
]);

const isLetter = (byte: number): boolean =>
  (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);

interface Chunk {
  readonly type: string;
  readonly critical: boolean;
  readonly start: number;
  readonly end: number;
  readonly length: number;
}

/** The chunk at `pos`, bounds- and type-checked. */
function chunkAt(bytes: Uint8Array, pos: number): Chunk {
  if (pos + CHUNK_OVERHEAD > bytes.length) return fail("truncated chunk header");
  const length = u32(bytes, pos, false);
  const end = pos + CHUNK_OVERHEAD + length;
  if (end > bytes.length) return fail("chunk runs past the end of the file");
  const typeBytes = bytes.subarray(pos + 4, pos + 8);
  if (!typeBytes.every(isLetter)) return fail("chunk type is not four ASCII letters");
  const first = typeBytes[0] as number;
  return {
    type: String.fromCharCode(...typeBytes),
    critical: (first & ANCILLARY_BIT) === 0,
    start: pos,
    end,
    length,
  };
}

const isKept = (type: string): boolean => CRITICAL_KEPT.has(type) || ANCILLARY_KEPT.has(type);

const MAX_ICC_BYTES = 4 * 1024 * 1024;
const MAX_TRNS_BYTES = 256;
const MAX_PLTE_BYTES = 768;
const FCTL_BYTES = 26;
const CHRM_BYTES = 32;
const PHYS_BYTES = 9;
const ACTL_BYTES = 8;
const FDAT_SEQUENCE_BYTES = 4;
/** Chunk types that may appear once. IDAT, fcTL and fdAT repeat by design. */
const ONCE_ONLY = new Set([
  "PLTE",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "sBIT",
  "pHYs",
  "bKGD",
  "acTL",
]);

/** A kept chunk's payload length must be what its type defines, so no free-form bytes ride in it (IEND included). */
function lengthOk(type: string, length: number): boolean {
  switch (type) {
    case "IHDR":
      return length === IHDR_DATA_BYTES;
    case "IEND":
      return length === 0;
    case "pHYs":
      return length === PHYS_BYTES;
    case "gAMA":
      return length === 4;
    case "cHRM":
      return length === CHRM_BYTES;
    case "sRGB":
      return length === 1;
    case "acTL":
      return length === ACTL_BYTES;
    case "fcTL":
      return length === FCTL_BYTES;
    case "sBIT":
      return length >= 1 && length <= 4;
    case "bKGD":
      return length === 1 || length === 2 || length === 6;
    case "tRNS":
      return length >= 1 && length <= MAX_TRNS_BYTES;
    case "PLTE":
      return length >= 3 && length <= MAX_PLTE_BYTES && length % 3 === 0;
    case "fdAT":
      return length >= FDAT_SEQUENCE_BYTES;
    case "iCCP":
      return length >= 2 && length <= MAX_ICC_BYTES;
    default:
      return true; // IDAT: any length
  }
}

/** Length and once-only rules for a kept chunk; `seen` collects the once-only types met so far. */
function checkKept(chunk: Chunk, seen: Set<string>): void {
  if (!lengthOk(chunk.type, chunk.length)) fail(`bad ${chunk.type} length`);
  if (ONCE_ONLY.has(chunk.type)) {
    if (seen.has(chunk.type)) fail(`more than one ${chunk.type}`);
    seen.add(chunk.type);
  }
}

const hasSignature = (bytes: Uint8Array): boolean =>
  bytes.length >= SIGNATURE.length && bytesEqual(bytes.subarray(0, SIGNATURE.length), SIGNATURE);

/** Post-check: IHDR first, only kept chunk types, one IEND at the very end, an IDAT in between. */
function verifyPng(out: Uint8Array): void {
  if (!hasSignature(out)) fail("post-check: not a PNG");
  let pos = SIGNATURE.length;
  let sawIdat = false;
  const seen = new Set<string>();
  for (let index = 0; pos < out.length; index += 1) {
    const chunk = chunkAt(out, pos);
    if (!isKept(chunk.type)) fail("post-check: a chunk that should have been dropped");
    if ((index === 0) !== (chunk.type === "IHDR")) fail("post-check: IHDR must be first");
    checkKept(chunk, seen);
    if (chunk.type === "IDAT") sawIdat = true;
    pos = chunk.end;
    if (chunk.type === "IEND") {
      if (pos !== out.length || !sawIdat) fail("post-check: bad end of image");
      return;
    }
  }
  fail("post-check: no IEND");
}

/** The stripped PNG bytes (a new array). Throws UnparseableImage on anything it cannot account for. */
export function stripPng(bytes: Uint8Array): Uint8Array {
  if (!hasSignature(bytes)) return fail("not a PNG");
  // One buffer, filled in place: the output never exceeds the input, however many tiny chunks the input holds.
  const buffer = new Uint8Array(bytes.length);
  buffer.set(SIGNATURE, 0);
  let written = SIGNATURE.length;
  let pos = SIGNATURE.length;
  let sawIdat = false;
  const seen = new Set<string>();
  for (let index = 0; pos < bytes.length; index += 1) {
    const chunk = chunkAt(bytes, pos);
    if ((index === 0) !== (chunk.type === "IHDR")) return fail("IHDR must be the first chunk");
    if (chunk.type === "IDAT") sawIdat = true;
    if (isKept(chunk.type)) {
      checkKept(chunk, seen);
      buffer.set(bytes.subarray(chunk.start, chunk.end), written);
      written += chunk.end - chunk.start;
    } else if (chunk.critical) return fail("unknown critical chunk");
    pos = chunk.end;
    if (chunk.type === "IEND") {
      if (!sawIdat) return fail("no image data");
      const out = buffer.slice(0, written); // anything after IEND is dropped here
      verifyPng(out);
      return out;
    }
  }
  return fail("no IEND");
}
