# M16 mailing batch files: the retention purge (CW-BR-10, ADR-0109 D10)

A bereavement mailing batch is rendered into ONE PDF holding every recipient's name and mailing address (M22 document, aggregate type
`bereavement_mailing_batch`, org-level, internal-only, seam-only). The daily `m16-mailing-file-purge` job (04:30 UTC) destroys those files once they
are due **and a compliance officer has approved their destruction** (ARCHITECTURE §24.2). It deletes PHI, so **execution is disabled in code**: the job
is a dry run that reports what it would request and destroys nothing.

> **`M16_MAILING_FILE_PURGE_EXECUTE=true` does nothing today.** The constant `MAILING_FILE_PURGE_EXECUTE_SUPPORTED` (`jobs/index.ts`) is `false`. With the env
> switch on, the worker logs one ids-and-counts line per organisation (`EXECUTE REQUESTED BUT DISABLED IN CODE`), boot logs a warning, and every pass stays a
> dry run: it files no request and destroys nothing. The request, approval and destroy path is built and proven live (through a test-only dependency), but it is
> not reachable from the deployment. Flipping the constant, in a reviewed change, is the single remaining step, and it waits for the owner's decision below.

## The owner's open decision (execution stays disabled in code until it is made)

**The retention class and period.** ADR-0004 and M16 spec M16-F01 say the 13-month window is a program window that must not trigger destruction before the
7-year clinical class; M22 still files the batch under the `bereavement` class (13 months), and this job's default follows that class (396 days after
the confirmed mailing). Either amend ADR-0004 / M16-F01 to treat the batch as a derived print file (the contact-log activity rows stay as the record of
care) and keep 396 days, or anchor the period to 7 years. The 30-day (cancelled) and 7-day (unreferenced) periods sit below the class floor and need the
same decision. The period is one configuration point (`DEFAULT_MAILING_FILE_RETENTION` in `mailings/file-purge-plan.ts`, lengthened by
`M16_MAILING_FILE_RETENTION_DAYS`), so either answer changes a number or a document, not the gate.

The destruction model is no longer open: it follows ARCHITECTURE §24.2 (below).

## The approval gate (ARCHITECTURE §24.2)

Once execution exists, a pass never destroys a file on its own say-so. Per organisation it does these, in order:

1. **Destroys under what an officer approved.** For each approved, fresh request (oldest first, at most 3 per pass) it destroys **exactly the files that request
   names**, each one only while it is still due and unheld and the certificate is still approved (re-read right before each destroy, under M4's per-org hold
   lock held shared). Then it closes the certificate (`executed`, or `partial_refused` when a hold or a changed state kept some files) and files
   `data.destruction_certified` (`compliance` retention class, ids and counts only) in the same transaction.
2. **Files a request for what is due and not already in one.** A request is a pending M4 `destruction_certificate` of data class `bereavement_mailing_file`
   (the pre-destruction report's count, date range and method `secure_delete`) plus M16's report beside it in `bereavement_mailing_file_purge_request`
   (migration 1593, append-only): the exact document ids, the count per rule and the retention periods in force. Both are written in one transaction.
   A new request larger than the cap (default 50 files) is refused whole: nothing is requested, the pass throws and the DLQ alert fires.

What a request can be:

| Phase | Meaning | What the purge does |
| --- | --- | --- |
| pending | waiting for a compliance officer | nothing; **not an error**, the next tick looks again; its files are not requested twice |
| approved | an officer approved it, opened less than 35 days ago | destroys the named files that are still due and unheld |
| held | an officer held (rejected) it | nothing; recorded on the certificate and its audit event; its files are not asked for again until it expires |
| executed / partial_refused | the purge closed it | nothing |
| expired | opened more than 35 days ago, whatever its status | never acted on (an approval stays `approved` forever, so a file held then and released years later is never destroyed under a stale approval); its files may be requested again |

**Who approves, and how.** M4's own routes, unchanged: `GET /api/v1/destruction-certificates` lists the request (data class `bereavement_mailing_file`,
record count, date range of the named files, method), `POST /api/v1/destruction-certificates/:id/approve` needs `destruction.approve` and a fresh step-up and
refuses (409 `HELD_RECORDS_PRESENT`) when an active legal hold covers the class, and `POST /api/v1/destruction-certificates/:id/hold` rejects or defers it.
The purge approves nothing and has no route of its own.

**Which ids the officer is approving.** The certificate shows the count and range; the document ids are in the report row, in the audit row written when it
is filed (`bereavement_mailing_file_purge_request.insert`, ids only) and in the `destruction request filed` log line. There is no screen for them yet:

