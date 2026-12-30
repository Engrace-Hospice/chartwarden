// apps/backend/src/modules/31-portal/jobs/telehealth-switch-off-sweep.ts — ends video visits while the
// platform-global video switch is off. The per-call gate (../telehealth/vendor-adapter.ts) already refuses
// new rooms, tokens and recordings; this closes what is already open: stop the recording, delete the vendor
// room (which puts participants out), then record the visit as ended. Every row update is audited by the
// `telehealth_visit` trigger under the correlation id below. A room the vendor will not close stays open in
// our records and is retried on the next tick.
//
// Telehealth consent is a condition of the whole visit, so the same close path also ends a patient's open visits
// once no consent is live: on revocation (the consumer), and for expiry, which needs no request or event, on
// every tick while the switch is on.
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, gt, notInArray, or, sql } from "drizzle-orm";
import type { M31EventEmitter } from "../events";
import type { PortalRoomCipher } from "../portal-crypto";
import type { TelehealthAdapterPort } from "../routes/index";
import { TELEHEALTH_ENDED_STATES, isTelehealthEnded } from "../telehealth/visit-lifecycle";
import type { M31ActiveOrgListPort } from "./post-discharge-grace-sweep";
import { M31_WORKER_SYSTEM_USER_ID } from "./queues";

const TV = schema.telehealthVisits;

/** The audit rows of a visit ended by the switch carry this correlation id. */
export const M31_SWITCH_OFF_CORRELATION_ID = "telehealth-vendor-switch-off";

// ponytail: already-ended visits are re-closed too when they were minted or ended within this window; a
// `vendor_room_closed_at` column would replace the window.
const ENDED_ROOM_LOOKBACK_MS = 24 * 60 * 60_000;

export interface VendorSwitchOffSweepDeps {
  readonly db: DbClient;
  readonly activeOrgs: M31ActiveOrgListPort;
  /** The platform-global switch. A throw counts as off, the same rule the per-call gate uses. */
  readonly platformSwitchEnabled: () => Promise<boolean>;
  /** Absent when no vendor is bound: nothing can be closed, so nothing is recorded as closed. */
  readonly vendor?: Pick<TelehealthAdapterPort, "endRoom" | "stopRecording">;
  readonly roomCipher: Pick<PortalRoomCipher, "decrypt">;
  /** Is `telehealth_consent` live for the patient? Throws when that cannot be read, so nothing is ended on a guess. */
  readonly consentActive: (organizationId: string, patientId: string) => Promise<boolean>;
  readonly events?: M31EventEmitter;
  readonly now?: () => Date;
  readonly warn?: (message: string, context: Record<string, string>) => void;
}

export interface VendorSwitchOffResult {
  readonly ended: number;
  readonly failed: number;
}

type Room = typeof TV.$inferSelect;

function roomsToClose(
  deps: Pick<VendorSwitchOffSweepDeps, "db">,
  organizationId: string,
  now: Date,
  patientId?: string,
) {
  return withOrgContext(
    deps.db,
    { organizationId, userId: M31_WORKER_SYSTEM_USER_ID },
    async (scoped) =>
      (scoped as unknown as DbClient)
        .select()
        .from(TV)
        .where(
          and(
            eq(TV.organizationId, organizationId),
            patientId ? eq(TV.patientId, patientId) : undefined,
            or(
              notInArray(TV.lifecycleState, [...TELEHEALTH_ENDED_STATES]),
              gt(TV.roomMintedAt, new Date(now.getTime() - ENDED_ROOM_LOOKBACK_MS)),
              gt(TV.visitEndedAt, new Date(now.getTime() - ENDED_ROOM_LOOKBACK_MS)),
            ),
          ),
        ),
  );
}

