import { createHash } from "node:crypto";
import type { DbClient } from "@chartwarden/db";
import * as schema from "@chartwarden/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import type { StediTestStagingRuntime } from "./stedi-test-staging-runtime";
import { simulateSyntheticNoeTestEvidence } from "./synthetic-noe-evidence";

const SHA256 = /^[0-9a-f]{64}$/;
const STAGING_BOOTSTRAP_ROLE = "m23_staging_synthetic_bootstrap";

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function canonicalLicenseBinding(binding: schema.M23StagingSyntheticLicenseBinding) {
  return {
    evidenceId: binding.evidenceId,
    physicianId: binding.physicianId,
    jurisdiction: binding.jurisdiction,
    validFrom: binding.validFrom,
    validThrough: binding.validThrough,
    verificationStatus: binding.verificationStatus,
    provenance: binding.provenance,
    evidenceSourceType: binding.evidenceSourceType,
  };
}

export type StagingSyntheticReadinessFailure =
  | "staging_runtime_unavailable"
  | "staging_database_mismatch"
  | "staging_operator_mismatch"
  | "staging_operator_unauthorized"
  | "staging_operator_step_up_required"
  | "target_scope_mismatch"
  | "provenance_missing"
  | "provenance_expired"
  | "provenance_revoked"
  | "provenance_integrity_mismatch"
  | "license_evidence_mismatch"
  | "noe_evidence_mismatch"
  | "validation_binding_missing"
  | "validation_binding_stale"
  | "validation_not_successful"
  | "operational_noe_precedence"
  | "claim_not_ready";

export class StagingSyntheticProvenanceRefused extends Error {
  constructor(readonly reason: StagingSyntheticReadinessFailure) {
    super(`Staging synthetic evidence is unavailable (${reason})`);
    this.name = "StagingSyntheticProvenanceRefused";
  }
}

export interface StagingSyntheticProvenanceCandidate {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly admissionId: string;
  readonly electionEffectiveDate: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly claimId: string;
  readonly claimVersion: number;
  readonly fixtureId: string;
  readonly routeFingerprint: string;
  readonly physicianLicenseBindings: readonly schema.M23StagingSyntheticLicenseBinding[];
  readonly noeScenario: schema.M23StagingSyntheticNoeScenario;
  readonly noeTestClock: Date;
  readonly expiresAt: Date;
  readonly now: Date;
}

function canonicalEvidence(row: {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly admissionId: string;
  readonly electionEffectiveDate: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly claimId: string;
  readonly claimVersion: number;
  readonly deploymentId: string;
  readonly fixtureId: string;
  readonly accountReference: string;
  readonly credentialReference: string;
  readonly credentialFingerprint: string;
  readonly routeFingerprint: string;
  readonly evidenceSourceType: "staging_operator_bootstrap";
  readonly physicianLicenseBindings: readonly schema.M23StagingSyntheticLicenseBinding[];
  readonly noeScenario: schema.M23StagingSyntheticNoeScenario;
  readonly noeTestClock: Date | string;
  readonly noeEventIds: readonly string[];
  readonly bootstrapActorUserId: string;
  readonly createdAt: Date | string;
  readonly expiresAt: Date | string;
}): string {
  return JSON.stringify({
    provenance: "synthetic_test",
    organizationId: row.organizationId,
    providerEntityId: row.providerEntityId,
    patientId: row.patientId,
    admissionId: row.admissionId,
    electionEffectiveDate: row.electionEffectiveDate,
    serviceFrom: row.serviceFrom,
    serviceTo: row.serviceTo,
    claimId: row.claimId,
    claimVersion: row.claimVersion,
    deploymentId: row.deploymentId,
    fixtureId: row.fixtureId,
    accountReference: row.accountReference,
    credentialReference: row.credentialReference,
    credentialFingerprint: row.credentialFingerprint,
    routeFingerprint: row.routeFingerprint,
    evidenceSourceType: row.evidenceSourceType,
    physicianLicenseBindings: row.physicianLicenseBindings
      .map(canonicalLicenseBinding)
      .sort((a, b) => a.evidenceId.localeCompare(b.evidenceId)),
    noeScenario: row.noeScenario,
    noeTestClock: new Date(row.noeTestClock).toISOString(),
    noeEventIds: [...row.noeEventIds],
    bootstrapActorUserId: row.bootstrapActorUserId,
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
  });
}

