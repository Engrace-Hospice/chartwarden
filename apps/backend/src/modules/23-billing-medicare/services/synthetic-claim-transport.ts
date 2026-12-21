import { createHash, randomUUID } from "node:crypto";
import {
  deriveControlNumber,
  generateExternalPatientControlNumber,
  repositories,
} from "@chartwarden/billing";
import type { DbClient } from "@chartwarden/db";
import * as schema from "@chartwarden/db/schema";
import { TenantAccountRepository } from "@chartwarden/saas-tenant-platform";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError } from "@chartwarden/types";
import {
  type ClaimMdRequestCounter,
  StediTransport,
  type SubmissionAttemptStore,
  createClaimMdTransportFromEnv,
} from "@chartwarden/x12-837-client";
import { and, eq, gte, isNull, lte, or } from "drizzle-orm";
import { readProviderIdentityOnTx } from "../../../bootstrap/provider-entity-resolver";
import { m23JobId } from "../jobs/queues";
import type { M23WriteActor } from "../routes/actor";
import type { JobEnqueuePort } from "../routes/write-service";
import { buildClaim837iPersistencePort, loadAndRender837i } from "./claim-837i-loader";
import type { Claim837iSubmitDeps } from "./claim-837i-submit";
import { readStediClaimReadiness } from "./stedi-claim-readiness";
import type { createStediTestSubmissionArtifactStore } from "./stedi-test-submission-artifact";

const ORG_SLUG = "claimmd-test-hospice";
const ACCOUNT_REFERENCE = "claimmd-test-main";
const ACCOUNT_NUMBER = "34652";
const PAYER_ROUTE = "02001";
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TEST_ACCOUNT_KEY_ENV = "SYNTHETIC_BILCH1T_CLAIMMD_TEST_ACCOUNT_KEY";
export const STEDI_TEST_RAW_ENDPOINT =
  "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission";
const STEDI_TEST_ACCOUNT_REFERENCE = "engrace-hospice-test";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * In-process capability for the task-owned disposable Stedi integration harness. The test fixture creates
 * this only after it has verified the live PostgreSQL role/database and Redis run identity. Ordinary API
 * and worker bootstrap never receives one. This is deliberately not serializable and is not accepted from
 * an environment variable, request, or BullMQ payload.
 */
export interface IsolatedStediTestRuntimeBinding {
  readonly database: {
    readonly host: string;
    readonly port: string;
    readonly database: string;
    readonly role: "chartwarden_app";
  };
  readonly redis: {
    readonly host: string;
    readonly port: string;
    readonly database: number;
    readonly runId: string;
  };
  readonly organizationId: string;
  readonly userId: string;
  readonly providerEntityId: string;
  readonly claimId: string;
  readonly routeFingerprint: string;
  readonly interceptedFetch: typeof fetch;
}

function matchesIsolatedStediTestRuntime(
  env: Env,
  role: "api" | "worker",
  binding: IsolatedStediTestRuntimeBinding,
): boolean {
  try {
    const database = new URL(env.DATABASE_URL ?? "");
    const redis = new URL(env.REDIS_URL ?? "");
    return (
      env.SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT === "1" &&
      env.NODE_ENV === "test" &&
      env.PROCESS_ROLE === role &&
      database.hostname === binding.database.host &&
      database.port === binding.database.port &&
      database.pathname === `/${binding.database.database}` &&
      database.username === binding.database.role &&
      redis.hostname === binding.redis.host &&
      redis.port === String(binding.redis.port) &&
      redis.pathname === `/${binding.redis.database}` &&
      env.CLEARINGHOUSE_VENDOR !== "stedi" &&
      !env.STEDI_API_KEY &&
      env.STEDI_TEST_KEY_IS_TEST === "yes" &&
      env.STEDI_TEST_ACCOUNT_REFERENCE === STEDI_TEST_ACCOUNT_REFERENCE &&
      /^fixture:[a-zA-Z0-9_-]{1,80}$/.test(env.STEDI_TEST_CREDENTIAL_REF ?? "") &&
      /^fixture:[a-zA-Z0-9_-]{1,80}$/.test(env.STEDI_TEST_ROUTE_APPROVAL_REF ?? "") &&
      /^[A-Z0-9]{1,15}$/.test(env.STEDI_TEST_SUBMITTER_ID ?? "") &&
      /^[A-Z0-9-]{1,30}$/.test(env.STEDI_TEST_PAYER_ID ?? "") &&
      env.SYNTHETIC_BILLING_TEST_ORG_ID === binding.organizationId &&
      env.SYNTHETIC_BILLING_TEST_USER_ID === binding.userId &&
      env.SYNTHETIC_BILCH2R1_PROVIDER_ID === binding.providerEntityId &&
      env.SYNTHETIC_BILCH2R1_CLAIM_ID === binding.claimId &&
      env.SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT === binding.routeFingerprint &&
      UUID.test(binding.organizationId) &&
      UUID.test(binding.userId) &&
      UUID.test(binding.providerEntityId) &&
      UUID.test(binding.claimId) &&
      HEX_SHA256.test(binding.routeFingerprint) &&
      /^[0-9a-f]{40}$/i.test(binding.redis.runId) &&
      (role !== "worker" ||
        (Boolean(env.STEDI_TEST_API_KEY?.startsWith("fixture:")) &&
          !env.STEDI_API_KEY &&
          binding.interceptedFetch !== globalThis.fetch))
    );
  } catch {
    return false;
  }
}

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

