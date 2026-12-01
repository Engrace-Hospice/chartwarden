// @chartwarden/billing — §4.5 rule `visit_lines_reportable` (visits, regulatory). CMS requires every visit by
// hospice staff on the claim (Pub. 100-04 ch. 11 §30.3), in 15-minute units. A billable visit with no documented
// duration or outside every level-of-care period is surfaced as a warning. A video visit without a qualified
// representation, or a visit with unconfirmed modality, is a blocking error so it cannot reach submission without
// a reportable line. PURE: reads ctx only.
import type { RuleDefect, VisitReportingSnapshot } from "./types";
import type { Rule } from "./types";
import { fail, pass, skip } from "./types";

const KEY = "visit_lines_reportable";

type Unresolved = VisitReportingSnapshot["unresolved"][number];

const DEFECT_BY_REASON: Readonly<Record<Unresolved["reason"], { code: string; message: string }>> =
  {
    duration_missing: {
      code: "VISIT_DURATION_MISSING",
      message:
        "The visit has no documented start/end time, so its 15-minute units cannot be reported.",
    },
    no_level_of_care_period: {
      code: "VISIT_NO_LEVEL_OF_CARE_PERIOD",
      message:
        "No level-of-care period covers the visit date, so the visit cannot be placed on the claim.",
    },
    modality_unconfirmed: {
      code: "VISIT_MODALITY_UNCONFIRMED",
      message:
        "The visit delivery modality is missing or unconfirmed, so no in-person visit line was emitted.",
    },
    video_reporting_unqualified: {
      code: "VISIT_VIDEO_REPORTING_UNQUALIFIED",
      message:
        "No approved claim-line representation is configured for this video-delivered visit; no in-person visit line was emitted.",
    },
  };

const defectOf = (u: Unresolved): RuleDefect => ({
  ...DEFECT_BY_REASON[u.reason],
  refs: { encounterId: u.encounterId },
});

export const visitLinesReportable: Rule = {
  key: KEY,
  version: 2,
  category: "visits",
  title: "Billable visits are reported on the claim",
  description:
    "Every billable visit by hospice staff is reported as its own 15-minute-unit line (CMS Pub. 100-04 ch. 11 " +
    "§30.3). A visit with no documented duration or covering level-of-care period is listed as a warning; an " +
    "unconfirmed modality or unqualified video visit blocks submission because no supported line can be emitted.",
  severity: "warn",
  regulatoryRequired: true,
  check: (ctx) => {
    if (ctx.visitReporting === undefined) {
      return skip(
        KEY,
        "warn",
        "not_applicable",
        "No visit reporting was materialized for this claim.",
      );
    }
    const { unresolved } = ctx.visitReporting;
    if (unresolved.length === 0) {
      return pass(KEY, "warn", "Every billable visit is reported on the claim.");
    }
    const unqualifiedVideo = unresolved.some((u) => u.reason === "video_reporting_unqualified");
    const unconfirmedModality = unresolved.some((u) => u.reason === "modality_unconfirmed");
    const severity = unqualifiedVideo || unconfirmedModality ? "error" : "warn";
    const result = fail(
      KEY,
      severity,
      `${unresolved.length} billable visit(s) could not be reported on the claim.`,
      {
        summary: unqualifiedVideo
          ? "Resolve the approved claim-reporting treatment for each video visit with the billing owner before submission; no in-person visit line was emitted."
          : unconfirmedModality
            ? "Confirm the delivery modality in the clinical record before submission; no in-person visit line was emitted."
            : "Document the visit start/end times (or the level of care covering the visit date) in the clinical record, then re-validate; the claim is missing these visit lines until then.",
        blameTarget: "encounter",
        fixAction:
          unqualifiedVideo || unconfirmedModality
            ? "review_visit_reporting_policy"
            : "document_visit_in_m8",
      },
      { unreportedVisitCount: unresolved.length },
    );
    return {
      ...result,
      annotations: { ...result.annotations, defects: unresolved.map(defectOf) },
    };
  },
};
