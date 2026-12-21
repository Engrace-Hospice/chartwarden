import { createHash } from "node:crypto";
import type { ValidationContext } from "@chartwarden/billing";
import { type DbClient, schema } from "@chartwarden/db";
import { createMdmEntityProvider } from "@chartwarden/mdm";
import { withOrgContext } from "@chartwarden/tenancy";
import type { SessionContextResolver } from "@chartwarden/types";
import { and, eq, sql } from "drizzle-orm";
import { createDbMdmStore } from "../../40-mdm/mdm-store-db";
import { provisionStagingSyntheticPhysicianLicenseEvidence } from "../../40-mdm/staging-synthetic-license-provisioner";
import { buildM23ClinicalParticipantsAdapter } from "./claim-assembly-seam-adapters";
import type { BillingTx } from "./claim-state-service";
import {
  type StagingBootstrapOperatorActor,
  buildStagingBootstrapOperatorAuthorizationService,
} from "./staging-bootstrap-operator-authorization";
import {
  type StagingSyntheticProvenanceCandidate,
  StagingSyntheticProvenanceRefused,
  type StagingSyntheticReadinessInput,
  buildStagingSyntheticM40ReadPort,
  loadStagingSyntheticValidationEvidence,
  persistStagingSyntheticProvenance,
  readStagingSyntheticReadiness,
} from "./staging-synthetic-provenance";
import type { StediTestStagingRuntime } from "./stedi-test-staging-runtime";

const APP_ROLE = "chartwarden_app";
const M23_BOOTSTRAP_ROLE = "m23_staging_synthetic_bootstrap";
const M40_BOOTSTRAP_ROLE = "m40_staging_synthetic_bootstrap";
const PROVENANCE_TTL_MS = 4 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface DatabaseRoleIdentity {
  readonly databaseName: string;
  readonly roleName: string;
  readonly bypassRls: boolean;
}

async function databaseRoleIdentity(db: DbClient): Promise<DatabaseRoleIdentity | null> {
  const result = await db.execute(sql`
    SELECT current_database() AS database_name,
           current_user AS role_name,
           role.rolbypassrls AS bypass_rls
      FROM pg_roles role
     WHERE role.rolname = current_user
  `);
  const row = (
    result as unknown as {
      rows?: readonly {
        database_name: string;
        role_name: string;
        bypass_rls: boolean;
      }[];
    }
  ).rows?.[0];
  return row
    ? { databaseName: row.database_name, roleName: row.role_name, bypassRls: row.bypass_rls }
    : null;
}

async function requireDatabaseRole(
  db: DbClient,
  runtime: StediTestStagingRuntime,
  roleName: string,
): Promise<void> {
  const identity = await databaseRoleIdentity(db);
  if (
    !runtime.target ||
    !identity ||
    identity.databaseName !== `cw_stedi_test_${runtime.target.deploymentId}` ||
    identity.roleName !== roleName ||
    identity.bypassRls
  ) {
    throw new StagingSyntheticProvenanceRefused("staging_database_mismatch");
  }
}

export interface StagingSyntheticPreparedClaim {
  readonly patientId: string;
  readonly admissionId: string;
  readonly claimId: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly claimVersion: number;
  readonly physicians: readonly {
    readonly physicianId: string;
    readonly jurisdiction: string;
    readonly validFrom: string;
    readonly validThrough: string;
  }[];
}

export interface StagingSyntheticBootstrapService {
  /** No route resolver, domain-preparation service, or clock is accepted per invocation. */
  bootstrap(input: {
    readonly actor: StagingBootstrapOperatorActor;
  }): Promise<{ readonly provenanceId: string; readonly contentFingerprint: string }>;
}

export interface StagingSyntheticBootstrapRouteProof {
  readonly vendor: "stedi";
  readonly mode: "test";
  readonly accountReference: string;
  readonly credentialReference: string;
  readonly credentialFingerprint: string;
  readonly routeFingerprint: string;
  readonly payerId: string;
  readonly canonicalPayerId: string;
  readonly submitterId: string;
  readonly receiverId: string;
  readonly receiverApplicationCode: string;
  readonly routeRecordId: string;
  readonly clearinghouseConfigId: string;
}

