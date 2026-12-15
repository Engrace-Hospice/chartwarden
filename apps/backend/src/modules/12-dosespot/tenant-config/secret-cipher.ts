// apps/backend/src/modules/12-dosespot/tenant-config/secret-cipher.ts — seals a tenant's DoseSpot clinic credential (the clinic
// key, and the Subscription-Key when the tenant has its own) in `dosespot_clinic_registration.secret_cipher`.
//
// SEALED UNDER THE M34 TENANT KEY RING (the same `TenantKeyProvider` the webhook-body cipher uses), so a tenant shred (key-ring
// destruction) makes the credential permanently unreadable, and the DEK version rides in `secret_dek_ref` for rotation. The
// bundle is ONE JSON envelope: AES-256-GCM, a fresh random 96-bit nonce, `v1.<nonce>.<tag>.<ciphertext>` (base64url).
//   AAD   m12:dosespot_clinic_registration:secret:v1 | organization | environment | clinic id. The envelope is bound to the row
//         it was sealed for: a ciphertext copied to another tenant, the other environment (a sandbox key read as production) or
//         another clinic fails authentication.
// Fail-closed: an envelope that does not open throws ONE generic error (never the key ring's message, never a node crypto
// message: neither is an oracle) and never yields an empty secret; plaintext is never put in an error, a log line or an audit row.
//
// TWO STORED FORMATS, told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<nonce>.<tag>.<ciphertext>   (base64url) the envelope above. What every row written before the `ring` scheme is, and what the `legacy`
//                                   scheme still writes, so the previous release can read it. Never contains `:`.
//   <dekVersion>:<base64>           the shared "ring value" (ADR-0117, packages/shared ring-value-seal.ts): the shared seal envelope under a
//                                   per-column subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the registration row, the column,
//                                   the environment, the clinic id and the DEK version. The row id is the organisation id: the table holds exactly
//                                   one registration per organisation (`dosespot_clinic_registration_org_uq`) and the cipher is called with no
//                                   row id of its own. The DEK version is also in `secret_dek_ref`; the two must agree, and a relabelled value
//                                   fails authentication.
// WHICH ONE IS WRITTEN is `DOSESPOT_CLINIC_SECRET_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only; a release that
// predates the ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release,
// and setting it back does not rewrite what `ring` wrote (a credential is rewritten when the tenant re-enters or rotates it). READS understand
// both. No backfill: a `v1.` row stays `v1.`. The `v1` code below is the hand-rolled cipher left in this file (arch:cipher-primitive baseline).
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DoseSpotEnvironment } from "@chartwarden/dosespot";
import {
  type RingValueErrors,
  type RingValueSpec,
  openRingValue,
  sealRingValue,
  splitRingValue,
} from "@chartwarden/shared";
import type { DoseSpotWebhookKeyProvider } from "../webhooks/body-crypto";

/** The variable that chooses the format NEW sealed clinic credentials use. Reads understand both whatever it says. */
export const CLINIC_SECRET_SEAL_SCHEME_ENV = "DOSESPOT_CLINIC_SECRET_SEAL_SCHEME";
export type ClinicSecretSealScheme = "legacy" | "ring";

/** `DOSESPOT_CLINIC_SECRET_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function clinicSecretSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ClinicSecretSealScheme {
  const raw = env[CLINIC_SECRET_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(`${CLINIC_SECRET_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

export interface ClinicSecretCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: ClinicSecretSealScheme;
}

const SEAL_PURPOSE = "m12.dosespot-clinic-secret";
const SEAL_COLUMN = "secret_cipher";

const ringErrors: RingValueErrors = {
  keyUnavailable: (action) =>
    new Error(action === "seal" ? "tenant DEK must be 32 bytes" : UNREADABLE),
  unreadable: () => new Error(UNREADABLE),
};

const ringSpec = (organizationId: string, context: ClinicSecretContext): RingValueSpec => ({
  purpose: SEAL_PURPOSE,
  column: SEAL_COLUMN,
  organizationId: organizationId.toLowerCase(),
  rowId: organizationId.toLowerCase(), // one registration per organisation (unique organization_id)
  bindings: { environment: context.environment, clinicId: context.clinicId },
});

const VERSION = "v1";
const NONCE_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const UNREADABLE = "clinic secret cipher: ciphertext did not open";

/** What is sealed: the clinic key, and the Subscription-Key only when the tenant has its own (else the platform's applies). */
export interface ClinicSecretBundle {
  readonly clinicKey: string;
  readonly subscriptionKey?: string;
}

