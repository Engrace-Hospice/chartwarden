/**
 * M31 portal ciphers (reason, telehealth room, PHI) — two stored formats (ADR-0117). `legacy` (default) writes the dotted `v1.`
 * envelope, `ring` writes the shared ring value (`<dekVersion>:<base64>`, row-less: bound to organisation, column and DEK
 * version). One setting, M31_PORTAL_SEAL_SCHEME, covers the three. Reads open both whatever the scheme says. Keys, ids and
 * plaintext are synthetic.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { type RingValueErrors, openRowlessRingValue, splitRingValue } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import {
  PORTAL_SEAL_SCHEME_ENV,
  type PortalPhiColumn,
  createPortalPhiCipher,
  createPortalReasonCipher,
  createPortalRoomCipher,
  portalSealSchemeFromEnv,
} from "../src/modules/31-portal/portal-crypto";
import { PORTAL_UPLOAD_MAX_BYTES } from "../src/modules/31-portal/write-paths/document-upload";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const EMAIL: PortalPhiColumn = "portal_account.email_cipher";
const UPLOAD: PortalPhiColumn = "portal_document_upload.content_cipher";
const BINARY = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28, 0xa0, 0xa1, 0x7f, 0x01]);

function keys() {
  const ring = new Map<string, Buffer>([
    ["v1", randomBytes(32)],
    ["v2", randomBytes(32)],
  ]);
  let current = "v1";
  return {
    ring,
    rotate: () => {
      current = "v2";
    },
    provider: {
      async dekForOrg() {
        return { version: current, key: ring.get(current) as Buffer };
      },
      async dekForOrgVersion(_org: string, version: string) {
        const key = ring.get(version);
        if (!key) throw new Error("unknown DEK version");
        return { version, key };
      },
    },
  };
}

/** Every DEK version hands back the SAME key bytes, so a relabelled value differs only in its authenticated version label. */
function sameKeyProvider() {
  const key = randomBytes(32);
  return {
    async dekForOrg() {
      return { version: "v1", key };
    },
    async dekForOrgVersion(_org: string, version: string) {
      return { version, key };
    },
  };
}

