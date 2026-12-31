-- compat: expand
-- #1434 - M15: the `discipline_plan_record` eraser (`createDrizzleDisciplinePlanEraseStore`) scrubs the version snapshots and assessment
-- payloads, deletes the patient's discipline subtree and tombstones the plan root, but 0099 granted no M15 plan table to
-- `chartwarden_destruction` (only 0307 granted the IDG-decision application rows). Same posture as 1348: the destruction role gets exactly
-- what the eraser runs, with an org-pinned FOR ALL policy per table; the app role is NOT widened.
--   * SELECT + DELETE: signature, version, goal, intervention, assessment, aide_supervisory_visit, volunteer_assignment.
--   * A COLUMN-limited UPDATE for the scrub: version(state_snapshot, required_signer_set), assessment(data, amendment_reason).
--   * SELECT + a COLUMN-limited UPDATE, no DELETE: discipline_care_plan (the root is a TOMBSTONE).
-- #1439 - cahps_export_job (M30) and transfer_notice_record (M23) already grant the role SELECT + DELETE but carry no policy for it, so
-- under FORCE RLS it matches no row. They get the policy only; no new grant.
GRANT SELECT, DELETE ON "discipline_care_plan_signature" TO chartwarden_destruction;--> statement-breakpoint
GRANT SELECT, DELETE ON "discipline_care_plan_version" TO chartwarden_destruction;--> statement-breakpoint
GRANT SELECT, DELETE ON "discipline_goal" TO chartwarden_destruction;--> statement-breakpoint
GRANT SELECT, DELETE ON "discipline_intervention" TO chartwarden_destruction;--> statement-breakpoint
GRANT SELECT, DELETE ON "discipline_assessment" TO chartwarden_destruction;--> statement-breakpoint
GRANT SELECT, DELETE ON "aide_supervisory_visit" TO chartwarden_destruction;--> statement-breakpoint
GRANT SELECT, DELETE ON "volunteer_assignment" TO chartwarden_destruction;--> statement-breakpoint
GRANT SELECT ON "discipline_care_plan" TO chartwarden_destruction;--> statement-breakpoint

GRANT UPDATE ("state_snapshot", "required_signer_set") ON "discipline_care_plan_version" TO chartwarden_destruction;--> statement-breakpoint
GRANT UPDATE ("data", "amendment_reason") ON "discipline_assessment" TO chartwarden_destruction;--> statement-breakpoint
GRANT UPDATE ("spiritual_care_declined", "spiritual_care_declined_at") ON "discipline_care_plan" TO chartwarden_destruction;--> statement-breakpoint

CREATE POLICY "discipline_care_plan_destruction" ON "discipline_care_plan"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "discipline_care_plan_signature_destruction" ON "discipline_care_plan_signature"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "discipline_care_plan_version_destruction" ON "discipline_care_plan_version"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "discipline_goal_destruction" ON "discipline_goal"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "discipline_intervention_destruction" ON "discipline_intervention"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "discipline_assessment_destruction" ON "discipline_assessment"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "aide_supervisory_visit_destruction" ON "aide_supervisory_visit"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "volunteer_assignment_destruction" ON "volunteer_assignment"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "cahps_export_job_destruction" ON "cahps_export_job"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "transfer_notice_record_destruction" ON "transfer_notice_record"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
