import { isIP } from "node:net";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEPLOYMENT_ID = /^[a-z0-9][a-z0-9-]{2,39}$/;
const APPROVAL_REF = /^[A-Z0-9][A-Z0-9._:-]{2,127}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const FIXTURE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export const STEDI_TEST_CREDENTIAL_REFERENCE = "chartwarden-stedi-api-key" as const;
export const STEDI_TEST_RAW_X12_ENDPOINT =
  "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission" as const;

/** Deployment authority that exists before M5/M6/M23 create their resource identities. */
export interface StediTestStagingIdentity {
  readonly deploymentId: string;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly operatorUserId: string;
  readonly electionEffectiveDate: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly fixtureId: string;
  /** Exact opaque account reference derived by the existing credential binding contract. */
  readonly accountReference: string;
  readonly credentialReference: typeof STEDI_TEST_CREDENTIAL_REFERENCE;
  readonly credentialFingerprint: string;
  readonly credentialFingerprintKeyId: string;
  /** Server-pinned expected route identity; persisted route resolution still verifies it after claim creation. */
  readonly routeFingerprint: string;
}

/** Fully bound identity. Missing generated IDs are never accepted by submission or provenance checks. */
export interface StediTestStagingTarget extends StediTestStagingIdentity {
  readonly claimId: string;
  readonly patientId: string;
  readonly admissionId: string;
  /** A campaign can authorize only this one claim; M23's durable dispatch guard permits one POST. */
  readonly maximumClaimSubmissions: 1;
}

export interface StediTestStagingRuntime {
  readonly deployment: "staging";
  readonly status: "disabled" | "ready";
  readonly reasonCode:
    | "operator_disabled"
    | "egress_not_approved"
    | "campaign_authorization_required"
    | null;
  readonly dispatchEnabled: boolean;
  readonly egressApprovalReference: string | null;
  /** Present on production composition even before a claim exists; omitted only by legacy test fixtures. */
  readonly identity?: StediTestStagingIdentity | null;
  readonly target: StediTestStagingTarget | null;
}

type Env = Readonly<Record<string, string | undefined>>;

function invalidConfiguration(): never {
  // Keep the failure safe: never include an environment value or connection URL in diagnostics.
  throw new Error("Stedi Test staging configuration is invalid; dispatch remains unavailable");
}

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) return invalidConfiguration();
  return value;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function validIsolatedInfrastructure(env: Env, deploymentId: string): boolean {
  try {
    const database = new URL(env.DATABASE_URL ?? "");
    const redis = new URL(env.REDIS_URL ?? "");
    return (
      ["postgres:", "postgresql:"].includes(database.protocol) &&
      database.hostname === "stedi-test-postgres" &&
      database.port === "5432" &&
      database.username === "chartwarden_app" &&
      database.pathname === `/cw_stedi_test_${deploymentId}` &&
      database.search === "" &&
      database.hash === "" &&
      redis.protocol === "redis:" &&
      redis.hostname === "stedi-test-redis" &&
      redis.port === "6379" &&
      redis.pathname === "/0" &&
      redis.search === "" &&
      redis.hash === ""
    );
  } catch {
    return false;
  }
}

/**
 * Parse the server-owned staging authority. No request or queue data is accepted here. An unset staging flag
 * produces an inert policy; a partial enabled policy fails boot without revealing configuration values.
 */
