// apps/backend/src/modules/21-supplies/routes/row-scope.ts — who may act on one supply request / comfort-kit
// dispatch row.
//
// A row belongs to a serving Location (the same Location §4.4(c) compares a controlled-substance dispatcher
// against) and to the member who raised it. The actor-facing state changes — cancel, confirm received, return,
// caregiver signature, deploy at patient — are open to:
//   • a holder of an org-wide role (`hasOrgWideScope`: the whole organisation is theirs),
//   • an actor assigned to the row's Location (server-assembled `request.context.locationIds`),
//   • the member who raised the request / dispatched the kit.
// Anyone else is refused with a 403: they may read the row (the read permissions are tenant-wide), but a state
// change on a Location they do not serve is not theirs to make. Nothing about the row is revealed beyond that.
// Deliberately NOT covered: the supply-team / courier operations (assign vendor, mark ordered, in transit or
// delivered, vendor invoice, coverage determination) and the return-processing operations (open a return, assign
// a retriever, reconcile, declare unreturnable). They are performed by the central supply team across Locations,
// so a Location rule would lock them out; narrowing them needs an explicit list of the supply-team roles first.
import { hasOrgWideScope } from "@chartwarden/auth";
import { ForbiddenError } from "@chartwarden/types";

/** The actor facts the rule decides over (a subset of `WriteActor`). */
export interface RowScopeActor {
  readonly roles: readonly string[];
  readonly locationIds: readonly string[];
  readonly membershipId: string;
}

/** The row facts the rule decides over. */
export interface RowScopeFacts {
  /** The serving Location the row is anchored to. */
  readonly locationId: string;
  /** The member who raised the request (supply request) or dispatched the kit (dispatch); null when unknown. */
  readonly ownerMembershipId: string | null;
}

/** Whether `actor` may act on a row with these facts. */
export function actorMayActOnRow(actor: RowScopeActor, row: RowScopeFacts): boolean {
  if (hasOrgWideScope(actor.roles)) return true;
  if (actor.locationIds.includes(row.locationId)) return true;
  return row.ownerMembershipId !== null && row.ownerMembershipId === actor.membershipId;
}

/** Refuse (403) an actor who may not act on the row. */
export function assertActorMayActOnRow(
  actor: RowScopeActor,
  row: RowScopeFacts,
  what: "supply request" | "comfort-kit dispatch",
): void {
  if (!actorMayActOnRow(actor, row)) {
    throw new ForbiddenError(`this ${what} belongs to a Location the actor is not assigned to`);
  }
}