function legacyBlob(
  key: Buffer,
  version: string,
  aad: string,
  plaintext: Buffer,
  encodeVersion: boolean,
): string {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return [
    "v1",
    encodeVersion ? Buffer.from(version, "utf8").toString("base64url") : version,
    nonce.toString("base64url"),
    c.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

const errors: RingValueErrors = {
  keyUnavailable: () => new Error("key"),
  unreadable: () => new Error("unreadable"),
};

describe("portal seal scheme setting", () => {
  it("names M31_PORTAL_SEAL_SCHEME and defaults to legacy", () => {
    expect(PORTAL_SEAL_SCHEME_ENV).toBe("M31_PORTAL_SEAL_SCHEME");
    expect(portalSealSchemeFromEnv({})).toBe("legacy");
    expect(portalSealSchemeFromEnv({ M31_PORTAL_SEAL_SCHEME: "ring" })).toBe("ring");
  });

  it("refuses an env typo naming the variable, not the value", () => {
    expect(() => portalSealSchemeFromEnv({ M31_PORTAL_SEAL_SCHEME: "rign-x" })).toThrow(
      "M31_PORTAL_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });

  it.each([
    ["reason", createPortalReasonCipher],
    ["room", createPortalRoomCipher],
    ["phi", createPortalPhiCipher],
  ] as const)("refuses a constructor typo on the %s cipher without echoing it", (_n, create) => {
    expect(() => create(keys().provider, { scheme: "rign-x" as unknown as "ring" })).toThrow(
      "M31_PORTAL_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });
});

describe("portal reason cipher (write-only)", () => {
  it("writes the dotted v1 envelope by default", async () => {
    const sealed = await createPortalReasonCipher(keys().provider).encrypt(ORG_A, "moved away");
    expect(sealed.startsWith("v1.")).toBe(true);
  });

  it("writes a ring value bound to organisation and column under the ring scheme", async () => {
    const k = keys();
    const sealed = await createPortalReasonCipher(k.provider, { scheme: "ring" }).encrypt(
      ORG_A,
      "moved away",
    );
    const ring = splitRingValue(sealed);
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed).not.toContain("moved away");
    if (!ring) throw new Error("not a ring value");
    const spec = {
      purpose: "m31.portal",
      column: "portal_account.status_change_reason",
      organizationId: ORG_A,
    };
    expect(openRowlessRingValue(ring, k.ring.get("v1") as Buffer, spec, errors)).toBe("moved away");
    expect(() =>
      openRowlessRingValue(
        ring,
        k.ring.get("v1") as Buffer,
        { ...spec, organizationId: ORG_B },
        errors,
      ),
    ).toThrow("unreadable");
  });

  it("has no decrypt", () => {
    expect("decrypt" in createPortalReasonCipher(keys().provider)).toBe(false);
  });

  it("refuses a short tenant DEK on seal under the ring scheme", async () => {
    const cipher = createPortalReasonCipher(
      { dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }) },
      { scheme: "ring" },
    );
    await expect(cipher.encrypt(ORG_A, "x")).rejects.toThrow("tenant DEK must be 32 bytes");
  });
});

describe("portal room cipher", () => {
  it("writes legacy by default and ring under the ring scheme", async () => {
    const k = keys();
    const legacy = await createPortalRoomCipher(k.provider).encrypt(ORG_A, "vendor_room_id", "r1");
    const ring = await createPortalRoomCipher(k.provider, { scheme: "ring" }).encrypt(
      ORG_A,
      "vendor_room_id",
      "r1",
    );
    expect(legacy.startsWith("v1.")).toBe(true);
    expect(ring.startsWith("v1:")).toBe(true);
  });

  it.each([
    ["legacy", "ring"],
    ["ring", "legacy"],
    ["ring", "ring"],
  ] as const)("opens a %s value through a %s cipher", async (written, reader) => {
    const k = keys();
    const sealed = await createPortalRoomCipher(k.provider, { scheme: written }).encrypt(
      ORG_A,
      "vendor_room_url",
      "https://vendor.example/room-é",
    );
    await expect(
      createPortalRoomCipher(k.provider, { scheme: reader }).decrypt(
        ORG_A,
        "vendor_room_url",
        sealed,
      ),
    ).resolves.toBe("https://vendor.example/room-é");
  });

  it.each(["legacy", "ring"] as const)(
    "opens a hand-written legacy blob under %s",
    async (scheme) => {
      const k = keys();
      const blob = legacyBlob(
        k.ring.get("v1") as Buffer,
        "v1",
        `m31:telehealth_visit:vendor_room_id:${ORG_A}`,
        Buffer.from("room-9"),
        false,
      );
      await expect(
        createPortalRoomCipher(k.provider, { scheme }).decrypt(ORG_A, "vendor_room_id", blob),
      ).resolves.toBe("room-9");
    },
  );

  it("opens a ring value sealed under a rotated-out DEK", async () => {
    const k = keys();
    const cipher = createPortalRoomCipher(k.provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, "vendor_room_id", "room-1");
    k.rotate();
    await expect(cipher.decrypt(ORG_A, "vendor_room_id", sealed)).resolves.toBe("room-1");
  });

  it("refuses a ring value moved to another column, organisation or DEK version, and a tampered one", async () => {
    const cipher = createPortalRoomCipher(keys().provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, "vendor_room_id", "secret-room");
    const body = sealed.slice(sealed.indexOf(":") + 1);
    const flipped = `${body.slice(0, 20)}${body[20] === "A" ? "B" : "A"}${body.slice(21)}`;
    const failures = await Promise.all([
      cipher.decrypt(ORG_A, "vendor_room_url", sealed).catch((e: Error) => e.message),
      cipher.decrypt(ORG_B, "vendor_room_id", sealed).catch((e: Error) => e.message),
      cipher.decrypt(ORG_A, "vendor_room_id", `v2:${body}`).catch((e: Error) => e.message),
      cipher.decrypt(ORG_A, "vendor_room_id", `v1:${flipped}`).catch((e: Error) => e.message),
    ]);
    expect(new Set(failures).size).toBe(1);
    expect(failures[0]).not.toContain("secret-room");
    expect(failures[0]).not.toContain(ORG_A);
  });

  it("refuses a room value relabelled to a DEK version that holds the same key bytes", async () => {
    const cipher = createPortalRoomCipher(sameKeyProvider(), { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, "vendor_room_id", "room-1");
    await expect(cipher.decrypt(ORG_A, "vendor_room_id", sealed)).resolves.toBe("room-1");
    const body = sealed.slice(sealed.indexOf(":") + 1);
    await expect(cipher.decrypt(ORG_A, "vendor_room_id", `v2:${body}`)).rejects.toThrow();
  });

  it("still refuses a malformed envelope and a provider that cannot open versioned DEKs", async () => {
    const k = keys();
    const cipher = createPortalRoomCipher(k.provider, { scheme: "ring" });
    await expect(cipher.decrypt(ORG_A, "vendor_room_id", "garbage")).rejects.toThrow(
      /unrecognised/,
    );
    const encryptOnly = createPortalRoomCipher(
      { dekForOrg: k.provider.dekForOrg },
      { scheme: "ring" },
    );
    const sealed = await encryptOnly.encrypt(ORG_A, "vendor_room_id", "room-1");
    await expect(encryptOnly.decrypt(ORG_A, "vendor_room_id", sealed)).rejects.toThrow(
      /versioned DEK/,
    );
  });

  it("refuses a short tenant DEK on seal under the ring scheme", async () => {
    const cipher = createPortalRoomCipher(
      { dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }) },
      { scheme: "ring" },
    );
    await expect(cipher.encrypt(ORG_A, "vendor_room_id", "x")).rejects.toThrow(
      "tenant DEK must be 32 bytes",
    );
  });
});

describe("portal PHI cipher", () => {
  it("writes legacy by default and ring under the ring scheme, with the same integer key version", async () => {
    const k = keys();
    k.rotate();
    const legacy = await createPortalPhiCipher(k.provider).encrypt(ORG_A, EMAIL, "a@example.test");
    const ring = await createPortalPhiCipher(k.provider, { scheme: "ring" }).encrypt(
      ORG_A,
      EMAIL,
      "a@example.test",
    );
    expect(legacy.envelope.startsWith("v1.")).toBe(true);
    expect(ring.envelope.startsWith("v2:")).toBe(true);
    expect(legacy.keyVersion).toBe(2);
    expect(ring.keyVersion).toBe(2);
  });

  it.each([
    ["legacy", "ring"],
    ["ring", "legacy"],
    ["ring", "ring"],
  ] as const)(
    "opens a %s upload through a %s cipher, binary bytes intact",
    async (written, reader) => {
      const k = keys();
      const sealed = await createPortalPhiCipher(k.provider, { scheme: written }).encrypt(
        ORG_A,
        UPLOAD,
        BINARY,
      );
      const opened = await createPortalPhiCipher(k.provider, { scheme: reader }).decrypt(
        ORG_A,
        UPLOAD,
        sealed.envelope,
      );
      expect(Buffer.compare(opened, BINARY)).toBe(0);
    },
  );

  it("returns text as its UTF-8 bytes under the ring scheme", async () => {
    const k = keys();
    const cipher = createPortalPhiCipher(k.provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, EMAIL, "zoë@example.test");
    expect((await cipher.decrypt(ORG_A, EMAIL, sealed.envelope)).toString("utf8")).toBe(
      "zoë@example.test",
    );
  });

  it.each(["legacy", "ring"] as const)(
    "opens a hand-written legacy blob under %s",
    async (scheme) => {
      const k = keys();
      const blob = legacyBlob(
        k.ring.get("v1") as Buffer,
        "v1",
        `m31:${EMAIL}:${ORG_A}`,
        BINARY,
        true,
      );
      const opened = await createPortalPhiCipher(k.provider, { scheme }).decrypt(
        ORG_A,
        EMAIL,
        blob,
      );
      expect(Buffer.compare(opened, BINARY)).toBe(0);
    },
  );

  it("opens a ring value sealed under a rotated-out DEK", async () => {
    const k = keys();
    const cipher = createPortalPhiCipher(k.provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, UPLOAD, BINARY);
    k.rotate();
    expect(Buffer.compare(await cipher.decrypt(ORG_A, UPLOAD, sealed.envelope), BINARY)).toBe(0);
  });

  it("refuses a ring value moved to another column, organisation or DEK version, and a tampered one", async () => {
    const cipher = createPortalPhiCipher(keys().provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, EMAIL, "secret@example.test");
    const body = sealed.envelope.slice(sealed.envelope.indexOf(":") + 1);
    const flipped = `${body.slice(0, 20)}${body[20] === "A" ? "B" : "A"}${body.slice(21)}`;
    const failures = await Promise.all([
      cipher.decrypt(ORG_A, UPLOAD, sealed.envelope).catch((e: Error) => e.message),
      cipher.decrypt(ORG_B, EMAIL, sealed.envelope).catch((e: Error) => e.message),
      cipher.decrypt(ORG_A, EMAIL, `v2:${body}`).catch((e: Error) => e.message),
      cipher.decrypt(ORG_A, EMAIL, `v1:${flipped}`).catch((e: Error) => e.message),
    ]);
    expect(new Set(failures).size).toBe(1);
    expect(failures[0]).not.toContain("secret@example.test");
  });

  it("refuses a PHI value relabelled to a DEK version that holds the same key bytes", async () => {
    const cipher = createPortalPhiCipher(sameKeyProvider(), { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, EMAIL, "a@example.test");
    await expect(cipher.decrypt(ORG_A, EMAIL, sealed.envelope)).resolves.toEqual(
      Buffer.from("a@example.test"),
    );
    const body = sealed.envelope.slice(sealed.envelope.indexOf(":") + 1);
    await expect(cipher.decrypt(ORG_A, EMAIL, `v2:${body}`)).rejects.toThrow();
  });

  it("stores a ring value of the largest allowed upload within about 16/9 of the plaintext, far under the text column limit", async () => {
    // bytes -> base64 text -> sealed -> base64: 16/9 of the plaintext (legacy: 4/3). The columns are unconstrained `text` (1 GiB per value in PostgreSQL).
    const cipher = createPortalPhiCipher(keys().provider, { scheme: "ring" });
    const plaintext = randomBytes(1024 * 1024);
    const sealed = await cipher.encrypt(ORG_A, UPLOAD, plaintext);
    const ratio = sealed.envelope.length / plaintext.byteLength;
    expect(ratio).toBeGreaterThan(1.77);
    expect(ratio).toBeLessThan(1.79);
    const POSTGRES_TEXT_VALUE_LIMIT_BYTES = 1024 * 1024 * 1024;
    expect(PORTAL_UPLOAD_MAX_BYTES * ratio).toBeLessThan(POSTGRES_TEXT_VALUE_LIMIT_BYTES / 8);
  });

  it("still refuses a malformed envelope and a provider that cannot open versioned DEKs", async () => {
    const k = keys();
    const cipher = createPortalPhiCipher(k.provider, { scheme: "ring" });
    await expect(cipher.decrypt(ORG_A, EMAIL, "garbage")).rejects.toThrow(/unrecognised/);
    const encryptOnly = createPortalPhiCipher(
      { dekForOrg: k.provider.dekForOrg },
      { scheme: "ring" },
    );
    const sealed = await encryptOnly.encrypt(ORG_A, EMAIL, "x");
    await expect(encryptOnly.decrypt(ORG_A, EMAIL, sealed.envelope)).rejects.toThrow(
      /versioned DEK/,
    );
  });

  it("refuses a short tenant DEK on seal under the ring scheme", async () => {
    const cipher = createPortalPhiCipher(
      { dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }) },
      { scheme: "ring" },
    );
    await expect(cipher.encrypt(ORG_A, EMAIL, "x")).rejects.toThrow("tenant DEK must be 32 bytes");
  });
});