```sql
SELECT r.certificate_id, r.requested_at, r.planned_count, r.basis_counts, r.retention_rule, r.document_ids
  FROM bereavement_mailing_file_purge_request r
 WHERE r.organization_id = '<org uuid>'
 ORDER BY r.requested_at DESC LIMIT 20;
```

## What it destroys, and when (the default)

A file is due only when no hold protects it and one of these holds. All times count from the event, never from the render alone.

| Basis | The file | Due |
| --- | --- | --- |
| `mailed_retention` | named by a run staff confirmed **mailed** | 396 days after `mailed_at` |
| `cancelled_grace` | named by a **cancelled** run | 30 days after the cancel |
| `cancelled_past_floor` | named by a **cancelled** run generated more than 396 days ago | at once (no reprint grace on a batch that old; this is also how a purge-time cancel whose destroy failed retries on the next attempt) |
| `abandoned_ready` | named by a run still **ready** (rendered, never mailed, never cancelled) | 396 days after it was generated; the run is cancelled first |
| `unreferenced` | named by **no run** (a regenerate detached it, a render attempt lost the compare-and-set or abandoned its claim) | 7 days after it was rendered |

396 days is the `bereavement` retention class's 13 months (the program window, `BEREAVEMENT_WINDOW_DAYS`): the floor. A deployment may **lengthen** it
(`M16_MAILING_FILE_RETENTION_DAYS`); a smaller value is raised to the floor, never below it. The default is an engineering placeholder: **compliance
decides the period** (ADR-0109 deferred list). The 7- and 30-day graces are not configurable.

"Destroy" means: every object version in the tenant bucket is deleted (version-aware), then the `document` row becomes `destroyed_tombstone` with no
active version and its in-row cipher shredded. The `document` and `document_version` rows stay (ids, hash, size, the opaque key: no name, no address).
The record that a mailing happened (the contact-log activity rows, kept as a record of care) is not touched.

## What it never touches

- A file under an **M22 hold** (a `document_legal_hold` row not yet released, status `legal_hold`) or of 42 CFR Part 2 class.
- Any file of an organisation with an active **org-wide M4 hold** (one that names no patient, including date-range and resource-kind holds).
- With an active **patient-scoped M4 hold**: a file whose run holds a family of a held patient, and every file **no run names** (its recipients cannot be
  known). Releasing the hold lets a later request take them. A messaging-only hold does not protect these files.
- A file no approved, fresh request names (a file that became due, or whose hold was released, after a request was filed waits for the next request).
- A file younger than 7 days, a patient's document, any other document type, another tenant's file (the seam and the queries are org-scoped twice).

## Prerequisites

1. The object-store contract (`OBJECT_STORE_*`) is set. Without it the destroy throws before touching anything: the files stay and the job fails loudly.
2. The Valkey connection and the active-organisation enumerator are bound (the M16 crons already need them). The M4 legal-hold read and the M4
   destruction-certificate seam are bound at boot; if either were ever missing an executing pass refuses to run (a purge that cannot see a hold, or file
   and check a certificate, must not purge).
3. A compliance officer holds `destruction.approve` (and can complete a step-up) in each organisation that has files to purge.
4. The mailing program has run long enough to have files; an empty tenant reports `due: 0`.

## Dry-run report procedure (nothing is requested or deleted)

Every pass is a dry run today (execution is disabled in code), with or without the env switch. Deploying this change requests and destroys nothing.

1. After deploy, the worker logs `M16 mailing-file purge (m16-mailing-file-purge, daily 04:30 UTC) constructed` with `mode: "dry_run"`. If
   `M16_MAILING_FILE_PURGE_EXECUTE=true` is set, boot also warns that it is IGNORED.
2. After the next 04:30 UTC tick (or add a one-off job named `m16.mailing-file-purge.cron` to the queue `m16-mailing-file-purge` with your BullMQ tooling),
   read the worker log for `m16.mailing-file-purge: DRY RUN (nothing destroyed)` (or `EXECUTE REQUESTED BUT DISABLED IN CODE ...: DRY RUN` when the env
   switch is on). One line per organisation: `listed`, `due`, `held`, `retained`, `cap`,
   `wouldRefuse` and `documentIdsByBasis` (document ids by rule). Ids and counts only; no name, address or key is logged.
