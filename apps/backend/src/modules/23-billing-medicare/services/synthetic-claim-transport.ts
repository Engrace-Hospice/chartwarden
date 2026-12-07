import { createHash } from "node:crypto";
import {
  deriveControlNumber,
  generateExternalPatientControlNumber,
  repositories,
} from "@chartwarden/billing";
import type { DbClient } from "@chartwarden/db";
import * as schema from "@chartwarden/db/schema";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError } from "@chartwarden/types";
import { and, eq } from "drizzle-orm";
import type { M23WriteActor } from "../routes/actor";
import type { JobEnqueuePort } from "../routes/write-service";

const ORG_SLUG = "claimmd-test-hospice";
const ACCOUNT_REFERENCE = "claimmd-test-main";
const ACCOUNT_NUMBER = "34652";
const PAYER_ROUTE = "02001";
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Env = Readonly<Record<string, string | undefined>>;

/** This switch is never part of the ordinary submission route or a queue payload. */
export function syntheticFakeTransportRuntimeAllowed(env: Env, role: "api" | "worker"): boolean {
  try {
    const url = new URL(env.DATABASE_URL ?? "");
    const privateDbHost =
      (url.hostname === "postgres" && (url.port === "" || url.port === "5432")) ||
      ((url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === "55440");
    return (
      env.SYNTHETIC_BILCH1T_FAKE_TRANSPORT === "1" &&
      env.NODE_ENV === "development" &&
      env.PROCESS_ROLE === role &&
      privateDbHost &&
      url.username === "chartwarden_app" &&
      url.pathname === "/bilch1t" &&
      env.SYNTHETIC_BILLING_TEST_ORG_ID !== undefined &&
      env.SYNTHETIC_BILCH1T_CLAIM_ID !== undefined &&
      env.SYNTHETIC_BILCH1T_PROVIDER_ID !== undefined &&
      UUID.test(env.SYNTHETIC_BILLING_TEST_ORG_ID) &&
      UUID.test(env.SYNTHETIC_BILLING_TEST_USER_ID ?? "") &&
      UUID.test(env.SYNTHETIC_BILCH1T_CLAIM_ID) &&
      UUID.test(env.SYNTHETIC_BILCH1T_PROVIDER_ID) &&
      env.CLAIMMD_ACCOUNT_USAGE === "test" &&
      env.CLAIMMD_ACCOUNT_REFERENCE === ACCOUNT_REFERENCE &&
      HEX_SHA256.test(env.SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT ?? "") &&
      // The simulation worker has no vendor credential at all; it cannot fall back to the live adapter.
      (role !== "worker" || (!env.CLAIMMD_API_KEY && !env.CLAIMMD_ACCOUNT_KEY))
    );
  } catch {
    return false;
  }
}

export interface SyntheticRenderRequest {
  readonly organizationId: string;
  readonly claimId: string;
  readonly submissionId: string;
  readonly claimControlNumber: string;
  readonly externalPatientControlNumber: string;
  readonly renderedAt: Date;
  readonly interchangeControlNumber: number;
  readonly tob: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly totalChargeCents: number;
  readonly diagnosisSnapshot: unknown;
}

export interface SyntheticClaimRenderer {
  render(request: SyntheticRenderRequest): Promise<string>;
}

export const syntheticArtifactDigest = (x12: string): string =>
  createHash("sha256").update(x12, "utf8").digest("hex");

/** Deterministic, in-process fake. It has no fetch/client/credential dependency by design. */
export function invokeSyntheticClaimMdFakeUpload(input: {
  readonly accountReference: string;
  readonly accountNumber: string;
  readonly usage: string;
  readonly payerRoute: string;
  readonly submissionId: string;
  readonly artifactSha256: string;
  readonly x12: string;
}): { readonly accepted: true; readonly responseId: string } {
  const segments = input.x12
    .split("~")
    .filter(Boolean)
    .map((segment) => segment.split("*"));
  const isa = segments[0];
  const one = (tag: string) => segments.filter((segment) => segment[0] === tag);
  const gs = one("GS")[0];
  const st = one("ST")[0];
  const se = one("SE")[0];
  const ge = one("GE")[0];
  const iea = one("IEA")[0];
  if (
    input.accountReference !== ACCOUNT_REFERENCE ||
    input.accountNumber !== ACCOUNT_NUMBER ||
    input.usage !== "test" ||
    input.payerRoute !== PAYER_ROUTE ||
    !HEX_SHA256.test(input.artifactSha256) ||
    syntheticArtifactDigest(input.x12) !== input.artifactSha256 ||
    !isa ||
    isa[0] !== "ISA" ||
    isa[6]?.trim() !== ACCOUNT_NUMBER ||
    isa[8]?.trim() !== "CLAIMMD" ||
    isa[15] !== "T" ||
    !gs ||
    gs[0] !== "GS" ||
    gs[1] !== "HC" ||
    gs[2] !== ACCOUNT_NUMBER ||
    gs[3] !== "CLAIMMD" ||
    !st ||
    st[0] !== "ST" ||
    st[1] !== "837" ||
    !se ||
    se[0] !== "SE" ||
    se[2] !== st[2] ||
    !ge ||
    ge[0] !== "GE" ||
    ge[2] !== gs[6] ||
    !iea ||
    iea[0] !== "IEA" ||
    iea[2] !== isa[13] ||
    one("ISA").length !== 1 ||
    one("GS").length !== 1 ||
    one("ST").length !== 1 ||
    one("SE").length !== 1 ||
    one("GE").length !== 1 ||
    one("IEA").length !== 1
  ) {
    throw new Error("synthetic Claim.MD fake refused an unbound or invalid test artifact");
  }
  return {
    accepted: true,
    responseId: `synthetic:${createHash("sha256").update(input.submissionId).digest("hex").slice(0, 24)}`,
  };
}

/** Operator-only internal service. No public route or caller-supplied 837I file is accepted. */
export async function authorizeSyntheticClaimSimulation(input: {
  readonly db: DbClient;
  readonly jobs: JobEnqueuePort;
  readonly renderer: SyntheticClaimRenderer;
  readonly actor: M23WriteActor;
  readonly claimId: string;
  readonly env: Env;
  readonly now?: Date;
}): Promise<{
  authorizationId: string;
  submissionId: string;
  jobId: string;
  artifactSha256: string;
}> {
  const { db, jobs, renderer, actor, claimId, env } = input;
  if (
    !syntheticFakeTransportRuntimeAllowed(env, "api") ||
    actor.organizationId !== env.SYNTHETIC_BILLING_TEST_ORG_ID ||
    actor.userId !== env.SYNTHETIC_BILLING_TEST_USER_ID ||
    claimId !== env.SYNTHETIC_BILCH1T_CLAIM_ID ||
    actor.actorKind !== "user" ||
    !actor.stepUpRecent ||
    !actor.roles.includes("org_admin")
  ) {
    throw new ChartWardenError(
      "SYNTHETIC_TRANSPORT_REFUSED",
      "synthetic test transport is unavailable",
      403,
    );
  }
  const now = input.now ?? new Date();
  const routeFingerprint = env.SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT as string;
  return withOrgContext(
    db,
    { organizationId: actor.organizationId, userId: actor.userId },
    async (tx) => {
      const [identity] = await tx
        .select({
          slug: schema.organizations.slug,
          orgStatus: schema.organizations.status,
          tenantStatus: schema.tenantAccount.status,
          activatedAt: schema.tenantAccount.activatedAt,
        })
        .from(schema.organizations)
        .innerJoin(
          schema.tenantAccount,
          eq(schema.tenantAccount.organizationId, schema.organizations.id),
        )
        .where(eq(schema.organizations.id, actor.organizationId))
        .limit(1);
      const [member] = await tx
        .select({ id: schema.memberships.id })
        .from(schema.memberships)
        .where(
          and(
            eq(schema.memberships.id, actor.membershipId),
            eq(schema.memberships.userId, actor.userId),
            eq(schema.memberships.organizationId, actor.organizationId),
            eq(schema.memberships.status, "active"),
          ),
        )
        .limit(1);
      const [claim] = await tx
        .select()
        .from(schema.claim)
        .where(
          and(eq(schema.claim.id, claimId), eq(schema.claim.organizationId, actor.organizationId)),
        )
        .limit(1);
      if (
        !identity ||
        identity.slug !== ORG_SLUG ||
        identity.orgStatus !== "created" ||
        identity.tenantStatus !== "onboarding" ||
        identity.activatedAt !== null ||
        !member ||
        !claim ||
        claim.providerEntityId !== env.SYNTHETIC_BILCH1T_PROVIDER_ID ||
        !["VALIDATING", "READY"].includes(claim.state)
      ) {
        throw new ChartWardenError(
          "SYNTHETIC_TRANSPORT_REFUSED",
          "synthetic test claim is unavailable",
          403,
        );
      }
      const existing = await new repositories.ClaimSubmissionRepository(
        tx as never,
      ).findLatestForClaim(claim.id);
      if (existing)
        throw new ChartWardenError(
          "SYNTHETIC_TRANSPORT_DUPLICATE",
          "claim already has a submission attempt",
          409,
        );
      const [provider] = await tx
        .select({ ccn: schema.providerEntities.ccn })
        .from(schema.providerEntities)
        .where(
          and(
            eq(schema.providerEntities.id, claim.providerEntityId),
            eq(schema.providerEntities.organizationId, actor.organizationId),
          ),
        )
        .limit(1);
      if (!provider)
        throw new ChartWardenError("SYNTHETIC_TRANSPORT_REFUSED", "provider is unavailable", 403);
      const attemptIndex = 0;
      const claimControlNumber = deriveControlNumber({
        ccn: provider.ccn,
        serviceFrom: claim.serviceFrom,
        claimId: claim.id,
        attemptIndex,
      });
      const submission = await new repositories.ClaimSubmissionRepository(tx as never).append({
        organizationId: actor.organizationId,
        providerEntityId: claim.providerEntityId,
        kind: "claim_837i",
        claimId: claim.id,
        claimControlNumber,
        externalPatientControlNumber: generateExternalPatientControlNumber(),
        attemptIndex,
        clearinghouseVendor: "claimmd",
        clearinghouseAccountReference: ACCOUNT_REFERENCE,
        clearinghouseMode: "test",
        expectedRouteFingerprint: routeFingerprint,
        outcome: "queued",
      });
      const renderedAt = now;
      const interchangeControlNumber = 1;
      const x12 = await renderer.render({
        organizationId: actor.organizationId,
        claimId: claim.id,
        submissionId: submission.id,
        claimControlNumber,
        externalPatientControlNumber: submission.externalPatientControlNumber as string,
        renderedAt,
        interchangeControlNumber,
        tob: claim.tob,
        serviceFrom: claim.serviceFrom,
        serviceTo: claim.serviceTo,
        totalChargeCents: claim.totalChargeCents,
        diagnosisSnapshot: claim.diagnosisSnapshot,
      });
      const artifactSha256 = syntheticArtifactDigest(x12);
      const artifactReference = `synthetic-render:${submission.id}:${artifactSha256}`;
      const [authorization] = await tx
        .insert(schema.syntheticClaimTransportAuthorization)
        .values({
          organizationId: actor.organizationId,
          providerEntityId: claim.providerEntityId,
          claimId: claim.id,
          claimVersion: claim.version,
          submissionId: submission.id,
          operatorMembershipId: actor.membershipId,
          accountReference: ACCOUNT_REFERENCE,
          accountNumber: ACCOUNT_NUMBER,
          accountUsage: "test",
          payerRoute: PAYER_ROUTE,
          routeFingerprint,
          artifactReference,
          artifactSha256,
          renderedAt,
          interchangeControlNumber,
          validUntil: new Date(now.getTime() + 60 * 60 * 1000),
        })
        .returning({ id: schema.syntheticClaimTransportAuthorization.id });
      if (!authorization) throw new Error("synthetic transport authorization was not persisted");
      const { jobId } = await jobs.enqueue(
        "claim.submit",
        `${actor.organizationId}:${claim.id}:0`,
        {
          organizationId: actor.organizationId,
          claimId: claim.id,
          submissionId: submission.id,
          claimControlNumber,
          externalPatientControlNumber: submission.externalPatientControlNumber,
          attemptIndex,
          expectedRouteFingerprint: routeFingerprint,
          syntheticAuthorizationId: authorization.id,
        },
      );
      return {
        authorizationId: authorization.id,
        submissionId: submission.id,
        jobId,
        artifactSha256,
      };
    },
  );
}

export async function revokeSyntheticClaimSimulation(input: {
  readonly db: DbClient;
  readonly actor: M23WriteActor;
  readonly authorizationId: string;
  readonly env: Env;
  readonly now?: Date;
}): Promise<boolean> {
  const { db, actor, authorizationId, env } = input;
  if (
    !syntheticFakeTransportRuntimeAllowed(env, "api") ||
    actor.organizationId !== env.SYNTHETIC_BILLING_TEST_ORG_ID ||
    actor.userId !== env.SYNTHETIC_BILLING_TEST_USER_ID ||
    actor.actorKind !== "user" ||
    !actor.stepUpRecent ||
    !actor.roles.includes("org_admin")
  ) {
    throw new ChartWardenError(
      "SYNTHETIC_TRANSPORT_REFUSED",
      "synthetic test transport is unavailable",
      403,
    );
  }
  return withOrgContext(
    db,
    { organizationId: actor.organizationId, userId: actor.userId },
    async (tx) => {
      const [row] = await tx
        .update(schema.syntheticClaimTransportAuthorization)
        .set({ revokedAt: input.now ?? new Date() })
        .where(
          and(
            eq(schema.syntheticClaimTransportAuthorization.id, authorizationId),
            eq(schema.syntheticClaimTransportAuthorization.organizationId, actor.organizationId),
          ),
        )
        .returning({ id: schema.syntheticClaimTransportAuthorization.id });
      return Boolean(row);
    },
  );
}