export function stagingSyntheticContentFingerprint(
  row: Parameters<typeof canonicalEvidence>[0],
): string {
  return createHash("sha256").update(canonicalEvidence(row)).digest("hex");
}

export function buildStagingSyntheticProvenanceRecord(input: {
  readonly runtime: StediTestStagingRuntime | null;
  readonly operatorUserId: string;
  readonly candidate: StagingSyntheticProvenanceCandidate;
}): schema.NewM23StagingSyntheticProvenance {
  const { runtime, operatorUserId, candidate } = input;
  const target = runtime?.deployment === "staging" ? runtime.target : null;
  if (!target) throw new StagingSyntheticProvenanceRefused("staging_runtime_unavailable");
  if (operatorUserId !== target.operatorUserId) {
    throw new StagingSyntheticProvenanceRefused("staging_operator_mismatch");
  }
  if (
    candidate.organizationId !== target.organizationId ||
    candidate.providerEntityId !== target.providerEntityId ||
    candidate.patientId !== target.patientId ||
    candidate.admissionId !== target.admissionId ||
    candidate.claimId !== target.claimId ||
    candidate.electionEffectiveDate !== target.electionEffectiveDate ||
    candidate.fixtureId !== target.fixtureId ||
    candidate.routeFingerprint !== target.routeFingerprint ||
    !Number.isInteger(candidate.claimVersion) ||
    candidate.claimVersion < 0 ||
    !isIsoDate(candidate.electionEffectiveDate) ||
    !isIsoDate(candidate.serviceFrom) ||
    !isIsoDate(candidate.serviceTo) ||
    candidate.serviceFrom > candidate.serviceTo ||
    !Number.isFinite(candidate.now.valueOf()) ||
    !Number.isFinite(candidate.noeTestClock.valueOf()) ||
    !SHA256.test(candidate.routeFingerprint) ||
    candidate.expiresAt <= candidate.now ||
    candidate.expiresAt.getTime() - candidate.now.getTime() > 24 * 60 * 60 * 1000 ||
    candidate.noeTestClock > candidate.now ||
    candidate.noeScenario !== "accepted"
  ) {
    throw new StagingSyntheticProvenanceRefused("target_scope_mismatch");
  }
  if (
    candidate.physicianLicenseBindings.length === 0 ||
    candidate.physicianLicenseBindings.length > 4 ||
    new Set(candidate.physicianLicenseBindings.map((binding) => binding.evidenceId)).size !==
      candidate.physicianLicenseBindings.length ||
    candidate.physicianLicenseBindings.some(
      (license) =>
        !license.evidenceId ||
        !license.physicianId ||
        !/^[A-Z]{2}$/.test(license.jurisdiction) ||
        !isIsoDate(license.validFrom) ||
        !isIsoDate(license.validThrough) ||
        license.validThrough < license.validFrom ||
        license.verificationStatus !== "synthetic_test" ||
        license.provenance !== "synthetic_test" ||
        license.evidenceSourceType !== "synthetic_test_fixture" ||
        license.validFrom > candidate.serviceFrom ||
        license.validThrough < candidate.serviceTo,
    )
  ) {
    throw new StagingSyntheticProvenanceRefused("license_evidence_mismatch");
  }

  const noe = simulateSyntheticNoeTestEvidence(
    {
      fixtureId: candidate.fixtureId,
      organizationId: candidate.organizationId,
      providerEntityId: candidate.providerEntityId,
      admissionId: candidate.admissionId,
      electionEffectiveDate: candidate.electionEffectiveDate,
      testClock: candidate.noeTestClock,
      evidenceValidUntil: candidate.expiresAt,
      scenario: candidate.noeScenario,
    },
    {
      organizationId: candidate.organizationId,
      providerEntityId: candidate.providerEntityId,
      admissionId: candidate.admissionId,
      electionEffectiveDate: candidate.electionEffectiveDate,
      validationAt: candidate.noeTestClock,
    },
  );
  if (noe.outcome !== "usable" || !noe.snapshot || noe.snapshot.state !== "ack_accepted") {
    throw new StagingSyntheticProvenanceRefused("noe_evidence_mismatch");
  }

  const base = {
    organizationId: candidate.organizationId,
    providerEntityId: candidate.providerEntityId,
    patientId: candidate.patientId,
    admissionId: candidate.admissionId,
    electionEffectiveDate: candidate.electionEffectiveDate,
    serviceFrom: candidate.serviceFrom,
    serviceTo: candidate.serviceTo,
    claimId: candidate.claimId,
    claimVersion: candidate.claimVersion,
    deploymentId: target.deploymentId,
    fixtureId: candidate.fixtureId,
    accountReference: target.accountReference,
    credentialReference: target.credentialReference,
    credentialFingerprint: target.credentialFingerprint,
    routeFingerprint: candidate.routeFingerprint,
    evidenceSourceType: "staging_operator_bootstrap",
    physicianLicenseBindings: candidate.physicianLicenseBindings,
    noeScenario: candidate.noeScenario,
    noeTestClock: candidate.noeTestClock,
    noeEventIds: noe.history.map((event) => event.eventId),
    bootstrapActorUserId: operatorUserId,
    createdAt: candidate.now,
    expiresAt: candidate.expiresAt,
  } satisfies Parameters<typeof canonicalEvidence>[0];

  return {
    ...base,
    contentFingerprint: stagingSyntheticContentFingerprint(base),
    provenance: "synthetic_test",
    expiresAt: candidate.expiresAt,
  };
}

