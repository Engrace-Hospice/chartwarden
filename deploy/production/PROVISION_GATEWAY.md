# The M34 tenant provision gateway — an external service you must supply

`M34_PROVISION_GATEWAY_URL` addresses a service that **is not in this repository and is not
deployed by `compose.yml`**. Nothing starts it for you. Until you supply it, tenant provisioning,
tenant storage provisioning/destruction, and invitation delivery all fail at call time, with one
exception: a single-VPS deployment can provision tenants without it (next section). The gateway is
still required for tenant shred, storage destruction and DEK rotation.

## Provisioning without the gateway (single VPS, `tenant.provision` only)

`M34_LOCAL_PROVISIONING_ENABLED=true` opens `tenant.provision` with no gateway. It is opt-in and
defaults to off; with it off nothing described here applies. The three gateway jobs `tenant.provision`
uses are answered in the application process instead:

| Gateway job | Local answer |
|---|---|
| `/dek/wrap` | the `M34_TENANT_KEK` ring (ADR-0045), the same adapter that unwraps tenant DEKs |
| `/storage/tenant-prefixes` | the S3 tenant-storage provisioner over `OBJECT_STORE_*` |
| `/notifications/tenant-invitation` | the M36 transactional-email provider (the three `POSTMARK_*` values); the first-admin link is emailed through it and goes nowhere else |

**Still gateway-only, and still unbound without one:** `tenant.shred` (including
`/storage/tenant-scope/destroy`) and `tenant.dek_rotate`. The switch changes none of that.

What the production boot refuses when the switch is on (`assertProductionEnv`):

- `M34_PROVISION_GATEWAY_ENABLED` is not `false`. The two paths are never active together: the switch
  is refused rather than one silently winning. (The application also throws at boot in any
  environment when a gateway is configured beside the switch.)
- `M34_INVITATION_ACCEPT_URL` is missing, not `https://`, or a reserved placeholder host.
- Any of `OBJECT_STORE_ENDPOINT`, `OBJECT_STORE_ACCESS_KEY`, `OBJECT_STORE_SECRET_KEY` is missing.
- Any of `POSTMARK_SERVER_TOKEN`, `POSTMARK_FROM_ADDRESS`, `POSTMARK_SENDER_VERIFIED=true` is missing or
  malformed. Without a bound provider there is no way to deliver the first-admin link, and the link is
  never shown or logged as a fallback.
- `M34_TENANT_KEK`, `REDIS_URL` or `DATABASE_PLATFORM_URL` is missing (these are already required in
  production; they are listed because local provisioning depends on all three).

Outside production the same gaps are not fatal: the capability simply stays unbound (a boot line names
what is missing, never a value) and `tenant.provision` answers `M34InfraPortUnbound`.

With the switch on, the process constructs the provision worker and the three platform sweeps (BAA expiry,
support-session close, onboarding advance). It does not construct the DSAR-export, tenant-export or
bundle-expiry workers, which stay with the gateway block; those capabilities remain unbound without a gateway.

The send runs inside the job's database transaction, so during an email-provider outage it holds a
platform-database connection for the provider's retry window (about 40 seconds at most) per attempt.

The email is sent before the transaction commits. If the commit fails after a successful send, or the
provider accepts a message and then times out, the retry sends a second email with a fresh token; only
the newest link works.

A failed send fails the job step and rolls the invitation row back, so a retry mints a fresh token.
The email is neutral (no tenant, patient or invitee name), goes to the first-admin address of the
provisioning request, and the application never logs the token, the link or the address.

## Deliberately running without this gateway

Set `M34_PROVISION_GATEWAY_ENABLED=false` in production to omit this external capability. The
deployment will then not require the gateway URL, token, or invitation URL, and the application will
not construct the provisioning workers. Tenant provisioning, DEK rotation, storage destruction, and
first-admin invitation delivery refuse with 503 (tenant provisioning and invitation delivery excepted when
`M34_LOCAL_PROVISIONING_ENABLED=true`, above); no work is silently queued for a worker that is not
running. The switch defaults to `true` to preserve the fail-closed production contract.

