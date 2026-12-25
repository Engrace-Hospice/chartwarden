// M6 — auditable correction of a face-to-face record (migration 1633). Two people: one asks (with the reason), a
// different one approves. Approval marks the original entered in error and, when asked for, opens a linked replacement in
// one transaction. The original is never edited or deleted. Nothing here voids or resubmits a claim.
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, sql } from "drizzle-orm";
import type { ElectionPeriodOutboxPort } from "./election-period-completion";
import {
  type F2fCorrectionApproval,
  type F2fCorrectionFacts,
  type F2fCorrectionRequest,
  type MutationResult,
  ResourceNotFoundError,
  VersionMismatchError,
} from "./routes/service";
import { AdmissionStateError } from "./state-machines/errors";

const F2F = schema.faceToFaceEncounters;
const CORRECTION = schema.faceToFaceCorrections;
const EP = schema.electionPeriods;
const ADM = schema.admissions;

const CORRECTABLE: ReadonlySet<string> = new Set(["completed", "attested"]);

function assertCorrectable(status: string): void {
  if (!CORRECTABLE.has(status))
    throw new AdmissionStateError(
      "ILLEGAL_TRANSITION",
      `a face-to-face in '${status}' cannot be entered in error`,
    );
}

export async function requestF2fCorrectionDb(
  db: DbClient,
  organizationId: string,
  id: string,
  input: F2fCorrectionRequest,
  actorUserId: string,
): Promise<MutationResult> {
  return withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
    const [cur] = await tx.select().from(F2F).where(eq(F2F.id, id)).limit(1);
    if (!cur) throw new ResourceNotFoundError(id);
    assertCorrectable(cur.status);
    const inserted = await tx
      .insert(CORRECTION)
      .values({
        organizationId,
        providerEntityId: cur.providerEntityId,
        locationId: cur.locationId,
        faceToFaceEncounterId: id,
        reason: input.reason.trim(),
        createReplacement: input.createReplacement,
        requestedByUserId: actorUserId,
      })
      .onConflictDoNothing()
      .returning({ id: CORRECTION.id });
    if (inserted.length === 0)
      throw new AdmissionStateError(
        "F2F_CORRECTION_EXISTS",
        "a correction was already requested for this face-to-face encounter",
      );
    return { id, state: cur.status, version: Number(cur.version) };
  });
}

export async function approveF2fCorrectionDb(
  db: DbClient,
  outbox: ElectionPeriodOutboxPort,
  organizationId: string,
  id: string,
  ifVersion: number,
  actorUserId: string,
): Promise<F2fCorrectionApproval> {
  return withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
    // Locked: a second approval (or an attestation) waits, then fails its version check.
    const [cur] = await tx.select().from(F2F).where(eq(F2F.id, id)).limit(1).for("update");
    if (!cur) throw new ResourceNotFoundError(id);
    if (Number(cur.version) !== ifVersion)
      throw new VersionMismatchError(id, Number(cur.version), ifVersion);
    assertCorrectable(cur.status);
    const [correction] = await tx
      .select()
      .from(CORRECTION)
      .where(eq(CORRECTION.faceToFaceEncounterId, id))
      .limit(1);
    if (!correction)
      throw new AdmissionStateError(
        "F2F_CORRECTION_NOT_REQUESTED",
        "no correction has been requested for this face-to-face encounter",
      );
    // `performed_by_user_id` is NOT NULL, so there is always a performer to compare against.
    if (correction.requestedByUserId === actorUserId || cur.performedByUserId === actorUserId)
      throw new AdmissionStateError(
        "F2F_CORRECTION_SECOND_PERSON",
        "the approver must be neither the requester nor the clinician who performed the encounter",
      );
    const [period] = await tx
      .select({ admissionId: EP.admissionId, patientId: ADM.patientId })
      .from(EP)
      .innerJoin(ADM, eq(ADM.id, EP.admissionId))
      .where(eq(EP.id, cur.electionPeriodId))
      .limit(1);
    if (!period) throw new ResourceNotFoundError(cur.electionPeriodId);

    let replacementId: string | null = null;
    if (correction.createReplacement) {
      const [replacement] = await tx
        .insert(F2F)
        .values({
          organizationId,
          providerEntityId: cur.providerEntityId,
          locationId: cur.locationId,
          electionPeriodId: cur.electionPeriodId,
          performedByUserId: cur.performedByUserId,
          performerRole: cur.performerRole,
          scheduledDate: cur.scheduledDate,
          requestedWindowStart: cur.requestedWindowStart,
          requestedWindowEnd: cur.requestedWindowEnd,
          authoritativeWindowStart: cur.authoritativeWindowStart,
          authoritativeWindowEnd: cur.authoritativeWindowEnd,
        })
        .returning({ id: F2F.id });
      if (!replacement) throw new Error("f2f replacement insert returned no row");
      replacementId = replacement.id;
    }
    // The approval goes in first: the database refuses the mark without it.
    await tx
      .update(CORRECTION)
      .set({
        approvedByUserId: actorUserId,
        approvedAt: new Date(),
        replacementFaceToFaceEncounterId: replacementId,
      })
      .where(eq(CORRECTION.id, correction.id));
    const [marked] = await tx
      .update(F2F)
      .set({ status: "entered_in_error", version: sql`${F2F.version} + 1`, updatedAt: new Date() })
      .where(and(eq(F2F.id, id), eq(F2F.version, ifVersion)))
      .returning({ status: F2F.status, version: F2F.version });
    if (!marked) throw new VersionMismatchError(id, Number(cur.version), ifVersion);

    await outbox.publish(tx, {
      eventName: "m6.f2f.entered_in_error",
      payload: {
        f2fId: id,
        electionPeriodId: cur.electionPeriodId,
        patientId: period.patientId,
        admissionId: period.admissionId,
        ...(replacementId ? { replacementF2fId: replacementId } : {}),
      },
      organizationId,
      aggregateKind: "face_to_face_encounter",
      aggregateId: id,
    });
    return { id, state: marked.status, version: Number(marked.version), replacementId };
  });
}

/** The correction facts `getF2f` reports: this row's correction, and the row this one replaces. */
export async function readF2fCorrectionFacts(
  tx: DbClient,
  id: string,
): Promise<F2fCorrectionFacts> {
  const [own] = await tx
    .select()
    .from(CORRECTION)
    .where(eq(CORRECTION.faceToFaceEncounterId, id))
    .limit(1);
  const [replaced] = await tx
    .select({ originalId: CORRECTION.faceToFaceEncounterId })
    .from(CORRECTION)
    .where(eq(CORRECTION.replacementFaceToFaceEncounterId, id))
    .limit(1);
  return {
    correction: own
      ? {
          reason: own.reason,
          createReplacement: own.createReplacement,
          requestedByUserId: own.requestedByUserId,
          requestedAt: own.requestedAt.toISOString(),
          approvedByUserId: own.approvedByUserId,
          approvedAt: own.approvedAt?.toISOString() ?? null,
          replacementFaceToFaceId: own.replacementFaceToFaceEncounterId,
        }
      : null,
    correctsFaceToFaceId: replaced?.originalId ?? null,
  };
}
