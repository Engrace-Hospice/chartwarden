import { describe, expect, it } from "vitest";
import {
  ADOBE,
  CLEAN_SEGMENTS,
  COMMENT,
  DHT,
  DQT,
  EOI,
  ICC,
  IDAT,
  IDAT2,
  IEND,
  IHDR,
  IPTC,
  JFIF,
  JFIF_WITH_THUMBNAIL,
  MPF,
  PLANTED,
  SCAN_AND_END,
  SOF,
  XMP,
  contains,
  enc,
  exifSegment,
  indexOfBytes,
  jpegOf,
  jpegSegment,
  leakyTiff,
  pngChunk,
  pngChunkTypes,
  pngOf,
} from "./image-fixtures";
import { stripImageMetadata } from "./strip-image-metadata";

const JPEG = "image/jpeg";
const PNG = "image/png";
const TIFF = "image/tiff";
const MAX_GROWTH = 40;

/** The synthesized Exif block the stripper writes to keep Orientation (36 bytes, big-endian). */
const orientationBlock = (value: number): number[] => [
  0xff,
  0xe1,
  0x00,
  0x22,
  ...enc("Exif\0\0"),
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
];

const stripped = (bytes: Uint8Array, mime: string): Uint8Array => {
  const result = stripImageMetadata(bytes, mime);
  expect(result.kind).toBe("stripped");
  if (result.kind !== "stripped") throw new Error("unreachable");
  return result.bytes;
};

/** Everything from the first occurrence of `needle` to the end. */
const sliceFrom = (bytes: Uint8Array, needle: number[]): number[] => {
  const at = indexOfBytes(bytes, needle);
  expect(at).toBeGreaterThanOrEqual(0);
  return Array.from(bytes.subarray(at));
};

describe("stripImageMetadata: dispatch", () => {
  it("leaves a non-image type alone and returns the same bytes", () => {
    const pdf = new Uint8Array(enc("%PDF-1.7 anything"));
    const result = stripImageMetadata(pdf, "application/pdf");
    expect(result.kind).toBe("unchanged");
    if (result.kind === "unchanged") expect(result.bytes).toBe(pdf);
  });

  it("refuses an image type it cannot strip rather than passing it through", () => {
    expect(stripImageMetadata(new Uint8Array([1, 2, 3]), "image/heic").kind).toBe("unparseable");
    expect(stripImageMetadata(new Uint8Array([1, 2, 3]), "image/webp").kind).toBe("unparseable");
  });

  it("refuses bytes that are not the declared format (a PNG labelled JPEG, and the reverse)", () => {
    expect(stripImageMetadata(pngOf(IHDR, IDAT, IEND), JPEG).kind).toBe("unparseable");
    expect(stripImageMetadata(jpegOf(CLEAN_SEGMENTS), PNG).kind).toBe("unparseable");
    expect(stripImageMetadata(jpegOf(CLEAN_SEGMENTS), TIFF).kind).toBe("unparseable");
  });

  it("refuses an empty image", () => {
    for (const mime of [JPEG, PNG, TIFF]) {
      expect(stripImageMetadata(new Uint8Array(0), mime).kind).toBe("unparseable");
    }
  });
});

