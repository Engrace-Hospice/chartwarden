// apps/backend/src/modules/06-admission/certification — M6-T08 recertification CTI sign (§7.3) +
// Face-to-Face window math (§7.4) + the compliance-officer F2F window override (§7.5). PURE domain
// rules the routes/service slice composes over its dataset; the org-timezone window math is the single
// source of truth for the D4 written-cert deadline and the CMS 418.22 F2F window.

export {
  ADEQUACY_FLAG_CODES,
  ADEQUACY_REASON_CODES,
  type AdequacyCtiFact,
  type AdequacyDecisionSummary,
  type AdequacyF2fFact,
  type AdequacyFlagCode,
  type AdequacyInput,
  type AdequacyPeriodFact,
  type AdequacyReasonCode,
  type AdequacyResult,
  type AdequacySection,
  type F2fWindowBasis,
  evaluatePeriodAdequacy,
  f2fRequiredForSequence,
  pickCertification,
  pickFaceToFace,
  summarizeAdequacy,
} from "./adequacy";
// F-226 — real F2F dates: expected period start, window-start resolution, encounter-date sanity.
export {
  F2F_MAX_ENCOUNTER_AGE_DAYS,
  type F2fWindowStartSource,
  assertPlausibleEncounterDate,
  expectedStartFromPriorEnd,
  resolveF2fWindowStart,
} from "./f2f-window";
export {
  type CtiSignProgress,
  type RecertSignFacts,
  type RecertSignOutcome,
  decideRecertSign,
} from "./recert";
export {
  DEFAULT_ORG_TIME_ZONE,
  F2F_PRIOR_WINDOW,
  type F2fWindow,
  type F2fWindowStatus,
  WRITTEN_CERT_DEADLINE_DAYS,
  addCalendarDays,
  computeF2fWindow,
  computeWrittenCertDeadline,
  decideF2fWindowStatus,
  endOfOrgDayInstant,
  isF2fScheduledWithinWindow,
  isWrittenCertOverdue,
  localDateOfInstant,
} from "./window-math";