3. Cross-check one organisation with this read-only query (ids and dates only). Run it as an operator session on a replica or with the organisation's
   context; it must not be pasted anywhere with names:

   ```sql
   SELECT d.id AS document_id, d.created_at, d.status AS document_status,
          r.id AS run_id, r.status AS run_status, r.mailed_at, r.generated_at, r.updated_at
     FROM document d
     LEFT JOIN bereavement_mailing_run r ON r.rendered_document_id = d.id
    WHERE d.organization_id = '<org uuid>'
      AND d.aggregate_type = 'bereavement_mailing_batch'
      AND d.patient_id IS NULL
      AND d.status <> 'destroyed_tombstone'
    ORDER BY d.created_at;
   ```
   Apply the table above by hand to a few rows (a mailed run older than 396 days, a cancelled one older than 30, a file with no run older than 7 days)
   and confirm the report's `documentIdsByBasis` lists those ids and no others.
4. Read the active legal holds (M4 `/api/v1/legal-holds`) and confirm every hold you expect is one the job will honour (see "What it never touches").
5. If `wouldRefuse` is `true`, a request for that plan would be bigger than the cap (default 50 per organisation). Such a request is refused whole. Decide
   deliberately: raise `M16_MAILING_FILE_PURGE_MAX_PER_RUN` to at least `due` only after step 3 matches.

## Apply checklist (for when execution exists: a person ticks every line)

Not applicable today: nothing can be requested or applied until the owner decides the retention class and a reviewed change flips
`MAILING_FILE_PURGE_EXECUTE_SUPPORTED`.

- [ ] The owner decided the retention class and period (ADR-0004 / M16-F01 amended, or the period re-anchored) and a reviewed change flipped
      `MAILING_FILE_PURGE_EXECUTE_SUPPORTED`.
- [ ] Compliance signed off the retention default (396 days after the confirmed mailing; 30 days cancelled; 7 days unreferenced) or set a longer
      `M16_MAILING_FILE_RETENTION_DAYS`.
- [ ] The dry-run report of every organisation was read and matches the query in step 3.
- [ ] Active legal holds were reviewed; the files they protect are the ones the report counts as `held`.
- [ ] You know that a pre-purge backup or the second copy can bring a purged file back (see "Known limits"): decide whether a restore needs a re-purge.
- [ ] `M16_MAILING_FILE_PURGE_MAX_PER_RUN` is at least the largest `due` you accept in one request.
- [ ] Set `M16_MAILING_FILE_PURGE_EXECUTE=true` on the **worker** process and restart it. The next tick **files a request per organisation and destroys
      nothing**.
- [ ] A compliance officer reads each request (the count and range in `GET /api/v1/destruction-certificates`, the ids in the report row) and approves it
      (`POST .../approve`, step-up) or holds it. An approval is good for 35 days from the day the request was filed: after that it is never used, and the
      files are requested again, so approve the newest request only. The tick after an approval destroys exactly the named files (a request names at most the
      cap; a pass acts on at most 3 approved requests) and closes the certificate.

## After it runs (once execution exists)

- Log: `destruction request filed, awaiting approval` (organisation, certificate id, count, rule counts, ids); `file destroyed` (organisation, certificate id,
  document id, rule, run id); `certificate closed`; `org pass done` with `requested`, `awaitingApproval`, `destroyed`, `refused`, `failed`, `certificatesClosed`.
- Database: the certificate is `executed` (or `partial_refused` with `refusal_reason = named_files_held_or_no_longer_due`), `data.destruction_certified` is in
  the audit log, each document is `destroyed_tombstone` with `active_version_id` null, and `audit_event` holds the `document.update` (and
  `document_version.update`) rows for it (ids, status and timestamps; the title, the object key and the cipher are denylisted).
- A `ready` batch abandoned past the floor is `cancelled` first (its `version` is bumped; it keeps its `rendered_document_id`).
- Re-running over a finished organisation does nothing. An interrupted run resumes from document state: a file whose object delete failed keeps its row and
  object and is retried (the certificate stays approved until every named file is done or refused); a file whose object went but whose row did not is finished
  by the next run.

## Alarms

A new request larger than the cap, a list too long to evaluate (1000 files), an organisation whose pass threw, or a file whose destroy failed makes the tick
throw. BullMQ retries it three times (5-minute exponential backoff), then the job lands in the failed set and the platform's DLQ-promotion alert
(`DLQ promotion [m16:m16-mailing-file-purge]`, and `OPS_ALERT_WEBHOOK_URL` when set) fires. The message carries counts and the organisation id only. One
organisation's refusal never starves the others in the same tick. A request that sits `pending` raises no alarm (it is a person's decision): an approval nobody
gives expires after 35 days and the files are requested again.

