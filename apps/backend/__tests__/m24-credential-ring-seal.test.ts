// apps/backend/__tests__/m24-credential-ring-seal.test.ts — the M24 credential ring envelope (ADR-0117): the shared 0x80
// envelope under a per-column subkey of the tenant DEK, bound to purpose + ORG + ROW + COLUMN + DEK version, with the DEK
// version stored beside the envelope. Infra-free; every key is random bytes generated here and every id a placeholder uuid.
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  LEGACY_DEFERRED_SENTINEL,
  deriveOrgCredentialDek,
  sealCredentialSecret,
} from "../src/modules/24-billing-medicaid/credential-crypto";
import {
  CredentialKeyUnavailableError,
  type CredentialSlot,
  CredentialUnreadableError,
  openRingCredential,
  parseStoredCredential,
  sealRingCredential,
} from "../src/modules/24-billing-medicaid/credential-ring-seal";

const ORG_A = "11111111-1111-4111-8111-1111111124a1";
const ORG_B = "22222222-2222-4222-8222-2222222224b2";
const ROW_1 = "33333333-3333-4333-8333-333333330001";
const ROW_2 = "44444444-4444-4444-8444-444444440002";
const DEK_V1 = { version: "v1", key: randomBytes(32) };
const SLOT: CredentialSlot = {
  organizationId: ORG_A,
  rowId: ROW_1,
  column: "client_secret_cipher",
};

const seal = (plaintext: string, slot: CredentialSlot = SLOT, dek = DEK_V1) =>
  sealRingCredential(plaintext, dek, slot);

function open(stored: string, slot: CredentialSlot = SLOT, key: Buffer = DEK_V1.key): string {
  const shape = parseStoredCredential(stored);
  if (shape.kind !== "ring") throw new Error(`expected a ring value, got ${shape.kind}`);
  return openRingCredential(shape, key, slot);
}

describe("ring envelope — round trip and shape", () => {
  it("round-trips a value and names the sealing DEK version beside the envelope", () => {
    // Arrange
    const plaintext = "synthetic-client-secret";

    // Act
    const stored = seal(plaintext);
    const shape = parseStoredCredential(stored);

    // Assert
    expect(stored.startsWith("v1:")).toBe(true);
    expect(shape).toMatchObject({ kind: "ring", keyId: "v1" });
    expect(open(stored)).toBe(plaintext);
  });

  it("carries the shared 0x80 envelope version byte after the DEK version", () => {
    const envelope = Buffer.from(seal("x").slice("v1:".length), "base64");
    expect(envelope[0]).toBe(0x80);
  });

  it("uses a fresh nonce per seal (same plaintext, different text, both open)", () => {
    const first = seal("same");
    const second = seal("same");
    expect(first).not.toBe(second);
    expect(open(first)).toBe("same");
    expect(open(second)).toBe("same");
  });

  it("round-trips an empty value and a multi-byte value", () => {
    expect(open(seal(""))).toBe("");
    expect(open(seal("héllo ✓ 日本"))).toBe("héllo ✓ 日本");
  });

  it("never stores the plaintext or the DEK in the stored text", () => {
    const stored = seal("plaintext-marker-1234567890");
    expect(stored).not.toContain("plaintext-marker");
    expect(stored).not.toContain(DEK_V1.key.toString("base64"));
  });
});