export async function persistStagingSyntheticProvenance(
  tx: DbClient,
  input: {
    readonly runtime: StediTestStagingRuntime | null;
    readonly operatorUserId: string;
    readonly candidate: StagingSyntheticProvenanceCandidate;
  },
): Promise<schema.M23StagingSyntheticProvenance> {
  if (input.runtime?.deployment !== "staging" || !input.runtime.target) {
    throw new StagingSyntheticProvenanceRefused("staging_runtime_unavailable");
  }
  const result = await tx.execute(
    sql`SELECT current_database() AS database_name, current_user AS role_name`,
  );
  const rows = (
    result as unknown as { rows?: readonly { database_name: string; role_name: string }[] }
  ).rows;
  const identity = rows?.[0];
  const expectedDatabase = `cw_stedi_test_${input.runtime?.target?.deploymentId ?? ""}`;
  if (!identity || identity.database_name !== expectedDatabase) {
    throw new StagingSyntheticProvenanceRefused("staging_database_mismatch");
  }
  if (identity.role_name !== STAGING_BOOTSTRAP_ROLE) {
    throw new StagingSyntheticProvenanceRefused("staging_operator_mismatch");
  }

  const record = buildStagingSyntheticProvenanceRecord(input);
  await tx.insert(schema.m23StagingSyntheticProvenance).values(record).onConflictDoNothing();
  const [stored] = await tx
    .select()
    .from(schema.m23StagingSyntheticProvenance)
    .where(
      and(
        eq(schema.m23StagingSyntheticProvenance.deploymentId, record.deploymentId),
        eq(schema.m23StagingSyntheticProvenance.fixtureId, record.fixtureId),
      ),
    )
    .limit(1);
  if (!stored || stored.contentFingerprint !== record.contentFingerprint) {
    throw new StagingSyntheticProvenanceRefused("provenance_integrity_mismatch");
  }
  return stored;
}

