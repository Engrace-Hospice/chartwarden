# ADR-0117 — One seal/open primitive for symmetric encryption, and hybrid key exchange at the TLS edge

- **Status:** **Accepted** — 2026-12-12. Rollout in progress: the seal/open module, the `arch:cipher-primitive` gate and the committed edge policy (decision 3) are on `main`. The ciphers named in decisions 4 and 5 read both the legacy and the new format, and every write-format setting still defaults to `legacy`, so a stored value is in the new format only once an operator changes a setting. The baseline of existing ciphers shrinks as each file moves.
- **Date:** 2026-12-10
- **Phase:** encryption envelope updates.
- **Extends:** [ADR-0038](ADR-0038-app-layer-envelope-encryption.md) (app-layer envelope encryption:
  per-tenant keys), [ADR-0034](ADR-0034-2fa-secret-at-rest-encryption.md) §3 (the version byte reserved
  for a two-key read path).
- **Related:** [ADR-0045](ADR-0045-platform-kek-custody.md) (the platform KEK and its exit to a KMS),
  [ADR-0049](ADR-0049-tenant-subdomains.md) (the Pangolin/Traefik edge).

## Context

Modules that encrypt at rest each carry their own cipher. All are AES-256-GCM with a 12-byte nonce and a
16-byte tag; they differ in the envelope around that: dotted base64url tokens, several binary layouts, and a
version byte in some. Stored values are sealed with a context (organisation, row, column, key id) so a copy
elsewhere does not open; formats are versioned; a setting selects the write format. Three keys
(`MESSAGING_ENCRYPTION_KEY`, `TWO_FACTOR_ENCRYPTION_KEY`, `M24_CREDENTIAL_ENCRYPTION_KEY`) derive their data
keys from one master; their rotation steps are in the
[ops runbook](../architecture/CHARTWARDEN_OPS_RUNBOOK_v0.1.md) §8.3.3. The list of the files that carry their
own cipher is `scripts/cipher-primitive-baseline.ts`.

Data in transit uses a key exchange; a hybrid group that adds a post-quantum component can be offered first
at the edge, with the classical groups kept as fallback. Data at rest is AES-256-GCM.

## Decision

1. **One symmetric primitive.** Encryption at rest goes through `sealEnvelope` / `openEnvelope`
   (`packages/shared/src/crypto/`). AES-256-GCM only, a 32-byte key, a fresh random 96-bit nonce per seal, a
   128-bit tag that open pins and verifies, a version byte (`0x80` is this module's v1; `0x00`–`0x7F` belong to
   the legacy ciphers), and a **required authenticated context** (a purpose plus named fields such as tenant,
   row and column, bound as the AAD in a length-prefixed encoding; an empty context is refused). A caller
   cannot choose an algorithm, a nonce or a tag length. `open` raises one opaque error whatever failed.
   Layout `version ‖ nonce ‖ ciphertext ‖ tag`, the form eight existing ciphers already share. **One key per
   purpose, and per tenant for tenant data:** NIST SP 800-38D §8.3 caps random-nonce invocations under one
   key at 2^32, and the module cannot count across processes, so the caller owns that budget. Adoption is
   layout-compatible but not context-compatible: a legacy envelope was sealed with a different context, so a
   migrated cipher re-seals lazily under `0x80` and keeps a read path for the legacy bytes.
2. **A gate keeps it one.** `arch:cipher-primitive` fails any new non-test file that calls a cipher
   primitive, under any alias. Two uses are allowlisted with a reason: `tenant-kek.ts` (the platform KEK that
   the seal keys come from, ADR-0045) and the Web Push `aes-128-gcm` transport (an RFC 8291 wire format). The
   existing ciphers sit in a baseline that only shrinks as they migrate.