export interface StagingSyntheticBootstrapRouteResolver {
  resolve(input: {
    readonly target: NonNullable<StediTestStagingRuntime["target"]>;
  }): Promise<StagingSyntheticBootstrapRouteProof | null>;
}

export interface StagingSyntheticDomainPreparationService {
  prepare(input: {
    readonly target: NonNullable<StediTestStagingRuntime["target"]>;
    readonly operator: {
      readonly userId: string;
      readonly membershipId: string;
      readonly roleKeys: readonly string[];
    };
    readonly now: Date;
  }): Promise<StagingSyntheticPreparedClaim>;
}

/**
 * Internal staging capability. These services are fixed when the server composes this object;
 * individual callers can supply only their authenticated actor context.
 */
export function buildStagingSyntheticBootstrapService(input: {
  readonly runtime: StediTestStagingRuntime | null;
  readonly applicationDb: DbClient;
  readonly m23BootstrapDb: DbClient;
  readonly m40BootstrapDb: DbClient;
  readonly m40Reader: ReturnType<typeof createMdmEntityProvider>;
  readonly sessionContextResolver: SessionContextResolver;
  readonly routeResolver: StagingSyntheticBootstrapRouteResolver;
  readonly domainPreparation: StagingSyntheticDomainPreparationService;
  /** Trusted composition-time clock seam; an invocation cannot backdate operator evidence. */
  readonly clock?: () => Date;
}): StagingSyntheticBootstrapService {
  const operatorAuthorization = buildStagingBootstrapOperatorAuthorizationService({
    db: input.applicationDb,
    sessionContextResolver: input.sessionContextResolver,
    ...(input.clock ? { clock: input.clock } : {}),
  });
  return {
    async bootstrap(request) {
      const runtime = input.runtime;
      const target = runtime?.deployment === "staging" ? runtime.target : null;
      if (runtime?.deployment !== "staging" || !target || runtime.dispatchEnabled) {
        throw new StagingSyntheticProvenanceRefused("staging_runtime_unavailable");
      }
      const now = input.clock?.() ?? new Date();
      const operator = await operatorAuthorization.authorize({
        actor: request.actor,
        runtime,
      });

      const expiresAt = new Date(now.getTime() + PROVENANCE_TTL_MS);
      if (!Number.isFinite(now.valueOf())) {
        throw new StagingSyntheticProvenanceRefused("target_scope_mismatch");
      }

      const prepared = await input.domainPreparation.prepare({
        target,
        operator: {
          userId: operator.userId,
          membershipId: operator.membershipId,
          roleKeys: operator.roleKeys,
        },
        now,
      });
      if (
        prepared.patientId !== target.patientId ||
        prepared.admissionId !== target.admissionId ||
        prepared.claimId !== target.claimId
      ) {
        throw new StagingSyntheticProvenanceRefused("target_scope_mismatch");
      }

      // Resolve after preparation: the authoritative route reader verifies the persisted claim's exact payer
      // and service-period context against the reviewed Test route and current EDI profile.
      const route = await input.routeResolver.resolve({ target });
      if (
        route?.vendor !== "stedi" ||
        route.mode !== "test" ||
        route.accountReference !== target.accountReference ||
        route.credentialReference !== target.credentialReference ||
        route.credentialFingerprint !== target.credentialFingerprint ||
        route.routeFingerprint !== target.routeFingerprint ||
        !/^[A-Z0-9-]{1,30}$/.test(route.payerId) ||
        !UUID.test(route.canonicalPayerId) ||
        !/^[A-Z0-9]{1,15}$/.test(route.submitterId) ||
        !/^[A-Z0-9._-]{1,15}$/.test(route.receiverId) ||
        !/^[A-Z0-9._-]{2,15}$/.test(route.receiverApplicationCode) ||
        !UUID.test(route.routeRecordId) ||
        !UUID.test(route.clearinghouseConfigId)
      ) {
        throw new StagingSyntheticProvenanceRefused("target_scope_mismatch");
      }

      const claimFacts = await withOrgContext(
        input.applicationDb,
        { organizationId: target.organizationId, userId: operator.userId },
        async (tx) => {
          const [claim] = await tx
            .select({
              id: schema.claim.id,
              organizationId: schema.claim.organizationId,
              providerEntityId: schema.claim.providerEntityId,
              patientId: schema.claim.patientId,
              admissionId: schema.claim.admissionId,
              serviceFrom: schema.claim.serviceFrom,
              serviceTo: schema.claim.serviceTo,
              version: schema.claim.version,
              state: schema.claim.state,
            })
            .from(schema.claim)
            .where(
              and(
                eq(schema.claim.id, target.claimId),
                eq(schema.claim.organizationId, target.organizationId),
              ),
            )
            .limit(1);
          const [admission] = await tx
            .select({
              id: schema.admissions.id,
              organizationId: schema.admissions.organizationId,
              providerEntityId: schema.admissions.providerEntityId,
              patientId: schema.admissions.patientId,
            })
            .from(schema.admissions)
            .where(
              and(
                eq(schema.admissions.id, target.admissionId),
                eq(schema.admissions.organizationId, target.organizationId),
              ),
            )
            .limit(1);
          const activePeriods = await tx
            .select({ effectiveAt: schema.electionPeriods.effectiveAt })
            .from(schema.electionPeriods)
            .where(
              and(
                eq(schema.electionPeriods.organizationId, target.organizationId),
                eq(schema.electionPeriods.admissionId, target.admissionId),
                eq(schema.electionPeriods.status, "active"),
              ),
            )
            .limit(2);
          if (
            !claim ||
            !admission ||
            activePeriods.length !== 1 ||
            activePeriods[0]?.effectiveAt !== target.electionEffectiveDate ||
            claim.providerEntityId !== target.providerEntityId ||
            claim.patientId !== target.patientId ||
            claim.admissionId !== target.admissionId ||
            claim.version !== prepared.claimVersion ||
            claim.state !== "VALIDATING" ||
            claim.serviceFrom !== prepared.serviceFrom ||
            claim.serviceTo !== prepared.serviceTo ||
            admission.providerEntityId !== target.providerEntityId ||
            admission.patientId !== target.patientId
          ) {
            throw new StagingSyntheticProvenanceRefused("target_scope_mismatch");
          }
          return claim;
        },
      );

      if (
        prepared.physicians.length === 0 ||
        prepared.physicians.length > 4 ||
        new Set(prepared.physicians.map((physician) => physician.physicianId)).size !==
          prepared.physicians.length
      ) {
        throw new StagingSyntheticProvenanceRefused("license_evidence_mismatch");
      }
      const existingEvidence = await Promise.all(
        prepared.physicians.map(async (physician) => {
          const assessment = await input.m40Reader.assessPhysicianLicense({
            organizationId: target.organizationId,
            physicianId: physician.physicianId,
            jurisdiction: physician.jurisdiction,
            serviceFrom: claimFacts.serviceFrom,
            serviceTo: claimFacts.serviceTo,
          });
          if (
            assessment.valid &&
            assessment.provenance === "synthetic_test" &&
            assessment.evidenceId
          ) {
            return { physician, evidenceId: assessment.evidenceId, needsProvisioning: false };
          }
          if (assessment.status !== "missing") {
            throw new StagingSyntheticProvenanceRefused("license_evidence_mismatch");
          }
          return { physician, evidenceId: null, needsProvisioning: true };
        }),
      );
      const provisionedEvidence = await withOrgContext(
        input.m40BootstrapDb,
        { organizationId: target.organizationId, userId: operator.userId },
        async (tx) =>
          Promise.all(
            existingEvidence.map(async ({ physician, evidenceId, needsProvisioning }) => {
              if (!needsProvisioning) return { physician, evidenceId: evidenceId! };
              const sourceReference = `staging.${target.deploymentId}.${createHash("sha256")
                .update(`${target.fixtureId}:${physician.physicianId}`)
                .digest("hex")
                .slice(0, 32)}`;
              const provisioned = await provisionStagingSyntheticPhysicianLicenseEvidence(tx, {
                organizationId: target.organizationId,
                canonicalPhysicianId: physician.physicianId,
                jurisdiction: physician.jurisdiction,
                validFrom: physician.validFrom,
                validThrough: physician.validThrough,
                sourceReference,
                actorUserId: operator.userId,
              });
              return { physician, evidenceId: provisioned.evidenceId };
            }),
          ),
      );
      const physicianLicenseBindings = await Promise.all(
        provisionedEvidence.map(async ({ physician, evidenceId }) => {
          const assessment = await input.m40Reader.assessPhysicianLicense({
            organizationId: target.organizationId,
            physicianId: physician.physicianId,
            jurisdiction: physician.jurisdiction,
            serviceFrom: claimFacts.serviceFrom,
            serviceTo: claimFacts.serviceTo,
          });
          if (
            !assessment.valid ||
            assessment.provenance !== "synthetic_test" ||
            assessment.evidenceId !== evidenceId ||
            assessment.jurisdiction !== physician.jurisdiction.toUpperCase() ||
            assessment.validFrom !== physician.validFrom ||
            assessment.validThrough !== physician.validThrough
          ) {
            throw new StagingSyntheticProvenanceRefused("license_evidence_mismatch");
          }
          return {
            evidenceId,
            physicianId: physician.physicianId,
            jurisdiction: physician.jurisdiction.toUpperCase(),
            validFrom: physician.validFrom,
            validThrough: physician.validThrough,
            verificationStatus: "synthetic_test" as const,
            provenance: "synthetic_test" as const,
            evidenceSourceType: "synthetic_test_fixture" as const,
          } satisfies schema.M23StagingSyntheticLicenseBinding;
        }),
      );

      const candidate: StagingSyntheticProvenanceCandidate = {
        organizationId: target.organizationId,
        providerEntityId: target.providerEntityId,
        patientId: target.patientId,
        admissionId: target.admissionId,
        electionEffectiveDate: target.electionEffectiveDate,
        serviceFrom: claimFacts.serviceFrom,
        serviceTo: claimFacts.serviceTo,
        claimId: target.claimId,
        claimVersion: claimFacts.version,
        fixtureId: target.fixtureId,
        routeFingerprint: target.routeFingerprint,
        physicianLicenseBindings,
        noeScenario: "accepted",
        noeTestClock: now,
        expiresAt,
        now,
      };
      const stored = await withOrgContext(
        input.m23BootstrapDb,
        { organizationId: target.organizationId, userId: operator.userId },
        (tx) =>
          persistStagingSyntheticProvenance(tx, {
            runtime,
            operatorUserId: operator.userId,
            candidate,
          }),
      );
      const loaded = await withOrgContext(
        input.applicationDb,
        { organizationId: target.organizationId, userId: operator.userId },
        (tx) =>
          loadStagingSyntheticValidationEvidence(tx, runtime, {
            organizationId: target.organizationId,
            providerEntityId: target.providerEntityId,
            patientId: target.patientId,
            claimId: target.claimId,
            claimVersion: claimFacts.version,
            admissionId: target.admissionId,
            electionEffectiveDate: target.electionEffectiveDate,
            serviceFrom: claimFacts.serviceFrom,
            serviceTo: claimFacts.serviceTo,
            validationAt: now,
          }),
      );
      if (!loaded || loaded.provenanceId !== stored.id) {
        throw new StagingSyntheticProvenanceRefused("provenance_integrity_mismatch");
      }
      return { provenanceId: stored.id, contentFingerprint: stored.contentFingerprint };
    },
  };
}

