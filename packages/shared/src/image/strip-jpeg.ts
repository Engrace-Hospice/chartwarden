// JPEG: rebuild the file from the segments that carry the picture, plus a synthesized Orientation-only Exif block.
//
// KEPT (copied byte for byte): SOF*, DHT, DQT, DRI, DAC, DNL, every SOS header and its entropy-coded data, ICC_PROFILE (APP2) and
// Adobe (APP14, CMYK/YCCK needs it). The JFIF header (APP0) is kept without its embedded thumbnail. Orientation is read from the
// Exif IFD0 and, when it is 2..8, written back as a minimal 36-byte big-endian Exif segment built from fixed constants.
// DROPPED: every other APPn (Exif, XMP, ExtendedXMP, MPF, IPTC/Photoshop, ...), COM, and everything after EOI.
// REFUSED: a reserved/unknown marker, a nested SOI, junk between segments, a scan before a frame, no scan, no EOI, any bad length.
//
// O(n): the header walk consumes at least two bytes per step and the entropy scan is one forward pass.
import { UnparseableImage, asciiAt, bytesEqual, concat, fail, u16, u32, u8 } from "./bytes";

const MARKER = 0xff;
const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const APP_LAST = 0xef;
const COM = 0xfe;
const RST_FIRST = 0xd0;
const RST_LAST = 0xd7;

const SOF_CODES = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
/** DHT, DAC, DQT, DNL, DRI. */
const STRUCTURAL_CODES = new Set([0xc4, 0xcc, 0xdb, 0xdc, 0xdd]);

const JFIF_PREFIX = "JFIF\0";
const JFIF_FIELDS_BYTES = 12; // "JFIF\0" + version(2) + units(1) + densities(4)
const JFIF_SEGMENT_LENGTH = 16;
const ICC_PREFIX = "ICC_PROFILE\0";
const ADOBE_PREFIX = "Adobe";
const ADOBE_SEGMENT_LENGTH = 14;
const EXIF_PREFIX = "Exif\0\0";
const EXIF_PREFIX_BYTES = [0x45, 0x78, 0x69, 0x66, 0, 0];
const ORIENTATION_TAG = 0x0112;
const ORIENTATION_TYPE_SHORT = 3;
const IFD_ENTRY_BYTES = 12;
const TIFF_HEADER_BYTES = 8;
const ORIENTATION_MIN = 2;
const ORIENTATION_MAX = 8;
const ORIENTATION_BLOCK_BYTES = 36;
const ORIENTATION_VALUE_AT = 29;

const SOI_BYTES = Uint8Array.of(MARKER, SOI);
const EOI_BYTES = Uint8Array.of(MARKER, EOI);

/** A minimal Exif segment holding only Orientation: header, one IFD0 entry, no next IFD. Fixed constants plus the value. */
function orientationBlock(value: number): Uint8Array {
  return Uint8Array.of(
    MARKER,
    APP1,
    0x00,
    0x22,
    ...EXIF_PREFIX_BYTES,
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0,
    0,
    0,
    8,
    0,
    1,
    0x01,
    0x12,
    0,
    3,
    0,
    0,
    0,
    1,
    0,
    value,
    0,
    0,
    0,
    0,
    0,
    0,
  );
}

function isReserved(code: number): boolean {
  return (
    code < 0xc0 || // stuffing, TEM, RES
    code === 0xc8 || // JPG
    code === SOI ||
    (code >= RST_FIRST && code <= RST_LAST) ||
    code === 0xde || // DHP
    code === 0xdf || // EXP
    (code >= 0xf0 && code <= 0xfd) // JPGn
  );
}

/** Marker position in the header region: only 0xFF fill bytes may precede it; any other byte is junk and is refused. */
function headerMarker(bytes: Uint8Array, from: number): number {
  let at = from;
  while (at + 1 < bytes.length && bytes[at] === MARKER && bytes[at + 1] === MARKER) at += 1;
  if (at + 1 >= bytes.length) return fail("no end-of-image marker");
  if (bytes[at] !== MARKER || bytes[at + 1] === 0) return fail("junk between segments");
  return at;
}

