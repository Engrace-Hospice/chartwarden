import { randomUUID } from "node:crypto";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, gt, sql } from "drizzle-orm";
import type { StagingBootstrapOperatorActor } from "./staging-bootstrap-operator-authorization";
import {
  type StagingBootstrapOperatorAuthorizationService,
  buildStagingBootstrapOperatorAuthorizationService,
} from "./staging-bootstrap-operator-authorization";
import {
  type StediTestStagingRuntime,
  type StediTestStagingTarget,
  bindStediTestStagingTarget,
} from "./stedi-test-staging-runtime";

const APP_ROLE = "chartwarden_app";
const BOOTSTRAP_ROLE = "m23_staging_synthetic_bootstrap";
const RESERVATION_TTL_MS = 8 * 60 * 60 * 1000;
const FAILURE_CODE = /^[a-z][a-z0-9_]{2,63}$/;

export type StagingPreparationReservationFailure =
  | "runtime_unavailable"
  | "database_mismatch"
  | "operator_unauthorized"
  | "reservation_missing"
  | "reservation_conflict"
  | "reservation_expired"
  | "reservation_revoked"
  | "reservation_terminal"
  | "domain_identity_unavailable"
  | "domain_identity_mismatch"
  | "binding_race";

export class StagingPreparationReservationRefused extends Error {
  constructor(readonly reason: StagingPreparationReservationFailure) {
    super(`Staging preparation identity is unavailable (${reason})`);
    this.name = "StagingPreparationReservationRefused";
  }
}

export interface StagingPreparationReservationService {
  /** Uses server-pinned fixture/date/account facts. The caller cannot choose domain resource IDs. */
  reserve(input: { readonly actor: StagingBootstrapOperatorActor }): Promise<{
    readonly reservationId: string;
    readonly state: schema.M23StagingPreparationState;
    readonly referralExternalId: string;
    readonly expiresAt: Date;
  }>;
  /** Recovers the M6-owned referral ID after a lost createReferral response; no caller ID is accepted. */
  readGeneratedReferralId(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
  }): Promise<string | null>;
  /** Resolves only the M5 patient already linked to the reservation's M6 referral. */
  bindGeneratedPatient(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
  }): Promise<{ readonly reservationId: string; readonly patientId: string }>;
  /** Resolves only the M6 admission created by converting the reserved referral. */
  bindGeneratedAdmission(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
  }): Promise<{ readonly reservationId: string; readonly admissionId: string }>;
  /** Resolves only the M23 claim assembled by the authorized operator for the reserved scope. */
  bindGeneratedClaim(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
  }): Promise<{ readonly reservationId: string; readonly claimId: string }>;
  /** Terminalizes only after all generated identities exist; dispatch remains a separate capability. */
  complete(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
  }): Promise<StediTestStagingTarget>;
  markFailed(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
    readonly failureCode: string;
  }): Promise<void>;
  revoke(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
    readonly reason: string;
  }): Promise<void>;
  expire(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly reservationId: string;
  }): Promise<void>;
  /** App-role read: only a current completed binding can become a strict S3P/S3C target. */
  readBoundTarget(): Promise<StediTestStagingTarget | null>;
}

type Reservation = schema.M23StagingPreparationReservation;

function requireIdentity(runtime: StediTestStagingRuntime | null) {
  if (runtime?.deployment !== "staging" || !runtime.identity || runtime.dispatchEnabled) {
    throw new StagingPreparationReservationRefused("runtime_unavailable");
  }
  return runtime.identity;
}

function reservationMatches(
  row: Reservation,
  identity: NonNullable<StediTestStagingRuntime["identity"]>,
  operator: { readonly userId: string; readonly membershipId: string },
): boolean {
  return (
    row.deploymentId === identity.deploymentId &&
    row.organizationId === identity.organizationId &&
    row.providerEntityId === identity.providerEntityId &&
    row.fixtureId === identity.fixtureId &&
    row.operatorUserId === operator.userId &&
    row.operatorMembershipId === operator.membershipId &&
    row.electionEffectiveDate === identity.electionEffectiveDate &&
    row.serviceFrom === identity.serviceFrom &&
    row.serviceTo === identity.serviceTo &&
    row.accountReference === identity.accountReference &&
    row.credentialReference === identity.credentialReference &&
    row.credentialFingerprint === identity.credentialFingerprint &&
    row.credentialFingerprintKeyId === identity.credentialFingerprintKeyId
  );
}

