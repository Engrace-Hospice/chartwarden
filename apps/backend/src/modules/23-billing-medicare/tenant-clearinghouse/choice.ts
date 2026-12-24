// apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/choice.ts — what an organization chose, and what the
// claims-billing gate makes of it (ADR-0053 amendment 2026-11-06; ADR-0110 repurposed).
//
//   TenantClearinghouseReader         the fact: the org's config row (or the platform-env fallback), read on the tenant pool
//                                     under the org's own RLS scope. No cache.
//   ClaimsBillingEntitlementReader    the decision the gate asks for: a suspended / paused / canceled subscription refuses first
//                                     (owner decision D1, through the M35 seam); then `stedi` / `claimmd` (or the fallback) in
//                                     `active` status may start new claims work, while `outside`, nothing chosen, and a draft /
//                                     verified config may not. No fee, no add-on: the subscription and the choice.
// `CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS` names the organizations the platform's own env binding (CLEARINGHOUSE_VENDOR) keeps
// serving when they have no row (the demo tenant); every other org with no row has chosen nothing.
import { medicareReceiptDay } from "@chartwarden/billing";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import {
  type ClaimsBillingEntitlement,
  type ClaimsBillingEntitlementReader,
  NO_CLEARINGHOUSE_CHOICE,
  type SubscriptionWorkBlockReader,
  type TenantClearinghouseChoice,
  type TenantClearinghouseMode,
  type TenantClearinghouseReader,
  type TenantClearinghouseStatus,
  type TenantClearinghouseVendor,
  transmitsThroughChartWarden,
} from "@chartwarden/types";
import {
  CLEARINGHOUSE_VENDOR_ENV,
  clearinghouseUsageFromEnv,
  parseClearinghouseVendor,
} from "@chartwarden/x12-837-client";
import { eq } from "drizzle-orm";
import { CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV, isOrgIdList } from "../../../bootstrap/env";
import type { OfflineClearinghouseExecution } from "../offline-clearinghouse-execution";
import { baaEnded } from "./baa";
import type { ConfigRow } from "./config-store";
import type { PlatformFallback } from "./service";

export { CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV };

const FALLBACK_VENDORS: ReadonlySet<string> = new Set([
  "stedi",
  "claimmd",
  "direct_mac",
  "in_memory",
]);

/** The organizations named in `CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS` (comma-separated uuids). A malformed list refuses boot. */
export function parseFallbackOrgIds(raw: string | undefined): ReadonlySet<string> {
  if (!isOrgIdList(raw ?? "")) {
    throw new Error(
      `${CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV} must be a comma-separated list of organization uuids`,
    );
  }
  return new Set(
    (raw ?? "")
      .split(",")
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0),
  );
}

/**
 * The fallback lookup: an org named in the list is served by the platform's env binding (its vendor and the env usage), or
 * null. Naming orgs while no env vendor is bound is a deployment mistake that refuses boot (it would silently serve nothing).
 */
export function platformFallbackLookup(
  orgIds: ReadonlySet<string>,
  envVendor: string | null,
  envUsage: TenantClearinghouseMode,
): (organizationId: string) => PlatformFallback | null {
  if (orgIds.size > 0 && (envVendor === null || !FALLBACK_VENDORS.has(envVendor))) {
    throw new Error(
      `${CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV} names organizations but CLEARINGHOUSE_VENDOR is not bound to a vendor`,
    );
  }
  return (organizationId) =>
    envVendor !== null && orgIds.has(organizationId.toLowerCase())
      ? { vendor: envVendor as PlatformFallback["vendor"], mode: envUsage }
      : null;
}

type EnvMap = Readonly<Record<string, string | undefined>>;

/** The organizations the platform env binding serves and the lookup over them, from the process environment (one definition for boot, the seams and the resolver). */
export function platformFallbackFromEnv(env: EnvMap): {
  readonly orgIds: ReadonlySet<string>;
  readonly lookup: (organizationId: string) => PlatformFallback | null;
} {
  const orgIds = parseFallbackOrgIds(env[CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS_ENV]);
  const vendor = parseClearinghouseVendor(
    env[CLEARINGHOUSE_VENDOR_ENV],
    env.NODE_ENV === "production",
  );
  return { orgIds, lookup: platformFallbackLookup(orgIds, vendor, clearinghouseUsageFromEnv(env)) };
}

