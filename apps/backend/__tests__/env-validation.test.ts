/**
 * audit #M2 — production env validation (apps/backend/src/bootstrap/env.ts).
 *
 * NODE_ENV=production must fail closed when a required secret is missing or weak; dev/test keep their
 * safe fallbacks (the check is a no-op). Pure rules, exercised against injected env maps.
 */
import {
  MFA_ENFORCEMENT_ENV as AUTH_MFA_ENFORCEMENT_ENV,
  MFA_ENFORCEMENT_RELAXED_VALUE as AUTH_MFA_ENFORCEMENT_RELAXED_VALUE,
  MFA_RELAXATION_REASON_ENV as AUTH_MFA_RELAXATION_REASON_ENV,
  MFA_RELAXATION_REASON_MIN_LENGTH as AUTH_MFA_RELAXATION_REASON_MIN_LENGTH,
} from "@chartwarden/auth";
import { IMAGE_METADATA_STRIP_ENABLED_ENV as SHARED_IMAGE_METADATA_STRIP_ENABLED_ENV } from "@chartwarden/shared/image-metadata";
import { describe, expect, it } from "vitest";
import {
  type EnvLike,
  FHIR_TOKEN_ENDPOINT_ENABLED_ENV,
  IMAGE_METADATA_STRIP_ENABLED_ENV,
  M23_LAUNCH_GATEWAY_ENABLED_ENV,
  M24_LAUNCH_GATEWAY_ENABLED_ENV,
  M34_LOCAL_PROVISIONING_ENABLED_ENV,
  M34_PROVISION_GATEWAY_ENABLED_ENV,
  MFA_ENFORCEMENT_ENV,
  MFA_RELAXATION_REASON_ENV,
  MFA_RELAXATION_REASON_MIN_LENGTH,
  RING_SEAL_SCHEME_KEYS,
  assertProductionEnv,
  collectEnvProblems,
  cursorSigningKeyFrom,
  hostnamesIn,
  integrationEnabled,
  isReservedPlaceholderHost,
  localProvisioningEnabled,
  platformClaimMdAccountReference,
  reservedPlaceholderProblem,
  withM24LaunchGatewayDefault,
} from "../src/bootstrap/env";
import { inMemoryAssertReason } from "../src/bootstrap/in-memory-ledger";

const GOOD: EnvLike = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://u:p@host:5432/db",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "https://app.chartwarden.cloud",
  TRUSTED_ORIGINS: "https://app.chartwarden.cloud",
  // 32 bytes base64-encoded
  TWO_FACTOR_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  // M24 §8.7 — the master KEK for state trading-partner secrets (also 32 bytes base64).
  M24_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  // TASK-008 — the §7.4 witness-attestation HMAC secret (raw string, not base64).
  M13_WITNESS_SIGNING_KEY: "y".repeat(32),
  EVV_OFFLINE_FINGERPRINT_KEY: "e".repeat(32),
  // TASK-010 — the remaining Phase 2 (SEC-005/OPS-010) required vars.
  REDIS_URL: "rediss://user:pass@host:6379",
  M23_X12_GATEWAY_URL: "https://x12.chartwarden.cloud",
  M23_X12_GATEWAY_TOKEN: "x".repeat(32),
  M23_MAC_GATEWAY_URL: "https://mac.chartwarden.cloud",
  M23_MAC_GATEWAY_TOKEN: "m".repeat(32),
  M34_PROVISION_GATEWAY_URL: "https://provision.chartwarden.cloud",
  M34_PROVISION_GATEWAY_TOKEN: "p".repeat(32),
  M34_INVITATION_ACCEPT_URL: "https://app.chartwarden.cloud/tenant-invitations",
  // F-035 (#95) — the `aud` every SMART Backend Services client assertion must carry.
  FHIR_TOKEN_ENDPOINT_URL: "https://fhir.chartwarden.cloud/fhir/oauth2/token",
  DATABASE_PLATFORM_URL: "postgres://u:p@platform-host:5432/db",
  PASSKEY_RP_ID: "app.chartwarden.cloud",
  WEBAUTHN_RP_ID: "app.chartwarden.cloud",
  MESSAGING_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
  CURSOR_SIGNING_KEY: "z".repeat(32),
  TRUSTED_PROXY_CIDRS: "10.0.0.0/8",
  // TASK-013 — the internal-seam machine-credential shared secret (authenticate.ts).
  INTERNAL_SERVICE_TOKEN: "w".repeat(32),
  // #105 — the platform KEK wrapping every tenant DEK: `<kekId>:<base64 32 bytes>` (ADR-0045).
  M34_TENANT_KEK: `kek-1:${Buffer.alloc(32, 5).toString("base64")}`,
  // F-172 (#248) — the platform KEK wrapping the M35 `patient_pseudonym_key` singleton (a SEPARATE
  // secret from M34_TENANT_KEK; same `<kekId>:<base64 32 bytes>` shape).
  M35_PSEUDONYM_KEY_KEK: `kek-2:${Buffer.alloc(32, 6).toString("base64")}`,
  CLAMD_HOST: "clamav",
  CLAMD_PORT: "3310",
};

