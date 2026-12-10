// apps/backend/src/modules/05-patient/__tests__/merges.test.ts — the pure decision core of the direct patient
// merge (M5 §2.3/§2.4, F-171). A merge folds a duplicate chart into the surviving one and is not undone by a
// retry, so every precondition and every per-field resolution is pinned here without a database; the
// transactional wrapper (`merges-db.ts`) is covered by `m5-patient-merge.live.test.ts`.
import { describe, expect, it } from "vitest";
import {
  MERGEABLE_PATIENT_FIELDS,
  MERGEABLE_SOURCE_STATUSES,
  type PatientMergeSubject,
  SelfMergeError,
  SourceAlreadyMergedError,
  TargetAlreadyMergedError,
  UnknownMergeFieldError,
  UnmergeableSourceStatusError,
  planMerge,
} from "../merges";

const subject = (
  id: string,
  fields: Record<string, unknown>,
  status = "active",
): PatientMergeSubject => ({ id, status, fields });

const SOURCE = subject("pat_source", {
  legalFirstName: "Alexandra",
  legalLastName: "Testcase",
  dob: "1940-02-03",
  raceCodes: ["2106-3"],
});
const TARGET = subject("pat_target", {
  legalFirstName: "Alex",
  legalLastName: "Testcase",
  dob: "1940-02-04",
  raceCodes: [],
});

describe("planMerge preconditions", () => {
  it("refuses to merge a chart into itself", () => {
    expect(() =>
      planMerge({
        source: SOURCE,
        target: subject(SOURCE.id, {}),
        fieldResolutions: {},
        reason: "dup",
      }),
    ).toThrow(SelfMergeError);
  });

  it("refuses a source that is already merged away", () => {
    const merged = subject("pat_source", {}, "merged");

    expect(() =>
      planMerge({ source: merged, target: TARGET, fieldResolutions: {}, reason: "dup" }),
    ).toThrow(SourceAlreadyMergedError);
  });

  it("refuses a target that is itself merged, so no redirect chain is created", () => {
    const mergedTarget = subject("pat_target", {}, "merged");

    expect(() =>
      planMerge({ source: SOURCE, target: mergedTarget, fieldResolutions: {}, reason: "dup" }),
    ).toThrow(TargetAlreadyMergedError);
  });

  it("checks the self-merge guard before the merged-status guards", () => {
    // Same id AND merged: the self-merge refusal wins, so a caller sees the structural error first.
    const merged = subject("pat_same", {}, "merged");

    expect(() =>
      planMerge({ source: merged, target: merged, fieldResolutions: {}, reason: "dup" }),
    ).toThrow(SelfMergeError);
  });

  it.each(["prospective", "active", "on_hold", "discharged"])(
    "accepts a source in status %s",
    (status) => {
      expect(MERGEABLE_SOURCE_STATUSES.has(status)).toBe(true);
      expect(() =>
        planMerge({
          source: subject("pat_source", {}, status),
          target: TARGET,
          fieldResolutions: {},
          reason: "dup",
        }),
      ).not.toThrow();
    },
  );

  it.each(["deceased", "archived", "unknown_status"])(
    "refuses a source in status %s (no state-diagram edge to merged)",
    (status) => {
      const attempt = () =>
        planMerge({
          source: subject("pat_source", {}, status),
          target: TARGET,
          fieldResolutions: {},
          reason: "dup",
        });

      expect(attempt).toThrow(UnmergeableSourceStatusError);
      expect(attempt).toThrow(`'${status}'`);
    },
  );

  it("carries the offending ids on the typed errors", () => {
    expect(new SelfMergeError("p1").patientId).toBe("p1");
    expect(new SourceAlreadyMergedError("p2").patientId).toBe("p2");
    expect(new TargetAlreadyMergedError("p3").patientId).toBe("p3");
    expect(new UnmergeableSourceStatusError("p4", "deceased")).toMatchObject({
      patientId: "p4",
      status: "deceased",
    });
    expect(new UnknownMergeFieldError("mrn").field).toBe("mrn");
  });
});