/** Records a closed room. Returns true when this ended the visit; false when it was already ended. */
function recordClosed(
  deps: Pick<VendorSwitchOffSweepDeps, "db" | "events">,
  room: Room,
  recordingStopped: boolean,
  now: Date,
  correlationId: string,
): Promise<boolean> {
  const organizationId = room.organizationId;
  return withOrgContext(
    deps.db,
    { organizationId, userId: M31_WORKER_SYSTEM_USER_ID },
    async (scoped) => {
      const tx = scoped as unknown as DbClient;
      await tx.execute(sql`SELECT set_config('app.correlation_id', ${correlationId}, true)`);
      // A recording is written down as stopped only when the vendor confirmed it in this pass. Otherwise
      // the flags and the id stay as they are, for follow-up in the vendor's console.
      const stoppedHere = room.vendorRecordingId !== null && recordingStopped;
      if (isTelehealthEnded(room.lifecycleState)) {
        // The flags of an ended visit record that it was recorded; only the running recording's id goes.
        if (stoppedHere) {
          await tx
            .update(TV)
            .set({ vendorRecordingId: null, updatedAt: now })
            .where(eq(TV.id, room.id));
        }
        return false;
      }
      const startedAt = room.visitStartedAt ?? now;
      // Guarded on the state read: a row that moved meanwhile is left for the next tick.
      const done = await tx
        .update(TV)
        .set({
          ...(stoppedHere
            ? { recordingEnabled: false, recordingRequested: false, vendorRecordingId: null }
            : {}),
          updatedAt: now,
          lifecycleState: "ended_aborted",
          endReason: "other",
          visitEndedAt: now,
          totalDurationSec: Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000)),
        })
        .where(and(eq(TV.id, room.id), eq(TV.lifecycleState, room.lifecycleState)))
        .returning({ id: TV.id });
      if (done.length === 0) throw new Error("the visit changed while its room was being closed");
      await deps.events?.emitInTx(
        tx,
        organizationId,
        "m31.telehealth.visit_ended",
        { kind: "telehealth_visit", id: room.id },
        {
          telehealthVisitId: room.id,
          m17VisitId: room.m17VisitId,
          lifecycleState: "ended_aborted",
          endReason: "other",
        },
      );
      return true;
    },
  );
}

async function closeRoom(
  deps: Pick<VendorSwitchOffSweepDeps, "db" | "roomCipher" | "events" | "warn"> &
    Required<Pick<VendorSwitchOffSweepDeps, "vendor">>,
  room: Room,
  now: Date,
  correlationId: string,
): Promise<{ endedVisit: boolean; recordingStopped: boolean }> {
  const roomId = await deps.roomCipher.decrypt(
    room.organizationId,
    "vendor_room_id",
    room.vendorRoomIdCipher,
  );
  let recordingStopped = true;
  if (room.vendorRecordingId) {
    try {
      await deps.vendor.stopRecording(roomId, room.vendorRecordingId);
    } catch {
      // Deleting the room below still puts everyone out.
      recordingStopped = false;
      deps.warn?.("m31.telehealth-close: recording stop not confirmed", {
        organizationId: room.organizationId,
        telehealthVisitId: room.id,
      });
    }
  }
  await deps.vendor.endRoom(roomId);
  return {
    endedVisit: await recordClosed(deps, room, recordingStopped, now, correlationId),
    recordingStopped,
  };
}

/** The audit rows of a visit ended by a consent revocation carry this correlation id. */
export const M31_CONSENT_REVOKED_CORRELATION_ID = "telehealth-consent-revoked";

export type ConsentRevokedVisitCloseDeps = Pick<
  VendorSwitchOffSweepDeps,
  "db" | "vendor" | "roomCipher" | "consentActive" | "events" | "now" | "warn"
>;

/** The audit rows of a visit ended because consent is no longer live (expiry, or found after a join). */
export const M31_CONSENT_LAPSED_CORRELATION_ID = "telehealth-consent-lapsed";

/** M39's verdict on `telehealth_consent`. Throws when M39 cannot answer, unlike the ABAC port. */
export function createTelehealthConsentProbe(
  evaluator: () => {
    evaluate(args: {
      organizationId: string;
      patientId: string;
      consentType: "telehealth_consent";
      sessionContext: { sessionClass: "staff" };
      callerModule: "m31";
    }): Promise<{ allowed: boolean }>;
  },
): VendorSwitchOffSweepDeps["consentActive"] {
  return async (organizationId, patientId) =>
    (
      await evaluator().evaluate({
        organizationId,
        patientId,
        consentType: "telehealth_consent",
        sessionContext: { sessionClass: "staff" },
        callerModule: "m31",
      })
    ).allowed === true;
}

/**
 * Consent is a condition of the whole visit: once no telehealth consent is live, close the patient's rooms
 * and record open visits as ended. Returns `null` while consent is live (a renewal or re-signature counts), else
 * how many visits this call ended. Throws when anything is left open, so the caller retries.
 */
