// `dosespot_clinic_registration.secret_cipher` (ADR-0117): `DOSESPOT_CLINIC_SECRET_SEAL_SCHEME` (legacy by default) picks the format NEW values are written
// in; a read dispatches on the stored text and understands both. Legacy is the dotted `v1.<nonce>.<tag>.<ct>`; ring is `<dekVersion>:<base64 of the
// shared seal envelope>`, sealed under a per-column subkey of the tenant DEK and bound to the organisation, the registration, the environment, the
// clinic id and the DEK version. Synthetic keys only.
import { randomBytes } from "node:crypto";
import { sealRingValue } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import {
  CLINIC_SECRET_SEAL_SCHEME_ENV,
  type ClinicSecretBundle,
  type ClinicSecretContext,
  type ClinicSecretSealScheme,
  buildClinicSecretCipher,
  clinicSecretSealSchemeFromEnv,
} from "./secret-cipher";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CTX: ClinicSecretContext = { environment: "sandbox", clinicId: "clinic-1" };
const BUNDLE: ClinicSecretBundle = {
  clinicKey: "clinic-key-plaintext-9f3a",
  subscriptionKey: "sub-key-plaintext-77",
};
const UNREADABLE = "clinic secret cipher: ciphertext did not open";

function ring() {
  const keys = new Map<string, Buffer>([["v1", randomBytes(32)]]);
  let active = "v1";
  return {
    keys,
    rotate(version: string) {
      keys.set(version, randomBytes(32));
      active = version;
    },
    provider: {
      dekForOrg: async () => ({ version: active, key: keys.get(active) as Buffer }),
      dekForOrgVersion: async (_org: string, version: string) => {
        const key = keys.get(version);
        if (!key) throw new Error("no such DEK version");
        return { version, key };
      },
    },
  };
}

const cipherFor = (r: ReturnType<typeof ring>, scheme?: ClinicSecretSealScheme) =>
  buildClinicSecretCipher(r.provider, scheme ? { scheme } : undefined);

describe("DOSESPOT_CLINIC_SECRET_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank, and reads ring ignoring case and padding", () => {
    expect(clinicSecretSealSchemeFromEnv({})).toBe("legacy");
    expect(clinicSecretSealSchemeFromEnv({ [CLINIC_SECRET_SEAL_SCHEME_ENV]: "  " })).toBe("legacy");
    expect(clinicSecretSealSchemeFromEnv({ [CLINIC_SECRET_SEAL_SCHEME_ENV]: "Legacy" })).toBe(
      "legacy",
    );
    expect(clinicSecretSealSchemeFromEnv({ [CLINIC_SECRET_SEAL_SCHEME_ENV]: " RING " })).toBe(
      "ring",
    );
  });

  it("refuses a typo without echoing it", () => {
    const attempt = () =>
      clinicSecretSealSchemeFromEnv({ [CLINIC_SECRET_SEAL_SCHEME_ENV]: "rign-xyz" });
    expect(attempt).toThrow(CLINIC_SECRET_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/rign-xyz/);
  });
});

describe("what is written", () => {
  it("writes the legacy v1. text when no scheme is named, and under scheme legacy", async () => {
    const r = ring();
    for (const cipher of [cipherFor(r), cipherFor(r, "legacy")]) {
      const sealed = await cipher.encrypt(ORG, BUNDLE, CTX);
      expect(sealed.cipher.startsWith("v1.")).toBe(true);
      expect(sealed.dekRef).toBe("v1");
    }
  });

  it("writes `<dekVersion>:<base64>` only under scheme ring, and never the plaintext", async () => {
    const r = ring();
    const sealed = await cipherFor(r, "ring").encrypt(ORG, BUNDLE, CTX);
    expect(sealed.dekRef).toBe("v1");
    expect(sealed.cipher.startsWith("v1:")).toBe(true);
    expect(sealed.cipher).not.toContain("clinic-key-plaintext");
    expect(Buffer.from(sealed.cipher.slice(3), "base64")[0]).toBe(0x80);
    expect(sealed.cipher.length).toBeLessThanOrEqual(8192); // the column's CHECK
  });
});