/** What a sealed secret is bound to besides the tenant. */
export interface ClinicSecretContext {
  readonly environment: DoseSpotEnvironment;
  readonly clinicId: string;
}

export interface ClinicSecretCipher {
  encrypt(
    organizationId: string,
    bundle: ClinicSecretBundle,
    context: ClinicSecretContext,
  ): Promise<{ readonly cipher: string; readonly dekRef: string }>;
  decrypt(
    organizationId: string,
    context: ClinicSecretContext,
    sealed: string,
    dekRef: string,
  ): Promise<ClinicSecretBundle>;
}

const aadFor = (organizationId: string, context: ClinicSecretContext): Buffer =>
  Buffer.from(
    [
      `m12:dosespot_clinic_registration:secret:${VERSION}`,
      organizationId.toLowerCase(),
      context.environment,
      context.clinicId,
    ].join("|"),
    "utf8",
  );

/** The bundle out of the opened plaintext; a payload of any other shape is unreadable, never a partial secret. */
function bundleOf(plaintext: string): ClinicSecretBundle {
  const parsed: unknown = JSON.parse(plaintext);
  const r = parsed as { clinicKey?: unknown; subscriptionKey?: unknown } | null;
  if (typeof r?.clinicKey !== "string" || r.clinicKey === "") throw new Error("shape");
  if (r.subscriptionKey !== undefined && typeof r.subscriptionKey !== "string") {
    throw new Error("shape");
  }
  return {
    clinicKey: r.clinicKey,
    ...(r.subscriptionKey ? { subscriptionKey: r.subscriptionKey } : {}),
  };
}

export function buildClinicSecretCipher(
  keys: DoseSpotWebhookKeyProvider,
  options: ClinicSecretCipherOptions = {},
): ClinicSecretCipher {
  const scheme = options.scheme ?? "legacy";
  return {
    async encrypt(organizationId, bundle, context) {
      const dek = await keys.dekForOrg(organizationId);
      const { version, key } = dek;
      if (key.byteLength !== KEY_LEN) throw new Error(`tenant DEK must be ${KEY_LEN} bytes`);
      if (scheme === "ring") {
        return {
          cipher: sealRingValue(
            JSON.stringify(bundle),
            dek,
            ringSpec(organizationId, context),
            ringErrors,
          ),
          dekRef: version,
        };
      }
      const nonce = randomBytes(NONCE_LEN);
      const c = createCipheriv("aes-256-gcm", key, nonce);
      c.setAAD(aadFor(organizationId, context));
      const ct = Buffer.concat([c.update(JSON.stringify(bundle), "utf8"), c.final()]);
      return {
        cipher: [
          VERSION,
          nonce.toString("base64url"),
          c.getAuthTag().toString("base64url"),
          ct.toString("base64url"),
        ].join("."),
        dekRef: version,
      };
    },
    async decrypt(organizationId, context, sealed, dekRef) {
      try {
        const ringValue = splitRingValue(sealed); // a legacy value never contains `:`, so a `<legal version>:` prefix says "ring"
        if (ringValue) {
          // the cell's DEK version is authenticated; the column must name the same one
          if (ringValue.keyId !== dekRef) throw new Error("dek ref");
          const { key } = keys.dekForOrgVersion
            ? await keys.dekForOrgVersion(organizationId, ringValue.keyId)
            : await keys.dekForOrg(organizationId);
          return bundleOf(
            openRingValue(ringValue, key, ringSpec(organizationId, context), ringErrors),
          );
        }
        const [v, nonce, tag, ct] = sealed.split(".");
        if (v !== VERSION || !nonce || !tag || !ct) throw new Error("envelope");
        const { key } = keys.dekForOrgVersion
          ? await keys.dekForOrgVersion(organizationId, dekRef)
          : await keys.dekForOrg(organizationId);
        // `authTagLength` AND an explicit length check: Node accepts a truncated GCM tag unless told otherwise, which would leave a
        // 32-bit forgery surface to anyone who can write the row
        const tagBytes = Buffer.from(tag, "base64url");
        if (tagBytes.byteLength !== TAG_LEN) throw new Error("tag");
        const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
          authTagLength: TAG_LEN,
        });
        d.setAAD(aadFor(organizationId, context));
        d.setAuthTag(tagBytes);
        return bundleOf(
          Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8"),
        );
      } catch {
        throw new Error(UNREADABLE); // one generic refusal: no cause is an oracle
      }
    },
  };
}
