import { describe, expect, it } from "vitest";
import {
  PIXELS,
  PLANTED,
  type TiffEntry,
  ascii,
  baseTiffEntries,
  blob,
  contains,
  enc,
  indexOfBytes,
  leakyTiff,
  long,
  pointer,
  short,
  sortByTag,
  tiffFile,
} from "./image-fixtures";
import { stripImageMetadata } from "./strip-image-metadata";

const TIFF = "image/tiff";
const IFD0_ENTRIES_AT = 10; // header (8) + entry count (2)
const ENTRY_BYTES = 12;
const VALUE_FIELD_AT = 8;

const stripped = (bytes: Uint8Array): Uint8Array => {
  const result = stripImageMetadata(bytes, TIFF);
  expect(result.kind).toBe("stripped");
  if (result.kind !== "stripped") throw new Error("unreachable");
  return result.bytes;
};

const cleanTiff = (be: boolean): Uint8Array =>
  tiffFile(sortByTag([...baseTiffEntries(be), short(0x112, 6, be)]), be);

const patchU32 = (bytes: Uint8Array, at: number, value: number, be: boolean): Uint8Array => {
  const copy = new Uint8Array(bytes);
  copy.set(
    be
      ? [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
      : [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24],
    at,
  );
  return copy;
};

const entryCountOf = (bytes: Uint8Array, be: boolean): number =>
  be
    ? ((bytes[8] as number) << 8) | (bytes[9] as number)
    : (bytes[8] as number) | ((bytes[9] as number) << 8);

/** Offset of the value field of `tag` in IFD0 of a file built from `entries` (the builder keeps the caller's order). */
const valueFieldOf = (entries: readonly TiffEntry[], tag: number): number =>
  IFD0_ENTRIES_AT + ENTRY_BYTES * entries.findIndex((e) => e.tag === tag) + VALUE_FIELD_AT;

describe("stripImageMetadata: TIFF", () => {
  it.each([
    ["little-endian", false],
    ["big-endian", true],
  ])(
    "scrubs GPS, Exif, XMP and descriptive tags from a %s TIFF in place, keeping size, pixels, Orientation and ICC",
    (_name, be) => {
      const input = leakyTiff(be);
      const before = Array.from(input);
      const out = stripped(input);
      expect(Array.from(input)).toEqual(before);
      expect(out.length).toBe(input.length);
      for (const secret of [
        PLANTED.description,
        PLANTED.make,
        PLANTED.software,
        PLANTED.gps,
        PLANTED.xmp,
        "2026:12:13",
      ]) {
        expect(contains(out, secret)).toBe(false);
      }
      // pixel data is at the same offset and identical; so is the ICC blob
      expect(indexOfBytes(out, PIXELS)).toBe(indexOfBytes(input, PIXELS));
      expect(indexOfBytes(out, [1, 2, 3, 4, 5, 6, 7, 8])).toBe(
        indexOfBytes(input, [1, 2, 3, 4, 5, 6, 7, 8]),
      );
      // description, make, software, datetime, xmp, exif and gps pointers are gone; Orientation stays
      expect(entryCountOf(out, be)).toBe(entryCountOf(input, be) - 7);
      // every byte of a removed string is now zero
      const at = indexOfBytes(input, enc(PLANTED.description));
      expect(Array.from(out.subarray(at, at + PLANTED.description.length))).toEqual(
        new Array(PLANTED.description.length).fill(0),
      );
    },
  );

  it("is idempotent", () => {
    for (const be of [false, true]) {
      const out = stripped(leakyTiff(be));
      const again = stripImageMetadata(out, TIFF);
      expect(again.kind).toBe("unchanged");
      if (again.kind === "unchanged") expect(Array.from(again.bytes)).toEqual(Array.from(out));
    }
  });

  it("returns a TIFF with only structural tags unchanged", () => {
    for (const be of [false, true]) {
      expect(stripImageMetadata(cleanTiff(be), TIFF).kind).toBe("unchanged");
    }
  });

  it("refuses a tag outside the structural and removable sets (it could hide anything)", () => {
    const unknown = tiffFile(sortByTag([...baseTiffEntries(false), long(0x9999, 5, false)]));
    expect(stripImageMetadata(unknown, TIFF).kind).toBe("unparseable");
  });

  it("refuses BigTIFF, a bad magic number and a file with no IFD", () => {
    expect(
      stripImageMetadata(new Uint8Array([0x49, 0x49, 0x2b, 0, 8, 0, 0, 0, 0, 0, 0, 0]), TIFF).kind,
    ).toBe("unparseable");
    expect(
      stripImageMetadata(new Uint8Array([0x49, 0x49, 0x2c, 0, 8, 0, 0, 0, 0, 0, 0, 0]), TIFF).kind,
    ).toBe("unparseable");
    expect(stripImageMetadata(new Uint8Array([0x49, 0x49, 0x2a, 0, 0, 0, 0, 0]), TIFF).kind).toBe(
      "unparseable",
    );
  });

  it("refuses offsets that point outside the file or into the header", () => {
    const base = leakyTiff(false);
    expect(stripImageMetadata(patchU32(base, 4, base.length + 100, false), TIFF).kind).toBe(
      "unparseable",
    );
    expect(stripImageMetadata(patchU32(base, 4, 4, false), TIFF).kind).toBe("unparseable");
    const entries = sortByTag([...baseTiffEntries(false), ascii(0x10e, "out-of-line")]);
    const bad = patchU32(tiffFile(entries), valueFieldOf(entries, 0x10e), 0xfffffff0, false);
    expect(stripImageMetadata(bad, TIFF).kind).toBe("unparseable");
  });

  it("refuses an IFD chain that loops back on itself", () => {
    const base = cleanTiff(false);
    const nextAt = IFD0_ENTRIES_AT + ENTRY_BYTES * entryCountOf(base, false);
    expect(stripImageMetadata(patchU32(base, nextAt, 8, false), TIFF).kind).toBe("unparseable");
  });

  it("refuses a removable value that overlaps the pixel data (zeroing it would destroy the image)", () => {
    const entries = sortByTag([...baseTiffEntries(false), ascii(0x10e, "overlap")]);
    const file = tiffFile(entries);
    const bad = patchU32(file, valueFieldOf(entries, 0x10e), indexOfBytes(file, PIXELS), false);
    expect(stripImageMetadata(bad, TIFF).kind).toBe("unparseable");
  });

  it("refuses a sub-IFD pointer that points back at IFD0", () => {
    const entries = sortByTag([...baseTiffEntries(false), pointer(0x8825, [short(0x1, 1, false)])]);
    const bad = patchU32(tiffFile(entries), valueFieldOf(entries, 0x8825), 8, false);
    expect(stripImageMetadata(bad, TIFF).kind).toBe("unparseable");
  });

  it("refuses every truncation of a valid TIFF", () => {
    for (const be of [false, true]) {
      const input = leakyTiff(be);
      for (let length = 0; length < input.length; length += 1) {
        expect(stripImageMetadata(input.subarray(0, length), TIFF).kind).toBe("unparseable");
      }
    }
  });

  it("refuses a huge entry count without scanning past the file", () => {
    const huge = new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0xff, 0xff, 1, 2, 3, 4]);
    expect(stripImageMetadata(huge, TIFF).kind).toBe("unparseable");
  });

  it("scrubs an XMP blob and leaves everything else byte-identical", () => {
    const input = tiffFile(
      sortByTag([...baseTiffEntries(false), blob(0x2bc, new Array(40).fill(1))]),
    );
    const out = stripped(input);
    expect(out.length).toBe(input.length);
    expect(indexOfBytes(out, PIXELS)).toBe(indexOfBytes(input, PIXELS));
    expect(contains(out, "\u0001\u0001\u0001\u0001")).toBe(false);
  });
});
