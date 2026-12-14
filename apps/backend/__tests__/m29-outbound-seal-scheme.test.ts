/**
 * M29 outbound cipher (`hl7_message_outbound.payload_cipher` / `.ack_payload_cipher`): the `legacy` scheme keeps writing the dotted
 * `v1.<dekVersion>.<nonce>.<tag>.<ct>` envelope, the `ring` scheme writes the shared ring value (`<dekVersion>:<base64>`, bound to
 * organisation and column), and reads open both whatever the scheme: a retry on a later worker tick re-reads the persisted cipher.
 * Keys, ids and HL7 text are synthetic.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  OUTBOUND_SEAL_SCHEME_ENV,
  createOutboundPayloadCipher,
  outboundSealSchemeFromEnv,
} from "../src/modules/29-external-interfaces/outbound/dispatch-crypto";
import { lazyOutboundCipher } from "../src/modules/29-external-interfaces/outbound/dispatch-worker";

type Column = "payload" | "ack_payload";

const KEY_V1 = Buffer.alloc(32, 0x31);
const KEY_V2 = Buffer.alloc(32, 0x32);
const ORG = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ORG = "00000000-0000-4000-8000-0000000000b2";
const WIRE = "MSH|^~\\&|SYNTH|FAC|LAB|FAC|20260101||ORM^O01|C9|P|2.5\rPID|1||SYNTH-0002";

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
  createOutboundPayloadCipher(ringKeys(current), { scheme });

/** A row written by the release before this change, built by hand (not by the code under test). */
function handWrittenLegacy(
  plaintext: string,
  column: Column,
  org: string,
  version: string,
  key: Buffer,
): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`m29:hl7_message_outbound:${column}:${org}`, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    "v1",
    version,
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

describe("outbound seal scheme: which format is written", () => {
  it("writes the legacy dotted envelope by default and under the legacy scheme", async () => {
    const byDefault = await createOutboundPayloadCipher(ringKeys()).encrypt(ORG, "payload", WIRE);
    const legacy = await withScheme("legacy").encrypt(ORG, "payload", WIRE);
    expect(byDefault.startsWith("v1.v2.")).toBe(true);
    expect(legacy.startsWith("v1.v2.")).toBe(true);
    expect(legacy).not.toContain(":");
  });

  it("writes the ring value, with the DEK version before the colon, under the ring scheme", async () => {
    const sealed = await withScheme("ring").encrypt(ORG, "payload", WIRE);
    expect(sealed.startsWith("v2:")).toBe(true);
    expect(sealed).not.toContain("MSH");
  });
});

describe("outbound seal scheme: reads open both formats", () => {
  it.each(["legacy", "ring"] as const)(
    "a %s value opens through a cipher of either scheme",
    async (writer) => {
      const sealed = await withScheme(writer).encrypt(ORG, "ack_payload", WIRE);
      for (const reader of ["legacy", "ring"] as const) {
        expect(await withScheme(reader).decrypt(ORG, "ack_payload", sealed)).toBe(WIRE);
      }
    },
  );

  it.each(["legacy", "ring"] as const)(
    "a hand-written legacy value opens under the %s scheme",
    async (scheme) => {
      const sealed = handWrittenLegacy(WIRE, "payload", ORG, "v1", KEY_V1);
      expect(await withScheme(scheme).decrypt(ORG, "payload", sealed)).toBe(WIRE);
    },
  );

  it("a ring value sealed under an older DEK version still opens after rotation", async () => {
    const sealed = await withScheme("ring", "v1").encrypt(ORG, "payload", WIRE);
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(await withScheme("ring", "v2").decrypt(ORG, "payload", sealed)).toBe(WIRE);
  });

  it("the retry reader, a later process on the default scheme, opens a payload sealed under ring", async () => {
    const persisted = await withScheme("ring").encrypt(ORG, "payload", WIRE);
    const retryReader = createOutboundPayloadCipher(ringKeys());
    expect(await retryReader.decrypt(ORG, "payload", persisted)).toBe(WIRE);
  });
});

