-- compat: expand
-- Migration 0379 backfilled admitting-clinician grants only onto role rows that existed at that time. M34 later
-- materializes tenant roles from ROLE_TEMPLATES, so newly created medical_director / director_of_nursing roles
-- missed those documented defaults. Reapply the idempotent grant set to those existing roles; templates carry the same
-- defaults for roles materialized after this migration. External roles remain excluded.
-- Only system_locked roles are reached (the 1599 filter). Of the keys below the materializer creates only
-- medical_director and director_of_nursing, both system_locked; the rest (rn, lpn, physician, ...) are tenant-created
-- roles. 0379 granted the ones that existed when it ran, and a tenant may remove a key from a role it owns, so a
-- tenant-created role is neither backfilled nor re-granted here.
INSERT INTO "role_permission" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", g."permission_key"
  FROM "role" r
  JOIN (VALUES
    ('rn',                  'admission.create'),
    ('rn',                  'admission.read'),
    ('rn',                  'billing.eligibility.read'),
    ('lpn',                 'admission.create'),
    ('lpn',                 'admission.read'),
    ('lpn',                 'billing.eligibility.read'),
    ('rn_case_manager',     'admission.create'),
    ('rn_case_manager',     'admission.read'),
    ('rn_case_manager',     'billing.eligibility.read'),
    ('director_of_nursing', 'admission.create'),
    ('director_of_nursing', 'admission.read'),
    ('director_of_nursing', 'billing.eligibility.read'),
    ('md',                  'admission.create'),
    ('md',                  'admission.read'),
    ('md',                  'billing.eligibility.read'),
    ('physician',           'admission.create'),
    ('physician',           'admission.read'),
    ('physician',           'billing.eligibility.read'),
    ('hospice_physician',   'admission.create'),
    ('hospice_physician',   'admission.read'),
    ('hospice_physician',   'billing.eligibility.read'),
    ('medical_director',    'admission.create'),
    ('medical_director',    'admission.read'),
    ('medical_director',    'billing.eligibility.read'),
    ('attending_clinician', 'admission.create'),
    ('attending_clinician', 'admission.read'),
    ('attending_clinician', 'billing.eligibility.read'),
    ('np',                  'admission.create'),
    ('np',                  'admission.read'),
    ('np',                  'billing.eligibility.read'),
    ('nurse_practitioner',  'admission.create'),
    ('nurse_practitioner',  'admission.read'),
    ('nurse_practitioner',  'billing.eligibility.read'),
    ('pa',                  'admission.create'),
    ('pa',                  'admission.read'),
    ('pa',                  'billing.eligibility.read')
  ) AS g("role_key", "permission_key") ON g."role_key" = r."key"
 WHERE r."organization_id" IS NOT NULL
   AND r."system_locked" = true
ON CONFLICT ("role_id", "permission_key") DO NOTHING;
