import { createHash } from "node:crypto";
import { medicareReceiptDay } from "@chartwarden/billing";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError } from "@chartwarden/types";
import { and, eq, gte, isNull, lte, or } from "drizzle-orm";
import { credentialAccountReference } from "../credential-account-reference";
import type { ClearinghouseSecretCipher } from "../tenant-clearinghouse/secret-cipher";
import {
  STEDI_TEST_CREDENTIAL_REFERENCE,
  type StediTestStagingRuntime,
  type StediTestStagingTarget,
} from "./stedi-test-staging-runtime";

export interface StediTestPayerRouteProof {
  readonly vendor: "stedi";
  readonly mode: "test";
  readonly accountReference: string;
  readonly credentialReference: typeof STEDI_TEST_CREDENTIAL_REFERENCE;
  readonly credentialFingerprint: string;
  readonly routeFingerprint: string;
  /** The Stedi-specific payer identifier used in the 837I. */
  readonly payerId: string;
  readonly canonicalPayerId: string;
  readonly submitterId: string;
  readonly receiverId: string;
  readonly receiverApplicationCode: string;
  readonly routeRecordId: string;
  readonly clearinghouseConfigId: string;
}

export interface StediTestPayerRouteResolver {
  resolve(input: { readonly target: StediTestStagingTarget }): Promise<StediTestPayerRouteProof>;
}

type CoverageFactsPort = (input: {
  readonly organizationId: string;
  readonly patientId: string;
  readonly patientPayerId: string;
}) => Promise<{
  readonly payerId: string;
  readonly coverageKind: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
} | null>;

export type ActivePayerPort = (
  tx: DbClient,
  payerId: string,
) => Promise<{
  readonly id: string;
  readonly x12PayerId: string | null;
  readonly updatedAt: Date;
} | null>;

export type StediTestRouteRefusalCode =
  | "STEDI_TEST_ROUTE_STAGING_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_TARGET_MISMATCH"
  | "STEDI_TEST_ROUTE_CLAIM_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_COVERAGE_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_PAYER_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_ACCOUNT_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_CREDENTIAL_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_NOT_CONFIGURED"
  | "STEDI_TEST_ROUTE_AMBIGUOUS"
  | "STEDI_TEST_ROUTE_DISABLED"
  | "STEDI_TEST_ROUTE_ACCOUNT_MISMATCH"
  | "STEDI_TEST_ROUTE_EDI_PROFILE_UNAVAILABLE"
  | "STEDI_TEST_ROUTE_EDI_PROFILE_MISMATCH"
  | "STEDI_TEST_ROUTE_FINGERPRINT_STALE";

const refuse = (code: StediTestRouteRefusalCode, status = 422): never => {
  throw new ChartWardenError(
    code,
    "The approved Stedi Test payer route could not be verified",
    status,
  );
};

const sameTarget = (left: StediTestStagingTarget, right: StediTestStagingTarget): boolean =>
  left.deploymentId === right.deploymentId &&
  left.organizationId === right.organizationId &&
  left.providerEntityId === right.providerEntityId &&
  left.claimId === right.claimId &&
  left.patientId === right.patientId &&
  left.admissionId === right.admissionId &&
  left.operatorUserId === right.operatorUserId &&
  left.electionEffectiveDate === right.electionEffectiveDate &&
  left.fixtureId === right.fixtureId &&
  left.accountReference === right.accountReference &&
  left.credentialReference === right.credentialReference &&
  left.credentialFingerprint === right.credentialFingerprint &&
  left.routeFingerprint === right.routeFingerprint &&
  left.maximumClaimSubmissions === right.maximumClaimSubmissions;

