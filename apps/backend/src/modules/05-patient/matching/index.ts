// apps/backend/src/modules/05-patient/matching — the M5 patient-matching pipeline (M5-T06, §2.3).
// Pure engine the create/import/proposal services compose over: normalize → deterministic →
// probabilistic → classify (hard_block / soft_review / quiet_create). Auto-merge forbidden.

export {
  DEFAULT_THRESHOLDS,
  type DeterministicRule,
  type MatchAddress,
  type MatchCandidate,
  type MatchResult,
  type MatchSubject,
  type MatchThresholds,
  type ScoredCandidate,
  clampThresholds,
  probabilisticScore,
  runMatch,
} from "./matcher";
export {
  type RawSubject,
  normEmail,
  normIdentifier,
  normName,
  normalizeSubject,
  phoneLast7,
} from "./normalize";
export {
  FORBIDDEN_PROPOSAL_FIELDS,
  type ProposalStripResult,
  stripForbiddenProposalFields,
} from "./proposal-policy";
export { jaroWinkler, levenshtein } from "./similarity";