3. **Hybrid key exchange at the nginx edge.** Add `ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1` to
   `deploy/production/nginx/chartwarden-tls.conf`: the hybrid group is offered first, the classical groups
   stay as fallback, and hybrid is not mandatory. It needs OpenSSL 3.5 or newer, so each edge host's
   `nginx -V` and `openssl version` are checked first (an older build rejects the directive and nginx will not
   reload). The policy gate and the edge live suite follow the file, and
   [SECURITY_HARDENING](../architecture/CHARTWARDEN_SECURITY_HARDENING_v0_2.md) §4.3 is updated in the same
   change. Rollback is removing the one line. Two things the repo cannot test are evidence tasks: that the
   Pangolin/Traefik edge ([ADR-0049](ADR-0049-tenant-subdomains.md)) negotiates the group, and that partner
   connections (clearinghouse, DoseSpot, the AI provider, offsite backup storage) stay classical until the
   vendor upgrades, recorded in the [integration inventory](../architecture/CHARTWARDEN_INTEGRATIONS_v0_1.md).
   The sequencing and rollout evidence are recorded in the hardening plan.
4. **Rotatable keys (direction).** The three master-derived keys become rotatable. Message bodies move to the
   M34 tenant key ring ([runbook](../runbooks/m36-body-key-ring.md)); Medicaid credentials seal under the
   tenant key ring with a new version byte; two-factor secrets, being user-scoped, get an active key plus a
   retired list with ids, the two-key read path ADR-0034 §3 reserved. Rows re-seal lazily on write, with a
   backfill for idle rows, and the old key is retired only after backups holding legacy ciphertext age out.
5. **Contexts for existing ciphers.** M24 credentials, two-factor secrets and the webhook payload cipher are
   the first to adopt the seal module, in the same version bump as the rotation so a row is rewritten once.
   The webhook cipher holds short-lived payloads and changes format for new writes only. The v1 message-body
   format is retired by the key-ring move in decision 4 rather than adopted.