describe("collectEnvProblems", () => {
  it("is a no-op outside production (dev/test keep fallbacks)", () => {
    expect(collectEnvProblems({ NODE_ENV: "development" })).toEqual([]);
    expect(collectEnvProblems({})).toEqual([]);
  });

  it("passes a fully-configured production env", () => {
    expect(collectEnvProblems(GOOD)).toEqual([]);
  });

  // Production is the exact string "production": every other check reads it that way, so a near-miss value would skip every
  // production requirement without a sound. The boot refuses any run mode the code does not know.
  it.each(["Production", "PRODUCTION", "prod", "production ", "staging", "live", ""])(
    "refuses NODE_ENV=%j instead of treating it as a non-production mode",
    (value) => {
      const problems = collectEnvProblems({ ...GOOD, NODE_ENV: value });
      expect(problems).toHaveLength(1);
      expect(problems[0]?.key).toBe("NODE_ENV");
      expect(problems[0]?.problem).toMatch(/development, test, production/);
    },
  );

  it.each(["development", "test"])("accepts NODE_ENV=%s", (value) => {
    expect(collectEnvProblems({ NODE_ENV: value })).toEqual([]);
  });

  it("requires the real clamd document-upload path in production", () => {
    expect(
      collectEnvProblems({ ...GOOD, CLAMD_HOST: "" }).find(
        (problem) => problem.key === "CLAMD_HOST",
      ),
    ).toEqual({ key: "CLAMD_HOST", problem: "is required in production" });
    expect(
      collectEnvProblems({ ...GOOD, CLAMD_PORT: "70000" }).find(
        (problem) => problem.key === "CLAMD_PORT",
      ),
    ).toEqual({ key: "CLAMD_PORT", problem: "must be an integer from 1 to 65535" });
  });

  it("validates browser origins separately from exact native callback schemes", () => {
    expect(
      collectEnvProblems({
        ...GOOD,
        MOBILE_AUTH_TRUSTED_ORIGINS: "chartwarden://,chartwarden-staging://",
      }),
    ).toEqual([]);
    expect(collectEnvProblems({ ...GOOD, TRUSTED_ORIGINS: "chartwarden://" })).toEqual([
      { key: "TRUSTED_ORIGINS", problem: expect.stringMatching(/HTTP\(S\) origins/) },
    ]);
    for (const invalid of [
      "*",
      "exp://",
      "https://app.chartwarden.cloud",
      "chartwarden://callback",
    ]) {
      expect(collectEnvProblems({ ...GOOD, MOBILE_AUTH_TRUSTED_ORIGINS: invalid })).toEqual([
        {
          key: "MOBILE_AUTH_TRUSTED_ORIGINS",
          problem: expect.stringMatching(/exact custom schemes/),
        },
      ]);
    }
  });

  it("allows an operator to explicitly disable external M23, M34, and FHIR capabilities", () => {
    const disabled: EnvLike = {
      ...GOOD,
      M23_LAUNCH_GATEWAY_ENABLED: "false",
      M34_PROVISION_GATEWAY_ENABLED: "false",
      M23_X12_GATEWAY_URL: "https://x12-gateway.example.invalid",
      M23_X12_GATEWAY_TOKEN: "",
      M23_MAC_GATEWAY_URL: "https://mac-gateway.example.invalid",
      M23_MAC_GATEWAY_TOKEN: "",
      M34_PROVISION_GATEWAY_URL: "https://provision-gateway.example.invalid",
      M34_PROVISION_GATEWAY_TOKEN: "",
      M34_INVITATION_ACCEPT_URL: "https://app.example.invalid/tenant-invitations",
      FHIR_TOKEN_ENDPOINT_ENABLED: "false",
      FHIR_TOKEN_ENDPOINT_URL: "",
    };
    expect(collectEnvProblems(disabled)).toEqual([]);
    expect(integrationEnabled(disabled, M23_LAUNCH_GATEWAY_ENABLED_ENV)).toBe(false);
    expect(integrationEnabled(disabled, M34_PROVISION_GATEWAY_ENABLED_ENV)).toBe(false);
    expect(integrationEnabled(disabled, FHIR_TOKEN_ENDPOINT_ENABLED_ENV)).toBe(false);
    expect(integrationEnabled(GOOD, M23_LAUNCH_GATEWAY_ENABLED_ENV)).toBe(true);
    expect(integrationEnabled(GOOD, FHIR_TOKEN_ENDPOINT_ENABLED_ENV)).toBe(true);
  });

  it("ADR-0110: CLAIMS_BILLING_ENFORCEMENT is optional (enforce), but a set value must be off|shadow|enforce", () => {
    expect(collectEnvProblems({ ...GOOD })).toEqual([]);
    expect(collectEnvProblems({ ...GOOD, CLAIMS_BILLING_ENFORCEMENT: "enforce" })).toEqual([]);
    expect(collectEnvProblems({ ...GOOD, CLAIMS_BILLING_ENFORCEMENT: "on" })).toEqual([
      {
        key: "CLAIMS_BILLING_ENFORCEMENT",
        problem: "must be one of off, shadow, enforce (or unset for enforce)",
      },
    ]);
  });

  it("CW-AC-24: running the claims-billing gate below enforce needs a written reason in production", () => {
    const reason = "CW-AC-24 log-only until the 2027-01 rollout review";
    for (const mode of ["off", "shadow"]) {
      expect(collectEnvProblems({ ...GOOD, CLAIMS_BILLING_ENFORCEMENT: mode })).toEqual([
        {
          key: "CLAIMS_BILLING_LOG_ONLY_REASON",
          problem: expect.stringContaining(`is required while CLAIMS_BILLING_ENFORCEMENT=${mode}`),
        },
      ]);
      expect(
        collectEnvProblems({
          ...GOOD,
          CLAIMS_BILLING_ENFORCEMENT: mode,
          CLAIMS_BILLING_LOG_ONLY_REASON: reason,
        }),
      ).toEqual([]);
    }
    expect(
      collectEnvProblems({
        ...GOOD,
        CLAIMS_BILLING_ENFORCEMENT: "shadow",
        CLAIMS_BILLING_LOG_ONLY_REASON: "too short",
      }),
    ).toEqual([
      { key: "CLAIMS_BILLING_LOG_ONLY_REASON", problem: expect.stringContaining("20-200") },
    ]);
    // a stale reason beside an enforcing gate is harmless, and outside production nothing is required
    expect(collectEnvProblems({ ...GOOD, CLAIMS_BILLING_LOG_ONLY_REASON: reason })).toEqual([]);
    expect(
      collectEnvProblems({
        ...GOOD,
        NODE_ENV: "development",
        CLAIMS_BILLING_ENFORCEMENT: "shadow",
      }),
    ).toEqual([]);
  });

  it("rejects an ambiguous external-gateway switch value", () => {
    expect(collectEnvProblems({ ...GOOD, M23_LAUNCH_GATEWAY_ENABLED: "sometimes" })).toEqual([
      { key: "M23_LAUNCH_GATEWAY_ENABLED", problem: "must be 'true' or 'false'" },
    ]);
  });

  it("GAP-096: the single-tenant flag is optional, but a set value must be exactly true/false", () => {
    const problemFor = (v: string | undefined) =>
      collectEnvProblems({ ...GOOD, CHARTWARDEN_SINGLE_TENANT_DEPLOYMENT: v }).find(
        (p) => p.key === "CHARTWARDEN_SINGLE_TENANT_DEPLOYMENT",
      )?.problem;
    expect(problemFor(undefined)).toBeUndefined();
    expect(problemFor("true")).toBeUndefined();
    expect(problemFor("false")).toBeUndefined();
    expect(problemFor("TRUE")).toBe("must be 'true' or 'false'");
    expect(problemFor("yes")).toBe("must be 'true' or 'false'");
  });

  it("GAP-055: the EVV device-attestation flag is optional, but a set value must be exactly true/false", () => {
    const problemFor = (v: string | undefined) =>
      collectEnvProblems({ ...GOOD, EVV_DEVICE_ATTESTATION_ENFORCED: v }).find(
        (p) => p.key === "EVV_DEVICE_ATTESTATION_ENFORCED",
      )?.problem;
    expect(problemFor(undefined)).toBeUndefined();
    expect(problemFor("true")).toBeUndefined();
    expect(problemFor("false")).toBeUndefined();
    expect(problemFor("TRUE")).toBe("must be 'true' or 'false'");
    expect(problemFor("1")).toBe("must be 'true' or 'false'");
  });

  it("ADR-0107: a production boot refuses the unreviewed-template bypass unless it is unset or false", () => {
    const problemFor = (v: string | undefined) =>
      collectEnvProblems({ ...GOOD, PORTAL_ALLOW_UNREVIEWED_TEMPLATES: v }).find(
        (p) => p.key === "PORTAL_ALLOW_UNREVIEWED_TEMPLATES",
      )?.problem;
    expect(problemFor(undefined)).toBeUndefined();
    expect(problemFor("false")).toBeUndefined();
    expect(problemFor("true")).toMatch(/unset or 'false'/);
  });

  it("GAP-009: the sign-up invite flag is optional, but a set value must be exactly true/false", () => {
    const problemFor = (v: string | undefined) =>
      collectEnvProblems({ ...GOOD, CHARTWARDEN_SIGNUP_REQUIRES_INVITE: v }).find(
        (p) => p.key === "CHARTWARDEN_SIGNUP_REQUIRES_INVITE",
      )?.problem;
    expect(problemFor(undefined)).toBeUndefined();
    expect(problemFor("true")).toBeUndefined();
    expect(problemFor("false")).toBeUndefined();
    expect(problemFor("1")).toBe("must be 'true' or 'false'");
  });

  it("flags a malformed platform KEK by shape, not just by absence (#105)", () => {
    const problemFor = (v: string) =>
      collectEnvProblems({ ...GOOD, M34_TENANT_KEK: v }).find((p) => p.key === "M34_TENANT_KEK")
        ?.problem;
    expect(problemFor("just-a-key")).toMatch(/<kekId>:<base64 32-byte key>/);
    expect(problemFor(`kek 1:${Buffer.alloc(32).toString("base64")}`)).toMatch(/kekId must be/);
    expect(problemFor(`kek-1:${Buffer.alloc(16).toString("base64")}`)).toMatch(/32 base64 bytes/);
    expect(problemFor(GOOD.M34_TENANT_KEK as string)).toBeUndefined();
  });

  it("flags every missing required secret", () => {
    const keys = collectEnvProblems({ NODE_ENV: "production" }).map((p) => p.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "DATABASE_URL",
        "BETTER_AUTH_SECRET",
        "BETTER_AUTH_URL",
        "TRUSTED_ORIGINS",
        "TWO_FACTOR_ENCRYPTION_KEY",
        "M24_CREDENTIAL_ENCRYPTION_KEY",
        "M13_WITNESS_SIGNING_KEY",
        "EVV_OFFLINE_FINGERPRINT_KEY",
        "REDIS_URL",
        "M23_X12_GATEWAY_URL",
        "M23_X12_GATEWAY_TOKEN",
        "M23_MAC_GATEWAY_URL",
        "M23_MAC_GATEWAY_TOKEN",
        "M34_PROVISION_GATEWAY_URL",
        "M34_PROVISION_GATEWAY_TOKEN",
        "M34_INVITATION_ACCEPT_URL",
        "FHIR_TOKEN_ENDPOINT_URL",
        "DATABASE_PLATFORM_URL",
        "PASSKEY_RP_ID",
        "WEBAUTHN_RP_ID",
        "MESSAGING_ENCRYPTION_KEY",
        "CURSOR_SIGNING_KEY",
        "TRUSTED_PROXY_CIDRS",
      ]),
    );
  });

  it("flags a too-short auth secret", () => {
    const problems = collectEnvProblems({ ...GOOD, BETTER_AUTH_SECRET: "short" });
    expect(problems).toEqual([
      { key: "BETTER_AUTH_SECRET", problem: "must be at least 32 characters" },
    ]);
  });

  it("flags a non-https auth URL", () => {
    const problems = collectEnvProblems({ ...GOOD, BETTER_AUTH_URL: "http://insecure.example" });
    expect(problems).toEqual([{ key: "BETTER_AUTH_URL", problem: "must be an https:// origin" }]);
  });

  it("flags a 2FA key that does not decode to 32 bytes", () => {
    const problems = collectEnvProblems({
      ...GOOD,
      TWO_FACTOR_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString("base64"),
    });
    expect(problems).toEqual([
      { key: "TWO_FACTOR_ENCRYPTION_KEY", problem: "must decode to 32 base64 bytes" },
    ]);
  });

  describe("the 2FA key set (ADR-0034 §3)", () => {
    const keyOf = (fill: number) => Buffer.alloc(32, fill).toString("base64");

    it("accepts an active key with an id and a retired list", () => {
      const problems = collectEnvProblems({
        ...GOOD,
        TWO_FACTOR_ENCRYPTION_KEY: `k2:${keyOf(0x21)}`,
        TWO_FACTOR_ENCRYPTION_KEY_RETIRED: `legacy:${keyOf(7)},k1:${keyOf(0x22)}`,
        TWO_FACTOR_SEAL_SCHEME: "ring",
      });

      expect(problems).toEqual([]);
    });

    it("flags a retired list with a duplicate id, a missing id or a key of the wrong length", () => {
      const withRetired = (retired: string) =>
        collectEnvProblems({
          ...GOOD,
          TWO_FACTOR_ENCRYPTION_KEY: keyOf(7),
          TWO_FACTOR_ENCRYPTION_KEY_RETIRED: retired,
        }).map((p) => p.key);

      expect(withRetired(`a:${keyOf(1)},a:${keyOf(2)}`)).toEqual([
        "TWO_FACTOR_ENCRYPTION_KEY_RETIRED",
      ]);
      expect(withRetired(keyOf(1))).toEqual(["TWO_FACTOR_ENCRYPTION_KEY_RETIRED"]);
      expect(withRetired(`a:${Buffer.alloc(16, 1).toString("base64")}`)).toEqual([
        "TWO_FACTOR_ENCRYPTION_KEY_RETIRED",
      ]);
    });

    it("flags a retired id that collides with the bare active key's id", () => {
      const problems = collectEnvProblems({
        ...GOOD,
        TWO_FACTOR_ENCRYPTION_KEY: keyOf(7),
        TWO_FACTOR_ENCRYPTION_KEY_RETIRED: `legacy:${keyOf(1)}`,
      });

      expect(problems.map((p) => p.key)).toEqual(["TWO_FACTOR_ENCRYPTION_KEY_RETIRED"]);
    });

    it("flags a seal scheme that is neither legacy nor ring, without repeating it", () => {
      const problems = collectEnvProblems({ ...GOOD, TWO_FACTOR_SEAL_SCHEME: "rign" });

      expect(problems).toEqual([
        { key: "TWO_FACTOR_SEAL_SCHEME", problem: "must be 'legacy' or 'ring'" },
      ]);
    });

    it("needs neither new variable (the default is the legacy scheme and no retired keys)", () => {
      expect(collectEnvProblems(GOOD)).toEqual([]);
    });
  });

  describe("the M24 credential seal scheme", () => {
    it("accepts legacy, ring and an unset value, in any case", () => {
      for (const scheme of [undefined, "", "legacy", "ring", " Ring "]) {
        const problems = collectEnvProblems({ ...GOOD, M24_CREDENTIAL_SEAL_SCHEME: scheme });

        expect(problems).toEqual([]);
      }
    });

    it("flags a scheme that is neither legacy nor ring, without repeating it", () => {
      const problems = collectEnvProblems({ ...GOOD, M24_CREDENTIAL_SEAL_SCHEME: "rign" });

      expect(problems).toEqual([
        { key: "M24_CREDENTIAL_SEAL_SCHEME", problem: "must be 'legacy' or 'ring'" },
      ]);
    });
  });

  describe.each(RING_SEAL_SCHEME_KEYS)("the %s seal scheme", (key) => {
    it("accepts legacy, ring and an unset value, in any case", () => {
      for (const scheme of [undefined, "", "legacy", "ring", " Ring "]) {
        expect(collectEnvProblems({ ...GOOD, [key]: scheme })).toEqual([]);
      }
    });

    it("flags a scheme that is neither legacy nor ring, without repeating it", () => {
      const problems = collectEnvProblems({ ...GOOD, [key]: "rign" });

      expect(problems).toEqual([{ key, problem: "must be 'legacy' or 'ring'" }]);
    });

    it("is not switched on by GOOD, so the default stays legacy", () => {
      expect(GOOD).not.toHaveProperty(key);
    });
  });

  it("validates the M18 EVV coordinate seal scheme at boot, naming the variable and never the value", () => {
    expect(RING_SEAL_SCHEME_KEYS).toContain("M18_EVV_COORDS_SEAL_SCHEME");
    expect(collectEnvProblems({ ...GOOD, M18_EVV_COORDS_SEAL_SCHEME: "rign-secret" })).toEqual([
      { key: "M18_EVV_COORDS_SEAL_SCHEME", problem: "must be 'legacy' or 'ring'" },
    ]);
  });

  describe("the M23 secret seal scheme", () => {
    it("accepts legacy, ring and an unset value, in any case", () => {
      for (const scheme of [undefined, "", "legacy", "ring", " Ring "]) {
        const problems = collectEnvProblems({ ...GOOD, M23_SECRET_SEAL_SCHEME: scheme });

        expect(problems).toEqual([]);
      }
    });

    it("flags a scheme that is neither legacy nor ring, without repeating it", () => {
      const problems = collectEnvProblems({ ...GOOD, M23_SECRET_SEAL_SCHEME: "rign" });

      expect(problems).toEqual([
        { key: "M23_SECRET_SEAL_SCHEME", problem: "must be 'legacy' or 'ring'" },
      ]);
    });
  });

  describe("the webhook payload seal scheme", () => {
    it("accepts legacy, bound and an unset value, in any case", () => {
      for (const scheme of [undefined, "", "legacy", "bound", " Bound "]) {
        const problems = collectEnvProblems({ ...GOOD, WEBHOOK_PAYLOAD_SEAL_SCHEME: scheme });

        expect(problems).toEqual([]);
      }
    });

    it("flags a scheme that is neither legacy nor bound, without repeating it", () => {
      const problems = collectEnvProblems({ ...GOOD, WEBHOOK_PAYLOAD_SEAL_SCHEME: "bund" });

      expect(problems).toEqual([
        { key: "WEBHOOK_PAYLOAD_SEAL_SCHEME", problem: "must be 'legacy' or 'bound'" },
      ]);
    });
  });

  describe("the accept-v1 setting for stored webhook payloads", () => {
    it("accepts true, and false only with the bound scheme, and an unset value", () => {
      for (const env of [
        { WEBHOOK_PAYLOAD_ACCEPT_V1: undefined },
        { WEBHOOK_PAYLOAD_ACCEPT_V1: "" },
        { WEBHOOK_PAYLOAD_ACCEPT_V1: " TRUE " },
        { WEBHOOK_PAYLOAD_ACCEPT_V1: "true", WEBHOOK_PAYLOAD_SEAL_SCHEME: "legacy" },
        { WEBHOOK_PAYLOAD_ACCEPT_V1: "false", WEBHOOK_PAYLOAD_SEAL_SCHEME: "bound" },
        { WEBHOOK_PAYLOAD_ACCEPT_V1: " False ", WEBHOOK_PAYLOAD_SEAL_SCHEME: " Bound " },
      ]) {
        expect(collectEnvProblems({ ...GOOD, ...env })).toEqual([]);
      }
    });

    it("flags a value that is neither true nor false, without repeating it", () => {
      expect(collectEnvProblems({ ...GOOD, WEBHOOK_PAYLOAD_ACCEPT_V1: "flase" })).toEqual([
        { key: "WEBHOOK_PAYLOAD_ACCEPT_V1", problem: "must be 'true' or 'false'" },
      ]);
    });

    it("flags false while the seal scheme is not bound", () => {
      for (const scheme of [undefined, "legacy"]) {
        expect(
          collectEnvProblems({
            ...GOOD,
            WEBHOOK_PAYLOAD_ACCEPT_V1: "false",
            WEBHOOK_PAYLOAD_SEAL_SCHEME: scheme,
          }),
        ).toEqual([
          {
            key: "WEBHOOK_PAYLOAD_ACCEPT_V1",
            problem: "'false' needs WEBHOOK_PAYLOAD_SEAL_SCHEME=bound",
          },
        ]);
      }
    });
  });

  describe.each([
    ["M2_TAX_ID_SEAL_SCHEME", "ring", "rign", "must be 'legacy' or 'ring'"],
    ["M5_IDENTIFIER_SEAL_SCHEME", "ring", "rign", "must be 'legacy' or 'ring'"],
    ["M23_CLAIMMD_EVIDENCE_SEAL_SCHEME", "ring", "rign", "must be 'legacy' or 'ring'"],
    ["M23_CLAIMMD_INBOX_SEAL_SCHEME", "ring", "rign", "must be 'legacy' or 'ring'"],
    ["CLAIMMD_PAYLOAD_SEAL_SCHEME", "bound", "bund", "must be 'legacy' or 'bound'"],
  ] as const)("the %s seal scheme", (key, other, typo, message) => {
    it(`accepts legacy, ${other} and an unset value, in any case`, () => {
      for (const scheme of [undefined, "", "legacy", other, ` ${other.toUpperCase()} `]) {
        expect(collectEnvProblems({ ...GOOD, [key]: scheme })).toEqual([]);
      }
    });

    it("flags any other value, without repeating it", () => {
      expect(collectEnvProblems({ ...GOOD, [key]: typo })).toEqual([{ key, problem: message }]);
    });
  });

  describe("the Stripe webhook payload retention setting", () => {
    it("accepts an unset value and a whole number of days", () => {
      for (const days of [undefined, "", "1", " 90 ", "3650"]) {
        expect(
          collectEnvProblems({ ...GOOD, STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS: days }),
        ).toEqual([]);
      }
    });

    it("flags anything else, without repeating it", () => {
      for (const days of ["0", "-1", "1.5", "ninety", "3651"]) {
        const problems = collectEnvProblems({
          ...GOOD,
          STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS: days,
        });
        expect(problems).toHaveLength(1);
        expect(problems[0]?.key).toBe("STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS");
        expect(problems[0]?.problem).toContain("whole number of days");
      }
      const echoed = collectEnvProblems({
        ...GOOD,
        STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS: "ninety",
      });
      expect(echoed[0]?.problem).not.toContain("ninety");
    });
  });

  describe("the DoseSpot webhook body seal scheme", () => {
    it("accepts legacy, bound and an unset value, in any case", () => {
      for (const scheme of [undefined, "", "legacy", "bound", " Bound "]) {
        const problems = collectEnvProblems({ ...GOOD, DOSESPOT_WEBHOOK_SEAL_SCHEME: scheme });

        expect(problems).toEqual([]);
      }
    });

    it("flags a scheme that is neither legacy nor bound, without repeating it", () => {
      const problems = collectEnvProblems({ ...GOOD, DOSESPOT_WEBHOOK_SEAL_SCHEME: "bund" });

      expect(problems).toEqual([
        { key: "DOSESPOT_WEBHOOK_SEAL_SCHEME", problem: "must be 'legacy' or 'bound'" },
      ]);
    });
  });

  describe.each([
    ["DOSESPOT_CLINIC_SECRET_SEAL_SCHEME", "ring", "rign", "must be 'legacy' or 'ring'"],
    ["M26_PSR_SEAL_SCHEME", "ring", "rign", "must be 'legacy' or 'ring'"],
    ["M35_PSEUDONYM_SEAL_SCHEME", "bound", "bund", "must be 'legacy' or 'bound'"],
    ["M36_BODY_SEAL_SCHEME", "ring", "rign", "must be 'legacy' or 'ring'"],
  ] as const)("the %s seal scheme", (key, other, typo, message) => {
    it(`accepts legacy, ${other} and an unset value, in any case`, () => {
      for (const scheme of [undefined, "", "legacy", other, ` ${other.toUpperCase()} `]) {
        expect(collectEnvProblems({ ...GOOD, [key]: scheme })).toEqual([]);
      }
    });

    it("flags any other value, without repeating it", () => {
      expect(collectEnvProblems({ ...GOOD, [key]: typo })).toEqual([{ key, problem: message }]);
    });
  });

  it("flags an M24 credential KEK that does not decode to 32 bytes", () => {
    // A short KEK would still derive a DEK, so the failure has to be caught here rather than at the
    // first trading-partner write — a weak key silently protecting billing secrets is the bad outcome.
    const problems = collectEnvProblems({
      ...GOOD,
      M24_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString("base64"),
    });
    expect(problems).toEqual([
      { key: "M24_CREDENTIAL_ENCRYPTION_KEY", problem: "must decode to 32 base64 bytes" },
    ]);
  });

  it("checks the retired clearinghouse fingerprint subkeys only when set, with the cipher's own strict reader (migration 1436)", () => {
    const KEY = "M23_CLEARINGHOUSE_RETIRED_FINGERPRINT_KEYS";
    const retired = Buffer.alloc(32, 7).toString("base64");
    const problem = "must be comma-separated 32-byte keys, each padded standard base64 (44 chars)";
    expect(
      collectEnvProblems({
        ...GOOD,
        [KEY]: `${retired}, ${Buffer.alloc(32, 8).toString("base64")}`,
      }),
    ).toEqual([]);
    expect(collectEnvProblems({ ...GOOD, [KEY]: `${retired},short` })).toEqual([
      { key: KEY, problem },
    ]);
    // strict base64: a typo Buffer.from would skip still decodes to 32 bytes, and is refused
    expect(
      collectEnvProblems({ ...GOOD, [KEY]: `${retired.slice(0, 10)}*${retired.slice(10)}` }),
    ).toEqual([{ key: KEY, problem }]);
    expect(collectEnvProblems({ ...GOOD, [KEY]: GOOD.M24_CREDENTIAL_ENCRYPTION_KEY })).toEqual([
      {
        key: KEY,
        problem:
          "must hold derived fingerprint subkeys, never the M24_CREDENTIAL_ENCRYPTION_KEY itself",
      },
    ]);
  });

  it("flags a too-short M13 witness signing key", () => {
    const problems = collectEnvProblems({ ...GOOD, M13_WITNESS_SIGNING_KEY: "short" });
    expect(problems).toEqual([
      { key: "M13_WITNESS_SIGNING_KEY", problem: "must be at least 32 characters" },
    ]);
  });

  it("flags a non-redis REDIS_URL", () => {
    const problems = collectEnvProblems({ ...GOOD, REDIS_URL: "http://host:6379" });
    expect(problems).toEqual([
      { key: "REDIS_URL", problem: "must be a redis:// or rediss:// URL" },
    ]);
  });

  it("flags a REDIS_URL with no password and names the variable that supplies it", () => {
    for (const url of [
      "redis://valkey:6379",
      "redis://user@valkey:6379",
      "redis://:@valkey:6379",
    ]) {
      const problems = collectEnvProblems({ ...GOOD, REDIS_URL: url });
      expect(problems, url).toHaveLength(1);
      expect(problems[0]?.key).toBe("REDIS_URL");
      expect(problems[0]?.problem).toContain("VALKEY_PASSWORD");
    }
  });

  it("accepts a REDIS_URL that carries the Valkey password", () => {
    expect(collectEnvProblems({ ...GOOD, REDIS_URL: "redis://:0a1b2c@valkey:6379" })).toEqual([]);
  });

  it("flags a messaging encryption key that does not decode to 32 bytes", () => {
    const problems = collectEnvProblems({
      ...GOOD,
      MESSAGING_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString("base64"),
    });
    expect(problems).toEqual([
      { key: "MESSAGING_ENCRYPTION_KEY", problem: "must decode to 32 base64 bytes" },
    ]);
  });

  it("flags a too-short cursor signing key", () => {
    const problems = collectEnvProblems({ ...GOOD, CURSOR_SIGNING_KEY: "short" });
    expect(problems).toEqual([
      { key: "CURSOR_SIGNING_KEY", problem: "must be at least 32 characters" },
    ]);
  });

  it("flags the unedited example cursor signing key", () => {
    const problems = collectEnvProblems({
      ...GOOD,
      CURSOR_SIGNING_KEY: "REPLACE_WITH_AT_LEAST_32_CHARACTERS",
    });
    expect(problems).toEqual([
      { key: "CURSOR_SIGNING_KEY", problem: "is still the .env.production.example placeholder" },
    ]);
  });

  it("requires the cursor signing key in production and only there", () => {
    expect(() => cursorSigningKeyFrom({ NODE_ENV: "production" })).toThrow(
      /CURSOR_SIGNING_KEY is required/,
    );
    expect(cursorSigningKeyFrom({ NODE_ENV: "test" })).toBeUndefined();
    expect(cursorSigningKeyFrom({ NODE_ENV: "production", CURSOR_SIGNING_KEY: " k " })).toBe("k");
  });

  it("flags a too-short internal service token", () => {
    const problems = collectEnvProblems({ ...GOOD, INTERNAL_SERVICE_TOKEN: "short" });
    expect(problems).toEqual([
      { key: "INTERNAL_SERVICE_TOKEN", problem: "must be at least 32 characters" },
    ]);
  });

  // The example file's placeholder is 35 characters, so the length rule alone would boot production on a public value.
  it.each(["BETTER_AUTH_SECRET", "INTERNAL_SERVICE_TOKEN"])(
    "flags the unedited example value of %s",
    (key) => {
      for (const value of [
        "REPLACE_WITH_AT_LEAST_32_CHARACTERS",
        `${"a".repeat(16)}-replace_with_this-${"b".repeat(16)}`,
      ]) {
        expect(collectEnvProblems({ ...GOOD, [key]: value })).toEqual([
          { key, problem: "is still the .env.production.example placeholder" },
        ]);
      }
    },
  );
});

