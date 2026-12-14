// TIFF: an in-place scrub. The file keeps its size and every offset, so the pixel data is never touched.
//
// REMOVED from every IFD in the chain: the GPS, Exif and Interoperability IFD pointers and SubIFDs (the sub-IFDs they point at are
// zeroed with everything they reference), XMP (0x02BC), IPTC (0x83BB), Photoshop (0x8649, 0x935C), PrintIM (0xC4A5), the Windows XP
// tags, DocumentName, ImageDescription, Make, Model, PageName, Software, DateTime, Artist, HostComputer and Copyright. A removed
// entry is taken out of its table (the entries after it move up so the table stays sorted, the count drops, the freed tail is
// zeroed) and the bytes its value pointed at are zeroed.
// The pixel data of a removed sub-IFD (its strips, tiles and JPEG thumbnail) is zeroed with it.
// KEPT: the baseline structural tags, Orientation (0x0112) and the ICC profile (0x8773); a kept tag is never ASCII and carries at
// most 1 KiB (ColorMap, JPEGTables and ICC have their own ceilings).
// REFUSED: any other tag (it could hide anything), the same tag twice in one IFD, BigTIFF, an unknown field type, an offset outside
// the file or inside the header, a loop, an exhausted entry budget (about size/12), more than 2^18 strip, tile and pointer values in
// the whole file (the work and the memory of reading offsets arrays), and a removal that would write over bytes that must stay (pixel data, a kept
// value, a kept table, another table). The post-check re-plans the OUTPUT and requires nothing left to remove and every zeroed byte zero.
//
// Residual (accepted, as for the M36 validator): bytes no IFD references, such as an appended blob, are not tracked.
import { fail, u16, u32 } from "./bytes";

const IFD_ENTRY_BYTES = 12;
const HEADER_BYTES = 8;
const BUDGET_SLACK = 16;
const MAX_SUB_IFD_DEPTH = 4;
const MAX_POINTER_TARGETS = 256;
/**
 * Strip, tile and IFD-pointer values read across the WHOLE file: bounds both the memory an offsets array can take and the work
 * (several IFDs, or repeated entries, can name the same big array, so a per-array limit is not a limit on the file).
 */
const MAX_TOTAL_SEGMENTS = 1 << 18;
/** Largest value region of a kept tag (a scalar or a short list); the tags below override it. */
const MAX_KEPT_VALUE_BYTES = 1024;
const TAG_COLOR_MAP = 0x140;
const TAG_JPEG_TABLES = 0x15b;
const TAG_ICC = 0x8773;
const TAG_JPEG_FORMAT = 0x201;
const TAG_JPEG_FORMAT_LENGTH = 0x202;
const TYPE_ASCII = 2;
const TYPE_BYTE = 1;
const TYPE_UNDEFINED = 7;
const KEPT_VALUE_LIMITS: Readonly<Record<number, number>> = {
  [TAG_COLOR_MAP]: 3 * 65536 * 2,
  [TAG_JPEG_TABLES]: 65536,
  [TAG_ICC]: 4 * 1024 * 1024,
};
const INLINE_VALUE_BYTES = 4;
const VALUE_FIELD_AT = 8;

const TAG_STRIP_OFFSETS = 0x111;
const TAG_STRIP_BYTE_COUNTS = 0x117;
const TAG_TILE_OFFSETS = 0x144;
const TAG_TILE_BYTE_COUNTS = 0x145;
const TAG_SUB_IFDS = 0x14a;
const TYPE_SHORT = 3;
const TYPE_LONG = 4;
const TYPE_IFD = 13;

/** Field type -> bytes per value. */
const TYPE_BYTES: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
};

/** Baseline structural tags plus Orientation and ICC. */
const KEEP_TAGS = new Set([
  0xfe, 0xff, 0x100, 0x101, 0x102, 0x103, 0x106, 0x107, 0x108, 0x109, 0x10a, 0x111, 0x112, 0x115,
  0x116, 0x117, 0x118, 0x119, 0x11a, 0x11b, 0x11c, 0x11e, 0x11f, 0x122, 0x123, 0x124, 0x125, 0x128,
  0x129, 0x12d, 0x13d, 0x13e, 0x13f, 0x140, 0x142, 0x143, 0x144, 0x145, 0x146, 0x147, 0x148, 0x14c,
  0x14e, 0x150, 0x152, 0x153, 0x156, 0x15b, 0x211, 0x212, 0x213, 0x214, 0x8773,
]);

