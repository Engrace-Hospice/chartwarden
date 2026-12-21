// apps/backend/src/modules/18-evv/routes/read-scope.ts — the narrowing the M18 EVV event reads apply (the
// `caseload_or_scope` that `evv.read` declares; M18 spec §4.6, §6). Org-wide scope roles and team-wide visit
// readers see every event; everyone else sees the events of the patients on their caseload (plus the one patient
// a pinned session names) and the events they posted themselves. A row outside that reads as ABSENT (404), never
// as forbidden. Fail-CLOSED: a caseload that cannot be resolved narrows to the caller's own events.
//
// This is the same derivation the M5 census and the M17 visit reads use (`hasOrgWideScope`, the M5
// `CaseloadProvider` seam, the `visit.read_team` widening), kept local because the modules may not import each
// other. A preHandler can refuse a collection but cannot filter one, so the list narrows in the read service.
import { hasOrgWideScope, resolveActorPermissions } from "@chartwarden/auth";
import type { FastifyRequest } from "fastify";

/** Who an event read is narrowed to. */
export interface EvvReadScope {
  /** The patients the actor may read EVV events for; `null` = unrestricted (org-wide scope / team reader). */
  readonly patientIds: readonly string[] | null;
  /** The acting membership: the events it posted and the visits assigned to it are always readable. */
  readonly membershipId: string;
}

/**
 * No narrowing, for a caller that has already decided the actor may read the whole org (a test, a job). A route
 * never uses it: it builds the scope from the request with {@link evvReadScopeOf}.
 */
export const UNRESTRICTED_EVV_READ_SCOPE: EvvReadScope = { patientIds: null, membershipId: "" };

/**
 * Hard row cap on an event list: page further back with the `to` filter (the list is newest-first). `to` is an
 * inclusive bound, so the next page repeats the rows that share the previous page's oldest `eventAt`.
 */
export const EVV_EVENT_LIST_LIMIT = 500;

/** Permission that widens EVV reads from the caller's caseload to the whole team (M17 §4.6, the visit reads). */
const READ_TEAM_PERMISSION = "visit.read_team";

/** The patients on a clinician's caseload; `userId` is the M2 USER id (what `patient_assignment` keys on). */
export type EvvCaseloadPatientIds = (q: {
  organizationId: string;
  userId: string;
}) => Promise<readonly string[]>;

/** Whether an event is readable under `scope`. */
export function eventInScope(
  event: { readonly patientId: string; readonly postingMembershipId: string },
  scope: EvvReadScope,
): boolean {
  return (
    scope.patientIds === null ||
    scope.patientIds.includes(event.patientId) ||
    event.postingMembershipId === scope.membershipId
  );
}

/** Whether a visit's EVV bracket is readable under `scope`. */
export function visitInScope(
  visit: { readonly patientId: string; readonly assignedMembershipId: string },
  scope: EvvReadScope,
): boolean {
  return (
    scope.patientIds === null ||
    scope.patientIds.includes(visit.patientId) ||
    visit.assignedMembershipId === scope.membershipId
  );
}

/** The scope of an authenticated request's actor; `membershipId` is the acting membership. */
export async function evvReadScopeOf(
  request: FastifyRequest,
  membershipId: string,
  caseloadPatientIds: EvvCaseloadPatientIds,
): Promise<EvvReadScope> {
  const ctx = request.context;
  if (hasOrgWideScope(ctx.roles ?? [])) return { patientIds: null, membershipId };
  const granted = await resolveActorPermissions({
    organizationId: ctx.organizationId,
    userId: ctx.userId,
  });
  if (granted.has(READ_TEAM_PERMISSION)) return { patientIds: null, membershipId };
  const pinned = ctx.attributes?.sessionPatientId;
  const sessionIds = typeof pinned === "string" && pinned.length > 0 ? [pinned] : [];
  if (!ctx.userId) return { patientIds: sessionIds, membershipId };
  try {
    const caseload = await caseloadPatientIds({
      organizationId: ctx.organizationId,
      userId: ctx.userId,
    });
    return { patientIds: [...new Set([...caseload, ...sessionIds])], membershipId };
  } catch (error: unknown) {
    // Fail closed to the session-pinned patient and the actor's own events; ids and an error name only.
    request.log?.warn(
      {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        errorName: error instanceof Error ? error.name : "unknown",
      },
      "evv caseload lookup failed; read scope narrowed to own events",
    );
    return { patientIds: sessionIds, membershipId };
  }
}