describe("stripImageMetadata: JPEG", () => {
  it("returns a clean JPEG unchanged", () => {
    expect(stripImageMetadata(jpegOf(CLEAN_SEGMENTS), JPEG).kind).toBe("unchanged");
  });

  it("strips GPS Exif, XMP, IPTC, comment, MPF, JFIF thumbnail and trailing data, keeping the scan verbatim", () => {
    const input = jpegOf(
      [JFIF_WITH_THUMBNAIL, exifSegment(1, false), XMP, IPTC, COMMENT, MPF, ICC, DQT, DHT, SOF],
      enc(PLANTED.trailer),
    );
    const out = stripped(input, JPEG);
    for (const secret of [
      PLANTED.make,
      PLANTED.gps,
      PLANTED.xmp,
      PLANTED.iptc,
      PLANTED.comment,
      PLANTED.trailer,
      "Exif",
      "MPF",
    ]) {
      expect(contains(out, secret)).toBe(false);
    }
    expect(sliceFrom(out, SCAN_AND_END)).toEqual(SCAN_AND_END);
    expect(Array.from(out.subarray(0, 2))).toEqual([0xff, 0xd8]);
    // the JFIF header survives without its thumbnail: 16-byte segment, thumbnail width/height 0
    const jfifAt = indexOfBytes(out, [0xff, 0xe0]);
    expect(Array.from(out.subarray(jfifAt, jfifAt + 18))).toEqual([
      0xff,
      0xe0,
      0x00,
      0x10,
      ...enc("JFIF\0"),
      1,
      1,
      0,
      0,
      1,
      0,
      1,
      0,
      0,
    ]);
    expect(out.length).toBeLessThanOrEqual(input.length + MAX_GROWTH);
  });

  it.each([
    ["little-endian Exif", false],
    ["big-endian Exif", true],
  ])("keeps only Orientation from %s (a synthesized 36-byte block, no GPS)", (_name, bigEndian) => {
    for (const orientation of [2, 3, 6, 8]) {
      const out = stripped(
        jpegOf([JFIF, exifSegment(orientation, bigEndian), DQT, DHT, SOF]),
        JPEG,
      );
      expect(indexOfBytes(out, orientationBlock(orientation))).toBeGreaterThan(0);
      expect(contains(out, PLANTED.make)).toBe(false);
      expect(contains(out, PLANTED.gps)).toBe(false);
      expect(sliceFrom(out, SCAN_AND_END)).toEqual(SCAN_AND_END);
    }
  });

  it("writes no Exif at all when Orientation is 1 or out of range", () => {
    for (const orientation of [1, 0, 9, 300]) {
      const out = stripped(jpegOf([JFIF, exifSegment(orientation, false), DQT, DHT, SOF]), JPEG);
      expect(indexOfBytes(out, enc("Exif"))).toBe(-1);
    }
  });

  it("drops an Exif segment whose offsets are malformed instead of reading out of bounds", () => {
    const bogus = jpegSegment(0xe1, [
      ...enc("Exif\0\0"),
      0x4d,
      0x4d,
      0,
      0x2a,
      0xff,
      0xff,
      0xff,
      0xf0,
    ]);
    const hugeCount = jpegSegment(0xe1, [
      ...enc("Exif\0\0"),
      0x49,
      0x49,
      0x2a,
      0,
      8,
      0,
      0,
      0,
      0xff,
      0xff,
    ]);
    const truncatedEntry = jpegSegment(0xe1, [
      ...enc("Exif\0\0"),
      0x49,
      0x49,
      0x2a,
      0,
      8,
      0,
      0,
      0,
      1,
      0,
      0x12,
      1,
    ]);
    for (const exif of [bogus, hugeCount, truncatedEntry]) {
      const out = stripped(jpegOf([JFIF, exif, DQT, DHT, SOF]), JPEG);
      expect(indexOfBytes(out, enc("Exif"))).toBe(-1);
    }
  });

  it("keeps the Adobe APP14 segment (CMYK/YCCK needs it) and the ICC profile", () => {
    const out = stripped(jpegOf([ADOBE, ICC, COMMENT, DQT, DHT, SOF]), JPEG);
    expect(indexOfBytes(out, ADOBE)).toBeGreaterThan(0);
    expect(indexOfBytes(out, ICC)).toBeGreaterThan(0);
    expect(contains(out, PLANTED.comment)).toBe(false);
  });

  it("keeps multi-scan (progressive) data and restart markers verbatim", () => {
    const firstScan = jpegSegment(0xda, [1, 1, 0, 0, 63, 0]);
    const secondScan = [
      ...jpegSegment(0xda, [1, 2, 0, 0, 63, 0]),
      9,
      8,
      0xff,
      0x00,
      7,
      0xff,
      0xd3,
      6,
    ];
    const input = new Uint8Array([
      0xff,
      0xd8,
      ...[JFIF, COMMENT, DQT, DHT, jpegSegment(0xc2, [8, 0, 1, 0, 1, 1, 1, 0x11, 0])].flat(),
      ...firstScan,
      1,
      2,
      3,
      ...DHT,
      ...secondScan,
      ...EOI,
    ]);
    const out = stripped(input, JPEG);
    expect(contains(out, PLANTED.comment)).toBe(false);
    const inAt = indexOfBytes(input, firstScan);
    expect(sliceFrom(out, firstScan)).toEqual(Array.from(input.subarray(inAt)));
  });

  it("is idempotent and never mutates its input", () => {
    const input = jpegOf(
      [JFIF_WITH_THUMBNAIL, exifSegment(6, true), XMP, IPTC, COMMENT, MPF, ICC, DQT, DHT, SOF],
      enc(PLANTED.trailer),
    );
    const before = Array.from(input);
    const out = stripped(input, JPEG);
    expect(Array.from(input)).toEqual(before);
    const again = stripImageMetadata(out, JPEG);
    expect(again.kind).toBe("unchanged");
    if (again.kind === "unchanged") expect(Array.from(again.bytes)).toEqual(Array.from(out));
  });

  it("refuses a JPEG that is truncated before its end-of-image marker, at every length", () => {
    const input = jpegOf([JFIF, exifSegment(6, false), XMP, COMMENT, ICC, DQT, DHT, SOF]);
    for (let length = 0; length < input.length; length += 1) {
      expect(stripImageMetadata(input.subarray(0, length), JPEG).kind).toBe("unparseable");
    }
  });

  it("refuses a JPEG with no scan, a reserved marker, a nested SOI, junk between segments, or a scan before the frame", () => {
    const noScan = new Uint8Array([0xff, 0xd8, ...JFIF, ...SOF, ...EOI]);
    const reserved = jpegOf([JFIF, jpegSegment(0x05, [1, 2]), DQT, DHT, SOF]);
    const nested = jpegOf([JFIF, [0xff, 0xd8], DQT, DHT, SOF]);
    const junk = jpegOf([JFIF, [0x12, 0x34, 0x56], DQT, DHT, SOF]);
    const scanBeforeFrame = new Uint8Array([0xff, 0xd8, ...JFIF, ...SCAN_AND_END]);
    for (const bad of [noScan, reserved, nested, junk, scanBeforeFrame]) {
      expect(stripImageMetadata(bad, JPEG).kind).toBe("unparseable");
    }
  });

  it("refuses a segment whose declared length runs past the end of the file or is below 2", () => {
    const tooLong = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2, 3, 0xff, 0xd9]);
    const tooShort = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x01, 0xff, 0xd9]);
    expect(stripImageMetadata(tooLong, JPEG).kind).toBe("unparseable");
    expect(stripImageMetadata(tooShort, JPEG).kind).toBe("unparseable");
  });

  it("does not mistake a thumbnail inside an APP segment for a second image", () => {
    const thumbInApp = jpegSegment(0xe1, [...enc("Exif\0\0"), 0xff, 0xd8, 0xff, 0xd9]);
    const out = stripped(jpegOf([JFIF, thumbInApp, DQT, DHT, SOF]), JPEG);
    expect(indexOfBytes(out, [0xff, 0xe1])).toBe(-1);
  });
});