describe("ring envelope — what it is bound to", () => {
  it("refuses a ciphertext copied to ANOTHER ORG", () => {
    const stored = seal("belongs-to-org-a");
    expect(() => open(stored, { ...SLOT, organizationId: ORG_B })).toThrow(
      CredentialUnreadableError,
    );
  });

  it("refuses a ciphertext copied to ANOTHER ROW", () => {
    const stored = seal("belongs-to-row-one");
    expect(() => open(stored, { ...SLOT, rowId: ROW_2 })).toThrow(CredentialUnreadableError);
  });

  it("refuses a ciphertext copied to ANOTHER COLUMN", () => {
    const stored = seal("the-client-secret", SLOT);
    expect(() => open(stored, { ...SLOT, column: "sftp_key_cipher" })).toThrow(
      CredentialUnreadableError,
    );
    expect(() => open(stored, { ...SLOT, column: "additional_config_cipher" })).toThrow(
      CredentialUnreadableError,
    );
  });

  it("refuses a value relabelled under another DEK version, even when that version's key is the same bytes", () => {
    // Arrange: the DEK version is bound into the authenticated context, so a relabel must not open.
    const stored = seal("relabel-me");
    const relabelled = `v2:${stored.slice("v1:".length)}`;

    // Act + Assert
    expect(() => open(relabelled)).toThrow(CredentialUnreadableError);
  });

  it("refuses a different DEK", () => {
    const stored = seal("needs-the-right-key");
    expect(() => open(stored, SLOT, randomBytes(32))).toThrow(CredentialUnreadableError);
  });

  it("refuses a tampered envelope, whichever byte is flipped", () => {
    // Arrange
    const stored = seal("tamper-me-please");
    const prefix = "v1:";
    const envelope = Buffer.from(stored.slice(prefix.length), "base64");

    for (let index = 0; index < envelope.length; index += 1) {
      // Act
      const flipped = Buffer.from(envelope);
      flipped[index] = (flipped[index] as number) ^ 0x01;

      // Assert
      expect(() => open(`${prefix}${flipped.toString("base64")}`)).toThrow(
        CredentialUnreadableError,
      );
    }
  });

  it("refuses a truncated, empty or non-base64 body without saying which check failed", () => {
    const bodies = ["", "!!!", seal("x").slice("v1:".length, "v1:".length + 8)];
    for (const body of bodies) {
      expect(() => open(`v1:${body}`)).toThrow(CredentialUnreadableError);
    }
  });

  it("derives a different subkey per column (a column opens only its own value)", () => {
    const secret = seal("same-text", { ...SLOT, column: "client_secret_cipher" });
    const key = seal("same-text", { ...SLOT, column: "sftp_key_cipher" });
    expect(open(secret, { ...SLOT, column: "client_secret_cipher" })).toBe("same-text");
    expect(open(key, { ...SLOT, column: "sftp_key_cipher" })).toBe("same-text");
    expect(secret).not.toBe(key);
  });
});

describe("ring envelope — refusals before any byte is sealed", () => {
  it.each(["", "a:b", "v 1", "v/1", "-v1", "x".repeat(65)])(
    "refuses a DEK version that cannot be stored beside the envelope (%j)",
    (version) => {
      expect(() => seal("x", SLOT, { version, key: DEK_V1.key })).toThrow(
        CredentialKeyUnavailableError,
      );
    },
  );

  it("refuses a DEK that is not 32 bytes", () => {
    expect(() => seal("x", SLOT, { version: "v1", key: randomBytes(16) })).toThrow(
      CredentialKeyUnavailableError,
    );
  });
});

describe("stored-value classification", () => {
  const legacy = sealCredentialSecret(
    "legacy-secret",
    deriveOrgCredentialDek(randomBytes(32), ORG_A),
  );

  it("tells a ring value, a legacy value, the placeholder, an empty cell and an unrecognised one apart", () => {
    expect(parseStoredCredential(seal("x")).kind).toBe("ring");
    expect(parseStoredCredential(legacy).kind).toBe("legacy");
    expect(parseStoredCredential(LEGACY_DEFERRED_SENTINEL).kind).toBe("placeholder");
    expect(parseStoredCredential(null).kind).toBe("empty");
    expect(parseStoredCredential(undefined).kind).toBe("empty");
    expect(parseStoredCredential("").kind).toBe("empty");
    expect(parseStoredCredential("not a sealed value at all").kind).toBe("unrecognised");
  });

  it("does not mistake the 'ENC:deferred' placeholder for a ring value whose DEK version is 'ENC'", () => {
    expect(parseStoredCredential("ENC:deferred")).toEqual({ kind: "placeholder" });
  });

  it("does not take a legacy value for a ring value (it has no ':' and a different leading byte)", () => {
    expect(legacy.includes(":")).toBe(false);
    expect(parseStoredCredential(legacy)).toEqual({ kind: "legacy" });
  });

  it("treats a ring-shaped value with a damaged body as ring (refused on open), never as legacy or plain", () => {
    const shape = parseStoredCredential("v1:%%%not-base64");
    expect(shape.kind).toBe("ring");
    if (shape.kind !== "ring") return;
    expect(() => openRingCredential(shape, DEK_V1.key, SLOT)).toThrow(CredentialUnreadableError);
  });
});

describe("refusals never carry key, plaintext or ciphertext", () => {
  it("reads the same for a wrong key, a moved row and a tampered value", () => {
    // Arrange
    const plaintext = "never-in-an-error-message";
    const stored = seal(plaintext);
    const messages = new Set<string>();

    // Act
    for (const attempt of [
      () => open(stored, SLOT, randomBytes(32)),
      () => open(stored, { ...SLOT, rowId: ROW_2 }),
      () => open(`v1:${Buffer.from("tampered").toString("base64")}`),
    ]) {
      try {
        attempt();
      } catch (error) {
        messages.add((error as Error).message);
      }
    }

    // Assert
    expect(messages.size).toBe(1);
    const [message] = [...messages] as [string];
    expect(message).not.toContain(plaintext);
    expect(message).not.toContain(stored.slice("v1:".length));
    expect(message).not.toContain(ORG_A);
    expect(message).not.toContain(ROW_1);
  });
});
