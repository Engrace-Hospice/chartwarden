// packages/quality/__tests__/mandatory-reporter.test.ts — M30 §10 / V-15: the external mandatory-report
// determination. It decides which agency (APS, OSHA, HHS OCR, the health department) must be told and on
// what clock, and it feeds the submit gate; a wrong answer here is a missed legal filing, so each rule is
// pinned individually rather than only through the incident lifecycle.
import {
  INCIDENT_KIND_CATALOG,
  type IncidentKind,
  MANDATORY_REPORT_EXPOSURE_SUBKINDS,
  determineMandatoryReport,
  isMandatoryReportRequired,
} from "@chartwarden/quality";
import { describe, expect, it } from "vitest";

const ALL_KINDS = Object.keys(INCIDENT_KIND_CATALOG) as IncidentKind[];
const KINDS_WITHOUT_REPORT = ALL_KINDS.filter(
  (kind) => kind !== "allegation_of_abuse" && kind !== "exposure_event",
);

describe("determineMandatoryReport", () => {
  it("always requires an immediate state APS/DHS report for an abuse allegation", () => {
    // Arrange / Act
    const determination = determineMandatoryReport({ kind: "allegation_of_abuse" });

    // Assert
    expect(determination).toMatchObject({
      required: true,
      authority: "state_aps_dhs",
      timeliness: "immediate",
    });
    expect(determination.basis).toContain("Adult Protective Services");
  });

  it("requires the abuse report whatever subkind rides along", () => {
    const determination = determineMandatoryReport({
      kind: "allegation_of_abuse",
      subkind: "something_unrelated",
    });

    expect(determination.required).toBe(true);
    expect(determination.authority).toBe("state_aps_dhs");
    // The subkind is only echoed for subkind-driven triggers.
    expect(determination.subkind).toBeUndefined();
  });

  it.each([
    ["needle_stick", "osha", "immediate", "29 CFR §1910.1030"],
    ["phi_breach", "hhs_ocr", "per_agency_policy", "45 CFR §§164.400–414"],
    ["reportable_disease", "local_health_department", "within_24h", "reportable-disease"],
    ["caregiver_violence", "state_aps_dhs", "immediate", "Adult Protective Services"],
  ] as const)(
    "routes an exposure_event/%s to %s on a %s clock",
    (subkind, authority, timeliness, citation) => {
      const determination = determineMandatoryReport({ kind: "exposure_event", subkind });

      expect(determination).toMatchObject({ required: true, authority, timeliness, subkind });
      expect(determination.basis).toContain(citation);
    },
  );

  it("maps every V-15 exposure subkind in the kind catalog to a complete determination", () => {
    for (const subkind of MANDATORY_REPORT_EXPOSURE_SUBKINDS) {
      const determination = determineMandatoryReport({ kind: "exposure_event", subkind });

      expect(determination.required).toBe(true);
      expect(determination.authority).toBeDefined();
      expect(determination.timeliness).toBeDefined();
      expect(determination.basis).toBeTruthy();
      expect(determination.subkind).toBe(subkind);
    }
  });

  it("does not require a report for an exposure_event with a non-mandatory or missing subkind", () => {
    expect(determineMandatoryReport({ kind: "exposure_event", subkind: "near_miss" })).toEqual({
      required: false,
    });
    expect(determineMandatoryReport({ kind: "exposure_event" })).toEqual({ required: false });
  });

  // The determination matches by exact string and does not normalise; rejecting a malformed subkind is the write
  // path's job (createIncident does; see the open issue about updateIncident), not this function's.
  it("matches a subkind exactly: a different case or padding is not a mandatory subkind", () => {
    expect(
      determineMandatoryReport({ kind: "exposure_event", subkind: "NEEDLE_STICK" }).required,
    ).toBe(false);
    expect(
      determineMandatoryReport({ kind: "exposure_event", subkind: " needle_stick" }).required,
    ).toBe(false);
  });

  it.each(KINDS_WITHOUT_REPORT)(
    "never requires a report for kind %s, even with a mandatory subkind",
    (kind) => {
      expect(determineMandatoryReport({ kind })).toEqual({ required: false });
      expect(determineMandatoryReport({ kind, subkind: "needle_stick" })).toEqual({
        required: false,
      });
    },
  );

  it("agrees with the kind catalog's alwaysMandatoryReport flag for every kind", () => {
    for (const kind of ALL_KINDS) {
      const alwaysRequired = INCIDENT_KIND_CATALOG[kind].alwaysMandatoryReport;

      expect(determineMandatoryReport({ kind }).required).toBe(alwaysRequired);
    }
  });
});

describe("isMandatoryReportRequired", () => {
  it("is the boolean view of determineMandatoryReport", () => {
    expect(isMandatoryReportRequired("allegation_of_abuse")).toBe(true);
    expect(isMandatoryReportRequired("exposure_event", "phi_breach")).toBe(true);
    expect(isMandatoryReportRequired("exposure_event", "near_miss")).toBe(false);
    expect(isMandatoryReportRequired("exposure_event")).toBe(false);
    expect(isMandatoryReportRequired("fall")).toBe(false);
  });
});