/** Descriptive or identifying tags: the entry goes and its value bytes are zeroed. */
const REMOVE_TAGS = new Set([
  0x10d, 0x10e, 0x10f, 0x110, 0x11d, 0x131, 0x132, 0x13b, 0x13c, 0x2bc, 0x8298, 0x83bb, 0x8649,
  0x935c, 0xc4a5, 0x9c9b, 0x9c9c, 0x9c9d, 0x9c9e, 0x9c9f,
]);

/** GPS (0x8825), Exif (0x8769), Interoperability (0xA005), SubIFDs (0x014A): removed together with the IFDs they point at. */
const POINTER_TAGS = new Set([0x8825, 0x8769, 0xa005, TAG_SUB_IFDS]);

interface Range {
  readonly start: number;
  readonly end: number; // exclusive
}

interface TablePlan {
  readonly at: number;
  readonly count: number;
  readonly keptEntries: readonly number[];
}

interface Plan {
  /** Bytes that must stay as they are. */
  readonly protect: Range[];
  /** Bytes to zero (values of removed entries, whole sub-IFDs). */
  readonly zero: Range[];
  /** Tables whose entries are compacted. */
  readonly tables: TablePlan[];
  readonly removed: number;
}

/** Sort and union the ranges (empty ones dropped): a list of disjoint ranges in order. */
function merge(ranges: readonly Range[]): Range[] {
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    } else merged.push(range);
  }
  return merged;
}

/** Do two lists of disjoint, sorted ranges share any byte? */
function intersects(a: readonly Range[], b: readonly Range[]): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i] as Range;
    const right = b[j] as Range;
    if (left.end <= right.start) i += 1;
    else if (right.end <= left.start) j += 1;
    else return true;
  }
  return false;
}

/** Are the ranges, once sorted, pairwise disjoint? */
function pairwiseDisjoint(ranges: readonly Range[]): boolean {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  return sorted.every((range, i) => i === 0 || range.start >= (sorted[i - 1] as Range).end);
}

const isPixelArrayTag = (tag: number): boolean =>
  tag === TAG_STRIP_OFFSETS ||
  tag === TAG_STRIP_BYTE_COUNTS ||
  tag === TAG_TILE_OFFSETS ||
  tag === TAG_TILE_BYTE_COUNTS;

/**
 * A kept tag carries a bounded, typed value: never ASCII, at most a small scalar or list (ColorMap, JPEGTables and the ICC
 * profile have their own ceilings), and the ICC profile only as BYTE or UNDEFINED. Otherwise free text could ride in a "structural" tag.
 */
function keptValueOk(tag: number, type: number, region: Range | null): boolean {
  if (type === TYPE_ASCII) return false;
  if (isPixelArrayTag(tag)) return true; // typed SHORT/LONG and counted against the file-wide segment budget when read
  if (tag === TAG_ICC && type !== TYPE_BYTE && type !== TYPE_UNDEFINED) return false;
  const limit = KEPT_VALUE_LIMITS[tag] ?? MAX_KEPT_VALUE_BYTES;
  return region === null || region.end - region.start <= limit;
}

/** The pixel data of one IFD: strips or tiles, [offset, offset + byteCount) each (to the end of the file when no counts are given). */
function pixelRanges(arrays: ReadonlyMap<number, readonly number[]>, n: number): Range[] {
  const ranges: Range[] = [];
  const pairs: ReadonlyArray<readonly [number, number]> = [
    [TAG_STRIP_OFFSETS, TAG_STRIP_BYTE_COUNTS],
    [TAG_TILE_OFFSETS, TAG_TILE_BYTE_COUNTS],
  ];
  for (const [offsetsTag, countsTag] of pairs) {
    const offsets = arrays.get(offsetsTag);
    if (!offsets) continue;
    const counts = arrays.get(countsTag);
    offsets.forEach((start, i) => {
      const length = counts && counts.length === offsets.length ? (counts[i] as number) : n - start;
      if (start + length > n) fail("pixel data runs past the end of the file");
      ranges.push({ start, end: start + length });
    });
  }
  return ranges;
}

