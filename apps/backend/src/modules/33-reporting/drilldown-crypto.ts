// apps/backend/src/modules/33-reporting/drilldown-crypto.ts - the per-tenant envelope over the drilldown
// audit's filter context (`report_drilldown_audit.query_filters_cipher`, spec section 3.6).
//
// The filter context can carry patient ids and free-form dimension values, so it is never stored in the clear.
// The value is the shared ring format (packages/shared ring-value-seal.ts, `<dekVersion>:<base64 envelope>`): the shared
// seal primitive under an HKDF subkey of the tenant DEK, bound to the organization, the audit row's id, the column and
// the DEK version. The key provider is INJECTED (the composition root binds `getTenantKeyProvider()`, so this file
// takes no edge on M34), and the DEK version travels beside the envelope so rotation keeps historical rows openable.
//
// There is deliberately no decrypt: nothing reads the filters back, and an unused decrypt path would be a PHI
// read surface with no audit behind it.
import type { DrilldownFilterEncryptionPort } from "@chartwarden/reporting";
import { type RingValueErrors, sealRingValue } from "@chartwarden/shared";

const PURPOSE = "m33.report-drilldown-audit";
const COLUMN = "query_filters_cipher";

/** The M34 key-ring slice this module needs: one per-tenant DEK, versioned. */
export interface DrilldownTenantKeyProvider {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
}

const errors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("drilldown filters are write-only"),
};

/** Any failure rejects (fail-closed deny). `rowId` is the audit row's id, minted before the insert. */
export function createDrilldownFilterEncryption(
  keys: DrilldownTenantKeyProvider,
): DrilldownFilterEncryptionPort {
  return {
    async encryptFilters({ organizationId, rowId, plaintext }) {
      const dek = await keys.dekForOrg(organizationId);
      return sealRingValue(
        plaintext,
        dek,
        { purpose: PURPOSE, column: COLUMN, organizationId, rowId },
        errors,
      );
    },
  };
}
