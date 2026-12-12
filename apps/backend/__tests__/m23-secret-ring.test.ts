// apps/backend/__tests__/m23-secret-ring.test.ts — the ring format of the two stored M23 secrets (ADR-0117, ops runbook §8.3.3
// "M23 secrets: operator steps"): the setting, the boot check, the dual-format read, the writer chosen by the setting, a value
// bound to its organization, row, column and kind, and the move onto the tenant's active key.
// Infra-free: the tenant key ring is a fake provider with the same two calls as the M34 `TenantKeyProvider`; every key is random
// bytes made here and every id a placeholder uuid.
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { DegradedError } from "@chartwarden/types";
import { describe, expect, it } from "vitest";
import {
  MAC_SECRET_RING_FORMAT_VERSION,
  buildMacSecretCipher,
  buildMacSecretCipherFromEnv,
} from "../src/modules/23-billing-medicare/routes/secret-cipher";
import {
  M23SecretRingError,
  type SecretKeyProvider,
  assertM23SecretBootEnv,
  buildSecretRing,
  isRingSecret,
  lazySecretKeys,
  m23SecretSealSchemeFromEnv,
  sealOrDegrade,
} from "../src/modules/23-billing-medicare/secret-ring";
import { createInMemoryConfigStore } from "../src/modules/23-billing-medicare/tenant-clearinghouse/config-store-memory";
import {
  CLEARINGHOUSE_SECRET_RING_FORMAT_VERSION,
  buildClearinghouseSecretCipher,
} from "../src/modules/23-billing-medicare/tenant-clearinghouse/secret-cipher";
import { createTenantClearinghouseService } from "../src/modules/23-billing-medicare/tenant-clearinghouse/service";

const KEK = randomBytes(32);
const ORG_A = "11111111-1111-4111-8111-1111111123a1";
const ORG_B = "22222222-2222-4222-8222-2222222223b2";
const ROW_1 = "33333333-3333-4333-8333-333333330001";
const ROW_2 = "44444444-4444-4444-8444-444444440002";
const ENTITY = "55555555-5555-4555-8555-555555550003";
const MAC_SECRET = "synthetic-mac-client-secret-0001";
const CH_SECRET = "synthetic-clearinghouse-key-0002";
const MAC_MESSAGE = "MAC secret cipher: ciphertext failed authentication";

const macCtx = (
  over: Partial<{ rowId: string; providerEntityId: string; macJurisdiction: string }> = {},
) => ({
  providerEntityId: ENTITY,
  macJurisdiction: "JF",
  rowId: ROW_1,
  ...over,
});
const chCtx = (
  over: Partial<{ rowId: string; vendor: "stedi" | "claimmd"; mode: "test" | "production" }> = {},
) => ({ vendor: "stedi" as const, mode: "test" as const, rowId: ROW_1, ...over });

/** A tenant key ring per org with versioned DEKs: the two calls the ciphers use, plus the operator moves the tests need. */
class FakeKeyRing implements SecretKeyProvider {
  private readonly rings = new Map<string, { current: string; deks: Map<string, Buffer> }>();

  provision(orgId: string): void {
    this.rings.set(orgId, { current: "v1", deks: new Map([["v1", randomBytes(32)]]) });
  }

  rotate(orgId: string): string {
    const ring = this.ringOf(orgId);
    const next = `v${ring.deks.size + 1}`;
    ring.deks.set(next, randomBytes(32));
    ring.current = next;
    return next;
  }

  remove(orgId: string, version: string): void {
    this.ringOf(orgId).deks.delete(version);
  }

  async dekForOrg(orgId: string) {
    const ring = this.ringOf(orgId);
    return { version: ring.current, key: ring.deks.get(ring.current) as Buffer };
  }

  async dekForOrgVersion(orgId: string, version: string) {
    const key = this.ringOf(orgId).deks.get(version);
    if (!key) throw new Error(`no DEK version ${version}`);
    return { version, key };
  }

  private ringOf(orgId: string) {
    const ring = this.rings.get(orgId);
    if (!ring) throw new Error("no tenant key ring");
    return ring;
  }
}

function ringOf(...orgs: string[]): FakeKeyRing {
  const keys = new FakeKeyRing();
  for (const org of orgs) keys.provision(org);
  return keys;
}