/** Stable, versioned digest of the authoritative route facts used by preview, bootstrap and later submission checks. */
export function stediTestPayerRouteFingerprint(input: {
  readonly route: Pick<
    schema.M23StediTestPayerRoute,
    | "id"
    | "version"
    | "updatedAt"
    | "organizationId"
    | "providerEntityId"
    | "payerId"
    | "clearinghouseConfigId"
    | "accountReference"
    | "credentialReference"
    | "credentialFingerprint"
    | "credentialFingerprintKeyId"
    | "clearinghouseConfigVersion"
    | "canonicalX12PayerId"
    | "externalPayerId"
    | "submitterId"
    | "receiverId"
    | "receiverApplicationCode"
    | "ediProfileVersion"
    | "effectiveFrom"
    | "effectiveTo"
    | "approvalSource"
    | "approvalReference"
    | "approvedAt"
  >;
  readonly claim: {
    readonly id: string;
    readonly patientId: string;
    readonly patientPayerId: string;
    readonly serviceFrom: string;
    readonly serviceTo: string;
  };
  readonly payerUpdatedAt: Date;
  readonly ediProfile: {
    readonly id: string;
    readonly version: number;
    readonly submitterName: string;
    readonly submitterId: string;
    readonly submitterContactName: string;
    readonly submitterContactPhone: string;
    readonly receiverName: string;
    readonly receiverId: string;
    readonly receiverApplicationCode: string;
  };
  readonly config: {
    readonly id: string;
    readonly version: number;
    readonly status: string;
    readonly verificationKind: string | null;
    readonly verifiedAt: Date | null;
    readonly credentialFingerprint: string | null;
    readonly credentialFingerprintKeyId: string | null;
    readonly baaExpiresOn: string | null;
    readonly baaRevokedAt: Date | null;
  };
}): string {
  const route = input.route;
  const canonical = {
    schema: "m23-stedi-test-payer-route-v2",
    route: {
      id: route.id,
      version: route.version,
      updatedAt: route.updatedAt.toISOString(),
      organizationId: route.organizationId,
      providerEntityId: route.providerEntityId,
      payerId: route.payerId,
      clearinghouseConfigId: route.clearinghouseConfigId,
      accountReference: route.accountReference,
      credentialReference: route.credentialReference,
      credentialFingerprint: route.credentialFingerprint,
      credentialFingerprintKeyId: route.credentialFingerprintKeyId,
      clearinghouseConfigVersion: route.clearinghouseConfigVersion,
      canonicalX12PayerId: route.canonicalX12PayerId,
      externalPayerId: route.externalPayerId,
      submitterId: route.submitterId,
      receiverId: route.receiverId,
      receiverApplicationCode: route.receiverApplicationCode,
      ediProfileVersion: route.ediProfileVersion,
      effectiveFrom: route.effectiveFrom,
      effectiveTo: route.effectiveTo,
      approvalSource: route.approvalSource,
      approvalReference: route.approvalReference,
      approvedAt: route.approvedAt.toISOString(),
    },
    claim: {
      id: input.claim.id,
      patientId: input.claim.patientId,
      patientPayerId: input.claim.patientPayerId,
      serviceFrom: input.claim.serviceFrom,
      serviceTo: input.claim.serviceTo,
    },
    payerUpdatedAt: input.payerUpdatedAt.toISOString(),
    ediProfile: {
      id: input.ediProfile.id,
      version: input.ediProfile.version,
      submitterName: input.ediProfile.submitterName,
      submitterId: input.ediProfile.submitterId,
      submitterContactName: input.ediProfile.submitterContactName,
      submitterContactPhone: input.ediProfile.submitterContactPhone,
      receiverName: input.ediProfile.receiverName,
      receiverId: input.ediProfile.receiverId,
      receiverApplicationCode: input.ediProfile.receiverApplicationCode,
    },
    config: {
      id: input.config.id,
      version: input.config.version,
      status: input.config.status,
      verificationKind: input.config.verificationKind,
      verifiedAt: input.config.verifiedAt?.toISOString() ?? null,
      credentialFingerprint: input.config.credentialFingerprint,
      credentialFingerprintKeyId: input.config.credentialFingerprintKeyId,
      baaExpiresOn: input.config.baaExpiresOn,
      baaRevokedAt: input.config.baaRevokedAt?.toISOString() ?? null,
    },
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Resolve the one server-pinned staging claim against RLS-scoped M23 config, route and EDI rows.
 * The credential is opened only in process to check the existing HMAC and SHA-256 identity contracts; it is never returned.
 */
export function buildDrizzleStediTestPayerRouteResolver(input: {
  readonly db: DbClient;
  readonly runtime: StediTestStagingRuntime | null;
  readonly cipher: ClearinghouseSecretCipher;
  readonly coveragePayerFacts: CoverageFactsPort;
  readonly activeMedicarePayerById: ActivePayerPort;
  readonly clock?: () => Date;
}): StediTestPayerRouteResolver {
  return {
    async resolve(request) {
      const runtime = input.runtime;
      const pinned = runtime?.target;
      if (runtime?.deployment !== "staging" || !pinned || runtime.dispatchEnabled) {
        return refuse("STEDI_TEST_ROUTE_STAGING_UNAVAILABLE", 503);
      }
      if (!sameTarget(request.target, pinned))
        return refuse("STEDI_TEST_ROUTE_TARGET_MISMATCH", 409);

      const now = input.clock?.() ?? new Date();
      if (!Number.isFinite(now.valueOf()))
        return refuse("STEDI_TEST_ROUTE_STAGING_UNAVAILABLE", 503);

      return withOrgContext(
        input.db,
        { organizationId: pinned.organizationId, userId: pinned.operatorUserId },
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
                eq(schema.claim.id, pinned.claimId),
                eq(schema.claim.organizationId, pinned.organizationId),
                eq(schema.claim.providerEntityId, pinned.providerEntityId),
                eq(schema.claim.patientId, pinned.patientId),
                eq(schema.claim.admissionId, pinned.admissionId),
              ),
            )
            .limit(1);
          if (!claim) return refuse("STEDI_TEST_ROUTE_CLAIM_UNAVAILABLE");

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
            return refuse("STEDI_TEST_ROUTE_COVERAGE_UNAVAILABLE");
          }
          const payer = await input.activeMedicarePayerById(tx as DbClient, coverage.payerId);
          if (!payer?.x12PayerId) return refuse("STEDI_TEST_ROUTE_PAYER_UNAVAILABLE");

          const [config] = await tx
            .select({
              id: schema.tenantClearinghouseConfig.id,
              organizationId: schema.tenantClearinghouseConfig.organizationId,
              vendor: schema.tenantClearinghouseConfig.vendor,
              mode: schema.tenantClearinghouseConfig.mode,
              status: schema.tenantClearinghouseConfig.status,
              secretCipher: schema.tenantClearinghouseConfig.secretCipher,
              credentialFingerprint: schema.tenantClearinghouseConfig.credentialFingerprint,
              credentialFingerprintKeyId:
                schema.tenantClearinghouseConfig.credentialFingerprintKeyId,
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
            .where(eq(schema.tenantClearinghouseConfig.organizationId, pinned.organizationId))
            .limit(1);
          if (
            config?.vendor !== "stedi" ||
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
            return refuse("STEDI_TEST_ROUTE_ACCOUNT_UNAVAILABLE");
          }
          if (
            config.credentialFingerprint !== pinned.credentialFingerprint ||
            pinned.credentialReference !== STEDI_TEST_CREDENTIAL_REFERENCE
          ) {
            return refuse("STEDI_TEST_ROUTE_CREDENTIAL_UNAVAILABLE");
          }
          let credential: string;
          try {
            credential = await input.cipher.decrypt(
              pinned.organizationId,
              { vendor: "stedi", mode: "test", rowId: config.id },
              config.secretCipher,
            );
          } catch {
            return refuse("STEDI_TEST_ROUTE_CREDENTIAL_UNAVAILABLE", 503);
          }
          const accountReference = credentialAccountReference("stedi", credential);
          const hmacBinding = input.cipher
            .fingerprints("stedi", credential)
            .some(
              (candidate) =>
                candidate.keyId === config.credentialFingerprintKeyId &&
                candidate.fingerprint === config.credentialFingerprint,
            );
          credential = "";
          if (accountReference !== pinned.accountReference || !hmacBinding) {
            return refuse("STEDI_TEST_ROUTE_CREDENTIAL_UNAVAILABLE");
          }

          const routes = await tx
            .select()
            .from(schema.m23StediTestPayerRoute)
            .where(
              and(
                eq(schema.m23StediTestPayerRoute.organizationId, pinned.organizationId),
                eq(schema.m23StediTestPayerRoute.providerEntityId, pinned.providerEntityId),
                eq(schema.m23StediTestPayerRoute.payerId, payer.id),
                lte(schema.m23StediTestPayerRoute.effectiveFrom, claim.serviceFrom),
                or(
                  isNull(schema.m23StediTestPayerRoute.effectiveTo),
                  gte(schema.m23StediTestPayerRoute.effectiveTo, claim.serviceTo),
                ),
              ),
            )
            .limit(2);
          if (routes.length === 0) return refuse("STEDI_TEST_ROUTE_NOT_CONFIGURED");
          if (routes.length !== 1 || !routes[0]) return refuse("STEDI_TEST_ROUTE_AMBIGUOUS", 409);
          const route = routes[0];
          if (route.status !== "approved") return refuse("STEDI_TEST_ROUTE_DISABLED", 409);
          if (
            route.clearinghouseConfigId !== config.id ||
            route.accountReference !== accountReference ||
            route.credentialReference !== pinned.credentialReference ||
            route.credentialFingerprint !== config.credentialFingerprint ||
            route.credentialFingerprintKeyId !== config.credentialFingerprintKeyId ||
            route.clearinghouseConfigVersion !== config.version ||
            route.canonicalX12PayerId !== payer.x12PayerId
          ) {
            return refuse("STEDI_TEST_ROUTE_ACCOUNT_MISMATCH", 409);
          }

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
                eq(schema.billingEdiProfile.organizationId, pinned.organizationId),
                eq(schema.billingEdiProfile.providerEntityId, pinned.providerEntityId),
                eq(schema.billingEdiProfile.routeKey, "stedi"),
              ),
            )
            .limit(1);
          if (!profile) return refuse("STEDI_TEST_ROUTE_EDI_PROFILE_UNAVAILABLE");
          if (
            profile.version !== route.ediProfileVersion ||
            profile.submitterId !== route.submitterId ||
            profile.receiverId !== route.receiverId ||
            profile.receiverApplicationCode !== route.receiverApplicationCode
          ) {
            return refuse("STEDI_TEST_ROUTE_EDI_PROFILE_MISMATCH", 409);
          }

          const routeFingerprint = stediTestPayerRouteFingerprint({
            route,
            claim,
            payerUpdatedAt: payer.updatedAt,
            ediProfile: profile,
            config,
          });
          if (routeFingerprint !== pinned.routeFingerprint) {
            return refuse("STEDI_TEST_ROUTE_FINGERPRINT_STALE", 409);
          }
          return {
            vendor: "stedi",
            mode: "test",
            accountReference,
            credentialReference: STEDI_TEST_CREDENTIAL_REFERENCE,
            credentialFingerprint: config.credentialFingerprint,
            routeFingerprint,
            payerId: route.externalPayerId,
            canonicalPayerId: payer.id,
            submitterId: profile.submitterId,
            receiverId: profile.receiverId,
            receiverApplicationCode: profile.receiverApplicationCode,
            routeRecordId: route.id,
            clearinghouseConfigId: config.id,
          };
        },
      );
    },
  };
}