export async function revokeStagingSyntheticProvenance(
  tx: DbClient,
  input: {
    readonly runtime: StediTestStagingRuntime | null;
    readonly operatorUserId: string;
    readonly provenanceId: string;
    readonly reason: "operator_revoked" | "fixture_replaced" | "evidence_invalidated";
    readonly revokedAt: Date;
  },
): Promise<schema.M23StagingSyntheticProvenance> {
  const target = input.runtime?.deployment === "staging" ? input.runtime.target : null;
  if (!target) throw new StagingSyntheticProvenanceRefused("staging_runtime_unavailable");
  const result = await tx.execute(
    sql`SELECT current_database() AS database_name, current_user AS role_name`,
  );
  const rows = (
    result as unknown as { rows?: readonly { database_name: string; role_name: string }[] }
  ).rows;
  if (rows?.[0]?.database_name !== `cw_stedi_test_${target.deploymentId}`) {
    throw new StagingSyntheticProvenanceRefused("staging_database_mismatch");
  }
  if (
    rows[0]?.role_name !== STAGING_BOOTSTRAP_ROLE ||
    input.operatorUserId !== target.operatorUserId
  ) {
    throw new StagingSyntheticProvenanceRefused("staging_operator_mismatch");
  }
  const [existing] = await tx
    .select()
    .from(schema.m23StagingSyntheticProvenance)
    .where(
      and(
        eq(schema.m23StagingSyntheticProvenance.id, input.provenanceId),
        eq(schema.m23StagingSyntheticProvenance.deploymentId, target.deploymentId),
        eq(schema.m23StagingSyntheticProvenance.organizationId, target.organizationId),
      ),
    )
    .limit(1);
  if (!existing) throw new StagingSyntheticProvenanceRefused("provenance_missing");
  if (existing.revokedAt) throw new StagingSyntheticProvenanceRefused("provenance_revoked");
  const [revoked] = await tx
    .update(schema.m23StagingSyntheticProvenance)
    .set({
      revokedAt: input.revokedAt,
      revokedByUserId: input.operatorUserId,
      revocationReason: input.reason,
    })
    .where(eq(schema.m23StagingSyntheticProvenance.id, input.provenanceId))
    .returning();
  if (!revoked) throw new StagingSyntheticProvenanceRefused("provenance_missing");
  return revoked;
}

export interface StagingSyntheticValidationBinding {
  readonly provenanceId: string;
  readonly contentFingerprint: string;
}

export interface StagingSyntheticReadinessInput {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly admissionId: string;
  readonly electionEffectiveDate: string;
  readonly claimId: string;
  readonly claimVersion: number;
  readonly accountReference: string;
  readonly routeFingerprint: string;
  readonly now: Date;
}

export type StagingSyntheticReadinessResult =
  | {
      readonly evidenceReady: false;
      readonly dispatchEnabled: false;
      readonly reason: StagingSyntheticReadinessFailure;
    }
  | {
      readonly evidenceReady: true;
      readonly dispatchEnabled: false;
      readonly reason: "campaign_authorization_required";
      readonly provenanceId: string;
      readonly validationRunId: string;
      readonly contentFingerprint: string;
    };

export interface StagingSyntheticM40ReadPort {
  verifyCurrentSyntheticLicenseBindings(input: {
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly serviceFrom: string;
    readonly serviceTo: string;
    readonly bindings: readonly schema.M23StagingSyntheticLicenseBinding[];
  }): Promise<boolean>;
}

export interface StagingSyntheticM40AssessmentReader {
  /** Must be composed with M40's isolated_test assessment context in an approved staging runtime. */
  assessPhysicianLicense(request: {
    readonly organizationId: string;
    readonly physicianId: string;
    readonly jurisdiction: string;
    readonly serviceFrom: string;
    readonly serviceTo: string;
  }): Promise<{
    readonly valid: boolean;
    readonly provenance: "genuine" | "synthetic_test" | null;
    readonly evidenceId?: string;
  }>;
}

/** Reuses M40's date-bounded assessment contract; M23 never queries M40's evidence table directly. */
export function buildStagingSyntheticM40ReadPort(
  reader: StagingSyntheticM40AssessmentReader,
): StagingSyntheticM40ReadPort {
  return {
    async verifyCurrentSyntheticLicenseBindings(input) {
      if (input.bindings.length === 0) return false;
      const current = await Promise.all(
        input.bindings.map((binding) =>
          reader.assessPhysicianLicense({
            organizationId: input.organizationId,
            physicianId: binding.physicianId,
            jurisdiction: binding.jurisdiction,
            serviceFrom: input.serviceFrom,
            serviceTo: input.serviceTo,
          }),
        ),
      );
      return current.every(
        (assessment, index) =>
          assessment.valid &&
          assessment.provenance === "synthetic_test" &&
          assessment.evidenceId === input.bindings[index]?.evidenceId,
      );
    },
  };
}

/** Re-check the signed material on every validation/read; database immutability is an additional control. */
export function verifyStagingSyntheticProvenanceFingerprint(
  row: schema.M23StagingSyntheticProvenance,
): boolean {
  return stagingSyntheticContentFingerprint(row) === row.contentFingerprint;
}

export function stagingSyntheticLicenseIds(
  row: schema.M23StagingSyntheticProvenance,
): readonly string[] {
  return row.physicianLicenseBindings.map((binding) => binding.evidenceId).sort();
}

