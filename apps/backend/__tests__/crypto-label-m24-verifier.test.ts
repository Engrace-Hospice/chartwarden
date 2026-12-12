// apps/backend/__tests__/crypto-label-m24-verifier.test.ts — the read-only crypto-label verifier opens M24 trading-partner cells with
// the legacy HKDF label. A cell on the tenant key ring (ADR-0117) is a different format that this verifier cannot and need not open,
// so it must be left out, not reported "unreadable" (which would exit the verifier non-zero and bury real corruption). Infra-free.
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { m24TradingPartnerScan } from "../../../scripts/db/crypto-label-backfill/m24";
import {
  deriveOrgCredentialDek,
  sealCredentialSecret,
} from "../src/modules/24-billing-medicaid/credential-crypto";

const ORG = "44444444-4444-4444-8444-444444444444";
const KEK = Buffer.alloc(32, 9);
const RING_CELL = `v1:${Buffer.concat([Buffer.from([0x80]), Buffer.alloc(40, 5)]).toString("base64")}`;

const scan = m24TradingPartnerScan({ db: {} as never, kek: KEK }, ORG);
const rowOf = (ciphers: {
  client_secret_cipher?: string | null;
  sftp_key_cipher?: string | null;
}) => ({
  id: "55555555-5555-4555-8555-555555555555",
  ciphers: {
    client_secret_cipher: ciphers.client_secret_cipher ?? null,
    sftp_key_cipher: ciphers.sftp_key_cipher ?? null,
    additional_config_cipher: null,
  },
});

describe("M24 crypto-label verifier", () => {
  it("counts a legacy cell that opens as current", async () => {
    const legacy = sealCredentialSecret("synthetic-secret", deriveOrgCredentialDek(KEK, ORG));

    expect(await scan.classify(rowOf({ client_secret_cipher: legacy }))).toBe("current");
  });

  it("leaves a key-ring cell out instead of reporting it unreadable", async () => {
    expect(await scan.classify(rowOf({ client_secret_cipher: RING_CELL }))).toBe("ignore");
  });

  it("still judges the legacy cell of a row that also holds a ring cell", async () => {
    const legacy = sealCredentialSecret("synthetic-secret", deriveOrgCredentialDek(KEK, ORG));

    expect(
      await scan.classify(rowOf({ client_secret_cipher: RING_CELL, sftp_key_cipher: legacy })),
    ).toBe("current");
  });

  it("still reports a corrupt legacy cell as unreadable", async () => {
    const corrupt = Buffer.concat([Buffer.from([1]), Buffer.alloc(48, 3)]).toString("base64");

    expect(await scan.classify(rowOf({ client_secret_cipher: corrupt }))).toBe("unreadable");
  });
});