describe("planMerge field resolution", () => {
  it("plans nothing when no field resolution is declared", () => {
    const planned = planMerge({
      source: SOURCE,
      target: TARGET,
      fieldResolutions: {},
      reason: "dup",
    });

    expect(planned.targetFieldUpdates).toEqual({});
    expect(planned.mergedFieldDiff).toEqual({});
  });

  it("copies the source value onto the target when keep is 'source'", () => {
    const planned = planMerge({
      source: SOURCE,
      target: TARGET,
      fieldResolutions: { legalFirstName: { keep: "source" } },
      reason: "dup",
    });

    expect(planned.targetFieldUpdates).toEqual({ legalFirstName: "Alexandra" });
    expect(planned.mergedFieldDiff.legalFirstName).toEqual({
      kept: "source",
      sourceValue: "Alexandra",
      targetValue: "Alex",
      appliedValue: "Alexandra",
    });
  });

  it("writes nothing to the target when keep is 'target', but still records the audit entry", () => {
    const planned = planMerge({
      source: SOURCE,
      target: TARGET,
      fieldResolutions: { dob: { keep: "target" } },
      reason: "dup",
    });

    expect(planned.targetFieldUpdates).toEqual({});
    expect(planned.mergedFieldDiff.dob).toEqual({
      kept: "target",
      sourceValue: "1940-02-03",
      targetValue: "1940-02-04",
      appliedValue: "1940-02-04",
    });
  });

  it("applies the reviewer's custom value when keep is 'custom'", () => {
    const planned = planMerge({
      source: SOURCE,
      target: TARGET,
      fieldResolutions: { dob: { keep: "custom", customValue: "1940-02-05" } },
      reason: "dup",
    });

    expect(planned.targetFieldUpdates).toEqual({ dob: "1940-02-05" });
    expect(planned.mergedFieldDiff.dob).toMatchObject({
      kept: "custom",
      sourceValue: "1940-02-03",
      targetValue: "1940-02-04",
      appliedValue: "1940-02-05",
    });
  });

  it("lets a custom resolution clear a field with an explicit null", () => {
    const planned = planMerge({
      source: SOURCE,
      target: TARGET,
      fieldResolutions: { legalMiddleName: { keep: "custom", customValue: null } },
      reason: "dup",
    });

    expect(planned.targetFieldUpdates).toEqual({ legalMiddleName: null });
    expect(planned.mergedFieldDiff.legalMiddleName?.appliedValue).toBeNull();
  });

  it("treats a field the row does not carry as undefined, not as an error", () => {
    const planned = planMerge({
      source: SOURCE,
      target: TARGET,
      fieldResolutions: { pronounsCode: { keep: "source" } },
      reason: "dup",
    });

    expect(planned.mergedFieldDiff.pronounsCode).toEqual({
      kept: "source",
      sourceValue: undefined,
      targetValue: undefined,
      appliedValue: undefined,
    });
  });

  it("resolves several fields independently and records every one", () => {
    const planned = planMerge({
      source: SOURCE,
      target: TARGET,
      fieldResolutions: {
        legalFirstName: { keep: "source" },
        legalLastName: { keep: "target" },
        raceCodes: { keep: "source" },
      },
      reason: "dup",
    });

    expect(planned.targetFieldUpdates).toEqual({
      legalFirstName: "Alexandra",
      raceCodes: ["2106-3"],
    });
    expect(Object.keys(planned.mergedFieldDiff).sort()).toEqual([
      "legalFirstName",
      "legalLastName",
      "raceCodes",
    ]);
  });

  it("reads only the declared fields: other columns on the rows never reach the plan", () => {
    const wide = subject("pat_source", { mrn: "MRN-SOURCE", legalFirstName: "Alexandra" });

    const planned = planMerge({
      source: wide,
      target: TARGET,
      fieldResolutions: { legalFirstName: { keep: "source" } },
      reason: "dup",
    });

    expect(planned.targetFieldUpdates).toEqual({ legalFirstName: "Alexandra" });
    expect(planned.mergedFieldDiff).not.toHaveProperty("mrn");
  });

  it.each(["mrn", "id", "organizationId", "status", "mergedIntoId", "notAColumn"])(
    "refuses a resolution for %s, which is not a mergeable field",
    (field) => {
      expect(MERGEABLE_PATIENT_FIELDS as readonly string[]).not.toContain(field);

      expect(() =>
        planMerge({
          source: SOURCE,
          target: TARGET,
          fieldResolutions: { [field]: { keep: "source" } },
          reason: "dup",
        }),
      ).toThrow(UnknownMergeFieldError);
    },
  );

  it("refuses the whole plan when one resolution is unknown, rather than applying the valid ones", () => {
    expect(() =>
      planMerge({
        source: SOURCE,
        target: TARGET,
        fieldResolutions: { legalFirstName: { keep: "source" }, mrn: { keep: "source" } },
        reason: "dup",
      }),
    ).toThrow("'mrn' is not a mergeable patient field");
  });

  it("accepts every declared mergeable field", () => {
    const fieldResolutions = Object.fromEntries(
      MERGEABLE_PATIENT_FIELDS.map((field) => [field, { keep: "target" as const }]),
    );

    const planned = planMerge({ source: SOURCE, target: TARGET, fieldResolutions, reason: "dup" });

    expect(Object.keys(planned.mergedFieldDiff)).toHaveLength(MERGEABLE_PATIENT_FIELDS.length);
  });

  it("does not mutate its inputs", () => {
    const source = subject("pat_source", { legalFirstName: "Alexandra" });
    const target = subject("pat_target", { legalFirstName: "Alex" });
    const before = JSON.stringify({ source, target });

    planMerge({
      source,
      target,
      fieldResolutions: { legalFirstName: { keep: "source" } },
      reason: "dup",
    });

    expect(JSON.stringify({ source, target })).toBe(before);
  });
});