describe("assertProductionEnv", () => {
  it("throws listing all problems when production is misconfigured", () => {
    expect(() => assertProductionEnv({ NODE_ENV: "production" })).toThrow(
      /Production environment validation failed/,
    );
  });

  it("does not throw for a valid production env or outside production", () => {
    expect(() => assertProductionEnv(GOOD)).not.toThrow();
    expect(() => assertProductionEnv({ NODE_ENV: "test" })).not.toThrow();
    expect(() => assertProductionEnv({})).not.toThrow();
  });

  it("refuses to boot on a run mode it does not know, naming the variable and the allowed values", () => {
    expect(() => assertProductionEnv({ ...GOOD, NODE_ENV: "Production" })).toThrow(
      /NODE_ENV .*development, test, production/s,
    );
  });
});

// ── #115 — RFC 2606 placeholder hosts ─────────────────────────────────────────────────────────────────
//
// The validator's whole purpose is that a production boot cannot be misconfigured silently. For the four
// gateway URLs it was doing the opposite: their rule asks only for `https://`, and the `.env.example` an
// operator copies supplies exactly that against `*.example.invalid` — a TLD RFC 2606 §2 reserves so that
// it can NEVER resolve. So a copied example file passed production validation intact and the stack booted
// "validated" against hosts DNS is guaranteed not to answer, failing at the first tenant operation.
describe("#115 — reserved placeholder hosts", () => {
  it("recognises every RFC 2606 reserved name, and subdomains of them", () => {
    for (const host of [
      "provision-gateway.example.invalid",
      "gw.invalid",
      "invalid",
      "app.example",
      "example.com",
      "www.example.net",
      "deep.sub.example.org",
      "svc.test",
    ]) {
      expect(isReservedPlaceholderHost(host), host).toBe(true);
    }
  });

  it("leaves real hosts alone — including the loopback a co-located service legitimately uses", () => {
    for (const host of [
      "app.chartwarden.cloud",
      "storage.chartwarden.cloud",
      "postgres",
      "valkey",
      // Deliberately NOT reserved: a single-host deployment addressing its own Postgres or object
      // store as localhost is ordinary and correct. Rejecting it would break real deployments to
      // catch a mistake the reserved-name rule already catches.
      "localhost",
      "127.0.0.1",
      // A name that merely CONTAINS a reserved string is not one.
      "example.company.com",
      "notexample.com",
      "myinvalid.com",
    ]) {
      expect(isReservedPlaceholderHost(host), host).toBe(false);
    }
  });

  it("extracts hosts from URLs, connection strings, origin lists and bare names", () => {
    expect(hostnamesIn("https://gw.example.invalid/dek/unwrap")).toEqual(["gw.example.invalid"]);
    expect(hostnamesIn("postgresql://u:p%40ss@db-host:5432/chartwarden")).toEqual(["db-host"]);
    expect(hostnamesIn("https://a.chartwarden.cloud, https://b.chartwarden.cloud")).toEqual([
      "a.chartwarden.cloud",
      "b.chartwarden.cloud",
    ]);
    expect(hostnamesIn("app.chartwarden.cloud")).toEqual(["app.chartwarden.cloud"]);
  });

  it("does not mistake a secret for a hostname", () => {
    // Every non-URL requirement's value: base64 keys, hex-ish tokens, CIDRs. None may produce a host,
    // or the rule would start rejecting secrets for what they happen to spell.
    for (const secret of [
      Buffer.alloc(32, 7).toString("base64"),
      "x".repeat(32),
      "replace-with-a-32-character-service-token",
      "10.0.0.0/8",
    ]) {
      expect(reservedPlaceholderProblem(secret), secret).toBeNull();
    }
  });

  it("REJECTS the .env.example placeholders the old rules accepted", () => {
    // These four values are verbatim from `.env.example`, and every one of them satisfied its own
    // per-key rule (`/^https:\/\//`). That is the bug.
    const copied: EnvLike = {
      ...GOOD,
      M23_X12_GATEWAY_URL: "https://x12-gateway.example.invalid",
      M23_MAC_GATEWAY_URL: "https://mac-gateway.example.invalid",
      M34_PROVISION_GATEWAY_URL: "https://provision-gateway.example.invalid",
      M34_INVITATION_ACCEPT_URL: "https://app.example.invalid/tenant-invitations",
    };
    const keys = collectEnvProblems(copied).map((p) => p.key);
    expect(keys).toEqual([
      "M23_X12_GATEWAY_URL",
      "M23_MAC_GATEWAY_URL",
      "M34_PROVISION_GATEWAY_URL",
      "M34_INVITATION_ACCEPT_URL",
    ]);
    expect(collectEnvProblems(copied)[0]?.problem).toMatch(/RFC 2606 reserved host/);
  });

  it("catches a placeholder in a non-URL requirement too", () => {
    // PASSKEY_RP_ID is a bare hostname with no URL rule at all, so nothing else would look at it.
    expect(collectEnvProblems({ ...GOOD, PASSKEY_RP_ID: "app.example.com" })).toEqual([
      { key: "PASSKEY_RP_ID", problem: expect.stringMatching(/RFC 2606 reserved host/) },
    ]);
  });

  it("reports the per-key rule first when a value is both wrong and a placeholder", () => {
    // One problem per key: telling an operator their URL is not https AND is a placeholder is noise
    // when fixing the scheme is not the fix.
    const problems = collectEnvProblems({
      ...GOOD,
      M23_X12_GATEWAY_URL: "http://x.example.invalid",
    });
    expect(problems).toEqual([{ key: "M23_X12_GATEWAY_URL", problem: "must be an https:// URL" }]);
  });

  it("stays a no-op outside production", () => {
    expect(
      collectEnvProblems({ ...GOOD, NODE_ENV: "development", PASSKEY_RP_ID: "x.invalid" }),
    ).toEqual([]);
  });
});

