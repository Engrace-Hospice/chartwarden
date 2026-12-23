import { describe, expect, it } from "vitest";
import { billingUat1dSyntheticEvidenceTargetFromEnv } from "./billing-uat1d-synthetic-evidence";

const validEnv = {
  NODE_ENV: "development",
  PROCESS_ROLE: "api",
  CHARTWARDEN_BIL_UAT_FIXTURE: "1",
  CHARTWARDEN_BIL_UAT_PROJECT: "chartwarden-bil-uat1d-a1b2c3d4",
  CHARTWARDEN_BIL_UAT_DATABASE_NAME: "chartwarden_biluat1c_a1b2c3d4",
  DATABASE_URL: "postgres://chartwarden_app:fictional@postgres:5432/chartwarden_biluat1c_a1b2c3d4",
};

describe("Billing UAT1D synthetic evidence runtime boundary", () => {
  it("is absent when the private UAT identity is not configured", () => {
    expect(billingUat1dSyntheticEvidenceTargetFromEnv({ NODE_ENV: "production" })).toBeNull();
  });

  it("accepts only matching task project and database identities for API/worker roles", () => {
    expect(billingUat1dSyntheticEvidenceTargetFromEnv(validEnv)).toEqual({
      project: "chartwarden-bil-uat1d-a1b2c3d4",
      databaseName: "chartwarden_biluat1c_a1b2c3d4",
      processRole: "api",
    });
    expect(
      billingUat1dSyntheticEvidenceTargetFromEnv({ ...validEnv, PROCESS_ROLE: "worker" }),
    ).toEqual({
      project: "chartwarden-bil-uat1d-a1b2c3d4",
      databaseName: "chartwarden_biluat1c_a1b2c3d4",
      processRole: "worker",
    });
  });

  it.each([
    ["production mode", { NODE_ENV: "production" }],
    ["a mismatched database identity", { CHARTWARDEN_BIL_UAT_DATABASE_NAME: "bilch1t" }],
    [
      "a database URL with another application role",
      { DATABASE_URL: "postgres://postgres:x@postgres:5432/chartwarden_biluat1c_a1b2c3d4" },
    ],
    [
      "a database URL with another host",
      { DATABASE_URL: "postgres://chartwarden_app:x@remote:5432/chartwarden_biluat1c_a1b2c3d4" },
    ],
    ["an unrecognized process role", { PROCESS_ROLE: "migration" }],
  ])("fails closed for %s", (_description, replacement) => {
    expect(() =>
      billingUat1dSyntheticEvidenceTargetFromEnv({ ...validEnv, ...replacement }),
    ).toThrow("verified task-owned UAT1D runtime");
  });
});