async function requireBootstrapCapability(tx: DbClient, deploymentId: string): Promise<void> {
  const result = await tx.execute(sql`
    SELECT current_database() AS database_name,
           session_user AS session_role,
           current_user AS active_role,
           session_role.rolsuper AS session_superuser,
           session_role.rolbypassrls AS session_bypass_rls,
           capability.rolcanlogin AS capability_can_login,
           capability.rolbypassrls AS capability_bypass_rls,
           pg_has_role(session_user, ${BOOTSTRAP_ROLE}, 'MEMBER') AS can_set_capability
      FROM pg_roles session_role
      CROSS JOIN pg_roles capability
     WHERE session_role.rolname = session_user AND capability.rolname = ${BOOTSTRAP_ROLE}
  `);
  const row = (
    result as unknown as {
      rows?: readonly {
        database_name: string;
        session_role: string;
        active_role: string;
        session_superuser: boolean;
        session_bypass_rls: boolean;
        capability_can_login: boolean;
        capability_bypass_rls: boolean;
        can_set_capability: boolean;
      }[];
    }
  ).rows?.[0];
  if (
    !row ||
    row.database_name !== `cw_stedi_test_${deploymentId}` ||
    row.session_role === APP_ROLE ||
    row.session_superuser ||
    row.session_bypass_rls ||
    row.capability_can_login ||
    row.capability_bypass_rls ||
    !row.can_set_capability
  ) {
    throw new StagingPreparationReservationRefused("database_mismatch");
  }
  await tx.execute(sql.raw(`SET LOCAL ROLE ${BOOTSTRAP_ROLE}`));
}

function assertCurrentReservation(row: Reservation, now: Date): void {
  if (row.state === "revoked")
    throw new StagingPreparationReservationRefused("reservation_revoked");
  if (row.state === "expired" || row.expiresAt <= now) {
    throw new StagingPreparationReservationRefused("reservation_expired");
  }
  if (row.state === "completed")
    throw new StagingPreparationReservationRefused("reservation_terminal");
}