// F-181 (#248) — a switch that exists only for non-production use must be ABSENT in production.
describe("F-181 — M29_ALLOW_MLLP_PLAIN is forbidden in production", () => {
  it("a production env carrying the cleartext-HL7 opt-in fails closed, naming the key", () => {
    const problems = collectEnvProblems({ ...GOOD, M29_ALLOW_MLLP_PLAIN: "true" });
    expect(problems.map((p) => p.key)).toContain("M29_ALLOW_MLLP_PLAIN");
    expect(() => assertProductionEnv({ ...GOOD, M29_ALLOW_MLLP_PLAIN: "true" })).toThrow(
      /M29_ALLOW_MLLP_PLAIN/,
    );
  });
  it("any non-empty value trips it (not just 'true'), and absence / non-production is fine", () => {
    expect(
      collectEnvProblems({ ...GOOD, M29_ALLOW_MLLP_PLAIN: "false" }).map((p) => p.key),
    ).toContain("M29_ALLOW_MLLP_PLAIN");
    expect(collectEnvProblems(GOOD).map((p) => p.key)).not.toContain("M29_ALLOW_MLLP_PLAIN");
    expect(collectEnvProblems({ NODE_ENV: "development", M29_ALLOW_MLLP_PLAIN: "true" })).toEqual(
      [],
    );
  });
});

