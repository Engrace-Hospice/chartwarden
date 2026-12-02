// @chartwarden/auth · abac (M3 — Authorization). Owned per module-manifest.ts codePath
// `packages/auth/src/abac`. The Authorization Contract's ABAC surface — `requireAbac` /
// `requireStepUp` + the break-glass branch seams (M3-T05) — ships in ./require-abac; the
// named-predicate registry it consumes (the seam every later module registers into) ships
// in ./registry (M3-T07).
export {
  type AbacPredicate,
  DEVICE_ATTESTATION_ATTRIBUTE,
  type DeviceAttestation,
  M3_INTRINSIC_PREDICATES,
  type PredicateRegistry,
  abacRegistry,
  createPredicateRegistry,
  deviceAttestationValid,
  locationScope,
  providerEntityScope,
  registerAbacRegistry,
  registerPredicate,
  registerPredicateIdempotent,
  resetAbacRegistry,
} from "./registry";
export {
  type AbacContext,
  type AbacEvaluator,
  type AbacTarget,
  BREAK_GLASS_ATTRIBUTE,
  type BreakGlassAccess,
  type BreakGlassAuditHook,
  type BreakGlassChecker,
  type BreakGlassGrant,
  type BreakGlassSubjectResolver,
  type RequireAbacOptions,
  registerBreakGlassSubject,
  requireAbac,
  requireAnyAbac,
  requireStepUp,
  resetAbacEvaluator,
  resetAuthorizationContract,
  resetBreakGlassAuditHook,
  resetBreakGlassChecker,
  resetBreakGlassSubjects,
  setAbacEvaluator,
  setBreakGlassAuditHook,
  setBreakGlassChecker,
  singleBreakGlassSubject,
} from "./require-abac";
export { isStepUpRecent } from "./step-up";
