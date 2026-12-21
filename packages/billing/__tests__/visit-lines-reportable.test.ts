// @chartwarden/billing — rule `visit_lines_reportable` (visits, warn, regulatory): a billable visit that could not be
// built into a claim line (no documented duration, no covering level-of-care period) is skipped, never guessed —
// and surfaced here, naming encounter ids only, so a biller can document it. Never blocks the claim.
import {
  type ValidationContext,
  type VisitReportingSnapshot,
  summarizeRuleRun,
  visitLinesReportable,
} from "@chartwarden/billing";
import { describe, expect, it } from "vitest";
import { passingContext } from "./_fixtures";

const run = (visitReporting: VisitReportingSnapshot | undefined) => {
  const ctx: ValidationContext = { ...passingContext(), visitReporting };
  return visitLinesReportable.check(ctx, visitLinesReportable.defaultParameters ?? {});
};

describe("visit_lines_reportable", () => {
  it("is a platform-floor rule without an override path", () => {
    expect(visitLinesReportable).toMatchObject({
      key: "visit_lines_reportable",
      version: 2,
      category: "visits",
      severity: "warn",
      regulatoryRequired: true,
    });
    expect(visitLinesReportable.overrideRoleRequired).toBeUndefined();
  });

  it("skips (not applicable) when no visit reporting was materialized", () => {
    const r = run(undefined);
    expect(r.passed).toBe(true);
    expect(r.annotations?.skipReason).toBe("not_applicable");
  });

  it("passes when every billable visit became a line", () => {
    const r = run({ unresolved: [], deferredCount: 0 });
    expect(r.passed).toBe(true);
    expect(r.annotations?.skipReason).toBeUndefined();
  });

  it("warns, naming the encounter ids and reasons, when visits could not be reported", () => {
    const r = run({
      unresolved: [
        { encounterId: "enc-1", reason: "duration_missing" },
        { encounterId: "enc-2", reason: "no_level_of_care_period" },
      ],
      deferredCount: 0,
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("warn");
    expect(r.annotations?.observed).toMatchObject({ unreportedVisitCount: 2 });
    expect(r.annotations?.defects).toEqual([
      {
        code: "VISIT_DURATION_MISSING",
        message: expect.stringContaining("no documented start/end time"),
        refs: { encounterId: "enc-1" },
      },
      {
        code: "VISIT_NO_LEVEL_OF_CARE_PERIOD",
        message: expect.stringContaining("level-of-care period"),
        refs: { encounterId: "enc-2" },
      },
    ]);
    expect(r.annotations?.remediation?.fixAction).toBe("document_visit_in_m8");
  });

  it("carries no PHI: ids and codes only in the message and defects", () => {
    const r = run({
      unresolved: [{ encounterId: "enc-1", reason: "duration_missing" }],
      deferredCount: 0,
    });
    expect(JSON.stringify(r)).not.toMatch(/patient|name|mbi/i);
  });

  it("directs an unqualified video visit to billing policy review and states that no in-person line was emitted", () => {
    const r = run({
      unresolved: [{ encounterId: "enc-video", reason: "video_reporting_unqualified" }],
      deferredCount: 0,
    });
    expect(r.annotations?.defects).toEqual([
      expect.objectContaining({
        code: "VISIT_VIDEO_REPORTING_UNQUALIFIED",
        message: expect.stringContaining("no in-person visit line was emitted"),
        refs: { encounterId: "enc-video" },
      }),
    ]);
    expect(r.annotations?.remediation).toMatchObject({
      fixAction: "review_visit_reporting_policy",
    });
    expect(r.annotations?.remediation?.summary).toContain("before submission");
    expect(r.severity).toBe("error");
    expect(summarizeRuleRun([r], new Set([visitLinesReportable.key])).blockingFailures).toBe(1);
  });

  it("blocks an unconfirmed modality instead of treating it as in person", () => {
    const r = run({
      unresolved: [{ encounterId: "enc-unknown", reason: "modality_unconfirmed" }],
      deferredCount: 0,
    });
    expect(r.severity).toBe("error");
    expect(r.annotations?.defects).toEqual([
      expect.objectContaining({
        code: "VISIT_MODALITY_UNCONFIRMED",
        refs: { encounterId: "enc-unknown" },
      }),
    ]);
    expect(summarizeRuleRun([r], new Set([visitLinesReportable.key])).blockingFailures).toBe(1);
  });
});
