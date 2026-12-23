// TWO STORED FORMATS in `billing_tin_ciphertext` (`claimmd_submission_evidence`, `claimmd_notice_submission_evidence`), told apart by the stored text
// (a reader never tries one and falls back to the other):
//   v1.<b64url dekVersion>.<nonce>.<tag>.<ciphertext>   the envelope below. What every row written before the `ring` scheme is, and what the `legacy`
//                                   scheme still writes, so the previous release can read it. Never contains `:`.
//   <dekVersion>:<base64>           the shared "ring value" (ADR-0117, packages/shared ring-value-seal.ts): the shared seal envelope under a per-column
//                                   subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the evidence row, the provider entity, the
//                                   attempt key, the record kind (claim or notice: the purpose differs) and the DEK version.
// WHICH ONE IS WRITTEN is `M23_CLAIMMD_EVIDENCE_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `seal` only; a release that predates the ring
// format cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release. READS understand both.
// These evidence tables refuse every UPDATE and DELETE (migrations 1352 and 1361), so a legacy row can never be re-sealed: the `v1.` reader below stays
// as long as such a row exists. The legacy code is the hand-rolled cipher left in this file (arch:cipher-primitive baseline).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingValueErrors,
  type RingValueSpec,
  isRingKeyId,
  openRingValue,
  sealRingValue,
  splitRingValue,
} from "@chartwarden/shared";

/** The variable that chooses the format NEW sealed billing TINs use. Reads understand both whatever it says. */
export const CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV = "M23_CLAIMMD_EVIDENCE_SEAL_SCHEME";
export type ClaimMdEvidenceSealScheme = "legacy" | "ring";

/** `M23_CLAIMMD_EVIDENCE_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function claimMdEvidenceSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ClaimMdEvidenceSealScheme {
  const raw = env[CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(`${CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

export interface ClaimMdEvidenceCipherOptions {
  /** The format NEW values are written in. Default: `M23_CLAIMMD_EVIDENCE_SEAL_SCHEME` from the process environment (legacy when unset). */
  readonly scheme?: ClaimMdEvidenceSealScheme;
}

const TIN_SEAL_COLUMN = "billing_tin_ciphertext";
const PAYLOAD_SEAL_COLUMN = "payload_ciphertext";
const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("evidence cipher envelope could not be opened"),
};

const ringSpec = (
  input: {
    evidenceId: string;
    organizationId: string;
    providerEntityId: string;
    attemptKey: string;
    recordKind?: "claim" | "notice";
  },
  column: string,
): RingValueSpec => ({
  purpose:
    input.recordKind === "notice"
      ? "m23.claimmd-notice-submission-evidence"
      : "m23.claimmd-submission-evidence",
  column,
  organizationId: input.organizationId,
  rowId: input.evidenceId,
  bindings: { providerEntityId: input.providerEntityId, attemptKey: input.attemptKey },
});

export interface ClaimMdEvidenceKeys {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ version: string; key: Buffer }>;
}

const aad = (input: {
  evidenceId: string;
  organizationId: string;
  providerEntityId: string;
  attemptKey: string;
  recordKind?: "claim" | "notice";
}) =>
  Buffer.from(
    JSON.stringify([
      "chartwarden",
      input.recordKind === "notice"
        ? "claimmd_notice_submission_evidence"
        : "claimmd_submission_evidence",
      "billing_tin",
      1,
      input.evidenceId,
      input.organizationId,
      input.providerEntityId,
      input.attemptKey,
    ]),
    "utf8",
  );

/** Tenant-DEK envelope with evidence-row-bound AAD; provider-row ciphertext cannot be replayed here. */
export function createClaimMdEvidenceCipher(
  keys: ClaimMdEvidenceKeys,
  options: ClaimMdEvidenceCipherOptions = {},
) {
  const scheme = options.scheme ?? claimMdEvidenceSealSchemeFromEnv(process.env);
  return {
    async seal(input: {
      evidenceId: string;
      organizationId: string;
      providerEntityId: string;
      attemptKey: string;
      tin: string;
      recordKind?: "claim" | "notice";
    }) {
      const dek = await keys.dekForOrg(input.organizationId);
      const { version, key } = dek;
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      if (scheme === "ring") {
        // the ring format stores the version label beside the value, so it must be a plain label (the legacy format took any)
        if (!isRingKeyId(version))
          throw new Error("tenant DEK version label is not supported by the ring format");
        return sealRingValue(input.tin, dek, ringSpec(input, TIN_SEAL_COLUMN), ringErrors);
      }
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(input));
      const ciphertext = Buffer.concat([cipher.update(input.tin, "utf8"), cipher.final()]);
      return [
        "v1",
        Buffer.from(version, "utf8").toString("base64url"),
        nonce.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },
    async open(input: {
      evidenceId: string;
      organizationId: string;
      providerEntityId: string;
      attemptKey: string;
      sealed: string;
      recordKind?: "claim" | "notice";
    }) {
      const ringValue = splitRingValue(input.sealed); // a legacy value never contains `:`, so a `<legal version>:` prefix says "ring"
      if (ringValue) {
        const { key } = await keys.dekForOrgVersion(input.organizationId, ringValue.keyId);
        return openRingValue(ringValue, key, ringSpec(input, TIN_SEAL_COLUMN), ringErrors);
      }
      const [versionTag, versionEncoded, nonce, tag, ciphertext] = input.sealed.split(".");
      if (versionTag !== "v1" || !versionEncoded || !nonce || !tag || ciphertext === undefined)
        throw new Error("evidence cipher envelope is malformed");
      const version = Buffer.from(versionEncoded, "base64url").toString("utf8");
      const { key } = await keys.dekForOrgVersion(input.organizationId, version);
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: 16,
      });
      decipher.setAAD(aad(input));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    },
    /** Exact outbound X12 is sealed with a distinct purpose/column subkey and immutable row bindings. */
    async sealPayload(input: {
      evidenceId: string;
      organizationId: string;
      providerEntityId: string;
      attemptKey: string;
      payload: string;
    }) {
      const dek = await keys.dekForOrg(input.organizationId);
      if (dek.key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      return sealRingValue(input.payload, dek, ringSpec(input, PAYLOAD_SEAL_COLUMN), ringErrors);
    },
    async openPayload(input: {
      evidenceId: string;
      organizationId: string;
      providerEntityId: string;
      attemptKey: string;
      sealed: string;
    }) {
      const ringValue = splitRingValue(input.sealed);
      if (!ringValue) throw new Error("outbound artifact cipher envelope is malformed");
      const { key } = await keys.dekForOrgVersion(input.organizationId, ringValue.keyId);
      return openRingValue(ringValue, key, ringSpec(input, PAYLOAD_SEAL_COLUMN), ringErrors);
    },
  };
}
