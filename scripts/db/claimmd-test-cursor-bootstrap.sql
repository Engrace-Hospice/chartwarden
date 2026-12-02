-- BIL-CH1T: one-time insert-only cursor bootstrap for an isolated Claim.MD test account.
-- Run as chartwarden_platform_login against the disposable bilch1t database.
-- No API key is accepted. Existing rows are never updated or advanced.
-- Required psql vars: account_reference, usage, configured_account_reference,
-- configured_usage, response_cursor, era_cursor, apply (true|false),
-- history_reviewed, baseline_evidence_ref.
\set ON_ERROR_STOP on
\if :{?account_reference}
\else
  \echo 'account_reference is required'
  \quit 2
\endif
\if :{?usage}
\else
  \echo 'usage is required'
  \quit 2
\endif
\if :{?configured_account_reference}
\else
  \echo 'configured_account_reference is required'
  \quit 2
\endif
\if :{?configured_usage}
\else
  \echo 'configured_usage is required'
  \quit 2
\endif
\if :{?response_cursor}
\else
  \echo 'response_cursor is required'
  \quit 2
\endif
\if :{?era_cursor}
\else
  \echo 'era_cursor is required'
  \quit 2
\endif
\if :{?apply}
\else
  \set apply false
\endif
\if :{?history_reviewed}
\else
  \set history_reviewed false
\endif
\if :{?baseline_evidence_ref}
\else
  \set baseline_evidence_ref ''
\endif

BEGIN;
SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
SELECT set_config('claimmd.bootstrap.account_reference', :'account_reference', true),
       set_config('claimmd.bootstrap.configured_account_reference', :'configured_account_reference', true),
       set_config('claimmd.bootstrap.usage', :'usage', true),
       set_config('claimmd.bootstrap.configured_usage', :'configured_usage', true),
       set_config('claimmd.bootstrap.response_cursor', :'response_cursor', true),
       set_config('claimmd.bootstrap.era_cursor', :'era_cursor', true),
       set_config('claimmd.bootstrap.history_reviewed', :'history_reviewed', true),
       set_config('claimmd.bootstrap.evidence_ref', :'baseline_evidence_ref', true);

\if :apply
DO $bootstrap$
DECLARE
  v_account text := current_setting('claimmd.bootstrap.account_reference', true);
  v_configured_account text := current_setting('claimmd.bootstrap.configured_account_reference', true);
  v_usage text := current_setting('claimmd.bootstrap.usage', true);
  v_configured_usage text := current_setting('claimmd.bootstrap.configured_usage', true);
  v_response text := current_setting('claimmd.bootstrap.response_cursor', true);
  v_era text := current_setting('claimmd.bootstrap.era_cursor', true);
  v_history_reviewed text := current_setting('claimmd.bootstrap.history_reviewed', true);
  v_evidence text := current_setting('claimmd.bootstrap.evidence_ref', true);
  v_existing text;
  v_superuser boolean;
BEGIN
  IF current_user <> 'chartwarden_platform_login' OR current_database() <> 'bilch1t' THEN
    RAISE EXCEPTION 'refusing cursor bootstrap outside platform login on isolated bilch1t';
  END IF;
  SELECT rolsuper INTO v_superuser FROM pg_roles WHERE rolname = current_user;
  IF v_superuser IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'refusing cursor bootstrap with a superuser role';
  END IF;
  IF NOT pg_has_role(current_user, 'claimmd_capture', 'member') THEN
    RAISE EXCEPTION 'platform login lacks claimmd_capture membership';
  END IF;
  IF v_usage <> 'test' OR v_configured_usage <> 'test' OR v_history_reviewed <> 'true' THEN
    RAISE EXCEPTION 'refusing cursor bootstrap without test usage and reviewed account history';
  END IF;
  IF v_account <> v_configured_account THEN
    RAISE EXCEPTION 'requested account reference differs from configured account';
  END IF;
  IF v_account !~ '^[A-Za-z0-9._:-]{1,128}$'
     OR v_response !~ '^[0-9]{1,30}$' OR v_era !~ '^[0-9]{1,64}$'
     OR v_evidence !~ '^[A-Za-z0-9._:/-]{4,128}$' THEN
    RAISE EXCEPTION 'invalid account reference, cursor, or sanitized evidence reference';
  END IF;

  SELECT cursor INTO v_existing FROM claimmd_response_stream
   WHERE account_reference = v_account AND usage = 'test' AND stream_type = 'claim_responses' FOR UPDATE;
  IF FOUND AND v_existing <> v_response THEN
    RAISE EXCEPTION 'response stream exists with a different cursor; no changes made';
  END IF;
  SELECT cursor INTO v_existing FROM claimmd_era_stream
   WHERE vendor = 'claimmd' AND account_reference = v_account AND usage = 'test' AND stream_kind = 'eras' FOR UPDATE;
  IF FOUND AND v_existing <> v_era THEN
    RAISE EXCEPTION 'ERA stream exists with a different cursor; no changes made';
  END IF;

  PERFORM audit_writer_insert_platform_event(
    'platform.bypass_invoked', 'tenant', NULL, 'success', 'critical',
    'claimmd-cursor-bootstrap:' || gen_random_uuid()::text,
    jsonb_build_object('jobId','m23-claimmd-cursor-bootstrap',
      'reason','initialize verified test-account streams from operator-reviewed vendor history',
      'usage','test','accountReference',v_account,'responseCursor',v_response,'eraCursor',v_era,
      'baselineEvidenceRef',v_evidence), 'compliance');
  INSERT INTO claimmd_response_stream(account_reference,usage,cursor)
    VALUES (v_account,'test',v_response)
    ON CONFLICT (account_reference,usage,stream_type) DO NOTHING;
  INSERT INTO claimmd_era_stream(vendor,account_reference,usage,stream_kind,cursor)
    VALUES ('claimmd',v_account,'test','eras',v_era)
    ON CONFLICT (vendor,account_reference,usage,stream_kind) DO NOTHING;
END;
$bootstrap$;
\else
SELECT current_user AS database_role, current_database() AS database_name,
       pg_has_role(current_user,'claimmd_capture','member') AS has_capture_membership,
       (:'account_reference' = :'configured_account_reference') AS account_reference_matches_config,
       (:'usage' = :'configured_usage') AS usage_matches_config,
       :'response_cursor' AS requested_response_cursor, :'era_cursor' AS requested_era_cursor,
       (SELECT cursor FROM claimmd_response_stream WHERE account_reference=:'account_reference'
         AND usage='test' AND stream_type='claim_responses') AS existing_response_cursor,
       (SELECT cursor FROM claimmd_era_stream WHERE vendor='claimmd' AND account_reference=:'account_reference'
         AND usage='test' AND stream_kind='eras') AS existing_era_cursor,
       'dry-run: no stream or audit rows written' AS disposition;
\endif
COMMIT;
