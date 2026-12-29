import type { DbClient } from "@chartwarden/db";
import { describe, expect, it } from "vitest";
import { createDbCredentialLifecycleStore } from "../src/modules/02-identity/credential-lifecycle";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "44444444-4444-4444-8444-444444444444";
const USER = "22222222-2222-4222-8222-222222222222";

/** The store asks for memberships first, then portal accounts. */
function eligibility(portalOrgs: string[]) {
  const results = [
    { rows: [{ organization_id: ORG, status: "active" }] },
    { rows: portalOrgs.map((organization_id) => ({ organization_id })) },
  ];
  const userRow = { limit: async () => [{ status: "active" }] };
  const db = {
    select: () => ({ from: () => ({ where: () => userRow }) }),
    execute: async () => results.shift(),
  } as unknown as DbClient;
  return createDbCredentialLifecycleStore(db, async () => true).tenantResetEligibility(USER, ORG);
}

describe("account recovery tenant scoping", () => {
  it("counts portal accounts when scoping", async () => {
    await expect(eligibility([OTHER])).resolves.toBe("shared_identity");
  });

  it("stays eligible when every account is in the acting organization", async () => {
    await expect(eligibility([ORG])).resolves.toBe("eligible");
    await expect(eligibility([])).resolves.toBe("eligible");
  });
});
