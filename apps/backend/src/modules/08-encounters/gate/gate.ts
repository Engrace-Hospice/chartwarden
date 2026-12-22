// apps/backend/src/modules/08-encounters/gate/gate.ts — the §2.6 Layer-3 compliance gate (#121).
//
// "The gate is a pure function over the finalized state. Returns `{ pass: true } | { pass: false,
// remediation: [...] }`" — spec §2.6. This is that function. It follows the lifecycle module's rule
// exactly: NO IO. Every fact a check needs (the stored selection tree, M7's care-plan overdue status)
// is resolved by the service and passed in, so the gate is decidable in a unit test and identical in
// the Drizzle service and the in-memory slice.
//
// What each of the twelve §2.6 checks, and the ADR-0114 draft check, is today — evaluated here, enforced elsewhere in the same
// transition, or deferred with a named blocker — is the register in ./checks. Read that first; it is
// the honest inventory, and `gate.test.ts` pins it against what this file actually decides.
import {
  type RecordedAdl,
  type RecordedNutrition,
  type VitalField,
  requiredScalesFor,
  requiredVitalsFor,
  resolveTemplate,
} from "@chartwarden/hearthnote";
import {
  type CarePlanOverdueStatus,
  type EncounterDiscipline,
  type EncounterType,
  type ScaleType,
  statesAdlItemLevel,
} from "@chartwarden/types";
import { ACTION_CODE, type SectionAction } from "../drafting/section-state";
import { EncounterStateError } from "../lifecycle/errors";
import type { GateCheckId } from "./checks";

/** §2.6 check 2's remediation copy, keyed by the roster field (`STANDARD_VITALS_ROSTER`'s vocabulary). */
const VITAL_FIELD_LABEL: Readonly<Record<VitalField, string>> = {
  bp: "BP",
  heartRate: "HR",
  respiratoryRate: "RR",
  temperature: "T",
  spo2: "SpO2",
  pain: "pain",
};

/**
 * One section as the gate sees it: the id, how many vocabulary entries it carries, and whether the
 * clinician attached prose. Deliberately NOT the section's content — §2.6 check 1 asks whether a
 * section is populated, and presence is answerable without reading (or decrypting) a word of PHI.
 */
export interface GateSectionSelection {
  readonly sectionId: string;
  readonly entryCount: number;
  readonly hasFreeText: boolean;
}

/** The facts the encounter gate decides over (all resolved upstream — see the module header). */
export interface EncounterGateFacts {
  readonly encounterType: EncounterType;
  readonly discipline: EncounterDiscipline;
  /** The stored HearthNote selection tree. An empty array is the "nothing was documented" case. */
  readonly sections: readonly GateSectionSelection[];
  /**
   * M7 §7.8 `CarePlanReader.isReviewOverdue`. `null` means the patient has no active care plan, which
   * is NOT a failure: there is no review window to have missed. Only `overdue: true` blocks.
   */
  readonly carePlanOverdue: CarePlanOverdueStatus | null;
  /**
   * §2.6 check 2 — the union, across every `vitals` row this encounter carries, of fields with a
   * non-null value (`bp` needs BOTH `bpSystolic`/`bpDiastolic`). Resolved upstream because the gate
   * takes no IO; see `requiredVitalsFor` (@chartwarden/hearthnote) for what a template requires.
   */
  readonly vitalsCaptured: ReadonlySet<VitalField>;
  /**
   * §2.6 check 2's escape hatch — the union of fields named in any `vitals` row's
   * `clinically_not_indicated_fields`, restricted to the {@link VitalField} vocabulary (an unrecognized
   * string in that free-text column is neither a capture nor a valid escape).
   */
  readonly vitalsClinicallyNotIndicated: ReadonlySet<VitalField>;
  /**
   * §2.6 check 3 — which of `requiredScalesFor(encounterType)`'s scales M9's `LatestAssessmentProvider`
   * already has an active row for, on this patient. Resolved upstream (the gate takes no IO); empty
   * when the type requires none, in which case this set is never consulted.
   */
  readonly scalesPresent: ReadonlySet<ScaleType>;
  /**
   * §2.6 check 1 — section ids a RECORDED finding populates (the saved ADL or nutrition record, when it states something), see
   * {@link sectionsPopulatedByFindings}. Resolved upstream; absent means no finding is recorded on the visit.
   */
  readonly findingSections?: ReadonlySet<string>;
  /**
   * Check 13 (ADR-0114) — the drafted sections that still need the clinician, from the SIGNER's recomputed draft against the stored
   * confirmations. ABSENT when the tenant has the draft switched off (the check does not run); an empty list means every drafted
   * section is resolved. A draft that could not be computed never reaches here: the service refuses with COMPLIANCE_GATE_UNAVAILABLE.
   */
  readonly draftSectionActions?: readonly SectionAction[];
  /**
   * Check 1 (ADR-0114) — the sections the clinician CONFIRMED drafted text for: confirmed against the signer's recomputed draft (the bound
   * hash still matches), so that text is what the note will say for the section. Such a section counts as populated even with no selection
   * or free text of the clinician's own. A deselected, never resolved, stale or undrafted section is not in the set (a deselected section
   * still passes through the clinician's own selections and free text). ABSENT when the draft is off, and then check 1 is exactly as it was.
   */
  readonly draftConfirmedSectionIds?: ReadonlySet<string>;
}

