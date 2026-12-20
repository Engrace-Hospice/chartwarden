import { randomUUID } from "node:crypto";
import { auditPlatformEvent } from "@chartwarden/audit";
import { medicareReceiptDay } from "@chartwarden/billing";
import { type DbClient, schema } from "@chartwarden/db";
import {
  type PlatformBypassAuditor,
  withOrgContext,
  withPlatformContext,
} from "@chartwarden/tenancy";
import { ChartWardenError } from "@chartwarden/types";
import { and, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import type {
  StediTestRouteAdministrationPort,
  StediTestRouteOperatorContext,
  StediTestRoutePreflightView,
  StediTestRouteRecordView,
} from "../../../bootstrap/stedi-test-route-administration-port";
import { credentialAccountReference } from "../credential-account-reference";
import type { ClearinghouseSecretCipher } from "../tenant-clearinghouse/secret-cipher";
import type { ActivePayerPort } from "./stedi-test-payer-route";
import { stediTestPayerRouteFingerprint } from "./stedi-test-payer-route";
import type { StediTestStagingRuntime } from "./stedi-test-staging-runtime";
import { STEDI_TEST_CREDENTIAL_REFERENCE } from "./stedi-test-staging-runtime";

const APPROVAL_REFERENCE = /^[A-Z][A-Z0-9]{1,9}-[0-9]{1,8}$/;
const EXTERNAL_PAYER_ID = /^[A-Za-z0-9._-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type StediTestRouteAdministrationCode =
  | "STEDI_TEST_ROUTE_ADMIN_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_ADMIN_OPERATOR_MISMATCH"
  | "STEDI_TEST_ROUTE_ADMIN_STEP_UP_REQUIRED"
  | "STEDI_TEST_ROUTE_ADMIN_DATABASE_MISMATCH"
  | "STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT"
  | "STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH"
  | "STEDI_TEST_ROUTE_ADMIN_AUDIT_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_ADMIN_INVALID_INPUT";

function refuse(code: StediTestRouteAdministrationCode, status = 409): never {
  throw new ChartWardenError(code, "The Stedi Test route operation could not be completed", status);
}

function routeWriteFailure(
  error: unknown,
  conflictCode: "STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT" | "STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH",
): never {
  if (error instanceof ChartWardenError) throw error;
  const directCode =
    error && typeof error === "object" && "code" in error
      ? String((error as { readonly code?: unknown }).code)
      : "";
  const cause = error instanceof Error ? error.cause : undefined;
  const causeCode =
    cause && typeof cause === "object" && "code" in cause
      ? String((cause as { readonly code?: unknown }).code)
      : "";
  const causeMessage = cause instanceof Error ? cause.message : "";
  const pgCode = /^[0-9A-Z]{5}$/.test(directCode)
    ? directCode
    : /^[0-9A-Z]{5}$/.test(causeCode)
      ? causeCode
      : "";
  if (
    (pgCode === "P0001" || pgCode === "22023") &&
    causeMessage === "Stedi Test route operator is inactive or lacks platform_ops"
  ) {
    refuse("STEDI_TEST_ROUTE_ADMIN_OPERATOR_MISMATCH", 403);
  }
  if (pgCode === "22023" && causeMessage.includes("input is invalid")) {
    refuse("STEDI_TEST_ROUTE_ADMIN_INVALID_INPUT", 422);
  }
  if (pgCode === "P0001" && causeMessage === "Stedi Test route source configuration changed") {
    refuse("STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH");
  }
  if (pgCode === "P0001" || pgCode === "22023" || pgCode === "23P01") refuse(conflictCode);
  refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE", 503);
}

type RouteFacts = {
  readonly claim: {
    id: string;
    organizationId: string;
    providerEntityId: string;
    patientId: string;
    admissionId: string;
    patientPayerId: string;
    serviceFrom: string;
    serviceTo: string;
  };
  readonly payer: { id: string; x12PayerId: string; updatedAt: Date };
  readonly config: {
    id: string;
    vendor: string;
    mode: string | null;
    status: string;
    secretCipher: string | null;
    credentialFingerprint: string | null;
    credentialFingerprintKeyId: string | null;
    verificationKind: string | null;
    verificationEvidence: string | null;
    verifiedAt: Date | null;
    activatedAt: Date | null;
    baaExpiresOn: string | null;
    baaRevokedAt: Date | null;
    baaVendor: string | null;
    baaVerifiedAt: Date | null;
    version: number;
  };
  readonly profile: {
    id: string;
    submitterName: string;
    submitterId: string;
    submitterContactName: string;
    submitterContactPhone: string;
    receiverName: string;
    receiverId: string;
    receiverApplicationCode: string;
    version: number;
  };
  readonly accountReference: string;
  readonly credentialFingerprint: string;
  readonly credentialFingerprintKeyId: string;
  readonly route: schema.M23StediTestPayerRoute | null;
};

function rowsOf<T>(result: unknown): readonly T[] {
  return (result as { readonly rows?: readonly T[] }).rows ?? [];
}

function recordView(route: schema.M23StediTestPayerRoute): StediTestRouteRecordView {
  return {
    id: route.id,
    status: route.status as StediTestRouteRecordView["status"],
    version: route.version,
    effectiveFrom: route.effectiveFrom,
    effectiveTo: route.effectiveTo,
    approvalSource: route.approvalSource as StediTestRouteRecordView["approvalSource"],
    approvalReference: route.approvalReference,
    approvedAt: route.approvedAt.toISOString(),
    updatedAt: route.updatedAt.toISOString(),
  };
}

/**
 * M23-owned route lifecycle. The only write capability is the fixed, separately pooled platform DB transaction
 * which can call the migration's two narrow SECURITY DEFINER functions. Callers can never provide that capability.
 */
export function buildDrizzleStediTestPayerRouteAdministration(input: {
  readonly db: DbClient;
  readonly platformDb: DbClient;
  readonly platformAuditBypass: PlatformBypassAuditor<DbClient>;
  readonly platformJobId: string;
  readonly runtime: StediTestStagingRuntime | null;
  readonly cipher: ClearinghouseSecretCipher;
  readonly coveragePayerFacts: (input: {
    readonly organizationId: string;
    readonly patientId: string;
    readonly patientPayerId: string;
  }) => Promise<{
    readonly payerId: string;
    readonly coverageKind: string;
    readonly effectiveFrom: string;
    readonly effectiveTo: string | null;
  } | null>;
  readonly activeMedicarePayerById: ActivePayerPort;
  readonly clock?: () => Date;
}): StediTestRouteAdministrationPort {
  const runtimeOf = (operator: StediTestRouteOperatorContext, stepUp: boolean) => {
    const runtime = input.runtime;
    const target = runtime?.deployment === "staging" ? runtime.target : null;
    if (!runtime || !target || runtime.dispatchEnabled)
      refuse("STEDI_TEST_ROUTE_ADMIN_UNAVAILABLE", 503);
    if (
      operator.userId !== target.operatorUserId ||
      !operator.roles.includes("platform_ops") ||
      !UUID.test(operator.userId) ||
      !UUID.test(operator.membershipId)
    ) {
      refuse("STEDI_TEST_ROUTE_ADMIN_OPERATOR_MISMATCH", 403);
    }
    if (stepUp && !operator.stepUpRecent) refuse("STEDI_TEST_ROUTE_ADMIN_STEP_UP_REQUIRED", 403);
    return { runtime, target };
  };

  async function assertDatabaseIdentity(): Promise<void> {
    const result = await input.db.execute(sql`
      SELECT current_database() AS database_name,
             current_user AS role_name,
             role.rolbypassrls AS bypass_rls
        FROM pg_roles role
       WHERE role.rolname = current_user
    `);
    const identity = rowsOf<{
      database_name: string;
      role_name: string;
      bypass_rls: boolean;
    }>(result)[0];
    const target = input.runtime?.target;
    if (
      !target ||
      identity?.database_name !== `cw_stedi_test_${target.deploymentId}` ||
      identity.role_name !== "chartwarden_app" ||
      identity.bypass_rls
    ) {
      refuse("STEDI_TEST_ROUTE_ADMIN_DATABASE_MISMATCH", 503);
    }
  }

  async function assertPlatformDatabaseIdentity(db: DbClient): Promise<void> {
    const target = input.runtime?.target;
    const result = await db.execute(sql`
      SELECT current_database() AS database_name,
             current_user AS role_name,
             role.rolsuper AS is_superuser,
             pg_has_role(current_user, 'chartwarden_platform', 'MEMBER') AS is_platform_member,
             COALESCE(has_function_privilege(current_user,
               to_regprocedure('m23_approve_stedi_test_payer_route(uuid,uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,text,text,text,integer,date,date,text,uuid,uuid,uuid,timestamptz,text)'),
               'EXECUTE'), false) AS can_approve,
             COALESCE(has_function_privilege(current_user,
               to_regprocedure('m23_transition_stedi_test_payer_route(uuid,uuid,integer,text,text,text,uuid,uuid,uuid,timestamptz,text)'),
               'EXECUTE'), false) AS can_transition
        FROM pg_roles role
       WHERE role.rolname = current_user
    `);
    const identity = rowsOf<{
      database_name: string;
      role_name: string;
      is_superuser: boolean;
      is_platform_member: boolean;
      can_approve: boolean;
      can_transition: boolean;
    }>(result)[0];
    if (
      !target ||
      identity?.database_name !== `cw_stedi_test_${target.deploymentId}` ||
      identity.role_name === "chartwarden_app" ||
      identity.is_superuser ||
      !identity.is_platform_member ||
      !identity.can_approve ||
      !identity.can_transition
    ) {
      refuse("STEDI_TEST_ROUTE_ADMIN_DATABASE_MISMATCH", 503);
    }
  }

  async function factsFor(
    operator: StediTestRouteOperatorContext,
    externalPayerId?: string,
  ): Promise<RouteFacts> {
    const { target } = runtimeOf(operator, false);
    await assertDatabaseIdentity();
    const loaded = await withOrgContext(
      input.db,
      { organizationId: target.organizationId, userId: operator.userId },
      async (tx) => {
        const [claim] = await tx
          .select({
            id: schema.claim.id,
            organizationId: schema.claim.organizationId,
            providerEntityId: schema.claim.providerEntityId,
            patientId: schema.claim.patientId,
            admissionId: schema.claim.admissionId,
            patientPayerId: schema.claim.patientPayerId,
            serviceFrom: schema.claim.serviceFrom,
            serviceTo: schema.claim.serviceTo,
          })
          .from(schema.claim)
          .where(
            and(
              eq(schema.claim.id, target.claimId),
              eq(schema.claim.organizationId, target.organizationId),
              eq(schema.claim.providerEntityId, target.providerEntityId),
              eq(schema.claim.patientId, target.patientId),
              eq(schema.claim.admissionId, target.admissionId),
            ),
          )
          .limit(1);
        if (!claim) refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        const coverage = await input.coveragePayerFacts({
          organizationId: claim.organizationId,
          patientId: claim.patientId,
          patientPayerId: claim.patientPayerId,
        });
        if (
          coverage?.coverageKind !== "medicare_ffs" ||
          coverage.effectiveFrom > claim.serviceFrom ||
          (coverage.effectiveTo !== null && coverage.effectiveTo < claim.serviceTo)
        ) {
          refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        }
        const payer = await input.activeMedicarePayerById(tx as DbClient, coverage.payerId);
        if (!payer?.x12PayerId) refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        const [provider] = await tx
          .select({ id: schema.providerEntities.id })
          .from(schema.providerEntities)
          .where(
            and(
              eq(schema.providerEntities.id, target.providerEntityId),
              eq(schema.providerEntities.organizationId, target.organizationId),
              eq(schema.providerEntities.status, "active"),
            ),
          )
          .limit(1);
        const [config] = await tx
          .select({
            id: schema.tenantClearinghouseConfig.id,
            vendor: schema.tenantClearinghouseConfig.vendor,
            mode: schema.tenantClearinghouseConfig.mode,
            status: schema.tenantClearinghouseConfig.status,
            secretCipher: schema.tenantClearinghouseConfig.secretCipher,
            credentialFingerprint: schema.tenantClearinghouseConfig.credentialFingerprint,
            credentialFingerprintKeyId: schema.tenantClearinghouseConfig.credentialFingerprintKeyId,
            verificationKind: schema.tenantClearinghouseConfig.verificationKind,
            verificationEvidence: schema.tenantClearinghouseConfig.verificationEvidence,
            verifiedAt: schema.tenantClearinghouseConfig.verifiedAt,
            activatedAt: schema.tenantClearinghouseConfig.activatedAt,
            baaExpiresOn: schema.tenantClearinghouseConfig.baaExpiresOn,
            baaRevokedAt: schema.tenantClearinghouseConfig.baaRevokedAt,
            baaVendor: schema.tenantClearinghouseConfig.baaVendor,
            baaVerifiedAt: schema.tenantClearinghouseConfig.baaVerifiedAt,
            version: schema.tenantClearinghouseConfig.version,
          })
          .from(schema.tenantClearinghouseConfig)
          .where(eq(schema.tenantClearinghouseConfig.organizationId, target.organizationId))
          .limit(1);
        const [profile] = await tx
          .select({
            id: schema.billingEdiProfile.id,
            submitterName: schema.billingEdiProfile.submitterName,
            submitterId: schema.billingEdiProfile.submitterId,
            submitterContactName: schema.billingEdiProfile.submitterContactName,
            submitterContactPhone: schema.billingEdiProfile.submitterContactPhone,
            receiverName: schema.billingEdiProfile.receiverName,
            receiverId: schema.billingEdiProfile.receiverId,
            receiverApplicationCode: schema.billingEdiProfile.receiverApplicationCode,
            version: schema.billingEdiProfile.version,
          })
          .from(schema.billingEdiProfile)
          .where(
            and(
              eq(schema.billingEdiProfile.organizationId, target.organizationId),
              eq(schema.billingEdiProfile.providerEntityId, target.providerEntityId),
              eq(schema.billingEdiProfile.routeKey, "stedi"),
            ),
          )
          .limit(1);
        if (!provider || !config || !profile) refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        const now = input.clock?.() ?? new Date();
        if (
          config.vendor !== "stedi" ||
          config.mode !== "test" ||
          (config.status !== "verified" && config.status !== "active") ||
          config.verificationKind !== "attested" ||
          !config.verificationEvidence?.trim() ||
          !config.verifiedAt ||
          !config.secretCipher ||
          !config.credentialFingerprint ||
          !config.credentialFingerprintKeyId ||
          config.baaRevokedAt ||
          (config.status === "active" &&
            (!config.activatedAt ||
              config.baaVendor !== "stedi" ||
              !config.baaVerifiedAt ||
              (config.baaExpiresOn !== null && config.baaExpiresOn < medicareReceiptDay(now))))
        ) {
          refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        }
        if (
          config.credentialFingerprint !== target.credentialFingerprint ||
          target.credentialReference !== STEDI_TEST_CREDENTIAL_REFERENCE ||
          target.accountReference.length < 1
        ) {
          refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        }
        let credential = "";
        try {
          credential = await input.cipher.decrypt(
            target.organizationId,
            { vendor: "stedi", mode: "test", rowId: config.id },
            config.secretCipher,
          );
        } catch {
          refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE", 503);
        }
        const accountReference = credentialAccountReference("stedi", credential);
        const credentialFingerprintKeyId = config.credentialFingerprintKeyId;
        const fingerprintMatches = input.cipher
          .fingerprints("stedi", credential)
          .some(
            (candidate) =>
              candidate.keyId === credentialFingerprintKeyId &&
              candidate.fingerprint === config.credentialFingerprint,
          );
        credential = "";
        if (accountReference !== target.accountReference || !fingerprintMatches) {
          refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        }
        if (
          !profile.submitterId ||
          !profile.receiverId ||
          !profile.receiverApplicationCode ||
          !/^[A-Z0-9]{1,15}$/.test(profile.submitterId) ||
          !/^[A-Z0-9._-]{1,15}$/.test(profile.receiverId) ||
          !/^[A-Z0-9._-]{2,15}$/.test(profile.receiverApplicationCode)
        ) {
          refuse("STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE");
        }
        const routes = await tx
          .select()
          .from(schema.m23StediTestPayerRoute)
          .where(
            and(
              eq(schema.m23StediTestPayerRoute.organizationId, target.organizationId),
              eq(schema.m23StediTestPayerRoute.providerEntityId, target.providerEntityId),
              eq(schema.m23StediTestPayerRoute.payerId, payer.id),
              lte(schema.m23StediTestPayerRoute.effectiveFrom, claim.serviceFrom),
              or(
                isNull(schema.m23StediTestPayerRoute.effectiveTo),
                gte(schema.m23StediTestPayerRoute.effectiveTo, claim.serviceTo),
              ),
            ),
          )
          .limit(2);
        if (routes.length > 1) refuse("STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT");
        return {
          claim,
          payer: { id: payer.id, x12PayerId: payer.x12PayerId, updatedAt: payer.updatedAt },
          config,
          profile,
          accountReference,
          credentialFingerprint: config.credentialFingerprint,
          credentialFingerprintKeyId: config.credentialFingerprintKeyId,
          route: routes[0] ?? null,
        } satisfies RouteFacts;
      },
    );
    if (
      externalPayerId !== undefined &&
      (!EXTERNAL_PAYER_ID.test(externalPayerId) || externalPayerId.trim() !== externalPayerId)
    ) {
      refuse("STEDI_TEST_ROUTE_ADMIN_INVALID_INPUT", 422);
    }
    return loaded;
  }

  function fingerprintFor(facts: RouteFacts): string | null {
    if (!facts.route) return null;
    return stediTestPayerRouteFingerprint({
      route: facts.route,
      claim: facts.claim,
      payerUpdatedAt: facts.payer.updatedAt,
      ediProfile: facts.profile,
      config: facts.config,
    });
  }

  function view(
    operator: StediTestRouteOperatorContext,
    facts: RouteFacts,
  ): StediTestRoutePreflightView {
    const { target } = runtimeOf(operator, false);
    const routeFingerprint = fingerprintFor(facts);
    const routeBinding: StediTestRoutePreflightView["routeBinding"] =
      facts.route?.status === "disabled"
        ? "disabled"
        : facts.route?.status === "revoked"
          ? "revoked"
          : !facts.route
            ? "unprovisioned"
            : routeFingerprint === target.routeFingerprint
              ? "matches_server_target"
              : "requires_server_config_update";
    return {
      deploymentId: target.deploymentId,
      organizationId: target.organizationId,
      providerEntityId: target.providerEntityId,
      claimId: target.claimId,
      accountReference: facts.accountReference,
      credentialReference: STEDI_TEST_CREDENTIAL_REFERENCE,
      credentialBound: true,
      canonicalPayerId: facts.payer.id,
      externalPayerId: facts.route?.externalPayerId ?? null,
      submitterId: facts.profile.submitterId,
      receiverId: facts.profile.receiverId,
      receiverApplicationCode: facts.profile.receiverApplicationCode,
      routeFingerprint,
      routeBinding,
      route: facts.route ? recordView(facts.route) : null,
      dispatchEnabled: false,
      vendorConfirmation: "not_claimed",
    };
  }

  async function writeContext<T>(
    operator: StediTestRouteOperatorContext,
    fn: (tx: DbClient) => Promise<T>,
  ): Promise<T> {
    return withPlatformContext<DbClient, T>(
      input.platformDb,
      {
        jobId: input.platformJobId,
        reason: "M23 platform operator administers the pinned Stedi Test route",
        crossTenant: true,
      },
      async (tx, bypass) => {
        await assertPlatformDatabaseIdentity(tx as DbClient);
        await input.platformAuditBypass(tx, bypass);
      },
      async (tx) => {
        await tx.execute(sql`SELECT set_config('app.user_id', ${operator.userId}, true)`);
        await tx.execute(
          sql`SELECT set_config('app.correlation_id', ${operator.request.correlationId}, true)`,
        );
        return fn(tx as DbClient);
      },
    );
  }

  async function readRoute(operator: StediTestRouteOperatorContext, routeId: string) {
    const { target } = runtimeOf(operator, false);
    if (!UUID.test(routeId)) refuse("STEDI_TEST_ROUTE_ADMIN_INVALID_INPUT", 422);
    await assertDatabaseIdentity();
    return withOrgContext(
      input.db,
      { organizationId: target.organizationId, userId: operator.userId },
      async (tx) => {
        const [route] = await tx
          .select()
          .from(schema.m23StediTestPayerRoute)
          .where(
            and(
              eq(schema.m23StediTestPayerRoute.id, routeId),
              eq(schema.m23StediTestPayerRoute.organizationId, target.organizationId),
              eq(schema.m23StediTestPayerRoute.providerEntityId, target.providerEntityId),
            ),
          )
          .limit(1);
        return route ?? null;
      },
    );
  }

  async function recordOperatorOutcome(inputRecord: {
    readonly operator: StediTestRouteOperatorContext;
    readonly operation: "preflight" | "approve" | "disable" | "revoke";
    readonly outcome: "success" | "denied";
    readonly resourceId?: string;
    readonly reasonCode?: string;
  }): Promise<void> {
    const target = input.runtime?.target;
    try {
      await assertPlatformDatabaseIdentity(input.platformDb);
      await auditPlatformEvent(input.platformDb, {
        eventType: `m23.stedi_test_payer_route.${inputRecord.operation}`,
        resourceKind: "m23_stedi_test_payer_route",
        ...(inputRecord.resourceId && UUID.test(inputRecord.resourceId)
          ? { resourceId: inputRecord.resourceId }
          : {}),
        outcome: inputRecord.outcome,
        severity: inputRecord.outcome === "success" ? "info" : "warn",
        correlationId: `stedi-test-route:${inputRecord.operator.request.correlationId}`,
        retentionClass: "compliance",
        context: {
          decision: inputRecord.outcome,
          operation: inputRecord.operation,
          actorUserId: inputRecord.operator.userId,
          actorMembershipId: inputRecord.operator.membershipId,
          actorOrganizationId: inputRecord.operator.organizationId,
          ...(target
            ? {
                deploymentId: target.deploymentId,
                targetOrganizationId: target.organizationId,
                targetProviderEntityId: target.providerEntityId,
              }
            : {}),
          ...(inputRecord.reasonCode ? { reasonCode: inputRecord.reasonCode } : {}),
        },
      });
    } catch {
      refuse("STEDI_TEST_ROUTE_ADMIN_AUDIT_UNAVAILABLE", 503);
    }
  }

  async function audited<T>(
    operator: StediTestRouteOperatorContext,
    operation: "preflight" | "approve" | "disable" | "revoke",
    work: () => Promise<T>,
    resourceId?: string,
  ): Promise<T> {
    try {
      const result = await work();
      const resultId =
        result && typeof result === "object" && "route" in result
          ? (result as { readonly route?: { readonly id?: unknown } }).route?.id
          : result && typeof result === "object" && "id" in result
            ? (result as { readonly id?: unknown }).id
            : undefined;
      await recordOperatorOutcome({
        operator,
        operation,
        outcome: "success",
        resourceId: typeof resultId === "string" ? resultId : resourceId,
      });
      return result;
    } catch (error) {
      if (
        error instanceof ChartWardenError &&
        (error.code === "STEDI_TEST_ROUTE_ADMIN_AUDIT_UNAVAILABLE" ||
          error.code === "STEDI_TEST_ROUTE_ADMIN_DATABASE_MISMATCH")
      )
        throw error;
      await recordOperatorOutcome({
        operator,
        operation,
        outcome: "denied",
        resourceId,
        reasonCode:
          error instanceof ChartWardenError && /^[A-Z0-9_]{1,80}$/.test(error.code)
            ? error.code
            : "internal_error",
      });
      throw error;
    }
  }

  return {
    async preflight(operator) {
      return audited(operator, "preflight", async () => view(operator, await factsFor(operator)));
    },
    async approve(operator, request) {
      return audited(operator, "approve", async () => {
        const { target } = runtimeOf(operator, true);
        if (
          !APPROVAL_REFERENCE.test(request.approvalReference) ||
          !EXTERNAL_PAYER_ID.test(request.externalPayerId)
        ) {
          refuse("STEDI_TEST_ROUTE_ADMIN_INVALID_INPUT", 422);
        }
        const facts = await factsFor(operator, request.externalPayerId);
        if (facts.route && facts.route.status !== "approved") {
          refuse("STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT");
        }
        const routeId = facts.route?.id ?? randomUUID();
        const now = input.clock?.() ?? new Date();
        let result: unknown;
        try {
          result = await writeContext(operator, async (tx) =>
            tx.execute(sql`
            SELECT m23_approve_stedi_test_payer_route(
              ${routeId}::uuid, ${target.organizationId}::uuid, ${target.providerEntityId}::uuid,
              ${facts.payer.id}::uuid, ${facts.config.id}::uuid, ${facts.accountReference},
              ${STEDI_TEST_CREDENTIAL_REFERENCE}, ${facts.credentialFingerprint},
              ${facts.credentialFingerprintKeyId}, ${facts.config.version}, ${facts.payer.x12PayerId},
              ${request.externalPayerId}, ${facts.profile.submitterId}, ${facts.profile.receiverId},
              ${facts.profile.receiverApplicationCode}, ${facts.profile.version},
              ${facts.claim.serviceFrom}::date, ${facts.claim.serviceTo}::date,
              ${request.approvalReference}, ${operator.userId}::uuid, ${operator.membershipId}::uuid,
              ${operator.organizationId}::uuid,
              ${now.toISOString()}::timestamptz, ${operator.request.correlationId}
            ) AS id
          `),
          );
        } catch (error) {
          routeWriteFailure(error, "STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT");
        }
        const inserted = rowsOf<{ id: string }>(result)[0];
        if (!inserted?.id) refuse("STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT");
        const latest = await factsFor(operator);
        const output = view(operator, latest);
        if (!latest.route || latest.route.id !== inserted.id)
          refuse("STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT");
        return output;
      });
    },
    async disable(operator, request) {
      return audited(
        operator,
        "disable",
        async () => {
          runtimeOf(operator, true);
          if (!APPROVAL_REFERENCE.test(request.ticketRef) || request.expectedVersion < 1) {
            refuse("STEDI_TEST_ROUTE_ADMIN_INVALID_INPUT", 422);
          }
          const route = await readRoute(operator, request.routeId);
          if (!route || route.version !== request.expectedVersion || route.status !== "approved") {
            refuse("STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH", 409);
          }
          const now = input.clock?.() ?? new Date();
          let result: unknown;
          try {
            result = await writeContext(operator, async (tx) =>
              tx.execute(sql`
            SELECT m23_transition_stedi_test_payer_route(
              ${route.id}::uuid, ${route.organizationId}::uuid, ${request.expectedVersion},
              'disable', NULL, ${request.ticketRef}, ${operator.userId}::uuid, ${operator.membershipId}::uuid,
              ${operator.organizationId}::uuid,
              ${now.toISOString()}::timestamptz, ${operator.request.correlationId}
            ) AS version
          `),
            );
          } catch (error) {
            routeWriteFailure(error, "STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH");
          }
          const updated = rowsOf<{ version: number }>(result)[0];
          if (!updated) refuse("STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH");
          const after = await readRoute(operator, route.id);
          if (!after) refuse("STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT");
          return recordView(after);
        },
        request.routeId,
      );
    },
    async revoke(operator, request) {
      return audited(
        operator,
        "revoke",
        async () => {
          runtimeOf(operator, true);
          if (!APPROVAL_REFERENCE.test(request.ticketRef) || request.expectedVersion < 1) {
            refuse("STEDI_TEST_ROUTE_ADMIN_INVALID_INPUT", 422);
          }
          const route = await readRoute(operator, request.routeId);
          if (!route || route.version !== request.expectedVersion || route.status !== "approved") {
            refuse("STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH", 409);
          }
          const now = input.clock?.() ?? new Date();
          let result: unknown;
          try {
            result = await writeContext(operator, async (tx) =>
              tx.execute(sql`
            SELECT m23_transition_stedi_test_payer_route(
              ${route.id}::uuid, ${route.organizationId}::uuid, ${request.expectedVersion},
              'revoke', ${request.reasonCode}, ${request.ticketRef}, ${operator.userId}::uuid, ${operator.membershipId}::uuid,
              ${operator.organizationId}::uuid,
              ${now.toISOString()}::timestamptz, ${operator.request.correlationId}
            ) AS version
          `),
            );
          } catch (error) {
            routeWriteFailure(error, "STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH");
          }
          const updated = rowsOf<{ version: number }>(result)[0];
          if (!updated) refuse("STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH");
          const after = await readRoute(operator, route.id);
          if (!after) refuse("STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT");
          return recordView(after);
        },
        request.routeId,
      );
    },
  };
}