/** The choice of an org from its row (or the fallback when it has none). */
export function choiceOf(
  row: ConfigRow | null,
  fallback: PlatformFallback | null,
  today: string = medicareReceiptDay(new Date()),
): TenantClearinghouseChoice {
  if (row) {
    return {
      vendor: row.vendor as TenantClearinghouseVendor,
      status: row.status as TenantClearinghouseStatus,
      mode: row.mode as TenantClearinghouseMode | null,
      source: "tenant",
      // a revoked config is never active; the gate tells the tenant why instead of "not active yet"
      ...(row.baaRevokedAt ? { baaRevoked: true } : {}),
      // an ACTIVE config whose recorded BAA ran past its last day is out of service too (the resolver holds it the same way)
      ...(baaEnded(row.baaExpiresOn, today) ? { baaExpired: true } : {}),
    };
  }
  if (fallback) {
    return {
      vendor: fallback.vendor,
      status: "active",
      mode: fallback.mode,
      source: "platform_env",
    };
  }
  return NO_CLEARINGHOUSE_CHOICE;
}

/** The gate's decision from a choice: pure. */
export function decideClaimsBilling(choice: TenantClearinghouseChoice): ClaimsBillingEntitlement {
  // An ended BAA first: the config may still read `active`, and an active row would otherwise be entitled.
  if (choice.baaExpired === true && choice.baaRevoked !== true)
    return { entitled: false, reason: "clearinghouse_baa_expired" };
  if (
    choice.offlineExecution === "synthetic_uat" &&
    choice.vendor === "claimmd" &&
    choice.mode === "test" &&
    choice.status === "draft" &&
    choice.baaRevoked !== true
  ) {
    return { entitled: true };
  }
  if (transmitsThroughChartWarden(choice)) return { entitled: true };
  if (choice.vendor === null) return { entitled: false, reason: "clearinghouse_not_chosen" };
  if (choice.vendor === "outside") return { entitled: false, reason: "clearinghouse_outside" };
  if (choice.baaRevoked === true) return { entitled: false, reason: "clearinghouse_baa_revoked" };
  return { entitled: false, reason: "clearinghouse_not_active" };
}

export function createTenantClearinghouseReader(deps: {
  readonly db: DbClient;
  readonly platformFallback: (organizationId: string) => PlatformFallback | null;
  /** The clock a BAA end date is judged against (the Eastern day of this instant); tests drive it. Default: the wall clock. */
  readonly now?: (() => Date) | undefined;
  /** Trusted offline-only capability; never derived from a tenant choice or request. */
  readonly offlineExecution?: OfflineClearinghouseExecution;
}): TenantClearinghouseReader {
  const C = schema.tenantClearinghouseConfig;
  return {
    async choiceForOrg(organizationId) {
      const row = await withOrgContext(deps.db, { organizationId, userId: "" }, async (tx) => {
        const [found] = await (tx as unknown as DbClient)
          .select()
          .from(C)
          .where(eq(C.organizationId, organizationId))
          .limit(1);
        return found ?? null;
      });
      const choice = choiceOf(
        row,
        deps.platformFallback(organizationId),
        medicareReceiptDay((deps.now ?? (() => new Date()))()),
      );
      if (
        row &&
        deps.offlineExecution &&
        (await deps.offlineExecution.authorizeConfiguration(organizationId, row))
      ) {
        return { ...choice, offlineExecution: "synthetic_uat" };
      }
      return choice;
    },
  };
}

/**
 * The gate's seam (`ClaimsBillingEntitlementReader`) over the choice reader AND the subscription (owner decision D1): a
 * suspended, paused or canceled subscription refuses new claims work with its own reason whatever the clearinghouse says (it is
 * asked first: it is the more basic fact), then the clearinghouse decides. A failed read of either throws; new-work callers
 * fail closed.
 */
export function createClaimsBillingEntitlementReader(
  reader: TenantClearinghouseReader,
  subscription: SubscriptionWorkBlockReader,
): ClaimsBillingEntitlementReader {
  return {
    async entitlementForOrg(organizationId) {
      const block = await subscription.blockForOrg(organizationId);
      if (block.blocked) return { entitled: false, reason: block.reason };
      return decideClaimsBilling(await reader.choiceForOrg(organizationId));
    },
  };
}
