/**
 * M29 inbound cipher (`hl7_message_inbound.payload_cipher` / `.parsed_segments_cipher`, `external_feed_credential.secret_cipher`):
 * the `legacy` scheme keeps writing the dotted `v1.<dekVersion>.<nonce>.<tag>.<ct>` envelope, the `ring` scheme writes the shared ring
 * value (`<dekVersion>:<base64>`, bound to organisation and column), and reads open both whatever the scheme. Keys, ids and HL7
 * text are synthetic.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { SealUsageError } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import {
  INBOUND_SEAL_SCHEME_ENV,
  type InboundSealedColumn,
  createInboundCipher,
  inboundSealSchemeFromEnv,
  isSealedEnvelope,
} from "../src/modules/29-external-interfaces/inbound/inbound-crypto";

const KEY_V1 = Buffer.alloc(32, 0x11);
const KEY_V2 = Buffer.alloc(32, 0x22);
const ORG = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ORG = "00000000-0000-4000-8000-0000000000b2";
const PAYLOAD_COLUMN: InboundSealedColumn = "hl7_message_inbound.payload";
const SEGMENTS_COLUMN: InboundSealedColumn = "hl7_message_inbound.parsed_segments";
const SECRET_COLUMN: InboundSealedColumn = "external_feed_credential.secret";
const CREDENTIAL_ROW = "00000000-0000-4000-8000-0000000000c1";
const OTHER_CREDENTIAL_ROW = "00000000-0000-4000-8000-0000000000c2";
const HL7 = "MSH|^~\\&|SYNTH|FAC|DEST|FAC|20260101||ORU^R01|C1|P|2.5\rPID|1||SYNTH-0001";

function ringKeys(current = "v2") {
  const byVersion: Record<string, Buffer> = { v1: KEY_V1, v2: KEY_V2 };
  return {
    dekForOrg: async () => ({ version: current, key: byVersion[current] as Buffer }),
    dekForOrgVersion: async (_org: string, version: string) => {
      const key = byVersion[version];
      if (!key) throw new Error("no such DEK version");
      return { version, key };
    },
  };
}

const withScheme = (scheme: "legacy" | "ring", current = "v2") =>
  createInboundCipher(ringKeys(current), { scheme });

/** A row written by the release before this change, built by hand (not by the code under test). */
function handWrittenLegacy(
  plaintext: string,
  column: InboundSealedColumn,
  org: string,
  version: string,
  key: Buffer,
): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`m29:${column}:${org}`, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    "v1",
    version,
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

describe("inbound seal scheme: which format is written", () => {
  it("writes the legacy dotted envelope by default", async () => {
    const sealed = await createInboundCipher(ringKeys()).encrypt(ORG, PAYLOAD_COLUMN, HL7);
    expect(sealed.startsWith("v1.v2.")).toBe(true);
    expect(sealed).not.toContain(":");
  });

  it("writes the legacy dotted envelope under the legacy scheme", async () => {
    const sealed = await withScheme("legacy").encrypt(ORG, PAYLOAD_COLUMN, HL7);
    expect(sealed.startsWith("v1.v2.")).toBe(true);
  });

  it("writes the ring value, with the DEK version before the colon, under the ring scheme", async () => {
    const sealed = await withScheme("ring").encrypt(ORG, PAYLOAD_COLUMN, HL7);
    expect(sealed.startsWith("v2:")).toBe(true);
    expect(sealed.startsWith("v1.")).toBe(false);
    expect(sealed).not.toContain("MSH");
  });
});

describe("inbound seal scheme: reads open both formats", () => {
  it.each(["legacy", "ring"] as const)(
    "a %s value opens through a cipher of either scheme",
    async (writer) => {
      const sealed = await withScheme(writer).encrypt(ORG, SEGMENTS_COLUMN, HL7);
      for (const reader of ["legacy", "ring"] as const) {
        expect(await withScheme(reader).decrypt(ORG, SEGMENTS_COLUMN, sealed)).toBe(HL7);
      }
    },
  );

  it.each(["legacy", "ring"] as const)(
    "a hand-written legacy value opens under the %s scheme",
    async (scheme) => {
      const sealed = handWrittenLegacy(HL7, SECRET_COLUMN, ORG, "v1", KEY_V1);
      expect(await withScheme(scheme).decrypt(ORG, SECRET_COLUMN, sealed)).toBe(HL7);
    },
  );

  it("a ring value sealed under an older DEK version still opens after rotation", async () => {
    const sealed = await withScheme("ring", "v1").encrypt(ORG, PAYLOAD_COLUMN, HL7);
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(await withScheme("ring", "v2").decrypt(ORG, PAYLOAD_COLUMN, sealed)).toBe(HL7);
  });
});

