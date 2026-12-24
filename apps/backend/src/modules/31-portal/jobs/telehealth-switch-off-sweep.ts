// apps/backend/src/modules/31-portal/jobs/telehealth-switch-off-sweep.ts — ends video visits while the
// platform-global video switch is off. The per-call gate (../telehealth/vendor-adapter.ts) already refuses
// new rooms, tokens and recordings; this closes what is already open: stop the recording, delete the vendor
// room (which puts participants out), then record the visit as ended. Every row update is audited by the
// `telehealth_visit` trigger under the correlation id below. A room the vendor will not close stays open in
// our records and is retried on the next tick.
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
  readonly events?: M31EventEmitter;
  readonly now?: () => Date;
  readonly warn?: (message: string, context: Record<string, string>) => void;
}

export interface VendorSwitchOffResult {
  readonly ended: number;
  readonly failed: number;
}

type Room = typeof TV.$inferSelect;

function roomsToClose(deps: VendorSwitchOffSweepDeps, organizationId: string, now: Date) {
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
  deps: VendorSwitchOffSweepDeps,
  room: Room,
  recordingStopped: boolean,
  now: Date,
): Promise<boolean> {
  const organizationId = room.organizationId;
  return withOrgContext(
    deps.db,
    { organizationId, userId: M31_WORKER_SYSTEM_USER_ID },
    async (scoped) => {
      const tx = scoped as unknown as DbClient;
      await tx.execute(
        sql`SELECT set_config('app.correlation_id', ${M31_SWITCH_OFF_CORRELATION_ID}, true)`,
      );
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
  deps: VendorSwitchOffSweepDeps & Required<Pick<VendorSwitchOffSweepDeps, "vendor">>,
  room: Room,
  now: Date,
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
      deps.warn?.("m31.telehealth-switch-off: recording stop not confirmed", {
        organizationId: room.organizationId,
        telehealthVisitId: room.id,
      });
    }
  }
  await deps.vendor.endRoom(roomId);
  return {
    endedVisit: await recordClosed(deps, room, recordingStopped, now),
    recordingStopped,
  };
}

/** One pass per call. Keeps the rooms this process already closed, so they are not deleted every tick. */
export function createVendorSwitchOffSweep(
  deps: VendorSwitchOffSweepDeps,
): () => Promise<VendorSwitchOffResult> {
  const closed = new Set<string>();
  return async () => {
    if (await deps.platformSwitchEnabled().catch(() => false)) {
      closed.clear();
      return { ended: 0, failed: 0 };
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
            const result = await closeRoom({ ...deps, vendor }, room, now);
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
