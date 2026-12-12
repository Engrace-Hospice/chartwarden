// apps/backend/__tests__/m24-credential-cipher.test.ts — the M24 credential cipher PORT (ADR-0117, ops runbook §8.3.3): the
// scheme flag, the dual-format read, the tenant-ring write, lazy re-seal, and the rotation rehearsal (ring DEK v1 active ->
// rotate to v2 -> old rows readable -> re-seal under v2 -> old DEK removed -> a row left under it fails closed).
// Infra-free: the tenant key ring is a fake provider with the same two calls as the M34 `TenantKeyProvider`; every key is random.
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_SEAL_SCHEME_ENV,
  type CredentialCipherPort,
  type CredentialKeyProvider,
  type CredentialResealEvent,
  assertM24CredentialBootEnv,
  buildCredentialCipherPort,
  carryCredential,
  credentialSealSchemeFromEnv,
} from "../src/modules/24-billing-medicaid/credential-cipher";
import {
  LEGACY_DEFERRED_SENTINEL,
  deriveOrgCredentialDek,
  openCredentialSecret,
  sealCredentialSecret,
} from "../src/modules/24-billing-medicaid/credential-crypto";
import {
  CredentialKeyUnavailableError,
  type CredentialSlot,
  CredentialUnreadableError,
  parseStoredCredential,
} from "../src/modules/24-billing-medicaid/credential-ring-seal";

const KEK = randomBytes(32);
const ORG_A = "11111111-1111-4111-8111-1111111124a1";
const ORG_B = "22222222-2222-4222-8222-2222222224b2";
const ROW_1 = "33333333-3333-4333-8333-333333330001";
const ROW_2 = "44444444-4444-4444-8444-444444440002";
const SECRET = "synthetic-client-secret-0001";
const SFTP = "synthetic-sftp-private-key-0002";

const slot = (over: Partial<CredentialSlot> = {}): CredentialSlot => ({
  organizationId: ORG_A,
  rowId: ROW_1,
  column: "client_secret_cipher",
  ...over,
});

/** A tenant key ring per org with versioned DEKs: the two calls the cipher uses, plus the operator moves the tests need. */
class FakeKeyRing implements CredentialKeyProvider {
  readonly calls = { current: 0, byVersion: 0 };
  private readonly rings = new Map<
    string,
    { current: string; deks: Map<string, Buffer>; destroyed: boolean }
  >();