describe("inbound ring value: what it is bound to", () => {
  const cipher = withScheme("ring");

  it("does not open for another organisation", async () => {
    const sealed = await cipher.encrypt(ORG, PAYLOAD_COLUMN, HL7);
    await expect(cipher.decrypt(OTHER_ORG, PAYLOAD_COLUMN, sealed)).rejects.toThrow();
  });

  it("does not open as another column", async () => {
    const sealed = await cipher.encrypt(ORG, PAYLOAD_COLUMN, HL7);
    await expect(cipher.decrypt(ORG, SEGMENTS_COLUMN, sealed)).rejects.toThrow();
    await expect(cipher.decrypt(ORG, SECRET_COLUMN, sealed)).rejects.toThrow();
  });

  it("does not open when the body is altered", async () => {
    const sealed = await cipher.encrypt(ORG, PAYLOAD_COLUMN, HL7);
    const altered = `${sealed.slice(0, -6)}${sealed.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`;
    await expect(cipher.decrypt(ORG, PAYLOAD_COLUMN, altered)).rejects.toThrow();
  });

  it("does not open when relabelled to another DEK version, and says nothing about why", async () => {
    // Both versions hand back the SAME key bytes, so the only thing that differs after relabelling is the authenticated label.
    const sameKey = {
      dekForOrg: async () => ({ version: "v2", key: KEY_V2 }),
      dekForOrgVersion: async (_org: string, version: string) => ({ version, key: KEY_V2 }),
    };
    const sameKeyCipher = createInboundCipher(sameKey, { scheme: "ring" });
    const sealed = await sameKeyCipher.encrypt(ORG, PAYLOAD_COLUMN, HL7);
    expect(await sameKeyCipher.decrypt(ORG, PAYLOAD_COLUMN, sealed)).toBe(HL7);
    const relabelled = `v1${sealed.slice(sealed.indexOf(":"))}`;
    const failure = await sameKeyCipher
      .decrypt(ORG, PAYLOAD_COLUMN, relabelled)
      .catch((e: Error) => e);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("m29 inbound cipher envelope did not open");
    expect((failure as Error).message).not.toContain(ORG);
  });

  it("refuses to seal under a DEK that is not 32 bytes", async () => {
    const short = createInboundCipher(
      { ...ringKeys(), dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }) },
      { scheme: "ring" },
    );
    await expect(short.encrypt(ORG, PAYLOAD_COLUMN, HL7)).rejects.toThrow(/32 bytes/);
  });

  it("refuses to open under a DEK that is not 32 bytes", async () => {
    const sealed = await cipher.encrypt(ORG, PAYLOAD_COLUMN, HL7);
    const short = createInboundCipher(
      {
        ...ringKeys(),
        dekForOrgVersion: async (_o, version) => ({ version, key: Buffer.alloc(16) }),
      },
      { scheme: "ring" },
    );
    await expect(short.decrypt(ORG, PAYLOAD_COLUMN, sealed)).rejects.toThrow(/32 bytes/);
  });
});

