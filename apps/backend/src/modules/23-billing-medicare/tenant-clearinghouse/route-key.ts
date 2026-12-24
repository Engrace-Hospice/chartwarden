// apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/route-key.ts — the EDI-profile route of an organization:
// the vendor of its OWN live clearinghouse (`billing_edi_profile.route_key` is the vendor name), so the 837I submitter and
// receiver parties come from the profile the tenant entered for the vendor it actually sends through. Read on the CALLER'S
// transaction (the submit worker's), never a second pooled connection (see claim-837i-parties.ts).
import type { DbClient } from "@chartwarden/db";
import type { OfflineClearinghouseExecution } from "../offline-clearinghouse-execution";
import { createDrizzleConfigStore } from "./config-store";
import type { PlatformFallback } from "./service";

export function buildOrgRouteKeyReader(
  platformFallback: (organizationId: string) => PlatformFallback | null,
  offlineExecution?: OfflineClearinghouseExecution,
): (tx: DbClient, organizationId: string) => Promise<string | null> {
  return async (tx, organizationId) => {
    const row = await createDrizzleConfigStore(tx).find(organizationId);
    if (row) {
      if (row.status === "active" && row.vendor !== "outside") return row.vendor;
      // Draft stays draft in persisted state. Only the disposable composition can select its EDI profile.
      if (
        offlineExecution?.matchesConfiguration(organizationId, {
          organizationId: row.organizationId,
          vendor: row.vendor,
          mode: row.mode,
          status: row.status,
          credentialFingerprint: row.credentialFingerprint,
          credentialFingerprintKeyId: row.credentialFingerprintKeyId,
          baaVendor: row.baaVendor,
          baaEffectiveDate: row.baaEffectiveDate,
          baaDocumentRef: row.baaDocumentRef,
          baaVerifiedAt: row.baaVerifiedAt,
          baaRevokedAt: row.baaRevokedAt,
          hasSecretCipher: row.secretCipher !== null,
        })
      )
        return "claimmd";
      return null;
    }
    return platformFallback(organizationId)?.vendor ?? null;
  };
}