export async function endVisitsForRevokedConsent(
  deps: ConsentRevokedVisitCloseDeps,
  organizationId: string,
  patientId: string,
  correlationId: string = M31_CONSENT_REVOKED_CORRELATION_ID,
): Promise<number | null> {
  if (await deps.consentActive(organizationId, patientId)) return null;
  const now = (deps.now ?? (() => new Date()))();
  const { vendor } = deps;
  let failed = 0;
  let ended = 0;
  for (const room of await roomsToClose(deps, organizationId, now, patientId)) {
    const context = { organizationId, telehealthVisitId: room.id };
    if (!vendor) {
      if (!isTelehealthEnded(room.lifecycleState)) failed += 1;
      continue;
    }
    try {
      const result = await closeRoom({ ...deps, vendor }, room, now, correlationId);
      if (result.endedVisit) ended += 1;
      // As in the sweep: an unconfirmed recording stop fails once, for a person to check. The room is gone by
      // then, so a redelivery cannot stop it and must be able to complete.
      if (result.endedVisit && !result.recordingStopped) failed += 1;
    } catch (error) {
      failed += 1;
      deps.warn?.(`m31.${correlationId}: room not closed, will retry`, {
        ...context,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  if (failed > 0) {
    throw new Error(`m31.${correlationId}: ${failed} video visit(s) not fully closed`);
  }
  return ended;
}

// ponytail: one consent read per patient with an open visit per tick; a bulk read if open visits reach the hundreds.
async function endLapsedConsentVisits(
  deps: VendorSwitchOffSweepDeps,
): Promise<VendorSwitchOffResult> {
  let ended = 0;
  let failed = 0;
  const report = (message: string, context: Record<string, string>, error: unknown) => {
    failed += 1;
    deps.warn?.(message, {
      ...context,
      error: error instanceof Error ? error.name : "unknown",
    });
  };
  for (const { organizationId } of await deps.activeOrgs.listActiveOrgs()) {
    try {
      const open = await withOrgContext(
        deps.db,
        { organizationId, userId: M31_WORKER_SYSTEM_USER_ID },
        async (scoped) =>
          (scoped as unknown as DbClient)
            .selectDistinct({ patientId: TV.patientId })
            .from(TV)
            .where(
              and(
                eq(TV.organizationId, organizationId),
                notInArray(TV.lifecycleState, [...TELEHEALTH_ENDED_STATES]),
              ),
            ),
      );
      for (const { patientId } of open) {
        try {
          ended +=
            (await endVisitsForRevokedConsent(
              deps,
              organizationId,
              patientId,
              M31_CONSENT_LAPSED_CORRELATION_ID,
            )) ?? 0;
        } catch (error) {
          report(
            "m31.telehealth-consent-lapsed: visit not closed, will retry",
            { organizationId },
            error,
          );
        }
      }
    } catch (error) {
      report("m31.telehealth-consent-lapsed: org pass failed", { organizationId }, error);
    }
  }
  return { ended, failed };
}

/** One pass per call: ends everything while the switch is off, else visits whose consent lapsed. Keeps the rooms this process already closed, so they are not deleted every tick. */
export function createVendorSwitchOffSweep(
  deps: VendorSwitchOffSweepDeps,
): () => Promise<VendorSwitchOffResult> {
  const closed = new Set<string>();
  return async () => {
    if (await deps.platformSwitchEnabled().catch(() => false)) {
      closed.clear();
      return endLapsedConsentVisits(deps);
    }
    const now = (deps.now ?? (() => new Date()))();
    const { vendor } = deps;
    let ended = 0;
    let failed = 0;
    for (const { organizationId } of await deps.activeOrgs.listActiveOrgs()) {
      try {
        for (const room of await roomsToClose(deps, organizationId, now)) {
          // A row that reads as open is never skipped.
          if (closed.has(room.id) && isTelehealthEnded(room.lifecycleState)) continue;
          const context = { organizationId, telehealthVisitId: room.id };
          if (!vendor) {
            if (!isTelehealthEnded(room.lifecycleState)) {
              failed += 1;
              deps.warn?.("m31.telehealth-switch-off: no vendor bound to close the room", context);
            }
            continue;
          }
          try {
            const result = await closeRoom(
              { ...deps, vendor },
              room,
              now,
              M31_SWITCH_OFF_CORRELATION_ID,
            );
            if (result.endedVisit) ended += 1;
            // The room is gone, but someone has to check the recording: fail the job once.
            if (!result.recordingStopped) failed += 1;
            closed.add(room.id);
          } catch (error) {
            failed += 1;
            deps.warn?.("m31.telehealth-switch-off: room not closed, will retry", {
              ...context,
              error: error instanceof Error ? error.name : "unknown",
            });
          }
        }
      } catch (error) {
        failed += 1;
        deps.warn?.("m31.telehealth-switch-off: org pass failed", {
          organizationId,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    return { ended, failed };
  };
}
