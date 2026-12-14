import { isSentinelIncident, validateIncidentKindData } from "@chartwarden/quality";
import { describe, expect, it } from "vitest";

describe("M30 incident paging predicate", () => {
  it("pages every critical incident, including kinds formerly marked ineligible", () => {
    expect(isSentinelIncident("complaint", "critical")).toBe(true);
    expect(isSentinelIncident("other_safety_event", "critical")).toBe(true);
  });

  it("pages every abuse allegation regardless of severity", () => {
    expect(isSentinelIncident("allegation_of_abuse", "minor")).toBe(true);
  });

  it("does not page a non-critical incident that is not an abuse allegation", () => {
    expect(isSentinelIncident("fall", "severe")).toBe(false);
  });
});

// #1311 — a stored exposure subkind outside the allowed set silently turns the V-15 mandatory-report gate
// off at submit (`isMandatoryReportRequired` matches the four mandatory subkinds by exact string), so the
// per-kind completeness fact must refuse it independently of the write path.
describe("validateIncidentKindData exposure subkind (V-14 / V-15)", () => {
  const narrativeText = "synthetic narrative";

  it("accepts an allowed exposure subkind", () => {
    expect(
      validateIncidentKindData("exposure_event", { subkind: "needle_stick", narrativeText }),
    ).toEqual({ ok: true, missing: [] });
  });

  it("rejects a present-but-unknown exposure subkind (a casing variant would skip the mandatory report)", () => {
    expect(
      validateIncidentKindData("exposure_event", { subkind: "NEEDLE_STICK", narrativeText }),
    ).toEqual({ ok: false, missing: ["subkind"] });
  });

  it("rejects a non-string exposure subkind", () => {
    for (const subkind of [42, true, { a: 1 }, ["needle_stick"]]) {
      expect(
        validateIncidentKindData("exposure_event", { subkind, narrativeText }).missing,
      ).toEqual(["subkind"]);
    }
  });

  it("reports a null or empty subkind as missing", () => {
    for (const subkind of [null, "", "  "]) {
      expect(
        validateIncidentKindData("exposure_event", { subkind, narrativeText }).missing,
      ).toEqual(["subkind"]);
    }
  });

  it("still reports an absent subkind as missing", () => {
    expect(validateIncidentKindData("exposure_event", { narrativeText })).toEqual({
      ok: false,
      missing: ["subkind"],
    });
  });

  it("does not look at subkind for a kind that takes none", () => {
    expect(validateIncidentKindData("fall", { subkind: "anything", narrativeText }).ok).toBe(true);
  });
});