describe("what is read", () => {
  it("round-trips under both schemes, with and without a Subscription-Key", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = cipherFor(ring(), scheme);
      const full = await cipher.encrypt(ORG, BUNDLE, CTX);
      expect(await cipher.decrypt(ORG, CTX, full.cipher, full.dekRef)).toEqual(BUNDLE);
      const lone = await cipher.encrypt(ORG, { clinicKey: "only-the-clinic-key" }, CTX);
      expect(await cipher.decrypt(ORG, CTX, lone.cipher, lone.dekRef)).toEqual({
        clinicKey: "only-the-clinic-key",
      });
    }
  });

  it("reads whatever the scheme says: each cipher opens the other's values", async () => {
    const r = ring();
    const legacy = await cipherFor(r, "legacy").encrypt(ORG, BUNDLE, CTX);
    const bound = await cipherFor(r, "ring").encrypt(ORG, BUNDLE, CTX);
    expect(await cipherFor(r, "ring").decrypt(ORG, CTX, legacy.cipher, legacy.dekRef)).toEqual(
      BUNDLE,
    );
    expect(await cipherFor(r, "legacy").decrypt(ORG, CTX, bound.cipher, bound.dekRef)).toEqual(
      BUNDLE,
    );
  });

  it("opens an old ring value after the key ring rotated, by the DEK version it names", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const old = await cipher.encrypt(ORG, BUNDLE, CTX);
    r.rotate("v2");
    const fresh = await cipher.encrypt(ORG, BUNDLE, CTX);
    expect(fresh.dekRef).toBe("v2");
    expect(await cipher.decrypt(ORG, CTX, old.cipher, old.dekRef)).toEqual(BUNDLE);
  });

  it("refuses a ring value moved to another organisation, environment or clinic (ONE key for all: only the context can refuse)", async () => {
    const cipher = cipherFor(ring(), "ring");
    const sealed = await cipher.encrypt(ORG, BUNDLE, CTX);
    const attempts = [
      cipher.decrypt(OTHER, CTX, sealed.cipher, sealed.dekRef),
      cipher.decrypt(ORG, { ...CTX, environment: "production" }, sealed.cipher, sealed.dekRef),
      cipher.decrypt(ORG, { ...CTX, clinicId: "clinic-2" }, sealed.cipher, sealed.dekRef),
    ];
    for (const attempt of attempts) await expect(attempt).rejects.toThrow(UNREADABLE);
  });

  it("refuses a ring value relabelled under another DEK version, in the cell or in the column", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const sealed = await cipher.encrypt(ORG, BUNDLE, CTX);
    r.keys.set("v2", r.keys.get("v1") as Buffer); // same key bytes: only the authenticated label can refuse
    const relabelled = `v2:${sealed.cipher.slice(sealed.cipher.indexOf(":") + 1)}`;
    await expect(cipher.decrypt(ORG, CTX, relabelled, "v2")).rejects.toThrow(UNREADABLE);
    // the cell still says v1 but the column says v2: the two must agree
    await expect(cipher.decrypt(ORG, CTX, sealed.cipher, "v2")).rejects.toThrow(UNREADABLE);
  });

  it("refuses a tampered, truncated, foreign or relabelled-format value with ONE generic error and no plaintext", async () => {
    const cipher = cipherFor(ring(), "ring");
    const sealed = await cipher.encrypt(ORG, BUNDLE, CTX);
    const body = Buffer.from(sealed.cipher.slice(3), "base64");
    const flipped = Buffer.from(body);
    flipped[20] = (flipped[20] ?? 0) ^ 0xff;
    const asLegacyByte = Buffer.from(body);
    asLegacyByte[0] = 1;
    for (const bad of [
      `v1:${flipped.toString("base64")}`,
      `v1:${body.subarray(0, 40).toString("base64")}`,
      `v1:${asLegacyByte.toString("base64")}`,
      "v1:",
      "v1:not base64!",
      ":abc",
      "garbage",
      "",
    ]) {
      const err = await cipher.decrypt(ORG, CTX, bad, "v1").catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(UNREADABLE);
    }
  });

  it("an unknown DEK version, and a key that is not 32 bytes, are the same generic refusal on read", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const sealed = await cipher.encrypt(ORG, BUNDLE, CTX);
    await expect(cipher.decrypt(ORG, CTX, sealed.cipher, "v404")).rejects.toThrow(UNREADABLE);
    r.keys.set("v1", randomBytes(16));
    await expect(cipher.decrypt(ORG, CTX, sealed.cipher, "v1")).rejects.toThrow(UNREADABLE);
  });

  it("refuses a DEK that is not 32 bytes on write, under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = buildClinicSecretCipher(
        { dekForOrg: async () => ({ version: "v1", key: randomBytes(16) }) },
        { scheme },
      );
      await expect(cipher.encrypt(ORG, BUNDLE, CTX)).rejects.toThrow("32 bytes");
    }
  });

  it("a ring value that opens to a payload of the wrong shape is unreadable, never a partial secret", async () => {
    const r = ring();
    const dek = { version: "v1", key: r.keys.get("v1") as Buffer };
    const forged = sealRingValue(
      JSON.stringify({ subscriptionKey: "only-this" }),
      dek,
      {
        purpose: "m12.dosespot-clinic-secret",
        column: "secret_cipher",
        organizationId: ORG,
        rowId: ORG,
        bindings: { environment: CTX.environment, clinicId: CTX.clinicId },
      },
      { keyUnavailable: () => new Error("k"), unreadable: () => new Error("u") },
    );
    await expect(cipherFor(r, "ring").decrypt(ORG, CTX, forged, "v1")).rejects.toThrow(UNREADABLE);
  });
});