  provision(orgId: string): void {
    this.rings.set(orgId, {
      current: "v1",
      deks: new Map([["v1", randomBytes(32)]]),
      destroyed: false,
    });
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

  destroy(orgId: string): void {
    this.ringOf(orgId).destroyed = true;
  }

  async dekForOrg(orgId: string) {
    this.calls.current += 1;
    const ring = this.ringOf(orgId);
    if (ring.destroyed) throw new Error("tenant key ring destroyed");
    return { version: ring.current, key: ring.deks.get(ring.current) as Buffer };
  }

  async dekForOrgVersion(orgId: string, version: string) {
    this.calls.byVersion += 1;
    const ring = this.ringOf(orgId);
    if (ring.destroyed) throw new Error("tenant key ring destroyed");
    const key = ring.deks.get(version);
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

const port = (
  scheme: "legacy" | "ring",
  keys: CredentialKeyProvider,
  report?: (event: CredentialResealEvent) => void,
): CredentialCipherPort =>
  buildCredentialCipherPort({ kek: KEK, keys, scheme, ...(report ? { report } : {}) });

/** What the CURRENT release (and every release before this change) writes and reads. */
const legacySeal = (orgId: string, plaintext: string) =>
  sealCredentialSecret(plaintext, deriveOrgCredentialDek(KEK, orgId));

describe("scheme flag", () => {
  it("defaults to legacy when the variable is unset or blank", () => {
    expect(credentialSealSchemeFromEnv({})).toBe("legacy");
    expect(credentialSealSchemeFromEnv({ [CREDENTIAL_SEAL_SCHEME_ENV]: "  " })).toBe("legacy");
  });

  it("reads ring and legacy case-insensitively and refuses anything else without echoing it", () => {
    expect(credentialSealSchemeFromEnv({ [CREDENTIAL_SEAL_SCHEME_ENV]: " Ring " })).toBe("ring");
    expect(credentialSealSchemeFromEnv({ [CREDENTIAL_SEAL_SCHEME_ENV]: "LEGACY" })).toBe("legacy");
    expect(() => credentialSealSchemeFromEnv({ [CREDENTIAL_SEAL_SCHEME_ENV]: "rign" })).toThrow(
      /must be 'legacy' or 'ring'$/,
    );
  });

  it("boots on legacy with nothing else set, and refuses ring without the KEK, the platform pool or the legacy key", () => {
    const ready = {
      [CREDENTIAL_SEAL_SCHEME_ENV]: "ring",
      M34_TENANT_KEK: "set",
      DATABASE_PLATFORM_URL: "set",
      M24_CREDENTIAL_ENCRYPTION_KEY: "set",
    };
    expect(assertM24CredentialBootEnv({})).toBe("legacy");
    expect(assertM24CredentialBootEnv(ready)).toBe("ring");
    for (const missing of [
      "M34_TENANT_KEK",
      "DATABASE_PLATFORM_URL",
      "M24_CREDENTIAL_ENCRYPTION_KEY",
    ]) {
      const env: Record<string, string> = { ...ready };
      delete env[missing];
      expect(() => assertM24CredentialBootEnv(env)).toThrow(new RegExp(missing));
    }
  });
});

describe("scheme legacy (the default): the format the previous release reads", () => {
  it("writes the current format, which the old derivation opens, and never touches the tenant key ring", async () => {
    // Arrange
    const keys = ringOf(ORG_A);
    const cipher = port("legacy", keys);

    // Act
    const stored = await cipher.seal(slot(), SECRET);

    // Assert
    expect(parseStoredCredential(stored).kind).toBe("legacy");
    expect(openCredentialSecret(stored, deriveOrgCredentialDek(KEK, ORG_A))).toBe(SECRET);
    expect(keys.calls).toEqual({ current: 0, byVersion: 0 });
  });

  it("defaults to the legacy scheme when none is given and the environment does not set one", async () => {
    const cipher = buildCredentialCipherPort({ kek: KEK, env: {} });
    expect(cipher.scheme).toBe("legacy");
    expect(parseStoredCredential(await cipher.seal(slot(), SECRET)).kind).toBe("legacy");
  });
});

describe("scheme ring: the tenant key ring", () => {
  it("seals under the active DEK, records its version, and round-trips", async () => {
    // Arrange
    const cipher = port("ring", ringOf(ORG_A));

    // Act
    const stored = await cipher.seal(slot(), SECRET);

    // Assert
    expect(stored.startsWith("v1:")).toBe(true);
    expect(await cipher.open(slot(), stored)).toBe(SECRET);
  });

  it("refuses to write when the tenant has no usable key ring (fail closed, never a legacy fallback)", async () => {
    const keys = ringOf(ORG_A);
    const cipher = port("ring", keys);
    keys.destroy(ORG_A);
    await expect(cipher.seal(slot(), SECRET)).rejects.toBeInstanceOf(CredentialKeyUnavailableError);
    await expect(cipher.seal(slot({ organizationId: ORG_B }), SECRET)).rejects.toBeInstanceOf(
      CredentialKeyUnavailableError,
    );
  });

  it("refuses a ciphertext copied to ANOTHER ORG, ANOTHER ROW or ANOTHER COLUMN", async () => {
    // Arrange: both orgs have rings, so only the binding can stop the copy.
    const cipher = port("ring", ringOf(ORG_A, ORG_B));
    const stored = await cipher.seal(slot(), SECRET);

    // Act + Assert
    await expect(cipher.open(slot({ organizationId: ORG_B }), stored)).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
    await expect(cipher.open(slot({ rowId: ROW_2 }), stored)).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
    await expect(cipher.open(slot({ column: "sftp_key_cipher" }), stored)).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
  });

  it("refuses a tampered value", async () => {
    const cipher = port("ring", ringOf(ORG_A));
    const stored = await cipher.seal(slot(), SECRET);
    const body = Buffer.from(stored.slice(3), "base64");
    body[body.length - 1] = (body[body.length - 1] as number) ^ 0xff;
    await expect(cipher.open(slot(), `v1:${body.toString("base64")}`)).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
  });
});

describe("dual read: both formats open under either scheme", () => {
  it("opens a legacy row with the legacy key under scheme ring, and a ring row under scheme legacy", async () => {
    // Arrange
    const keys = ringOf(ORG_A);
    const legacyRow = legacySeal(ORG_A, SECRET);
    const ringRow = await port("ring", keys).seal(slot({ column: "sftp_key_cipher" }), SFTP);

    // Act + Assert
    expect(await port("ring", keys).open(slot(), legacyRow)).toBe(SECRET);
    expect(await port("legacy", keys).open(slot({ column: "sftp_key_cipher" }), ringRow)).toBe(
      SFTP,
    );
  });

  it("opens legacy rows without consulting the tenant key ring (a deployment with no ring yet still reads them)", async () => {
    const keys = ringOf(ORG_A);
    await port("legacy", keys).open(slot(), legacySeal(ORG_A, SECRET));
    expect(keys.calls).toEqual({ current: 0, byVersion: 0 });
  });

  it("refuses a legacy row opened under another org's derivation, with one error that carries no key material", async () => {
    const cipher = port("ring", ringOf(ORG_A, ORG_B));
    await expect(
      cipher.open(slot({ organizationId: ORG_B }), legacySeal(ORG_A, SECRET)),
    ).rejects.toBeInstanceOf(CredentialUnreadableError);
  });

  it("keeps the placeholder's own message and refuses an unrecognised value", async () => {
    const cipher = port("ring", ringOf(ORG_A));
    await expect(cipher.open(slot(), LEGACY_DEFERRED_SENTINEL)).rejects.toThrow(/no usable secret/);
    await expect(cipher.open(slot(), "plain text")).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
    await expect(cipher.open(slot(), "")).rejects.toBeInstanceOf(CredentialUnreadableError);
  });
});

describe("re-seal", () => {
  it("moves a legacy value onto the ring, and a second pass changes nothing", async () => {
    // Arrange
    const cipher = port("ring", ringOf(ORG_A));
    const legacyRow = legacySeal(ORG_A, SECRET);

    // Act
    const first = await cipher.reseal(slot(), legacyRow);
    const second = await cipher.reseal(slot(), first.stored);

    // Assert
    expect(first.changed).toBe(true);
    expect(parseStoredCredential(first.stored)).toMatchObject({ kind: "ring", keyId: "v1" });
    expect(await cipher.open(slot(), first.stored)).toBe(SECRET);
    expect(second).toEqual({ stored: first.stored, changed: false });
  });

  it("leaves the placeholder and empty cells alone", async () => {
    const cipher = port("ring", ringOf(ORG_A));
    expect(await cipher.reseal(slot(), LEGACY_DEFERRED_SENTINEL)).toEqual({
      stored: LEGACY_DEFERRED_SENTINEL,
      changed: false,
    });
    expect(await cipher.reseal(slot(), "")).toEqual({ stored: "", changed: false });
  });

  it("refuses to re-seal a value that does not open (it is never 'fixed' by sealing garbage)", async () => {
    // Arrange: a v1 value, then the ring rotates so the value is no longer under the active DEK
    const keys = ringOf(ORG_A);
    const cipher = port("ring", keys);
    const sealedForRowOne = await cipher.seal(slot(), SECRET);
    keys.rotate(ORG_A);

    // Act + Assert
    await expect(cipher.reseal(slot(), "plain text")).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
    await expect(cipher.reseal(slot({ rowId: ROW_2 }), sealedForRowOne)).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
  });

  it("does not judge a value already under the active DEK: it is a shape check, `open` is what authenticates", async () => {
    const cipher = port("ring", ringOf(ORG_A));
    const sealedForRowOne = await cipher.seal(slot(), SECRET);

    const moved = await cipher.reseal(slot({ rowId: ROW_2 }), sealedForRowOne);

    expect(moved).toEqual({ stored: sealedForRowOne, changed: false });
    await expect(cipher.open(slot({ rowId: ROW_2 }), sealedForRowOne)).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
  });

  it("reports the active DEK version of a tenant", async () => {
    const keys = ringOf(ORG_A);
    const cipher = port("ring", keys);
    expect(await cipher.activeKeyId(ORG_A)).toBe("v1");
    keys.rotate(ORG_A);
    expect(await cipher.activeKeyId(ORG_A)).toBe("v2");
  });
});

describe("rotation rehearsal: DEK v1 -> v2 -> re-seal -> v1 removed", () => {
  it("keeps v1 rows readable after the ring rotates, writes new rows under v2, re-seals old ones, and fails closed once v1 is gone", async () => {
    // Arrange: two rows sealed under v1 (one ring, one legacy).
    const keys = ringOf(ORG_A);
    const cipher = port("ring", keys);
    const ringV1 = await cipher.seal(slot(), SECRET);
    const legacyRow = legacySeal(ORG_A, SFTP);
    const sftpSlot = slot({ column: "sftp_key_cipher" });

    // Act 1: the ring rotates.
    expect(keys.rotate(ORG_A)).toBe("v2");

    // Assert 1: old rows still open (dekForOrgVersion), and a new write uses v2.
    expect(await cipher.open(slot(), ringV1)).toBe(SECRET);
    expect(await cipher.open(sftpSlot, legacyRow)).toBe(SFTP);
    const written = await cipher.seal(slot({ rowId: ROW_2 }), SECRET);
    expect(parseStoredCredential(written)).toMatchObject({ kind: "ring", keyId: "v2" });

    // Act 2: the backfill's move: every stale row is re-sealed under v2.
    const movedRing = await cipher.reseal(slot(), ringV1);
    const movedLegacy = await cipher.reseal(sftpSlot, legacyRow);

    // Assert 2
    expect(parseStoredCredential(movedRing.stored)).toMatchObject({ kind: "ring", keyId: "v2" });
    expect(parseStoredCredential(movedLegacy.stored)).toMatchObject({ kind: "ring", keyId: "v2" });
    expect(movedRing.changed && movedLegacy.changed).toBe(true);

    // Act 3: v1 is removed from the ring.
    keys.remove(ORG_A, "v1");

    // Assert 3: re-sealed rows still open; a row left under v1 fails closed with an error that names only the public version label.
    expect(await cipher.open(slot(), movedRing.stored)).toBe(SECRET);
    expect(await cipher.open(sftpSlot, movedLegacy.stored)).toBe(SFTP);
    const refusal = await cipher.open(slot(), ringV1).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(CredentialKeyUnavailableError);
    const message = (refusal as Error).message;
    expect(message).toContain("v1");
    for (const forbidden of [SECRET, SFTP, ringV1, ringV1.slice(3), ORG_A, ROW_1]) {
      expect(message).not.toContain(forbidden);
    }
  });
});

describe("lazy re-seal on a credential write (carryCredential)", () => {
  it("leaves every value as it is while the scheme is legacy", async () => {
    const cipher = port("legacy", ringOf(ORG_A));
    const stored = legacySeal(ORG_A, SECRET);
    expect(await carryCredential(cipher, slot(), stored)).toEqual({ value: stored });
  });

  it("re-seals a legacy value under the ring when the scheme is ring, naming the value it replaces for the compare-and-set", async () => {
    // Arrange
    const events: CredentialResealEvent[] = [];
    const cipher = port("ring", ringOf(ORG_A), (event) => events.push(event));
    const stored = legacySeal(ORG_A, SECRET);

    // Act
    const carried = await carryCredential(cipher, slot(), stored);

    // Assert
    expect(carried.replaces).toBe(stored);
    expect(parseStoredCredential(carried.value ?? "")).toMatchObject({ kind: "ring", keyId: "v1" });
    expect(await cipher.open(slot(), carried.value as string)).toBe(SECRET);
    expect(events).toEqual([]);
  });

  it("carries a null, an empty cell, the placeholder and an already-current value unchanged", async () => {
    const cipher = port("ring", ringOf(ORG_A));
    const current = await cipher.seal(slot(), SECRET);
    expect(await carryCredential(cipher, slot(), null)).toEqual({ value: null });
    expect(await carryCredential(cipher, slot(), undefined)).toEqual({ value: null });
    expect(await carryCredential(cipher, slot(), "")).toEqual({ value: "" });
    expect(await carryCredential(cipher, slot(), LEGACY_DEFERRED_SENTINEL)).toEqual({
      value: LEGACY_DEFERRED_SENTINEL,
    });
    expect(await carryCredential(cipher, slot(), current)).toEqual({ value: current });
  });

  it("never fails the write: a re-seal that cannot happen keeps the stored value and reports metadata only", async () => {
    // Arrange: one tenant's ring is destroyed, and a second value is unreadable.
    const events: CredentialResealEvent[] = [];
    const keys = ringOf(ORG_A);
    const cipher = port("ring", keys, (event) => events.push(event));
    const stored = legacySeal(ORG_A, SECRET);
    keys.destroy(ORG_A);
    const healthy = port("ring", ringOf(ORG_A), (event) => events.push(event));

    // Act
    const unavailable = await carryCredential(cipher, slot(), stored);
    const unreadable = await carryCredential(healthy, slot(), "plain text");

    // Assert
    expect(unavailable).toEqual({ value: stored });
    expect(unreadable).toEqual({ value: "plain text" });
    expect(events).toEqual([
      { outcome: "failed", column: "client_secret_cipher", reason: "key_unavailable" },
      { outcome: "failed", column: "client_secret_cipher", reason: "unreadable" },
    ]);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    expect(JSON.stringify(events)).not.toContain(ORG_A);
  });

  it("opens nothing for a value that is already under the active DEK", async () => {
    const keys = ringOf(ORG_A);
    const cipher = port("ring", keys);
    const current = await cipher.seal(slot(), SECRET);
    const before = keys.calls.byVersion;
    await carryCredential(cipher, slot(), current);
    expect(keys.calls.byVersion).toBe(before);
  });
});