export function buildStagingPreparationReservationService(input: {
  readonly runtime: StediTestStagingRuntime | null;
  readonly applicationDb: DbClient;
  /** Separate trusted staging service connection; not chartwarden_app and never an HTTP credential. */
  readonly bootstrapDb: DbClient;
  readonly sessionContextResolver: Parameters<
    typeof buildStagingBootstrapOperatorAuthorizationService
  >[0]["sessionContextResolver"];
  readonly operatorAuthorization?: StagingBootstrapOperatorAuthorizationService;
  readonly clock?: () => Date;
}): StagingPreparationReservationService {
  const identity = requireIdentity(input.runtime);
  const authorize =
    input.operatorAuthorization ??
    buildStagingBootstrapOperatorAuthorizationService({
      db: input.applicationDb,
      sessionContextResolver: input.sessionContextResolver,
      ...(input.clock ? { clock: input.clock } : {}),
    });
  const now = () => input.clock?.() ?? new Date();

  async function withCapability<T>(
    actor: StagingBootstrapOperatorActor,
    run: (tx: DbClient, operator: Awaited<ReturnType<typeof authorize.authorize>>) => Promise<T>,
  ): Promise<{
    readonly operator: Awaited<ReturnType<typeof authorize.authorize>>;
    readonly value: T;
  }> {
    const operator = await authorize.authorize({ actor, runtime: input.runtime! });
    const value = await withOrgContext(
      input.bootstrapDb,
      { organizationId: identity.organizationId, userId: operator.userId },
      async (tx) => {
        await requireBootstrapCapability(tx, identity.deploymentId);
        await tx.execute(
          sql`SELECT set_config('app.correlation_id', ${operator.correlationId}, true)`,
        );
        return run(tx as DbClient, operator);
      },
    );
    return { operator, value };
  }

  async function lockedReservation(
    tx: DbClient,
    reservationId: string,
    operator: { readonly userId: string; readonly membershipId: string },
  ): Promise<Reservation> {
    const [row] = await tx
      .select()
      .from(schema.m23StagingPreparationReservation)
      .where(
        and(
          eq(schema.m23StagingPreparationReservation.id, reservationId),
          eq(schema.m23StagingPreparationReservation.deploymentId, identity.deploymentId),
          eq(schema.m23StagingPreparationReservation.organizationId, identity.organizationId),
          eq(schema.m23StagingPreparationReservation.providerEntityId, identity.providerEntityId),
          eq(schema.m23StagingPreparationReservation.fixtureId, identity.fixtureId),
        ),
      )
      .for("update")
      .limit(1);
    if (!row) throw new StagingPreparationReservationRefused("reservation_missing");
    if (!reservationMatches(row, identity, operator)) {
      throw new StagingPreparationReservationRefused("reservation_conflict");
    }
    return row;
  }

  async function bindOnce(inputRow: {
    readonly tx: DbClient;
    readonly row: Reservation;
    readonly field: "patientId" | "admissionId" | "claimId";
    readonly id: string;
    readonly state: "patient_bound" | "admission_bound" | "claim_bound";
  }): Promise<void> {
    const { tx, row, field, id, state } = inputRow;
    const existingId = row[field];
    if (existingId !== null && existingId !== id) {
      throw new StagingPreparationReservationRefused("domain_identity_mismatch");
    }
    if (existingId !== null) {
      if (row.state === state) return;
      const isResumePoint =
        row.state === "failed" &&
        (field === "claimId" ||
          (field === "admissionId" && row.claimId === null) ||
          (field === "patientId" && row.admissionId === null && row.claimId === null));
      if (!isResumePoint) return;
    }
    assertCurrentReservation(row, now());
    const [updated] = await tx
      .update(schema.m23StagingPreparationReservation)
      .set({
        [field]: id,
        state,
        failureCode: null,
        version: sql`${schema.m23StagingPreparationReservation.version} + 1`,
      })
      .where(
        and(
          eq(schema.m23StagingPreparationReservation.id, row.id),
          eq(schema.m23StagingPreparationReservation.version, row.version),
        ),
      )
      .returning({ id: schema.m23StagingPreparationReservation.id });
    if (!updated) throw new StagingPreparationReservationRefused("binding_race");
  }

  return {
    async reserve({ actor }) {
      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + RESERVATION_TTL_MS);
      const { value } = await withCapability(actor, async (tx, operator) => {
        const reservationId = randomUUID();
        const [inserted] = await tx
          .insert(schema.m23StagingPreparationReservation)
          .values({
            id: reservationId,
            deploymentId: identity.deploymentId,
            organizationId: identity.organizationId,
            providerEntityId: identity.providerEntityId,
            fixtureId: identity.fixtureId,
            operatorUserId: operator.userId,
            operatorMembershipId: operator.membershipId,
            electionEffectiveDate: identity.electionEffectiveDate,
            serviceFrom: identity.serviceFrom,
            serviceTo: identity.serviceTo,
            accountReference: identity.accountReference,
            credentialReference: identity.credentialReference,
            credentialFingerprint: identity.credentialFingerprint,
            credentialFingerprintKeyId: identity.credentialFingerprintKeyId,
            referralExternalId: `stedi-staging:${reservationId}`,
            state: "reserved",
            createdAt,
            expiresAt,
            auditCorrelationId: operator.correlationId,
          })
          .onConflictDoNothing({
            target: [
              schema.m23StagingPreparationReservation.deploymentId,
              schema.m23StagingPreparationReservation.fixtureId,
            ],
          })
          .returning();
        const row =
          inserted ??
          (
            await tx
              .select()
              .from(schema.m23StagingPreparationReservation)
              .where(
                and(
                  eq(schema.m23StagingPreparationReservation.deploymentId, identity.deploymentId),
                  eq(
                    schema.m23StagingPreparationReservation.organizationId,
                    identity.organizationId,
                  ),
                  eq(schema.m23StagingPreparationReservation.fixtureId, identity.fixtureId),
                ),
              )
              .limit(1)
          )[0];
        if (
          !row ||
          !reservationMatches(row, identity, {
            userId: operator.userId,
            membershipId: operator.membershipId,
          })
        ) {
          throw new StagingPreparationReservationRefused("reservation_conflict");
        }
        if (row.state === "revoked" || row.state === "expired" || row.expiresAt <= createdAt) {
          throw new StagingPreparationReservationRefused(
            row.state === "revoked" ? "reservation_revoked" : "reservation_expired",
          );
        }
        if (row.state === "completed") {
          throw new StagingPreparationReservationRefused("reservation_terminal");
        }
        return row;
      });
      return {
        reservationId: value.id,
        state: value.state,
        referralExternalId: value.referralExternalId,
        expiresAt: value.expiresAt,
      };
    },

    async readGeneratedReferralId({ actor, reservationId }) {
      const { value } = await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        assertCurrentReservation(row, now());
        const [referral] = await tx
          .select({ id: schema.referrals.id, providerEntityId: schema.referrals.providerEntityId })
          .from(schema.referrals)
          .where(
            and(
              eq(schema.referrals.organizationId, identity.organizationId),
              eq(schema.referrals.externalReferralId, row.referralExternalId),
            ),
          )
          .limit(1);
        if (
          !referral ||
          (referral.providerEntityId !== null &&
            referral.providerEntityId !== identity.providerEntityId)
        ) {
          return null;
        }
        return referral.id;
      });
      return value;
    },

    async bindGeneratedPatient({ actor, reservationId }) {
      const { value } = await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        assertCurrentReservation(row, now());
        const [referral] = await tx
          .select({
            patientId: schema.referrals.patientId,
            providerEntityId: schema.referrals.providerEntityId,
          })
          .from(schema.referrals)
          .where(
            and(
              eq(schema.referrals.organizationId, identity.organizationId),
              eq(schema.referrals.externalReferralId, row.referralExternalId),
            ),
          )
          .limit(1);
        if (!referral?.patientId) {
          throw new StagingPreparationReservationRefused("domain_identity_unavailable");
        }
        const [patient] = await tx
          .select({ id: schema.patients.id, providerEntityId: schema.patients.providerEntityId })
          .from(schema.patients)
          .where(
            and(
              eq(schema.patients.organizationId, identity.organizationId),
              eq(schema.patients.id, referral.patientId),
              eq(schema.patients.providerEntityId, identity.providerEntityId),
            ),
          )
          .limit(1);
        if (
          !patient ||
          (referral.providerEntityId !== null &&
            referral.providerEntityId !== identity.providerEntityId)
        ) {
          throw new StagingPreparationReservationRefused("domain_identity_mismatch");
        }
        await bindOnce({ tx, row, field: "patientId", id: patient.id, state: "patient_bound" });
        return { reservationId: row.id, patientId: patient.id };
      });
      return value;
    },

    async bindGeneratedAdmission({ actor, reservationId }) {
      const { value } = await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        assertCurrentReservation(row, now());
        if (!row.patientId)
          throw new StagingPreparationReservationRefused("domain_identity_unavailable");
        const [referral] = await tx
          .select({
            id: schema.referrals.id,
            patientId: schema.referrals.patientId,
            convertedAdmissionId: schema.referrals.convertedAdmissionId,
          })
          .from(schema.referrals)
          .where(
            and(
              eq(schema.referrals.organizationId, identity.organizationId),
              eq(schema.referrals.externalReferralId, row.referralExternalId),
            ),
          )
          .limit(1);
        if (!referral?.convertedAdmissionId || referral.patientId !== row.patientId) {
          throw new StagingPreparationReservationRefused("domain_identity_unavailable");
        }
        const [admission] = await tx
          .select({ id: schema.admissions.id })
          .from(schema.admissions)
          .where(
            and(
              eq(schema.admissions.organizationId, identity.organizationId),
              eq(schema.admissions.id, referral.convertedAdmissionId),
              eq(schema.admissions.referralId, referral.id),
              eq(schema.admissions.patientId, row.patientId),
              eq(schema.admissions.providerEntityId, identity.providerEntityId),
            ),
          )
          .limit(1);
        if (!admission) throw new StagingPreparationReservationRefused("domain_identity_mismatch");
        await bindOnce({
          tx,
          row,
          field: "admissionId",
          id: admission.id,
          state: "admission_bound",
        });
        return { reservationId: row.id, admissionId: admission.id };
      });
      return value;
    },

    async bindGeneratedClaim({ actor, reservationId }) {
      const { value } = await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        assertCurrentReservation(row, now());
        if (!row.patientId || !row.admissionId) {
          throw new StagingPreparationReservationRefused("domain_identity_unavailable");
        }
        const claims = await tx
          .select({ id: schema.claim.id })
          .from(schema.claim)
          .where(
            and(
              eq(schema.claim.stagingPreparationReservationId, row.id),
              eq(schema.claim.organizationId, identity.organizationId),
              eq(schema.claim.providerEntityId, identity.providerEntityId),
              eq(schema.claim.patientId, row.patientId),
              eq(schema.claim.admissionId, row.admissionId),
              eq(schema.claim.serviceFrom, identity.serviceFrom),
              eq(schema.claim.serviceTo, identity.serviceTo),
              eq(schema.claim.createdByMembershipId, operator.membershipId),
            ),
          )
          .limit(2);
        if (claims.length !== 1) {
          throw new StagingPreparationReservationRefused(
            claims.length === 0 ? "domain_identity_unavailable" : "domain_identity_mismatch",
          );
        }
        await bindOnce({ tx, row, field: "claimId", id: claims[0]!.id, state: "claim_bound" });
        return { reservationId: row.id, claimId: claims[0]!.id };
      });
      return value;
    },

    async complete({ actor, reservationId }) {
      const { value } = await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        assertCurrentReservation(row, now());
        if (!row.patientId || !row.admissionId || !row.claimId || row.state !== "claim_bound") {
          throw new StagingPreparationReservationRefused("reservation_conflict");
        }
        const [completed] = await tx
          .update(schema.m23StagingPreparationReservation)
          .set({
            routeFingerprint: identity.routeFingerprint,
            state: "completed",
            version: sql`${schema.m23StagingPreparationReservation.version} + 1`,
          })
          .where(
            and(
              eq(schema.m23StagingPreparationReservation.id, row.id),
              eq(schema.m23StagingPreparationReservation.version, row.version),
            ),
          )
          .returning();
        if (!completed) throw new StagingPreparationReservationRefused("binding_race");
        return completed;
      });
      return bindStediTestStagingTarget(input.runtime!, {
        claimId: value.claimId!,
        patientId: value.patientId!,
        admissionId: value.admissionId!,
        routeFingerprint: value.routeFingerprint!,
      }).target!;
    },

    async markFailed({ actor, reservationId, failureCode }) {
      if (!FAILURE_CODE.test(failureCode))
        throw new StagingPreparationReservationRefused("reservation_conflict");
      await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        assertCurrentReservation(row, now());
        await tx
          .update(schema.m23StagingPreparationReservation)
          .set({
            state: "failed",
            failureCode,
            version: sql`${schema.m23StagingPreparationReservation.version} + 1`,
          })
          .where(
            and(
              eq(schema.m23StagingPreparationReservation.id, row.id),
              eq(schema.m23StagingPreparationReservation.version, row.version),
            ),
          );
      });
    },

    async revoke({ actor, reservationId, reason }) {
      if (reason.trim().length < 8 || reason.trim().length > 500) {
        throw new StagingPreparationReservationRefused("reservation_conflict");
      }
      await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        if (row.state === "revoked") return;
        if (row.state === "expired")
          throw new StagingPreparationReservationRefused("reservation_expired");
        await tx
          .update(schema.m23StagingPreparationReservation)
          .set({
            state: "revoked",
            revokedAt: now(),
            revokedByUserId: operator.userId,
            revocationReason: reason.trim(),
            version: sql`${schema.m23StagingPreparationReservation.version} + 1`,
          })
          .where(
            and(
              eq(schema.m23StagingPreparationReservation.id, row.id),
              eq(schema.m23StagingPreparationReservation.version, row.version),
            ),
          );
      });
    },

    async expire({ actor, reservationId }) {
      await withCapability(actor, async (tx, operator) => {
        const row = await lockedReservation(tx, reservationId, operator);
        if (row.state === "expired") return;
        if (row.state === "revoked" || row.state === "completed") {
          throw new StagingPreparationReservationRefused("reservation_terminal");
        }
        if (row.expiresAt > now())
          throw new StagingPreparationReservationRefused("reservation_conflict");
        await tx
          .update(schema.m23StagingPreparationReservation)
          .set({
            state: "expired",
            version: sql`${schema.m23StagingPreparationReservation.version} + 1`,
          })
          .where(
            and(
              eq(schema.m23StagingPreparationReservation.id, row.id),
              eq(schema.m23StagingPreparationReservation.version, row.version),
            ),
          );
      });
    },

    async readBoundTarget() {
      return readBoundStediTestStagingTarget(input.applicationDb, input.runtime, now());
    },
  };
}

