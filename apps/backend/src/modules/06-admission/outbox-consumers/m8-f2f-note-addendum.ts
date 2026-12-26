// apps/backend/src/modules/06-admission/outbox-consumers/m8-f2f-note-addendum.ts — an addendum signed on the
// clinical note a face-to-face was accepted from makes that acceptance invalid until the performer accepts the
// note again. The row returns to `completed`, `attestation_note_changed_at` holds the claim, and M23 re-validates.
//
// The note is read through the injected M8 reader (M6 imports no M8 code). Redelivery is harmless: a row already
// accepted at the note's current version is left alone.
import { type DbClient, schema } from "@chartwarden/db";
import { CONSUMER_USER_ID } from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, sql } from "drizzle-orm";
import type { AdmissionWriteOutboxPort, F2fSignedNotePort } from "../admission-route-service-db";

export const M6_F2F_NOTE_ADDENDUM_CONSUMER = {
  eventName: "m8.encounter.addendum_signed",
  consumerName: "m6.f2f-note-addendum",
} as const;

export interface M6F2fNoteAddendumConsumerBinding {
  readonly consumerName: typeof M6_F2F_NOTE_ADDENDUM_CONSUMER.consumerName;
  readonly consumerModule: "m6";
  readonly eventTypes: readonly [typeof M6_F2F_NOTE_ADDENDUM_CONSUMER.eventName];
  handle(event: { readonly organizationId: string; readonly payload: unknown }): Promise<void>;
}

export interface M6F2fNoteAddendumConsumerDeps {
  readonly db: DbClient;
  readonly outbox: AdmissionWriteOutboxPort;
  readonly signedNotes: F2fSignedNotePort;
}

export function buildM6F2fNoteAddendumConsumer(
  deps: M6F2fNoteAddendumConsumerDeps,
): M6F2fNoteAddendumConsumerBinding {
  const F2F = schema.faceToFaceEncounters;
  const EP = schema.electionPeriods;
  const ADM = schema.admissions;
  return {
    consumerName: M6_F2F_NOTE_ADDENDUM_CONSUMER.consumerName,
    consumerModule: "m6",
    eventTypes: [M6_F2F_NOTE_ADDENDUM_CONSUMER.eventName],
    async handle({ organizationId, payload }) {
      const { encounterId } = (payload ?? {}) as { encounterId?: unknown };
      if (typeof encounterId !== "string" || !encounterId) return;
      const note = await deps.signedNotes.signedNoteFor(organizationId, encounterId);
      const f2fId = note?.faceToFaceEncounterId;
      if (!note || !f2fId) return;
      await withOrgContext(deps.db, { organizationId, userId: CONSUMER_USER_ID }, async (tx) => {
        // Locked: an acceptance in flight either commits first and is seen here, or loses its version check.
        const [row] = await tx
          .select({
            status: F2F.status,
            encounterId: F2F.encounterId,
            noteVersion: F2F.attestationNoteVersion,
            electionPeriodId: F2F.electionPeriodId,
          })
          .from(F2F)
          .where(and(eq(F2F.id, f2fId), eq(F2F.organizationId, organizationId)))
          .for("update");
        if (!row) return;
        const bumped = { version: sql`${F2F.version} + 1`, updatedAt: new Date() };
        if (row.status === "completed") {
          // Not yet accepted: move the version so an acceptance that read the older note is refused.
          await tx.update(F2F).set(bumped).where(eq(F2F.id, f2fId));
          return;
        }
        if (row.status !== "attested" || row.encounterId !== encounterId) return;
        if (row.noteVersion === note.noteVersion) return;
        const [period] = await tx
          .select({ admissionId: EP.admissionId, patientId: ADM.patientId })
          .from(EP)
          .innerJoin(ADM, eq(ADM.id, EP.admissionId))
          .where(eq(EP.id, row.electionPeriodId))
          .limit(1);
        if (!period) throw new Error("face-to-face election period not found");
        await tx
          .update(F2F)
          .set({
            ...bumped,
            status: "completed",
            attestationSignedAt: null,
            attestationNoteChangedAt: new Date(),
          })
          .where(eq(F2F.id, f2fId));
        await deps.outbox.publish(tx, {
          eventName: "m6.f2f.attestation_invalidated",
          payload: {
            f2fId,
            electionPeriodId: row.electionPeriodId,
            patientId: period.patientId,
            admissionId: period.admissionId,
          },
          organizationId,
          aggregateKind: "face_to_face_encounter",
          aggregateId: f2fId,
        });
      });
    },
  };
}
