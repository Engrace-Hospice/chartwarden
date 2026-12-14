/**
 * Files that call a cipher primitive directly and predate the shared seal/open module
 * (`packages/shared/src/crypto/seal-envelope.ts`, ADR-0117). Read by `scripts/check-cipher-primitive.ts`
 * (`bun run arch:cipher-primitive`).
 *
 * Each entry names the file's envelope layout so a migration can be planned from this list. The list is a ratchet:
 *   - a NEW file that calls a primitive fails the gate until it uses the seal module (or, for a use the seal
 *     module cannot cover, is allowlisted in the gate WITH a reason);
 *   - an entry whose file no longer calls a primitive (migrated, moved, deleted) fails the gate until it is
 *     deleted, so this file only shrinks.
 * An entry is a statement about a FILE: it does not stop a baselined file from adding a second cipher.
 */
const PENDING = "legacy format; moves to the shared primitive in a later change (ADR-0117)";
const DOTTED = `${PENDING}; dotted base64url token v1.[keyVersion.]nonce.tag.ciphertext`;
const VERSION_NONCE_CT_TAG = `${PENDING}; binary version‖nonce‖ciphertext‖tag`;
const VERSION_LEN_PREFIXED = `${PENDING}; binary 0x01‖keyVersionLen‖keyVersion‖nonce‖tag‖ciphertext`;

export const CIPHER_PRIMITIVE_BASELINE: Readonly<Record<string, string>> = {
  // ── apps/backend: bootstrap ──────────────────────────────────────────────────────────────────────
  "apps/backend/src/bootstrap/claimmd-payload-cipher.ts": `${PENDING}; token v1.<keyId>. then nonce, tag, ciphertext; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under CLAIMMD_PAYLOAD_SEAL_SCHEME=bound`,

  // ── apps/backend: modules ────────────────────────────────────────────────────────────────────────
  "apps/backend/src/modules/02-identity/tax-id-cipher.ts": `${DOTTED}; the v2 reader and the legacy-scheme writer, new writes use the shared ring value under M2_TAX_ID_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/05-patient/identifiers/identifier-cipher.ts": `${VERSION_LEN_PREFIXED}; the 0x01 reader and the legacy-scheme writer, new writes use the shared ring value under M5_IDENTIFIER_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/08-encounters/hearthnote-crypto.ts": `${DOTTED}; the v1 reader (signed note text is immutable, so legacy rows stay) and the legacy-scheme writer, new writes use the shared ring value under M8_HEARTHNOTE_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/12-dosespot/tenant-config/secret-cipher.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared ring value under DOSESPOT_CLINIC_SECRET_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/12-dosespot/webhooks/body-crypto.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under DOSESPOT_WEBHOOK_SEAL_SCHEME=bound`,
  "apps/backend/src/modules/16-bereavement/bereavement-crypto.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under M16_BEREAVEMENT_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/18-evv/coords.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer (captures and v1-row rotation), new captures use the shared ring value under M18_EVV_COORDS_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/20-field-safety/safety-crypto.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared ring value under M20_FIELD_SAFETY_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/22-documents/extraction/candidate-value-cipher.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under M22_CANDIDATE_VALUE_SEAL_SCHEME=ring`,
  // The evidence and batch tables refuse every UPDATE and DELETE, so a legacy row can never be re-sealed: the legacy reader stays while one exists.
  "apps/backend/src/modules/23-billing-medicare/claimmd-evidence/cipher.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared ring value under M23_CLAIMMD_EVIDENCE_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/23-billing-medicare/claimmd-tenant-inbox/cipher.ts": `${PENDING}; binary nonce‖tag‖ciphertext, no version byte; the legacy reader and the legacy-scheme writer, new writes use the shared seal module under M23_CLAIMMD_INBOX_SEAL_SCHEME=ring`,
  // The legacy format: still written under M23_SECRET_SEAL_SCHEME=legacy (the default) and read for every value not yet moved onto the
  // tenant ring (secret-ring.ts, which uses the shared seal module). Delete this entry once no legacy value exists.
  "apps/backend/src/modules/23-billing-medicare/routes/secret-cipher.ts": `${VERSION_NONCE_CT_TAG}; legacy format, read until every value is on the ring`,
  // The same legacy format for the clearinghouse account key, with the same two settings and the same exit condition.
  "apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/secret-cipher.ts": `${VERSION_NONCE_CT_TAG}; legacy format, read until every value is on the ring`,
  // The legacy format: still written under M24_CREDENTIAL_SEAL_SCHEME=legacy (the default) and read for every row not yet moved onto
  // the tenant ring (credential-ring-seal.ts, which uses the shared seal module). Delete this entry once no legacy row exists.
  "apps/backend/src/modules/24-billing-medicaid/credential-crypto.ts": `${VERSION_NONCE_CT_TAG}; legacy format, read until every row is on the ring`,
  "apps/backend/src/modules/26-cap/psr/psr-file-store.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under M26_PSR_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/29-external-interfaces/inbound/inbound-crypto.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under M29_INBOUND_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/29-external-interfaces/outbound/dispatch-crypto.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under M29_OUTBOUND_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/30-quality/cahps/phi-cipher.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under M30_CAHPS_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/31-portal/portal-crypto.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under M31_PORTAL_SEAL_SCHEME=ring`,
  "apps/backend/src/modules/32-ai-platform/invocation/payload-cipher.ts": `${VERSION_LEN_PREFIXED}; the 0x01 reader (AI payloads are immutable, so legacy rows stay) and the legacy-scheme writer, new writes use the shared ring value under M32_AI_PAYLOAD_SEAL_SCHEME=ring`,

  // ── packages ─────────────────────────────────────────────────────────────────────────────────────
  "packages/auth/src/identity/two-factor-crypto.ts": VERSION_NONCE_CT_TAG,
  // Two formats live in this file. The 0x01 envelope (version‖nonce‖ciphertext‖tag) is the legacy format: its reader stays while a 0x01 row exists and its writer
  // while M36_BODY_SEAL_SCHEME=legacy (the default) is a supported setting. The 0x02 key-ring envelope (keyVersionLen‖keyVersion‖nonce‖ciphertext‖tag) is the
  // format 0x01 retires into (ADR-0117 decision 5: the key ring, not the shared module); it is written under M36_BODY_SEAL_SCHEME=ring and, under any setting,
  // for M23 notice artifacts and by the backfill. This entry is therefore permanent: deleting the 0x01 reader and writer leaves the 0x02 code, and the entry, in place.
  "packages/messaging/src/crypto/body-crypto.ts": `binary 0x01‖nonce‖ciphertext‖tag (legacy: the reader stays while a 0x01 row exists, the writer while M36_BODY_SEAL_SCHEME=legacy is supported) and the key-ring envelope 0x02‖keyVersionLen‖keyVersion‖nonce‖ciphertext‖tag (the format 0x01 retires into under ADR-0117 decision 5, not moved onto the shared primitive; this part of the entry stays after the 0x01 code is deleted)`,
  "packages/shared/src/crypto/webhook-payload-cipher.ts": `${DOTTED}; the v1 reader and the legacy-scheme writer, new writes use the shared seal module under WEBHOOK_PAYLOAD_SEAL_SCHEME=bound`,
  "packages/subscription-billing/src/pseudonym/key-envelope.ts": `${VERSION_NONCE_CT_TAG}; the 0x01 reader and the legacy-scheme writer, new writes use the shared seal module (0x80) under M35_PSEUDONYM_SEAL_SCHEME=bound`,
};
