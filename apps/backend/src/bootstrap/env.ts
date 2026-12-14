// apps/backend/src/bootstrap/env.ts — production environment validation (audit #M2, M2 spec §4.3).
//
// The auth/runtime config reads its secrets straight from `process.env` with DEV fallbacks
// (BETTER_AUTH_SECRET, BETTER_AUTH_URL, TRUSTED_ORIGINS, TWO_FACTOR_ENCRYPTION_KEY, DATABASE_URL).
// That is correct for dev/test, but in production a missing/weak secret would otherwise reach runtime
// — better-auth warns rather than refuses, the 2FA key only fails closed lazily on first use, etc.
// This module makes the boot FAIL CLOSED: when NODE_ENV=production every required secret must be
// present and meet its strength rule, or the server throws before serving a single request. Dev/test
// keep their safe fallbacks (the check is a no-op outside production).
import { Buffer } from "node:buffer";
import {
  INMEM_ASSERT_ENV,
  INMEM_ASSERT_MODES,
  INMEM_ASSERT_REASON_ENV,
  INMEM_ASSERT_REASON_MAX_LENGTH,
  INMEM_ASSERT_REASON_MIN_LENGTH,
  inMemoryAssertReason,
} from "./in-memory-ledger";
import {
  PLATFORM_CONSOLE_ALLOWED_CIDRS_ENV,
  isCidrTooWide,
  parsePlatformConsolePolicy,
} from "./platform-console-policy";
import { rustBridgeEnvProblems } from "./rust-bridge/config";
import { STRICT_KEY_LIST_PROBLEM, parseStrictKeyList } from "./strict-key-base64";
import { inspectTrustedProxies } from "./trusted-proxies";
import {
  twoFactorActiveKeyProblem,
  twoFactorRetiredKeysProblem,
  twoFactorSealSchemeProblem,
} from "./two-factor-env";
import { stripePayloadRetentionProblem } from "./webhook-retention-env";

/** Environment surface this validator reads — `process.env` in production, an injected map in tests. */
export type EnvLike = Record<string, string | undefined>;

/**
 * ADR-0053 D3 - the platform's clearinghouse binding. Mirrors `parseClearinghouseVendor` in
 * `@chartwarden/x12-837-client` (this bootstrap file may not import it); `m23-clearinghouse-binding.test.ts` asserts the
 * two agree. The registry still throws at boot for a vendor with no adapter.
 */
export const CLEARINGHOUSE_VENDOR_ENV = "CLEARINGHOUSE_VENDOR";
export const PRODUCTION_CLEARINGHOUSE_VENDORS: readonly string[] = [
  "stedi",
  "direct_mac",
  "claimmd",
];

/**
 * ADR-0053 amendment 2026-11-06 - each TENANT chooses its clearinghouse (stedi | claimmd | outside) with its own credential.
 * The platform's env binding above now serves ONLY the organizations named here (comma-separated organization uuids) when
 * they have no tenant config of their own: the demo tenant. Unset = no organization is served by the platform env vendor.
 * Naming organizations with no CLEARINGHOUSE_VENDOR bound is refused at boot.
 */
export const CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV = "CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS";
const ORG_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True when the value is a comma-separated list of organization uuids: a blank value names no organization, but a blank ENTRY
 * (`,,`, a trailing comma) is a typo and is refused. The one definition: boot parsing (`parseFallbackOrgIds`) uses it too.
 */
export function isOrgIdList(raw: string): boolean {
  if (raw.trim().length === 0) return true;
  return raw.split(",").every((id) => ORG_ID_SHAPE.test(id.trim()));
}

/**
 * ADR-0110 D6 (amended, CW-AC-24) — the claims-billing gate's enforcement mode (the gate lives in ./claims-billing-gate.ts).
 * `enforce` is the default: an unset variable refuses a new-work request and holds a queued job. `shadow` (log-only: the
 * would-deny is recorded and the work goes ahead) and `off` (nothing evaluated) are deliberate choices, and a production
 * boot refuses either one without a written reason in CLAIMS_BILLING_LOG_ONLY_REASON (the boot also audits the mode).
 */
export const CLAIMS_BILLING_ENFORCEMENT_ENV = "CLAIMS_BILLING_ENFORCEMENT";
export const CLAIMS_BILLING_ENFORCEMENT_MODES = ["off", "shadow", "enforce"] as const;
export type ClaimsBillingEnforcementMode = (typeof CLAIMS_BILLING_ENFORCEMENT_MODES)[number];
export const DEFAULT_CLAIMS_BILLING_ENFORCEMENT: ClaimsBillingEnforcementMode = "enforce";
export const CLAIMS_BILLING_LOG_ONLY_REASON_ENV = "CLAIMS_BILLING_LOG_ONLY_REASON";
export const CLAIMS_BILLING_LOG_ONLY_REASON_MIN_LENGTH = 20;
export const CLAIMS_BILLING_LOG_ONLY_REASON_MAX_LENGTH = 200;

/** Parse the mode; unset → enforce; anything else than the three values throws (fail closed at boot). */
export function parseClaimsBillingEnforcement(
  env: Readonly<Record<string, string | undefined>>,
): ClaimsBillingEnforcementMode {
  const raw = env[CLAIMS_BILLING_ENFORCEMENT_ENV]?.trim().toLowerCase();
  if (!raw) return DEFAULT_CLAIMS_BILLING_ENFORCEMENT;
  if ((CLAIMS_BILLING_ENFORCEMENT_MODES as readonly string[]).includes(raw)) {
    return raw as ClaimsBillingEnforcementMode;
  }
  throw new Error(
    `${CLAIMS_BILLING_ENFORCEMENT_ENV} must be one of ${CLAIMS_BILLING_ENFORCEMENT_MODES.join(", ")} (got '${raw}')`,
  );
}

// The same shapes the clearinghouse free-text screen refuses (tenant-clearinghouse/screening.ts): an SSN, or an MBI (hyphens ignored).
const REASON_SSN_SHAPE = /(?<!\d)\d{3}[\s.-]?\d{2}[\s.-]?\d{4}(?!\d)/u;
const REASON_MBI_SHAPE =
  /(?<![0-9A-Z])[1-9][AC-HJ-NP-RT-Y][0-9AC-HJ-NP-RT-Y][0-9][AC-HJ-NP-RT-Y][0-9AC-HJ-NP-RT-Y][0-9][AC-HJ-NP-RT-Y]{2}[0-9]{2}(?![0-9A-Z])/iu;
const LOOKS_LIKE_IDENTIFIER_MARKER = "[withheld: looked like a patient identifier]";

function looksLikePatientIdentifier(text: string): boolean {
  return REASON_SSN_SHAPE.test(text) || REASON_MBI_SHAPE.test(text.replace(/-/g, ""));
}

/**
 * The operator's written reason for running the gate below `enforce`, or undefined when blank. Control characters become
 * spaces and the text is cut one character past the maximum (so an over-long reason is still seen as over-long), and a
 * reason shaped like an SSN or an MBI is replaced by a marker: this string ends up in an append-only audit row in every
 * environment, not only where production refuses it (`claimsBillingLogOnlyReasonProblem`).
 */
export function parseClaimsBillingLogOnlyReason(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const raw = env[CLAIMS_BILLING_LOG_ONLY_REASON_ENV]
    ?.replace(/\p{Cc}+/gu, " ")
    .trim()
    .slice(0, CLAIMS_BILLING_LOG_ONLY_REASON_MAX_LENGTH + 1);
  if (!raw) return undefined;
  return looksLikePatientIdentifier(raw) ? LOOKS_LIKE_IDENTIFIER_MARKER : raw;
}

/**
 * Why a deployment running the gate below `enforce` is refused, or null when it is fine (`enforce` needs no reason). The
 * reason is recorded in the boot audit row, so it names the decision and who owns the flip (a ticket id, a date), never
 * patient data.
 */