describe("M23_SECRET_SEAL_SCHEME and the boot check", () => {
  it("defaults to legacy and reads either spelling case-insensitively", () => {
    expect(m23SecretSealSchemeFromEnv({})).toBe("legacy");
    expect(m23SecretSealSchemeFromEnv({ M23_SECRET_SEAL_SCHEME: "  " })).toBe("legacy");
    expect(m23SecretSealSchemeFromEnv({ M23_SECRET_SEAL_SCHEME: "Ring" })).toBe("ring");
  });

  it("refuses a typo without echoing the value", () => {
    expect(() =>
      m23SecretSealSchemeFromEnv({ M23_SECRET_SEAL_SCHEME: "rnig-typo-marker" }),
    ).toThrow(/must be 'legacy' or 'ring'/);
    try {
      m23SecretSealSchemeFromEnv({ M23_SECRET_SEAL_SCHEME: "rnig-typo-marker" });
    } catch (error) {
      expect((error as Error).message).not.toContain("rnig");
    }
  });

  it("legacy needs no other setting", () => {
    expect(assertM23SecretBootEnv({})).toBe("legacy");
  });

  it.each(["M34_TENANT_KEK", "DATABASE_PLATFORM_URL", "M24_CREDENTIAL_ENCRYPTION_KEY"])(
    "ring refuses the boot without %s",
    (missing) => {
      const env: Record<string, string> = {
        M23_SECRET_SEAL_SCHEME: "ring",
        M34_TENANT_KEK: "present",
        DATABASE_PLATFORM_URL: "present",
        M24_CREDENTIAL_ENCRYPTION_KEY: "present",
      };
      delete env[missing];
      expect(() => assertM23SecretBootEnv(env)).toThrow(new RegExp(missing));
    },
  );

  it("ring boots with all three present", () => {
    expect(
      assertM23SecretBootEnv({
        M23_SECRET_SEAL_SCHEME: "ring",
        M34_TENANT_KEK: "present",
        DATABASE_PLATFORM_URL: "present",
        M24_CREDENTIAL_ENCRYPTION_KEY: "present",
      }),
    ).toBe("ring");
  });
});

describe("the writer follows the scheme", () => {
  it("legacy writes the legacy format (no prefix, version 2) and reads it back", async () => {
    // Arrange
    const cipher = buildMacSecretCipher(KEK, { scheme: "legacy", keys: ringOf() });

    // Act
    const { cipher: stored, dekVersion } = await cipher.encrypt(ORG_A, MAC_SECRET, macCtx());

    // Assert
    expect(isRingSecret(stored)).toBe(false);
    expect(dekVersion).toBe(2);
    expect(await cipher.decrypt(ORG_A, macCtx(), stored)).toBe(MAC_SECRET);
  });

  it("ring writes `<DEK version>:` + the shared envelope and records the format number", async () => {
    // Arrange
    const keys = ringOf(ORG_A);
    const mac = buildMacSecretCipher(KEK, { scheme: "ring", keys });
    const ch = buildClearinghouseSecretCipher(KEK, [], { scheme: "ring", keys });

    // Act
    const macOut = await mac.encrypt(ORG_A, MAC_SECRET, macCtx());
    const chOut = await ch.encrypt(ORG_A, CH_SECRET, chCtx());

    // Assert
    expect(macOut.cipher.startsWith("v1:")).toBe(true);
    expect(macOut.dekVersion).toBe(MAC_SECRET_RING_FORMAT_VERSION);
    expect(Buffer.from(macOut.cipher.slice(3), "base64")[0]).toBe(0x80);
    expect(chOut.cipher.startsWith("v1:")).toBe(true);
    expect(chOut.dekVersion).toBe(CLEARINGHOUSE_SECRET_RING_FORMAT_VERSION);
    expect(await mac.decrypt(ORG_A, macCtx(), macOut.cipher)).toBe(MAC_SECRET);
    expect(await ch.decrypt(ORG_A, chCtx(), chOut.cipher)).toBe(CH_SECRET);
  });

  it("ring never stores the plaintext", async () => {
    const mac = buildMacSecretCipher(KEK, { scheme: "ring", keys: ringOf(ORG_A) });
    const { cipher } = await mac.encrypt(ORG_A, MAC_SECRET, macCtx());
    expect(cipher).not.toContain(MAC_SECRET);
  });

  it("ring with no key ring for the tenant refuses the write (no fall back to legacy)", async () => {
    const mac = buildMacSecretCipher(KEK, { scheme: "ring", keys: ringOf() });
    await expect(mac.encrypt(ORG_A, MAC_SECRET, macCtx())).rejects.toBeInstanceOf(
      M23SecretRingError,
    );
    const noRing = buildMacSecretCipher(KEK, { scheme: "ring" });
    await expect(noRing.encrypt(ORG_A, MAC_SECRET, macCtx())).rejects.toMatchObject({
      reason: "key_unavailable",
    });
  });

  it("ring refuses a write whose context names no row", async () => {
    const mac = buildMacSecretCipher(KEK, { scheme: "ring", keys: ringOf(ORG_A) });
    await expect(mac.encrypt(ORG_A, MAC_SECRET, macCtx({ rowId: "" }))).rejects.toBeInstanceOf(
      M23SecretRingError,
    );
  });

  it("builds the scheme from the environment", () => {
    const env = { M24_CREDENTIAL_ENCRYPTION_KEY: KEK.toString("base64") };
    expect(buildMacSecretCipherFromEnv(env)?.scheme).toBe("legacy");
    expect(buildMacSecretCipherFromEnv({ ...env, M23_SECRET_SEAL_SCHEME: "ring" })?.scheme).toBe(
      "ring",
    );
    expect(buildMacSecretCipherFromEnv({})).toBeUndefined();
  });
});