/** A separate, explicitly fixture-bound capability; production credentials cannot enter this lane. */
export function syntheticClaimMdTestRuntimeAllowed(env: Env, role: "api" | "worker"): boolean {
  return (
    syntheticFakeTransportRuntimeAllowed({ ...env, SYNTHETIC_BILCH1T_FAKE_TRANSPORT: "1" }, role) &&
    env.SYNTHETIC_BILCH1T_CLAIMMD_TEST_TRANSPORT === "1" &&
    /^fixture:[a-zA-Z0-9_-]{1,80}$/.test(env.SYNTHETIC_BILCH1T_CREDENTIAL_REF ?? "") &&
    /^fixture:[a-zA-Z0-9_-]{1,80}$/.test(env.SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF ?? "") &&
    !env.CLAIMMD_API_KEY &&
    !env.CLAIMMD_ACCOUNT_KEY
  );
}

/** Separate local database, role and credential; a platform Stedi key is never a fallback. */
export function syntheticStediTestRuntimeAllowed(
  env: Env,
  role: "api" | "worker",
  isolatedBinding?: IsolatedStediTestRuntimeBinding,
): boolean {
  if (isolatedBinding) return matchesIsolatedStediTestRuntime(env, role, isolatedBinding);
  try {
    const url = new URL(env.DATABASE_URL ?? "");
    const queue = new URL(env.REDIS_URL ?? "");
    return (
      env.SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT === "1" &&
      env.NODE_ENV === "development" &&
      env.PROCESS_ROLE === role &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      url.port === "55441" &&
      url.username === "chartwarden_app" &&
      url.pathname === "/bilch2r1" &&
      (queue.hostname === "127.0.0.1" || queue.hostname === "localhost") &&
      queue.port === "55442" &&
      queue.pathname === "/2" &&
      env.CLEARINGHOUSE_VENDOR !== "stedi" &&
      !env.STEDI_API_KEY &&
      env.STEDI_TEST_KEY_IS_TEST === "yes" &&
      env.STEDI_TEST_ACCOUNT_REFERENCE === STEDI_TEST_ACCOUNT_REFERENCE &&
      /^fixture:[a-zA-Z0-9_-]{1,80}$/.test(env.STEDI_TEST_CREDENTIAL_REF ?? "") &&
      /^fixture:[a-zA-Z0-9_-]{1,80}$/.test(env.STEDI_TEST_ROUTE_APPROVAL_REF ?? "") &&
      /^[A-Z0-9]{1,15}$/.test(env.STEDI_TEST_SUBMITTER_ID ?? "") &&
      /^[A-Z0-9-]{1,30}$/.test(env.STEDI_TEST_PAYER_ID ?? "") &&
      HEX_SHA256.test(env.SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT ?? "") &&
      UUID.test(env.SYNTHETIC_BILLING_TEST_ORG_ID ?? "") &&
      UUID.test(env.SYNTHETIC_BILLING_TEST_USER_ID ?? "") &&
      UUID.test(env.SYNTHETIC_BILCH2R1_PROVIDER_ID ?? "") &&
      UUID.test(env.SYNTHETIC_BILCH2R1_CLAIM_ID ?? "") &&
      (role !== "worker" || Boolean(env.STEDI_TEST_API_KEY?.trim()))
    );
  } catch {
    return false;
  }
}