/** Entropy-coded data runs until the next real marker (not a stuffed FF00, fill FFFF or restart FFD0..D7). Returns its position. */
function scanDataEnd(bytes: Uint8Array, from: number): number {
  let i = from;
  while (i + 1 < bytes.length) {
    if (bytes[i] !== MARKER) i += 1;
    else {
      const next = bytes[i + 1] as number;
      if (next === 0 || (next >= RST_FIRST && next <= RST_LAST)) i += 2;
      else if (next === MARKER) i += 1;
      else return i;
    }
  }
  return bytes.length;
}

/** Orientation (2..8) from the Exif IFD0 of the APP1 payload at [payload, end), or 0. A malformed block simply yields 0. */
function exifOrientation(bytes: Uint8Array, payload: number, end: number): number {
  try {
    const tiff = payload + EXIF_PREFIX.length;
    if (end - tiff < TIFF_HEADER_BYTES) return 0;
    const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
    const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
    if (!little && !big) return 0;
    if (u16(bytes, tiff + 2, little) !== 0x2a) return 0;
    const ifd0 = u32(bytes, tiff + 4, little);
    const table = tiff + ifd0;
    if (ifd0 < TIFF_HEADER_BYTES || table + 2 > end) return 0;
    const count = u16(bytes, table, little);
    if (table + 2 + count * IFD_ENTRY_BYTES > end) return 0;
    for (let i = 0; i < count; i += 1) {
      const entry = table + 2 + i * IFD_ENTRY_BYTES;
      if (u16(bytes, entry, little) !== ORIENTATION_TAG) continue;
      const isShortOne =
        u16(bytes, entry + 2, little) === ORIENTATION_TYPE_SHORT &&
        u32(bytes, entry + 4, little) === 1;
      const value = u16(bytes, entry + 8, little);
      return isShortOne && value >= ORIENTATION_MIN && value <= ORIENTATION_MAX ? value : 0;
    }
    return 0;
  } catch (error) {
    if (error instanceof UnparseableImage) return 0;
    throw error;
  }
}

/** Post-check: the output is a well-formed JPEG whose every segment is on the allowlist and whose only APP1 is the synthesized one. */
function verifyJpeg(out: Uint8Array): void {
  if (out.length < 4 || out[0] !== MARKER || out[1] !== SOI) fail("post-check: not a JPEG");
  let pos = 2;
  let sawFrame = false;
  let sawScan = false;
  let jfifSegments = 0;
  let exifSegments = 0;
  for (let step = 0; step <= out.length; step += 1) {
    const at = headerMarker(out, pos);
    const code = out[at + 1] as number;
    pos = at + 2;
    if (code === EOI) {
      if (!sawScan || pos !== out.length) fail("post-check: bad end of image");
      return;
    }
    if (isReserved(code)) fail("post-check: reserved marker");
    const length = u16(out, pos, false);
    const end = pos + length;
    if (length < 2 || end > out.length) fail("post-check: bad segment length");
    const payload = pos + 2;
    if (SOF_CODES.has(code)) sawFrame = true;
    else if (code === SOS) {
      if (!sawFrame) fail("post-check: scan before frame");
      sawScan = true;
      pos = scanDataEnd(out, end);
      continue;
    } else if (STRUCTURAL_CODES.has(code)) {
      // structural: nothing more to check
    } else if (code === APP0) {
      jfifSegments += 1;
      const ok =
        jfifSegments === 1 &&
        length === JFIF_SEGMENT_LENGTH &&
        asciiAt(out, payload, JFIF_PREFIX, end) &&
        out[payload + 12] === 0 &&
        out[payload + 13] === 0;
      if (!ok) fail("post-check: JFIF header");
    } else if (code === APP1) {
      exifSegments += 1;
      const value = out[at + ORIENTATION_VALUE_AT] as number;
      const ok =
        exifSegments === 1 &&
        end - at === ORIENTATION_BLOCK_BYTES &&
        value >= ORIENTATION_MIN &&
        value <= ORIENTATION_MAX &&
        bytesEqual(out.subarray(at, end), orientationBlock(value));
      if (!ok) fail("post-check: Exif segment is more than Orientation");
    } else if (code === APP2) {
      if (!asciiAt(out, payload, ICC_PREFIX, end)) fail("post-check: APP2 that is not ICC");
    } else if (code === APP14) {
      if (length !== ADOBE_SEGMENT_LENGTH || !asciiAt(out, payload, ADOBE_PREFIX, end)) {
        fail("post-check: APP14 that is not Adobe");
      }
    } else {
      fail("post-check: segment that should have been dropped");
    }
    pos = end;
  }
  fail("post-check: no end of image");
}

