// apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/resolver.ts — the per-organization clearinghouse
// binding (ADR-0053 D3 amended 2026-11-06). Today's `ClearinghouseBinding` is one transport for the whole platform; this
// returns a binding whose `forOrg(orgId)` hands every consumer THAT ORGANIZATION'S transport, built from its own sealed
// credential:
//   a row, `active`, stedi | claimmd   the vendor's transport over the tenant's own credential and mode;
//   a row, `outside`                   UNBOUND (`unboundReason: outside`: the tenant bills elsewhere, nothing is ever sent);
//   a row, draft / verified            UNBOUND (`not_active`: not live yet; workers HOLD until the tenant finishes setup);
//   an organization that is NOT LIVE   UNBOUND (`not_active`), whatever its row says: a tenant may activate its clearinghouse during
//                                      onboarding (before go-live approval), and activation alone must never be what lets a claim go
//                                      out, so the send path asks `isOrganizationLive` itself rather than relying on no claim existing;
//   a row whose BAA was revoked        UNBOUND (`baa_revoked`: held the same way; its ack / 835 pulls skip WITH an alert);
//   an active row past its BAA's end   UNBOUND (`baa_expired`, CW-AC-17: the recorded BAA's last day in force has passed, Eastern day;
//                                      held and alerted exactly like a revoked one, until the tenant records the renewed BAA);
//   no row, named in the env fallback  the platform's own env binding (the demo tenant), exactly as before;
//   no row otherwise                   UNBOUND (`not_chosen`: workers HOLD until the tenant chooses).
// The top-level `vendor` / `transport` are UNBOUND on purpose: they say nothing about any organization, so a consumer that
// forgot to resolve per org fails closed (CH_NOT_WIRED), never sends through someone else's account.
//
// Every call re-reads the org's row (one indexed lookup, RLS-scoped by `withOrgContext`) and rebuilds the transport only
// when the row's `version` moved, so a changed credential or vendor takes effect on the next call and a decrypt happens
// once per change. Relay ticks and workers are not requests: this never reads a request context. A transport whose
// credential cannot be opened THROWS (the job fails and retries, loudly) rather than going unbound silently.
import { medicareReceiptDay } from "@chartwarden/billing";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError, type TenantClearinghouseMode } from "@chartwarden/types";
import {
  type ClaimMdAnomaly,
  type ClaimMdRequestCounter,
  type ClearinghouseBinding,
  NOT_WIRED_TRANSPORT,
  type StediAnomaly,
  type SubmissionAttemptStore,
  UNBOUND_BAA_EXPIRED,
  UNBOUND_BAA_REVOKED,
  UNBOUND_NOT_ACTIVE,
  UNBOUND_NOT_CHOSEN,
  UNBOUND_OUTSIDE,
  createClaimMdTransportFromEnv,
  createStediTransportFromEnv,
} from "@chartwarden/x12-837-client";
import { eq } from "drizzle-orm";
import { credentialAccountReference } from "../credential-account-reference";
import {
  type StediTestStagingRuntime,
  createStediTestStagingFetch,
} from "../services/stedi-test-staging-runtime";
import { BAA_EXPIRY_WARN_DAYS, baaDaysLeft, baaEnded } from "./baa";
import type { ConfigRow } from "./config-store";
import { bindTransportToOrg } from "./org-bound-transport";
import type { ClearinghouseSecretCipher } from "./secret-cipher";

/** The one typed refusal for a stored credential that cannot be used: a route surfaces it as 503, never a bare 500. */
const credentialUnreadable = (): ChartWardenError =>
  new ChartWardenError(
    "CLEARINGHOUSE_CREDENTIAL_UNREADABLE",
    "this organization's clearinghouse credential could not be opened; it must be entered again",
    503,
  );

