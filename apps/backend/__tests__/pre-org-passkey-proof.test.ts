import type { DbClient } from "@chartwarden/db";
import { describe, expect, it, vi } from "vitest";
import { createDbRecentTotpProofReader } from "../src/modules/02-identity/step-up-adapters-db";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const USER = "00000000-0000-4000-8000-000000000001";
const SESSION = "00000000-0000-4000-8000-000000000002";

function dbWith(
  row: { lastStepUpAt: Date | null; lastStepUpFactor: string | null } | null,
): DbClient {
  const limit = vi.fn(async () => (row ? [row] : []));
  const where = vi.fn(() => ({ limit }));
  const from = vi.fn(() => ({ where }));
  const select = vi.fn(() => ({ from }));
  return { select } as unknown as DbClient;
}

describe("pre-organization passkey bootstrap proof", () => {
  it("accepts only a TOTP proof from the same session inside the five-minute window", async () => {
    const read = createDbRecentTotpProofReader(
      dbWith({ lastStepUpAt: new Date(NOW - 4 * 60_000), lastStepUpFactor: "totp" }),
      () => NOW,
    );
    await expect(read({ userId: USER, sessionId: SESSION })).resolves.toBe(true);
  });

  it.each([
    { label: "stale proof", ageMs: 5 * 60_000 + 1, factor: "totp" },
    { label: "future proof", ageMs: -1, factor: "totp" },
    { label: "passkey proof", ageMs: 1_000, factor: "webauthn" },
  ])("refuses $label", async ({ ageMs, factor }) => {
    const read = createDbRecentTotpProofReader(
      dbWith({ lastStepUpAt: new Date(NOW - ageMs), lastStepUpFactor: factor }),
      () => NOW,
    );
    await expect(read({ userId: USER, sessionId: SESSION })).resolves.toBe(false);
  });

  it("refuses when the session has no proof row", async () => {
    const read = createDbRecentTotpProofReader(dbWith(null), () => NOW);
    await expect(read({ userId: USER, sessionId: SESSION })).resolves.toBe(false);
  });
});