export function stediTestStagingRuntimeFromEnv(env: Env): StediTestStagingRuntime | null {
  const deployment = env.CHARTWARDEN_DEPLOYMENT_ENV?.trim();
  const requested = env.STEDI_TEST_STAGING_ENABLED?.trim();
  if (deployment !== "staging") {
    if (
      (requested && requested !== "false") ||
      env.STEDI_TEST_STAGING_EGRESS_APPROVED ||
      env.STEDI_TEST_STAGING_CAMPAIGN_APPROVAL_REF
    )
      return invalidConfiguration();
    return null;
  }

  if (requested !== "true") {
    if (requested && requested !== "false") return invalidConfiguration();
    return {
      deployment: "staging",
      status: "disabled",
      reasonCode: "operator_disabled",
      dispatchEnabled: false,
      egressApprovalReference: null,
      identity: null,
      target: null,
    };
  }

  const deploymentId = required(env, "STEDI_TEST_STAGING_DEPLOYMENT_ID");
  const organizationId = required(env, "STEDI_TEST_STAGING_ORGANIZATION_ID");
  const providerEntityId = required(env, "STEDI_TEST_STAGING_PROVIDER_ENTITY_ID");
  const operatorUserId = required(env, "STEDI_TEST_STAGING_OPERATOR_USER_ID");
  const electionEffectiveDate = required(env, "STEDI_TEST_STAGING_ELECTION_DATE");
  const serviceFrom = required(env, "STEDI_TEST_STAGING_SERVICE_FROM");
  const serviceTo = required(env, "STEDI_TEST_STAGING_SERVICE_TO");
  const fixtureId = required(env, "STEDI_TEST_STAGING_FIXTURE_ID");
  const accountReference = required(env, "STEDI_TEST_STAGING_ACCOUNT_REFERENCE");
  const credentialReference = required(env, "STEDI_TEST_STAGING_CREDENTIAL_REFERENCE");
  const credentialFingerprint = required(env, "STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT");
  const credentialFingerprintKeyId = required(
    env,
    "STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT_KEY_ID",
  );
  const routeFingerprint = required(env, "STEDI_TEST_STAGING_ROUTE_FINGERPRINT");
  const forbiddenBindings = [
    "CLEARINGHOUSE_VENDOR",
    "CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS",
    "STEDI_API_KEY",
    "CLAIMMD_ACCOUNT_KEY",
    "CLAIMMD_ACCOUNT_USAGE",
    "CLAIMMD_ACCOUNT_REFERENCE",
    "STEDI_TEST_KEY_IS_TEST",
    "STEDI_TEST_ACCOUNT_REFERENCE",
    "SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT",
    "SYNTHETIC_BILLING_TEST_ORG_ID",
    "SYNTHETIC_BILLING_TEST_USER_ID",
    "STEDI_TEST_STAGING_CLAIM_ID",
    "STEDI_TEST_STAGING_PATIENT_ID",
    "STEDI_TEST_STAGING_ADMISSION_ID",
  ];

  if (
    env.NODE_ENV !== "production" ||
    (env.PROCESS_ROLE !== "api" && env.PROCESS_ROLE !== "worker") ||
    !DEPLOYMENT_ID.test(deploymentId) ||
    [organizationId, providerEntityId, operatorUserId].some((id) => !UUID.test(id)) ||
    credentialReference !== STEDI_TEST_CREDENTIAL_REFERENCE ||
    !/^stedi:credential-sha256:[0-9a-f]{64}$/.test(accountReference) ||
    !HEX_SHA256.test(credentialFingerprint) ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(credentialFingerprintKeyId) ||
    !isIsoDate(electionEffectiveDate) ||
    !isIsoDate(serviceFrom) ||
    !isIsoDate(serviceTo) ||
    serviceFrom > serviceTo ||
    !FIXTURE_ID.test(fixtureId) ||
    !HEX_SHA256.test(routeFingerprint) ||
    !validIsolatedInfrastructure(env, deploymentId) ||
    forbiddenBindings.some((name) => Boolean(env[name]?.trim()))
  ) {
    return invalidConfiguration();
  }

  const egressApprovalReference =
    env.STEDI_TEST_STAGING_EGRESS_APPROVED === "true"
      ? required(env, "STEDI_TEST_STAGING_CAMPAIGN_APPROVAL_REF")
      : null;
  if (
    (env.STEDI_TEST_STAGING_EGRESS_APPROVED !== undefined &&
      env.STEDI_TEST_STAGING_EGRESS_APPROVED !== "true" &&
      env.STEDI_TEST_STAGING_EGRESS_APPROVED !== "false") ||
    (egressApprovalReference !== null && !APPROVAL_REF.test(egressApprovalReference)) ||
    (egressApprovalReference === null && env.STEDI_TEST_STAGING_CAMPAIGN_APPROVAL_REF)
  ) {
    return invalidConfiguration();
  }

  return {
    deployment: "staging",
    status: "disabled",
    reasonCode: egressApprovalReference ? "campaign_authorization_required" : "egress_not_approved",
    dispatchEnabled: false,
    egressApprovalReference,
    identity: {
      deploymentId,
      organizationId,
      providerEntityId,
      operatorUserId,
      electionEffectiveDate,
      serviceFrom,
      serviceTo,
      fixtureId,
      accountReference,
      credentialReference: STEDI_TEST_CREDENTIAL_REFERENCE,
      credentialFingerprint,
      credentialFingerprintKeyId,
      routeFingerprint,
    },
    target: null,
  };
}