/** The stripped JPEG bytes (a new array). Throws UnparseableImage on anything it cannot account for. */
export function stripJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== MARKER || bytes[1] !== SOI) return fail("not a JPEG");
  let jfif: Uint8Array | null = null;
  let exif: Uint8Array | null = null;
  let sawExifSegment = false;
  const rest: Uint8Array[] = [];
  let sawFrame = false;
  let sawScan = false;
  let pos = 2;
  for (let step = 0; step <= bytes.length; step += 1) {
    const at = headerMarker(bytes, pos);
    const code = u8(bytes, at + 1);
    pos = at + 2;
    if (code === EOI) {
      if (!sawScan) return fail("no scan before end of image");
      const out = concat([
        SOI_BYTES,
        ...(jfif ? [jfif] : []),
        ...(exif ? [exif] : []),
        ...rest,
        EOI_BYTES,
      ]);
      verifyJpeg(out);
      return out;
    }
    if (isReserved(code)) return fail("reserved or unsupported marker");
    const length = u16(bytes, pos, false); // includes the two length bytes
    const end = pos + length;
    if (length < 2 || end > bytes.length) return fail("segment runs past the end of the file");
    const payload = pos + 2;
    pos = end;
    if (SOF_CODES.has(code)) {
      sawFrame = true;
      rest.push(bytes.subarray(at, end));
    } else if (code === SOS) {
      if (!sawFrame) return fail("scan before frame");
      sawScan = true;
      const dataEnd = scanDataEnd(bytes, end);
      rest.push(bytes.subarray(at, dataEnd)); // the SOS header and its entropy-coded data, verbatim
      pos = dataEnd;
    } else if (STRUCTURAL_CODES.has(code)) {
      rest.push(bytes.subarray(at, end));
    } else if (code === APP0) {
      if (
        jfif === null &&
        asciiAt(bytes, payload, JFIF_PREFIX, end) &&
        end - payload >= JFIF_FIELDS_BYTES + 2
      ) {
        jfif = concat([
          Uint8Array.of(MARKER, APP0, 0x00, JFIF_SEGMENT_LENGTH),
          bytes.subarray(payload, payload + JFIF_FIELDS_BYTES),
          Uint8Array.of(0, 0), // no thumbnail
        ]);
      }
    } else if (code === APP1) {
      if (!sawExifSegment && asciiAt(bytes, payload, EXIF_PREFIX, end)) {
        sawExifSegment = true;
        const orientation = exifOrientation(bytes, payload, end);
        if (orientation !== 0) exif = orientationBlock(orientation);
      }
    } else if (code === APP2) {
      if (asciiAt(bytes, payload, ICC_PREFIX, end)) rest.push(bytes.subarray(at, end));
    } else if (code === APP14) {
      if (length === ADOBE_SEGMENT_LENGTH && asciiAt(bytes, payload, ADOBE_PREFIX, end)) {
        rest.push(bytes.subarray(at, end));
      }
    } else if (!((code >= APP0 && code <= APP_LAST) || code === COM)) {
      return fail("unexpected marker");
    }
    // every other APPn and COM: dropped
  }
  return fail("too many segments");
}
