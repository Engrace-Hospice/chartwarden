// Hand-built image byte fixtures for the metadata-stripper tests. Nothing here is a real image or real data:
// every marker, chunk and IFD is assembled from literals, and the "secrets" are the fixed marker strings below.

export const enc = (text: string): number[] => Array.from(new TextEncoder().encode(text));

/** Strings planted in the "metadata" of the fixtures; a stripped output must contain none of them. */
export const PLANTED = {
  make: "Acme!",
  gps: "GPSLAT",
  xmp: "xmpmeta-secret",
  iptc: "Photoshop 3.0",
  comment: "comment-secret",
  trailer: "trailer-secret",
  description: "description-secret",
  software: "software-secret",
  text: "text-secret",
} as const;

export const indexOfBytes = (haystack: Uint8Array, needle: number[], from = 0): number => {
  for (let i = from; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((b, j) => haystack[i + j] === b)) return i;
  }
  return -1;
};

export const contains = (haystack: Uint8Array, needle: string): boolean =>
  indexOfBytes(haystack, enc(needle)) >= 0;

// ---------------------------------------------------------------------------------------------------- JPEG

export const jpegSegment = (code: number, payload: number[]): number[] => [
  0xff,
  code,
  (payload.length + 2) >> 8,
  (payload.length + 2) & 0xff,
  ...payload,
];

export const SOS = jpegSegment(0xda, [1, 1, 0, 0, 63, 0]);
/** Entropy-coded data with a stuffed FF00 and a restart marker: must be copied verbatim. */
export const ENTROPY = [1, 2, 0xff, 0x00, 3, 0xff, 0xd0, 4, 0x55, 0xaa];
export const EOI = [0xff, 0xd9];
export const SCAN_AND_END = [...SOS, ...ENTROPY, ...EOI];

export const JFIF = jpegSegment(0xe0, [...enc("JFIF\0"), 1, 1, 1, 0, 72, 0, 72, 0, 0]);
/** JFIF header announcing a 2x2 embedded thumbnail (12 pixel bytes follow). */
export const JFIF_WITH_THUMBNAIL = jpegSegment(0xe0, [
  ...enc("JFIF\0"),
  1,
  1,
  0,
  0,
  1,
  0,
  1,
  2,
  2,
  ...new Array(12).fill(0x77),
]);
export const ICC = jpegSegment(0xe2, [...enc("ICC_PROFILE\0"), 1, 1, 9, 9, 9]);
export const MPF = jpegSegment(0xe2, enc("MPF\0\x01\x02"));
export const DQT = jpegSegment(0xdb, new Array(65).fill(1));
// one table: header, 16 code counts (2 symbols of length 1), then those 2 symbols
export const DHT = jpegSegment(0xc4, [0, 2, ...new Array(15).fill(0), 7, 8]);
export const SOF = jpegSegment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
export const ADOBE = jpegSegment(0xee, [...enc("Adobe"), 0, 100, 0, 0, 0, 0, 2]);
export const XMP = jpegSegment(0xe1, enc(`http://ns.adobe.com/xap/1.0/\0<x:${PLANTED.xmp}/>`));
export const IPTC = jpegSegment(0xed, enc(`${PLANTED.iptc}\0`));
export const COMMENT = jpegSegment(0xfe, enc(PLANTED.comment));

/** SOI + the given segments + SOS + entropy + EOI + optional trailer. */
export const jpegOf = (segments: number[][], trailer: number[] = []): Uint8Array =>
  new Uint8Array([0xff, 0xd8, ...segments.flat(), ...SCAN_AND_END, ...trailer]);

export const CLEAN_SEGMENTS = [JFIF, ICC, DQT, DHT, SOF];

// ------------------------------------------------------------------------------------------ TIFF / Exif

