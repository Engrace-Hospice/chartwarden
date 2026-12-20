# STEDI-S3C1 — Authoritative Test Routing

**Disposition: `STEDI_S3C1_PARTIAL`**

The server-owned Stedi Test route resolver and its RLS-backed route record are implemented and exercised against disposable PostgreSQL. The valid route and selected drift/refusal boundaries pass. The full negative route matrix and operator route-record provisioning workflow remain for S3C2. Staging dispatch remains disabled.

## References

- Branch: `integration/stedi-s2q-20261219`
- Starting HEAD: `dddbfe09993b4450c5806ab09781a54c2de327de`
- PR #1408 remains the existing Draft integration PR; its base and remote head were unchanged at preflight.
- Related shared PR histories were preserved; no merge, rebase or deployment occurred.

## Authoritative routing contract

The resolver in `apps/backend/src/modules/23-billing-medicare/services/stedi-test-payer-route.ts` receives only the server-pinned staging target. It does not accept account, payer, submitter, receiver, route fingerprint or caller-provided proof as authoritative. Its dependencies are supplied at server composition. It refuses if the runtime is not the pinned staging identity, the target differs, or dispatch is enabled.

Under `withOrgContext` it reads and binds:

- The exact claim, tenant, provider, patient, admission and service period.
- Effective Medicare FFS coverage for the complete service period and the active canonical Medicare payer/X12 payer ID.
- The tenant's persisted Stedi Test clearinghouse configuration, status, attested verification metadata and credential fingerprint identity.
- The approved M23 Stedi Test route for the exact organization, provider and payer, effective over the claim service period and bound to the current clearinghouse configuration version.
- The current provider-scoped `billing_edi_profile` with route key `stedi`, including submitter, receiver and application code.

The resolver returns a proof containing the approved Stedi-specific payer ID, account and credential references/fingerprint, route fingerprint, EDI party identifiers, and opaque route/config record IDs. It never returns the credential.

Migration `1629_m23_stedi_test_payer_route.sql` adds the Test-only M23 route record. It is organization scoped, provider and payer scoped, tied to a tenant clearinghouse config, effective dated, approval attributed, auditable and disable/revoke only after creation. RLS is enabled and forced. `chartwarden_app` receives `SELECT` only; `chartwarden_admin` has `INSERT` and can update only revocation/disable fields. The migration administrator was used only for disposable fixture setup. No general account or payer-routing redesign was added.

The route fingerprint is a versioned SHA-256 digest over canonical route, claim, payer update, config and EDI profile facts. Credential identity keeps the existing contracts separate: `credentialAccountReference()` is compared to the pinned account reference, while the existing keyed HMAC fingerprint and key ID are compared to the persisted tenant config. The resolver does not treat the HMAC fingerprint as a SHA-256 digest or log the decrypted credential.

The resolver is wired into the server-owned staging bootstrap, staging clearinghouse context and 837I party/profile selection. A missing resolver refuses the staging context. Ordinary non-staging routing and Claim.MD behavior are unchanged. No customer-facing route or campaign authority was added.

## PostgreSQL qualification

The exact committed migration source was applied by the repository migration runner to a fresh task-owned database. The registry row for migration 1629 has checksum `4e8c0de33449675cbb1c733bdfd82dcd7f81dec3ec6b1a55baf78f667c3099b3`, matching the committed migration file. The database identity was `cw_stedi_test_s3c1r3a7` on task-owned cluster system identifier `7721423002248036387`.

Live metadata checks confirmed `chartwarden_app` is login-capable and `NOBYPASSRLS`; the new route table has both RLS and FORCE RLS enabled. Its tenant policy constrains `organization_id` to `app.org_id`. The role has `SELECT`, not `INSERT`; the internal admin role is `NOLOGIN` and has `INSERT`, but only the listed status/revocation fields are updatable. The test executed its normal reads as `chartwarden_app` and confirmed a foreign-tenant route row was invisible.

The disposable test used fictional identifiers and a synthetic-only encrypted credential generated in-process. It did not read any private credential file or use a genuine Stedi key. Test services ran in an internal-only task-owned container network. Repository paths were mounted read-only; writable test cache locations were temporary volumes. The database and Redis resources were task-owned and removed after qualification.

## Focused results

| Check | Result |
|---|---|
| Disposable M23 staging integration | 1 passed; 1 existing worker case skipped in S3PR mode; 0 failed. The passing test covers normal assembly/validation/READY and durable evidence rehydration, plus S3C1 route setup and checks. |
| Authoritative route resolution | Passed for exact synthetic Stedi Test config, effective claim coverage, approved payer route and matching EDI profile. |
| Staging context binding | Passed: resolved payer, account reference and route fingerprint feed the staged 837I context. |
| Missing resolver | Passed: staging context refuses instead of echoing target data. |
| RLS and write boundary | Passed: `chartwarden_app` cannot insert and cannot see the foreign-tenant route. |
| EDI drift | Passed: changing the receiver/profile version after route review is refused. |
| 837I loader unit regressions | 66 passed across the directly affected loader and clearinghouse-context tests; the new case proves stage route selection and fingerprint/account binding. |
| Backend TypeScript project | Passed with Node 24 and a 5.5 GiB heap. |
| Migration numbering / compatibility / tenancy / manifest mirror | Passed: ordinals unique; migration compatibility declarations valid; tenancy check passed; manifest mirrors matched. |
| Changed-file Biome | 0 errors; 21 warnings, all in the large backend composition root (`apps/backend/src/index.ts`). The remaining changed source files had no diagnostics. |
| Architecture/module/ADR documentation checks | Passed; three pre-existing missing `verified-against` stamps were warn-only. |
| External healthcare/vendor requests | 0. Genuine claim POSTs | 0. |

The route-focused unit command used the installed Node 24 Vitest runner with `BUN_OPTIONS=--no-env-file`. The live PostgreSQL test used `STEDI_S2Q_LIVE=1` and `STEDI_S3PR_LIVE=1`; no vendor transport was activated. These intercepted/offline checks do not establish a genuine Stedi transaction or vendor acceptance.

## Coverage limits and next boundary

This is a partial qualification. The current evidence does not yet cover every requested negative scenario, including draft/inactive account states, all wrong-account and wrong-payer permutations, route expiry/revocation, credential rotation, route-record concurrency, and stale-cache behavior. No route cache exists in this implementation; each resolution re-reads the bound records. Full route-record lifecycle and approved operator provisioning are not exposed yet. S3C2 must add that control-plane ownership and complete the remaining negative matrix before campaign authorization can consume this as a fully qualified operator-managed route.

The persisted config's Stedi connection verification is still the existing administrator attestation, not proof of a vendor-side connection. The new route record establishes reviewed Test routing only; it does not establish production enrollment or a real payer route. Account-specific storage download qualification and long-term hostname stability remain as previously documented.

`stediTestStagingRuntimeFromEnv` still yields `dispatchEnabled: false`; this change does not activate Stedi HTTP. No campaign table, request budget, emergency activation control or external request was added. A valid route proof is not submission authority.

## Cleanup and preservation

Only task-owned disposable PostgreSQL, Redis, volumes and internal networks were removed after the final checks. The six pre-existing stashes and protected references were not changed. No persistent qualification database, private credential, protected fixture, production/secondary VPS or unrelated worktree was accessed. The local implementation and sanitized evidence are limited to this staging route/read path.
