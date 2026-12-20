-- compat: expand
-- M23: allow the route SECURITY DEFINER owner to recheck only its bound source facts under RLS.

CREATE POLICY m23_stedi_test_route_operator_payer_read
  ON payer FOR SELECT TO chartwarden_admin
  USING (status = 'active');--> statement-breakpoint
GRANT SELECT (id, payer_id, status) ON payer TO chartwarden_admin;--> statement-breakpoint

CREATE POLICY m23_stedi_test_route_operator_config_read
  ON tenant_clearinghouse_config FOR SELECT TO chartwarden_admin
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT (id, organization_id, vendor, mode, status, version, credential_fingerprint,
              credential_fingerprint_key_id)
  ON tenant_clearinghouse_config TO chartwarden_admin;--> statement-breakpoint

CREATE POLICY m23_stedi_test_route_operator_edi_read
  ON billing_edi_profile FOR SELECT TO chartwarden_admin
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT (organization_id, provider_entity_id, route_key, version, submitter_id,
              receiver_id, receiver_application_code)
  ON billing_edi_profile TO chartwarden_admin;