export interface StagingSyntheticValidationEvidenceInput {
  readonly tx: BillingTx;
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
}

export interface StagingSyntheticEvidenceComposition {
  readonly runtime: StediTestStagingRuntime;
  readonly m40: ReturnType<typeof buildStagingSyntheticM40ReadPort>;
  /** Fixed server-composed database resolver; absent outside a fully configured staging identity. */
  readonly bootstrapRouteResolver?: StagingSyntheticBootstrapRouteResolver;
  validateEvidence(
    input: StagingSyntheticValidationEvidenceInput,
  ): Promise<Awaited<ReturnType<typeof loadStagingSyntheticValidationEvidence>> | null>;
  readReadiness(
    input: StagingSyntheticReadinessInput & { readonly userId: string },
  ): Promise<Awaited<ReturnType<typeof readStagingSyntheticReadiness>>>;
  resolveClinicalParticipants(input: {
    readonly m6ClaimRange: Parameters<typeof buildM23ClinicalParticipantsAdapter>[0];
    readonly placeOfService?: Parameters<typeof buildM23ClinicalParticipantsAdapter>[2];
    readonly physicianLicenseJurisdiction?: Parameters<
      typeof buildM23ClinicalParticipantsAdapter
    >[3];
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly patientId: string;
    readonly admissionId: string;
    readonly claimId: string;
    readonly serviceFrom: string;
    readonly serviceTo: string;
    readonly validationAt: Date;
    readonly physicianLicenseBindings: readonly schema.M23StagingSyntheticLicenseBinding[];
  }): Promise<ValidationContext["mdm"] | null>;
}

