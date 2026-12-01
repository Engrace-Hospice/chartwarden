# M41 held-acknowledgment replay (CW-PI-07)

Operator runbook for `bun run m41:replay-held-acks`. Nothing here is run by a coding session or CI against production: the
dry-run report and the apply are the operator's steps.

## What it does

A payer-stage acknowledgment that cannot be applied yet is kept in `commercial_ack_quarantine` (ids and codes, no patient
data) instead of being lost. The pull replays held rows on its own every cycle. This tool is the on-demand, reviewable version:
a read-only **plan** says what would replay and, for every row that would not, the code that blocks it; an **apply**, capped
and attributed, replays only what the plan named.

It replays through the same function the pull uses (`applyValidEvent`), so a replay records exactly what a pull would. It
holds no clearinghouse: it never sends, resends or inquires. It never deletes, abandons or rewrites a row it does not apply,
and it never touches a row past the 45-day window. Re-running finds nothing left to do.

## Which rows replay, per reason

| Reason held | Replays when | What stays manual |
| --- | --- | --- |
| `no_receipt` (payer answer, no recorded receipt) | the submission now has a recorded receipt (`sent`), or the held answer is clearinghouse-stage | still `in_doubt` or `queued`: a person reconciles the submission first (the existing reconcile route), then re-run |
| `scope_mismatch` (control number belongs to another provider entity) | the same provider entity now has its own matching submission | the answer is never moved to the other provider entity; if the submission never exists, the row ages out audited |
| `vendor_mismatch` (submission went out through another clearinghouse) | the submission now went out through the stream the answer came from | the answer is never applied under a different clearinghouse; if that never happens, the row ages out audited |
| `malformed` (failed validation, nothing kept) | never: there is nothing to replay | a person closes it with the `resolve` route (`POST .../ack-quarantine/:id/resolve`) |

The payer-stage answer carries no payer id and no receipt id, so the checks are the ones the pull makes: provider-entity scope,
control number, the clearinghouse the submission was sent through, and the receipt rule. A replay can change a claim's state
(for example `submitted` to `accepted`) exactly as a normal acknowledgment does; no claim is created, sent or resent.

### Blocking codes (reported in `blocked[].verdict`)

| Code | Meaning | Who resolves it |
| --- | --- | --- |
| `receipt_missing` | payer answer, submission not yet `sent` | reconcile the submission, re-run |
| `scope_elsewhere` | control number only exists under another provider entity | wait, or `resolve` |
| `submission_vendor_mismatch` | submission went through a different clearinghouse | wait, or `resolve` |
| `foreign_stream` | held from a different clearinghouse's stream than `--vendor` | `abandon-foreign` route, or the 45-day sweep |
| `no_submission` / `submission_not_open` | no submission, or every one is failed, voided or closed | `resolve`, or the 45-day sweep |
| `newer_submission` | a later submission reuses the control number | `resolve`, or the 45-day sweep |
| `no_event` | written before migration 1279, nothing was kept | closed by the next sweep as `abandoned_no_event` |
| `invalid_event` | the stored fields no longer validate | closed by the next sweep as `abandoned_invalid` |
| `aged` | older than 45 days (`ACK_POLL_MAX_AGE_DAYS`) | **never touched here**: the sweep asks the clearinghouse once, then abandons it with an `m41.claim.ack_abandoned` event |

## 1. Dry run (read only)

```sh
REPORT_DIR=<a directory outside any git checkout, with restricted access>
DATABASE_URL=<chartwarden_app connection string> \
DATABASE_ADMIN_URL=<only to list tenant ids> \
  bun run m41:replay-held-acks --vendor stedi > "$REPORT_DIR/replay-plan.json"
```

`--vendor` is required: the clearinghouse stream whose held rows to replay (rows of any other stream are never touched). Use the
clearinghouse key your tenant is currently bound to. Only `stedi` is accepted today. Add `--org <uuid>` (repeatable) to limit to
tenants (no `DATABASE_ADMIN_URL` is then needed); without it every `active` tenant runs. The tool refuses a superuser or
BYPASSRLS `DATABASE_URL`: every read and write runs per tenant inside `withOrgContext`. Use a TLS connection string for any
non-local host.

The JSON on stdout has ids and codes only (no control numbers, no event content, no names): per tenant `scanned`, `counts`,
`replay[]` (row id, reason), `blocked[]` (row id, reason, blocking code) and `reviewOnlyMalformed`. Top level: `plannedReplays`,
`blockedRows`, `truncated`, `exceedsCap` (true when `--apply` would be refused under the cap or because a plan was partial).
Exit 0. The reports map row ids to findings: keep them out of the repository, under the same access as the audit trail.

## 2. Apply checklist

1. Run the dry run and read `replay[]` and `blocked[]`. Re-run with `--org <uuid>` per tenant before sharing ids with a tenant's
   billing lead, so nobody receives another tenant's row ids. Re-run it right before the apply: the plan is read live.
2. Confirm every `replay[]` row is one you accept. For `receipt_missing` rows, reconcile the submission first.
3. Choose the cap. The default is `--max-rows 25` (ceiling 500); a plan above it is refused whole: nothing written, exit 3. A
   tenant with more held rows than one plan scans (1000) is also refused (`truncated`): narrow with `--org` and clear rows with
   the existing routes, or ask engineering.
4. Apply with your own handle and a ticket id (both are self-asserted labels recorded on every event; the audit actor is the
   system, so who held `DATABASE_URL` is the real attribution; run it from your own logged session):

   ```sh
   bun run m41:replay-held-acks --vendor stedi --apply --operator <label> --reason <ticket-id> --max-rows <N> \
     > "$REPORT_DIR/replay-apply.json"
   ```

   `--apply` plans again from live data. One transaction per tenant; each row is locked and judged again, so a row another
   process resolved in the meantime is reported in `skipped` (`already_resolved`) and a row that crossed the 45-day boundary
   since the plan is skipped (`aged`). Exit 1 means a tenant failed: earlier tenants stay committed, the failed tenant rolled
   back, and re-running is safe.
5. Verify: re-run the dry run (`replay[]` is empty); search outbox events `m41.claim.ack_replayed` for the run id (one per
   replayed row: event id, control number, claim id, reason, outcome `applied` or `duplicate`, run id, operator label, reason
   label) and match the count to `applied[].replayed`. Each stamp also has the table's own row-level write audit
   (`commercial_ack_quarantine.update`).

### Exit codes

`0` done · `1` a tenant failed · `2` bad usage · `3` plan refused (over the cap, or partial).

## Never

- Never point `DATABASE_URL` at a superuser or BYPASSRLS role (the tool refuses it) and never run it from a coding session.
- Never raise `--max-rows` to get past a refusal without reading the dry-run report first.
- Never copy the reports, row ids paired with tenants, or any control number into tickets, chat or the repository.
- Never use this tool to close rows: it only replays. Closing is the `resolve` and `abandon-foreign` routes, or the audited sweep.

## Not covered

Rows older than 45 days (the sweep owns them); `malformed` rows; rows of a stream other than `--vendor`; the platform's own
Claim.MD account (its acknowledgments are handled outside this lane, so `claimmd` is not accepted); `fetchClaimStatus` against a
real vendor (the port, the in-memory transport and fixture-tested Stedi request and response handling exist; none of it is
verified against a vendor sandbox).

## Register

CW-PI-07 in `compliance/controls.yaml` is `partial`: see its gap text.