describe("reads understand both formats under either scheme", () => {
  it("a legacy row opens under ring, a ring row opens under legacy (same build)", async () => {
    // Arrange
    const keys = ringOf(ORG_A);
    const legacy = buildMacSecretCipher(KEK, { scheme: "legacy", keys });
    const ring = buildMacSecretCipher(KEK, { scheme: "ring", keys });
    const legacyRow = await legacy.encrypt(ORG_A, MAC_SECRET, macCtx());
    const ringRow = await ring.encrypt(ORG_A, MAC_SECRET, macCtx());

    // Act / Assert
    expect(await ring.decrypt(ORG_A, macCtx(), legacyRow.cipher)).toBe(MAC_SECRET);
    expect(await legacy.decrypt(ORG_A, macCtx(), ringRow.cipher)).toBe(MAC_SECRET);
  });

  it("a clearinghouse legacy row opens under ring and the other way round", async () => {
    const keys = ringOf(ORG_A);
    const legacy = buildClearinghouseSecretCipher(KEK, [], { scheme: "legacy", keys });
    const ring = buildClearinghouseSecretCipher(KEK, [], { scheme: "ring", keys });
    const legacyRow = await legacy.encrypt(ORG_A, CH_SECRET, chCtx());
    const ringRow = await ring.encrypt(ORG_A, CH_SECRET, chCtx());
    expect(await ring.decrypt(ORG_A, chCtx(), legacyRow.cipher)).toBe(CH_SECRET);
    expect(await legacy.decrypt(ORG_A, chCtx(), ringRow.cipher)).toBe(CH_SECRET);
  });

  it("a legacy value read under another row id still opens (the legacy format does not bind it)", async () => {
    const legacy = buildMacSecretCipher(KEK);
    const { cipher } = await legacy.encrypt(ORG_A, MAC_SECRET, macCtx({ rowId: "" }));
    expect(await legacy.decrypt(ORG_A, macCtx({ rowId: ROW_2 }), cipher)).toBe(MAC_SECRET);
  });
});