// The feed credential bundle is written with a row id the writer generates BEFORE the insert, so under the ring scheme it is bound to
// its row: a same-organisation writer cannot move one feed's sealed bundle into another credential row. The two message columns
// are sealed before their row exists and stay row-less.
describe("inbound ring value: the feed credential column is bound to its row", () => {
  const cipher = withScheme("ring");

  it("opens under the row it was sealed for", async () => {
    const sealed = await cipher.encrypt(ORG, SECRET_COLUMN, HL7, CREDENTIAL_ROW);
    expect(sealed.startsWith("v2:")).toBe(true);
    expect(await cipher.decrypt(ORG, SECRET_COLUMN, sealed, CREDENTIAL_ROW)).toBe(HL7);
  });

  it("does not open under another row, and not without a row id", async () => {
    const sealed = await cipher.encrypt(ORG, SECRET_COLUMN, HL7, CREDENTIAL_ROW);
    await expect(
      cipher.decrypt(ORG, SECRET_COLUMN, sealed, OTHER_CREDENTIAL_ROW),
    ).rejects.toThrow();
    await expect(cipher.decrypt(ORG, SECRET_COLUMN, sealed)).rejects.toThrow(SealUsageError);
  });

  it("refuses to seal without a row id, or with a blank one, as a usage error", async () => {
    await expect(cipher.encrypt(ORG, SECRET_COLUMN, HL7)).rejects.toThrow(SealUsageError);
    await expect(cipher.encrypt(ORG, SECRET_COLUMN, HL7, "  ")).rejects.toThrow(SealUsageError);
  });

  it("does not open for another organisation", async () => {
    const sealed = await cipher.encrypt(ORG, SECRET_COLUMN, HL7, CREDENTIAL_ROW);
    await expect(
      cipher.decrypt(OTHER_ORG, SECRET_COLUMN, sealed, CREDENTIAL_ROW),
    ).rejects.toThrow();
  });

  it("leaves the two message columns row-less: a row id is not part of them", async () => {
    const sealed = await cipher.encrypt(ORG, PAYLOAD_COLUMN, HL7);
    expect(await cipher.decrypt(ORG, PAYLOAD_COLUMN, sealed, CREDENTIAL_ROW)).toBe(HL7);
    const withRow = await cipher.encrypt(ORG, SEGMENTS_COLUMN, HL7, CREDENTIAL_ROW);
    expect(await cipher.decrypt(ORG, SEGMENTS_COLUMN, withRow)).toBe(HL7);
  });

  it("opens a legacy bundle whatever the row id, and the legacy scheme ignores it when writing", async () => {
    const legacy = handWrittenLegacy(HL7, SECRET_COLUMN, ORG, "v1", KEY_V1);
    expect(await cipher.decrypt(ORG, SECRET_COLUMN, legacy, CREDENTIAL_ROW)).toBe(HL7);
    expect(await cipher.decrypt(ORG, SECRET_COLUMN, legacy)).toBe(HL7);
    const written = await withScheme("legacy").encrypt(ORG, SECRET_COLUMN, HL7, CREDENTIAL_ROW);
    expect(written.startsWith("v1.v2.")).toBe(true);
    expect(await withScheme("legacy").decrypt(ORG, SECRET_COLUMN, written)).toBe(HL7);
  });
});

describe("inbound seal scheme: the setting", () => {
  it("is legacy when unset or blank, and reads ring", () => {
    expect(inboundSealSchemeFromEnv({})).toBe("legacy");
    expect(inboundSealSchemeFromEnv({ [INBOUND_SEAL_SCHEME_ENV]: " " })).toBe("legacy");
    expect(inboundSealSchemeFromEnv({ [INBOUND_SEAL_SCHEME_ENV]: "ring" })).toBe("ring");
  });

  it("names the variable, not the value, when the environment has a typo", () => {
    expect(INBOUND_SEAL_SCHEME_ENV).toBe("M29_INBOUND_SEAL_SCHEME");
    expect(() => inboundSealSchemeFromEnv({ [INBOUND_SEAL_SCHEME_ENV]: "rign-x" })).toThrow(
      "M29_INBOUND_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });

  it("refuses a typo handed to the constructor", () => {
    const typo = { scheme: "rign-x" } as unknown as { scheme: "ring" };
    expect(() => createInboundCipher(ringKeys(), typo)).toThrow(
      "M29_INBOUND_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });
});

describe("isSealedEnvelope", () => {
  it("is true for a legacy envelope and for a ring value", async () => {
    expect(isSealedEnvelope(await withScheme("legacy").encrypt(ORG, SECRET_COLUMN, HL7))).toBe(
      true,
    );
    expect(
      isSealedEnvelope(await withScheme("ring").encrypt(ORG, SECRET_COLUMN, HL7, CREDENTIAL_ROW)),
    ).toBe(true);
  });

  it("is false for a sha256 digest, an empty string and text that is neither format", () => {
    expect(isSealedEnvelope("a".repeat(64))).toBe(false);
    expect(isSealedEnvelope("")).toBe(false);
    expect(isSealedEnvelope("not an envelope")).toBe(false);
    expect(isSealedEnvelope("v1.only.three")).toBe(false);
    expect(isSealedEnvelope(":AAAA")).toBe(false);
  });
});