/** The application never passes a live fetch by default; private tests may inject one interceptor. */
export function buildSyntheticStediTestTransport(
  env: Env,
  attempts: SubmissionAttemptStore,
  options: {
    readonly fetch?: typeof fetch;
    readonly isolatedBinding?: IsolatedStediTestRuntimeBinding;
    readonly onTestClaimResponse?: ConstructorParameters<
      typeof StediTransport
    >[0]["onTestClaimResponse"];
  } = {},
): { readonly credentialReference: string; readonly transport: StediTransport } | undefined {
  if (env.SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT !== "1") return undefined;
  if (!syntheticStediTestRuntimeAllowed(env, "worker", options.isolatedBinding))
    throw new Error("isolated Stedi Test runtime configuration is refused");
  if (
    options.isolatedBinding &&
    (!options.fetch || options.fetch !== options.isolatedBinding.interceptedFetch)
  ) {
    throw new Error("isolated Stedi Test runtime requires its bound intercepted transport");
  }
  const key = env.STEDI_TEST_API_KEY?.trim();
  const credentialReference = env.STEDI_TEST_CREDENTIAL_REF;
  if (!key || !credentialReference)
    throw new Error("dedicated Stedi Test credential is unavailable");
  const blockOutbound: typeof fetch = async () => {
    throw new Error("Stedi Test network dispatch is disabled pending external approval");
  };
  return {
    credentialReference,
    transport: new StediTransport({
      apiKey: key,
      attempts,
      fetch: options.fetch ?? blockOutbound,
      enableTestReconciliation: true,
      ...(options.onTestClaimResponse ? { onTestClaimResponse: options.onTestClaimResponse } : {}),
    }),
  };
}

/**
 * Resolve the dedicated local test credential and reuse the qualified Claim.MD adapter factory.
 * The application bootstrap supplies no fetch implementation, so outbound HTTP stays blocked until
 * a separately approved runtime explicitly wires one. Qualification tests may supply an interceptor.
 */