export interface TenantBindingDeps {
  /** The TENANT pool (NOBYPASSRLS): the read is bound by the org's own RLS scope. */
  readonly db: DbClient;
  readonly cipher?: ClearinghouseSecretCipher | undefined;
  /** The durable attempt store the transports front the vendor with (scoped per org / provider entity / usage). */
  readonly attempts: SubmissionAttemptStore;
  /** The platform's env binding that serves the orgs named in `fallbackOrgIds`; unbound when none is configured. */
  readonly platformBinding: ClearinghouseBinding;
  readonly fallbackOrgIds: ReadonlySet<string>;
  /** A transport signal (ids and codes only) with the organization whose account raised it. */
  readonly onAnomaly?: (
    anomaly: StediAnomaly | ClaimMdAnomaly,
    context: { readonly organizationId: string },
  ) => void;
  /** Claim.MD's request budget (shared Valkey counter); each tenant's account spends its own budget. */
  readonly claimMdRequestCounter?: ClaimMdRequestCounter | null;
  /**
   * Called each time an organization's OWN live account is turned into a transport (once per config version, not per call): the
   * organization and its vendor and mode, nothing else. The composition root uses it to say, once per org, what that vendor's
   * deployment-level switches leave unavailable (a tenant's Claim.MD account sends NOE / NOTR only with M23_CLAIMMD_NOTICE_UPLOAD_ENABLED).
   */
  readonly onTenantAccountBound?: (account: {
    readonly organizationId: string;
    readonly vendor: "stedi" | "claimmd";
    readonly mode: TenantClearinghouseMode;
  }) => void;
  /**
   * Is the organization LIVE (its status `active`, past go-live approval)? Asked on every resolution; the composition root binds it to a
   * cached organization-status reader. Not live (created, suspended, closed): the binding is `UNBOUND_NOT_ACTIVE`, the platform env
   * fallback included, and a cached transport is dropped. A read that throws propagates: the job fails and retries, never sends.
   * Required: losing this binding must fail at compile/boot time rather than silently restoring pre-go-live transmission.
   */
  readonly isOrganizationLive: (organizationId: string) => Promise<boolean>;
  /** Test seam: replaces the RLS-scoped Drizzle read of the org's row. */
  readonly readRow?: (organizationId: string) => Promise<ConfigRow | null>;
  /** The clock the BAA end date is judged against (the Eastern day of this instant); tests drive it. Default: the wall clock. */
  readonly now?: (() => Date) | undefined;
  /**
   * Called each time a LIVE configuration is resolved while its recorded BAA ends within {@link BAA_EXPIRY_WARN_DAYS} days or has
   * ended (`daysLeft` negative): the organization, the end date and the days left, nothing else. The composition root raises the
   * tenant alert and the platform-ops notice from it, once a day per organization (baa-expiry-notice.ts). Never throws into a resolution.
   */
  readonly onBaaEnding?:
    | ((ending: {
        readonly organizationId: string;
        readonly expiresOn: string;
        readonly daysLeft: number;
      }) => void)
    | undefined;
  /** Present only for an explicitly identified staging deployment; it replaces all general tenant routing there. */
  readonly stediTestStaging?: StediTestStagingRuntime | null;
  /** Intercepted test fetch in tests, otherwise the endpoint-bounded staging fetch is composed at runtime. */
  readonly stediTestFetch?: typeof fetch;
}

export interface TenantClearinghouseRuntime {
  readonly binding: ClearinghouseBinding;
  /** The vendor mode of an org's live config, or null when it has none (env usage then applies). */
  readonly usageFor: (organizationId: string) => Promise<TenantClearinghouseMode | null>;
}

const C = schema.tenantClearinghouseConfig;

/** The anomaly sink of ONE organization's transport: every signal arrives with that organization's id (undefined when none is set). */
export function withOrgOnAnomaly(
  sink: TenantBindingDeps["onAnomaly"],
  organizationId: string,
): ((anomaly: StediAnomaly | ClaimMdAnomaly) => void) | undefined {
  return sink ? (anomaly) => sink(anomaly, { organizationId }) : undefined;
}

/** One account's own counter: Claim.MD limits a request rate per ACCOUNT, and every tenant now has its own. */
function scopedCounter(
  counter: ClaimMdRequestCounter,
  organizationId: string,
): ClaimMdRequestCounter {
  return {
    increment: (key, windowMs) => counter.increment(`${key}:org:${organizationId}`, windowMs),
  };
}

/**
 * The vendor mode of a LIVE (active, transmitting, BAA not ended on `today`) row, else null: the one rule behind both the binding and
 * `usageFor`.
 */
const liveModeOf = (row: ConfigRow | null, today: string): TenantClearinghouseMode | null =>
  row?.status === "active" &&
  !baaEnded(row.baaExpiresOn, today) &&
  (row.mode === "test" || row.mode === "production")
    ? row.mode
    : null;