describe("GAP-146 — the M24 launch-gateway gate is explicit opt-in", () => {
  it("rejects an ambiguous value", () => {
    expect(collectEnvProblems({ ...GOOD, M24_LAUNCH_GATEWAY_ENABLED: "yes" })).toEqual([
      { key: "M24_LAUNCH_GATEWAY_ENABLED", problem: "must be 'true' or 'false'" },
    ]);
  });

  it("remains disabled when unset in production and respects explicit configuration", () => {
    expect(
      withM24LaunchGatewayDefault({ NODE_ENV: "production" })[M24_LAUNCH_GATEWAY_ENABLED_ENV],
    ).toBeUndefined();
    expect(
      withM24LaunchGatewayDefault({ NODE_ENV: "production", M24_LAUNCH_GATEWAY_ENABLED: "true" })[
        M24_LAUNCH_GATEWAY_ENABLED_ENV
      ],
    ).toBe("true");
  });

  it("leaves dev/test untouched (unset = nothing calls out by accident)", () => {
    expect(withM24LaunchGatewayDefault({ NODE_ENV: "development" })).toEqual({
      NODE_ENV: "development",
    });
    expect(withM24LaunchGatewayDefault({})).toEqual({});
  });
});

describe("M36 transactional email (Postmark) credentials", () => {
  const POSTMARK = {
    POSTMARK_SERVER_TOKEN: "pm-token-0123456789abcdef",
    POSTMARK_FROM_ADDRESS: "no-reply@mail.chartwarden.health",
    POSTMARK_SENDER_VERIFIED: "true",
  };
  it("is optional as a whole: none set leaves the provider unbound without refusing the boot", () => {
    expect(collectEnvProblems({ ...GOOD })).toEqual([]);
  });
  it("accepts a complete, verified configuration", () => {
    expect(collectEnvProblems({ ...GOOD, ...POSTMARK })).toEqual([]);
  });
  it("refuses a PARTIAL configuration, naming each missing var", () => {
    const problems = collectEnvProblems({
      ...GOOD,
      POSTMARK_SERVER_TOKEN: POSTMARK.POSTMARK_SERVER_TOKEN,
    });
    expect(problems.map((p) => p.key).sort()).toEqual([
      "POSTMARK_FROM_ADDRESS",
      "POSTMARK_SENDER_VERIFIED",
    ]);
  });
  it("refuses a malformed From, an unverified attestation, and a reserved placeholder domain", () => {
    const keysFor = (override: Record<string, string>) =>
      collectEnvProblems({ ...GOOD, ...POSTMARK, ...override }).map((p) => p.key);
    expect(keysFor({ POSTMARK_FROM_ADDRESS: "not-an-email" })).toEqual(["POSTMARK_FROM_ADDRESS"]);
    expect(keysFor({ POSTMARK_SENDER_VERIFIED: "false" })).toEqual(["POSTMARK_SENDER_VERIFIED"]);
    expect(keysFor({ POSTMARK_FROM_ADDRESS: "a@example.com" })).toEqual(["POSTMARK_FROM_ADDRESS"]);
  });
});

