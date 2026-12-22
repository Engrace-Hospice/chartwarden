-- compat: contract
-- Offline UAT route provenance is distinct from reviewed vendor routing. The capability is still
-- enforced in server composition; this value only records why a synthetic route exists.
ALTER TABLE claimmd_medicare_payer_route
  DROP CONSTRAINT claimmd_medicare_payer_route_provenance_check;--> statement-breakpoint
ALTER TABLE claimmd_medicare_payer_route
  ADD CONSTRAINT claimmd_medicare_payer_route_provenance_check
  CHECK (provenance IN ('manual_configuration','environment_import_reviewed','offline_uat_contract'));
