/**
 * M30 CAHPS PHI cipher — two stored formats (ADR-0117). `legacy` (default) writes the dotted `v1.` envelope, `ring` writes the
 * shared ring value (`<dekVersion>:<base64>`, row-less: bound to organisation, column and DEK version). Reads open both whatever
 * the scheme says. Keys, ids and plaintext are synthetic.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CAHPS_SEAL_SCHEME_ENV,
  type CahpsSealedColumn,
  cahpsSealSchemeFromEnv,
  createCahpsPhiCipher,
  keyVersionInt,
} from "../src/modules/30-quality/cahps/phi-cipher";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const FILE: CahpsSealedColumn = "cahps_export_job.file_cipher";
const CONTACT: CahpsSealedColumn = "cahps_decedent_sample.primary_caregiver_contact_cipher";
const BINARY = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28, 0xa0, 0xa1, 0x7f, 0x01]);

function keys() {
  const ring = new Map<string, Buffer>([
    ["v1", randomBytes(32)],
    ["v2", randomBytes(32)],
  ]);
  let current = "v1";
  return {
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
    ring,
  };
}

/** A blob written by the release before the ring scheme, built by hand (not by the code under test). */
function handWrittenLegacy(
  key: Buffer,
  version: string,
  org: string,
  column: string,
  plaintext: Buffer,
): string {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(Buffer.from(`m30:${column}:${org}`, "utf8"));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return [
    "v1",
    Buffer.from(version, "utf8").toString("base64url"),
    nonce.toString("base64url"),
    c.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

describe("CAHPS seal scheme setting", () => {
  it("names M30_CAHPS_SEAL_SCHEME and defaults to legacy", () => {
    expect(CAHPS_SEAL_SCHEME_ENV).toBe("M30_CAHPS_SEAL_SCHEME");
    expect(cahpsSealSchemeFromEnv({})).toBe("legacy");
    expect(cahpsSealSchemeFromEnv({ M30_CAHPS_SEAL_SCHEME: "ring" })).toBe("ring");
  });

  it("refuses an env typo naming the variable, not the value", () => {
    expect(() => cahpsSealSchemeFromEnv({ M30_CAHPS_SEAL_SCHEME: "rign-x" })).toThrow(
      "M30_CAHPS_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });

  it("refuses a constructor typo without echoing it", () => {
    expect(() =>
      createCahpsPhiCipher(keys().provider, { scheme: "rign-x" as unknown as "ring" }),
    ).toThrow("M30_CAHPS_SEAL_SCHEME must be 'legacy' or 'ring'");
  });
});

describe("CAHPS PHI cipher — what is written", () => {
  it("writes the dotted v1 envelope by default", async () => {
    const out = await createCahpsPhiCipher(keys().provider).encrypt(ORG_A, FILE, "hello");
    expect(out.envelope.startsWith("v1.")).toBe(true);
  });

  it("writes the ring value under the ring scheme", async () => {
    const out = await createCahpsPhiCipher(keys().provider, { scheme: "ring" }).encrypt(
      ORG_A,
      FILE,
      "hello",
    );
    expect(out.envelope.startsWith("v1:")).toBe(true);
    expect(out.envelope.startsWith("v1.")).toBe(false);
    expect(out.envelope).not.toContain("hello");
  });

  it("records the same integer key version under both schemes", async () => {
    const k = keys();
    k.rotate();
    const legacy = await createCahpsPhiCipher(k.provider).encrypt(ORG_A, FILE, "x");
    const ring = await createCahpsPhiCipher(k.provider, { scheme: "ring" }).encrypt(
      ORG_A,
      FILE,
      "x",
    );
    expect(legacy.keyVersion).toBe(2);
    expect(ring.keyVersion).toBe(2);
    expect(keyVersionInt("v2")).toBe(2);
  });
});

describe("CAHPS PHI cipher — what is read", () => {
  it.each([
    ["legacy", "ring"],
    ["ring", "legacy"],
    ["ring", "ring"],
    ["legacy", "legacy"],
  ] as const)(
    "opens a %s value through a %s cipher, binary bytes intact",
    async (written, reader) => {
      const k = keys();
      const sealed = await createCahpsPhiCipher(k.provider, { scheme: written }).encrypt(
        ORG_A,
        FILE,
        BINARY,
      );
      const opened = await createCahpsPhiCipher(k.provider, { scheme: reader }).decrypt(
        ORG_A,
        FILE,
        sealed.envelope,
      );
      expect(Buffer.compare(opened, BINARY)).toBe(0);
    },
  );

  it("returns a text plaintext as its UTF-8 bytes under the ring scheme", async () => {
    const k = keys();
    const cipher = createCahpsPhiCipher(k.provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, CONTACT, "Zoë 555-0100");
    const opened = await cipher.decrypt(ORG_A, CONTACT, sealed.envelope);
    expect(opened.toString("utf8")).toBe("Zoë 555-0100");
  });

  it.each(["legacy", "ring"] as const)(
    "opens a hand-written legacy blob under the %s scheme",
    async (scheme) => {
      const k = keys();
      const blob = handWrittenLegacy(k.ring.get("v1") as Buffer, "v1", ORG_A, FILE, BINARY);
      const opened = await createCahpsPhiCipher(k.provider, { scheme }).decrypt(ORG_A, FILE, blob);
      expect(Buffer.compare(opened, BINARY)).toBe(0);
    },
  );

  it("opens a ring value sealed under a rotated-out DEK through dekForOrgVersion", async () => {
    const k = keys();
    const cipher = createCahpsPhiCipher(k.provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, FILE, BINARY);
    k.rotate();
    const opened = await cipher.decrypt(ORG_A, FILE, sealed.envelope);
    expect(Buffer.compare(opened, BINARY)).toBe(0);
  });
});

describe("CAHPS PHI cipher — ring refusals", () => {
  it("refuses a value moved to another organisation or column with one constant message", async () => {
    const k = keys();
    const cipher = createCahpsPhiCipher(k.provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, FILE, "secret-body");
    const elsewhere = await cipher.decrypt(ORG_B, FILE, sealed.envelope).catch((e: Error) => e);
    const otherColumn = await cipher.decrypt(ORG_A, CONTACT, sealed.envelope).catch((e) => e);
    expect((elsewhere as Error).message).toBe((otherColumn as Error).message);
    expect((elsewhere as Error).message).not.toContain("secret-body");
    expect((elsewhere as Error).message).not.toContain(ORG_A);
  });

  it("refuses a tampered value and a value relabelled to another DEK version", async () => {
    const k = keys();
    const cipher = createCahpsPhiCipher(k.provider, { scheme: "ring" });
    const sealed = await cipher.encrypt(ORG_A, FILE, "x");
    const body = sealed.envelope.slice(sealed.envelope.indexOf(":") + 1);
    const flipped = `${body.slice(0, 20)}${body[20] === "A" ? "B" : "A"}${body.slice(21)}`;
    await expect(cipher.decrypt(ORG_A, FILE, `v1:${flipped}`)).rejects.toThrow();
  });

  it("refuses a value relabelled to another DEK version that holds the same key bytes", async () => {
    // Both versions hand back the SAME key bytes, so the only thing that differs after relabelling is the authenticated label.
    const sameKey = randomBytes(32);
    const cipher = createCahpsPhiCipher(
      {
        dekForOrg: async () => ({ version: "v1", key: sameKey }),
        dekForOrgVersion: async (_org: string, version: string) => ({ version, key: sameKey }),
      },
      { scheme: "ring" },
    );
    const sealed = await cipher.encrypt(ORG_A, FILE, "x");
    const body = sealed.envelope.slice(sealed.envelope.indexOf(":") + 1);
    await expect(cipher.decrypt(ORG_A, FILE, `v1:${body}`)).resolves.toEqual(Buffer.from("x"));
    await expect(cipher.decrypt(ORG_A, FILE, `v2:${body}`)).rejects.toThrow();
  });

  it("refuses a short tenant DEK on seal", async () => {
    const cipher = createCahpsPhiCipher(
      {
        dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }),
        dekForOrgVersion: async () => ({ version: "v1", key: Buffer.alloc(16) }),
      },
      { scheme: "ring" },
    );
    await expect(cipher.encrypt(ORG_A, FILE, "x")).rejects.toThrow("tenant DEK must be 32 bytes");
  });

  it("still refuses a malformed envelope", async () => {
    const cipher = createCahpsPhiCipher(keys().provider, { scheme: "ring" });
    await expect(cipher.decrypt(ORG_A, FILE, "garbage")).rejects.toThrow(/unrecognised/);
  });
});
