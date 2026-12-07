-- compat: expand
-- CW-AC-03 follow-up (#1220): who may change a tenant's break-glass policy (the co-sign requirement and the per-user daily cap on
-- invokes) through `PUT /api/v1/breakglass/policy`. Same shape as 1092's `messaging.global_search.manage`: a catalog row (category
-- admin, no ABAC) and a grant to the two full-catalog admin roles only. The route also demands a fresh step-up
-- (`breakglass.policy.configure`), because it tightens or weakens a security control; a tenant that wants its compliance officer to
-- hold it grants the key to that role itself.
--
-- Nothing changes for an existing tenant by itself: the new setting `breakglass_daily_invoke_cap` is absent from `organization.settings`
-- (= the registered default of 5 per user per rolling 24 hours), and `breakglass_cosign_required` keeps its default of false, so no
-- tenant is silently switched to the stricter posture. This migration only inserts rows, so a previous release runs unchanged on it.
INSERT INTO "permission" ("key", "resource", "action", "category", "default_abac", "description") VALUES
  ('breakglass_policy.manage', 'breakglass_policy', 'manage', 'admin', 'none', '')
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permission" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'breakglass_policy.manage'
  FROM "role" r
 WHERE r."key" IN ('administrator', 'org_admin')
   AND r."organization_id" IS NOT NULL
ON CONFLICT ("role_id", "permission_key") DO NOTHING;