/** One IFD entry for the TIFF builder: an inline value, an out-of-line blob, a pointer to a sub-IFD, or the pixel data. */
export interface TiffEntry {
  readonly tag: number;
  readonly type: number;
  readonly count: number;
  /** Inline value, already in field order (at most 4 bytes). */
  readonly inline?: readonly number[];
  readonly data?: readonly number[];
  readonly ifd?: readonly TiffEntry[];
  readonly pixels?: true;
}

const TYPE_BYTE = 1;
const TYPE_ASCII = 2;
const TYPE_SHORT = 3;
const TYPE_LONG = 4;
const TYPE_RATIONAL = 5;

function u16(value: number, be: boolean): number[] {
  return be ? [value >> 8, value & 0xff] : [value & 0xff, value >> 8];
}
function u32(value: number, be: boolean): number[] {
  return be
    ? [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
    : [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24];
}

export const short = (tag: number, value: number, be: boolean): TiffEntry => ({
  tag,
  type: TYPE_SHORT,
  count: 1,
  inline: [...u16(value, be), 0, 0],
});
export const long = (tag: number, value: number, be: boolean): TiffEntry => ({
  tag,
  type: TYPE_LONG,
  count: 1,
  inline: u32(value, be),
});
export const ascii = (tag: number, text: string): TiffEntry => ({
  tag,
  type: TYPE_ASCII,
  count: text.length + 1,
  data: [...enc(text), 0],
});
export const blob = (tag: number, bytes: number[]): TiffEntry => ({
  tag,
  type: TYPE_BYTE,
  count: bytes.length,
  data: bytes,
});
export const pointer = (tag: number, ifd: readonly TiffEntry[]): TiffEntry => ({
  tag,
  type: TYPE_LONG,
  count: 1,
  ifd,
});
export const rationals3 = (tag: number): TiffEntry => ({
  tag,
  type: TYPE_RATIONAL,
  count: 3,
  data: [...enc(PLANTED.gps), ...new Array(18).fill(7)],
});
export const stripOffsets: TiffEntry = { tag: 0x111, type: TYPE_LONG, count: 1, pixels: true };

/** The pixel bytes the TIFF builder appends and the strip entries point at. */
export const PIXELS = [11, 22, 33, 44, 55, 66, 77, 88];

/**
 * A TIFF stream: header, IFD0, each entry's out-of-line blob or sub-IFD right after its table, pixel data last (when asked).
 * All offsets are relative to the stream start, which is also the body of a JPEG Exif segment.
 */
export function tiffStream(
  entries: readonly TiffEntry[],
  be: boolean,
  withPixels = true,
): number[] {
  const out: number[] = [...(be ? [0x4d, 0x4d, 0, 0x2a] : [0x49, 0x49, 0x2a, 0]), ...u32(8, be)];
  const pixelFields: number[] = [];
  const writeIfd = (list: readonly TiffEntry[]): void => {
    out.push(...u16(list.length, be));
    const first = out.length;
    out.push(...new Array(list.length * 12 + 4).fill(0));
    list.forEach((entry, i) => {
      const at = first + i * 12;
      const field: number[] = [...(entry.inline ?? [])];
      while (field.length < 4) field.push(0);
      if (entry.data) {
        if (out.length % 2 === 1) out.push(0);
        field.splice(0, 4, ...u32(out.length, be));
        out.push(...entry.data);
      } else if (entry.ifd) {
        field.splice(0, 4, ...u32(out.length, be));
        out.splice(
          at,
          12,
          ...u16(entry.tag, be),
          ...u16(entry.type, be),
          ...u32(entry.count, be),
          ...field,
        );
        writeIfd(entry.ifd);
        return;
      } else if (entry.pixels) {
        pixelFields.push(at + 8);
      }
      out.splice(
        at,
        12,
        ...u16(entry.tag, be),
        ...u16(entry.type, be),
        ...u32(entry.count, be),
        ...field,
      );
    });
  };
  writeIfd(entries);
  if (withPixels) {
    if (out.length % 2 === 1) out.push(0);
    const pixelOffset = out.length;
    out.push(...PIXELS);
    for (const at of pixelFields) out.splice(at, 4, ...u32(pixelOffset, be));
  }
  return out;
}

export const tiffFile = (entries: readonly TiffEntry[], be = false): Uint8Array =>
  new Uint8Array(tiffStream(entries, be));

/** The structural entries every valid fixture TIFF needs (4x2 gray, one strip), without Orientation. */
export const baseTiffEntries = (be: boolean): TiffEntry[] => [
  long(0x100, 4, be),
  long(0x101, 2, be),
  short(0x102, 8, be),
  short(0x103, 1, be),
  short(0x106, 1, be),
  stripOffsets,
  short(0x115, 1, be),
  long(0x116, 2, be),
  long(0x117, PIXELS.length, be),
];

export const sortByTag = (entries: TiffEntry[]): TiffEntry[] =>
  [...entries].sort((a, b) => a.tag - b.tag);

const gpsIfd = (): TiffEntry[] =>
  sortByTag([{ tag: 0x1, type: TYPE_ASCII, count: 2, inline: [0x4e, 0, 0, 0] }, rationals3(0x2)]);

/** A TIFF carrying location and descriptive metadata in IFD0, a GPS IFD and an Exif IFD, plus Orientation and an ICC profile. */
export function leakyTiff(be: boolean): Uint8Array {
  const exif = sortByTag([ascii(0x9286, PLANTED.make), blob(0x927c, enc(PLANTED.make))]);
  return tiffFile(
    sortByTag([
      ...baseTiffEntries(be),
      short(0x112, 6, be),
      ascii(0x10e, PLANTED.description),
      ascii(0x10f, PLANTED.make),
      ascii(0x131, PLANTED.software),
      ascii(0x132, "2026:12:13 10:00:00"),
      blob(0x2bc, enc(`<x:${PLANTED.xmp}/>`)),
      pointer(0x8769, exif),
      pointer(0x8825, gpsIfd()),
      blob(0x8773, [1, 2, 3, 4, 5, 6, 7, 8]),
    ]),
    be,
  );
}

/** A JPEG APP1 Exif segment holding Orientation, Make and a GPS IFD. */
export function exifSegment(orientation: number, be: boolean): number[] {
  const stream = tiffStream(
    sortByTag([
      short(0x112, orientation, be),
      ascii(0x10f, PLANTED.make),
      pointer(0x8825, gpsIfd()),
    ]),
    be,
    false,
  );
  return jpegSegment(0xe1, [...enc("Exif\0\0"), ...stream]);
}

// ------------------------------------------------------------------------------------------------- PNG

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A chunk with a deliberately wrong CRC (DEADBEEF): the stripper must copy chunks verbatim, never recompute them. */
export const pngChunk = (type: string, data: number[]): number[] => [
  (data.length >>> 24) & 0xff,
  (data.length >>> 16) & 0xff,
  (data.length >>> 8) & 0xff,
  data.length & 0xff,
  ...enc(type),
  ...data,
  0xde,
  0xad,
  0xbe,
  0xef,
];

export const IHDR = pngChunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
export const IDAT = pngChunk("IDAT", [9, 8, 7, 6, 5, 4, 3]);
export const IDAT2 = pngChunk("IDAT", [1, 1, 2, 3, 5]);
export const IEND = pngChunk("IEND", []);

export const pngOf = (...chunks: number[][]): Uint8Array =>
  new Uint8Array([...PNG_SIGNATURE, ...chunks.flat()]);

/** The type of every chunk, in order. Test helper: assumes a well-formed file. */
export function pngChunkTypes(bytes: Uint8Array): string[] {
  const types: string[] = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const length =
      (bytes[pos] as number) * 2 ** 24 +
      (((bytes[pos + 1] as number) << 16) |
        ((bytes[pos + 2] as number) << 8) |
        (bytes[pos + 3] as number));
    types.push(String.fromCharCode(...bytes.subarray(pos + 4, pos + 8)));
    pos += 12 + length;
  }
  return types;
}