/** Compose staging evidence only after checking the live database identity and least-privilege app role. */
export async function buildStagingSyntheticEvidenceComposition(input: {
  readonly db: DbClient;
  readonly runtime: StediTestStagingRuntime | null;
  readonly bootstrapRouteResolver?: StagingSyntheticBootstrapRouteResolver;
}): Promise<StagingSyntheticEvidenceComposition | null> {
  const runtime = input.runtime;
  if (runtime?.deployment !== "staging" || !runtime.target) return null;
  if (runtime.dispatchEnabled) {
    throw new StagingSyntheticProvenanceRefused("staging_runtime_unavailable");
  }
  await requireDatabaseRole(input.db, runtime, APP_ROLE);
  const isolation = await input.db.execute(sql`
    SELECT pg_has_role(current_user, ${M23_BOOTSTRAP_ROLE}, 'member') AS m23_member,
           pg_has_role(current_user, ${M40_BOOTSTRAP_ROLE}, 'member') AS m40_member
  `);
  const isolationRow = (
    isolation as unknown as { rows?: readonly { m23_member: boolean; m40_member: boolean }[] }
  ).rows?.[0];
  if (!isolationRow || isolationRow.m23_member || isolationRow.m40_member) {
    throw new StagingSyntheticProvenanceRefused("staging_database_mismatch");
  }

  const provider = createMdmEntityProvider(createDbMdmStore(input.db), {
    physicianLicenseAssessmentContext: "isolated_test",
  });
  const m40 = buildStagingSyntheticM40ReadPort(provider);

  return {
    runtime,
    m40,
    ...(input.bootstrapRouteResolver
      ? { bootstrapRouteResolver: input.bootstrapRouteResolver }
      : {}),
    async validateEvidence(evidenceInput) {
      const loaded = await loadStagingSyntheticValidationEvidence(
        evidenceInput.tx as DbClient,
        runtime,
        {
          organizationId: evidenceInput.organizationId,
          providerEntityId: evidenceInput.providerEntityId,
          patientId: evidenceInput.patientId,
          claimId: evidenceInput.claimId,
          claimVersion: evidenceInput.claimVersion,
          admissionId: evidenceInput.admissionId,
          electionEffectiveDate: evidenceInput.electionEffectiveDate,
          serviceFrom: evidenceInput.serviceFrom,
          serviceTo: evidenceInput.serviceTo,
          validationAt: evidenceInput.validationAt,
        },
      );
      if (!loaded) return null;
      const valid = await m40.verifyCurrentSyntheticLicenseBindings({
        organizationId: evidenceInput.organizationId,
        providerEntityId: evidenceInput.providerEntityId,
        serviceFrom: evidenceInput.serviceFrom,
        serviceTo: evidenceInput.serviceTo,
        bindings: loaded.physicianLicenseBindings,
      });
      if (!valid) throw new StagingSyntheticProvenanceRefused("license_evidence_mismatch");
      return loaded;
    },
    async readReadiness(readinessInput) {
      if (readinessInput.userId !== runtime.target!.operatorUserId) {
        return {
          evidenceReady: false,
          dispatchEnabled: false,
          reason: "staging_operator_mismatch",
        };
      }
      return withOrgContext(
        input.db,
        { organizationId: readinessInput.organizationId, userId: readinessInput.userId },
        (tx) => readStagingSyntheticReadiness(tx as DbClient, runtime, readinessInput, m40),
      );
    },
    async resolveClinicalParticipants(participantInput) {
      const target = runtime.target!;
      if (
        participantInput.organizationId !== target.organizationId ||
        participantInput.providerEntityId !== target.providerEntityId ||
        participantInput.patientId !== target.patientId ||
        participantInput.admissionId !== target.admissionId ||
        participantInput.claimId !== target.claimId ||
        participantInput.physicianLicenseBindings.length === 0
      ) {
        return null;
      }
      const valid = await m40.verifyCurrentSyntheticLicenseBindings({
        organizationId: target.organizationId,
        providerEntityId: target.providerEntityId,
        serviceFrom: participantInput.serviceFrom,
        serviceTo: participantInput.serviceTo,
        bindings: participantInput.physicianLicenseBindings,
      });
      if (!valid) return null;

      const bindingFor = (
        physicianId: string,
        jurisdiction: string,
        serviceFrom: string,
        serviceTo: string,
      ) =>
        participantInput.physicianLicenseBindings.find(
          (binding) =>
            binding.physicianId === physicianId &&
            binding.jurisdiction === jurisdiction.toUpperCase() &&
            binding.validFrom <= serviceFrom &&
            binding.validThrough >= serviceTo,
        );
      const scopedReader = {
        resolvePhysician: (organizationId: string, physicianId: string) => {
          if (
            organizationId !== target.organizationId ||
            !participantInput.physicianLicenseBindings.some(
              (binding) => binding.physicianId === physicianId,
            )
          ) {
            return Promise.resolve(null);
          }
          return provider.resolvePhysician(organizationId, physicianId);
        },
        async assessPhysicianLicense(request: {
          readonly organizationId: string;
          readonly physicianId: string;
          readonly jurisdiction: string;
          readonly serviceFrom: string;
          readonly serviceTo: string;
        }) {
          const binding = bindingFor(
            request.physicianId,
            request.jurisdiction,
            request.serviceFrom,
            request.serviceTo,
          );
          if (request.organizationId !== target.organizationId || !binding) {
            return {
              valid: false,
              status: "missing" as const,
              provenance: null,
              jurisdiction: request.jurisdiction.toUpperCase(),
              validFrom: null,
              validThrough: null,
            };
          }
          const assessment = await provider.assessPhysicianLicense(request);
          return assessment.evidenceId === binding.evidenceId &&
            assessment.provenance === "synthetic_test"
            ? assessment
            : { ...assessment, valid: false };
        },
      };
      const adapter = buildM23ClinicalParticipantsAdapter(
        participantInput.m6ClaimRange,
        () => scopedReader,
        participantInput.placeOfService,
        participantInput.physicianLicenseJurisdiction,
        "isolated_test",
      );
      return adapter.resolveClinicalParticipants(
        target.organizationId,
        target.patientId,
        // Synthetic billing evidence is bound to the claim's service interval. Using today's
        // validation clock here would drop an attending whose election period covered the service
        // dates but ended before the validation run was retried.
        participantInput.serviceFrom,
        { from: participantInput.serviceFrom, to: participantInput.serviceTo },
      );
    },
  };
}