export function buildSyntheticClaimMdTestTransport(
  env: Env,
  attempts: SubmissionAttemptStore,
  options: {
    readonly fetch?: typeof fetch;
    readonly requestCounter?: ClaimMdRequestCounter;
  } = {},
):
  | {
      readonly credentialReference: string;
      readonly transport: ReturnType<typeof createClaimMdTransportFromEnv>;
    }
  | undefined {
  if (env.SYNTHETIC_BILCH1T_CLAIMMD_TEST_TRANSPORT !== "1") return undefined;
  if (!syntheticClaimMdTestRuntimeAllowed(env, "worker")) {
    throw new Error("isolated Claim.MD test transport runtime configuration is refused");
  }
  const credential = env[TEST_ACCOUNT_KEY_ENV]?.trim();
  const credentialReference = env.SYNTHETIC_BILCH1T_CREDENTIAL_REF;
  if (!credential || !credentialReference) {
    throw new Error("dedicated Claim.MD test-account credential is unavailable");
  }
  const blockOutbound: typeof fetch = async () => {
    throw new Error(
      "Claim.MD test transport network dispatch is disabled pending external approval",
    );
  };
  const transport = createClaimMdTransportFromEnv(
    { CLAIMMD_ACCOUNT_KEY: credential, CLAIMMD_ACCOUNT_USAGE: "test" },
    attempts,
    {
      fetch: options.fetch ?? blockOutbound,
      ...(options.requestCounter ? { requestCounter: options.requestCounter } : {}),
    },
  );
  return { credentialReference, transport };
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

/** Refuse any real-adapter artifact whose test identity differs from the persisted qualification binding. */
export function syntheticClaimMdTestArtifactMatches(x12: string, controlNumber: string): boolean {
  const segments = x12
    .split("~")
    .filter(Boolean)
    .map((s) => s.split("*"));
  const one = (tag: string) => segments.filter((s) => s[0] === tag);
  const nm1 = (qualifier: string) => one("NM1").find((s) => s[1] === qualifier);
  return Boolean(
    one("ISA").length === 1 &&
      one("ISA")[0]?.[6]?.trim() === ACCOUNT_NUMBER &&
      one("ISA")[0]?.[8]?.trim() === "CLAIMMD" &&
      one("ISA")[0]?.[15] === "T" &&
      one("GS").length === 1 &&
      one("GS")[0]?.[2] === ACCOUNT_NUMBER &&
      one("GS")[0]?.[3] === "CLAIMMD" &&
      one("ST").length === 1 &&
      one("ST")[0]?.[1] === "837" &&
      one("CLM").length === 1 &&
      one("CLM")[0]?.[1] === controlNumber &&
      nm1("41")?.[9] === ACCOUNT_NUMBER &&
      nm1("40")?.[9] === "CLAIMMD" &&
      nm1("85")?.[9] === "1111111112" &&
      nm1("PR")?.[9] === PAYER_ROUTE &&
      one("REF").some((s) => s[1] === "EI" && s[2] === "999999999") &&
      one("SE").length === 1 &&
      one("GE").length === 1 &&
      one("IEA").length === 1,
  );
}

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
  readonly jobs?: JobEnqueuePort;
  readonly outbox?: import("./claim-state-service").WriteOutboxPort;
  readonly renderer?: SyntheticClaimRenderer;
  /** The existing institutional loader, bound to the inactive persisted test route. Required for genuine mode. */
  readonly institutionalRenderer?: Claim837iSubmitDeps;
  readonly stediArtifactStore?: ReturnType<typeof createStediTestSubmissionArtifactStore>;
  readonly actor: M23WriteActor;
  readonly claimId: string;
  readonly env: Env;
  readonly now?: Date;
  readonly transportMode?: "fake" | "claimmd_test" | "stedi_test";
  readonly isolatedStediTestRuntimeBinding?: IsolatedStediTestRuntimeBinding;
}): Promise<{
  authorizationId: string;
  submissionId: string;
  jobId: string;
  artifactSha256: string;
}> {
  const { db, renderer, actor, claimId, env } = input;
  const mode = input.transportMode ?? "fake";
  const stedi = mode === "stedi_test";
  if (
    !(mode === "fake"
      ? syntheticFakeTransportRuntimeAllowed(env, "api") && Boolean(renderer)
      : stedi
        ? syntheticStediTestRuntimeAllowed(env, "api", input.isolatedStediTestRuntimeBinding) &&
          Boolean(input.institutionalRenderer) &&
          Boolean(input.stediArtifactStore)
        : syntheticClaimMdTestRuntimeAllowed(env, "api") && Boolean(input.institutionalRenderer)) ||
    actor.organizationId !== env.SYNTHETIC_BILLING_TEST_ORG_ID ||
    actor.userId !== env.SYNTHETIC_BILLING_TEST_USER_ID ||
    claimId !==
      (stedi
        ? (input.isolatedStediTestRuntimeBinding?.claimId ?? env.SYNTHETIC_BILCH2R1_CLAIM_ID)
        : env.SYNTHETIC_BILCH1T_CLAIM_ID) ||
    (stedi &&
      input.isolatedStediTestRuntimeBinding !== undefined &&
      (actor.organizationId !== input.isolatedStediTestRuntimeBinding.organizationId ||
        actor.userId !== input.isolatedStediTestRuntimeBinding.userId)) ||
    (!input.outbox && !input.jobs) ||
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
  const routeFingerprint = (
    stedi
      ? (input.isolatedStediTestRuntimeBinding?.routeFingerprint ??
        env.SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT)
      : env.SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT
  ) as string;
  const accountReference = stedi ? STEDI_TEST_ACCOUNT_REFERENCE : ACCOUNT_REFERENCE;
  const accountNumber = stedi ? (env.STEDI_TEST_SUBMITTER_ID as string) : ACCOUNT_NUMBER;
  const payerRoute = stedi ? (env.STEDI_TEST_PAYER_ID as string) : PAYER_ROUTE;
  return withOrgContext(
    db,
    { organizationId: actor.organizationId, userId: actor.userId },
    async (tx) => {
      const [identity] = await tx
        .select({
          slug: schema.organizations.slug,
          orgStatus: schema.organizations.status,
        })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, actor.organizationId))
        .limit(1);
      const tenantAccount = await new TenantAccountRepository(
        tx as unknown as DbClient,
      ).findByOrganizationId(actor.organizationId);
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
        .for("update")
        .limit(1);
      if (
        !identity ||
        identity.slug !== (stedi ? "stedi-test-hospice" : ORG_SLUG) ||
        identity.orgStatus !== "created" ||
        tenantAccount?.status !== "onboarding" ||
        tenantAccount.activatedAt !== null ||
        !member ||
        !claim ||
        claim.providerEntityId !==
          (stedi
            ? (input.isolatedStediTestRuntimeBinding?.providerEntityId ??
              env.SYNTHETIC_BILCH2R1_PROVIDER_ID)
            : env.SYNTHETIC_BILCH1T_PROVIDER_ID)
      ) {
        throw new ChartWardenError(
          "SYNTHETIC_TRANSPORT_REFUSED",
          "synthetic test claim is unavailable",
          403,
        );
      }
      const stediReadiness = stedi
        ? await readStediClaimReadiness(tx, claim)
        : { allowed: ["VALIDATING", "READY"].includes(claim.state) };
      if (!stediReadiness.allowed) {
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
      const provider = await readProviderIdentityOnTx(
        tx as unknown as DbClient,
        actor.organizationId,
        claim.providerEntityId,
      );
      if (!provider)
        throw new ChartWardenError("SYNTHETIC_TRANSPORT_REFUSED", "provider is unavailable", 403);
      let candidateRouteId: string | null = null;
      if (mode === "claimmd_test") {
        const profiles = await tx
          .select({ id: schema.billingEdiProfile.id })
          .from(schema.billingEdiProfile)
          .where(
            and(
              eq(schema.billingEdiProfile.organizationId, actor.organizationId),
              eq(schema.billingEdiProfile.providerEntityId, claim.providerEntityId),
              eq(schema.billingEdiProfile.routeKey, "claimmd"),
              eq(schema.billingEdiProfile.submitterId, ACCOUNT_NUMBER),
              eq(schema.billingEdiProfile.receiverId, "CLAIMMD"),
              eq(schema.billingEdiProfile.receiverApplicationCode, "CLAIMMD"),
            ),
          )
          .limit(2);
        const routes = await tx
          .select({ id: schema.claimmdMedicarePayerRoute.id })
          .from(schema.claimmdMedicarePayerRoute)
          .where(
            and(
              eq(schema.claimmdMedicarePayerRoute.organizationId, actor.organizationId),
              eq(schema.claimmdMedicarePayerRoute.providerEntityId, claim.providerEntityId),
              eq(schema.claimmdMedicarePayerRoute.accountReference, ACCOUNT_REFERENCE),
              eq(schema.claimmdMedicarePayerRoute.usage, "test"),
              eq(schema.claimmdMedicarePayerRoute.externalPayerId, PAYER_ROUTE),
              eq(schema.claimmdMedicarePayerRoute.transactionType, "837i"),
              eq(schema.claimmdMedicarePayerRoute.status, "inactive"),
              lte(schema.claimmdMedicarePayerRoute.effectiveFrom, claim.serviceFrom),
              or(
                isNull(schema.claimmdMedicarePayerRoute.effectiveTo),
                gte(schema.claimmdMedicarePayerRoute.effectiveTo, claim.serviceTo),
              ),
            ),
          )
          .limit(2);
        if (profiles.length !== 1 || routes.length !== 1 || provider.npi !== "1111111112") {
          throw new ChartWardenError(
            "SYNTHETIC_TRANSPORT_REFUSED",
            "persisted test route or EDI parties are unavailable",
            403,
          );
        }
        candidateRouteId = routes[0]!.id;
      }
      if (stedi) {
        const profiles = await tx
          .select({ id: schema.billingEdiProfile.id })
          .from(schema.billingEdiProfile)
          .where(
            and(
              eq(schema.billingEdiProfile.organizationId, actor.organizationId),
              eq(schema.billingEdiProfile.providerEntityId, claim.providerEntityId),
              eq(schema.billingEdiProfile.routeKey, "stedi"),
              eq(schema.billingEdiProfile.submitterId, accountNumber),
              eq(schema.billingEdiProfile.receiverId, "STEDITEST"),
              eq(schema.billingEdiProfile.receiverApplicationCode, "STEDITEST"),
            ),
          )
          .limit(2);
        if (profiles.length !== 1)
          throw new ChartWardenError(
            "SYNTHETIC_TRANSPORT_REFUSED",
            "persisted Stedi Test EDI profile is unavailable",
            403,
          );
      }
      const attemptIndex = 0;
      const claimControlNumber = deriveControlNumber({
        ccn: provider.ccn,
        serviceFrom: claim.serviceFrom,
        claimId: claim.id,
        attemptIndex,
      });
      const submissionId = randomUUID();
      const externalPatientControlNumber = generateExternalPatientControlNumber();
      const renderedAt = now;
      const interchangeControlNumber = 1;
      const renderRequest = {
        organizationId: actor.organizationId,
        claimId: claim.id,
        submissionId,
        claimControlNumber,
        externalPatientControlNumber,
        renderedAt,
        interchangeControlNumber,
        tob: claim.tob,
        serviceFrom: claim.serviceFrom,
        serviceTo: claim.serviceTo,
        totalChargeCents: claim.totalChargeCents,
        diagnosisSnapshot: claim.diagnosisSnapshot,
      };
      let x12: string;
      let reviewedSourceFingerprint: string | null = null;
      if (mode === "claimmd_test" || stedi) {
        const institutional = input.institutionalRenderer!;
        const loaded = await loadAndRender837i(
          {
            ...institutional,
            persistence: buildClaim837iPersistencePort(tx as never),
            parties: institutional.parties(tx as DbClient),
            accountReference,
            accountReferenceFor: undefined,
          },
          {
            claimId: claim.id,
            context: {
              organizationId: actor.organizationId,
              providerEntityId: claim.providerEntityId,
              payerId: payerRoute,
              correlationId: submissionId,
              usage: "test",
              billingNpi: stedi ? provider.npi : "1111111112",
            },
            interchangeControlNumber,
            createdAt: renderedAt,
            claimControlNumber,
            actorUserId: actor.userId,
            routeFingerprint,
          },
        );
        if (!loaded.ok) {
          const fields =
            loaded.kind === "gaps"
              ? loaded.gaps.map((g) => `${g.field}:${g.reason}`).join(",")
              : "claim_not_found";
          throw new ChartWardenError(
            "SYNTHETIC_TRANSPORT_REFUSED",
            `institutional test artifact has unresolved gaps: ${fields}`,
            403,
          );
        }
        x12 = loaded.rendered.reveal().x12;
        reviewedSourceFingerprint = loaded.sourceFingerprint;
      } else {
        x12 = await renderer!.render(renderRequest);
      }
      if (stedi && input.outbox && !reviewedSourceFingerprint) {
        throw new ChartWardenError(
          "SYNTHETIC_TRANSPORT_REFUSED",
          "reviewed 837I source fingerprint is unavailable",
          403,
        );
      }
      const submission = await new repositories.ClaimSubmissionRepository(tx as never).append({
        id: submissionId,
        organizationId: actor.organizationId,
        providerEntityId: claim.providerEntityId,
        kind: "claim_837i",
        claimId: claim.id,
        claimControlNumber,
        externalPatientControlNumber,
        attemptIndex,
        clearinghouseVendor: stedi ? "stedi" : "claimmd",
        clearinghouseAccountReference: accountReference,
        clearinghouseMode: "test",
        expectedRouteFingerprint: routeFingerprint,
        ...(reviewedSourceFingerprint ? { reviewedSourceFingerprint } : {}),
        outcome: "queued",
      });
      if (
        mode === "claimmd_test" &&
        !syntheticClaimMdTestArtifactMatches(x12, claimControlNumber)
      ) {
        throw new ChartWardenError(
          "SYNTHETIC_TRANSPORT_REFUSED",
          "rendered test artifact does not match persisted qualification identities",
          403,
        );
      }
      if (stedi) {
        const segments = x12
          .split("~")
          .filter(Boolean)
          .map((segment) => segment.split("*"));
        if (
          segments.find((segment) => segment[0] === "ISA")?.[15] !== "T" ||
          segments.find((segment) => segment[0] === "ISA")?.[8]?.trim() !== "STEDITEST" ||
          segments.find((segment) => segment[0] === "GS")?.[3] !== "STEDITEST" ||
          segments.find((segment) => segment[0] === "GS")?.[8] !== "005010X223A2" ||
          segments.find((segment) => segment[0] === "ST")?.[3] !== "005010X223A2" ||
          segments.filter((segment) => segment[0] === "CLM").length !== 1 ||
          segments.find((segment) => segment[0] === "CLM")?.[1] !== claimControlNumber ||
          segments.find((segment) => segment[0] === "NM1" && segment[1] === "PR")?.[9] !==
            payerRoute
        )
          throw new ChartWardenError(
            "SYNTHETIC_TRANSPORT_REFUSED",
            "rendered Stedi Test artifact does not match the qualification identities",
            403,
          );
      }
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
          accountReference,
          accountNumber,
          accountUsage: "test",
          transportMode: mode,
          credentialReference: stedi
            ? env.STEDI_TEST_CREDENTIAL_REF
            : mode === "claimmd_test"
              ? env.SYNTHETIC_BILCH1T_CREDENTIAL_REF
              : null,
          routeApprovalReference: stedi
            ? env.STEDI_TEST_ROUTE_APPROVAL_REF
            : mode === "claimmd_test"
              ? env.SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF
              : null,
          destinationEndpoint: stedi ? STEDI_TEST_RAW_ENDPOINT : null,
          payerRoute,
          payerRouteId: candidateRouteId,
          routeFingerprint,
          artifactReference,
          artifactSha256,
          renderedAt,
          interchangeControlNumber,
          createdAt: now,
          validUntil: new Date(now.getTime() + 60 * 60 * 1000),
        })
        .returning({ id: schema.syntheticClaimTransportAuthorization.id });
      if (!authorization) throw new Error("synthetic transport authorization was not persisted");
      if (stedi) {
        await input.stediArtifactStore!.reserveOnTx(tx as unknown as DbClient, {
          organizationId: actor.organizationId,
          providerEntityId: claim.providerEntityId,
          claimId: claim.id,
          claimVersion: claim.version,
          submissionId: submission.id,
          authorizationId: authorization.id,
          accountReference,
          credentialReference: env.STEDI_TEST_CREDENTIAL_REF as string,
          payerId: payerRoute,
          destinationEndpoint: STEDI_TEST_RAW_ENDPOINT,
          artifactSha256,
          x12,
        });
      }
      let jobId: string;
      if (input.outbox) {
        await input.outbox.publish(tx as never, {
          eventName: "m23.claim.submit_requested",
          organizationId: actor.organizationId,
          aggregateKind: "claim",
          aggregateId: claim.id,
          payload: {
            claimId: claim.id,
            submissionId: submission.id,
            claimControlNumber,
            externalPatientControlNumber: submission.externalPatientControlNumber,
            attemptIndex,
            reviewedSourceFingerprint: submission.reviewedSourceFingerprint,
            expectedRouteFingerprint: routeFingerprint,
            syntheticAuthorizationId: authorization.id,
          },
        });
        // The canonical outbox bridge uses the submission ID as its idempotency key, so the future BullMQ
        // job identity is deterministic even though the relay runs after this transaction commits.
        jobId = m23JobId("claim.submit", submission.id);
      } else {
        const queued = await input.jobs!.enqueue(
          "claim.submit",
          `${actor.organizationId}:${claim.id}:0`,
          {
            organizationId: actor.organizationId,
            claimId: claim.id,
            submissionId: submission.id,
            claimControlNumber,
            externalPatientControlNumber: submission.externalPatientControlNumber,
            attemptIndex,
            ...(reviewedSourceFingerprint ? { reviewedSourceFingerprint } : {}),
            expectedRouteFingerprint: routeFingerprint,
            syntheticAuthorizationId: authorization.id,
          },
        );
        jobId = queued.jobId;
      }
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
  /** Only task-owned test composition can revoke a grant bound to a verified disposable runtime. */
  readonly isolatedStediTestRuntimeBinding?: IsolatedStediTestRuntimeBinding;
  readonly now?: Date;
}): Promise<boolean> {
  const { db, actor, authorizationId, env } = input;
  if (
    !(
      syntheticFakeTransportRuntimeAllowed(env, "api") ||
      syntheticClaimMdTestRuntimeAllowed(env, "api") ||
      syntheticStediTestRuntimeAllowed(env, "api", input.isolatedStediTestRuntimeBinding)
    ) ||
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
