-- compat: expand
-- M18 `evv_reseal_coords` (migration 0494), widened to carry the shared ring value (ADR-0117) as well as the dotted `v1.` envelope.
--
-- WHY. The one function that may rewrite `evv_event.coords_cipher` (the append-only trigger `evv_event_enforce_append_only` exempts the
-- `evv_coords_rekeyer` role, which owns it) required the old and the new value to start with `v1.`, so a coordinate sealed in the ring
-- format (`<dekVersion>:<base64>`, written by the app under M18_EVV_COORDS_SEAL_SCHEME=ring) could never be re-sealed after a key
-- rotation: the call raised EVV_RESEAL_ENVELOPE_VERSION_MISMATCH. 0494 left that on purpose (it predates the ring value). This file
-- changes ONLY that function. The trigger, the role, its column-narrow grants and its RLS policies are untouched, so the trigger still
-- refuses every rewrite of every other column, for this role too, and the coordinate columns stay unwritable to the application role.
--
-- WHAT IT ACCEPTS NOW. A value is a ring value when it is `<label>:<base64>` (the label is the ring's key-id pattern, the body is
-- base64), and a `v1.` envelope when it starts with `v1.` and carries no ':' (a dotted value never contains one, so the two cannot be
-- confused). The expected (old) value may be either. The new value may be either and must name `p_dek_version`: a ring value by its
-- label, a v1 envelope by `v1.<version>.` as before. A re-seal keeps its format: a v1 value is replaced by a v1 value and a ring value
-- by a ring value (EVV_RESEAL_FORMAT_MISMATCH otherwise), so this function cannot move a row from one format to the other and no
-- existing row is rewritten by this migration. A DEK version label may not contain '.' (as before) or ':' (new: either would let one
-- format read as the other). Everything else is exactly as in 0494: the compare-and-swap on the expected value, the legacy-unencrypted
-- refusal, the current-version check against `tenant_key_ring_metadata_v`, org scope by `app.org_id`, and the geofence snapshot
-- (`evv_geofence_evaluation.device_coords_cipher`) moving in the SAME call and the same transaction, so the two copies stay identical.
--
-- RESIDUAL RISK (unchanged from 0494, stated again because the format is new). The function checks the SHAPE of the new value and the
-- version it names, never that it decrypts: SQL cannot prove it holds the same plaintext, nor tell a ring value from a forged string of
-- the same shape. No key is needed to exploit that: the app role may call the function and read every `coords_cipher` of its tenant, so
-- code running as that role could replace one row's value with a copy of another row's current-version ring value (it opens, because a
-- ring value is bound to the organisation, the column and the DEK version, not to a row) or with a string that does not open. The v1 path
-- was open in the same way. The M4 write-audit trigger records every re-seal with the cipher columns scrubbed, and the only caller in
-- the codebase is the m18.dek-rotation worker.
--
-- EXPAND. CREATE OR REPLACE keeps the owner, the SECURITY DEFINER attribute and the grants (no REVOKE or GRANT here). The previous
-- release only sends v1 values, which this accepts exactly as before; it reads a ring value as unavailable and never re-seals one, so it
-- keeps working on a table that holds some. Like 1602 and 1604 (which replace a definer the same way) the statement needs the function's
-- owner or a role that may act as it. `pg_temp` is last on the search_path (definer-search-path.live.test.ts, 1556).
CREATE OR REPLACE FUNCTION evv_reseal_coords(
  p_event_id uuid,
  p_event_at timestamptz,
  p_expected_cipher text,
  p_cipher text,
  p_dek_version text
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  -- `<label>:<base64>`: the label is packages/shared ring-value-seal.ts's key-id pattern, the body its base64 shape.
  c_ring_value CONSTANT text := '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[A-Za-z0-9+/]+={0,2}$';
  v_moved integer;
  v_new_ring boolean;
  v_old_ring boolean;
BEGIN
  IF p_dek_version IS NULL OR p_dek_version = '' OR p_dek_version = 'legacy-unencrypted'
     OR position('.' IN p_dek_version) > 0 OR position(':' IN p_dek_version) > 0 THEN
    RAISE EXCEPTION 'EVV_RESEAL_INVALID_DEK_VERSION';
  END IF;

  -- The new value names p_dek_version, in its own format.
  IF p_cipher IS NULL THEN
    RAISE EXCEPTION 'EVV_RESEAL_ENVELOPE_VERSION_MISMATCH';
  END IF;
  v_new_ring := p_cipher ~ c_ring_value;
  IF v_new_ring THEN
    IF split_part(p_cipher, ':', 1) <> p_dek_version THEN
      RAISE EXCEPTION 'EVV_RESEAL_ENVELOPE_VERSION_MISMATCH';
    END IF;
  ELSIF position(':' IN p_cipher) > 0
     OR left(p_cipher, length('v1.' || p_dek_version || '.')) <> 'v1.' || p_dek_version || '.' THEN
    RAISE EXCEPTION 'EVV_RESEAL_ENVELOPE_VERSION_MISMATCH';
  END IF;

  -- The expected value is a real envelope of one of the two formats, and the new value has the same one.
  IF p_expected_cipher IS NULL THEN
    RAISE EXCEPTION 'EVV_RESEAL_SOURCE_NOT_AN_ENVELOPE';
  END IF;
  v_old_ring := p_expected_cipher ~ c_ring_value;
  IF NOT v_old_ring
     AND (position(':' IN p_expected_cipher) > 0 OR left(p_expected_cipher, 3) <> 'v1.') THEN
    RAISE EXCEPTION 'EVV_RESEAL_SOURCE_NOT_AN_ENVELOPE';
  END IF;
  IF v_new_ring <> v_old_ring THEN
    RAISE EXCEPTION 'EVV_RESEAL_FORMAT_MISMATCH';
  END IF;

  IF p_dek_version IS DISTINCT FROM (
       SELECT v.current_dek_version
         FROM public.tenant_key_ring_metadata_v v
        WHERE v.destroyed_at IS NULL
        LIMIT 1
     ) THEN
    RAISE EXCEPTION 'EVV_RESEAL_NOT_CURRENT_DEK_VERSION';
  END IF;

  UPDATE public.evv_event
     SET coords_cipher = p_cipher,
         coords_dek_version = p_dek_version
   WHERE id = p_event_id
     AND event_at = p_event_at
     AND coords_cipher = p_expected_cipher
     AND coords_dek_version <> 'legacy-unencrypted';
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  -- The geofence snapshot carries the SAME value (written in the capture tx); keep the two in step.
  IF v_moved > 0 THEN
    UPDATE public.evv_geofence_evaluation
       SET device_coords_cipher = p_cipher
     WHERE evv_event_id = p_event_id
       AND device_coords_cipher = p_expected_cipher;
  END IF;
  RETURN v_moved;
END $$;