**Amendment 2026-12-10 — Medicaid trading-partner credentials move (decisions 4 and 5).** The two secrets of
`state_medicaid_trading_partner_credential` (`client_secret_cipher`, `sftp_key_cipher`) are sealed with the shared primitive under a
per-column key (HKDF-SHA256 from the tenant's key-ring DEK), bound to the organization, the row id, the column and the DEK version,
and stored as `<DEK version>:<base64 envelope>`. Decision 4 said "a new version byte"; the primitive's 0x80 layout has no key id and
changing it would fork the primitive, so the DEK version sits beside the envelope (and is also bound in the authenticated context),
the same shape as the two-factor secrets (ADR-0034 amendment) and for the same reasons: an operator can count cells per DEK version
without decrypting, a version the ring can no longer supply is refused by name, and the primitive's non-committing property is not
exercised because the one key a value names is the one tried. The row id is the primary key the application generates before it
seals, so a row being created is bound to the id it is inserted with. `M24_CREDENTIAL_SEAL_SCHEME` (`legacy`, the default, or `ring`)
chooses what new writes use and every read understands both formats, so the release that reads the ring format ships before any
value is written in it. With `ring`, a credential save that leaves a secret alone moves it onto the active DEK (a compare-and-set
in the same UPDATE, never failing the save); `scripts/m24-credential-backfill.ts` moves the rows nobody edits, per tenant,
resumably, behind the escrow-drill confirmation. The legacy format and its key stay in service (`credential-crypto.ts` remains in
the cipher-primitive baseline) until no legacy row exists. Operations: OPS_RUNBOOK §8.3.3, "M24 credentials: operator steps".

**Amendment 2026-12-11 — M23 stored secrets move (decisions 4 and 5).** The MAC-portal client secret
(`mac_submitter_credential.client_secret_cipher`) and the tenant clearinghouse account key (`tenant_clearinghouse_config.secret_cipher`)
use the same ring format as the M24 credentials, through one shared helper (`packages/shared/src/crypto/ring-value-seal.ts`, which the
M24 module now also calls): the shared 0x80 envelope under a per-column key (HKDF-SHA256 from the tenant DEK, the purpose as salt and
the column as info), stored as `<DEK version>:<base64 envelope>`. The authenticated context is the organization, the row id, the
column and the DEK version, plus the row facts the legacy format already bound (MAC: provider entity and jurisdiction; clearinghouse:
vendor and mode, which a tenant can change on its one row). The two kinds have their own purpose labels, so a value of one kind does not
open as the other even on the same row id. The row id is generated before the insert (the MAC row takes `existing?.id ?? randomUUID()`;
the clearinghouse row takes a uuid at its first insert), so a value is bound to the id it is stored under. `M23_SECRET_SEAL_SCHEME`
(`legacy`, the default, or `ring`) chooses what new writes use; every read understands both formats and a ring value that does not open
gives the cipher's one existing refusal message. Each save of a secret writes the format the setting names. The existing integer
DEK-version columns record the format (MAC `2` legacy, `3` ring; clearinghouse `1` legacy, `2` ring) and the DEK version is the stored
prefix, so no migration is needed. `ring` needs `M34_TENANT_KEK`, `DATABASE_PLATFORM_URL` and the legacy key at boot, as for M24.
`scripts/m23-secret-backfill.ts` moves the values nobody saves again, per tenant, resumably, behind the same escrow-drill confirmation;
it is a sibling of the M24 command because the tables, the cipher ports and the audit events differ and M23 holds no import of M24.
Both legacy files stay in the cipher-primitive baseline, and `M24_CREDENTIAL_ENCRYPTION_KEY` stays required, until no legacy value of
M24 or M23 exists. The key also stays required after that for the clearinghouse credential fingerprints, which are derived from it
and are not part of this move. A save for a tenant whose ring cannot supply a key answers 503 and writes nothing. Operations: OPS_RUNBOOK §8.3.3, "M23 secrets: operator steps".

**Amendment 2026-12-10 — stored webhook payloads move (decision 5).** The payload cipher shared by the M23 Claim.MD receipts and the
M35 Stripe events (`packages/shared/src/crypto/webhook-payload-cipher.ts`) writes a second format, `v2.<base64url envelope>`, with
the shared primitive: the authenticated context is a fixed purpose plus the key id, the event id and the vendor, all required and
non-empty, and every refusal to open a `v2` value is the one `SealOpenError` (a missing or oversized event id is refused earlier, as a usage error, before any envelope is read). The old `v1.<iv>.<tag>.<ciphertext>` stays readable, byte for byte, and is
still what `WEBHOOK_PAYLOAD_SEAL_SCHEME=legacy` (the default) writes, because a build that predates `v2` cannot read it: the flag is
flipped to `bound` only after every process that reads these rows runs the release. Reads dispatch on the prefix and never try one
format and fall back to the other. Rows already stored are not rewritten and there is no backfill, because the binding protects what
is written from now on. A settled Claim.MD receipt loses its cipher at 90 days, so its `v1` rows age out. A Stripe event is processed
within minutes; Stripe rows keep no stored digest of the plaintext. Two settings, both off by default, close the `v1` tail:
`STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS` (unset keeps every stored Stripe payload; a whole number of days from 1 to 3650 clears the
sealed payload of an event that finished processing that long ago, leaving the row and its write-audit rows) and
`WEBHOOK_PAYLOAD_ACCEPT_V1` (`true` by default; `false` refuses to open a `v1.` value, for both vendors, with the one opaque open error
and a log line naming only the vendor and a count; it needs `WEBHOOK_PAYLOAD_SEAL_SCHEME=bound`). Both are validated at boot, both are on
the compose allow-list, and each is undone by putting the value back (a cleared payload is not restored). The vendor is fixed when a cipher is built (`claimmd`, `stripe`); the event id is passed per call (Stripe: the
event id; Claim.MD: the row's usage, account number and event id as one JSON-encoded key). The cipher keeps its legacy code, so the file
stays in the cipher-primitive baseline until the `v1` reader is removed. Operations: OPS_RUNBOOK §8.3.3, "Stored webhook payloads".
The DoseSpot webhook body cipher (`12-dosespot/webhooks/body-crypto.ts`) is a separate, per-tenant-DEK cipher that stored its bodies
with the organization in the context; it is not part of this move.

**Amendment 2026-12-11 — stored DoseSpot webhook bodies.** The DoseSpot webhook body cipher writes a second format, `v2.<base64url
envelope>`, with the shared primitive under a per-column HKDF-SHA256 subkey of the tenant's key-ring DEK. The authenticated context is a
fixed purpose plus the organization id, the receipt row id, the column and the DEK version. The row id is generated by the ingest code
before the insert (the table's id default is not used), so a body is bound to the row it is inserted as. The old
`v1.<nonce>.<tag>.<ciphertext>` stays readable byte for byte; reads dispatch on the prefix and never try one format and fall back to the
other, and every refusal is the one `SealOpenError`. A `v1.` value keeps its organization-only context, so the row binding applies to
`v2.` values. `DOSESPOT_WEBHOOK_SEAL_SCHEME` (`legacy` by default, `bound`) chooses what new
receipts use; it is validated at boot, is on the compose allow-list, and applies to the writer only. A release that predates `v2` cannot open
a `v2.` value, so the setting is switched to `bound` only after every API and worker host runs this release, and setting it back does not
rewrite what `bound` wrote. There is no backfill: `v1.` rows stay `v1.`, so the file stays in the cipher-primitive baseline for the `v1`
reader and the legacy-scheme writer. A receipt is stored only for a tenant with a secret in `DOSESPOT_WEBHOOK_SECRETS`.
Operations: OPS_RUNBOOK §8.3.3, "Stored DoseSpot webhook bodies".

**Amendment 2026-12-14 — reader-only entries for stores the application cannot re-seal (decision 2).** Decision 2 names two allowlisted
uses and says the baseline only shrinks as files migrate (Consequences: each migration deletes its entry). Moving a file onto the shared primitive changes the stored bytes (the module
writes only `0x80 ‖ nonce ‖ ciphertext ‖ tag` under a required context), so rows written earlier need a reader for the legacy format
until they are gone. For most stores that reader is temporary: rows are re-sealed on write or by a backfill, and the file leaves the
baseline. For a few, the database does not let the application role rewrite the column at all, so no backfill can run under that role and
the legacy rows stay as stored. This amendment adds a third kind of allowlisted use for those files and nothing else:
1. **A reader-only entry.** A file that calls `createDecipheriv` and never `createCipheriv` (and no other primitive), to open legacy-format
   values. It sits in a separate, named list beside the allowlist, each entry with a reason and an exit condition: every legacy row is
   gone, destroyed, or past its retention. The gate's stale-entry check applies unchanged: an entry whose file no longer calls a primitive
   fails the gate, and so does one whose file gains a cipher call. New writes always go through the shared module; a writer in a
   reader-only file is not allowed. A file moves to this list only after its writer has moved onto the module, and the move is made in a code
   change that names the evidence below.
2. **Stores that qualify.** Only a store whose legacy rows cannot be rewritten by the application role, shown from the code and migrations
   on `main`:
   - *Signed visit-note text* (`08-encounters/hearthnote-crypto.ts`). `hearthnote_signed_section.text_cipher` is insert-only for the
     application role; only the tenant-destruction role may update it, as a column grant (migration 1518). The three ciphers of
     `hearthnote_assembled_output` refuse any change once the encounter is signed, other than the destruction role writing the shred
     sentinel (migration 1521). The file also seals the draft free-text column (`hearthnote_selection.free_text_cipher`), which this amendment
     does not claim: those rows follow the ordinary re-seal and backfill path.
   - *Claim.MD submission evidence* (`23-billing-medicare/claimmd-evidence/cipher.ts`). `billing_tin_ciphertext` in
     `claimmd_submission_evidence` (migration 1352) and `claimmd_notice_submission_evidence` (migration 1361) sits behind a trigger that
     refuses every UPDATE and DELETE.
   - *AI invocation payloads* (`32-ai-platform/invocation/payload-cipher.ts`). In `ai_invocation`, the prompt, response and chart-context
     ciphers accept no edit other than replacement by the shred sentinel, and DELETE is refused (trigger `m32_ai_invocation_immutable_columns`,
     migration 0116; the column set is described in `packages/db/src/schema/ai-platform/ai-invocations.ts`).

   **Does not qualify yet.**
   - *EVV coordinates* (`18-evv/coords.ts`), for `evv_event.coords_cipher` only. The table is append-only; the one sanctioned re-seal path,
     `evv_reseal_coords` (migration 0494, widened by 1619), accepts a v1 envelope or a ring value as source and target, keeps the format of
     the row it re-seals, and moves the event row and its `evv_geofence_evaluation.device_coords_cipher` copy together in one call; it cannot
     move a v1 row onto the shared format. `coords.ts` keeps the v1 reader and writer (legacy scheme, v1-row rotation), so it stays on the
     baseline and does not qualify for the reader-only list until no v1 row exists. The geofence copy stays updatable by the application role
     and is not covered.
3. **Considered and not listed.**
   - *Field safety* (`20-field-safety/safety-crypto.ts`): the application role holds UPDATE on most of the tables with a cipher column
     (migration 0111), so those follow the ordinary re-seal path. `safety_sos_location_stream` is insert-only for the application role;
     whether that qualifies it is decided separately.
   - *Messaging bodies* (`packages/messaging/src/crypto/body-crypto.ts`): migrations 1089, 1090 and 1094 define the stored format by its
     first byte (1 legacy, 2 key ring) and re-seal only a legacy value into a key-ring value; migration 1150 swaps labels within the same
     scheme. Decision 5 retires the v1 body format through the
     key ring and does not adopt the shared module's `0x80` for it. That path stays as decision 4 describes it and needs its own decision if it
     is ever to change.
   - Every other file in `scripts/cipher-primitive-baseline.ts` is outside this amendment and stays on the baseline.
4. **What this amendment does not do.** No data is re-encrypted, no setting changes, no migration is added, and nothing is done in production.
   The gate and its lists are unchanged by this text. The follow-up is a code change that adds the reader-only list to
   `scripts/check-cipher-primitive.ts` with the stale-entry check above, and moves a qualifying file into it once its writer uses the shared
   module. Any store whose move needs a migration (for example the EVV re-seal function) is decided in that change, not here.

**Amendment 2026-12-14 (second) — the row-less ring variant, and the message-body envelope stays outside (decisions 2, 4 and 5).**
A row-less ring variant of the ring value exists (`sealRowlessRingValue` and `openRowlessRingValue` in
`packages/shared/src/crypto/ring-value-seal.ts`): a ring value bound to the organisation, the column, the purpose and the DEK version,
not to a row, used where no row id exists at seal time. The owner decided on 2026-12-14 that the message-body key-ring envelope (`0x02`,
`packages/messaging/src/crypto/body-crypto.ts`) stays outside the shared seal module permanently, which settles what item 3 of the
amendment above left open, and that it is to be recorded as an allowlisted kind in the `arch:cipher-primitive` gate; the gate change is
a later, separate code change, and this amendment changes no gate, list, setting or stored value. Decision 5 only retires the v1 body
format through the key ring; that the ring envelope stays outside the shared seal module is decided here.

## Out of scope

- Re-encrypting data at rest for quantum reasons: it is AES-256-GCM already.
- Post-quantum signatures: the signing in use is short-lived Ed25519 service tokens, partner-mandated SMART
  RS384/ES384 and SSH deploy keys. Revisit when partners and libraries support ML-DSA.
- A KMS or HSM: [ADR-0045](ADR-0045-platform-kek-custody.md) defines the exit, which is replacing one adapter.

## Consequences

- The module is additive: nothing imports it until a cipher migrates, so no stored byte changes yet.
- The baseline is the migration worklist; each migration deletes its entry, and the gate fails if it is left.
- AES-GCM does not commit to its key, so a rotation read path that tries several keys must use keys from a
  trusted source, or a later version byte adds a key id.
- This ADR was accepted on 2026-12-12, once the hybrid TLS policy was committed and the first ciphers had adopted the module; rollout and the baseline shrink continue under the dated amendments above.