This is **not** a switch for tenant encryption. `M34_TENANT_KEK` and `DATABASE_PLATFORM_URL` remain
mandatory in production because they decrypt existing tenant data. Removing or replacing a KEK can
make existing ciphertext permanently unreadable; use the documented rotation procedure instead.

> **Name collision, read this once.** The `provision` service in `deploy/production/compose.yml`
> is **not** this gateway. It is a one-shot container running
> `scripts/db/provision-runtime-roles.ts`, which creates the database's runtime roles and exits.
> The two share a word and nothing else.

## Why it is external

[ADR-0038 §3](../../docs/adr/ADR-0038-app-layer-envelope-encryption.md) makes key management a
port. The current production binding is the application-held `M34_TENANT_KEK` described in
[ADR-0045](../../docs/adr/ADR-0045-platform-kek-custody.md): it wraps and unwraps tenant DEKs, so
the gateway's `/dek/*` endpoints are not used when that KEK is configured. They remain the
compatible path for a future KMS/HSM binding. This external gateway is the boundary for
storage destruction and DEK rotation. With `M34_LOCAL_PROVISIONING_ENABLED=true` the application process
itself holds the object-store credential and the email-provider token for `tenant.provision`.

The client is `apps/backend/src/modules/34-saas-tenant-platform/provision-gateway.ts`. **It is the
authority**; this document is derived from it. If the two disagree, the client is right and this
file is stale.

## Transport

Every call is `POST`, JSON in and JSON out, to `${M34_PROVISION_GATEWAY_URL}${path}` with:

```
authorization: Bearer ${M34_PROVISION_GATEWAY_TOKEN}
accept: application/json
content-type: application/json
```