export function claimsBillingLogOnlyReasonProblem(
  mode: ClaimsBillingEnforcementMode,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (mode === "enforce") return null;
  const reason = parseClaimsBillingLogOnlyReason(env);
  if (!reason) {
    return `is required while ${CLAIMS_BILLING_ENFORCEMENT_ENV}=${mode}: say why the claims-billing gate is not enforcing (it is audited at every boot)`;
  }
  if (reason === LOOKS_LIKE_IDENTIFIER_MARKER) {
    return "must not look like a patient identifier (an SSN or an MBI): it is recorded in the audit trail";
  }
  if (
    reason.length < CLAIMS_BILLING_LOG_ONLY_REASON_MIN_LENGTH ||
    reason.length > CLAIMS_BILLING_LOG_ONLY_REASON_MAX_LENGTH
  ) {
    return `must be ${CLAIMS_BILLING_LOG_ONLY_REASON_MIN_LENGTH}-${CLAIMS_BILLING_LOG_ONLY_REASON_MAX_LENGTH} characters`;
  }
  return null;
}
/** Claim.MD webhook intake switch: only the exact value `true` turns it on (default off until a real delivery is seen). */
export const CLAIMMD_WEBHOOK_ENABLED_ENV = "CLAIMMD_WEBHOOK_ENABLED";
export function claimMdWebhookEnabled(env: EnvLike): boolean {
  return env[CLAIMMD_WEBHOOK_ENABLED_ENV] === "true";
}

/** `tenant:<org id>` names a tenant's OWN Claim.MD account in the evidence tables; the platform's reference may never take it. */
const TENANT_ACCOUNT_REFERENCE = /^tenant:/i;
const TENANT_REFERENCE_PROBLEM =
  "must not start with 'tenant:' (reserved for a tenant's own account)";

/**
 * The platform's Claim.MD account reference (trimmed), or undefined when unset. Throws on a `tenant:` value: the platform readers
 * would otherwise match a tenant's own evidence rows. Every boot site reads it through here.
 */
export function platformClaimMdAccountReference(env: EnvLike): string | undefined {
  const value = env.CLAIMMD_ACCOUNT_REFERENCE?.trim();
  if (value && TENANT_ACCOUNT_REFERENCE.test(value))
    throw new Error(`CLAIMMD_ACCOUNT_REFERENCE ${TENANT_REFERENCE_PROBLEM}`);
  return value || undefined;
}

/**
 * The cursor-signing key `buildServer` hands the route kit. Production fails closed when it is missing (the
 * strength rule is `assertProductionEnv`'s); dev/test return undefined and the kit signs with a process-local
 * random key.
 */
export function cursorSigningKeyFrom(env: EnvLike): string | undefined {
  const key = env.CURSOR_SIGNING_KEY?.trim();
  if (key) return key;
  if (env.NODE_ENV === "production") {
    throw new Error("CURSOR_SIGNING_KEY is required in production (pagination cursors are signed)");
  }
  return undefined;
}

/** One unmet production requirement. */
export interface EnvProblem {
  readonly key: string;
  readonly problem: string;
}

/** A required-in-production secret + an optional strength rule (returns a problem string, or null when OK). */
interface Requirement {
  readonly key: string;
  readonly rule?: (value: string, env: EnvLike) => string | null;
  /** A requirement may belong to an explicitly disabled integration capability. */
  readonly when?: (env: EnvLike) => boolean;
}

/**
 * Production integration switches are deliberately opt-out: an existing deployment keeps its
 * fail-closed contract until an operator explicitly writes `false`.  A bare missing gateway URL is
 * never interpreted as consent to disable a capability.
 */
export const M23_LAUNCH_GATEWAY_ENABLED_ENV = "M23_LAUNCH_GATEWAY_ENABLED";
export const M34_PROVISION_GATEWAY_ENABLED_ENV = "M34_PROVISION_GATEWAY_ENABLED";
export const FHIR_TOKEN_ENDPOINT_ENABLED_ENV = "FHIR_TOKEN_ENDPOINT_ENABLED";
/** M24 Oregon gateway gate. Explicit opt-in in every environment; an unset value must never bind a state
 * transport or start its workers. Configuration alone is not state certification. */
export const M24_LAUNCH_GATEWAY_ENABLED_ENV = "M24_LAUNCH_GATEWAY_ENABLED";

const INTEGRATION_SWITCHES = [
  M23_LAUNCH_GATEWAY_ENABLED_ENV,
  M34_PROVISION_GATEWAY_ENABLED_ENV,
  FHIR_TOKEN_ENDPOINT_ENABLED_ENV,
  M24_LAUNCH_GATEWAY_ENABLED_ENV,
] as const;

/**
 * Opt-in switch (default OFF) that lets a single-VPS deployment provision a tenant (`tenant.provision` ONLY) without the
 * external provision gateway: the platform KEK ring wraps the first DEK, object storage ensures the tenant prefixes, and the
 * first-admin invitation goes out through the M36 transactional-email provider. `tenant.shred`, storage destruction and
 * `tenant.dek_rotate` still need the gateway. Only the literal `true` turns it on, and it refuses to run beside a configured
 * gateway (one source of truth), so it is deliberately NOT one of the opt-out INTEGRATION_SWITCHES below.
 */
export const M34_LOCAL_PROVISIONING_ENABLED_ENV = "M34_LOCAL_PROVISIONING_ENABLED";

/** Whether local provisioning was asked for (exactly `true`; anything else, including unset, is off). */
export function localProvisioningEnabled(env: EnvLike): boolean {
  return env[M34_LOCAL_PROVISIONING_ENABLED_ENV]?.trim() === "true";
}

/** Whether a legacy opt-out production integration capability should be bound (defaults to true). */
export function integrationEnabled(
  env: EnvLike,
  key: (typeof INTEGRATION_SWITCHES)[number],
): boolean {
  return env[key]?.trim().toLowerCase() !== "false";
}

/** M24 is deliberately opt-in: preserve the environment as provided in all runtimes. */
export function withM24LaunchGatewayDefault(env: EnvLike): EnvLike {
  return env;
}

/**
 * Transactional email (Postmark, M36). Optional as a whole: with none of the credential vars set the provider
 * stays unbound and the link-delivery routes answer 503 (fail closed). But a PARTIAL configuration (a token with
 * no verified From, say) is a deploy mistake that would silently leave email unbound, so once any credential var
 * is set all three become required and shape-checked.
 */
const POSTMARK_CREDENTIAL_KEYS = [
  "POSTMARK_SERVER_TOKEN",
  "POSTMARK_FROM_ADDRESS",
  "POSTMARK_SENDER_VERIFIED",
] as const;
const postmarkConfigured = (env: EnvLike): boolean =>
  POSTMARK_CREDENTIAL_KEYS.some((k) => (env[k]?.trim() ?? "") !== "");
/** A bound provider is mandatory once local provisioning is on: the first-admin link has no other way to be delivered. */
const postmarkRequired = (env: EnvLike): boolean =>
  postmarkConfigured(env) || localProvisioningEnabled(env);

/**
 * A secret that is generated, never copied: long enough, and not the `.env.production.example` placeholder. The
 * placeholder is itself 32+ characters, so length alone would boot on a value the public repository publishes.
 */
const generatedSecretRule = (v: string): string | null =>
  v.length < 32
    ? "must be at least 32 characters"
    : /REPLACE_WITH/i.test(v)
      ? "is still the .env.production.example placeholder"
      : null;

/**
 * Optional per-module settings (ADR-0117, WP4): `legacy` (the default; the module's old dotted `v1.` format for new values) or `ring`
 * (the shared ring value under the tenant key ring, bound to the organisation, column and DEK version). New writes only; reads open
 * both. Each module has its own variable, so one module is switched on by itself. A typo is named here and again by the cipher.
 */
export const RING_SEAL_SCHEME_KEYS = [
  "M16_BEREAVEMENT_SEAL_SCHEME",
  "M18_EVV_COORDS_SEAL_SCHEME",
  "M20_FIELD_SAFETY_SEAL_SCHEME",
  "M22_CANDIDATE_VALUE_SEAL_SCHEME",
  "M29_INBOUND_SEAL_SCHEME",
  "M29_OUTBOUND_SEAL_SCHEME",
  "M30_CAHPS_SEAL_SCHEME",
  "M31_PORTAL_SEAL_SCHEME",
  "M32_AI_PAYLOAD_SEAL_SCHEME",
  "M8_HEARTHNOTE_SEAL_SCHEME",
] as const;