/** The normal READY transition may increment the claim version after validation. */
export function stagingSyntheticValidationBindingIsCurrent(input: {
  readonly provenance: Pick<
    schema.M23StagingSyntheticProvenance,
    "id" | "claimVersion" | "contentFingerprint"
  >;
  readonly binding: Pick<
    schema.M23StagingSyntheticValidationBinding,
    | "provenanceId"
    | "sourceClaimVersion"
    | "readyClaimVersion"
    | "contentFingerprint"
    | "runInputHash"
  >;
  readonly claimVersion: number;
  readonly runInputHash: string;
}): boolean {
  return (
    input.binding.provenanceId === input.provenance.id &&
    input.binding.sourceClaimVersion === input.provenance.claimVersion &&
    input.binding.readyClaimVersion === input.claimVersion &&
    input.binding.contentFingerprint === input.provenance.contentFingerprint &&
    input.binding.runInputHash === input.runInputHash
  );
}

export function stagingSyntheticNoeSnapshot(
  row: schema.M23StagingSyntheticProvenance,
  validationAt: Date,
): ReturnType<typeof simulateSyntheticNoeTestEvidence> {
  const fixture = {
    fixtureId: row.fixtureId,
    organizationId: row.organizationId,
    providerEntityId: row.providerEntityId,
    admissionId: row.admissionId,
    electionEffectiveDate: row.electionEffectiveDate,
    testClock: row.noeTestClock,
    evidenceValidUntil: row.expiresAt,
    scenario: row.noeScenario,
  };
  if (validationAt.getTime() > row.expiresAt.getTime()) {
    return { outcome: "refused", refusalReason: "evidence_expired", history: [], snapshot: null };
  }
  if (validationAt.getTime() < row.noeTestClock.getTime()) {
    return { outcome: "refused", refusalReason: "invalid_fixture", history: [], snapshot: null };
  }
  const simulation = simulateSyntheticNoeTestEvidence(fixture, {
    organizationId: row.organizationId,
    providerEntityId: row.providerEntityId,
    admissionId: row.admissionId,
    electionEffectiveDate: row.electionEffectiveDate,
    validationAt: row.noeTestClock,
  });
  const idsMatch =
    simulation.history.length === row.noeEventIds.length &&
    simulation.history.every((event, index) => event.eventId === row.noeEventIds[index]);
  if (!idsMatch) {
    return { outcome: "refused", refusalReason: "invalid_fixture", history: [], snapshot: null };
  }
  return simulation;
}

/** Resolve a durable staging record for exactly one validation; never accepts ids from a request or queue job. */
export async function loadStagingSyntheticValidationEvidence(
  tx: DbClient,
  runtime: StediTestStagingRuntime | null,
  input: {
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly patientId: string;
    readonly claimId: string;
    readonly claimVersion: number;
    readonly admissionId: string;
    readonly electionEffectiveDate: string;
    readonly serviceFrom: string;
    readonly serviceTo: string;
    readonly validationAt: Date;
  },
): Promise<
  | (StagingSyntheticValidationBinding & {
      readonly fixtureId: string;
      readonly snapshot: NonNullable<ReturnType<typeof stagingSyntheticNoeSnapshot>["snapshot"]>;
      readonly expectedLicenseEvidenceIds: readonly string[];
      readonly physicianLicenseBindings: readonly schema.M23StagingSyntheticLicenseBinding[];
    })
  | null