describe("a ring value is bound to where it was sealed", () => {
  async function sealed() {
    const keys = ringOf(ORG_A, ORG_B);
    const mac = buildMacSecretCipher(KEK, { scheme: "ring", keys });
    const ch = buildClearinghouseSecretCipher(KEK, [], { scheme: "ring", keys });
    return {
      mac,
      ch,
      macValue: (await mac.encrypt(ORG_A, MAC_SECRET, macCtx())).cipher,
      chValue: (await ch.encrypt(ORG_A, CH_SECRET, chCtx())).cipher,
    };
  }

  it("a MAC value copied to another row, organization, entity or jurisdiction does not open", async () => {
    const { mac, macValue } = await sealed();
    await expect(mac.decrypt(ORG_A, macCtx({ rowId: ROW_2 }), macValue)).rejects.toThrow(
      MAC_MESSAGE,
    );
    await expect(mac.decrypt(ORG_B, macCtx(), macValue)).rejects.toThrow(MAC_MESSAGE);
    await expect(mac.decrypt(ORG_A, macCtx({ providerEntityId: ROW_2 }), macValue)).rejects.toThrow(
      MAC_MESSAGE,
    );
    await expect(mac.decrypt(ORG_A, macCtx({ macJurisdiction: "JE" }), macValue)).rejects.toThrow(
      MAC_MESSAGE,
    );
  });

  it("a clearinghouse value copied to another row, organization, vendor or mode does not open", async () => {
    const { ch, chValue } = await sealed();
    const message = "clearinghouse secret cipher: ciphertext did not open";
    await expect(ch.decrypt(ORG_A, chCtx({ rowId: ROW_2 }), chValue)).rejects.toThrow(message);
    await expect(ch.decrypt(ORG_B, chCtx(), chValue)).rejects.toThrow(message);
    await expect(ch.decrypt(ORG_A, chCtx({ vendor: "claimmd" }), chValue)).rejects.toThrow(message);
    await expect(ch.decrypt(ORG_A, chCtx({ mode: "production" }), chValue)).rejects.toThrow(
      message,
    );
  });

  it("a value of one kind never opens as the other, whatever the row id", async () => {
    const ring = buildSecretRing(ringOf(ORG_A));
    const asMac = {
      kind: "mac_credential",
      organizationId: ORG_A,
      rowId: ROW_1,
      bindings: {},
    } as const;
    const asCh = {
      kind: "clearinghouse",
      organizationId: ORG_A,
      rowId: ROW_1,
      bindings: {},
    } as const;
    const stored = await ring.seal(asMac, MAC_SECRET);
    await expect(ring.open(asCh, stored)).rejects.toBeInstanceOf(M23SecretRingError);
    expect(await ring.open(asMac, stored)).toBe(MAC_SECRET);
  });

  it("an altered value does not open and the refusal carries nothing", async () => {
    const { mac, macValue } = await sealed();
    const [prefix, body] = macValue.split(":") as [string, string];
    const bytes = Buffer.from(body, "base64");
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0x01;
    const altered = `${prefix}:${bytes.toString("base64")}`;
    const error = await mac.decrypt(ORG_A, macCtx(), altered).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(MAC_MESSAGE);
  });

  it("a value naming a DEK version the ring does not hold fails closed with the same message", async () => {
    const { mac, macValue } = await sealed();
    const renamed = macValue.replace(/^v1:/, "v9:");
    await expect(mac.decrypt(ORG_A, macCtx(), renamed)).rejects.toThrow(MAC_MESSAGE);
  });

  it("a read of a ring value with no row id refuses", async () => {
    const { mac, macValue } = await sealed();
    await expect(mac.decrypt(ORG_A, macCtx({ rowId: "" }), macValue)).rejects.toThrow(MAC_MESSAGE);
  });
});

describe("moving a value onto the tenant's active key", () => {
  it("legacy -> ring: the new value opens, carries the active DEK version and is marked changed", async () => {
    // Arrange
    const keys = ringOf(ORG_A);
    const legacy = buildMacSecretCipher(KEK, { scheme: "legacy", keys });
    const ring = buildMacSecretCipher(KEK, { scheme: "ring", keys });
    const old = (await legacy.encrypt(ORG_A, MAC_SECRET, macCtx())).cipher;

    // Act
    const moved = await ring.reseal(ORG_A, macCtx(), old);

    // Assert
    expect(moved.changed).toBe(true);
    expect(moved.stored.startsWith("v1:")).toBe(true);
    expect(await ring.decrypt(ORG_A, macCtx(), moved.stored)).toBe(MAC_SECRET);
  });

  it("a value already under the active DEK version is returned unchanged", async () => {
    const keys = ringOf(ORG_A);
    const ring = buildClearinghouseSecretCipher(KEK, [], { scheme: "ring", keys });
    const { cipher } = await ring.encrypt(ORG_A, CH_SECRET, chCtx());
    const again = await ring.reseal(ORG_A, chCtx(), cipher);
    expect(again).toEqual({ stored: cipher, changed: false });
  });

  it("after the ring rotates, an old value still opens and a reseal moves it to the new version", async () => {
    // Arrange
    const keys = ringOf(ORG_A);
    const ring = buildMacSecretCipher(KEK, { scheme: "ring", keys });
    const v1 = (await ring.encrypt(ORG_A, MAC_SECRET, macCtx())).cipher;
    const next = keys.rotate(ORG_A);

    // Act
    const moved = await ring.reseal(ORG_A, macCtx(), v1);

    // Assert
    expect(await ring.decrypt(ORG_A, macCtx(), v1)).toBe(MAC_SECRET);
    expect(moved.changed).toBe(true);
    expect(moved.stored.startsWith(`${next}:`)).toBe(true);
    expect(await ring.activeKeyId(ORG_A)).toBe(next);
  });

  it("once the old DEK version is removed, a value left under it fails closed", async () => {
    const keys = ringOf(ORG_A);
    const ring = buildMacSecretCipher(KEK, { scheme: "ring", keys });
    const v1 = (await ring.encrypt(ORG_A, MAC_SECRET, macCtx())).cipher;
    keys.rotate(ORG_A);
    keys.remove(ORG_A, "v1");
    await expect(ring.decrypt(ORG_A, macCtx(), v1)).rejects.toThrow(MAC_MESSAGE);
    await expect(ring.reseal(ORG_A, macCtx(), v1)).rejects.toBeInstanceOf(M23SecretRingError);
  });

  it("a value that does not open under its own slot is never resealed", async () => {
    const keys = ringOf(ORG_A);
    const legacy = buildClearinghouseSecretCipher(KEK, [], { scheme: "legacy", keys });
    const ring = buildClearinghouseSecretCipher(KEK, [], { scheme: "ring", keys });
    const old = (await legacy.encrypt(ORG_A, CH_SECRET, chCtx())).cipher;
    await expect(ring.reseal(ORG_A, chCtx({ vendor: "claimmd" }), old)).rejects.toBeInstanceOf(
      M23SecretRingError,
    );
  });
});