describe("CLEARINGHOUSE_VENDOR (ADR-0053 D3)", () => {
  const keysFor = (override: Record<string, string>) =>
    collectEnvProblems({ ...GOOD, ...override }).map((p) => p.key);

  it("is optional: unset or blank is the unbound state", () => {
    expect(keysFor({})).toEqual([]);
    expect(keysFor({ CLEARINGHOUSE_VENDOR: "  " })).toEqual([]);
  });
  it("accepts a real vendor name", () => {
    expect(keysFor({ CLEARINGHOUSE_VENDOR: "stedi" })).toEqual([]);
    expect(keysFor({ CLEARINGHOUSE_VENDOR: "direct_mac" })).toEqual([]);
  });
  it("claimmd requires its scoped account and claim-integrity configuration", () => {
    expect(keysFor({ CLEARINGHOUSE_VENDOR: "claimmd" })).toEqual([
      "CLAIMMD_ACCOUNT_KEY",
      "CLAIMMD_ACCOUNT_REFERENCE",
      "CLAIM_PREVIEW_INTEGRITY_KEY",
      "CLAIMMD_M23_PAYER_ROUTES",
      "CLAIMMD_ACCOUNT_USAGE",
    ]);
    expect(
      keysFor({
        CLEARINGHOUSE_VENDOR: "claimmd",
        CLAIMMD_ACCOUNT_KEY: "a-real-looking-key-0001",
        CLAIMMD_ACCOUNT_USAGE: "live",
      }),
    ).toEqual([
      "CLAIMMD_ACCOUNT_REFERENCE",
      "CLAIM_PREVIEW_INTEGRITY_KEY",
      "CLAIMMD_M23_PAYER_ROUTES",
      "CLAIMMD_ACCOUNT_USAGE",
    ]);
    expect(
      keysFor({
        CLEARINGHOUSE_VENDOR: "claimmd",
        CLAIMMD_ACCOUNT_KEY: "a-real-looking-key-0001",
        CLAIMMD_ACCOUNT_USAGE: "production",
      }),
    ).toEqual([
      "CLAIMMD_ACCOUNT_REFERENCE",
      "CLAIM_PREVIEW_INTEGRITY_KEY",
      "CLAIMMD_M23_PAYER_ROUTES",
    ]);
  });
  // `tenant:<org id>` is a tenant's OWN account in the evidence tables: the platform's reference may never take that namespace.
  it("refuses a platform Claim.MD account reference in the tenant namespace, at boot and at every read", () => {
    const base = {
      CLEARINGHOUSE_VENDOR: "claimmd",
      CLAIMMD_ACCOUNT_KEY: "a-real-looking-key-0001",
      CLAIMMD_ACCOUNT_USAGE: "production",
    };
    expect(keysFor({ ...base, CLAIMMD_ACCOUNT_REFERENCE: "TENANT:abc" })).toContain(
      "CLAIMMD_ACCOUNT_REFERENCE",
    );
    expect(keysFor({ ...base, CLAIMMD_ACCOUNT_REFERENCE: "acct-1" })).not.toContain(
      "CLAIMMD_ACCOUNT_REFERENCE",
    );
    expect(() =>
      platformClaimMdAccountReference({ CLAIMMD_ACCOUNT_REFERENCE: " tenant:x " }),
    ).toThrow(/tenant:/);
    expect(platformClaimMdAccountReference({ CLAIMMD_ACCOUNT_REFERENCE: " acct-1 " })).toBe(
      "acct-1",
    );
    expect(platformClaimMdAccountReference({})).toBeUndefined();
  });
  it("the Claim.MD webhook is off by default and, once enabled, needs the account key and a payload key", () => {
    expect(keysFor({ CLAIMMD_WEBHOOK_ENABLED: "false" })).toEqual([]);
    expect(keysFor({ CLAIMMD_WEBHOOK_ENABLED: "yes" })).toEqual(["CLAIMMD_WEBHOOK_ENABLED"]);
    expect(keysFor({ CLAIMMD_WEBHOOK_ENABLED: "true" })).toEqual([
      "CLAIMMD_ACCOUNT_KEY",
      "CLAIMMD_ACCOUNT_USAGE",
      "CLAIMMD_WEBHOOK_PAYLOAD_KEY",
    ]);
    const enabled = {
      CLAIMMD_WEBHOOK_ENABLED: "true",
      CLAIMMD_ACCOUNT_KEY: "a-real-looking-key-0001",
      CLAIMMD_ACCOUNT_USAGE: "test",
    };
    expect(
      keysFor({ ...enabled, CLAIMMD_WEBHOOK_PAYLOAD_KEY: Buffer.alloc(16).toString("base64") }),
    ).toEqual(["CLAIMMD_WEBHOOK_PAYLOAD_KEY"]);
    expect(
      keysFor({ ...enabled, CLAIMMD_WEBHOOK_PAYLOAD_KEY: Buffer.alloc(32, 1).toString("base64") }),
    ).toEqual([]);
  });
  it("refuses the in_memory test double and an unknown vendor in production", () => {
    expect(keysFor({ CLEARINGHOUSE_VENDOR: "in_memory" })).toEqual(["CLEARINGHOUSE_VENDOR"]);
    expect(keysFor({ CLEARINGHOUSE_VENDOR: "acme" })).toEqual(["CLEARINGHOUSE_VENDOR"]);
  });
  it("is not validated outside production", () => {
    expect(collectEnvProblems({ NODE_ENV: "development", CLEARINGHOUSE_VENDOR: "acme" })).toEqual(
      [],
    );
  });
});

