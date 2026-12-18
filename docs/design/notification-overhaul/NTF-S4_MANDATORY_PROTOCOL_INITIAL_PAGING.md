# NTF-S4 — M19 mandatory protocol initial paging

## Baseline and gap

Started from `1ced0593385d3d0046c9cd11c207684ed7667721` on
`fix/ntf-s1-rn-coverage-freshness`. M19 already wrote the mandatory escalation and its
`m19.triage_call.escalation_recorded` event in the protocol transaction. The event did not carry the
protocol key or source tier fan-out, declared no M36 consumer, and M36 had no locked initial-page rule.
M19's separate direct AlertPort effect was not the durable production path. The later SLA-breach
notification remains a separate NTF-S3 event and rule.

## Implementation

- Extended the M19 event with typed tier and trigger-kind values plus optional protocol key and
  `notifyTiers`. Optionality keeps older and manual event payloads catalog-valid; M36 does not infer a
  missing D7 classification.
- New protocol applications include the persisted protocol key and the source-computed tier fan-out
  in the same transactional outbox event as the escalation. The M19 initial AlertPort effect was
  removed so the outbox consumer is the single initial-page path. Other M19 alert effects and SLA
  scheduling are unchanged.
- Declared M36 as the event consumer. The existing production `buildM36OncallAlertConsumer` binding
  handles this event through the registered outbox dispatcher.
- M36 validates envelope organization and call identity, mandatory trigger kind, protocol key, tier,
  and tier fan-out. It routes the source's tier audience and each D7-specific audience independently:
  suicidal ideation → MSW and Medical Director; unresponsive/code-blue equivalent → Medical Director;
  suspected abuse/neglect → Compliance Officer; unfulfillable emergency drug request → Medical
  Director. Existing M19 tier-1 supervisor notification is retained. Only the canonical role keys
  named by these policies are used; there is no administrator fallback for a missing required group.
- Each group uses a stable correlation derived from the M19 escalation id and role group. A missing
  audience fails before an empty alert is persisted. Previously successful groups deduplicate on
  retry while missing groups can succeed after role repair. Recipient resolution uses active,
  unexpired organization memberships with the named role; final delivery persistence rechecks active
  organization membership.
- Added a critical, enabled, system-locked M36 platform rule using `role_set`. Existing M36 seed
  reconciliation is idempotent; existing locked-rule protections reject disabling the rule or changing
  its resolver or severity floor. The seed runs during boot with the existing fail-soft behavior. If it
  fails, startup logs the error; `requireRecipients` makes an event without an effective rule fail and
  retry through the outbox rather than persist an empty alert. The separate NTF-S3 mandatory SLA rule
  remains unlocked.
- Added an individual, critical M19-owned attention policy with unavailable lifecycle. Notification
  reads do not acknowledge or resolve the escalation. Alert payloads carry opaque source ids, protocol
  classification, safe generic text, and the existing escalation-inbox link; no patient narrative is
  sent.

## Preserved source behavior and delivery meaning

M19 remains the owner of escalation acknowledgment, response and resolution. No M36 acknowledgment
operation was added. The existing code-blue 911 prompt remains a separate M19 source action; this
consumer never contacts emergency services. The abuse/neglect mandated-reporter lookup retains its
M19/M38 source meaning and is not treated as a notification recipient. No SLA calculation or repeat
cadence changed.

M36 always creates its existing in-app floor for resolved recipients, regardless of ordinary channel
preferences. No mandatory push, SMS, email or voice channel was introduced. A queued in-app delivery
is not proof that a person saw or acted on it.

## Compatibility and limits

No database migration, OpenAPI regeneration or schema change was required. Older pending mandatory
events without `protocolKey` fail closed and must not be classified from narrative or severity; inspect
and remediate such rows through the established outbox/DLQ operations. The four platform D7 protocols
are routed. Other tenant-defined mandatory protocol keys and `tier_5_external` have no approved M36
recipient policy and remain explicit retry/DLQ failures rather than receiving a speculative audience.

The approved external delivery-channel policy and an M40 external-recipient resolver remain unresolved.
The implementation supplies the established in-app floor, but these decisions are required before
claiming complete mandatory paging assurance. Full backend qualification remains deferred to NTF-Q1.

## Focused verification

The focused suite covers all four protocol routes, invalid or missing classification, external tier
failure, partial routing retry/idempotency, organization/call envelope validation, M19 transactional
rollback, locked-rule seed behavior, required-recipient handling, and attention lifecycle semantics.
The database-backed page-chain qualification runs on a private disposable PostgreSQL instance with
synthetic memberships and source rows. It exercises the actual M19 write service and transactional
publisher, registered M36 consumer/dispatcher, alert emitter, and database-backed membership/role
queries for all four D7 families; external transports are not invoked.

Results on the final implementation:

- `bunx vitest run apps/backend/__tests__/m19-m36-initial-pages.test.ts apps/backend/__tests__/oncall-lifecycle.test.ts packages/messaging/__tests__/alert-rules-seed.test.ts packages/messaging/__tests__/locked-rule-floor.test.ts packages/messaging/__tests__/recipient-resolution.test.ts packages/messaging/src/attention/attention-projection.test.ts` — 6 files, 146 tests passed.
- `CHARTWARDEN_TEST_DATABASE_URL=<private disposable PostgreSQL> CHARTWARDEN_TEST_NO_PGVECTOR=1 bun run test:m36:oncall-page-chain:live` — 1 file, 19 tests passed. Synthetic memberships proved the protocol-specific routes and partial-route repair; no external transport was called.
- `node --max-old-space-size=4096 node_modules/typescript/bin/tsc -p node_modules/.cache/ntf-s4-typecheck/tsconfig.json --pretty false` — focused program for the 7 affected test files passed.
- `bun run arch:test-typecheck` — all 3,880 test files are in a typecheck program.
- `bun run arch:outbox-bindings` — 257 live bindings checked; zero declared-but-unbound pairs.
- `bunx biome check apps/backend/__tests__/m36-oncall-page-chain.live.test.ts apps/backend/__tests__/m19-m36-initial-pages.test.ts apps/backend/__tests__/oncall-lifecycle.test.ts apps/backend/src/modules/19-oncall/events-by-m19.ts apps/backend/src/modules/19-oncall/lifecycle/protocol.ts apps/backend/src/modules/19-oncall/routes/write-service-drizzle.ts apps/backend/src/modules/36-messaging/outbox-consumers/oncall-alerts.ts packages/messaging/__tests__/alert-rules-seed.test.ts packages/messaging/__tests__/locked-rule-floor.test.ts packages/messaging/__tests__/recipient-resolution.test.ts packages/messaging/src/attention/attention-policy.ts packages/messaging/src/attention/attention-projection.test.ts packages/messaging/src/seed/alert-rules.ts` — no errors; four non-failing unused-import warnings remain in `write-service-drizzle.ts`.
- `git diff --check` — passed.

The full backend build and full repository suites remain deferred to NTF-Q1 as requested.