const REQUIREMENTS: readonly Requirement[] = [
  { key: "DATABASE_URL" },
  {
    key: "BETTER_AUTH_SECRET",
    rule: generatedSecretRule,
  },
  {
    key: "BETTER_AUTH_URL",
    rule: (v) => (/^https:\/\//.test(v) ? null : "must be an https:// origin"),
  },
  {
    key: "TRUSTED_ORIGINS",
    rule: (value) => {
      for (const origin of value.split(",").map((entry) => entry.trim())) {
        try {
          const parsed = new URL(origin);
          if (
            (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
            parsed.username !== "" ||
            parsed.password !== "" ||
            parsed.pathname !== "/" ||
            parsed.search !== "" ||
            parsed.hash !== "" ||
            origin.replace(/\/$/, "") !== parsed.origin
          ) {
            return "must contain exact HTTP(S) origins without paths, credentials or wildcards";
          }
        } catch {
          return "must contain exact HTTP(S) origins without paths, credentials or wildcards";
        }
      }
      return null;
    },
  },
  {
    // ADR-0049 D2 — optional: unset is single-host mode. Set, it must be a bare domain AND the passkey RP id must be
    // that same domain (ADR-0049 D4: a WebAuthn RP id may be a registrable suffix of the origin, so one registration
    // works on every tenant host; any other value would silently break passkeys on tenant hosts).
    key: "TENANT_BASE_DOMAIN",
    when: (env) => Boolean(env.TENANT_BASE_DOMAIN?.trim()),
    rule: (value, env) => {
      const domain = value.trim().toLowerCase();
      if (
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
          domain,
        )
      ) {
        return "must be a bare domain such as chartwarden.com";
      }
      return env.PASSKEY_RP_ID?.trim().toLowerCase() === domain
        ? null
        : "PASSKEY_RP_ID must equal TENANT_BASE_DOMAIN";
    },
  },
  {
    // CW-AC-22 — optional: unset leaves the platform console reachable from any address. Set, every entry must be an IP or CIDR (never
    // /0, a keyword or a hostname), because a list the guard cannot read refuses the whole console; and `request.ip` must be the
    // real client, which only a valid TRUSTED_PROXY_CIDRS behind the reverse proxy gives (else it is the proxy's own address).
    key: PLATFORM_CONSOLE_ALLOWED_CIDRS_ENV,
    when: (env) => Boolean(env[PLATFORM_CONSOLE_ALLOWED_CIDRS_ENV]?.trim()),
    rule: (value, env) => {
      const policy = parsePlatformConsolePolicy(value);
      if (policy.kind === "closed") {
        return `must be a comma-separated list of IP addresses or CIDRs (no /0; outside private ranges nothing wider than a /24, or a /48 for IPv6); not usable: ${policy.invalid.join(", ")}`;
      }
      const trusted = inspectTrustedProxies(env.TRUSTED_PROXY_CIDRS);
      if (!trusted.valid) {
        return "needs a valid TRUSTED_PROXY_CIDRS: without it request.ip is the reverse proxy's own address, not the operator's";
      }
      // A trusted range wider than the proxy lets any client inside it write its own X-Forwarded-For, so the address the list is checked
      // against is whatever that client says. (Private ranges such as the docker bridge's 172.16.0.0/12 pass: narrow them in the runbook.)
      const wide = trusted.entries.filter(isCidrTooWide);
      return wide.length === 0
        ? null
        : `TRUSTED_PROXY_CIDRS names ranges far wider than a proxy (${wide.join(", ")}): any client inside them could choose its own address`;
    },
  },
  {
    key: "MOBILE_AUTH_TRUSTED_ORIGINS",
    when: (env) => Boolean(env.MOBILE_AUTH_TRUSTED_ORIGINS?.trim()),
    rule: (value) =>
      value
        .split(",")
        .map((entry) => entry.trim())
        .every(
          (origin) =>
            /^[a-z][a-z0-9+.-]*:\/\/$/i.test(origin) &&
            !/^https?:/i.test(origin) &&
            !/^exp:/i.test(origin),
        )
        ? null
        : "must contain exact custom schemes such as chartwarden://; exp://, HTTP(S), paths and wildcards are forbidden",
  },
  {
    // M24 §8.7 — the master KEK for state trading-partner secrets (client secret / SFTP key). Required in
    // production: without it a credential write fails closed, so Medicaid submission could never be
    // configured — better to refuse to boot than to serve a billing surface that cannot store its secrets.
    key: "M24_CREDENTIAL_ENCRYPTION_KEY",
    rule: (v) => {
      try {
        return Buffer.from(v, "base64").length === 32 ? null : "must decode to 32 base64 bytes";
      } catch {
        return "must be valid base64";
      }
    },
  },
  {
    // M23 (migration 1436) — optional: the DERIVED fingerprint subkeys of earlier M24_CREDENTIAL_ENCRYPTION_KEY values (never a
    // KEK; scripts/m23-derive-fingerprint-subkey.ts), read only to fingerprint clearinghouse credentials under the keys older
    // reservations used. Set, every entry must be a strict 32-byte key (the cipher's own reader), and none the current KEK itself.
    key: "M23_CLEARINGHOUSE_RETIRED_FINGERPRINT_KEYS",
    when: (env) => Boolean(env.M23_CLEARINGHOUSE_RETIRED_FINGERPRINT_KEYS?.trim()),
    rule: (value, env) => {
      const keys = parseStrictKeyList(value);
      if (!keys) return STRICT_KEY_LIST_PROBLEM;
      const current = env.M24_CREDENTIAL_ENCRYPTION_KEY?.trim();
      if (current && keys.some((k) => k.toString("base64") === current))
        return "must hold derived fingerprint subkeys, never the M24_CREDENTIAL_ENCRYPTION_KEY itself";
      return null;
    },
  },
  {
    // ADR-0034 §3 — `<base64 32 bytes>` (a bare key, id `legacy`) or `<keyId>:<base64 32 bytes>`; see two-factor-env.ts.
    key: "TWO_FACTOR_ENCRYPTION_KEY",
    rule: (v) => twoFactorActiveKeyProblem(v),
  },
  {
    // Optional: the keys a rotation retired, read-only, so rows sealed under them still open until they are re-sealed.
    key: "TWO_FACTOR_ENCRYPTION_KEY_RETIRED",
    when: (env) => Boolean(env.TWO_FACTOR_ENCRYPTION_KEY_RETIRED?.trim()),
    rule: (v, env) => twoFactorRetiredKeysProblem(v, env.TWO_FACTOR_ENCRYPTION_KEY),
  },
  {
    // Optional: `legacy` (the default; new rows in the old format) or `ring` (new rows in the ring envelope + re-seal on sign-in).
    key: "TWO_FACTOR_SEAL_SCHEME",
    when: (env) => Boolean(env.TWO_FACTOR_SEAL_SCHEME?.trim()),
    rule: (v) => twoFactorSealSchemeProblem(v),
  },
  {
    // Optional: `legacy` (the default; the old trading-partner credential format) or `ring` (the tenant key ring). The boot assertion
    // in 24-billing-medicaid/credential-cipher.ts adds what `ring` needs (M34_TENANT_KEK, DATABASE_PLATFORM_URL); a typo is named here.
    key: "M24_CREDENTIAL_SEAL_SCHEME",
    when: (env) => Boolean(env.M24_CREDENTIAL_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  ...RING_SEAL_SCHEME_KEYS.map(
    (key): Requirement => ({
      key,
      when: (env) => Boolean(env[key]?.trim()),
      rule: (v) => {
        const scheme = v.trim().toLowerCase();
        return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
      },
    }),
  ),
  {
    // Optional: `legacy` (the default; the old format of the stored MAC-portal and clearinghouse secrets) or `ring` (the tenant key
    // ring). The boot assertion in 23-billing-medicare/secret-ring.ts adds what `ring` needs (M34_TENANT_KEK, DATABASE_PLATFORM_URL,
    // the legacy key); a typo is named here.
    key: "M23_SECRET_SEAL_SCHEME",
    when: (env) => Boolean(env.M23_SECRET_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // Optional: `legacy` (the default; stored webhook payloads in the old v1 format) or `bound` (v2: key id, event id and vendor in the
    // AAD). Shared by the M23 Claim.MD receipts and the M35 Stripe events; reads understand both whatever it says.
    key: "WEBHOOK_PAYLOAD_SEAL_SCHEME",
    when: (env) => Boolean(env.WEBHOOK_PAYLOAD_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "bound" ? null : "must be 'legacy' or 'bound'";
    },
  },
  {
    // Optional: `true` (the default) or `false`. `false` refuses to open a stored `v1.` webhook payload (both vendors), so the formats
    // it writes must all be `v2.`: it needs WEBHOOK_PAYLOAD_SEAL_SCHEME=bound.
    key: "WEBHOOK_PAYLOAD_ACCEPT_V1",
    when: (env) => Boolean(env.WEBHOOK_PAYLOAD_ACCEPT_V1?.trim()),
    rule: (v, env) => {
      const accept = v.trim().toLowerCase();
      if (accept === "true") return null;
      if (accept !== "false") return "must be 'true' or 'false'";
      return env.WEBHOOK_PAYLOAD_SEAL_SCHEME?.trim().toLowerCase() === "bound"
        ? null
        : "'false' needs WEBHOOK_PAYLOAD_SEAL_SCHEME=bound";
    },
  },
  {
    // Optional: `legacy` (the default; new `provider_entity.tax_id_encrypted` values in the old `v2.` dotted format) or `ring` (the shared seal envelope
    // under the tenant key ring, bound to the organisation, the provider entity and the DEK version). New writes only; reads open both.
    key: "M2_TAX_ID_SEAL_SCHEME",
    when: (env) => Boolean(env.M2_TAX_ID_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // Optional: `legacy` (the default; new `patient_identifier.value_encrypted` values in the old 0x01 envelope) or `ring` (the shared seal envelope under
    // the tenant key ring, bound to the organisation, the identifier row, the kind and the DEK version). New writes only; reads open both.
    key: "M5_IDENTIFIER_SEAL_SCHEME",
    when: (env) => Boolean(env.M5_IDENTIFIER_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // Optional: `legacy` (the default; new Claim.MD evidence billing TINs in the old `v1.` dotted format) or `ring` (the shared seal envelope under the
    // tenant key ring, bound to the evidence row, provider entity, attempt and DEK version). New writes only; reads open both.
    key: "M23_CLAIMMD_EVIDENCE_SEAL_SCHEME",
    when: (env) => Boolean(env.M23_CLAIMMD_EVIDENCE_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // Optional: `legacy` (the default; new tenant Claim.MD inbox batches in the old nonce-first layout) or `ring` (the shared seal envelope under the tenant
    // key ring, bound to the batch row, account, usage, cursor and DEK version). New writes only; reads open both.
    key: "M23_CLAIMMD_INBOX_SEAL_SCHEME",
    when: (env) => Boolean(env.M23_CLAIMMD_INBOX_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // Optional: `legacy` (the default; new Claim.MD protected payloads as `v1.`) or `bound` (`v2.`: the shared seal envelope under a per-purpose subkey of the
    // secret-manager ring key, bound to the purpose, key id, stream and item). New writes only; reads open both.
    key: "CLAIMMD_PAYLOAD_SEAL_SCHEME",
    when: (env) => Boolean(env.CLAIMMD_PAYLOAD_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "bound" ? null : "must be 'legacy' or 'bound'";
    },
  },
  {
    // Optional: whole days after which a processed Stripe webhook event's sealed payload is cleared. Unset keeps every payload.
    key: "STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS",
    when: (env) => Boolean(env.STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS?.trim()),
    rule: (v) => stripePayloadRetentionProblem(v),
  },
  {
    // Optional: `legacy` (the default; stored DoseSpot webhook bodies in the old v1 format) or `bound` (v2: the receipt row id, the
    // organisation, the column and the DEK version in the AAD). Applies to new writes only; reads understand both.
    key: "DOSESPOT_WEBHOOK_SEAL_SCHEME",
    when: (env) => Boolean(env.DOSESPOT_WEBHOOK_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "bound" ? null : "must be 'legacy' or 'bound'";
    },
  },
  {
    // Optional: `legacy` (the default; the sealed DoseSpot clinic credential in the old `v1.` format) or `ring` (the shared seal envelope under
    // the tenant key ring, bound to the organisation, environment, clinic and DEK version). New writes only; reads open both.
    key: "DOSESPOT_CLINIC_SECRET_SEAL_SCHEME",
    when: (env) => Boolean(env.DOSESPOT_CLINIC_SECRET_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // Optional: `legacy` (the default; the M26 PS&R raw-file object in the old `v1.` format) or `ring` (`v2.`: the shared seal envelope under the
    // tenant key ring, bound to the organisation, the object key and the DEK version). New writes only; reads open both.
    key: "M26_PSR_SEAL_SCHEME",
    when: (env) => Boolean(env.M26_PSR_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // Optional: `legacy` (the default; new `patient_pseudonym_key` rows in the old 0x01 envelope) or `bound` (the shared seal envelope, 0x80, bound
    // to the KEK id, the key epoch and the column). New writes only; reads open both.
    key: "M35_PSEUDONYM_SEAL_SCHEME",
    when: (env) => Boolean(env.M35_PSEUDONYM_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "bound" ? null : "must be 'legacy' or 'bound'";
    },
  },
  {
    // Optional: `legacy` (the default; new message bodies, drafts, scheduled sends and poll labels in the 0x01 envelope under the key derived from
    // MESSAGING_ENCRYPTION_KEY) or `ring` (the 0x02 key-ring envelope under the tenant's M34 DEK, which also needs M34_TENANT_KEK and DATABASE_PLATFORM_URL,
    // checked at boot by assertM36BodyBootEnv). New writes only; reads open both.
    key: "M36_BODY_SEAL_SCHEME",
    when: (env) => Boolean(env.M36_BODY_SEAL_SCHEME?.trim()),
    rule: (v) => {
      const scheme = v.trim().toLowerCase();
      return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
    },
  },
  {
    // TASK-008/SEC-001 — the §7.4 witness-attestation HMAC secret (M13 emar-route-service-db.ts). Raw
    // HMAC key material (not base64), so the length rule mirrors BETTER_AUTH_SECRET, not the base64 KEKs.
    key: "M13_WITNESS_SIGNING_KEY",
    rule: (v) => (v.length < 32 ? "must be at least 32 characters" : null),
  },
  {
    // M18 offline-capture canonical payload HMAC. Keep this key for at least the receipt lifetime;
    // replacing it in place would make comparison of historical replays impossible.
    key: "EVV_OFFLINE_FINGERPRINT_KEY",
    rule: (v) => (v.length < 32 ? "must be at least 32 characters" : null),
  },
  {
    // TASK-010/SEC-005 — required so BullMQ workers (outbox dispatcher, cron jobs) actually run in
    // production instead of silently not constructing (index.ts today only warns when unset).
    key: "REDIS_URL",
    rule: (v) => {
      if (!/^rediss?:\/\//.test(v)) return "must be a redis:// or rediss:// URL";
      // Valkey requires a password (deploy/production/compose.yml puts VALKEY_PASSWORD in this URL); a boot
      // without one would run every queue, rate-limit counter and replay guard against an unauthenticated store.
      let password = "";
      try {
        password = new URL(v).password;
      } catch {
        return "must be a valid redis:// or rediss:// URL";
      }
      return password === ""
        ? "must carry the Valkey password (redis://:<password>@host:6379; compose builds it from VALKEY_PASSWORD in .env.production)"
        : null;
    },
  },
  // M22 document uploads contain untrusted clinical files. Production code unconditionally requires
  // scanning; these endpoint requirements ensure its M22-owned clamd adapter can bind at boot.
  { key: "CLAMD_HOST" },
  {
    key: "CLAMD_PORT",
    when: (env) => env.CLAMD_PORT !== undefined,
    rule: (v) => {
      const port = Number(v);
      return Number.isSafeInteger(port) && port >= 1 && port <= 65_535
        ? null
        : "must be an integer from 1 to 65535";
    },
  },
  // ADR-0053 amendment 2026-11-04: the Claim.MD account key and which account it opens (test or production).
  {
    key: "CLAIMMD_ACCOUNT_KEY",
    when: (env) => env[CLEARINGHOUSE_VENDOR_ENV]?.trim() === "claimmd",
  },
  {
    key: "CLAIMMD_ACCOUNT_REFERENCE",
    rule: (v) =>
      TENANT_ACCOUNT_REFERENCE.test(v)
        ? TENANT_REFERENCE_PROBLEM
        : /^[A-Za-z0-9._:-]{1,128}$/.test(v)
          ? null
          : "must be a stable non-secret account reference",
    when: (env) => env[CLEARINGHOUSE_VENDOR_ENV]?.trim() === "claimmd",
  },
  {
    key: "CLAIM_PREVIEW_INTEGRITY_KEY",
    rule: (v) => (v.length < 32 ? "must contain at least 32 characters" : null),
    when: (env) => env[CLEARINGHOUSE_VENDOR_ENV]?.trim() === "claimmd",
  },
  {
    key: "CLAIMMD_M23_PAYER_ROUTES",
    rule: (v) => {
      try {
        return Array.isArray(JSON.parse(v)) && JSON.parse(v).length > 0
          ? null
          : "must be a non-empty JSON array of scoped effective-dated payer routes";
      } catch {
        return "must be valid JSON containing scoped effective-dated payer routes";
      }
    },
    when: (env) => env[CLEARINGHOUSE_VENDOR_ENV]?.trim() === "claimmd",
  },
  {
    key: "CLAIMMD_ACCOUNT_USAGE",
    rule: (v) => (v === "test" || v === "production" ? null : "must be 'test' or 'production'"),
    when: (env) => env[CLEARINGHOUSE_VENDOR_ENV]?.trim() === "claimmd",
  },
  // Claim.MD webhook intake (ADR-0053 amendment, D7). Off unless CLAIMMD_WEBHOOK_ENABLED=true; once on it needs the
  // account key (the HMAC key), its usage, and the 32-byte key that encrypts each stored event at rest.
  {
    key: CLAIMMD_WEBHOOK_ENABLED_ENV,
    rule: (v) => (v === "true" || v === "false" ? null : "must be 'true' or 'false'"),
    when: (env) =>
      env[CLAIMMD_WEBHOOK_ENABLED_ENV] !== undefined && env[CLAIMMD_WEBHOOK_ENABLED_ENV] !== "",
  },
  {
    key: "CLAIMMD_ACCOUNT_KEY",
    when: (env) =>
      claimMdWebhookEnabled(env) && env[CLEARINGHOUSE_VENDOR_ENV]?.trim() !== "claimmd",
  },
  {
    key: "CLAIMMD_ACCOUNT_USAGE",
    rule: (v) => (v === "test" || v === "production" ? null : "must be 'test' or 'production'"),
    when: (env) =>
      claimMdWebhookEnabled(env) && env[CLEARINGHOUSE_VENDOR_ENV]?.trim() !== "claimmd",
  },
  {
    key: "CLAIMMD_WEBHOOK_PAYLOAD_KEY",
    rule: (v) => (Buffer.from(v, "base64").length === 32 ? null : "must decode to 32 base64 bytes"),
    when: claimMdWebhookEnabled,
  },
  {
    key: "M23_X12_GATEWAY_URL",
    rule: (v) => (/^https:\/\//.test(v) ? null : "must be an https:// URL"),
    when: (env) => integrationEnabled(env, M23_LAUNCH_GATEWAY_ENABLED_ENV),
  },
  {
    key: "M23_X12_GATEWAY_TOKEN",
    rule: (v) => (v.length < 32 ? "must be at least 32 characters" : null),
    when: (env) => integrationEnabled(env, M23_LAUNCH_GATEWAY_ENABLED_ENV),
  },
  {
    key: "M23_MAC_GATEWAY_URL",
    rule: (v) => (/^https:\/\//.test(v) ? null : "must be an https:// URL"),
    when: (env) => integrationEnabled(env, M23_LAUNCH_GATEWAY_ENABLED_ENV),
  },
  {
    key: "M23_MAC_GATEWAY_TOKEN",
    rule: (v) => (v.length < 32 ? "must be at least 32 characters" : null),
    when: (env) => integrationEnabled(env, M23_LAUNCH_GATEWAY_ENABLED_ENV),
  },
  {
    key: "M34_PROVISION_GATEWAY_URL",
    rule: (v) => (/^https:\/\//.test(v) ? null : "must be an https:// URL"),
    when: (env) => integrationEnabled(env, M34_PROVISION_GATEWAY_ENABLED_ENV),
  },
  {
    key: "M34_PROVISION_GATEWAY_TOKEN",
    rule: (v) => (v.length < 32 ? "must be at least 32 characters" : null),
    when: (env) => integrationEnabled(env, M34_PROVISION_GATEWAY_ENABLED_ENV),
  },
  {
    // The first-admin link base: used by the gateway path AND by local provisioning (M34_LOCAL_PROVISIONING_ENABLED).
    // The reserved-placeholder check that runs on every requirement rejects the `.example.invalid` host in both cases.
    key: "M34_INVITATION_ACCEPT_URL",
    rule: (v) => (/^https:\/\//.test(v) ? null : "must be an https:// URL"),
    when: (env) =>
      integrationEnabled(env, M34_PROVISION_GATEWAY_ENABLED_ENV) || localProvisioningEnabled(env),
  },
  // Local provisioning (M34_LOCAL_PROVISIONING_ENABLED=true) also needs object storage for the tenant prefixes. Redis,
  // DATABASE_PLATFORM_URL and the M34_TENANT_KEK ring are already unconditional production requirements, and the
  // POSTMARK_* trio becomes mandatory through `postmarkRequired`.
  {
    key: "OBJECT_STORE_ENDPOINT",
    when: localProvisioningEnabled,
  },
  {
    key: "OBJECT_STORE_ACCESS_KEY",
    when: localProvisioningEnabled,
  },
  {
    key: "OBJECT_STORE_SECRET_KEY",
    when: localProvisioningEnabled,
  },
  {
    // F-035 (#95) — the absolute URL of M28's `/fhir/oauth2/token`, which is the `aud` every SMART
    // Backend Services client assertion must carry. Required in production while the assertion flow is
    // enabled; disabling it makes that flow fail closed with 503 rather than accepting an unbound audience.
    key: "FHIR_TOKEN_ENDPOINT_URL",
    rule: (v) => (/^https:\/\//.test(v) ? null : "must be an https:// URL"),
    when: (env) => integrationEnabled(env, FHIR_TOKEN_ENDPOINT_ENABLED_ENV),
  },
  {
    key: "POSTMARK_SERVER_TOKEN",
    rule: (v) => (v.length < 16 ? "must be the Postmark server API token" : null),
    when: postmarkRequired,
  },
  {
    key: "POSTMARK_FROM_ADDRESS",
    rule: (v) => {
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v)) return "must be a bare email address";
      const domain = v.slice(v.indexOf("@") + 1);
      return isReservedPlaceholderHost(domain)
        ? `must not use an RFC 2606 reserved domain (${domain}) - a sender on it can never be verified`
        : null;
    },
    when: postmarkRequired,
  },
  {
    // The operator's attestation that the From address has a verified sender signature / domain in Postmark.
    key: "POSTMARK_SENDER_VERIFIED",
    rule: (v) => (v === "true" ? null : "must be 'true' once the sender signature is verified"),
    when: postmarkRequired,
  },
  {
    // GAP-096 — declares a single-tenant deployment, where M32 lets a tenant `clinical_safety_lead` act as
    // AI Safety Owner. Optional (unset = multi-tenant, the safe default); a SET value must be exactly
    // `true`/`false`, so a typo such as `TRUE` or `yes` refuses the boot instead of silently reading as
    // multi-tenant on a deployment that meant otherwise.
    key: "CHARTWARDEN_SINGLE_TENANT_DEPLOYMENT",
    rule: (v) => (v === "true" || v === "false" ? null : "must be 'true' or 'false'"),
    when: (env) => env.CHARTWARDEN_SINGLE_TENANT_DEPLOYMENT !== undefined,
  },
  {
    // GAP-055 follow-up (ADR-0035) — require a valid device attestation and bind M18 EVV capture to the
    // session's device. Optional (unset = NOT enforced: no attested client exists yet, so enforcing would 403
    // every production capture); a SET value must be exactly `true`/`false`, so a typo such as `TRUE` refuses
    // the boot instead of silently leaving the control off on a deployment that meant to turn it on.
    key: "EVV_DEVICE_ATTESTATION_ENFORCED",
    rule: (v) => (v === "true" || v === "false" ? null : "must be 'true' or 'false'"),
    when: (env) => env.EVV_DEVICE_ATTESTATION_ENFORCED !== undefined,
  },
  {
    // ADR-0107 - lets a template marked "pending legal review" (a draft Consent to Treat) be signed. For a dev or demo tenant only: a
    // production boot must not carry it, so it refuses unless unset or exactly `false`.
    key: "PORTAL_ALLOW_UNREVIEWED_TEMPLATES",
    rule: (v) =>
      v === "false"
        ? null
        : "must be unset or 'false' in production (it lets a draft consent be signed)",
    when: (env) =>
      env.PORTAL_ALLOW_UNREVIEWED_TEMPLATES !== undefined &&
      env.PORTAL_ALLOW_UNREVIEWED_TEMPLATES !== "",
  },
  {
    // GAP-009 — closed registration. `true`/`false` only (a typo must refuse the boot, not silently read as
    // the default). Unset: strict in production, open in dev (the seeds sign users up without an invite).
    key: "CHARTWARDEN_SIGNUP_REQUIRES_INVITE",
    rule: (v) => (v === "true" || v === "false" ? null : "must be 'true' or 'false'"),
    when: (env) => env.CHARTWARDEN_SIGNUP_REQUIRES_INVITE !== undefined,
  },
  {
    // TASK-010/OPS-010 — the platform-scoped DB connection (M34/M35/outbox dispatcher). Presence-only,
    // like DATABASE_URL: format is a connection string, not something to pattern-match here.
    key: "DATABASE_PLATFORM_URL",
  },
  {
    // TASK-010/SEC-005 — WebAuthn relying-party id for the Better Auth passkey plugin
    // (packages/auth/src/identity/auth.ts). Unset previously fell through to a hardcoded "localhost".
    key: "PASSKEY_RP_ID",
  },
  {
    // TASK-010/SEC-005 — WebAuthn relying-party id for the step-up re-auth ceremony
    // (02-identity/routes/session-step-up.ts). A DIFFERENT var from PASSKEY_RP_ID (both are real,
    // independently-read WebAuthn RP ids in this codebase) with the same "localhost" fallback bug.
    key: "WEBAUTHN_RP_ID",
  },
  {
    // TASK-010/SEC-005 — the messaging body-encryption KEK (packages/messaging/src/crypto/body-crypto.ts),
    // which today only fails closed LAZILY on first use. Same base64/32-byte shape as its own local check.
    key: "MESSAGING_ENCRYPTION_KEY",
    rule: (v) => {
      try {
        return Buffer.from(v, "base64").length === 32 ? null : "must decode to 32 base64 bytes";
      } catch {
        return "must be valid base64";
      }
    },
  },
  {
    // TASK-010/SEC-005 — the secret every pagination cursor is HMAC-signed with (the route kit,
    // `@chartwarden/shared/route-kit`, configured by `buildServer` via `cursorSigningKeyFrom`). Production
    // refuses to boot without it; dev/test sign with a process-local random key instead.
    key: "CURSOR_SIGNING_KEY",
    rule: generatedSecretRule,
  },
  {
    // TASK-010/OPS-010 — the trusted-proxy CIDR allowlist (bootstrap/index.ts parseTrustedProxies).
    // Unset today, Fastify's trustProxy is `false` (fails open to "trust no proxy", not a boot failure) —
    // in production behind a load balancer that silently breaks client-IP-derived rate limiting/audit.
    key: "TRUSTED_PROXY_CIDRS",
  },
  {
    // #105 — the platform KEK that wraps every tenant's DEK (`bootstrap/tenant-kek.ts`, ADR-0045). The
    // root of M34's §3.5 key envelope: unset, `dekForOrg` refuses for every org, and with it every
    // consumer of per-tenant encryption — M8's signed HearthNote narrative, M27's raw payload ciphers,
    // M29's stored HL7 payloads, M31's portal contact ciphers, M39's consent notes. Shaped
    // `<kekId>:<base64 32 bytes>` rather than a bare key because the id is stored beside every wrapped
    // DEK (`tenant_key_ring.current_dek_kek_id`) and is what makes a KEK rotation resolvable.
    key: "M34_TENANT_KEK",
    rule: (v) => {
      const sep = v.indexOf(":");
      if (sep <= 0) return "must be '<kekId>:<base64 32-byte key>'";
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(v.slice(0, sep))) {
        return "kekId must be 1-64 chars of [A-Za-z0-9._-]";
      }
      try {
        return Buffer.from(v.slice(sep + 1), "base64").length === 32
          ? null
          : "key must decode to 32 base64 bytes";
      } catch {
        return "key must be valid base64";
      }
    },
  },
  {
    // F-172 (#248) — the platform KEK that wraps M35's platform-singleton `patient_pseudonym_key`
    // (`packages/subscription-billing/src/pseudonym/key-envelope.ts`). A SEPARATE secret from
    // `M34_TENANT_KEK` (different key, different AAD, never interchangeable) — unset, `activeKey()`
    // refuses per-delivery rather than silently pseudonymizing under a derived/zero key, so the D6
    // `m2.session.created` / `m5.patient.{deceased,merged}` consumers dead-letter loudly instead of
    // writing a wrong-key pseudonym into `patient_active_period`/`user_active_period`. Same
    // `<kekId>:<base64 32 bytes>` shape as `M34_TENANT_KEK` for the same reason (the id travels beside
    // the wrapped ciphertext in `patient_pseudonym_key.key_kms_ref`).
    key: "M35_PSEUDONYM_KEY_KEK",
    rule: (v) => {
      const sep = v.indexOf(":");
      if (sep <= 0) return "must be '<kekId>:<base64 32-byte key>'";
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(v.slice(0, sep))) {
        return "kekId must be 1-64 chars of [A-Za-z0-9._-]";
      }
      try {
        return Buffer.from(v.slice(sep + 1), "base64").length === 32
          ? null
          : "key must decode to 32 base64 bytes";
      } catch {
        return "key must be valid base64";
      }
    },
  },
  {
    // TASK-013/ARCH-008 — the shared secret an internal (non-interactive) caller presents to
    // authenticate as a system principal (`bootstrap/plugins/authenticate.ts`), the only way
    // `requireSystemPrincipal()`-gated routes (M23 #39/#40, M15's `/internal/...` seams) become
    // reachable. Required in production for the same reason as M13_WITNESS_SIGNING_KEY: without it
    // the feature the fix ships is silently inert (those routes stay permanently 403), which is safe
    // but should be a deliberate deploy choice, not an unset-and-forgotten secret.
    key: "INTERNAL_SERVICE_TOKEN",
    rule: generatedSecretRule,
  },
];

/**
 * Hostnames reserved by RFC 2606 to never resolve to anything real. `.invalid` (§2) exists so that a
 * name is *guaranteed* to fail resolution; `.test` (§2) is reserved for testing; `example.com`/`.net`/
 * `.org` and the `.example` TLD (§2, §3) are reserved for documentation. None of them can be a working
 * production endpoint anywhere, for anyone.
 *
 * Deliberately NOT here: `localhost` and loopback literals. A single-host deployment that runs Postgres
 * or an object store beside the API and addresses it as `localhost` is doing something ordinary and
 * correct, and rejecting that would break real deployments to catch a mistake this rule already catches.
 */
const RESERVED_HOST_NAMES: readonly string[] = [
  "invalid",
  "example",
  "test",
  "example.com",
  "example.net",
  "example.org",
];

/**
 * Is this hostname one RFC 2606 guarantees is not real? Matches the reserved name itself or any
 * subdomain of it, on a LABEL boundary — `notexample.com` merely ends with the characters of
 * `example.com` and is somebody's real domain, so a bare `endsWith` would reject it.
 */
export function isReservedPlaceholderHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (host.length === 0) return false;
  return RESERVED_HOST_NAMES.some((name) => host === name || host.endsWith(`.${name}`));
}

/**
 * Pull every hostname out of a config value. A value may be a URL (`https://gw.example.invalid/x`), a
 * connection string (`postgresql://u:p@host:5432/db`), a comma- or space-separated origin list
 * (`TRUSTED_ORIGINS`), or a bare host (`PASSKEY_RP_ID`). Anything that is neither parses to no host and
 * contributes nothing — a base64 key or a hex token has no dots and cannot be mistaken for a hostname.
 */
export function hostnamesIn(value: string): string[] {
  const hosts: string[] = [];
  for (const part of value.split(/[,\s]+/).filter(Boolean)) {
    try {
      const { hostname } = new URL(part);
      if (hostname) {
        hosts.push(hostname);
        continue;
      }
    } catch {
      // Not a URL — fall through to the bare-hostname shape below.
    }
    if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\.?$/i.test(part)) {
      hosts.push(part);
    }
  }
  return hosts;
}

/**
 * The placeholder problem for one value, or null. Applied to EVERY requirement rather than only the
 * ones whose rule mentions a URL: the point is that `.env.example` ships reserved hosts in four values
 * and the per-key rules ask only for `https://`, so a copied example file passes production validation
 * intact and the stack boots "validated" against hosts DNS is guaranteed never to answer (#115).
 */
export function reservedPlaceholderProblem(value: string): string | null {
  const reserved = hostnamesIn(value).filter(isReservedPlaceholderHost);
  if (reserved.length === 0) return null;
  const names = [...new Set(reserved)].join(", ");
  return `must not use an RFC 2606 reserved host (${names}) — these never resolve, so this looks like an unedited .env.example placeholder`;
}

/**
 * F-181 — switches that exist ONLY for non-production use and must be ABSENT in production. A production
 * deployment that carries one is misconfigured in the dangerous direction, so the boot refuses rather than
 * trusting the runtime guard alone (the M29 outbound worker and inbound listener also ignore `M29_ALLOW_MLLP_PLAIN` in
 * production — this makes the mistake loud instead of silently inert).
 */
const FORBIDDEN_IN_PRODUCTION: readonly { readonly key: string; readonly problem: string }[] = [
  {
    key: "M29_ALLOW_MLLP_PLAIN",
    problem:
      "must not be set in production — it opts an HL7 feed (outbound sender or inbound listener) into cleartext `mllp_plain` (PHI on the wire) and is honoured only in non-production environments",
  },
];

/**
 * CW-AC-45 - the server-side MFA matrix is enforced unless `CHARTWARDEN_MFA_ENFORCEMENT` is exactly `false`
 * (`resolveMfaEnforcement` in `@chartwarden/auth`; this bootstrap file may not import it, so the literals are
 * mirrored here and `env-validation.test.ts` pins them to the source). Relaxing it in production without a recorded
 * reason is refused at boot: a silent opt-out of the privileged-factor control is the thing this refuses.
 */
export const MFA_ENFORCEMENT_ENV = "CHARTWARDEN_MFA_ENFORCEMENT";
export const MFA_RELAXATION_REASON_ENV = "CHARTWARDEN_MFA_RELAXATION_REASON";
export const MFA_RELAXATION_REASON_MIN_LENGTH = 12;

/**
 * M34_LOCAL_PROVISIONING_ENABLED: a set value must be exactly `true`/`false` (a typo must refuse the boot, not silently
 * read as off), and `true` never runs beside the external gateway. The gateway switch is opt-out (unset = enabled), so
 * the operator must write `M34_PROVISION_GATEWAY_ENABLED=false` to choose the local path: one source of truth, no
 * implicit precedence between two delivery paths for the same invitation.
 */
function localProvisioningProblems(env: EnvLike): EnvProblem[] {
  const raw = env[M34_LOCAL_PROVISIONING_ENABLED_ENV]?.trim();
  if (raw && raw !== "true" && raw !== "false") {
    return [{ key: M34_LOCAL_PROVISIONING_ENABLED_ENV, problem: "must be 'true' or 'false'" }];
  }
  if (localProvisioningEnabled(env) && integrationEnabled(env, M34_PROVISION_GATEWAY_ENABLED_ENV)) {
    return [
      {
        key: M34_LOCAL_PROVISIONING_ENABLED_ENV,
        problem: `cannot be combined with the external provision gateway: set ${M34_PROVISION_GATEWAY_ENABLED_ENV}=false to provision locally`,
      },
    ];
  }
  return [];
}

function mfaRelaxationProblems(env: EnvLike): EnvProblem[] {
  if (env[MFA_ENFORCEMENT_ENV] !== "false") return [];
  const reason = env[MFA_RELAXATION_REASON_ENV]?.trim() ?? "";
  if (reason.length >= MFA_RELAXATION_REASON_MIN_LENGTH) return [];
  return [
    {
      key: MFA_RELAXATION_REASON_ENV,
      problem: `is required (at least ${MFA_RELAXATION_REASON_MIN_LENGTH} characters: the change ticket and why) when ${MFA_ENFORCEMENT_ENV}=false relaxes the second-factor matrix in production; the boot audits the relaxation as m2.auth.mfa_enforcement_relaxed`,
    },
  ];
}

/**
 * Image metadata stripping is ON unless `IMAGE_METADATA_STRIP_ENABLED` is exactly `false` (`imageMetadataStripEnabled` in
 * `@chartwarden/shared/image-metadata`; this bootstrap file imports no package, so the literal is mirrored here and
 * `env-validation.test.ts` pins them together). Production refuses the opt-out: it would store uploaded images with their GPS
 * position and descriptive metadata, and there is no per-tenant reason that outweighs that.
 */
export const IMAGE_METADATA_STRIP_ENABLED_ENV = "IMAGE_METADATA_STRIP_ENABLED";

function imageMetadataStripProblems(env: EnvLike): EnvProblem[] {
  if (env[IMAGE_METADATA_STRIP_ENABLED_ENV] !== "false") return [];
  return [
    {
      key: IMAGE_METADATA_STRIP_ENABLED_ENV,
      problem:
        "must not be 'false' in production: it would store uploaded images with their location data (GPS) and descriptive metadata; leave it unset or 'true'",
    },
  ];
}

/**
 * The in-memory binding assertion (in-memory-ledger.ts) enforces in production unless `CHARTWARDEN_INMEM_ASSERT=warn`. An
 * unrecognized value enforces at runtime, so a typo is refused here with a message instead of surfacing as a refusal to boot
 * later; `warn` without a written reason is refused because the boot audits the relaxation as
 * platform.in_memory_assertion_relaxed and a relaxation needs its reason on record.
 */
function inMemoryAssertProblems(env: EnvLike): EnvProblem[] {
  const flag = env[INMEM_ASSERT_ENV]?.trim().toLowerCase();
  if (!flag) return [];
  if (!(INMEM_ASSERT_MODES as readonly string[]).includes(flag)) {
    return [
      {
        key: INMEM_ASSERT_ENV,
        problem: `is not a recognised mode; it must be one of ${INMEM_ASSERT_MODES.join(", ")} (or unset for enforce in production)`,
      },
    ];
  }
  if (flag !== "warn") return [];
  const reason = inMemoryAssertReason(env);
  const refusal = inMemoryAssertReasonRefusal(reason);
  return refusal ? [{ key: INMEM_ASSERT_REASON_ENV, problem: refusal }] : [];
}

/** Why a written reason for the `warn` mode is refused, or null. It is stored in an append-only audit row and logged on every boot. */
function inMemoryAssertReasonRefusal(reason: string): string | null {
  if (reason.length < INMEM_ASSERT_REASON_MIN_LENGTH) {
    return `is required (at least ${INMEM_ASSERT_REASON_MIN_LENGTH} characters: the change ticket and why) when ${INMEM_ASSERT_ENV}=warn lets a production boot continue with in-memory bindings; the boot audits the relaxation as platform.in_memory_assertion_relaxed`;
  }
  if (reason.length > INMEM_ASSERT_REASON_MAX_LENGTH) {
    return `must be at most ${INMEM_ASSERT_REASON_MAX_LENGTH} characters: it is recorded in the audit trail, so name the ticket and the decision, not the details`;
  }
  if (looksLikePatientIdentifier(reason)) {
    return "must not look like a patient identifier (an SSN or an MBI): it is recorded in the audit trail";
  }
  return null;
}

/** SD-055 tier overrides, in requests per minute (index.ts hands them to the limiter in plugins/security.ts). */
export const RATE_LIMIT_ENV_NAMES = [
  "RATE_LIMIT_UNAUTHENTICATED_PER_MINUTE",
  "RATE_LIMIT_AUTHENTICATED_PER_MINUTE",
] as const;
const POSITIVE_WHOLE_NUMBER = /^[1-9][0-9]*$/;

/**
 * A rate-limit setting is a positive whole number or it is not set. Anything else (text, zero, a negative, a fraction, an
 * exponent) converts to a number the limiter cannot compare against, so it is refused with the setting's name. Blank counts as unset.
 */
export function rateLimitEnvProblems(env: EnvLike): EnvProblem[] {
  const problems: EnvProblem[] = [];
  for (const key of RATE_LIMIT_ENV_NAMES) {
    const value = env[key]?.trim();
    if (!value) continue;
    if (POSITIVE_WHOLE_NUMBER.test(value) && Number.isSafeInteger(Number(value))) continue;
    problems.push({
      key,
      problem:
        "must be a positive whole number of requests per minute (digits only, at least 1, for example 300)",
    });
  }
  return problems;
}

export interface RateLimitTierValues {
  readonly unauthenticatedPerMinute: number;
  readonly authenticatedPerMinute: number;
}

/**
 * The SD-055 override the composition root passes to the limiter: undefined (the shipped defaults) unless the unauthenticated
 * setting is configured, then that value plus the authenticated one (default when unset). Refuses an invalid setting in EVERY
 * environment, so a bad value never reaches the limiter; production also fails earlier through `collectEnvProblems`.
 */
export function rateLimitTiersFromEnv(
  env: EnvLike,
  defaults: RateLimitTierValues,
): RateLimitTierValues | undefined {
  const problems = rateLimitEnvProblems(env);
  if (problems.length > 0) {
    throw new Error(
      `Invalid rate-limit configuration: ${problems.map((p) => `${p.key} ${p.problem}`).join("; ")}`,
    );
  }
  const unauthenticated = env.RATE_LIMIT_UNAUTHENTICATED_PER_MINUTE?.trim();
  if (!unauthenticated) return undefined;
  const authenticated = env.RATE_LIMIT_AUTHENTICATED_PER_MINUTE?.trim();
  return {
    unauthenticatedPerMinute: Number(unauthenticated),
    authenticatedPerMinute: authenticated ? Number(authenticated) : defaults.authenticatedPerMinute,
  };
}

/** The run modes the code distinguishes. Production is the exact string "production": every check compares with `===`. */
export const KNOWN_NODE_ENVS = ["development", "test", "production"] as const;

/** A run mode the code does not know would be read as "not production" and skip every requirement below, so it is refused. */
function nodeEnvProblems(env: EnvLike): EnvProblem[] {
  const mode = env.NODE_ENV;
  if (mode === undefined || (KNOWN_NODE_ENVS as readonly string[]).includes(mode)) return [];
  return [
    {
      key: "NODE_ENV",
      problem: `is not a known run mode; it must be one of ${KNOWN_NODE_ENVS.join(", ")} (or unset on a developer machine). Production is the exact string "production": any other value skips every production requirement, so the boot refuses it`,
    },
  ];
}

/**
 * Collect every unmet production requirement (empty array = OK). Pure, so the rules are unit-testable
 * without mutating the process environment. Returns [] for `development`, `test` or an unset `NODE_ENV`,
 * and one `NODE_ENV` problem for any other value that is not exactly `production`.
 */
export function collectEnvProblems(env: EnvLike): EnvProblem[] {
  if (env.NODE_ENV !== "production") return nodeEnvProblems(env);
  const problems: EnvProblem[] = [];
  for (const { key, problem } of FORBIDDEN_IN_PRODUCTION) {
    if (env[key]?.trim()) problems.push({ key, problem });
  }
  problems.push(...mfaRelaxationProblems(env));
  problems.push(...imageMetadataStripProblems(env));
  problems.push(...inMemoryAssertProblems(env));
  problems.push(...rateLimitEnvProblems(env));
  for (const key of INTEGRATION_SWITCHES) {
    const value = env[key]?.trim().toLowerCase();
    if (value && value !== "true" && value !== "false") {
      problems.push({ key, problem: "must be 'true' or 'false'" });
    }
  }
  problems.push(...localProvisioningProblems(env));
  try {
    const reasonProblem = claimsBillingLogOnlyReasonProblem(
      parseClaimsBillingEnforcement(env),
      env,
    );
    if (reasonProblem) {
      problems.push({ key: CLAIMS_BILLING_LOG_ONLY_REASON_ENV, problem: reasonProblem });
    }
  } catch {
    problems.push({
      key: CLAIMS_BILLING_ENFORCEMENT_ENV,
      problem: `must be one of ${CLAIMS_BILLING_ENFORCEMENT_MODES.join(", ")} (or unset for enforce)`,
    });
  }
  const clearinghouseVendor = env[CLEARINGHOUSE_VENDOR_ENV]?.trim();
  if (clearinghouseVendor && !PRODUCTION_CLEARINGHOUSE_VENDORS.includes(clearinghouseVendor)) {
    problems.push({
      key: CLEARINGHOUSE_VENDOR_ENV,
      problem: `must be one of ${PRODUCTION_CLEARINGHOUSE_VENDORS.join(", ")} (or unset)`,
    });
  }
  const fallbackOrgIds = env[CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV]?.trim();
  if (fallbackOrgIds) {
    if (!isOrgIdList(fallbackOrgIds)) {
      problems.push({
        key: CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV,
        problem: "must be a comma-separated list of organization uuids",
      });
    } else if (!clearinghouseVendor) {
      problems.push({
        key: CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV,
        problem: `names organizations but ${CLEARINGHOUSE_VENDOR_ENV} is not set`,
      });
    }
  }
  for (const { key, rule, when } of REQUIREMENTS) {
    if (when && !when(env)) continue;
    const value = env[key]?.trim();
    if (!value) {
      problems.push({ key, problem: "is required in production" });
      continue;
    }
    const ruleProblem = rule?.(value, env);
    if (ruleProblem) {
      problems.push({ key, problem: ruleProblem });
      continue;
    }
    const placeholder = reservedPlaceholderProblem(value);
    if (placeholder) problems.push({ key, problem: placeholder });
  }
  // CW-RUST-M02 P1 — the Bun→Rust bridge: same structural rules as boot (deploy.sh runs this before migrating), and in
  // production the signing key may only come from a file (a compose secret on `api`), never from an env var that
  // .env.production, which the one-shot services read whole.
  for (const problem of rustBridgeEnvProblems(env)) problems.push({ key: "RUST_BRIDGE", problem });
  if (env.CW_ACTOR_SIGNING_KEY?.trim()) {
    problems.push({
      key: "CW_ACTOR_SIGNING_KEY",
      problem:
        "must not be set in production; mount the key as a secret on api and set CW_ACTOR_SIGNING_KEY_FILE",
    });
  }
  return problems;
}

/**
 * Fail-closed production env gate (audit #M2). Throws — listing every problem at once — when
 * NODE_ENV=production and a required secret is missing or weak. A no-op in dev/test. Call at the
 * very top of the composition-root boot, before any secret is consumed.
 */
export function assertProductionEnv(env: EnvLike = process.env): void {
  const problems = collectEnvProblems(env);
  if (problems.length === 0) return;
  const lines = problems.map((p) => `  - ${p.key} ${p.problem}`).join("\n");
  throw new Error(
    `Production environment validation failed (fail-closed — refusing to boot):\n${lines}`,
  );
}