/**
 * Compose strict target checks only from an immutable reservation row read by server-owned code.
 * This pure helper does not authorize or persist anything; production callers must use the DB loader.
 */
export function bindStediTestStagingTarget(
  runtime: StediTestStagingRuntime,
  binding: {
    readonly claimId: string;
    readonly patientId: string;
    readonly admissionId: string;
    readonly routeFingerprint: string;
  },
): StediTestStagingRuntime {
  const identity = runtime.identity;
  if (
    runtime.deployment !== "staging" ||
    !identity ||
    !UUID.test(binding.claimId) ||
    !UUID.test(binding.patientId) ||
    !UUID.test(binding.admissionId) ||
    binding.routeFingerprint !== identity.routeFingerprint ||
    !HEX_SHA256.test(binding.routeFingerprint)
  ) {
    invalidConfiguration();
  }
  return {
    ...runtime,
    target: {
      ...identity,
      claimId: binding.claimId,
      patientId: binding.patientId,
      admissionId: binding.admissionId,
      routeFingerprint: binding.routeFingerprint,
      maximumClaimSubmissions: 1,
    },
  };
}

/** The identity check used by both the API and the tenant account resolver. */
export function matchesStediTestStagingClaim(
  runtime: StediTestStagingRuntime,
  input: {
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly claimId: string;
    readonly patientId?: string;
    readonly admissionId?: string;
    readonly userId?: string;
  },
): boolean {
  const target = runtime.target;
  return Boolean(
    runtime.dispatchEnabled &&
      target &&
      input.organizationId === target.organizationId &&
      input.providerEntityId === target.providerEntityId &&
      input.claimId === target.claimId &&
      (input.patientId === undefined || input.patientId === target.patientId) &&
      (input.admissionId === undefined || input.admissionId === target.admissionId) &&
      (input.userId === undefined || input.userId === target.operatorUserId),
  );
}

/** Read-only preparation projection may report the server-pinned target while dispatch remains disabled. */
export function matchesStediTestStagingTarget(
  runtime: StediTestStagingRuntime,
  input: {
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly claimId: string;
    readonly patientId: string;
    readonly admissionId: string;
    readonly userId: string;
  },
): boolean {
  const target = runtime.target;
  return Boolean(
    runtime.deployment === "staging" &&
      target &&
      input.organizationId === target.organizationId &&
      input.providerEntityId === target.providerEntityId &&
      input.claimId === target.claimId &&
      input.patientId === target.patientId &&
      input.admissionId === target.admissionId &&
      input.userId === target.operatorUserId,
  );
}

/**
 * Staging egress is a separate capability: when absent it refuses before any socket is opened. The approved
 * delegate still receives only the exact raw institutional claim POST endpoint, with redirects prohibited.
 */
export function createStediTestStagingFetch(
  runtime: StediTestStagingRuntime,
  delegate: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    if (!runtime.dispatchEnabled) throw new Error("Stedi Test staging egress is disabled");
    let url: URL;
    try {
      url = new URL(input instanceof Request ? input.url : String(input));
    } catch {
      throw new Error("Stedi Test staging destination refused");
    }
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (
      url.href !== STEDI_TEST_RAW_X12_ENDPOINT ||
      url.protocol !== "https:" ||
      url.hostname !== "healthcare.us.stedi.com" ||
      url.port !== "" ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== "" ||
      isIP(url.hostname) !== 0 ||
      method !== "POST"
    ) {
      throw new Error("Stedi Test staging destination refused");
    }
    return delegate(url, { ...init, method: "POST", redirect: "error", credentials: "omit" });
  };
}