describe("stripImageMetadata: PNG", () => {
  const pngIn = (...extra: number[][]) => pngOf(IHDR, ...extra, IDAT, IDAT2, IEND);

  it("returns a clean PNG unchanged", () => {
    const clean = pngOf(IHDR, pngChunk("gAMA", [0, 0, 0, 1]), IDAT, IEND);
    expect(stripImageMetadata(clean, PNG).kind).toBe("unchanged");
  });

  it("drops text, XMP (iTXt), eXIf, tIME, unknown ancillary chunks and data after IEND, keeping chunks byte-for-byte", () => {
    const input = new Uint8Array([
      ...pngOf(
        IHDR,
        pngChunk("tEXt", enc(`Comment\0${PLANTED.text}`)),
        pngChunk("PLTE", [1, 2, 3, 4, 5, 6]),
        pngChunk("iTXt", enc(`XML:com.adobe.xmp\0\0\0\0\0<x:${PLANTED.xmp}/>`)),
        pngChunk("tRNS", [255]),
        pngChunk("gAMA", [0, 0, 1, 2]),
        pngChunk("cHRM", new Array(32).fill(1)),
        pngChunk("sRGB", [0]),
        pngChunk("iCCP", [...enc("p\0"), 0, 1, 2]),
        pngChunk("sBIT", [8]),
        pngChunk("pHYs", [0, 0, 0, 1, 0, 0, 0, 1, 1]),
        pngChunk("bKGD", [0, 1]),
        pngChunk("eXIf", [...enc("MM\0*"), ...enc(PLANTED.gps)]),
        pngChunk("zTXt", enc(`k\0\0${PLANTED.text}`)),
        pngChunk("tIME", [7, 234, 12, 13, 1, 2, 3]),
        pngChunk("abCd", enc(PLANTED.text)),
        IDAT,
        IDAT2,
        IEND,
      ),
      ...enc(PLANTED.trailer),
    ]);
    const out = stripped(input, PNG);
    expect(pngChunkTypes(out)).toEqual([
      "IHDR",
      "PLTE",
      "tRNS",
      "gAMA",
      "cHRM",
      "sRGB",
      "iCCP",
      "sBIT",
      "pHYs",
      "bKGD",
      "IDAT",
      "IDAT",
      "IEND",
    ]);
    for (const secret of [PLANTED.text, PLANTED.xmp, PLANTED.gps, PLANTED.trailer, "tIME"]) {
      expect(contains(out, secret)).toBe(false);
    }
    // the pixel chunks, wrong CRCs included, are the original bytes
    expect(indexOfBytes(out, [...IDAT, ...IDAT2, ...IEND])).toBeGreaterThan(0);
    expect(out.length).toBeLessThanOrEqual(input.length);
  });

  it("keeps APNG animation chunks", () => {
    const input = pngIn(
      pngChunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]),
      pngChunk("fcTL", new Array(26).fill(0)),
      pngChunk("fdAT", [0, 0, 0, 1, 5, 5]),
      pngChunk("tEXt", enc(PLANTED.text)),
    );
    expect(pngChunkTypes(stripped(input, PNG))).toEqual([
      "IHDR",
      "acTL",
      "fcTL",
      "fdAT",
      "IDAT",
      "IDAT",
      "IEND",
    ]);
  });

  it("is idempotent and never mutates its input", () => {
    const input = pngIn(
      pngChunk("tEXt", enc(PLANTED.text)),
      pngChunk("tIME", [1, 2, 3, 4, 5, 6, 7]),
    );
    const before = Array.from(input);
    const out = stripped(input, PNG);
    expect(Array.from(input)).toEqual(before);
    expect(stripImageMetadata(out, PNG).kind).toBe("unchanged");
  });

  it("refuses an unknown critical chunk, a missing IHDR/IDAT/IEND, a bad chunk type and every truncation", () => {
    const unknownCritical = pngIn(pngChunk("ZZZZ", [1]));
    const noIend = pngOf(IHDR, IDAT);
    const noIdat = pngOf(IHDR, IEND);
    const noIhdr = pngOf(IDAT, IEND);
    const badType = pngIn(pngChunk("t\u0001XT", [1]));
    for (const bad of [unknownCritical, noIend, noIdat, noIhdr, badType]) {
      expect(stripImageMetadata(bad, PNG).kind).toBe("unparseable");
    }
    const full = pngIn(pngChunk("tEXt", enc(PLANTED.text)));
    for (let length = 0; length < full.length - IEND.length; length += 1) {
      expect(stripImageMetadata(full.subarray(0, length), PNG).kind).toBe("unparseable");
    }
  });

  it("refuses a chunk length that runs past the end of the file", () => {
    const bad = new Uint8Array([...pngOf(IHDR), 0xff, 0xff, 0xff, 0xff, ...enc("tEXt"), 1, 2, 3]);
    expect(stripImageMetadata(bad, PNG).kind).toBe("unparseable");
  });
});

