import { createHash } from "node:crypto";
import {
  CLEAN_SEGMENTS,
  COMMENT,
  IDAT,
  IEND,
  IHDR,
  PLANTED,
  XMP,
  contains,
  enc,
  exifSegment,
  jpegOf,
  leakyTiff,
  pngChunk,
  pngChunkTypes,
  pngOf,
} from "@chartwarden/shared/image-fixtures";
import { describe, expect, it } from "vitest";
import {
  attachmentObjectKey,
  attachmentObjectKeysToDestroy,
  strippedAttachmentObjectKey,
} from "./attachment-policy";
import { planAttachmentStrip } from "./attachment-strip";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("planAttachmentStrip", () => {
  it("rewrites a JPEG that carries Exif, XMP and a comment, and the output holds none of it", () => {
    const original = jpegOf([...CLEAN_SEGMENTS, exifSegment(1, false), XMP, COMMENT]);
    const plan = planAttachmentStrip(original, "image/jpeg");
    expect(plan.kind).toBe("rewrite");
    if (plan.kind !== "rewrite") return;
    for (const planted of [PLANTED.make, PLANTED.xmp, PLANTED.comment]) {
      expect(contains(plan.bytes, planted)).toBe(false);
    }
    expect(contains(plan.bytes, "Exif")).toBe(false);
    expect(plan.sha256Hex).toBe(sha256(plan.bytes));
    expect(plan.bytes.length).toBeLessThan(original.length);
  });

  it("rewrites a JPEG whose Exif sits after the end marker", () => {
    const plan = planAttachmentStrip(
      jpegOf(CLEAN_SEGMENTS, [0xff, 0xe1, 0, 8, ...enc("Exif\0\0")]),
      "image/jpeg",
    );
    expect(plan.kind).toBe("rewrite");
    if (plan.kind === "rewrite") expect(contains(plan.bytes, "Exif")).toBe(false);
  });

  it("rewrites a PNG with eXIf and text chunks and keeps the pixel chunks", () => {
    const plan = planAttachmentStrip(
      pngOf(
        IHDR,
        pngChunk("eXIf", enc(`MM\0*${PLANTED.gps}`)),
        pngChunk("tEXt", enc(`k\0${PLANTED.text}`)),
        IDAT,
        IEND,
      ),
      "image/png",
    );
    expect(plan.kind).toBe("rewrite");
    if (plan.kind !== "rewrite") return;
    expect(pngChunkTypes(plan.bytes)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(contains(plan.bytes, PLANTED.gps)).toBe(false);
    expect(contains(plan.bytes, PLANTED.text)).toBe(false);
  });

  it("rewrites a TIFF that has a GPS pointer, in either byte order", () => {
    for (const original of [leakyTiff(false), leakyTiff(true)]) {
      const plan = planAttachmentStrip(original, "image/tiff");
      expect(plan.kind).toBe("rewrite");
      if (plan.kind !== "rewrite") continue;
      expect(contains(plan.bytes, PLANTED.make)).toBe(false);
      expect(contains(plan.bytes, PLANTED.description)).toBe(false);
      expect(plan.bytes.length).toBe(original.length); // a TIFF keeps its offsets and size
    }
  });

  it("keeps an image that is already clean, and a rewrite is idempotent", () => {
    expect(planAttachmentStrip(jpegOf(CLEAN_SEGMENTS), "image/jpeg").kind).toBe("keep");
    expect(planAttachmentStrip(pngOf(IHDR, IDAT, IEND), "image/png").kind).toBe("keep");
    const plan = planAttachmentStrip(jpegOf([...CLEAN_SEGMENTS, XMP]), "image/jpeg");
    if (plan.kind !== "rewrite") throw new Error("expected a rewrite");
    expect(planAttachmentStrip(plan.bytes, "image/jpeg").kind).toBe("keep");
  });

  it("refuses a mislabelled image", () => {
    expect(planAttachmentStrip(jpegOf(CLEAN_SEGMENTS), "image/png").kind).toBe("unparseable");
    expect(planAttachmentStrip(pngOf(IHDR, IDAT, IEND), "image/jpeg").kind).toBe("unparseable");
  });

  it("refuses a truncated image", () => {
    const whole = jpegOf(CLEAN_SEGMENTS);
    expect(planAttachmentStrip(whole.subarray(0, whole.length - 6), "image/jpeg").kind).toBe(
      "unparseable",
    );
    const png = pngOf(IHDR, IDAT, IEND);
    expect(planAttachmentStrip(png.subarray(0, png.length - 5), "image/png").kind).toBe(
      "unparseable",
    );
  });

  it("leaves a non-image type alone", () => {
    expect(planAttachmentStrip(new Uint8Array(enc("%PDF-1.4")), "application/pdf").kind).toBe(
      "keep",
    );
  });
});

describe("strippedAttachmentObjectKey", () => {
  it("is deterministic, ids only, and never the uploaded key", () => {
    const stripped = strippedAttachmentObjectKey("channel-1", "attachment-1");
    expect(stripped).toBe(strippedAttachmentObjectKey("channel-1", "attachment-1"));
    expect(stripped).not.toBe(attachmentObjectKey("channel-1", "attachment-1"));
    expect(stripped).toBe("messaging/channel-1/attachment-1-stripped");
  });
});

describe("attachmentObjectKeysToDestroy", () => {
  it("names the recorded key and its sibling from either side", () => {
    const uploaded = attachmentObjectKey("channel-1", "attachment-1");
    const stripped = strippedAttachmentObjectKey("channel-1", "attachment-1");
    expect(attachmentObjectKeysToDestroy(uploaded)).toEqual([uploaded, stripped]);
    expect(attachmentObjectKeysToDestroy(stripped)).toEqual([stripped, uploaded]);
  });
});
