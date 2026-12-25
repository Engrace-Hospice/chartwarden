// M6 — face-to-face correction: the pure rules (state machine, representative pick, the two role predicates).
import { ROLE_TEMPLATES } from "@chartwarden/auth";
import { describe, expect, it } from "vitest";
import { buildAdmissionAbacPredicates } from "../src/modules/06-admission/abac-predicates";
import { pickFaceToFace } from "../src/modules/06-admission/certification/adequacy";
import {
  FACE_TO_FACE_GRAPH,
  transitionFaceToFace,
} from "../src/modules/06-admission/state-machines/face-to-face";

const predicates = buildAdmissionAbacPredicates({ resolver: {} as never });
const can = (name: string, roles: string[]) =>
  predicates[name]!(
    {
      organizationId: "org_a",
      userId: "u1",
      roles,
      providerEntityIds: [],
      locationIds: [],
      attributes: {},
    },
    {},
  );

describe("face-to-face entered in error", () => {
  it("is terminal", () => {
    expect(FACE_TO_FACE_GRAPH.entered_in_error).toEqual([]);
    expect(() =>
      transitionFaceToFace("entered_in_error", {
        type: "attest",
        narrative: "x".repeat(120),
        performerIsActor: true,
      }),
    ).toThrow(/cannot attest/);
  });

  it("never represents its period", () => {
    const wrong = { id: "wrong", status: "entered_in_error" };
    expect(pickFaceToFace([wrong])).toBeUndefined();
    expect(pickFaceToFace([wrong, { id: "new", status: "scheduled" }])?.id).toBe("new");
  });
});

describe("face-to-face correction roles", () => {
  it("lets the privacy officer read face-to-face records and nothing more on them", () => {
    const officer = ROLE_TEMPLATES.find((r) => r.key === "hipaa_privacy_officer");
    const held = [...(officer?.floor ?? []), ...(officer?.grants ?? [])];
    expect(held.filter((k) => k.startsWith("f2f.")).sort()).toEqual(["f2f.correct", "f2f.read"]);
  });

  it("only the privacy officer requests", async () => {
    expect(await can("f2f.is_privacy_officer", ["hipaa_privacy_officer"])).toBe(true);
    for (const role of ["org_admin", "administrator", "medical_director", "compliance_officer"])
      expect(await can("f2f.is_privacy_officer", [role])).toBe(false);
  });

  it("only a doctor who is not an administrator approves", async () => {
    for (const role of ["md", "hospice_physician", "medical_director"])
      expect(await can("f2f.is_correction_approver", [role])).toBe(true);
    for (const role of ["np", "hipaa_privacy_officer", "org_admin"])
      expect(await can("f2f.is_correction_approver", [role])).toBe(false);
    for (const admin of ["org_admin", "administrator", "tenant_admin"])
      expect(await can("f2f.is_correction_approver", ["medical_director", admin])).toBe(false);
  });
});
