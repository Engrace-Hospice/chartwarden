CREATE OR REPLACE FUNCTION guard_m23_stedi_test_payer_route() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.user_id', true) IS NULL
     OR current_setting('app.stedi_route_operator_organization_id', true) IS NULL
     OR current_setting('app.stedi_route_operator_membership_id', true) IS NULL THEN
    RAISE EXCEPTION 'operator context required';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION audit_m23_stedi_test_payer_route() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.audit_event (actor_user_id, correlation_id, context)
  VALUES (
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    current_setting('app.correlation_id', true),
    jsonb_build_object(
      'operator_membership_id', current_setting('app.stedi_route_operator_membership_id', true),
      'ticket_reference', current_setting('app.stedi_route_ticket_reference', true)
    )
  );
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION unrelated_function() RETURNS text
LANGUAGE sql AS $$
  SELECT current_setting('app.stedi_route_operator_organization_id', true)
$$;

CREATE POLICY fixture_operator_scope ON m23_stedi_test_payer_route
  USING (organization_id = NULLIF(current_setting('app.stedi_route_operator_organization_id', true), '')::uuid);
