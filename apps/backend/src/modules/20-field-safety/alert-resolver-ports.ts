import type { DbClient } from "@chartwarden/db";
import { organizationTimezone, schema } from "@chartwarden/db";
import type { RecipientResolverFn } from "@chartwarden/messaging";
import { runWithRequestContext, systemOrgContext, withOrgContext } from "@chartwarden/tenancy";
import type { IsoInstant, MembershipId, OrgId, ProviderEntityId } from "@chartwarden/types";
import { and, eq } from "drizzle-orm";
import {
  type M20AlertResolverPorts,
  type SafetyComposedGap,
  registerM20AlertResolvers,
} from "./alert-rules";
import { resolveAfterHoursParallelSet } from "./consumers/m19-after-hours";
import {
  buildDrizzleSafetySeamStore,
  getSafetyPolicyProvider,
  getSafetySupervisorProvider,
} from "./seams";

export type M20AlertCompositionWarning = (
  context: Readonly<Record<string, unknown>>,
  message: string,
) => void;

/** The `AlertEmitterPorts.extendResolvers` hook M20 contributes to the existing M36 registry. */
export function m20ResolverExtension(
  ports: M20AlertResolverPorts,
): (registry: Map<string, RecipientResolverFn>) => void {
  return (registry) => {
    registerM20AlertResolvers(registry, ports);
  };
}

/** Build M20's recipient resolver ports for the outbox relay. The relay is not a request, so each
 *  seam read gets an explicit system request scope and each direct settings read gets tenant RLS. */
export function createDrizzleM20AlertResolverPorts(
  db: DbClient,
  warn: M20AlertCompositionWarning,
): M20AlertResolverPorts {
  const store = buildDrizzleSafetySeamStore(db);
  const SOS = schema.safetySosAlert;

  const inOrg = <T>(organizationId: string, work: () => Promise<T>): Promise<T> =>
    runWithRequestContext(systemOrgContext(organizationId), work);

  const reportGap = (organizationId: OrgId, gap: SafetyComposedGap): void => {
    // Keep logs useful for operations while excluding membership ids, shift ids and raw provider errors.
    warn({ organizationId, gapKind: gap.kind }, "m20.sos_recipient_composition_gap");
  };

  return {
    supervisorsForClinician: (organizationId, clinicianMembershipId, alertKind) =>
      inOrg(organizationId, () =>
        getSafetySupervisorProvider().supervisorsForClinician(
          organizationId,
          clinicianMembershipId,
          alertKind,
        ),
      ),
    afterHoursParallelSet: (organizationId, providerEntityId, atIso) =>
      inOrg(organizationId, async () => {
        const policy = await getSafetyPolicyProvider().policyAtTime(organizationId, atIso);
        const orgTimeZone = await withOrgContext(db, systemOrgContext(organizationId), (tx) =>
          organizationTimezone(tx as DbClient, organizationId),
        );
        return resolveAfterHoursParallelSet({
          orgId: organizationId,
          providerEntityId: providerEntityId as ProviderEntityId,
          atIso: atIso as IsoInstant,
          policy,
          orgTimeZone,
        });
      }),
    userIdsForMemberships: (organizationId, membershipIds) =>
      inOrg(organizationId, () => store.userIdsForMemberships(membershipIds)),
    async postedByMembershipForSos(organizationId, sosAlertId) {
      return withOrgContext(db, systemOrgContext(organizationId), async (tx) => {
        const [row] = await tx
          .select({ postedByMembershipId: SOS.postedByMembershipId })
          .from(SOS)
          .where(and(eq(SOS.organizationId, organizationId), eq(SOS.id, sosAlertId)))
          .limit(1);
        return (row?.postedByMembershipId as MembershipId | undefined) ?? null;
      });
    },
    onCompositionGap: reportGap,
  };
}