/** Rehydrates the strict runtime target from app-role RLS data after every process boot. */
export async function readBoundStediTestStagingTarget(
  applicationDb: DbClient,
  runtime: StediTestStagingRuntime | null,
  current = new Date(),
): Promise<StediTestStagingTarget | null> {
  if (runtime?.deployment !== "staging" || !runtime.identity || runtime.dispatchEnabled)
    return null;
  const identity = runtime.identity;
  return withOrgContext(
    applicationDb,
    { organizationId: identity.organizationId, userId: identity.operatorUserId },
    async (tx) => {
      const identityResult = await tx.execute(sql`
        SELECT current_database() AS database_name,
               current_user AS role_name,
               role.rolbypassrls AS bypass_rls
          FROM pg_roles role
         WHERE role.rolname = current_user
      `);
      const dbIdentity = (
        identityResult as unknown as {
          rows?: readonly { database_name: string; role_name: string; bypass_rls: boolean }[];
        }
      ).rows?.[0];
      if (
        !dbIdentity ||
        dbIdentity.database_name !== `cw_stedi_test_${identity.deploymentId}` ||
        dbIdentity.role_name !== APP_ROLE ||
        dbIdentity.bypass_rls
      ) {
        throw new StagingPreparationReservationRefused("database_mismatch");
      }
      const [row] = await tx
        .select()
        .from(schema.m23StagingPreparationReservation)
        .where(
          and(
            eq(schema.m23StagingPreparationReservation.deploymentId, identity.deploymentId),
            eq(schema.m23StagingPreparationReservation.organizationId, identity.organizationId),
            eq(schema.m23StagingPreparationReservation.providerEntityId, identity.providerEntityId),
            eq(schema.m23StagingPreparationReservation.fixtureId, identity.fixtureId),
            eq(schema.m23StagingPreparationReservation.operatorUserId, identity.operatorUserId),
            eq(schema.m23StagingPreparationReservation.state, "completed"),
            gt(schema.m23StagingPreparationReservation.expiresAt, current),
          ),
        )
        .limit(1);
      if (
        !row?.patientId ||
        !row.admissionId ||
        !row.claimId ||
        !row.routeFingerprint ||
        row.electionEffectiveDate !== identity.electionEffectiveDate ||
        row.serviceFrom !== identity.serviceFrom ||
        row.serviceTo !== identity.serviceTo ||
        row.accountReference !== identity.accountReference ||
        row.credentialReference !== identity.credentialReference ||
        row.credentialFingerprint !== identity.credentialFingerprint ||
        row.credentialFingerprintKeyId !== identity.credentialFingerprintKeyId ||
        row.routeFingerprint !== identity.routeFingerprint
      ) {
        return null;
      }
      return bindStediTestStagingTarget(runtime, {
        claimId: row.claimId,
        patientId: row.patientId,
        admissionId: row.admissionId,
        routeFingerprint: row.routeFingerprint,
      }).target;
    },
  );
}
