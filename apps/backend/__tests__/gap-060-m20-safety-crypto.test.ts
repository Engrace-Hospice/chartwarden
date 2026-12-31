// GAP-060 — the M20 DEK envelope (cipher + decipher) and the §4.5 SOS recipient counter.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSafetyCiphers, encryptOrNull } from "../src/modules/20-field-safety/safety-crypto";
import { createSosRecipientCounter } from "../src/modules/20-field-safety/sos-recipient-count";

const COLUMN = "safety_incident.narrative_cipher" as const;

const KEYS = new Map<string, Buffer>([
  ["v1", randomBytes(32)],
  ["v2", randomBytes(32)],
]);

function keyProvider(active: string) {
  return {
    async dekForOrg(_org: string) {
      return { version: active, key: KEYS.get(active) as Buffer };
    },
    async dekForOrgVersion(_org: string, version: string) {
      const key = KEYS.get(version);
      if (key === undefined) throw new Error("no such version");
      return { version, key };
    },
  };
}

/** An M34-style typed error: the class sets `name`, which is what M20 matches on (no import edge). */
const named = (name: string, message: string): Error => Object.assign(new Error(message), { name });

describe("createSafetyCiphers", () => {
  it("turns a key-resolve failure into a typed 503 instead of a bare Error (#596 F-039)", async () => {
    const { cipher } = createSafetyCiphers({
      ...keyProvider("v1"),
      async dekForOrg() {
        throw named("TenantKeyMissing", "no tenant key ring for org org-a");
      },
    });
    const err = await cipher
      .encrypt({ organizationId: "org-a", plaintext: "x", column: COLUMN })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "SAFETY_CIPHER_UNBOUND", statusCode: 503 });
    expect((err as Error).message).not.toContain("org-a");
  });

  it("tells a provider fault from a keyless tenant: retryable code, reported, cause kept (#666)", async () => {
    const faults: unknown[] = [];
    const boom = new Error("KMS timeout");
    const { cipher } = createSafetyCiphers(
      {
        ...keyProvider("v1"),
        async dekForOrg() {
          throw boom;
        },
      },
      (cause) => faults.push(cause),
    );
    const err = await cipher
      .encrypt({ organizationId: "org-a", plaintext: "x", column: COLUMN })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "SAFETY_KEY_UNAVAILABLE", statusCode: 503, cause: boom });
    expect(faults).toEqual([boom]);
  });

  it("does not report a keyless or shredded tenant as a fault", async () => {
    for (const name of ["TenantKeyMissing", "TenantKeyDestroyed", "M34InfraPortUnbound"]) {
      const faults: unknown[] = [];
      const { cipher } = createSafetyCiphers(
        {
          ...keyProvider("v1"),
          async dekForOrg() {
            throw named(name, "x");
          },
        },
        (cause) => faults.push(cause),
      );
      await expect(
        cipher.encrypt({ organizationId: "o", plaintext: "x", column: COLUMN }),
      ).rejects.toMatchObject({
        code: "SAFETY_CIPHER_UNBOUND",
      });
      expect(faults).toEqual([]);
    }
  });

  it("round-trips plaintext through bytea-shaped ciphertext that is not the plaintext", async () => {
    const { cipher, decipher } = createSafetyCiphers(keyProvider("v1"));
    const sealed = await cipher.encrypt({
      organizationId: "org-a",
      plaintext: "narrative",
      column: COLUMN,
    });
    expect(Buffer.isBuffer(sealed)).toBe(true);
    expect(sealed.toString("utf8")).not.toContain("narrative");
    expect(
      await decipher.decrypt({ organizationId: "org-a", cipher: sealed, column: COLUMN }),
    ).toBe("narrative");
  });

  it("refuses to open a blob under another tenant (AAD binds the org)", async () => {
    const { cipher, decipher } = createSafetyCiphers(keyProvider("v1"));
    const sealed = await cipher.encrypt({
      organizationId: "org-a",
      plaintext: "x",
      column: COLUMN,
    });
    await expect(
      decipher.decrypt({ organizationId: "org-b", cipher: sealed, column: COLUMN }),
    ).rejects.toThrow();
  });

  it("opens a row sealed under a previous DEK version after rotation", async () => {
    const old = createSafetyCiphers(keyProvider("v1"));
    const sealed = await old.cipher.encrypt({
      organizationId: "org-a",
      plaintext: "old",
      column: COLUMN,
    });
    const rotated = createSafetyCiphers(keyProvider("v2"));
    expect(
      await rotated.decipher.decrypt({ organizationId: "org-a", cipher: sealed, column: COLUMN }),
    ).toBe("old");
  });

  it("throws on a malformed envelope rather than returning bytes as text", async () => {
    const { decipher } = createSafetyCiphers(keyProvider("v1"));
    await expect(
      decipher.decrypt({
        organizationId: "org-a",
        cipher: Buffer.from("m20:no-coordinate-consent"),
        column: COLUMN,
      }),
    ).rejects.toThrow();
  });

  it("rejects a DEK that is not 32 bytes", async () => {
    const bad = {
      ...keyProvider("v1"),
      async dekForOrg() {
        return { version: "v1", key: Buffer.alloc(16) };
      },
    };
    const { cipher } = createSafetyCiphers(bad);
    await expect(
      cipher.encrypt({ organizationId: "o", plaintext: "x", column: COLUMN }),
    ).rejects.toThrow();
  });
});

