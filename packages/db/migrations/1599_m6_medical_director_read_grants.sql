-- compat: expand
-- M6 §4.5 grants clinical readers access to election, CTI and F2F details through admission.scope.
-- The Medical Director template already carries the separate CTI-signature floor, but existing
-- tenant template rows were never backfilled with these read-only permissions. Keep write,
-- signature, activation and transmission permissions unchanged.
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