> {
  const target = runtime?.deployment === "staging" ? runtime.target : null;
  if (!target) return null;
  const dbResult = await tx.execute(sql`SELECT current_database() AS database_name`);
  const dbRows = (dbResult as unknown as { rows?: readonly { database_name: string }[] }).rows;
  if (dbRows?.[0]?.database_name !== `cw_stedi_test_${target.deploymentId}`) {
    throw new StagingSyntheticProvenanceRefused("staging_database_mismatch");
  }
  if (
    input.organizationId !== target.organizationId ||
    input.providerEntityId !== target.providerEntityId ||
    input.patientId !== target.patientId ||
    input.claimId !== target.claimId
  ) {
    throw new StagingSyntheticProvenanceRefused("target_scope_mismatch");
  }
  const rows = await tx
    .select()
    .from(schema.m23StagingSyntheticProvenance)
    .where(
      and(
        eq(schema.m23StagingSyntheticProvenance.deploymentId, target.deploymentId),
        eq(schema.m23StagingSyntheticProvenance.organizationId, input.organizationId),
        eq(schema.m23StagingSyntheticProvenance.claimId, input.claimId),
      ),
    )
    .orderBy(desc(schema.m23StagingSyntheticProvenance.createdAt))
    .limit(10);
  const row = rows.find((candidate) => candidate.revokedAt === null) ?? rows[0];
  if (!row) return null;
  if (row.revokedAt) throw new StagingSyntheticProvenanceRefused("provenance_revoked");
  if (row.expiresAt <= input.validationAt) {
    throw new StagingSyntheticProvenanceRefused("provenance_expired");
  }
  if (!verifyStagingSyntheticProvenanceFingerprint(row)) {
    throw new StagingSyntheticProvenanceRefused("provenance_integrity_mismatch");
  }
  if (
    row.providerEntityId !== input.providerEntityId ||
    row.patientId !== input.patientId ||
    row.admissionId !== input.admissionId ||
    row.electionEffectiveDate !== input.electionEffectiveDate ||
    row.claimVersion !== input.claimVersion ||
    row.serviceFrom !== input.serviceFrom ||
    row.serviceTo !== input.serviceTo ||
    row.accountReference !== target.accountReference ||
    row.credentialReference !== target.credentialReference ||
    row.credentialFingerprint !== target.credentialFingerprint
  ) {
    throw new StagingSyntheticProvenanceRefused("target_scope_mismatch");
  }
  const noe = stagingSyntheticNoeSnapshot(row, input.validationAt);
  if (noe.outcome !== "usable" || !noe.snapshot || noe.snapshot.state !== "ack_accepted") {
    throw new StagingSyntheticProvenanceRefused("noe_evidence_mismatch");
  }
  return {
    provenanceId: row.id,
    contentFingerprint: row.contentFingerprint,
    fixtureId: row.fixtureId,
    snapshot: noe.snapshot,
    expectedLicenseEvidenceIds: stagingSyntheticLicenseIds(row),
    physicianLicenseBindings: row.physicianLicenseBindings,
  };
}

/**
 * Read-only S3C contract. It returns only safe identifiers and never grants dispatch. Current claim,
 * validation, route, M40 evidence, NOE history, expiry, revocation, and content integrity are rechecked.
 */
