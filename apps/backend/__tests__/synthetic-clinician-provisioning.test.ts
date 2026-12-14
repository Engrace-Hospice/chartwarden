import { describe, expect, it } from "vitest";
import { assertSyntheticClinicianProvisioning } from "../src/modules/02-identity/routes/credential-routes";

describe("isolated synthetic clinician provisioning", () => {
  const valid = {
    email: "clinician@claimmd-test.example.test",
    generatedTemporaryPassword: true,
    roleKeys: ["medical_director"],
  } as const;

  it("accepts one reserved test address, server-generated password, and Medical Director role", () => {
    expect(() => assertSyntheticClinicianProvisioning(valid)).not.toThrow();
  });

  it("refuses addresses outside the synthetic test domain", () => {
    expect(() =>
      assertSyntheticClinicianProvisioning({ ...valid, email: "clinician@example.com" }),
    ).toThrow(/synthetic clinician email required/);
  });

  it("refuses caller-chosen passwords and any role other than Medical Director", () => {
    expect(() =>
      assertSyntheticClinicianProvisioning({ ...valid, generatedTemporaryPassword: false }),
    ).toThrow(/server-generated temporary password required/);
    expect(() =>
      assertSyntheticClinicianProvisioning({ ...valid, roleKeys: ["org_admin"] }),
    ).toThrow(/medical director role required/);
    expect(() =>
      assertSyntheticClinicianProvisioning({
        ...valid,
        roleKeys: ["medical_director", "org_admin"],
      }),
    ).toThrow(/medical director role required/);
  });
});