/**
 * An ADL record populates a section only through an ADL ITEM level (a devices- or continence-only record states no assistance level).
 * The rule lives in @chartwarden/types so the web composer's "documented" mark applies the same one.
 */
const statesAdlLevel = (adl: RecordedAdl | undefined): boolean => statesAdlItemLevel(adl?.items);

/** A nutrition record populates a section once at least one of its fields is recorded (a recorded 0 percent counts). */
const statesNutritionField = (nutrition: RecordedNutrition | undefined): boolean =>
  Object.values(nutrition ?? {}).some((v) => v !== undefined && v !== null);

/**
 * The template sections a recorded finding stands in for: a section that states the saved ADL record (`adlSummary`) is populated
 * once the record carries at least one ADL item level, and likewise nutrition with at least one recorded field: the clinician has
 * documented it in the panel, not in the selections. A record that states nothing (devices only, an empty nutrition record) does
 * not populate a required section, because the signed note would carry no sentence for it. This is the one definition of "a
 * required finding section is populated"; the template flags only say WHICH sections state which record.
 *
 * There is no wound term: a wound is M9's record, read through a seam outside any transaction, and no template requires its wound
 * section (`woundSummary`), so check 1 never asks whether a wound populates it. The composer rail still shows that section as
 * documented once a wound is assessed at the visit (`sectionsFilledByRecords` in the web). `encounter-gate-wound-section.test.ts`
 * fails the day a wound section becomes required; the visit's wounds must then be counted here in the same change.
 */
export function sectionsPopulatedByFindings(
  encounterType: EncounterType,
  discipline: EncounterDiscipline,
  recorded: { readonly adl?: RecordedAdl; readonly nutrition?: RecordedNutrition },
): ReadonlySet<string> {
  const adl = statesAdlLevel(recorded.adl);
  const nutrition = statesNutritionField(recorded.nutrition);
  const template = resolveTemplate(encounterType, discipline);
  const ids = (template?.sections ?? [])
    .filter((s) => (adl && s.adlSummary === true) || (nutrition && s.nutritionSummary === true))
    .map((s) => s.id);
  return new Set(ids);
}

/** One structured remediation hint — the §2.6 "422 with remediation" payload, one entry per failure. */
export interface GateRemediation {
  /** Which §2.6 check produced this (lines the UI's copy up with the register). */
  readonly check: GateCheckId;
  /** The machine-readable remediation code the UI keys its message off. */
  readonly code: string;
  /** The field/section the UI scrolls to and highlights, when the failure names one. */
  readonly field?: string;
  readonly message: string;
}

export type GateResult =
  | { readonly pass: true }
  | { readonly pass: false; readonly remediation: readonly GateRemediation[] };

/** A section counts as populated when it carries ≥ 1 selection OR the clinician's own prose (§2.6). */
function isPopulated(s: GateSectionSelection): boolean {
  return s.entryCount > 0 || s.hasFreeText;
}

/**
 * Run the §2.6 gate for one encounter. Used as a PREVIEW at finalize (a failure keeps the row in draft
 * with the remediation list) and ENFORCED at sign (§2.6 "always-on, signing-blocking").
 */
