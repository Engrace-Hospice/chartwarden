// apps/backend/src/modules/06-admission/f2f-telehealth-identity.ts — the two identities a telehealth
// face-to-face completion records, read on the completion's own tx so the stored values are that day's.
import { type DbClient, schema } from "@chartwarden/db";
import { eq } from "drizzle-orm";
import type { FoundationSiteReader } from "../../bootstrap/foundation-site-reader";
import type { F2fHospiceIdentity } from "./state-machines/f2f-attestation-rules";

const ADM = schema.admissions;
const EP = schema.electionPeriods;
const USR = schema.users;

/** Either value is null when it does not resolve; the record builder then refuses the completion. */
export async function readF2fTelehealthIdentities(
  tx: DbClient,
  sites: FoundationSiteReader,
  organizationId: string,
  f2f: { readonly electionPeriodId: string; readonly performerUserId: string },
): Promise<{
  readonly performerName: string | null;
  readonly hospice: F2fHospiceIdentity | null;
}> {
  const [admission] = await tx
    .select({ providerEntityId: ADM.providerEntityId })
    .from(EP)
    .innerJoin(ADM, eq(ADM.id, EP.admissionId))
    .where(eq(EP.id, f2f.electionPeriodId))
    .limit(1);
  const [performer] = await tx
    .select({ name: USR.name })
    .from(USR)
    .where(eq(USR.id, f2f.performerUserId))
    .limit(1);
  return {
    performerName: performer?.name ?? null,
    hospice: admission?.providerEntityId
      ? await sites.hospiceIdentity(tx, organizationId, admission.providerEntityId)
      : null,
  };
}