## Stop / roll back

- Stop destroying (once execution exists): unset `M16_MAILING_FILE_PURGE_EXECUTE` (or anything but `true`) and restart the worker; the next tick is a dry run.
  To stop one request, hold its certificate (`POST .../hold`): the next file's check sees it. Today nothing destroys, so there is nothing to stop.
- Destroyed files cannot be restored from the application; regenerate a batch from current data. The contact log still records who was mailed.

## Known limits (also in `compliance/controls.yaml`, CW-BR-10)

- **No second-copy tombstone.** `object_destruction_tombstone` (CW-DS-01, migration 1560) cannot name these objects without a change to it: its `basis`
  column admits only `patient_erasure` and only the destruction role may insert. The purge therefore writes no tombstone, so a restore from the second
  copy or a pre-purge backup can bring a purged file back, and `scripts/object-store-copy.ts --tombstones` will not stop it. The document and version
  rows are kept after a purge so a later tombstone backfill can name them. Do not widen that table casually; PR #1215 (migration 1583) changes it too.
- **The hold race is closed for M4 holds, and alarms for the rest.** Every M4 hold application takes the per-org hold advisory lock exclusive; the purge reads the
  M4 scope again right before each destroy under that lock held shared (the M36 protocol), so a hold applied in that instant either is seen or waits. A hold
  that still gets in after the objects were deleted (an M22-level one) leaves the row as it was and the job counts the file as FAILED with an `ALARM` log line,
  so the tick throws and the DLQ alert fires: the bytes are gone and a human must look. Each object delete is bounded to 60 seconds, so a hung object store
  cannot keep the lock (and so a `POST /legal-holds`) waiting: the delete times out, the file counts as failed and the next run retries it.
- **The approval is locked against the destroy, one file at a time.** Before each file the purge reads the certificate row `FOR SHARE` on the transaction
  that stays open across that file's destroy, so an officer's `POST .../hold` waits until the file is done (up to the 60-second object-delete bound) and the next
  file sees `held`. The file in flight is destroyed under the approval it was read with. If the hold arrives after some files are gone, the certificate cannot
  close as `approved`, but `data.destruction_certified` is still filed (status `not_closed`) so no destroyed file goes uncertified.
- **An approval that expires with files already destroyed is certified once.** Such a request is never acted on again, but its certificate is closed on the
  next pass (`executed`, or `partial_refused` while named files are still listed) and the event is filed for the files that are gone. Approving an expired
  request that is still `pending` in M4's list does nothing useful: act on the newest request only (its replacement names the same files).
- **The approver sees the count and range, not the ids.** M4's certificate list shows the class, count, date range and method; the named document ids are in
  the report row, its audit row and the log line (no screen). M4's `HELD_RECORDS_PRESENT` pre-check is approximate: it honours a hold's `dateRange` and
  `resourceKinds`, so a hold that names neither this class nor these dates does not block an approval. Safety does not depend on it: the purge's own
  per-file read of M4's hold scope ignores both fields and treats any hold that names no patient as org-wide.
- **A closed certificate can still be moved back to `held` through M4's hold route** (it refuses only `executed` and `held`), overwriting its refusal reason.
  That is existing M4 behaviour for every class; it needs `destruction.approve` and is audited (`m4.destruction_certificate.held` and the table trigger). The
  purge never reopens a closed request.
- **Not built from §24.2:** the pre-destruction report carries no encryption status, and no certificate PDF is generated (`certificate_pdf_ref` stays unset, as
  for M36). The certificate's `destroyed_count` stays 0 (the spend columns are unused); the exact count is `rowsErased` in `data.destruction_certified`, and it
  counts files that are gone (their document rows stay as tombstones).
- **M34's tenant shred refuses this class by method** (`secure_delete`, not `crypto_erasure`), but its key-ring definer function checks only status and
  organization. **Overlapping passes** are excluded only at the filing step (a per-organisation advisory lock re-checks what is in flight); the queue runs at
  concurrency 1. The report table's append-only trigger can be disabled, and the table truncated, by its owner or a superuser.
- **A named file that is gone counts as destroyed.** A file an earlier tick destroyed, or another path erased, is absent from the list and counted in the
  certificate's total; the audit event's count is therefore the files that are gone, not only the ones this tick deleted.
- **No state or per-tenant retention extension** is read (`state_retention_override` has no row for this class); lengthen deployment-wide with the env key.
- A decedent's destruction certificate still cannot reach the patient-less batch PDF: that family's name and address stay in it until the retention
  purge removes it.