describe("CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS (ADR-0053 amendment 2026-11-06)", () => {
  const ORG = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const problemsFor = (override: Record<string, string>) =>
    collectEnvProblems({ ...GOOD, ...override }).map((p) => `${p.key}: ${p.problem}`);

  it("is optional: unset or blank names no organization", () => {
    expect(problemsFor({})).toEqual([]);
    expect(problemsFor({ CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: "  " })).toEqual([]);
  });
  it("accepts organization uuids once a platform vendor is bound", () => {
    expect(
      problemsFor({
        CLEARINGHOUSE_VENDOR: "stedi",
        CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: ` ${ORG}, ${OTHER} `,
      }),
    ).toEqual([]);
  });
  it("refuses anything that is not a uuid list, and naming organizations with no vendor bound", () => {
    expect(
      problemsFor({ CLEARINGHOUSE_VENDOR: "stedi", CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: "demo" }),
    ).toEqual([
      "CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: must be a comma-separated list of organization uuids",
    ]);
    expect(problemsFor({ CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: ORG })).toEqual([
      "CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: names organizations but CLEARINGHOUSE_VENDOR is not set",
    ]);
  });
  it("refuses a list with a blank entry (a stray comma is a typo, not an org)", () => {
    for (const raw of [",,", `${ORG},,${OTHER}`, `${ORG},`, `,${ORG}`]) {
      expect(
        problemsFor({ CLEARINGHOUSE_VENDOR: "stedi", CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: raw }),
        raw,
      ).toEqual([
        "CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: must be a comma-separated list of organization uuids",
      ]);
    }
  });
  it("is not validated outside production", () => {
    expect(
      collectEnvProblems({ NODE_ENV: "development", CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: "demo" }),
    ).toEqual([]);
  });
});

describe("TENANT_BASE_DOMAIN (ADR-0049 D2 / D4, ADR-0088)", () => {
  const keysFor = (extra: EnvLike) => collectEnvProblems({ ...GOOD, ...extra }).map((p) => p.key);
  it("is optional: unset is single-host mode (the demo)", () => {
    expect(keysFor({})).toEqual([]);
  });
  it("accepts a bare domain when PASSKEY_RP_ID equals it", () => {
    expect(
      keysFor({ TENANT_BASE_DOMAIN: "chartwarden.com", PASSKEY_RP_ID: "chartwarden.com" }),
    ).toEqual([]);
  });
  it("fails boot when PASSKEY_RP_ID differs, so passkeys cannot silently break on tenant hosts", () => {
    expect(
      keysFor({ TENANT_BASE_DOMAIN: "chartwarden.com", PASSKEY_RP_ID: "app.chartwarden.com" }),
    ).toEqual(["TENANT_BASE_DOMAIN"]);
  });
  it.each(["https://chartwarden.com", "*.chartwarden.com", "localhost"])("refuses %s", (value) => {
    expect(keysFor({ TENANT_BASE_DOMAIN: value, PASSKEY_RP_ID: value })).toContain(
      "TENANT_BASE_DOMAIN",
    );
  });
  it("is not validated outside production", () => {
    expect(collectEnvProblems({ NODE_ENV: "development", TENANT_BASE_DOMAIN: "nope" })).toEqual([]);
  });
});

// CW-AC-45 - relaxing the second-factor matrix in production needs a recorded reason.
describe("collectEnvProblems - CHARTWARDEN_MFA_ENFORCEMENT relaxation", () => {
  const keysFor = (extra: EnvLike) => collectEnvProblems({ ...GOOD, ...extra }).map((p) => p.key);

  it("mirrors the @chartwarden/auth literals", () => {
    expect(MFA_ENFORCEMENT_ENV).toBe(AUTH_MFA_ENFORCEMENT_ENV);
    expect(MFA_RELAXATION_REASON_ENV).toBe(AUTH_MFA_RELAXATION_REASON_ENV);
    expect(MFA_RELAXATION_REASON_MIN_LENGTH).toBe(AUTH_MFA_RELAXATION_REASON_MIN_LENGTH);
    expect(AUTH_MFA_ENFORCEMENT_RELAXED_VALUE).toBe("false");
  });

  it("an unset or `true` value enforces, so there is nothing to explain", () => {
    expect(keysFor({})).toEqual([]);
    expect(keysFor({ CHARTWARDEN_MFA_ENFORCEMENT: "true" })).toEqual([]);
    // a typo enforces too (resolveMfaEnforcement), so it needs no reason either
    expect(keysFor({ CHARTWARDEN_MFA_ENFORCEMENT: "False" })).toEqual([]);
  });

  it("refuses to boot a production relaxation that gives no reason, or too short a one", () => {
    expect(keysFor({ CHARTWARDEN_MFA_ENFORCEMENT: "false" })).toEqual([MFA_RELAXATION_REASON_ENV]);
    expect(
      keysFor({
        CHARTWARDEN_MFA_ENFORCEMENT: "false",
        CHARTWARDEN_MFA_RELAXATION_REASON: "  ok  ",
      }),
    ).toEqual([MFA_RELAXATION_REASON_ENV]);
    expect(() => assertProductionEnv({ ...GOOD, CHARTWARDEN_MFA_ENFORCEMENT: "false" })).toThrow(
      /CHARTWARDEN_MFA_RELAXATION_REASON/,
    );
  });

  it("boots a production relaxation that names the change ticket and why", () => {
    expect(
      keysFor({
        CHARTWARDEN_MFA_ENFORCEMENT: "false",
        CHARTWARDEN_MFA_RELAXATION_REASON: "CHG-0001 re-enrol passkeys after RP id change",
      }),
    ).toEqual([]);
  });

  it("is not validated outside production (the dev stack relaxes it with no ticket)", () => {
    expect(
      collectEnvProblems({ NODE_ENV: "development", CHARTWARDEN_MFA_ENFORCEMENT: "false" }),
    ).toEqual([]);
  });
});

// `CHARTWARDEN_INMEM_ASSERT=warn` lets a production boot continue past in-memory bindings (per-process Maps standing behind
// production contracts), so it needs a written reason like the other relaxations, and a value the assertion would not understand
// (which it enforces on) is refused by the deploy check before the boot meets it.
describe("CHARTWARDEN_INMEM_ASSERT in production", () => {
  const keysFor = (extra: EnvLike) => collectEnvProblems({ ...GOOD, ...extra }).map((p) => p.key);

  it("is optional: unset and enforce need nothing", () => {
    expect(keysFor({})).toEqual([]);
    expect(keysFor({ CHARTWARDEN_INMEM_ASSERT: "enforce" })).toEqual([]);
    expect(keysFor({ CHARTWARDEN_INMEM_ASSERT: " Enforce " })).toEqual([]);
  });

  it.each(["warn", " WARN "])("refuses %j with no reason, or too short a one", (flag) => {
    expect(keysFor({ CHARTWARDEN_INMEM_ASSERT: flag })).toEqual([
      "CHARTWARDEN_INMEM_ASSERT_REASON",
    ]);
    expect(
      keysFor({ CHARTWARDEN_INMEM_ASSERT: flag, CHARTWARDEN_INMEM_ASSERT_REASON: "  ok  " }),
    ).toEqual(["CHARTWARDEN_INMEM_ASSERT_REASON"]);
    expect(() => assertProductionEnv({ ...GOOD, CHARTWARDEN_INMEM_ASSERT: flag })).toThrow(
      /CHARTWARDEN_INMEM_ASSERT_REASON.*platform\.in_memory_assertion_relaxed/s,
    );
  });

  it("boots warn when it names the change ticket and why", () => {
    expect(
      keysFor({
        CHARTWARDEN_INMEM_ASSERT: "warn",
        CHARTWARDEN_INMEM_ASSERT_REASON: "CHG-0002 attestation challenge store is per-process",
      }),
    ).toEqual([]);
  });

  // The reason lands in an append-only audit row and in the boot log, so it is bounded and screened like the claims-billing reason.
  it("refuses a reason longer than 200 characters, and accepts one of exactly 200 (or 12)", () => {
    const warn = { CHARTWARDEN_INMEM_ASSERT: "warn" };
    const over = collectEnvProblems({
      ...GOOD,
      ...warn,
      CHARTWARDEN_INMEM_ASSERT_REASON: `CHG-1 ${"x".repeat(195)}`,
    });
    expect(over.map((p) => p.key)).toEqual(["CHARTWARDEN_INMEM_ASSERT_REASON"]);
    expect(over[0]?.problem).toMatch(/at most 200 characters/);
    for (const reason of [`CHG-1 ${"x".repeat(194)}`, "CHG-0001 ok!"]) {
      expect(keysFor({ ...warn, CHARTWARDEN_INMEM_ASSERT_REASON: reason })).toEqual([]);
    }
  });

  it("refuses a reason shaped like an SSN or an MBI (synthetic values), naming the rule and never the text", () => {
    for (const reason of ["CHG-0002 ref 900-12-3456 attached", "CHG-0002 1EG4-TE5-MK73 attached"]) {
      const problems = collectEnvProblems({
        ...GOOD,
        CHARTWARDEN_INMEM_ASSERT: "warn",
        CHARTWARDEN_INMEM_ASSERT_REASON: reason,
      });
      expect(problems.map((p) => p.key)).toEqual(["CHARTWARDEN_INMEM_ASSERT_REASON"]);
      expect(problems[0]?.problem).toMatch(/patient identifier/);
      expect(JSON.stringify(problems)).not.toMatch(/900-12-3456|1EG4/);
    }
  });

  it("reads control characters in the reason as spaces, so a multi-line value cannot split an audit entry", () => {
    expect(
      keysFor({
        CHARTWARDEN_INMEM_ASSERT: "warn",
        CHARTWARDEN_INMEM_ASSERT_REASON: "CHG-0002\r\nstanding exception\tfor now",
      }),
    ).toEqual([]);
    expect(
      inMemoryAssertReason({ CHARTWARDEN_INMEM_ASSERT_REASON: "CHG-0002\r\nstanding\tnote" }),
    ).toBe("CHG-0002 standing note");
  });

  it.each(["wran", "off", "true", "1"])(
    "refuses the unrecognized value %j, naming the allowed ones",
    (flag) => {
      const problems = collectEnvProblems({ ...GOOD, CHARTWARDEN_INMEM_ASSERT: flag });
      expect(problems.map((p) => p.key)).toEqual(["CHARTWARDEN_INMEM_ASSERT"]);
      expect(problems[0]?.problem).toMatch(/enforce, warn/);
    },
  );

  it("is not validated outside production", () => {
    expect(
      collectEnvProblems({ NODE_ENV: "development", CHARTWARDEN_INMEM_ASSERT: "warn" }),
    ).toEqual([]);
  });
});

