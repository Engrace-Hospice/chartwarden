-- compat: expand
-- CW-MON-01 follow-up 3 (#1213) — the audit.archive functions write an audit row of their own, per call, naming the partition and the
-- caller, and the security review's platform lane can see those rows.
--
-- THE GAP THIS CLOSES. Migration 1582 left `audit_archive_candidates`, `audit_archive_read_batch` and `audit_archive_detach` callable only
-- by the duty role `chartwarden_audit_archiver` (the archive job's own login), but the functions themselves wrote nothing: a direct call
-- through that login left no trace, and the job's one critical `platform.bypass_invoked` row (a job id and a fixed reason) names no
-- partition. A closed month read whole (every tenant's rows, `before` and `after` included) or taken out of `audit_event` was not
-- attributable per call. After this migration each call writes one org-less row from INSIDE the function, so it is recorded whoever calls
-- it (the archive login, the job, a database superuser) whenever the caller's transaction commits: see "A CALL THAT DOES NOT COMMIT" below.
--
-- THE ROW. Written through the platform audit writer `audit_writer_insert_platform_event` (migration 0187: organization and actor kind are
-- hard-coded inside it, so the caller cannot widen scope), retention class `compliance`, in the SAME transaction as the call:
--   · m1.audit_archive.candidates_listed  (info)  context: action, caller, hotMonths, partitionCount
--   · m1.audit_archive.partition_read     (info)  context: action, caller, partition, month, rowCount (one page of the closed partition)
--   · m1.audit_archive.partition_detached (warn)  context: action, caller, partition, month, rowCount, legalHoldRows, manifestVerified
--   `action` is a closed enum (candidates | read | detach); `caller` is `session_user`, the login that connected (inside a SECURITY
--   DEFINER function `current_user` is the owner, so it would always read as the migration superuser); `partition` is the partition's
--   table name and `month` its first day's year and month; every other value is a count or a boolean. NEVER a row of the partition, an
--   organization id, a user id, a before or after image or any free text. The listing writes a count, not the partition names.
--   `manifestVerified` is the caller-supplied attestation the legal-hold guard of `audit_archive_detach` trusts: recording it makes the
--   one argument the guard cannot check visible afterwards.
--
-- ONE ROW PER CALL, INCLUDING THE LAST PAGE. The job reads a partition in keyset pages and stops at the first empty one, so a month of N
-- rows leaves ceil(N / page size) + 1 `partition_read` rows: that is the per-call record the issue asks for, not a summary.
--
-- A CALL THAT DOES NOT COMMIT LEAVES NO ROW, AND THAT IS A LIMIT OF THIS DESIGN, NOT AN EDGE CASE. The row is part of the CALLER's
-- transaction (plain PL/pgSQL has no autonomous transaction, and a loopback dblink would be a new callable surface and credential). A
-- caller that controls its own transaction can run `BEGIN; SELECT * FROM audit_archive_read_batch(<closed month>, NULL, 10000); ROLLBACK;`
-- and read every tenant's rows with the row rolled back with it, or lose its connection before COMMIT. The job commits, so its calls are
-- recorded; a holder of the archive credential who wants no trace is not stopped by this migration, only the careless or the unaware is
-- recorded. Compensating records are the database's own statement log and pgaudit (SECURITY_HARDENING), which are not reviewed by
-- CW-MON-01 (stated in the register). The row's `created_at` is also the transaction's START time (the column default is now()), so the
-- review's slot and look-back read the start of a long transaction, and a transaction held open longer than the review's look-back before
-- it commits is stamped too far back to be read (the same property the review's evaluator already states for every row).
--
-- A CALL THAT RAISES WRITES NO ROW. The row is written inside the function, so a refusal inside it (a partition that is not closed, a
-- row-count mismatch, a legal-hold refusal) rolls back with the caller's transaction, and the row goes with it; the caller's error (the
-- job fails, its queue retries, the DLQ alert fires) is then the only trace. A refusal BEFORE the function runs (EXECUTE refused, 42501:
-- the platform login, the tenant pool) writes none either: nothing ran. The audit write is the LAST step of a detach and of a listing,
-- and runs before a read returns its page to the caller, so a call whose row cannot be written (the audit writer fails) returns nothing
-- and detaches nothing: it fails closed.
--
-- VOLATILE. `audit_archive_candidates` and `audit_archive_read_batch` were STABLE; a function that writes a row cannot be, so they
-- become VOLATILE (the signature, result type and parameter names are unchanged, so every caller keeps working). Neither can run in a
-- read-only transaction any more; the job runs in a read-write one (it already writes its bypass row there).
--
-- WHAT IS NOT CHANGED: the signatures, the validation against pg_inherits, the row-count and legal-hold checks of
-- `audit_archive_detach` (migration 1053), the owner (the migration superuser, see 1582), `SECURITY DEFINER` with
-- `search_path = public, pg_catalog, pg_temp` (pg_temp last, migration 1556), and the grants (CREATE OR REPLACE keeps them): EXECUTE stays
-- with the duty role alone. The audit writer is called schema-qualified. No new callable surface: there is no helper function to
-- grant or revoke, each function carries its own audit call.
--
-- THE REVIEW CAN SEE THEM. The security review's platform lane reads org-less rows through `m4_review_platform_signals` (migration 1566),
-- which refuses any event type outside a fixed list with 22023 (so a rule naming another type would fail the whole lane). The list gains
-- `m1.audit_archive.partition_read` and `.partition_detached`, the two events of the rule
-- `archive.closed_month_access_off_schedule` (a closed month read or detached outside the job's monthly slot). Everything else in the reader
-- (the window, age and row bounds, the seven returned values, the owner, the search_path) is byte for byte as in 1566; the archive rows
-- return their id and instant, and null for the three sign-in columns.
--
-- EXPAND, and why: only function bodies are replaced, with unchanged signatures. The previous release's job calls the same functions with
-- the same arguments and works (it is held back from them by 1582, not by this); its review calls the reader with its own three event
-- types, which stay accepted. Rolling back the release after this migration is safe. Idempotent: CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION audit_archive_candidates(p_hot_months int)
RETURNS TABLE (partition_name text, range_from date, range_to date, row_count bigint)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_catalog, pg_temp
AS $$
DECLARE
  r record;
  n bigint;
  listed integer := 0;
BEGIN
  IF p_hot_months < 1 OR p_hot_months > 120 THEN
    RAISE EXCEPTION 'audit_archive_candidates: p_hot_months must be between 1 and 120, got %', p_hot_months;
  END IF;
  FOR r IN
    SELECT c.partition_name AS pn, c.range_from AS rf, c.range_to AS rt
    FROM audit_archive_closed_partitions() c
    WHERE c.range_to <= (date_trunc('month', now()) - make_interval(months => p_hot_months))::date
    ORDER BY c.range_from
  LOOP
    EXECUTE format('SELECT count(*) FROM %I', r.pn) INTO n;
    partition_name := r.pn; range_from := r.rf; range_to := r.rt; row_count := n;
    listed := listed + 1;
    RETURN NEXT;
  END LOOP;
  PERFORM public.audit_writer_insert_platform_event(
    'm1.audit_archive.candidates_listed', 'audit_partition', NULL, 'success', 'info',
    'audit-archive:candidates:' || gen_random_uuid()::text,
    jsonb_build_object('action', 'candidates', 'caller', session_user::text,
                       'hotMonths', p_hot_months, 'partitionCount', listed),
    'compliance');
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_archive_read_batch(p_partition text, p_after_id uuid, p_limit int)
RETURNS SETOF jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_catalog, pg_temp
AS $$
DECLARE
  v_from date;
  v_rows bigint;
BEGIN
  SELECT c.range_from INTO v_from FROM audit_archive_closed_partitions() c WHERE c.partition_name = p_partition;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'audit_archive_read_batch: % is not a closed audit_event partition', p_partition;
  END IF;
  RETURN QUERY EXECUTE format(
    'SELECT to_jsonb(t) FROM %I t WHERE ($1::uuid IS NULL OR t.id > $1::uuid) ORDER BY t.id LIMIT $2', p_partition)
    USING p_after_id, GREATEST(1, LEAST(COALESCE(p_limit, 1000), 10000));
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  -- The page is held until this function returns, so a failed audit write means the caller never sees it.
  PERFORM public.audit_writer_insert_platform_event(
    'm1.audit_archive.partition_read', 'audit_partition', NULL, 'success', 'info',
    'audit-archive:read:' || gen_random_uuid()::text,
    jsonb_build_object('action', 'read', 'caller', session_user::text, 'partition', p_partition,
                       'month', to_char(v_from, 'YYYY-MM'), 'rowCount', v_rows),
    'compliance');
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_archive_detach(
  p_partition text,
  p_expected_rows bigint,
  p_manifest_verified boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog, pg_temp
AS $$
DECLARE
  v_from date;
  actual bigint;
  held bigint;
BEGIN
  SELECT c.range_from INTO v_from FROM audit_archive_closed_partitions() c WHERE c.partition_name = p_partition;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'audit_archive_detach: % is not a closed audit_event partition', p_partition;
  END IF;
  EXECUTE format('SELECT count(*) FROM %I', p_partition) INTO actual;
  IF actual <> p_expected_rows THEN
    RAISE EXCEPTION 'audit_archive_detach: % holds % rows but % were archived - refusing to detach',
      p_partition, actual, p_expected_rows;
  END IF;
  EXECUTE format(
    'SELECT count(*) FROM %I p WHERE EXISTS (
       SELECT 1 FROM legal_hold_audit_event h
         JOIN legal_hold l ON l.id = h.legal_hold_id AND l.status = ''active''
        WHERE h.organization_id = p.organization_id
          AND h.audit_event_id = p.id
          AND h.audit_event_created_at = p.created_at)', p_partition) INTO held;
  IF held > 0 AND NOT COALESCE(p_manifest_verified, false) THEN
    RAISE EXCEPTION 'audit_archive_detach: % holds % row(s) under an active legal hold - refusing to detach without a verified archive manifest',
      p_partition, held
      USING ERRCODE = '23001';
  END IF;
  EXECUTE format('ALTER TABLE audit_event DETACH PARTITION %I', p_partition);
  PERFORM public.audit_writer_insert_platform_event(
    'm1.audit_archive.partition_detached', 'audit_partition', NULL, 'success', 'warn',
    'audit-archive:detach:' || gen_random_uuid()::text,
    jsonb_build_object('action', 'detach', 'caller', session_user::text, 'partition', p_partition,
                       'month', to_char(v_from, 'YYYY-MM'), 'rowCount', actual, 'legalHoldRows', held,
                       'manifestVerified', COALESCE(p_manifest_verified, false)),
    'compliance');
  RETURN 'detached';
END;
$$;--> statement-breakpoint

COMMENT ON FUNCTION audit_archive_candidates(int) IS
  'GAP-113 / CW-MON-01: closed audit_event partitions older than the hot window (oldest first) with row counts. Catalog-driven; takes no identifier from the caller. Writes one org-less m1.audit_archive.candidates_listed row per call (caller login, hot window, partition count).';--> statement-breakpoint
COMMENT ON FUNCTION audit_archive_read_batch(text, uuid, int) IS
  'GAP-113 / CW-MON-01: one keyset page (by id) of a CLOSED audit_event partition as jsonb, for the audit.archive job. The partition name is validated against pg_inherits before use. Writes one org-less m1.audit_archive.partition_read row per call (caller login, partition, month, row count; never the rows).';--> statement-breakpoint
COMMENT ON FUNCTION audit_archive_detach(text, bigint, boolean) IS
  'GAP-113 / GAP-008 / CW-MON-01: detach a closed audit_event partition after it was archived and verified; refuses on a row-count mismatch, and refuses a partition holding actively-held rows unless the verified archive manifest is attested. Never drops. Writes one org-less m1.audit_archive.partition_detached row per call (caller login, partition, month, row count, legal-hold row count, manifest attestation).';--> statement-breakpoint

-- The platform lane's reader: migration 1566's body, with the allowed event types widened by the two archive events.
CREATE OR REPLACE FUNCTION m4_review_platform_signals(
  p_event_types text[],
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer,
  p_newest_first boolean
) RETURNS TABLE (
  event_id uuid,
  occurred_at timestamptz,
  event_kind text,
  actor_id uuid,
  context_user_id text,
  ip_prefix text,
  account_hash text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c_allowed constant text[] := ARRAY['m2.auth.login_failed', 'm2.auth.account_locked', 'm2.auth.login_succeeded',
                                     'm1.audit_archive.partition_read', 'm1.audit_archive.partition_detached'];
  c_max_span constant interval := interval '25 hours';
  c_max_age constant interval := interval '48 hours';
  c_max_ahead constant interval := interval '10 minutes';
  c_max_rows constant integer := 20001;
BEGIN
  IF p_event_types IS NULL OR cardinality(p_event_types) = 0 OR NOT (p_event_types <@ c_allowed) THEN
    RAISE EXCEPTION 'm4_review_platform_signals: event types must be a non-empty subset of %', c_allowed
      USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_limit IS NULL OR p_newest_first IS NULL
     OR p_to < p_from OR p_to - p_from > c_max_span
     OR p_from < now() - c_max_age OR p_to > now() + c_max_ahead
     OR p_limit < 1 OR p_limit > c_max_rows THEN
    RAISE EXCEPTION 'm4_review_platform_signals: window or row limit out of bounds'
      USING ERRCODE = '22023';
  END IF;

  IF p_newest_first THEN
    RETURN QUERY
      SELECT e.id, e.created_at, e.event_type, e.actor_user_id,
             e.context ->> 'userId', e.context ->> 'ipPrefix', e.context ->> 'emailHash'
        FROM public.audit_event e
       WHERE e.organization_id IS NULL
         AND e.event_type = ANY (p_event_types)
         AND e.created_at >= p_from
         AND e.created_at < p_to
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT p_limit;
  ELSE
    RETURN QUERY
      SELECT e.id, e.created_at, e.event_type, e.actor_user_id,
             e.context ->> 'userId', e.context ->> 'ipPrefix', e.context ->> 'emailHash'
        FROM public.audit_event e
       WHERE e.organization_id IS NULL
         AND e.event_type = ANY (p_event_types)
         AND e.created_at >= p_from
         AND e.created_at < p_to
       ORDER BY e.created_at, e.id
       LIMIT p_limit;
  END IF;
END;
$$;
