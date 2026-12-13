// PNG: copy the chunks that carry the picture, byte for byte (the CRC stays valid because nothing inside a kept chunk changes),
// and drop everything else.
//
// KEPT: IHDR, PLTE, IDAT, IEND (critical), tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, pHYs, bKGD and the APNG chunks acTL, fcTL, fdAT.
// DROPPED: tEXt, zTXt, iTXt (XMP lives in iTXt "XML:com.adobe.xmp"), eXIf, tIME, every other ancillary chunk, and all bytes after IEND.
// REFUSED: an unknown CRITICAL chunk, a chunk type that is not four ASCII letters, a first chunk that is not IHDR, no IDAT, no IEND,
// or a chunk that runs past the end of the file.
//
// O(n): every step consumes at least 12 bytes.
import { bytesEqual, concat, fail, u32 } from "./bytes";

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

const hasSignature = (bytes: Uint8Array): boolean =>
  bytes.length >= SIGNATURE.length && bytesEqual(bytes.subarray(0, SIGNATURE.length), SIGNATURE);

/** Post-check: IHDR first, only kept chunk types, one IEND at the very end, an IDAT in between. */
function verifyPng(out: Uint8Array): void {
  if (!hasSignature(out)) fail("post-check: not a PNG");
  let pos = SIGNATURE.length;
  let sawIdat = false;
  for (let index = 0; pos < out.length; index += 1) {
    const chunk = chunkAt(out, pos);
    if (!isKept(chunk.type)) fail("post-check: a chunk that should have been dropped");
    if ((index === 0) !== (chunk.type === "IHDR")) fail("post-check: IHDR must be first");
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
  const kept: Uint8Array[] = [SIGNATURE];
  let pos = SIGNATURE.length;
  let sawIdat = false;
  let sawIccp = false;
  for (let index = 0; pos < bytes.length; index += 1) {
    const chunk = chunkAt(bytes, pos);
    if ((index === 0) !== (chunk.type === "IHDR")) return fail("IHDR must be the first chunk");
    if (chunk.type === "IHDR" && chunk.length !== IHDR_DATA_BYTES) return fail("bad IHDR length");
    if (chunk.type === "iCCP") {
      if (sawIccp) return fail("more than one colour profile");
      sawIccp = true;
    }
    if (chunk.type === "IDAT") sawIdat = true;
    if (isKept(chunk.type)) kept.push(bytes.subarray(chunk.start, chunk.end));
    else if (chunk.critical) return fail("unknown critical chunk");
    pos = chunk.end;
    if (chunk.type === "IEND") {
      if (!sawIdat) return fail("no image data");
      const out = concat(kept); // anything after IEND is dropped here
      verifyPng(out);
      return out;
    }
  }
  return fail("no IEND");
}