describe("a save for a tenant whose ring cannot supply a key", () => {
  it("answers 503 (a degraded dependency) and never a legacy value", async () => {
    const mac = buildMacSecretCipher(KEK, { scheme: "ring", keys: ringOf() });

    const refusal = await sealOrDegrade(() => mac.encrypt(ORG_A, MAC_SECRET, macCtx())).catch(
      (e: unknown) => e as DegradedError,
    );

    expect(refusal).toBeInstanceOf(DegradedError);
    expect((refusal as DegradedError).statusCode).toBe(503);
    expect((refusal as DegradedError).message).not.toContain(ORG_A);
  });

  it("passes every other refusal through unchanged", async () => {
    const mac = buildMacSecretCipher(KEK, { scheme: "ring", keys: ringOf(ORG_A) });

    await expect(
      sealOrDegrade(() => mac.encrypt(ORG_A, MAC_SECRET, macCtx({ rowId: "" }))),
    ).rejects.toBeInstanceOf(M23SecretRingError);
  });
});

describe("the clearinghouse service seals under the row id it inserts", () => {
  const actor = {
    organizationId: ORG_A,
    userId: "77777777-7777-4777-8777-777777777777",
    membershipId: "88888888-8888-4888-8888-888888888888",
    lane: "tenant" as const,
  };

  it("a first save under ring is bound to the stored row's id and opens with it, and to no other", async () => {
    // Arrange
    const store = createInMemoryConfigStore();
    const cipher = buildClearinghouseSecretCipher(KEK, [], {
      scheme: "ring",
      keys: ringOf(ORG_A),
    });
    const service = createTenantClearinghouseService({ cipher, probes: {} });

    // Act
    await service.put(
      store,
      actor,
      { vendor: "claimmd", mode: "test", secret: CH_SECRET },
      undefined,
    );

    // Assert
    const row = await store.find(ORG_A);
    expect(row?.secretCipher).toMatch(/^v1:g/);
    expect(row?.secretDekVersion).toBe(CLEARINGHOUSE_SECRET_RING_FORMAT_VERSION);
    const context = { vendor: "claimmd" as const, mode: "test" as const };
    expect(
      await cipher.decrypt(ORG_A, { ...context, rowId: row?.id }, row?.secretCipher as string),
    ).toBe(CH_SECRET);
    await expect(
      cipher.decrypt(ORG_A, { ...context, rowId: ROW_2 }, row?.secretCipher as string),
    ).rejects.toThrow(/did not open/);
  });
});

describe("lazySecretKeys", () => {
  it("resolves the provider on every call, not at construction", async () => {
    let resolved = 0;
    const real = ringOf(ORG_A);
    const lazy = lazySecretKeys(() => {
      resolved += 1;
      return real;
    });
    expect(resolved).toBe(0);
    await lazy.dekForOrg(ORG_A);
    await lazy.dekForOrgVersion(ORG_A, "v1");
    expect(resolved).toBe(2);
  });
});