export function runEncounterComplianceGate(facts: EncounterGateFacts): GateResult {
  const remediation: GateRemediation[] = [];

  // ── Check 1 — every required template section is populated ────────────────────────────────────────
  const template = resolveTemplate(facts.encounterType, facts.discipline);
  if (template === undefined) {
    // An illegal pair is a §2.7 service guard (INVALID_ENCOUNTER_DISCIPLINE_PAIR) that runs long before
    // this, and the DB CHECK is under that. Reaching here means both were bypassed, so the gate refuses
    // rather than passing a note it has no template to judge.
    remediation.push({
      check: "required_sections",
      code: "NO_TEMPLATE_FOR_PAIR",
      message: `no HearthNote template exists for '${facts.encounterType} × ${facts.discipline}'`,
    });
  } else {
    const populated = new Set([
      ...facts.sections.filter(isPopulated).map((s) => s.sectionId),
      ...(facts.findingSections ?? []),
      ...(facts.draftConfirmedSectionIds ?? []),
      ...(facts.vitalsCaptured.size > 0 || facts.vitalsClinicallyNotIndicated.size > 0
        ? ["vitals_review"]
        : []),
    ]);
    for (const section of template.sections) {
      if (!section.required || populated.has(section.id)) continue;
      remediation.push({
        check: "required_sections",
        code: "MISSING_SECTION",
        field: section.id,
        message: `'${section.heading}' is required for a ${facts.encounterType} note and has no selections`,
      });
    }

    // ── Check 2 — required vitals per (type × discipline) template, or clinically_not_indicated (#125) ─
    for (const field of requiredVitalsFor(template)) {
      if (facts.vitalsCaptured.has(field) || facts.vitalsClinicallyNotIndicated.has(field))
        continue;
      remediation.push({
        check: "required_vitals",
        code: "MISSING_VITAL",
        field,
        message: `${VITAL_FIELD_LABEL[field]} not captured — required for ${facts.encounterType}`,
      });
    }
  }

  // ── Check 3 — required clinical scales per encounter type, via M9's LatestAssessmentProvider (#125) ──
  for (const scale of requiredScalesFor(facts.encounterType)) {
    if (facts.scalesPresent.has(scale)) continue;
    remediation.push({
      check: "required_scales",
      code: "MISSING_SCALE",
      field: scale,
      message: `${scale.toUpperCase()} not captured — required for ${facts.encounterType}`,
    });
  }

  // ── Check 6 — the M7 care-plan review window (CoP 418.56) ─────────────────────────────────────────
  const cp = facts.carePlanOverdue;
  if (cp?.overdue) {
    remediation.push({
      check: "care_plan_review",
      code: "CARE_PLAN_REVIEW_OVERDUE",
      field: "carePlan",
      message: cp.initialOverdue
        ? "the patient's care plan has not had its 5-day initial review"
        : "the patient's care plan is past its 15-day review window",
    });
  }

  // ── Check 13 — every drafted section is resolved against the draft as it stands now (ADR-0114) ───────
  for (const action of facts.draftSectionActions ?? []) {
    remediation.push({
      check: "draft_sections_resolved",
      code: ACTION_CODE[action.reason],
      field: action.sectionId,
      message:
        action.reason === "unresolved"
          ? `the drafted section '${action.sectionId}' has not been confirmed or deselected`
          : `the drafted section '${action.sectionId}' changed after it was resolved: review it and resolve it again`,
    });
  }

  return remediation.length === 0 ? { pass: true } : { pass: false, remediation };
}

/**
 * Run the gate for one addendum. NARROWER than the encounter gate, and deliberately: §2.6 names an
 * addendum template (`addendum_clinical_finding_v1`) that the registry does not contain, so an
 * addendum's REQUIRED-section set is undefined — and judging it against the parent's set would demand
 * a full visit note from a one-finding correction. What is defined without that template is that an
 * addendum with nothing in it documents nothing, which is the check run here.
 *
 * `confirmedAmendedSections` (ADR-0114 VN-D30) is how many sections the addendum names that its author has CONFIRMED: only a count, never the
 * text. A confirmed amended section is content (it becomes a sealed amendment row at sign), so an amending addendum whose only content is that
 * is not empty. One whose sections are all deselected or unresolved, with no selection or annotation, still is.
 */
export function runAddendumComplianceGate(
  sections: readonly GateSectionSelection[],
  confirmedAmendedSections: number,
): GateResult {
  if (confirmedAmendedSections > 0 || sections.some(isPopulated)) return { pass: true };
  return {
    pass: false,
    remediation: [
      {
        check: "required_sections",
        code: "ADDENDUM_EMPTY",
        message:
          "an addendum must carry at least one selection, free-text annotation or confirmed amended section before it signs",
      },
    ],
  };
}

/**
 * Raise the §2.6 "422 with structured remediation hints" when the gate failed. The remediation rides
 * the M1 error envelope's own `details` array (`{ field?, code, message }`) — the shape §4.3 already
 * publishes — so the UI's "scroll to the first remediation and highlight the field" flow needs no new
 * response contract.
 *
 * The service calls this and then hands `result.pass` to the state machine, which guards the same
 * condition again. That is not redundancy for its own sake: `transitionEncounter` is a pure function
 * with other callers (`planF2fDualWrite`, the in-memory slice), so its guard is the floor and this is
 * the layer that can say WHY — the same relationship `validateVitals` has with the `vitals_*` DB CHECKs.
 */
export function assertGatePassed(result: GateResult, at: "finalize" | "sign"): void {
  if (result.pass) return;
  throw new EncounterStateError(
    "COMPLIANCE_GATE_FAILED",
    at === "finalize"
      ? "the Layer-3 compliance gate did not pass; the encounter stays in draft"
      : "the Layer-3 compliance gate did not pass; the encounter cannot be signed",
    result.remediation.map((r) => ({
      ...(r.field === undefined ? {} : { field: r.field }),
      code: r.code,
      message: r.message,
    })),
  );
}