function planTiff(bytes: Uint8Array): Plan {
  const n = bytes.length;
  if (n < HEADER_BYTES) return fail("too short for a TIFF header");
  const little = bytes[0] === 0x49 && bytes[1] === 0x49;
  if (!little && !(bytes[0] === 0x4d && bytes[1] === 0x4d)) return fail("not a TIFF");
  if (u16(bytes, 2, little) !== 42) return fail("not a classic TIFF (BigTIFF is refused)");

  const protect: Range[] = [{ start: 0, end: HEADER_BYTES }];
  const zero: Range[] = [];
  const tables: TablePlan[] = [];
  const seenTables = new Set<number>();
  // Total entries scanned across ALL IFDs: overlapping IFDs at different offsets would otherwise be quadratic.
  let budget = Math.floor(n / IFD_ENTRY_BYTES) + BUDGET_SLACK;
  let removed = 0;

  /** Validate an IFD table at `at`; returns its entry count and where its next-IFD pointer is. */
  const openTable = (at: number): { count: number; next: number } => {
    if (at < HEADER_BYTES || seenTables.has(at)) return fail("IFD offset out of range or repeated");
    seenTables.add(at);
    const count = u16(bytes, at, little);
    const next = at + 2 + count * IFD_ENTRY_BYTES;
    if (next + 4 > n) return fail("IFD runs past the end of the file");
    budget -= count + 1;
    if (budget < 0) return fail("IFD entry budget exhausted");
    return { count, next };
  };

  /** The value region of an entry (null when the value sits inline in the entry). */
  const valueRegion = (entry: number, type: number, count: number): Range | null => {
    const unit = TYPE_BYTES[type];
    if (unit === undefined) return fail("unknown field type");
    const size = unit * count;
    if (size <= INLINE_VALUE_BYTES) return null;
    const start = u32(bytes, entry + VALUE_FIELD_AT, little);
    if (start < HEADER_BYTES || start + size > n) return fail("value offset out of range");
    return { start, end: start + size };
  };

  let segmentBudget = MAX_TOTAL_SEGMENTS;
  const readUints = (entry: number, type: number, count: number, limit: number): number[] => {
    if (type !== TYPE_SHORT && type !== TYPE_LONG) return fail("offset array is not SHORT or LONG");
    if (count > limit) return fail("too many offsets");
    segmentBudget -= count;
    if (segmentBudget < 0) return fail("too many strips, tiles or pointers in the file");
    const unit = type === TYPE_SHORT ? 2 : 4;
    const region = valueRegion(entry, type, count);
    const base = region ? region.start : entry + VALUE_FIELD_AT;
    const values: number[] = [];
    for (let i = 0; i < count; i += 1) {
      values.push(unit === 2 ? u16(bytes, base + i * 2, little) : u32(bytes, base + i * 4, little));
    }
    return values;
  };

  /** Sub-IFD offsets an entry points at (a pointer tag: one LONG/IFD, or an array for SubIFDs). */
  const pointerTargets = (entry: number, tag: number, type: number, count: number): number[] => {
    if (type !== TYPE_LONG && type !== TYPE_IFD) return fail("IFD pointer with a wrong field type");
    if (tag !== TAG_SUB_IFDS && count !== 1) return fail("IFD pointer with a wrong count");
    return readUints(entry, TYPE_LONG, count, MAX_POINTER_TARGETS).filter((offset) => offset !== 0);
  };

  /** Zero a whole sub-IFD, the values it references, the sub-IFDs it points at and the IFDs chained after it. */
  const zeroIfd = (at: number, depth: number): void => {
    if (depth > MAX_SUB_IFD_DEPTH) fail("sub-IFDs nested too deeply");
    const { count, next } = openTable(at);
    zero.push({ start: at, end: next + 4 });
    const arrays = new Map<number, number[]>();
    const thumbnail: { offset?: number; length?: number } = {};
    for (let i = 0; i < count; i += 1) {
      const entry = at + 2 + i * IFD_ENTRY_BYTES;
      const tag = u16(bytes, entry, little);
      const type = u16(bytes, entry + 2, little);
      const valueCount = u32(bytes, entry + 4, little);
      const region = valueRegion(entry, type, valueCount);
      if (region) zero.push(region);
      if (isPixelArrayTag(tag))
        arrays.set(tag, readUints(entry, type, valueCount, MAX_TOTAL_SEGMENTS));
      if (tag === TAG_JPEG_FORMAT) thumbnail.offset = u32(bytes, entry + VALUE_FIELD_AT, little);
      if (tag === TAG_JPEG_FORMAT_LENGTH)
        thumbnail.length = u32(bytes, entry + VALUE_FIELD_AT, little);
      if (POINTER_TAGS.has(tag)) {
        for (const target of pointerTargets(entry, tag, type, valueCount))
          zeroIfd(target, depth + 1);
      }
    }
    // A removed IFD's own pixel data (a preview or a stale thumbnail) goes with it.
    for (const range of pixelRanges(arrays, n)) zero.push(range);
    if (thumbnail.offset !== undefined && thumbnail.length !== undefined) {
      if (thumbnail.offset < HEADER_BYTES || thumbnail.offset + thumbnail.length > n) {
        fail("thumbnail runs outside the file");
      }
      zero.push({ start: thumbnail.offset, end: thumbnail.offset + thumbnail.length });
    }
    const chained = u32(bytes, next, little);
    if (chained !== 0) zeroIfd(chained, depth + 1);
  };

  let ifd = u32(bytes, 4, little);
  if (ifd === 0) return fail("no IFD");
  while (ifd !== 0) {
    const { count, next } = openTable(ifd);
    const keptEntries: number[] = [];
    const arrays = new Map<number, number[]>();
    const tagsHere = new Set<number>();
    for (let i = 0; i < count; i += 1) {
      const entry = ifd + 2 + i * IFD_ENTRY_BYTES;
      const tag = u16(bytes, entry, little);
      const type = u16(bytes, entry + 2, little);
      const valueCount = u32(bytes, entry + 4, little);
      if (tagsHere.has(tag)) return fail("the same tag twice in one IFD");
      tagsHere.add(tag);
      const region = valueRegion(entry, type, valueCount);
      if (KEEP_TAGS.has(tag)) {
        if (!keptValueOk(tag, type, region))
          return fail("a kept tag with a value it should not have");
        keptEntries.push(entry);
        if (region) protect.push(region);
        if (isPixelArrayTag(tag)) {
          arrays.set(tag, readUints(entry, type, valueCount, MAX_TOTAL_SEGMENTS));
        }
      } else if (REMOVE_TAGS.has(tag)) {
        removed += 1;
        if (region) zero.push(region);
      } else if (POINTER_TAGS.has(tag)) {
        removed += 1;
        if (region) zero.push(region);
        for (const target of pointerTargets(entry, tag, type, valueCount)) zeroIfd(target, 1);
      } else {
        return fail("a tag that is neither structural nor removable");
      }
    }
    if (keptEntries.length === count) protect.push({ start: ifd, end: next + 4 });
    else tables.push({ at: ifd, count, keptEntries });
    for (const range of merge(pixelRanges(arrays, n))) protect.push(range);
    ifd = u32(bytes, next, little);
  }
  return { protect, zero, tables, removed };
}

