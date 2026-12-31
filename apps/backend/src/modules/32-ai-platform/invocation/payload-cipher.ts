// apps/backend/src/modules/32-ai-platform/invocation/payload-cipher.ts — the per-tenant DEK envelope for
// `ai_invocation.prompt_payload_cipher` / `response_payload_cipher` / `chart_context_cipher` (§3.6;
// F-236).
//
// The pipeline was never constructed because this binding did not exist (index.ts's M32 note: "a pipeline
// built without one could write plaintext PHI into a column named `prompt_payload_cipher`"). It is the
// M34 `TenantKeyProvider` envelope every other PHI cipher on the platform uses: AES-256-GCM under the
// org's DEK, AAD bound to (module, table, org) so a ciphertext copied into another tenant's row cannot be
// opened, and the DEK version inside the envelope so a rotated key ring still decrypts.
//
// TWO STORED FORMATS (bytea), told apart by the FIRST BYTE (a reader never tries one and falls back to the other):
//   0x01 | u8 versionLength | version (utf8) | nonce (12) | tag (16) | ciphertext
//                                        the envelope above. What every row written before the `ring` scheme is, and what the `legacy` scheme
//                                        still writes, so the previous release can read it.
//   <dekVersion>:<base64> (UTF-8)        the shared ring value (ADR-0117, packages/shared ring-value-seal.ts): the shared seal envelope under a
//                                        per-label subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the purpose, the label
//                                        and the DEK version. The first byte is a version character, never 0x01. ROW-LESS: the pipeline seals
//                                        the three payloads before the ledger row is written and `encrypt` carries no row id, so a value can
//                                        be moved to another row of the SAME organisation and still open, exactly as the legacy AAD allows;
//                                        it cannot cross an organisation, a label or a DEK version. The label is the COLUMN (AiPayloadColumn
//                                        in ./service.ts): every write and read names its column, so a prompt copied into the response column
//                                        does not open. The legacy envelope has one AAD for the module and ignores the column.
// WHICH ONE IS WRITTEN is `M32_AI_PAYLOAD_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only. A release that predates
// the ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release.
// READS open both whatever the scheme says. The stored rows are immutable (the database refuses an application rewrite), so a legacy row
// stays legacy for good and the legacy reader stays in this file (arch:cipher-primitive baseline).
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingSealScheme,
  type RingValueErrors,
  type RowlessRingValueSpec,
  checkedRingSealScheme,
  isRingKeyId,
  openRowlessRingValue,
  ringSealSchemeFromEnv,
  sealRowlessRingValue,
  splitRingValue,
} from "@chartwarden/shared";
import type { AiPayloadCipher, AiPayloadColumn } from "./service";

/** The variable that chooses the format NEW AI invocation payloads use. Reads understand both whatever it says. */
export const AI_PAYLOAD_SEAL_SCHEME_ENV = "M32_AI_PAYLOAD_SEAL_SCHEME";

/** `M32_AI_PAYLOAD_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function aiPayloadSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(AI_PAYLOAD_SEAL_SCHEME_ENV, env);
}

export interface AiPayloadCipherOptions {
  /** The format NEW payloads are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

export interface AiPayloadKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

const FORMAT = 0x01;
const aad = (organizationId: string): Buffer =>
  Buffer.from(`m32:ai_invocation:payload:${organizationId}`, "utf8");

const SEAL_PURPOSE = "m32.ai-invocation";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("AI payload envelope did not open"),
};

/** The column label is required: a missing one (a caller outside the type system) is refused by the shared seal, never sealed under a default. */
const ringSpec = (organizationId: string, column: AiPayloadColumn): RowlessRingValueSpec => ({
  purpose: SEAL_PURPOSE,
  column,
  organizationId,
});

export function createAiPayloadCipher(
  keys: AiPayloadKeyProvider,
  options: AiPayloadCipherOptions = {},
): AiPayloadCipher & {
  decrypt(organizationId: string, envelope: Buffer, column: AiPayloadColumn): Promise<string>;
} {
  const scheme = checkedRingSealScheme(AI_PAYLOAD_SEAL_SCHEME_ENV, options.scheme);
  return {
    async encrypt(organizationId, plaintext, column) {
      const dek = await keys.dekForOrg(organizationId);
      const { version, key } = dek;
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      if (scheme === "ring") {
        // the ring format stores the version label beside the value, so it must be a plain label (the legacy format took any text)
        if (!isRingKeyId(version)) {
          throw new Error("tenant DEK version label cannot be stored in the ring format");
        }
        return Buffer.from(
          sealRowlessRingValue(plaintext, dek, ringSpec(organizationId, column), ringErrors),
          "utf8",
        );
      }
      const v = Buffer.from(version, "utf8");
      if (v.byteLength > 255) throw new Error("DEK version label too long");
      const nonce = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, nonce);
      c.setAAD(aad(organizationId));
      const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
      return Buffer.concat([Buffer.from([FORMAT, v.byteLength]), v, nonce, c.getAuthTag(), ct]);
    },
    async decrypt(organizationId, envelope, column) {
      if (envelope[0] !== FORMAT) {
        // not the 0x01 envelope: a ring value, or an empty / unknown first byte (refused, never read as the other format)
        const ringValue = splitRingValue(envelope.toString("utf8"));
        if (!ringValue) throw new Error("unrecognised AI payload envelope");
        // an empty envelope can only be refused: say so before asking the key service for a DEK
        if (ringValue.envelope.byteLength === 0) throw ringErrors.unreadable();
        const { key } = await keys.dekForOrgVersion(organizationId, ringValue.keyId);
        return openRowlessRingValue(ringValue, key, ringSpec(organizationId, column), ringErrors);
      }
      if (envelope.byteLength < 2) throw new Error("unrecognised AI payload envelope");
      const vLen = envelope[1] as number;
      const version = envelope.subarray(2, 2 + vLen).toString("utf8");
      const nonce = envelope.subarray(2 + vLen, 14 + vLen);
      const tag = envelope.subarray(14 + vLen, 30 + vLen);
      const ct = envelope.subarray(30 + vLen);
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const d = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
      d.setAAD(aad(organizationId));
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
    },
  };
}