Any status outside `200`–`299` fails the call. The timeout is
`M34_PROVISION_GATEWAY_TIMEOUT_MS` (default `30000`, accepted range `1000`–`120000`).
`M34_PROVISION_GATEWAY_URL` must be `https://` in production and must not be an RFC 2606 reserved
placeholder host — `assertProductionEnv()` refuses to boot otherwise (#115).

The client **validates every response** and throws on anything it does not recognise, so a
gateway that returns `200 {}` fails loudly rather than silently provisioning nothing.

## The five endpoints

### `POST /dek/wrap` — mint and KEK-wrap a per-tenant DEK

| | |
|---|---|
| Request | `{ "organizationId": "<uuid>" }` |
| Response | `{ "wrappedCiphertextB64": "<non-empty base64>", "kekId": "<non-empty string>" }` |
| Called by | tenant provisioning (`tenant.provision` worker) |
| Rejected if | either field is missing, not a string, or empty |

Mint a fresh 256-bit DEK, wrap it under your KEK, return the wrapped blob and the identifier of
the KEK you used. `kekId` is stored beside the wrapped DEK and handed back on every unwrap, so it
must remain resolvable for as long as any tenant row references it — this is what makes KEK
rotation possible without re-wrapping every tenant at once.

**The plaintext DEK must not appear in this response.** Provisioning stores only the wrapped form.

### `POST /dek/unwrap` — unwrap a stored DEK

| | |
|---|---|
| Request | `{ "wrappedCiphertextB64": "<base64>", "kekId": "<string>" }` |
| Response | `{ "plaintextDekB64": "<base64 of exactly 32 bytes>" }` |
| Called by | every encrypted-column read/write, through `KekUnwrapPort` |
| Rejected if | the field is missing/not a string, or decodes to anything other than 32 bytes |

This is the hot path — it backs `TenantKeyProvider.dekForOrg()`, so it sits under every read of an
encrypted column. Cache accordingly on your side, and note that the client zero-fills a
wrong-length buffer before throwing.

A DEK this endpoint refuses to unwrap is the mechanism behind **crypto-erase**: tenant shred
destroys the key, and every subsequent read fails closed rather than returning plaintext. Do not
add a fallback that reconstructs a destroyed key.

### `POST /storage/tenant-prefixes` — provision per-tenant object-storage prefixes

| | |
|---|---|
| Request | `{ "organizationId": "<uuid>", "prefixes": ["<prefix>", …] }` |
| Response | `{ "prefixesEnsured": ["<prefix>", …] }` |
| Called by | tenant provisioning |
| Rejected if | not an array of strings, **or if any requested prefix is absent from the response** |

The client checks containment, not equality: returning more than was asked is allowed, returning
fewer is a hard failure. Ensure-semantics — this is called on re-provision and must be idempotent.

### `POST /storage/tenant-scope/destroy` — destroy a tenant's object scope

| | |
|---|---|
| Request | `{ "organizationId": "<uuid>", "expectedPrefix": "tenant-<organizationId>/", "includeVersionsAndDeleteMarkers": true }` |
| Response | `{ "prefix": "<must equal expectedPrefix>", "objectsDeleted": <non-negative safe integer> }` |
| Called by | the tenant shred worker |
| Rejected if | `prefix` differs from `expectedPrefix`, or `objectsDeleted` is not a non-negative safe integer |

`expectedPrefix` is computed by the client and echoed back for confirmation. **Treat a mismatch as
a bug on your side and delete nothing** — the echo exists so that a gateway which resolved a
different scope than the caller intended cannot destroy it silently. `includeVersionsAndDeleteMarkers`
is always `true`: object versions and delete markers survive an ordinary delete, and a retained
version of a PHI object defeats the destruction certificate this call is issued for.

The scope is the tenant's bucket, `tenant-<organizationId>`: one bucket per tenant, with object keys
inside it that carry no tenant prefix (`documents/…`, `exports/…`). Remove every object, every
version and every delete marker in that bucket. The response is a report, not the proof: after the
call returns, the platform lists the bucket's versions and delete markers itself, and refuses to
destroy the DEK unless that listing is empty (or the bucket is gone). A gateway that reports success
over a non-empty bucket therefore blocks the shred rather than completing it, and the tenant stays
in `destruction_pending` until a retry finds the bucket empty.

This is irreversible and is one half of tenant offboarding; the other half is the DEK destruction
above.

### `POST /notifications/tenant-invitation` — deliver a tenant invitation

| | |
|---|---|
| Request | `{ "to": "<email>", "inviteeFullName": "<string>", "invitationUrl": "<string>", "expiresAt": "<Date, JSON-serialised>" }` |
| Response | `{ "accepted": true }` |
| Called by | tenant onboarding |
| Rejected if | `accepted` is not exactly boolean `true` |

`invitationUrl` is built as `${M34_INVITATION_ACCEPT_URL}/${rawToken}` — that env var is the base,
and it must point at your **web app**'s `/tenant-invite` route (`accept-tenant-invitation.tsx`; the `/invite`
route is the M2 organization-invitation page and cannot redeem this token), not at the gateway. The token in that URL is the raw
invitation secret; it is delivered here and stored only as a hash, so this payload is sensitive and
must not be logged.

`accepted: true` should mean *handed to the mail transport*, not *delivered to a human inbox*.

## Checklist before a production boot

- [ ] The gateway is deployed, reachable from the `api` and `worker` containers, and serves TLS.
- [ ] `M34_PROVISION_GATEWAY_URL` is its real `https://` origin — not a placeholder.
- [ ] `M34_PROVISION_GATEWAY_TOKEN` is at least 32 characters and is a secret the gateway checks.
- [ ] `M34_INVITATION_ACCEPT_URL` points at the web app's invitation-accept route.
- [ ] All five endpoints answer, and a provision → unwrap round-trip works end to end.
- [ ] `kekId` values issued by `/dek/wrap` stay resolvable by `/dek/unwrap` across a KEK rotation.

Nothing in CI or in the deploy's smoke test exercises this gateway today, so a misconfiguration
here surfaces at the first tenant operation rather than at deploy time.