describe("stripImageMetadata: TIFF delegation", () => {
  it("strips a TIFF through the same entry point", () => {
    expect(contains(stripped(leakyTiff(false), TIFF), PLANTED.gps)).toBe(false);
  });
});

/** A small deterministic PRNG so a failure reproduces. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("stripImageMetadata: fuzz", () => {
  const corpora: Array<[Uint8Array, string]> = [
    [
      jpegOf(
        [JFIF_WITH_THUMBNAIL, exifSegment(6, false), XMP, IPTC, COMMENT, MPF, ICC, DQT, DHT, SOF],
        enc(PLANTED.trailer),
      ),
      JPEG,
    ],
    [jpegOf([ADOBE, exifSegment(3, true), DQT, DHT, SOF]), JPEG],
    [
      pngOf(IHDR, pngChunk("tEXt", enc(PLANTED.text)), pngChunk("eXIf", [1, 2, 3]), IDAT, IEND),
      PNG,
    ],
    [leakyTiff(false), TIFF],
    [leakyTiff(true), TIFF],
  ];

  it("never throws on truncations, byte flips and splices; every non-refused result is bounded and idempotent", () => {
    const random = mulberry32(0xc0ffee);
    for (const [original, mime] of corpora) {
      let accepted = 0;
      for (let round = 0; round < 1500; round += 1) {
        const mutated = new Uint8Array(original);
        const edits = 1 + Math.floor(random() * 4);
        for (let i = 0; i < edits; i += 1) {
          mutated[Math.floor(random() * mutated.length)] = Math.floor(random() * 256);
        }
        const cut =
          random() < 0.4 ? mutated.subarray(0, Math.floor(random() * mutated.length)) : mutated;
        const snapshot = Array.from(cut);
        const result = stripImageMetadata(cut, mime);
        expect(Array.from(cut)).toEqual(snapshot);
        if (result.kind === "unparseable") continue;
        accepted += 1;
        expect(result.bytes.length).toBeLessThanOrEqual(cut.length + MAX_GROWTH);
        expect(stripImageMetadata(result.bytes, mime).kind).toBe("unchanged");
      }
      // the fuzz must reach the success path, not just the refusals
      expect(accepted).toBeGreaterThan(50);
    }
  });
});
