import { describe, expect, it } from "vitest";
import {
  DHT,
  DQT,
  IDAT,
  IEND,
  IHDR,
  PLANTED,
  SOF,
  enc,
  indexOfBytes,
  jpegOf,
  jpegSegment,
  pngChunk,
  pngOf,
} from "./image-fixtures";
import { stripImageMetadata } from "./strip-image-metadata";

const JPEG = "image/jpeg";
const PNG = "image/png";
const TIFF = "image/tiff";

const kindOf = (bytes: Uint8Array, mime: string): string => stripImageMetadata(bytes, mime).kind;

describe("hostile JPEG: kept segments are exactly the structure their marker defines", () => {
  it("refuses a run of thousands of tiny kept segments instead of holding a view for each", () => {
    const dri = jpegSegment(0xdd, [0, 0]);
    expect(kindOf(jpegOf([SOF, ...new Array(5000).fill(dri)]), JPEG)).toBe("unparseable");
  });

  it("refuses a quantization table segment with bytes after its tables", () => {
    const padded = jpegSegment(0xdb, [...new Array(65).fill(1), ...enc(PLANTED.xmp)]);
    expect(kindOf(jpegOf([padded, DHT, SOF]), JPEG)).toBe("unparseable");
  });

  it("refuses a Huffman table segment with bytes after its symbols", () => {
    const padded = jpegSegment(0xc4, [0, 2, ...new Array(15).fill(0), 7, 8, ...enc(PLANTED.xmp)]);
    expect(kindOf(jpegOf([DQT, padded, SOF]), JPEG)).toBe("unparseable");
  });

  it("refuses a frame header longer than its component count says", () => {
    const padded = jpegSegment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0, ...enc(PLANTED.xmp)]);
    expect(kindOf(jpegOf([DQT, DHT, padded]), JPEG)).toBe("unparseable");
  });

  it("refuses a restart-interval segment that is not 2 bytes", () => {
    const wide = jpegSegment(0xdd, enc(PLANTED.xmp));
    expect(kindOf(jpegOf([DQT, DHT, SOF, wide]), JPEG)).toBe("unparseable");
  });

  it("still accepts the well-formed segments", () => {
    expect(kindOf(jpegOf([DQT, DHT, SOF, jpegSegment(0xdd, [0, 4])]), JPEG)).toBe("unchanged");
  });
});

describe("hostile PNG: kept chunks have the length their type defines", () => {
  const phys = pngChunk("pHYs", [0, 0, 0, 1, 0, 0, 0, 1, 1]);

  it("refuses an IEND chunk that carries a payload", () => {
    const loaded = pngOf(IHDR, IDAT, pngChunk("IEND", enc(PLANTED.xmp)));
    expect(kindOf(loaded, PNG)).toBe("unparseable");
  });

  it("refuses an ancillary chunk of the wrong length", () => {
    const wrong = pngChunk("pHYs", [...new Array(9).fill(0), ...enc(PLANTED.xmp)]);
    expect(kindOf(pngOf(IHDR, wrong, IDAT, IEND), PNG)).toBe("unparseable");
  });

  it("refuses an ancillary chunk that appears twice", () => {
    expect(kindOf(pngOf(IHDR, phys, phys, IDAT, IEND), PNG)).toBe("unparseable");
  });

  it("never grows the file, however many tiny chunks it holds", () => {
    const tiny = pngChunk("IDAT", []);
    const many = pngOf(IHDR, ...new Array(100_000).fill(tiny), IDAT, IEND);
    const result = stripImageMetadata(many, PNG);
    expect(result.kind).not.toBe("unparseable");
    if (result.kind !== "unparseable") expect(result.bytes.length).toBeLessThanOrEqual(many.length);
  });
});

/** A little-endian TIFF header, then the given bytes from offset 8. */
const littleTiff = (rest: number[]): Uint8Array =>
  new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, ...rest]);
const le32 = (value: number): number[] => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  value >>> 24,
];
/** One 12-byte IFD entry. */
const entry = (tag: number, type: number, count: number, value: number): number[] => [
  tag & 0xff,
  tag >> 8,
  type,
  0,
  ...le32(count),
  ...le32(value),
];
const SHORT = 3;
const LONG = 4;
const ASCII = 2;

describe("hostile TIFF", () => {
  it("refuses the same tag twice in one IFD", () => {
    const twice = littleTiff([
      2,
      0,
      ...entry(0x100, SHORT, 1, 1),
      ...entry(0x100, SHORT, 1, 1),
      0,
      0,
      0,
      0,
    ]);
    expect(kindOf(twice, TIFF)).toBe("unparseable");
  });

  it("refuses IFDs that all name the same big strip-offsets array, within a time bound", () => {
    const arrayAt = 44;
    const arrayBytes = new Array(200_000 * 4).fill(0);
    const ifd = (next: number): number[] => [
      1,
      0,
      ...entry(0x111, LONG, 200_000, arrayAt),
      ...le32(next),
    ];
    const one = littleTiff([...ifd(0), ...new Array(18).fill(0), ...arrayBytes]);
    const two = littleTiff([...ifd(26), ...ifd(0), ...arrayBytes]);
    expect(kindOf(one, TIFF)).toBe("unchanged");
    const started = Date.now();
    expect(kindOf(two, TIFF)).toBe("unparseable");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("refuses a kept tag that carries text", () => {
    const text = enc(`${PLANTED.xmp}${"x".repeat(60)}`);
    const dressed = littleTiff([
      1,
      0,
      ...entry(0x100, ASCII, text.length, 26),
      0,
      0,
      0,
      0,
      ...text,
    ]);
    expect(kindOf(dressed, TIFF)).toBe("unparseable");
  });

  it("zeroes the thumbnail a removed sub-IFD pointed at, and keeps the pixel data", () => {
    const pixelsAt = 62;
    const subAt = 66;
    const thumbAt = 96;
    const thumb = [0xde, 0xad, 0xbe, 0xef, 0x55];
    const bytes = littleTiff([
      4,
      0,
      ...entry(0x100, SHORT, 1, 1),
      ...entry(0x111, LONG, 1, pixelsAt),
      ...entry(0x117, LONG, 1, 4),
      ...entry(0x8769, LONG, 1, subAt),
      0,
      0,
      0,
      0,
      1,
      2,
      3,
      4, // the pixel data, at 62
      2,
      0,
      ...entry(0x201, LONG, 1, thumbAt),
      ...entry(0x202, LONG, 1, thumb.length),
      0,
      0,
      0,
      0,
      ...thumb,
    ]);
    const result = stripImageMetadata(bytes, TIFF);
    expect(result.kind).toBe("stripped");
    if (result.kind !== "stripped") return;
    expect([...result.bytes.subarray(pixelsAt, pixelsAt + 4)]).toEqual([1, 2, 3, 4]);
    expect(result.bytes.subarray(subAt).every((b) => b === 0)).toBe(true);
    expect(indexOfBytes(result.bytes, thumb)).toBe(-1);
  });
});
