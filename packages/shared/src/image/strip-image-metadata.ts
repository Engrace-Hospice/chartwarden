// ONE shared, pure function that removes location and descriptive metadata (GPS, Exif, XMP, IPTC, comments, text chunks, thumbnails,
// trailing bytes) from a user-supplied JPEG, PNG or TIFF WITHOUT decoding or re-encoding pixels: it copies the structures that carry
// the picture byte for byte and drops the rest (see strip-jpeg.ts, strip-png.ts, strip-tiff.ts for what each format keeps).
//
//  - Never throws; a malformed image is `unparseable` and the caller refuses or quarantines it. The original bytes are NEVER the
//    fallback for an image this function could not strip.
//  - Never mutates its input; deterministic; O(n); the output is built from slices of the input plus fixed constants.
//  - Every strip is followed by a post-check that re-parses the OUTPUT and confirms no metadata structure is left.
//  - The format is decided from the magic bytes and must agree with the declared MIME type. A MIME type that is `image/*` but not one
//    of the three above is `unparseable` (it cannot be stripped, so it must not pass); any other type is `unchanged`.
import { bytesEqual } from "./bytes";
import { stripJpeg } from "./strip-jpeg";
import { stripPng } from "./strip-png";
import { stripTiff } from "./strip-tiff";

export type StripImageResult =
  | { readonly kind: "stripped" | "unchanged"; readonly bytes: Uint8Array }
  | { readonly kind: "unparseable" };

type Format = "jpeg" | "png" | "tiff";

const UNPARSEABLE: StripImageResult = { kind: "unparseable" };
const IMAGE_MIME_FORMAT: Readonly<Record<string, Format>> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/tiff": "tiff",
};
const PNG_SIGNATURE_BYTES = 8;

function sniff(bytes: Uint8Array): Format | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "jpeg";
  if (
    bytes.length >= PNG_SIGNATURE_BYTES &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  const little = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[3] === 0;
  const big = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0;
  // classic or BigTIFF: stripTiff refuses everything but the classic magic number
  if (bytes.length >= 4 && (little || big)) return "tiff";
  return null;
}

const STRIPPERS: Readonly<Record<Format, (bytes: Uint8Array) => Uint8Array>> = {
  jpeg: stripJpeg,
  png: stripPng,
  tiff: stripTiff,
};

export function stripImageMetadata(bytes: Uint8Array, mime: string): StripImageResult {
  const declared = mime.trim().toLowerCase();
  if (!declared.startsWith("image/")) return { kind: "unchanged", bytes };
  const format = IMAGE_MIME_FORMAT[declared];
  if (format === undefined || sniff(bytes) !== format) return UNPARSEABLE;
  try {
    const out = STRIPPERS[format](bytes);
    return out === bytes || bytesEqual(out, bytes)
      ? { kind: "unchanged", bytes }
      : { kind: "stripped", bytes: out };
  } catch {
    // UnparseableImage is the designed refusal; any other fault (a RangeError on a hostile size, an engine limit) is a refusal
    // too, never a pass.
    return UNPARSEABLE;
  }
}