export async function readStagingSyntheticReadiness(
  tx: DbClient,
  runtime: StediTestStagingRuntime | null,
  input: StagingSyntheticReadinessInput,
  m40: StagingSyntheticM40ReadPort,
): Promise<StagingSyntheticReadinessResult> {
  const refuse = (reason: StagingSyntheticReadinessFailure): StagingSyntheticReadinessResult => ({
    evidenceReady: false,
    dispatchEnabled: false,
    reason,
  });
  const target = runtime?.deployment === "staging" ? runtime.target : null;
  if (!target) return refuse("staging_runtime_unavailable");

  const databaseResult = await tx.execute(sql`SELECT current_database() AS database_name`);
  const databaseRows = (
    databaseResult as unknown as { rows?: readonly { database_name: string }[] }
  ).rows;
  if (databaseRows?.[0]?.database_name !== `cw_stedi_test_${target.deploymentId}`) {
    return refuse("staging_database_mismatch");
  }
  if (
    input.organizationId !== target.organizationId ||
    input.providerEntityId !== target.providerEntityId ||
    input.patientId !== target.patientId ||
    input.admissionId !== target.admissionId ||
    input.electionEffectiveDate !== target.electionEffectiveDate ||
    input.claimId !== target.claimId ||
    input.accountReference !== target.accountReference ||
    input.routeFingerprint !== target.routeFingerprint
  ) {
    return refuse("target_scope_mismatch");
  }

  const [claim] = await tx
    .select()
    .from(schema.claim)
    .where(
      and(
        eq(schema.claim.id, input.claimId),
        eq(schema.claim.organizationId, input.organizationId),
      ),
    )
    .limit(1);
  if (
    !claim ||
    claim.providerEntityId !== input.providerEntityId ||
    claim.patientId !== input.patientId ||
    claim.admissionId !== input.admissionId ||
    claim.version !== input.claimVersion
  ) {
    return refuse("target_scope_mismatch");
  }
  if (claim.state !== "READY") return refuse("claim_not_ready");
  if (!claim.latestValidationRunId) return refuse("validation_binding_missing");

  const [provenance] = await tx
    .select()
    .from(schema.m23StagingSyntheticProvenance)
    .where(
      and(
        eq(schema.m23StagingSyntheticProvenance.deploymentId, target.deploymentId),
        eq(schema.m23StagingSyntheticProvenance.organizationId, input.organizationId),
        eq(schema.m23StagingSyntheticProvenance.claimId, input.claimId),
      ),
    )
    .orderBy(desc(schema.m23StagingSyntheticProvenance.createdAt))
    .limit(1);
  if (!provenance) return refuse("provenance_missing");
  if (provenance.revokedAt) return refuse("provenance_revoked");
  if (provenance.expiresAt <= input.now) return refuse("provenance_expired");
  if (!verifyStagingSyntheticProvenanceFingerprint(provenance)) {
    return refuse("provenance_integrity_mismatch");
  }
  if (
    provenance.providerEntityId !== input.providerEntityId ||
    provenance.patientId !== input.patientId ||
    provenance.admissionId !== input.admissionId ||
    provenance.electionEffectiveDate !== input.electionEffectiveDate ||
    provenance.serviceFrom !== claim.serviceFrom ||
    provenance.serviceTo !== claim.serviceTo ||
    provenance.accountReference !== input.accountReference ||
    provenance.credentialReference !== target.credentialReference ||
    provenance.credentialFingerprint !== target.credentialFingerprint ||
    provenance.routeFingerprint !== input.routeFingerprint
  ) {
    return refuse("target_scope_mismatch");
  }

  const [run] = await tx
    .select()
    .from(schema.validationRun)
    .where(
      and(
        eq(schema.validationRun.id, claim.latestValidationRunId),
        eq(schema.validationRun.organizationId, input.organizationId),
        eq(schema.validationRun.claimId, input.claimId),
      ),
    )
    .limit(1);
  if (
    run?.evidenceProvenance !== "synthetic_test" ||
    (run.outcome !== "all_pass" && run.outcome !== "ready_for_submission")
  ) {
    return refuse("validation_not_successful");
  }

  const [binding] = await tx
    .select()
    .from(schema.m23StagingSyntheticValidationBinding)
    .where(
      and(
        eq(schema.m23StagingSyntheticValidationBinding.organizationId, input.organizationId),
        eq(schema.m23StagingSyntheticValidationBinding.claimId, input.claimId),
        eq(schema.m23StagingSyntheticValidationBinding.validationRunId, run.id),
      ),
    )
    .limit(1);
  if (!binding) return refuse("validation_binding_missing");
  if (
    !stagingSyntheticValidationBindingIsCurrent({
      provenance,
      binding,
      claimVersion: claim.version,
      runInputHash: run.runInputHash,
    })
  ) {
    return refuse("validation_binding_stale");
  }

  const operationalNoe = await tx
    .select({ id: schema.noeRecord.id })
    .from(schema.noeRecord)
    .where(
      and(
        eq(schema.noeRecord.organizationId, input.organizationId),
        eq(schema.noeRecord.admissionId, input.admissionId),
      ),
    )
    .limit(1);
  if (operationalNoe.length > 0) return refuse("operational_noe_precedence");

  const noe = stagingSyntheticNoeSnapshot(provenance, input.now);
  if (noe.outcome !== "usable" || !noe.snapshot || noe.snapshot.state !== "ack_accepted") {
    return refuse("noe_evidence_mismatch");
  }
  let m40Valid = false;
  try {
    m40Valid = await m40.verifyCurrentSyntheticLicenseBindings({
      organizationId: input.organizationId,
      providerEntityId: input.providerEntityId,
      serviceFrom: claim.serviceFrom,
      serviceTo: claim.serviceTo,
      bindings: provenance.physicianLicenseBindings,
    });
  } catch {
    // The readiness projection is intentionally safe; downstream owners can use internal logs without leaking details.
    m40Valid = false;
  }
  if (!m40Valid) return refuse("license_evidence_mismatch");

  return {
    evidenceReady: true,
    dispatchEnabled: false,
    reason: "campaign_authorization_required",
    provenanceId: provenance.id,
    validationRunId: run.id,
    contentFingerprint: provenance.contentFingerprint,
  };
}
