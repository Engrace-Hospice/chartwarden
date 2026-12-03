-- compat: expand
-- M6's Election & Certification patient view requires read access on the Medical Director role.
-- Keep these distinct from signature and admission-activation permissions.
INSERT INTO "role_permission" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", g."permission_key"
  FROM "role" r
 CROSS JOIN (VALUES
    ('election.read'),
    ('election_addendum.read'),
    ('cti.read'),
    ('f2f.read')
  ) AS g("permission_key")
 WHERE r."organization_id" IS NOT NULL
   AND r."key" = 'medical_director'
   AND r."system_locked" = true
ON CONFLICT ("role_id", "permission_key") DO NOTHING;
