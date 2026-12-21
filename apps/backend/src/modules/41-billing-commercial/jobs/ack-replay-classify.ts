// apps/backend/src/modules/41-billing-commercial/jobs/ack-replay-classify.ts - PURE: may the operator tool replay this held acknowledgment? (#820)
//
// The same questions `replayRow` (ack-held-replay.ts) and `applyValidEvent` (ack-apply.ts) answer, asked in the same order but WITHOUT
// writing anything and WITHOUT ever abandoning a row: the tool only replays what applies, and leaves everything else exactly as it is
// (the audited automatic sweep, or an operator `resolve`, decides what leaves). The apply re-asks them under the row lock, and
// `applyValidEvent` itself is the final authority, so this can only be too cautious, never let an unsafe row through.
//
// A blocked verdict is a CODE (no record content), safe to print:
//   no_event                    pre-1279 mismatch row: nothing was kept to re-apply (the sweep closes it as abandoned_no_event)
//   newer_submission            a later submission reuses the control number: control numbers cycle, it must not inherit an old answer
//   aged                        past the 45-day window (see ACK_POLL_MAX_AGE_DAYS): an automatic sweep abandons it audited. A separate
//                               claim-status route handles inquiries; the tool NEVER touches aged events.
//   foreign_stream              held from another clearinghouse's stream than the one the operator named
//   invalid_event               the stored fields no longer validate (the sweep abandons it as abandoned_invalid)
//   scope_elsewhere             the control number belongs to another provider entity: never re-routed there
//   no_submission               no submission carries that control number
//   submission_not_open         every submission with that control number is already failed, voided or otherwise closed
//   submission_vendor_mismatch  the submission went out through a different clearinghouse than the stream the answer came from
//   receipt_missing             a payer-stage answer, but the submission has no recorded receipt yet (not `sent`)
import { type ValidAckEvent, validateAckEvent } from "../domain/ack-event";
import { ACK_POLL_MAX_AGE_DAYS, DAY_MS, MATCHABLE } from "./ack-apply";

export interface HeldRowFacts {
  readonly id: string;
  readonly eventId: string;
  readonly controlNumber: string | null;
  readonly reason: string;
  readonly clearinghouseKey: string;
  readonly event: unknown;
  readonly createdAt: Date;
  readonly providerEntityId: string;
}

/** Every submission of the organization that carries the row's control number, whatever its provider entity or status. */
export interface SubmissionFacts {
  readonly claimId: string;
  readonly providerEntityId: string;
  readonly status: string;
  readonly clearinghouseKey: string;
  readonly requestedAt: Date;
}

export type BlockedVerdict =
  | "no_event"
  | "newer_submission"
  | "aged"
  | "foreign_stream"
  | "invalid_event"
  | "scope_elsewhere"
  | "no_submission"
  | "submission_not_open"
  | "submission_vendor_mismatch"
  | "receipt_missing";

export type Classification =
  | { readonly verdict: "replay"; readonly event: ValidAckEvent }
  | { readonly verdict: BlockedVerdict };

const blocked = (verdict: BlockedVerdict): Classification => ({ verdict });

/** `vendor` is the clearinghouse key whose stream the operator is replaying; `now` fixes the 45-day boundary. */
export function classifyHeldRow(
  row: HeldRowFacts,
  submissions: readonly SubmissionFacts[],
  vendor: string,
  now: Date,
): Classification {
  const mine = submissions.filter((s) => s.providerEntityId === row.providerEntityId);
  const newest = mine.reduce<SubmissionFacts | null>(
    (a, s) => (a === null || s.requestedAt.getTime() > a.requestedAt.getTime() ? s : a),
    null,
  );
  if (row.event === null && row.reason !== "no_receipt") return blocked("no_event");
  if (newest && newest.requestedAt.getTime() > row.createdAt.getTime()) {
    return blocked("newer_submission");
  }
  // Age counts from the submission when there is one AND from the moment the answer was held, whichever is older (as replayRow does).
  const refTime = Math.min(
    row.createdAt.getTime(),
    newest?.requestedAt.getTime() ?? Number.POSITIVE_INFINITY,
  );
  if (refTime < now.getTime() - ACK_POLL_MAX_AGE_DAYS * DAY_MS) return blocked("aged");
  if (row.clearinghouseKey !== vendor) return blocked("foreign_stream");
  const checked = validateAckEvent({
    ...(row.event as Record<string, unknown> | null),
    eventId: row.eventId,
    controlNumber: row.controlNumber,
  });
  if (!checked.ok) return blocked("invalid_event");

  // what applyValidEvent decides: the best matchable submission of THIS provider entity, else another entity's, else nothing
  const found = MATCHABLE.map((status) => mine.find((s) => s.status === status)).find(
    (s) => s !== undefined,
  );
  if (!found) {
    if (submissions.some((s) => s.providerEntityId !== row.providerEntityId)) {
      return blocked("scope_elsewhere");
    }
    return blocked(mine.length > 0 ? "submission_not_open" : "no_submission");
  }
  if (found.clearinghouseKey !== vendor) return blocked("submission_vendor_mismatch");
  if (found.status !== "sent" && checked.event.stage !== "clearinghouse") {
    return blocked("receipt_missing");
  }
  return { verdict: "replay", event: checked.event };
}