describe("IMAGE_METADATA_STRIP_ENABLED in production", () => {
  const keysFor = (extra: EnvLike) => collectEnvProblems({ ...GOOD, ...extra }).map((p) => p.key);

  it("mirrors the @chartwarden/shared literal", () => {
    expect(IMAGE_METADATA_STRIP_ENABLED_ENV).toBe(SHARED_IMAGE_METADATA_STRIP_ENABLED_ENV);
  });

  it("is on when unset, blank, `true` or a typo, so none of them needs an explanation", () => {
    expect(keysFor({})).toEqual([]);
    expect(keysFor({ IMAGE_METADATA_STRIP_ENABLED: "" })).toEqual([]);
    expect(keysFor({ IMAGE_METADATA_STRIP_ENABLED: "true" })).toEqual([]);
    expect(keysFor({ IMAGE_METADATA_STRIP_ENABLED: "False" })).toEqual([]);
  });

  it("refuses the exact value `false`, naming the key and why", () => {
    expect(keysFor({ IMAGE_METADATA_STRIP_ENABLED: "false" })).toEqual([
      "IMAGE_METADATA_STRIP_ENABLED",
    ]);
    expect(() => assertProductionEnv({ ...GOOD, IMAGE_METADATA_STRIP_ENABLED: "false" })).toThrow(
      /IMAGE_METADATA_STRIP_ENABLED.*location/,
    );
  });

  it("is not checked outside production", () => {
    expect(
      collectEnvProblems({ NODE_ENV: "development", IMAGE_METADATA_STRIP_ENABLED: "false" }),
    ).toEqual([]);
  });
});

describe("M34 local provisioning (single-VPS tenant.provision without the external gateway)", () => {
  const LOCAL: EnvLike = {
    ...GOOD,
    M34_LOCAL_PROVISIONING_ENABLED: "true",
    M34_PROVISION_GATEWAY_ENABLED: "false",
    OBJECT_STORE_ENDPOINT: "http://seaweedfs:8333",
    OBJECT_STORE_ACCESS_KEY: "access-key-0123456789",
    OBJECT_STORE_SECRET_KEY: "secret-key-0123456789abcdef",
    POSTMARK_SERVER_TOKEN: "pm-token-0123456789abcdef",
    POSTMARK_FROM_ADDRESS: "no-reply@mail.chartwarden.health",
    POSTMARK_SENDER_VERIFIED: "true",
  };
  const without = (...keys: string[]): EnvLike => {
    const copy: Record<string, string | undefined> = { ...LOCAL };
    for (const key of keys) delete copy[key];
    return copy;
  };
  const keysFor = (env: EnvLike) => collectEnvProblems(env).map((p) => p.key);

  it("is off unless the value is exactly 'true': an unset switch changes nothing", () => {
    expect(collectEnvProblems(GOOD)).toEqual([]);
    expect(collectEnvProblems({ ...GOOD, M34_LOCAL_PROVISIONING_ENABLED: "false" })).toEqual([]);
    expect(localProvisioningEnabled(GOOD)).toBe(false);
    expect(localProvisioningEnabled({ M34_LOCAL_PROVISIONING_ENABLED: "TRUE" })).toBe(false);
    expect(localProvisioningEnabled({ M34_LOCAL_PROVISIONING_ENABLED: "true" })).toBe(true);
  });

  it("names the switch with the neighbouring M34_* spelling", () => {
    expect(M34_LOCAL_PROVISIONING_ENABLED_ENV).toBe("M34_LOCAL_PROVISIONING_ENABLED");
  });

  it("accepts a complete configuration with the gateway explicitly disabled", () => {
    expect(collectEnvProblems(LOCAL)).toEqual([]);
  });

  it("refuses an ambiguous value instead of reading it as off", () => {
    expect(
      collectEnvProblems({ ...GOOD, M34_LOCAL_PROVISIONING_ENABLED: "yes" }).map((p) => p.key),
    ).toContain("M34_LOCAL_PROVISIONING_ENABLED");
  });

  it("refuses to run beside the external gateway: one source of truth", () => {
    const problems = collectEnvProblems({ ...LOCAL, M34_PROVISION_GATEWAY_ENABLED: "true" });
    const conflict = problems.find((p) => p.key === "M34_LOCAL_PROVISIONING_ENABLED");
    expect(conflict?.problem).toMatch(/M34_PROVISION_GATEWAY_ENABLED=false/);
    // An unset gateway switch means "enabled" (opt-out), so it conflicts too.
    expect(keysFor(without("M34_PROVISION_GATEWAY_ENABLED"))).toContain(
      "M34_LOCAL_PROVISIONING_ENABLED",
    );
  });

  it.each(["OBJECT_STORE_ENDPOINT", "OBJECT_STORE_ACCESS_KEY", "OBJECT_STORE_SECRET_KEY"])(
    "requires %s",
    (key) => {
      expect(keysFor(without(key))).toEqual([key]);
    },
  );

  it("requires the whole email provider, not only a partial set", () => {
    expect(
      keysFor(
        without("POSTMARK_SERVER_TOKEN", "POSTMARK_FROM_ADDRESS", "POSTMARK_SENDER_VERIFIED"),
      ).sort(),
    ).toEqual(["POSTMARK_FROM_ADDRESS", "POSTMARK_SENDER_VERIFIED", "POSTMARK_SERVER_TOKEN"]);
    expect(keysFor({ ...LOCAL, POSTMARK_SENDER_VERIFIED: "false" })).toEqual([
      "POSTMARK_SENDER_VERIFIED",
    ]);
  });

  it("requires an https accept URL that is not a reserved placeholder host", () => {
    expect(keysFor(without("M34_INVITATION_ACCEPT_URL"))).toEqual(["M34_INVITATION_ACCEPT_URL"]);
    expect(
      keysFor({
        ...LOCAL,
        M34_INVITATION_ACCEPT_URL: "http://app.chartwarden.cloud/tenant-invite",
      }),
    ).toEqual(["M34_INVITATION_ACCEPT_URL"]);
    expect(
      keysFor({ ...LOCAL, M34_INVITATION_ACCEPT_URL: "https://app.example.invalid/tenant-invite" }),
    ).toEqual(["M34_INVITATION_ACCEPT_URL"]);
  });

  it.each(["REDIS_URL", "DATABASE_PLATFORM_URL", "M34_TENANT_KEK"])(
    "still requires %s (production requirement, restated by the switch)",
    (key) => {
      expect(keysFor(without(key))).toEqual([key]);
    },
  );

  it("does not require the gateway URL or token while the gateway is disabled", () => {
    expect(keysFor(without("M34_PROVISION_GATEWAY_URL", "M34_PROVISION_GATEWAY_TOKEN"))).toEqual(
      [],
    );
  });
});