describe("outbound ring value: what it is bound to", () => {
  const cipher = withScheme("ring");

  it("does not open for another organisation", async () => {
    const sealed = await cipher.encrypt(ORG, "payload", WIRE);
    await expect(cipher.decrypt(OTHER_ORG, "payload", sealed)).rejects.toThrow();
  });

  it("does not open as the other column", async () => {
    const sealed = await cipher.encrypt(ORG, "payload", WIRE);
    await expect(cipher.decrypt(ORG, "ack_payload", sealed)).rejects.toThrow();
  });

  it("does not open when the body is altered", async () => {
    const sealed = await cipher.encrypt(ORG, "payload", WIRE);
    const altered = `${sealed.slice(0, -6)}${sealed.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`;
    await expect(cipher.decrypt(ORG, "payload", altered)).rejects.toThrow();
  });

  it("does not open when relabelled to another DEK version, and says nothing about why", async () => {
    // Both versions hand back the SAME key bytes, so the only thing that differs after relabelling is the authenticated label.
    const sameKeyCipher = createOutboundPayloadCipher(
      {
        dekForOrg: async () => ({ version: "v2", key: KEY_V2 }),
        dekForOrgVersion: async (_org: string, version: string) => ({ version, key: KEY_V2 }),
      },
      { scheme: "ring" },
    );
    const sealed = await sameKeyCipher.encrypt(ORG, "payload", WIRE);
    expect(await sameKeyCipher.decrypt(ORG, "payload", sealed)).toBe(WIRE);
    const relabelled = `v1${sealed.slice(sealed.indexOf(":"))}`;
    const failure = await sameKeyCipher.decrypt(ORG, "payload", relabelled).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("m29 outbound cipher envelope did not open");
    expect((failure as Error).message).not.toContain(ORG);
  });

  it("refuses to seal under a DEK that is not 32 bytes", async () => {
    const short = createOutboundPayloadCipher(
      { ...ringKeys(), dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }) },
      { scheme: "ring" },
    );
    await expect(short.encrypt(ORG, "payload", WIRE)).rejects.toThrow(/32 bytes/);
  });
});

describe("outbound seal scheme: the setting", () => {
  it("is legacy when unset or blank, and reads ring", () => {
    expect(outboundSealSchemeFromEnv({})).toBe("legacy");
    expect(outboundSealSchemeFromEnv({ [OUTBOUND_SEAL_SCHEME_ENV]: "" })).toBe("legacy");
    expect(outboundSealSchemeFromEnv({ [OUTBOUND_SEAL_SCHEME_ENV]: "RING" })).toBe("ring");
  });

  it("names the variable, not the value, when the environment has a typo", () => {
    expect(OUTBOUND_SEAL_SCHEME_ENV).toBe("M29_OUTBOUND_SEAL_SCHEME");
    expect(() => outboundSealSchemeFromEnv({ [OUTBOUND_SEAL_SCHEME_ENV]: "rign-x" })).toThrow(
      "M29_OUTBOUND_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });

  it("refuses a typo handed to the constructor", () => {
    const typo = { scheme: "rign-x" } as unknown as { scheme: "ring" };
    expect(() => createOutboundPayloadCipher(ringKeys(), typo)).toThrow(
      "M29_OUTBOUND_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });
});

// The dispatch worker builds its cipher from the scheme it is handed, on first use, and passes the value through untouched.
describe("outbound dispatch worker: the scheme it is handed", () => {
  const typo = "rign-x" as unknown as "ring";

  it("refuses a typo at first use, naming the variable and not the value", async () => {
    const cipher = lazyOutboundCipher(ringKeys(), typo);
    const failure = await cipher.encrypt(ORG, "payload", WIRE).catch((e: Error) => e);
    expect((failure as Error).message).toBe("M29_OUTBOUND_SEAL_SCHEME must be 'legacy' or 'ring'");
    await expect(cipher.decrypt(ORG, "payload", "v1.v1.a.b.c")).rejects.toThrow(
      "M29_OUTBOUND_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });

  it("does not read a non-string scheme as legacy", async () => {
    const stub = (() => undefined) as unknown as "ring";
    await expect(
      lazyOutboundCipher(ringKeys(), stub).encrypt(ORG, "payload", WIRE),
    ).rejects.toThrow("M29_OUTBOUND_SEAL_SCHEME must be 'legacy' or 'ring'");
  });

  it("builds nothing until used, so a stub dependency never reaches the check", () => {
    expect(() => lazyOutboundCipher(ringKeys(), typo)).not.toThrow();
  });

  it.each(["legacy", "ring"] as const)("seals and opens under the %s scheme", async (scheme) => {
    const cipher = lazyOutboundCipher(ringKeys(), scheme);
    const sealed = await cipher.encrypt(ORG, "payload", WIRE);
    expect(sealed.startsWith(scheme === "ring" ? "v2:" : "v1.v2.")).toBe(true);
    expect(await cipher.decrypt(ORG, "payload", sealed)).toBe(WIRE);
  });

  it("is legacy when no scheme is given", async () => {
    const sealed = await lazyOutboundCipher(ringKeys(), undefined).encrypt(ORG, "payload", WIRE);
    expect(sealed.startsWith("v1.v2.")).toBe(true);
  });
});