/** The scrubbed TIFF, or the SAME array when there is nothing to remove. Throws UnparseableImage on anything it cannot account for. */
export function stripTiff(bytes: Uint8Array): Uint8Array {
  const plan = planTiff(bytes);
  if (plan.removed === 0 && plan.zero.length === 0) return bytes;

  const little = bytes[0] === 0x49;
  const zero = merge(plan.zero);
  const rewritten = plan.tables.map((t) => ({
    start: t.at,
    end: t.at + 2 + t.count * IFD_ENTRY_BYTES + 4,
  }));
  // Rewritten tables and zeroed regions must not overlap each other, nor anything that must stay.
  if (!pairwiseDisjoint(rewritten) || intersects(zero, merge(rewritten))) {
    return fail("a removal overlaps a table that is being rewritten");
  }
  if (intersects(merge(plan.protect), merge([...zero, ...rewritten]))) {
    return fail("a removal would overwrite bytes that must stay");
  }

  const out = new Uint8Array(bytes);
  for (const table of plan.tables) {
    const kept = table.keptEntries.length;
    out[table.at] = little ? kept & 0xff : kept >> 8;
    out[table.at + 1] = little ? kept >> 8 : kept & 0xff;
    let at = table.at + 2;
    for (const entry of table.keptEntries) {
      out.set(bytes.subarray(entry, entry + IFD_ENTRY_BYTES), at);
      at += IFD_ENTRY_BYTES;
    }
    const oldNext = table.at + 2 + table.count * IFD_ENTRY_BYTES;
    out.set(bytes.subarray(oldNext, oldNext + 4), at);
    out.fill(0, at + 4, oldNext + 4);
  }
  for (const range of zero) out.fill(0, range.start, range.end);

  // Post-check: nothing left to remove, and every byte that was meant to be zero is.
  const again = planTiff(out);
  if (again.removed !== 0 || again.zero.length !== 0) return fail("post-check: metadata remains");
  for (const range of zero) {
    if (out.subarray(range.start, range.end).some((b) => b !== 0)) {
      return fail("post-check: a removed region is not zero");
    }
  }
  return out;
}
