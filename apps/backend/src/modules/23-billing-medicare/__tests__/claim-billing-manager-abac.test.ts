import type { AbacContext } from "@chartwarden/auth";
import { describe, expect, it, vi } from "vitest";
import {
  type BillingEntityScopeFacts,
  type ReadingM23AbacResolver,
  buildM23AbacPredicates,
} from "../abac-predicates";

const ORG = "10000000-0000-4000-8000-000000000001";
const PROVIDER = "10000000-0000-4000-8000-000000000002";
const OTHER_PROVIDER = "10000000-0000-4000-8000-000000000003";
const CLAIM = "10000000-0000-4000-8000-000000000004";
const PATIENT = "10000000-0000-4000-8000-000000000005";

function context(overrides: Partial<AbacContext> = {}): AbacContext {
  return {
    organizationId: ORG,
    userId: "billing-user",
    roles: ["billing_manager"],
    providerEntityIds: [PROVIDER],
    locationIds: [],
    attributes: {},
    ...overrides,
  };
}

function claimFacts(providerEntityId = PROVIDER): BillingEntityScopeFacts {
  return {
    entityId: CLAIM,
    organizationId: ORG,
    providerEntityId,
    patientId: PATIENT,
    state: "draft",
  };
}

function resolver(facts: BillingEntityScopeFacts | null): ReadingM23AbacResolver {
  return {
    loadClaim: vi.fn(async () => facts),
    loadNoe: vi.fn(async () => null),
    loadNotr: vi.fn(async () => null),
    loadValidationResult: vi.fn(async () => null),
    loadRuleConfig: vi.fn(async () => null),
  };
}

function claimBillingPredicate(
  facts: BillingEntityScopeFacts | null,
  isInCaseload?: (input: {
    organizationId: string;
    userId: string;
    patientId: string;
  }) => Promise<boolean>,
) {
  const predicate = buildM23AbacPredicates({
    resolver: resolver(facts),
    isInCaseload,
  }).claim_in_billing_manager_caseload;
  if (!predicate) throw new Error("M23 claim billing predicate was not registered");
  return predicate;
}

describe("M23 claim billing scope", () => {
  it("allows provider-scoped billing staff without inventing a clinical caseload assignment", async () => {
    const isInCaseload = vi.fn(async () => false);
    const predicate = claimBillingPredicate(claimFacts(), isInCaseload);

    await expect(predicate(context(), { claimId: CLAIM })).resolves.toBe(true);
    expect(isInCaseload).not.toHaveBeenCalled();
  });

  it("denies billing staff when the server-assembled provider scope is absent or mismatched", async () => {
    const predicate = claimBillingPredicate(claimFacts());

    await expect(predicate(context({ providerEntityIds: [] }), { claimId: CLAIM })).resolves.toBe(
      false,
    );
    await expect(
      predicate(context({ providerEntityIds: [OTHER_PROVIDER] }), { claimId: CLAIM }),
    ).resolves.toBe(false);
  });

  it("keeps caseload enforcement for non-billing scoped roles", async () => {
    const isInCaseload = vi.fn(async () => false);
    const predicate = claimBillingPredicate(claimFacts(), isInCaseload);

    await expect(
      predicate(context({ roles: ["rn_case_manager"] }), { claimId: CLAIM }),
    ).resolves.toBe(false);
    expect(isInCaseload).toHaveBeenCalledWith({
      organizationId: ORG,
      userId: "billing-user",
      patientId: PATIENT,
    });
  });

  it("denies an absent or cross-tenant claim fact", async () => {
    const predicate = claimBillingPredicate(null);

    await expect(predicate(context(), { claimId: CLAIM })).resolves.toBe(false);
    await expect(predicate(context(), {})).resolves.toBe(false);
  });
});
