-- compat: expand
-- BIL-CH1T: the existing Claim.MD capture role already reads immutable submission evidence and a narrow
-- projection of claim_submission. Response/ERA identity resolution also compares the submitted CLM01 PCN;
-- expose only that existing field rather than granting table-wide claim access.
GRANT SELECT (external_patient_control_number)
  ON claim_submission TO claimmd_capture;
