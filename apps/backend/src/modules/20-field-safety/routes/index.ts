// apps/backend/src/modules/20-field-safety/routes/index.ts — M20 route-service surface barrel.
// The split `{ readService, writeService }` deps each route plugin takes, plus the Drizzle-backed
// builders the composition root binds (the M15/M16/M19/M21/M24/M25/M26 routes/index.ts precedent).

export {
  type M20ReadActor,
  type M20WriteActor,
  actorOf,
  providerEntityOf,
  writeActorOf,
} from "./actor";
export {
  SAFETY_NO_COORDINATE_SENTINEL,
  type StoredCoordinates,
  coordinatesCaptured,
  decodeCoordinates,
  encodeCoordinates,
} from "./coordinates";
export {
  CALLER_OWNED_EFFECT_KINDS,
  type EffectContext,
  type EffectPatch,
  MissingSafetyOutboxPayloadError,
  type SosStateHistoryInsert,
  type SosStateHistoryPort,
  UnknownSafetyEffectError,
  runEffects,
} from "./effects-runner";
export {
  ABAC_ANY,
  ABAC_DASHBOARD,
  ABAC_FIELD_ELIGIBLE,
  ABAC_INCIDENT_EDIT,
  ABAC_INCIDENT_SUBJECT,
  ABAC_IN_ORG,
  ABAC_SELF,
  ABAC_SELF_OR_SUPERVISOR,
  ABAC_SOS_COORDS,
  ABAC_SOS_RESPONDER,
  ABAC_SUPERVISOR,
  ABAC_SUPERVISOR_OR_SELF,
  P,
  STEP_UP,
} from "./guards";
export { M20_PAGE_SIZES } from "./page-sizes";
export type {
  ActiveSosView,
  CheckInFilters,
  DashboardFilters,
  HighRiskAreaFilters,
  IncidentFilters,
  LocationStreamFilters,
  M20ReadService,
  SafetyCheckInView,
  SafetyConsentSurface,
  SafetyConsentView,
  SafetyHighRiskAreaView,
  SafetyIncidentView,
  SafetyMyDayView,
  SafetySosAlertView,
  SafetySubscriptionView,
  SosLocationStreamPage,
  SubscriptionFilters,
} from "./read-service";
export {
  CHECK_IN_AMENDMENT_GRACE_MINUTES,
  type M20ReadDeps,
  type SafetyDecipherPort,
  buildDrizzleM20ReadService,
  denyStubSafetyDecipherPort,
} from "./read-service-drizzle";
export type {
  AcknowledgeSosInput,
  AlertPort,
  AmendCheckInInput,
  CancelSosInput,
  CancelSosResult,
  CoordinateInput,
  CreateHighRiskAreaInput,
  CreateIncidentInput,
  CreateSubscriptionInput,
  DeleteSubscriptionResult,
  GrantConsentInput,
  M20WriteService,
  OshaSignoffInput,
  OutboxEmission,
  PatchHighRiskAreaInput,
  PatchIncidentInput,
  PatchPolicyInput,
  RaiseSosInput,
  RaiseSosResult,
  RecordCheckInInput,
  RecordCheckInResult,
  ResolveSosInput,
  RevokeConsentInput,
  SafetyCipherPort,
  SubmitIncidentInput,
  TransitionIncidentInput,
  WriteOutboxPort,
} from "./write-service";
export { type M20WriteDeps, buildDrizzleM20WriteService } from "./write-service-drizzle";

import type { M20ReadService } from "./read-service";
import type { M20WriteService } from "./write-service";

/** The two services every M20 route plugin composes over (bound to Drizzle at the composition root). */
export interface M20RouteServices {
  readonly readService: M20ReadService;
  readonly writeService: M20WriteService;
  /** GAP-032 - the SOS-terminus read surfaces (PSAP line, ledger status, readiness). Optional: a slice
   *  without a database mounts the rest of M20 unchanged. */
  readonly terminus?: import("./terminus.routes").TerminusRouteDeps;
}