describe("createSosRecipientCounter", () => {
  const input = {
    organizationId: "org-a",
    clinicianMembershipId: "m-1",
    providerEntityId: "pe-1",
    atIso: "2026-10-06T10:00:00.000Z",
  };

  it("counts distinct supervisors, honouring vacation forwarding", async () => {
    const count = createSosRecipientCounter({
      async supervisorsForClinician() {
        return [
          {
            supervisorMembershipId: "s1",
            isVacationForwarded: false,
            vacationForwardToMembershipId: null,
          },
          {
            supervisorMembershipId: "s2",
            isVacationForwarded: true,
            vacationForwardToMembershipId: "s1",
          },
          {
            supervisorMembershipId: "s3",
            isVacationForwarded: true,
            vacationForwardToMembershipId: "s4",
          },
        ] as never;
      },
    });
    expect(await count(input)).toBe(2);
  });

  it("answers null (not 0) when no supervisor resolves, so the client falls back to tel:", async () => {
    const count = createSosRecipientCounter({
      async supervisorsForClinician() {
        return [];
      },
    });
    expect(await count(input)).toBeNull();
  });

  it("propagates an unreadable registry so the write service maps it to null", async () => {
    const count = createSosRecipientCounter({
      async supervisorsForClinician() {
        throw new Error("registry unreadable");
      },
    });
    await expect(count(input)).rejects.toThrow("registry unreadable");
  });
});

describe("encryptOrNull (#622)", () => {
  const input = { organizationId: "org-1", plaintext: "1,2", column: COLUMN };

  it("answers null for a keyless tenant so the SOS / check-in degrades instead of failing", async () => {
    const { cipher } = createSafetyCiphers({
      ...keyProvider("v1"),
      async dekForOrg() {
        throw named("TenantKeyMissing", "no tenant key ring");
      },
    });
    expect(await encryptOrNull(cipher, input)).toBeNull();
  });

  it("also degrades on a provider fault, and reports it", async () => {
    const faults: unknown[] = [];
    const { cipher } = createSafetyCiphers(
      {
        ...keyProvider("v1"),
        async dekForOrg() {
          throw new Error("KMS timeout");
        },
      },
      (cause) => faults.push(cause),
    );
    expect(await encryptOrNull(cipher, input)).toBeNull();
    expect(faults).toHaveLength(1);
  });

  it("returns the ciphertext when the key ring is usable", async () => {
    const { cipher } = createSafetyCiphers(keyProvider("v1"));
    expect((await encryptOrNull(cipher, input))?.byteLength).toBeGreaterThan(0);
  });

  it("still propagates any other failure", async () => {
    const boom = new Error("disk on fire");
    await expect(encryptOrNull({ encrypt: async () => Promise.reject(boom) }, input)).rejects.toBe(
      boom,
    );
  });
});
