// apps/backend/src/modules/36-messaging/attachments/attachment-strip.ts — M36 server-side image metadata strip: the pure decision.
//
// Wraps `stripImageMetadata` (`@chartwarden/shared/image-metadata`). The stripper itself is synchronous and never throws; this
// only turns its result into what the scan step does with the uploaded bytes:
//   keep         nothing to remove (or not an image): deliver the stored object as it is
//   rewrite      store these bytes (and their sha256) in place of the uploaded ones
//   unparseable  the stripper cannot account for the image (including a declared type that disagrees with the bytes, and a
//                truncated image): the caller quarantines it as `image-metadata-unparseable`
import { createHash } from "node:crypto";
import { stripImageMetadata } from "@chartwarden/shared/image-metadata";

export type AttachmentStripPlan =
  | { readonly kind: "keep" }
  | { readonly kind: "rewrite"; readonly bytes: Uint8Array; readonly sha256Hex: string }
  | { readonly kind: "unparseable" };

const KEEP: AttachmentStripPlan = { kind: "keep" };
const UNPARSEABLE: AttachmentStripPlan = { kind: "unparseable" };

/** The only image kinds the stripper rewrites; any other type is left to the scanner and never refused here. */
const STRIPPABLE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/tiff",
]);

export function planAttachmentStrip(bytes: Uint8Array, mimeType: string): AttachmentStripPlan {
  if (!STRIPPABLE_MIME_TYPES.has(mimeType.trim().toLowerCase())) return KEEP;
  const result = stripImageMetadata(bytes, mimeType);
  if (result.kind === "unparseable") return UNPARSEABLE;
  if (result.kind === "unchanged") return KEEP;
  return {
    kind: "rewrite",
    bytes: result.bytes,
    sha256Hex: createHash("sha256").update(result.bytes).digest("hex"),
  };
}
