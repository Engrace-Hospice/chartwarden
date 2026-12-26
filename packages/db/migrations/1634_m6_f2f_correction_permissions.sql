-- compat: expand
-- M6 - the two permission keys of the face-to-face correction, mirrored into the DB catalog, and their grants on the roles
-- tenants already have (new tenants get them from ROLE_TEMPLATES). Two people, two keys:
--   f2f.correct           the privacy officer asks for a record to be marked entered in error
--   f2f.correct_approve   a doctor who is a different person approves it
-- Administrators hold both keys so they can still assign and invite those two roles (a caller cannot confer a key they
-- do not hold). Holding a key lets them do neither step: both routes also re-check the role, and refuse an administrator
-- as the approver.
INSERT INTO "permission" ("key", "resource", "action", "category", "default_abac", "description") VALUES
  ('f2f.correct', 'f2f', 'correct', 'compliance', 'f2f.is_privacy_officer', ''),
  ('f2f.correct_approve', 'f2f', 'correct_approve', 'clinical', 'f2f.is_correction_approver', '')
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint

INSERT INTO "role_permission" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'f2f.correct'
  FROM "role" r
 WHERE r."key" IN ('hipaa_privacy_officer', 'administrator', 'org_admin')
   AND r."organization_id" IS NOT NULL
ON CONFLICT ("role_id", "permission_key") DO NOTHING;--> statement-breakpoint

-- The privacy officer reads the record it asks to correct (read only; every read is audited).
INSERT INTO "role_permission" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'f2f.read'
  FROM "role" r
 WHERE r."key" = 'hipaa_privacy_officer'
   AND r."organization_id" IS NOT NULL
ON CONFLICT ("role_id", "permission_key") DO NOTHING;--> statement-breakpoint

INSERT INTO "role_permission" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'f2f.correct_approve'
  FROM "role" r
 WHERE r."key" IN ('medical_director', 'hospice_physician', 'md', 'administrator', 'org_admin')
   AND r."organization_id" IS NOT NULL
ON CONFLICT ("role_id", "permission_key") DO NOTHING;
