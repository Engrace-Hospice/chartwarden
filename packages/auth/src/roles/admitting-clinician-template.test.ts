import { describe, expect, it } from "vitest";
import { ADMITTING_CLINICIAN_DEFAULT_GRANTS } from "./admitting-clinician-grants";
import { M6_MEDICAL_DIRECTOR_READ_GRANTS } from "./m6-medical-director-read-grants";
import { ROLE_TEMPLATES } from "./templates";

describe("fresh-tenant admitting clinician templates", () => {
  it("keeps the existing Medical Director and Director of Nursing defaults when M34 materializes roles", () => {
    for (const roleKey of ["medical_director", "director_of_nursing"] as const) {
      const grants = new Set(ROLE_TEMPLATES.find((role) => role.key === roleKey)?.grants ?? []);
      expect([...ADMITTING_CLINICIAN_DEFAULT_GRANTS[roleKey]].every((key) => grants.has(key))).toBe(
        true,
      );
    }
  });

  it("gives the Medical Director only the read permissions needed for Election & Certification", () => {
    const grants = new Set(
      ROLE_TEMPLATES.find((role) => role.key === "medical_director")?.grants ?? [],
    );

    for (const key of M6_MEDICAL_DIRECTOR_READ_GRANTS) expect(grants.has(key)).toBe(true);
    expect(grants.has("admission.activate")).toBe(false);
    expect(grants.has("election.sign")).toBe(false);
    expect(grants.has("cti.sign_hospice_md")).toBe(false);
  });
});
