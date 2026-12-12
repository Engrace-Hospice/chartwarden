// apps/backend/__tests__/crypto-label-m23-verifier.test.ts — the read-only crypto-label verifier opens M23 MAC-portal cells with the
// legacy HKDF label. A cell on the tenant key ring (ADR-0117) is a different format that this verifier cannot and need not open, so it
// must be left out, not reported "unreadable" (which would exit the verifier non-zero and bury real corruption). Infra-free.
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { m23MacCredentialScan } from "../../../scripts/db/crypto-label-backfill/m23";
import { buildMacSecretCipher } from "../src/modules/23-billing-medicare/routes/secret-cipher";

const ORG = "44444444-4444-4444-8444-444444444444";
const ROW = "55555555-5555-4555-8555-555555555555";
const ENTITY = "66666666-6666-4666-8666-666666666666";
const KEK = Buffer.alloc(32, 9);
const RING_CELL = `v1:${Buffer.concat([Buffer.from([0x80]), Buffer.alloc(40, 5)]).toString("base64")}`;

const cipher = buildMacSecretCipher(KEK);
const scan = m23MacCredentialScan({ db: {} as never, cipher }, ORG);
const rowOf = (stored: string) => ({
  id: ROW,
  providerEntityId: ENTITY,
  macJurisdiction: "cgs_j15",
  cipher: stored,
});

describe("M23 crypto-label verifier", () => {
  it("counts a legacy cell that opens as current", async () => {
    const { cipher: legacy } = await cipher.encrypt(ORG, "synthetic-secret", {
      providerEntityId: ENTITY,
      macJurisdiction: "cgs_j15",
    });

    expect(await scan.classify(rowOf(legacy))).toBe("current");
  });

  it("leaves a key-ring cell out instead of reporting it unreadable", async () => {
    expect(await scan.classify(rowOf(RING_CELL))).toBe("ignore");
  });

  it("still reports a corrupt legacy cell as unreadable", async () => {
    const corrupt = Buffer.concat([Buffer.from([2]), Buffer.alloc(48, 3)]).toString("base64");

    expect(await scan.classify(rowOf(corrupt))).toBe("unreadable");
  });
});
