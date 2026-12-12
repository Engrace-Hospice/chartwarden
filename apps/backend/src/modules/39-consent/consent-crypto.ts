import { type RingValueErrors, sealRingValue } from "@chartwarden/shared";
import type { ConsentInternalNotesCipher } from "./consent-store-db";

const PURPOSE = "m39.consent-record";
const COLUMN = "internal_notes_cipher";

export interface ConsentTenantKeyProvider {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
}

const errors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("consent internal notes are write-only"),
};

/**
 * The shared ring format (`<dekVersion>:<base64 envelope>`, packages/shared ring-value-seal.ts): the shared seal primitive
 * under an HKDF subkey of the tenant DEK, bound to the organization, the consent row's id, the column and the DEK version.
 * The DEK version is stored beside the envelope so rotation retains decryptability.
 */
export function createConsentInternalNotesCipher(
  keys: ConsentTenantKeyProvider,
): ConsentInternalNotesCipher {
  return {
    async encrypt(organizationId, rowId, plaintext) {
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
