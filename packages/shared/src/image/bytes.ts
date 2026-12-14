// Bounds-checked byte readers for the image stripper. Every read goes through `u8`, which throws on any index outside the
// buffer, so a hostile offset can never read out of bounds: it surfaces as `UnparseableImage` and the caller refuses the image.

export class UnparseableImage extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnparseableImage";
  }
}

export function fail(reason: string): never {
  throw new UnparseableImage(reason);
}

export function u8(bytes: Uint8Array, at: number): number {
  if (!Number.isInteger(at) || at < 0 || at >= bytes.length) return fail("read out of bounds");
  return bytes[at] as number;
}

export function u16(bytes: Uint8Array, at: number, little: boolean): number {
  const a = u8(bytes, at);
  const b = u8(bytes, at + 1);
  return little ? a | (b << 8) : (a << 8) | b;
}

export function u32(bytes: Uint8Array, at: number, little: boolean): number {
  const a = u8(bytes, at);
  const b = u8(bytes, at + 1);
  const c = u8(bytes, at + 2);
  const d = u8(bytes, at + 3);
  return (
    (little ? a | (b << 8) | (c << 16) | (d << 24) : (a << 24) | (b << 16) | (c << 8) | d) >>> 0
  );
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Does `text` (ASCII) start at `at` and end at or before `end`? */
export function asciiAt(bytes: Uint8Array, at: number, text: string, end: number): boolean {
  if (at + text.length > end || at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}
