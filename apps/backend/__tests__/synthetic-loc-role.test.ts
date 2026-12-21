import { describe, expect, it } from "vitest";
import { isSyntheticLocProviderScope } from "../src/bootstrap/synthetic-billing-test-access";
import {
  SYNTHETIC_CARE_PLAN_AUTHOR_LEGACY_PERMISSIONS,
  SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS,
  SYNTHETIC_LOC_ROLE_PERMISSIONS,
  isSyntheticCarePlanAuthorRoleRequest,
  isSyntheticCarePlanAuthorRoleUpgrade,
  isSyntheticLocRoleRequest,
} from "../src/modules/03-authorization/routes/authz-routes";

describe("isolated synthetic level-of-care role", () => {
  const fixed = {
    key: "clinical_manager",
    name: "Synthetic Clinical Manager",
    category: "clinical_leadership",
    scopeLevel: "provider_entity",
    permissionKeys: [...SYNTHETIC_LOC_ROLE_PERMISSIONS],
  };

  it("accepts only the exact provider-scoped clinical role", () => {
    expect(isSyntheticLocRoleRequest(fixed)).toBe(true);
    expect(isSyntheticLocRoleRequest({ ...fixed, key: "org_admin" })).toBe(false);
    expect(isSyntheticLocRoleRequest({ ...fixed, scopeLevel: "organization" })).toBe(false);
    expect(isSyntheticLocRoleRequest({ ...fixed, clonedFromKey: "org_admin" })).toBe(false);
    expect(isSyntheticLocRoleRequest({ ...fixed, permissionKeys: ["loc.change"] })).toBe(false);
    expect(
      isSyntheticLocRoleRequest({
        ...fixed,
        permissionKeys: [...fixed.permissionKeys, "claim.submit"],
      }),
    ).toBe(false);
  });

  it("accepts only the fixed provider-scoped synthetic care-plan author role", () => {
    const fixed = {
      key: "synthetic_care_plan_author",
      name: "Synthetic Care Plan Author",
      category: "clinical_leadership",
      scopeLevel: "provider_entity",
      permissionKeys: [...SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS],
    };
    expect(isSyntheticCarePlanAuthorRoleRequest(fixed)).toBe(true);
    expect(isSyntheticCarePlanAuthorRoleRequest({ ...fixed, key: "org_admin" })).toBe(false);
    expect(isSyntheticCarePlanAuthorRoleRequest({ ...fixed, scopeLevel: "organization" })).toBe(
      false,
    );
    expect(
      isSyntheticCarePlanAuthorRoleRequest({
        ...fixed,
        permissionKeys: [...fixed.permissionKeys, "claim.submit"],
      }),
    ).toBe(false);
    expect(
      isSyntheticCarePlanAuthorRoleRequest({
        ...fixed,
        permissionKeys: fixed.permissionKeys.filter((key) => key !== "care_plan.author"),
      }),
    ).toBe(false);
  });

  it("permits only the exact legacy care-plan author role upgrade for read-only code lookup", () => {
    const legacy = {
      key: "synthetic_care_plan_author",
      name: "Synthetic Care Plan Author",
      category: "clinical_leadership",
      scopeLevel: "provider_entity",
      systemDefault: false,
      systemLocked: false,
      permissionKeys: [...SYNTHETIC_CARE_PLAN_AUTHOR_LEGACY_PERMISSIONS],
    } as const;
    expect(
      isSyntheticCarePlanAuthorRoleUpgrade(legacy, SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS),
    ).toBe(true);
    expect(
      isSyntheticCarePlanAuthorRoleUpgrade(legacy, [
        ...SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS,
        "claim.submit",
      ]),
    ).toBe(false);
    expect(
      isSyntheticCarePlanAuthorRoleUpgrade(
        { ...legacy, permissionKeys: [...legacy.permissionKeys, "claim.submit"] },
        SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS,
      ),
    ).toBe(false);
  });

  it("accepts only one provider scope and refuses location or extra scope", () => {
    const provider = "11111111-1111-4111-8111-111111111111";
    expect(isSyntheticLocProviderScope({ providerEntityIds: [provider] }, provider)).toBe(true);
    expect(
      isSyntheticLocProviderScope(
        { providerEntityIds: ["22222222-2222-4222-8222-222222222222"] },
        provider,
      ),
    ).toBe(false);
    expect(
      isSyntheticLocProviderScope(
        { providerEntityIds: [provider], locationIds: [provider] },
        provider,
      ),
    ).toBe(false);
    expect(
      isSyntheticLocProviderScope(
        { providerEntityIds: [provider], organizationIds: [provider] },
        provider,
      ),
    ).toBe(false);
    expect(isSyntheticLocProviderScope({ providerEntityIds: [provider, provider] }, provider)).toBe(
      false,
    );
    expect(isSyntheticLocProviderScope("caller-controlled", provider)).toBe(false);
  });
});