export function createTenantClearinghouseRuntime(
  deps: TenantBindingDeps,
): TenantClearinghouseRuntime {
  const today = (): string => medicareReceiptDay((deps.now ?? (() => new Date()))());
  const built = new Map<
    string,
    { readonly version: number; readonly binding: ClearinghouseBinding }
  >();

  const readRow = (organizationId: string): Promise<ConfigRow | null> =>
    deps.readRow?.(organizationId) ??
    withOrgContext(deps.db, { organizationId, userId: "" }, async (tx) => {
      const [row] = await (tx as unknown as DbClient)
        .select()
        .from(C)
        .where(eq(C.organizationId, organizationId))
        .limit(1);
      return row ?? null;
    });

  async function build(row: ConfigRow): Promise<ClearinghouseBinding> {
    const vendor = row.vendor;
    const mode = row.mode;
    if (
      (vendor !== "stedi" && vendor !== "claimmd") ||
      (mode !== "test" && mode !== "production")
    ) {
      return UNBOUND_OUTSIDE;
    }
    if (!deps.cipher || !row.secretCipher) throw credentialUnreadable();
    let secret: string;
    try {
      secret = await deps.cipher.decrypt(
        row.organizationId,
        { vendor, mode, rowId: row.id },
        row.secretCipher,
      );
    } catch {
      throw credentialUnreadable(); // the cause is the cipher's generic refusal; nothing about the key leaks
    }
    const accountReference = credentialAccountReference(vendor, secret);
    if (
      deps.stediTestStaging?.deployment === "staging" &&
      (vendor !== "stedi" ||
        mode !== "test" ||
        accountReference !== deps.stediTestStaging.target?.accountReference)
    ) {
      throw new ChartWardenError(
        "STEDI_TEST_STAGING_ACCOUNT_MISMATCH",
        "the configured credential does not match the authorized Stedi Test account",
        503,
      );
    }
    const sink = withOrgOnAnomaly(deps.onAnomaly, row.organizationId);
    const onAnomaly = sink ? { onAnomaly: sink } : {};
    const transport =
      vendor === "stedi"
        ? createStediTransportFromEnv(
            { STEDI_API_KEY: secret },
            deps.attempts,
            deps.stediTestStaging?.deployment === "staging"
              ? {
                  ...onAnomaly,
                  fetch: deps.stediTestFetch ?? createStediTestStagingFetch(deps.stediTestStaging),
                }
              : onAnomaly,
          )
        : createClaimMdTransportFromEnv(
            { CLAIMMD_ACCOUNT_KEY: secret, CLAIMMD_ACCOUNT_USAGE: mode },
            deps.attempts,
            {
              ...onAnomaly,
              ...(deps.claimMdRequestCounter
                ? { requestCounter: scopedCounter(deps.claimMdRequestCounter, row.organizationId) }
                : {}),
            },
          );
    // Bound to this organization AND to the mode of this very row: a call naming another org, or another mode, is refused
    // before it reaches the vendor (L2: the usage a context carries is read apart from this binding).
    return {
      vendor,
      account: "tenant",
      accountReference,
      transport: bindTransportToOrg(transport, row.organizationId, mode),
    };
  }

  async function forOrg(organizationId: string): Promise<ClearinghouseBinding> {
    const staging = deps.stediTestStaging?.deployment === "staging";
    if (
      staging &&
      (!deps.stediTestStaging?.dispatchEnabled ||
        organizationId !== deps.stediTestStaging.target?.organizationId)
    ) {
      built.delete(organizationId);
      return UNBOUND_NOT_ACTIVE;
    }
    if (!(await deps.isOrganizationLive(organizationId))) {
      built.delete(organizationId);
      return UNBOUND_NOT_ACTIVE;
    }
    const row = await readRow(organizationId);
    if (!row) {
      built.delete(organizationId);
      return deps.fallbackOrgIds.has(organizationId.toLowerCase())
        ? deps.platformBinding
        : UNBOUND_NOT_CHOSEN;
    }
    if (row.status !== "active") {
      built.delete(organizationId);
      // a revoked BAA is held like any not-live config, but its pulls say responses may still be owed (revoked-pull-alert.ts)
      return row.baaRevokedAt ? UNBOUND_BAA_REVOKED : UNBOUND_NOT_ACTIVE;
    }
    if (
      staging &&
      (row.vendor !== "stedi" ||
        row.mode !== "test" ||
        row.credentialFingerprint !== deps.stediTestStaging?.target?.credentialFingerprint)
    ) {
      built.delete(organizationId);
      return UNBOUND_NOT_ACTIVE;
    }
    // The recorded BAA ends within the warning window (or already ended): say so (once a day per organization, the callback's rule).
    // An alert never stops a resolution: a throw here is swallowed.
    const day = today();
    const daysLeft = baaDaysLeft(row.baaExpiresOn, day);
    if (daysLeft !== null && daysLeft <= BAA_EXPIRY_WARN_DAYS) {
      try {
        deps.onBaaEnding?.({
          organizationId,
          expiresOn: row.baaExpiresOn as string,
          daysLeft,
        });
      } catch {
        // best effort
      }
    }
    // A live row whose recorded BAA ran past its last day in force is out of service: nothing is sent, and the cached transport (and
    // its decrypted credential) is dropped. Judged on every call, so it takes effect on the first resolution after midnight, Eastern.
    if (baaEnded(row.baaExpiresOn, day)) {
      built.delete(organizationId);
      return UNBOUND_BAA_EXPIRED;
    }
    const cached = built.get(organizationId);
    if (cached && cached.version === row.version) return cached.binding;
    const binding = await build(row);
    built.set(organizationId, { version: row.version, binding });
    if (
      binding.account === "tenant" &&
      (binding.vendor === "stedi" || binding.vendor === "claimmd")
    ) {
      deps.onTenantAccountBound?.({
        organizationId,
        vendor: binding.vendor,
        mode: row.mode as TenantClearinghouseMode,
      });
    }
    return binding;
  }

  return {
    // The top level is deliberately unbound: only `forOrg` names an organization's transport.
    binding: { vendor: null, transport: NOT_WIRED_TRANSPORT, forOrg },
    async usageFor(organizationId) {
      if (!(await deps.isOrganizationLive(organizationId))) return null;
      return liveModeOf(await readRow(organizationId), today());
    },
  };
}
