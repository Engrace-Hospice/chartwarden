import { randomBytes, randomUUID } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import {
  ADMITTING_CLINICIAN_DEFAULT_GRANTS,
  CARE_PLAN_DEFAULT_GRANTS,
  INTAKE_DEFAULT_GRANTS,
  ROLE_TEMPLATES,
  argon2idHash,
} from "@chartwarden/auth";
import {
  SYNTHETIC_LOCAL_WAGE_INDEX_CCN,
  SYNTHETIC_LOCAL_WAGE_INDEX_ENTRY_REASON,
  SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL,
  SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_REFERENCE,
  applySequestrationPolicy,
  calculatePerDiemClass,
  electionAddendumSigned,
  hospiceFiscalYearStartingOf,
  nationalRateReferenceFor,
  noeTimeliness5d,
  toPerDiemRateTable,
} from "@chartwarden/billing";
import { createDbClient, schema } from "@chartwarden/db";
import { createMdmEntityProvider } from "@chartwarden/mdm";
import { withOrgContext } from "@chartwarden/tenancy";
import { createTerminologyProvider } from "@chartwarden/terminology";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Client } from "pg";
import { createBillingUat1dSyntheticEvidenceAccess } from "../../apps/backend/src/bootstrap/billing-uat1d-synthetic-evidence";
import {
  buildBootOutboxCatalog,
  buildTxOutboxPublisher,
} from "../../apps/backend/src/bootstrap/outbox-persister";
import { registerSeam } from "../../apps/backend/src/bootstrap/seams/registry";
import { createDrizzleSiteAdminRepository } from "../../apps/backend/src/bootstrap/site-admin-repository";
import {
  createPlatformKekAdapter,
  loadPlatformKekRing,
} from "../../apps/backend/src/bootstrap/tenant-kek";
import {
  createLocationForOrg,
  createProviderEntityForOrg,
  updateLocationForOrg,
  updateProviderEntityForOrg,
} from "../../apps/backend/src/modules/02-identity/org-admin-site-service";
import { createTaxIdCipher } from "../../apps/backend/src/modules/02-identity/tax-id-cipher";
import { M5_OUTBOX_EVENTS } from "../../apps/backend/src/modules/05-patient";
import { buildPatientAdmissionClearanceReader } from "../../apps/backend/src/modules/05-patient/admission-clearance-reader";
import { createDbPatientRouteService } from "../../apps/backend/src/modules/05-patient/patient-route-service-db";
import { createDbPatientIntakeResolver } from "../../apps/backend/src/modules/05-patient/seams/patient-intake-resolver";
import { createDbAdmissionRouteService } from "../../apps/backend/src/modules/06-admission/admission-route-service-db";
import { electionAddendumComplianceForOrg } from "../../apps/backend/src/modules/06-admission/election-addendum/compliance";
import { M6_OUTBOX_EVENTS } from "../../apps/backend/src/modules/06-admission/events-by-m6";
import { buildM6MedicareNoticeSource } from "../../apps/backend/src/modules/06-admission/seams/medicare-notice-source";
import { claimDiagnosesForOrg } from "../../apps/backend/src/modules/07-care-plan/seams/drizzle-store";
import type { M23WriteActor } from "../../apps/backend/src/modules/23-billing-medicare/routes/actor";
import { buildDrizzleRateTableService } from "../../apps/backend/src/modules/23-billing-medicare/routes/rate-table-service";
import { buildDrizzleSequestrationPolicyService } from "../../apps/backend/src/modules/23-billing-medicare/routes/sequestration-policy-service";
import { buildDrizzleWageIndexService } from "../../apps/backend/src/modules/23-billing-medicare/routes/wage-index-service";
import {
  buildM23ReferenceDataAdapter,
  buildM23TerminologyAdapter,
} from "../../apps/backend/src/modules/23-billing-medicare/services/claim-assembly-seam-adapters";
import { readTenantAccountIdentityFactsOnTx } from "../../apps/backend/src/modules/34-saas-tenant-platform/onboarding/tenant-account-identity-reader";
import { buildKeyProvider } from "../../apps/backend/src/modules/34-saas-tenant-platform/seam-registration";
import { createDbTerminologyStore } from "../../apps/backend/src/modules/38-terminology/terminology-store-db";
import { createDbMdmStore } from "../../apps/backend/src/modules/40-mdm/mdm-store-db";
import { registerMdmSeams } from "../../apps/backend/src/modules/40-mdm/seams";

const DATABASE_NAME = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME;
const ORG_SLUG = "juniper-valley-hospice-uat";
const FIXTURE_PROVIDER_CCN = "SYN001";
const FIXTURE_PROVIDER_NPI = "1234567893";
const FIXTURE_PAYER_ID = "SYN001";
const FIXTURE_PROVIDER_NAME = "Juniper Valley Hospice UAT - Fictional Provider";
const LEGACY_FIXTURE_PROVIDER_NAME = "Juniper Valley Hospice UAT — Fictional Provider";
const FIXTURE_LOCATION_NAME = "Juniper Valley UAT Home";
const LEGACY_FIXTURE_ADDRESS = {
  line1: "123 Test St",
  city: "Fictional City",
  state: "OR",
  postalCode: "00000",
} as const;
const FIXTURE_ADDRESS = {
  line1: "123 Test St",
  city: "Eugene",
  state: "OR",
  postalCode: "97401",
} as const;
const SYNTHETIC_MBI = "1EG4TE5MK73";
const FIXTURE_INTAKE_EMAIL = "intake.uat@chartwarden.local";
const FIXTURE_INTAKE_NAME = "Riley UAT Intake";
const FIXTURE_INTAKE_USERNAME = "billing-uat-intake";
const FIXTURE_INTAKE_ROLE = "intake_supervisor";
const FIXTURE_MD_EMAIL = "physician.uat@chartwarden.local";
const FIXTURE_MD_NAME = "Jordan Example, MD";
const FIXTURE_MD_USERNAME = "billing-uat-physician";
const FIXTURE_RN_EMAIL = "nurse.uat@chartwarden.local";
const FIXTURE_RN_NAME = "Taylor Example, RN Case Manager";
const FIXTURE_RN_USERNAME = "billing-uat-rn-case-manager";
const FIXTURE_DON_EMAIL = "don.uat@chartwarden.local";
const FIXTURE_DON_NAME = "Morgan Example, Director of Nursing";
const FIXTURE_DON_USERNAME = "billing-uat-director-of-nursing";
const FIXTURE_RATE_ADMIN_EMAIL = "rate-admin.uat@chartwarden.local";
const FIXTURE_RATE_ADMIN_NAME = "Casey Example, Billing Configuration";
const FIXTURE_RATE_ADMIN_USERNAME = "billing-uat-rate-admin";
const FIXTURE_RATE_ADMIN_ROLE = "billing_uat_rate_preparer";
const FIXTURE_RATE_ADMIN_PERMISSIONS = [
  "billing.rate_table.read",
  "billing.rate_table.admin",
  "billing.wage_index.read",
  "billing.wage_index.admin",
  "billing.sequestration_policy.read",
  "billing.sequestration_policy.edit",
] as const;
const FIXTURE_PHYSICIAN_NPI = "1234567893";
const FIXTURE_REFERRAL_PERMISSIONS = [
  "referral.create",
  "referral.read",
  "referral.triage",
  "referral.accept",
  "admission.read",
  "admission.activate",
  "election.draft",
  "election.sign",
  "election_addendum.read",
  "election_addendum.write",
  "election_addendum.acknowledge",
  "nor.acknowledge",
] as const;
// G30.9 is a billable leaf in the M38 ICD-10-CM catalog used by the 2026-10-01 service date.
const FIXTURE_DIAGNOSIS_ICD10 = "G30.9";
const REFERENCE_DATE = process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE?.trim() || dateToday();

function fail(message: string): never {
  throw new Error(message);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) fail(`${name} is required`);
  return value;
}

function dateToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function fixtureCredentialsPath(): string {
  return requiredEnv("CHARTWARDEN_SEED_CREDENTIALS_FILE");
}

function credentialLine(contents: string, email: string): string | undefined {
  return contents.split(/\r?\n/).find((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return cells.length >= 5 && cells[2] === `\`${email}\``;
  });
}

async function ensureFixturePassword(email: string, displayRole: string): Promise<string> {
  const path = fixtureCredentialsPath();
  const contents = await readFile(path, "utf8").catch(() => "");
  const existing = credentialLine(contents, email);
  if (existing) {
    const cells = existing.split("|").map((cell) => cell.trim());
    const password = cells[3]?.replace(/^`|`$/g, "");
    if (!password) fail("a private UAT clinical actor credential row is malformed");
    return password;
  }
  const password = `Wx-${randomBytes(24).toString("base64url")}-Uat!`;
  const username = email.split("@")[0] ?? "uat-clinical-actor";
  const row = `| ${displayRole} | \`${email}\` | \`${password}\` | task-local clinical fixture role | \`${username}\` |`;
  const next = `${contents.trimEnd()}\n${row}\n`;
  await writeFile(path, next, { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600);
  return password;
}

function validatedReferenceDate(): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(REFERENCE_DATE))
    fail("CHARTWARDEN_BIL_UAT_REFERENCE_DATE must use YYYY-MM-DD");
  const parsed = new Date(`${REFERENCE_DATE}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== REFERENCE_DATE)
    fail("CHARTWARDEN_BIL_UAT_REFERENCE_DATE is not a valid calendar date");
  return REFERENCE_DATE;
}

function hasFixtureAddress(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 1) return false;
  const [address] = value;
  if (typeof address !== "object" || address === null) return false;
  const record = address as Record<string, unknown>;
  return (
    record.line1 === FIXTURE_ADDRESS.line1 &&
    record.city === FIXTURE_ADDRESS.city &&
    record.state === FIXTURE_ADDRESS.state &&
    record.postalCode === FIXTURE_ADDRESS.postalCode
  );
}

function hasLegacyFixtureAddress(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 1) return false;
  const [address] = value;
  if (typeof address !== "object" || address === null) return false;
  const record = address as Record<string, unknown>;
  return (
    record.line1 === LEGACY_FIXTURE_ADDRESS.line1 &&
    record.city === LEGACY_FIXTURE_ADDRESS.city &&
    record.state === LEGACY_FIXTURE_ADDRESS.state &&
    record.postalCode === LEGACY_FIXTURE_ADDRESS.postalCode
  );
}

async function verifyConnections(
  admin: Client,
  app: ReturnType<typeof createDbClient>,
  platform: ReturnType<typeof createDbClient>,
): Promise<{ organizationId: string; billingUserId: string; billingMembershipId: string }> {
  if (
    process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
    !DATABASE_NAME ||
    !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(DATABASE_NAME) ||
    DATABASE_NAME === "bilch1t"
  ) {
    fail("domain fixture refused an unrecognized or protected runtime identity");
  }
  const adminIdentity = await admin.query<{ database: string; user: string }>(
    "SELECT current_database() AS database, current_user AS user",
  );
  const appIdentity = await app.db.execute(
    // This query runs through the restricted app pool, not the administrator connection.
    sql`SELECT current_database() AS database, current_user AS user`,
  );
  const platformIdentity = await platform.db.execute(
    sql`SELECT current_database() AS database, current_user AS user`,
  );
  const adminRow = adminIdentity.rows[0];
  const appRow = appIdentity.rows[0] as { database: string; user: string } | undefined;
  const platformRow = platformIdentity.rows[0] as { database: string; user: string } | undefined;
  if (
    adminRow?.database !== DATABASE_NAME ||
    adminRow.user !== "postgres" ||
    appRow?.database !== DATABASE_NAME ||
    appRow.user !== "chartwarden_app" ||
    platformRow?.database !== DATABASE_NAME ||
    platformRow.user !== "chartwarden_platform_login"
  ) {
    fail("database identities do not match the task-owned runtime contract");
  }
  const bypass = await admin.query<{ rolbypassrls: boolean }>(
    "SELECT rolbypassrls FROM pg_roles WHERE rolname='chartwarden_app'",
  );
  if (bypass.rows[0]?.rolbypassrls !== false) fail("chartwarden_app must remain NOBYPASSRLS");

  const org = await admin.query<{ id: string }>(
    "SELECT id FROM organization WHERE slug=$1 AND display_name='Juniper Valley Hospice UAT'",
    [ORG_SLUG],
  );
  if (org.rowCount !== 1) fail("the exact fictional UAT organization is missing or ambiguous");
  const billing = await admin.query<{ user_id: string; membership_id: string }>(
    `SELECT m.user_id, m.id AS membership_id
       FROM membership m
       JOIN "user" u ON u.id=m.user_id
       JOIN membership_role mr ON mr.membership_id=m.id AND mr.organization_id=m.organization_id
       JOIN role r ON r.id=mr.role_id AND r.organization_id=m.organization_id
      WHERE m.organization_id=$1 AND m.status='active' AND u.status='active'
        AND u.email='billing.uat@chartwarden.local' AND r.key='billing_manager'`,
    [org.rows[0]!.id],
  );
  if (billing.rowCount !== 1) fail("the active billing-only fixture user is missing or ambiguous");
  const clinical = await admin.query<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM membership m JOIN "user" u ON u.id=m.user_id
       JOIN membership_role mr ON mr.membership_id=m.id AND mr.organization_id=m.organization_id
       JOIN role r ON r.id=mr.role_id AND r.organization_id=m.organization_id
      WHERE m.organization_id=$1 AND m.status='active' AND u.status='active'
        AND u.email='billing.uat@chartwarden.local'
        AND r.key IN ('medical_director','hospice_physician','md','rn','rn_case_manager')`,
    [org.rows[0]!.id],
  );
  if (Number(clinical.rows[0]?.count ?? 0) !== 0)
    fail("the billing-only fixture user must not hold clinical signing roles");
  return {
    organizationId: org.rows[0]!.id,
    billingUserId: billing.rows[0]!.user_id,
    billingMembershipId: billing.rows[0]!.membership_id,
  };
}

async function readOrCreateProvider(
  app: ReturnType<typeof createDbClient>,
  platform: ReturnType<typeof createDbClient>,
  organizationId: string,
): Promise<{ providerEntityId: string; locationId: string }> {
  const store = createDrizzleSiteAdminRepository(app.db);
  const ring = loadPlatformKekRing(process.env);
  if (!ring) fail("task-local M34 platform KEK is unavailable; refusing unsealed provider setup");
  const keys = buildKeyProvider({
    runInKeyRingContext: (orgId, fn) =>
      withOrgContext(platform.db, { organizationId: orgId, userId: "" }, fn),
    kekUnwrap: createPlatformKekAdapter(ring),
  });
  const taxIdCipher = createTaxIdCipher(keys, { scheme: "ring" });
  const writeDeps = { store, taxIdCipher };
  const existingProviders = (await store.listProviderEntities(organizationId)).filter(
    (row) => row.ccn === FIXTURE_PROVIDER_CCN,
  );
  if (existingProviders.length > 1)
    fail("reserved synthetic provider identifier is ambiguous; refusing overwrite");
  let provider = existingProviders[0];
  if (!provider) {
    provider = await createProviderEntityForOrg(writeDeps, organizationId, {
      ccn: FIXTURE_PROVIDER_CCN,
      npi: FIXTURE_PROVIDER_NPI,
      taxId: "00-0000000",
      legalName: FIXTURE_PROVIDER_NAME,
      fiscalYearEnd: "1231",
    });
  }
  if (
    (provider.legalName !== FIXTURE_PROVIDER_NAME &&
      provider.legalName !== LEGACY_FIXTURE_PROVIDER_NAME) ||
    provider.npi !== FIXTURE_PROVIDER_NPI
  )
    fail("reserved synthetic provider identity conflicts with existing data; refusing overwrite");
  const hasCurrentProviderAddress = hasFixtureAddress([provider.billingAddress]);
  const hasKnownLegacyProviderAddress = hasLegacyFixtureAddress([provider.billingAddress]);
  if (provider.billingAddress && !hasCurrentProviderAddress && !hasKnownLegacyProviderAddress)
    fail("synthetic provider billing address conflicts with the fixture; refusing overwrite");
  if (
    provider.legalName === LEGACY_FIXTURE_PROVIDER_NAME ||
    provider.status !== "active" ||
    !hasCurrentProviderAddress
  ) {
    if (provider.status !== "created" && provider.status !== "active")
      fail("synthetic provider is suspended or closed; refusing reactivation");
    const updated = await updateProviderEntityForOrg(writeDeps, organizationId, provider.id, {
      ...(provider.status === "created" ? { status: "active" } : {}),
      ...(provider.legalName === LEGACY_FIXTURE_PROVIDER_NAME
        ? { legalName: FIXTURE_PROVIDER_NAME }
        : {}),
      ...(!hasCurrentProviderAddress ? { billingAddress: FIXTURE_ADDRESS } : {}),
    });
    provider = updated.updated;
  }
  if (!hasFixtureAddress([provider.billingAddress]))
    fail("synthetic provider billing address conflicts with the fixture; refusing overwrite");

  const existingLocations = (await store.listLocations(organizationId)).filter(
    (row) => row.name === FIXTURE_LOCATION_NAME,
  );
  if (existingLocations.length > 1)
    fail("reserved synthetic location is ambiguous; refusing overwrite");
  let location = existingLocations[0];
  if (!location) {
    location = await createLocationForOrg(writeDeps, organizationId, {
      providerEntityId: provider.id,
      name: FIXTURE_LOCATION_NAME,
      addressLine1: FIXTURE_ADDRESS.line1,
      city: FIXTURE_ADDRESS.city,
      state: FIXTURE_ADDRESS.state,
      postalCode: FIXTURE_ADDRESS.postalCode,
      timezone: "America/Los_Angeles",
    });
  } else if (
    location.providerEntityId === provider.id &&
    location.addressLine1 === LEGACY_FIXTURE_ADDRESS.line1 &&
    location.city === LEGACY_FIXTURE_ADDRESS.city &&
    location.state === LEGACY_FIXTURE_ADDRESS.state &&
    location.postalCode === LEGACY_FIXTURE_ADDRESS.postalCode &&
    location.timezone === "America/Los_Angeles"
  ) {
    location = (
      await updateLocationForOrg(writeDeps, organizationId, location.id, {
        city: FIXTURE_ADDRESS.city,
        postalCode: FIXTURE_ADDRESS.postalCode,
      })
    ).updated;
  }
  if (
    location.providerEntityId !== provider.id ||
    location.addressLine1 !== FIXTURE_ADDRESS.line1 ||
    location.city !== FIXTURE_ADDRESS.city ||
    location.state !== FIXTURE_ADDRESS.state ||
    location.postalCode !== FIXTURE_ADDRESS.postalCode ||
    location.timezone !== "America/Los_Angeles"
  )
    fail("synthetic service location conflicts with provider data; refusing overwrite");
  if (location.status !== "active") {
    if (location.status !== "created")
      fail("synthetic service location is suspended or closed; refusing reactivation");
    location = (
      await updateLocationForOrg(writeDeps, organizationId, location.id, { status: "active" })
    ).updated;
  }
  const providerEntityId = provider.id;
  const locationId = location.id;
  return { providerEntityId, locationId };
}

async function ensureSyntheticPayer(admin: Client): Promise<string> {
  const rows = await admin.query<{ id: string; kind: string; name: string; status: string }>(
    "SELECT id, kind, name, status FROM payer WHERE payer_id=$1",
    [FIXTURE_PAYER_ID],
  );
  const expectedName = "Fictional Medicare payer - local UAT only";
  const legacyExpectedName = "Fictional Medicare payer — local UAT only";
  if (rows.rowCount === 1) {
    let row = rows.rows[0]!;
    if (
      row.kind !== "medicare" ||
      (row.name !== expectedName && row.name !== legacyExpectedName) ||
      row.status !== "active"
    )
      fail("reserved synthetic payer identity conflicts with existing data; refusing overwrite");
    if (row.name === legacyExpectedName) {
      const updated = await admin.query<{ id: string; kind: string; name: string; status: string }>(
        "UPDATE payer SET name=$2, updated_at=now() WHERE id=$1 AND payer_id=$3 AND kind='medicare' AND status='active' AND name=$4 RETURNING id, kind, name, status",
        [row.id, expectedName, FIXTURE_PAYER_ID, legacyExpectedName],
      );
      if (updated.rowCount !== 1)
        fail("reserved synthetic payer name changed concurrently; refusing overwrite");
      row = updated.rows[0]!;
    }
    return row.id;
  }
  if (rows.rowCount !== 0) fail("reserved synthetic payer identity is ambiguous");
  const inserted = await admin.query<{ id: string }>(
    "INSERT INTO payer (kind,payer_id,name,status) VALUES ('medicare',$1,$2,'active') RETURNING id",
    [FIXTURE_PAYER_ID, expectedName],
  );
  return inserted.rows[0]!.id;
}

async function ensureIntakeActor(
  admin: Client,
  organizationId: string,
  providerEntityId: string,
): Promise<string> {
  const users = await admin.query<{ id: string; status: string; name: string | null }>(
    'SELECT id, status, name FROM "user" WHERE email=$1',
    [FIXTURE_INTAKE_EMAIL],
  );
  let userId: string;
  if (users.rowCount === 0) {
    userId = randomUUID();
    await admin.query(
      `INSERT INTO "user" (id,email,username,name,email_verified,status,credential_state)
       VALUES ($1,$2,$3,$4,true,'active','active')`,
      [userId, FIXTURE_INTAKE_EMAIL, FIXTURE_INTAKE_USERNAME, FIXTURE_INTAKE_NAME],
    );
  } else {
    const row = users.rows[0]!;
    if (users.rowCount !== 1 || row.status !== "active" || row.name !== FIXTURE_INTAKE_NAME)
      fail("the reserved fictional intake actor conflicts with existing identity data");
    userId = row.id;
  }

  const roles = await admin.query<{
    id: string;
    category: string;
    scope_level: string;
    enabled: boolean;
  }>("SELECT id, category, scope_level, enabled FROM role WHERE organization_id=$1 AND key=$2", [
    organizationId,
    FIXTURE_INTAKE_ROLE,
  ]);
  let roleId: string;
  if (roles.rowCount === 0) {
    const inserted = await admin.query<{ id: string }>(
      `INSERT INTO role (organization_id,key,name,category,scope_level,enabled,description)
       VALUES ($1,$2,'Billing UAT Intake Supervisor','clinical_staff','provider_entity',true,
         'Task-local fictional intake actor for Billing UAT fixture preparation') RETURNING id`,
      [organizationId, FIXTURE_INTAKE_ROLE],
    );
    roleId = inserted.rows[0]!.id;
  } else {
    const row = roles.rows[0]!;
    if (
      roles.rowCount !== 1 ||
      row.category !== "clinical_staff" ||
      row.scope_level !== "provider_entity" ||
      !row.enabled
    ) {
      fail("the reserved intake role conflicts with its least-privilege fixture contract");
    }
    roleId = row.id;
  }

  const expectedPermissionKeys = [
    ...new Set([...INTAKE_DEFAULT_GRANTS.intake_supervisor, ...FIXTURE_REFERRAL_PERMISSIONS]),
  ].sort();
  for (const permissionKey of expectedPermissionKeys) {
    await admin.query(
      `INSERT INTO role_permission (organization_id,role_id,permission_key)
       VALUES ($1,$2,$3) ON CONFLICT (role_id,permission_key) DO NOTHING`,
      [organizationId, roleId, permissionKey],
    );
  }
  const permissionRows = await admin.query<{ permission_key: string }>(
    "SELECT permission_key FROM role_permission WHERE organization_id=$1 AND role_id=$2 ORDER BY permission_key",
    [organizationId, roleId],
  );
  const actualPermissionKeys = permissionRows.rows.map((row) => row.permission_key);
  const actualSortedPermissionKeys = [...actualPermissionKeys].sort();
  if (actualSortedPermissionKeys.join("\n") !== expectedPermissionKeys.join("\n")) {
    const expectedSet = new Set<string>(expectedPermissionKeys);
    const actualSet = new Set(actualPermissionKeys);
    const unexpected = actualPermissionKeys.filter((key) => !expectedSet.has(key));
    const missing = expectedPermissionKeys.filter((key) => !actualSet.has(key));
    fail(
      `the fictional intake role permission contract differs (unexpected: ${unexpected.join(",") || "none"}; missing: ${missing.join(",") || "none"})`,
    );
  }

  const memberships = await admin.query<{
    id: string;
    status: string;
    default_provider_entity_id: string | null;
  }>(
    "SELECT id, status, default_provider_entity_id FROM membership WHERE user_id=$1 AND organization_id=$2",
    [userId, organizationId],
  );
  let membershipId: string;
  if (memberships.rowCount === 0) {
    const inserted = await admin.query<{ id: string }>(
      `INSERT INTO membership (user_id,organization_id,status,accepted_at,default_provider_entity_id)
       VALUES ($1,$2,'active',now(),$3) RETURNING id`,
      [userId, organizationId, providerEntityId],
    );
    membershipId = inserted.rows[0]!.id;
  } else {
    const row = memberships.rows[0]!;
    if (
      memberships.rowCount !== 1 ||
      row.status !== "active" ||
      row.default_provider_entity_id !== providerEntityId
    ) {
      fail("the fictional intake membership has conflicting organization or provider scope");
    }
    membershipId = row.id;
  }

  const bindings = await admin.query<{ role_id: string; scope: unknown }>(
    "SELECT role_id, scope FROM membership_role WHERE organization_id=$1 AND membership_id=$2",
    [organizationId, membershipId],
  );
  if (bindings.rowCount === 0) {
    await admin.query(
      `INSERT INTO membership_role (organization_id,membership_id,role_id,scope)
       VALUES ($1,$2,$3,$4::jsonb)`,
      [
        organizationId,
        membershipId,
        roleId,
        JSON.stringify({ providerEntityIds: [providerEntityId] }),
      ],
    );
  } else {
    const expectedScope = JSON.stringify({ providerEntityIds: [providerEntityId] });
    const binding = bindings.rows[0]!;
    if (
      bindings.rowCount !== 1 ||
      binding.role_id !== roleId ||
      JSON.stringify(binding.scope) !== expectedScope
    ) {
      fail("the fictional intake actor has conflicting membership roles or provider scope");
    }
  }
  const password = await ensureFixturePassword(FIXTURE_INTAKE_EMAIL, "UAT Intake Actor");
  await ensureCredentialAccount(admin, userId, password);
  return userId;
}

async function ensureCredentialAccount(
  admin: Client,
  userId: string,
  password: string,
): Promise<void> {
  const accounts = await admin.query<{ id: string }>(
    "SELECT id FROM account WHERE user_id=$1 AND provider_id='credential'",
    [userId],
  );
  if (accounts.rows.length > 1) fail("a fixture actor has ambiguous credential accounts");
  if (accounts.rows.length === 1) return;
  const passwordHash = await argon2idHash(password);
  await admin.query(
    `INSERT INTO account (user_id,provider_id,account_id,password_hash)
     VALUES ($1,'credential',$2,$3)`,
    [userId, userId, passwordHash],
  );
}

async function ensureFixtureActorUser(
  admin: Client,
  input: { email: string; name: string; username: string; displayRole: string },
): Promise<string> {
  const password = await ensureFixturePassword(input.email, input.displayRole);
  const users = await admin.query<{ id: string; status: string; name: string | null }>(
    'SELECT id, status, name FROM "user" WHERE email=$1',
    [input.email],
  );
  let userId: string;
  if (users.rowCount === 0) {
    userId = randomUUID();
    await admin.query(
      `INSERT INTO "user" (id,email,username,name,email_verified,status,credential_state)
       VALUES ($1,$2,$3,$4,true,'active','active')`,
      [userId, input.email, input.username, input.name],
    );
  } else {
    const row = users.rows[0]!;
    if (users.rowCount !== 1 || row.status !== "active" || row.name !== input.name)
      fail("a reserved fictional clinical actor conflicts with existing identity data");
    userId = row.id;
  }
  await ensureCredentialAccount(admin, userId, password);
  return userId;
}

async function ensureRoleAndMembership(
  admin: Client,
  input: {
    organizationId: string;
    providerEntityId: string;
    userId: string;
    roleKey: string;
    roleName: string;
    category: string;
    scopeLevel: string;
    permissions: readonly string[];
    allowedExistingRoleKeys?: readonly string[];
  },
): Promise<void> {
  const existingRoles = await admin.query<{
    id: string;
    category: string;
    scope_level: string;
    enabled: boolean;
  }>("SELECT id, category, scope_level, enabled FROM role WHERE organization_id=$1 AND key=$2", [
    input.organizationId,
    input.roleKey,
  ]);
  let roleId: string;
  if (existingRoles.rowCount === 0) {
    const inserted = await admin.query<{ id: string }>(
      `INSERT INTO role (organization_id,key,name,category,scope_level,enabled,description)
       VALUES ($1,$2,$3,$4,$5,true,'Task-local fictional Billing UAT actor role') RETURNING id`,
      [input.organizationId, input.roleKey, input.roleName, input.category, input.scopeLevel],
    );
    roleId = inserted.rows[0]!.id;
  } else {
    const row = existingRoles.rows[0]!;
    if (
      existingRoles.rowCount !== 1 ||
      row.category !== input.category ||
      row.scope_level !== input.scopeLevel ||
      !row.enabled
    ) {
      fail(`the reserved fictional ${input.roleKey} role conflicts with its scoped role contract`);
    }
    roleId = row.id;
  }
  for (const permissionKey of new Set(input.permissions)) {
    await admin.query(
      `INSERT INTO role_permission (organization_id,role_id,permission_key)
       VALUES ($1,$2,$3) ON CONFLICT (role_id,permission_key) DO NOTHING`,
      [input.organizationId, roleId, permissionKey],
    );
  }
  const memberships = await admin.query<{
    id: string;
    status: string;
    default_provider_entity_id: string | null;
  }>(
    "SELECT id, status, default_provider_entity_id FROM membership WHERE user_id=$1 AND organization_id=$2",
    [input.userId, input.organizationId],
  );
  let membershipId: string;
  if (memberships.rowCount === 0) {
    const inserted = await admin.query<{ id: string }>(
      `INSERT INTO membership (user_id,organization_id,status,accepted_at,default_provider_entity_id)
       VALUES ($1,$2,'active',now(),$3) RETURNING id`,
      [input.userId, input.organizationId, input.providerEntityId],
    );
    membershipId = inserted.rows[0]!.id;
  } else {
    const row = memberships.rows[0]!;
    if (
      memberships.rowCount !== 1 ||
      row.status !== "active" ||
      row.default_provider_entity_id !== input.providerEntityId
    ) {
      fail(`the fictional ${input.roleKey} membership has conflicting organization/provider scope`);
    }
    membershipId = row.id;
  }
  const bindings = await admin.query<{ role_id: string; role_key: string; scope: unknown }>(
    `SELECT mr.role_id, r.key AS role_key, mr.scope
       FROM membership_role mr
       JOIN role r ON r.id=mr.role_id AND r.organization_id=mr.organization_id
      WHERE mr.organization_id=$1 AND mr.membership_id=$2`,
    [input.organizationId, membershipId],
  );
  const scope =
    input.scopeLevel === "organization" ? {} : { providerEntityIds: [input.providerEntityId] };
  const allowedRoleKeys = new Set([input.roleKey, ...(input.allowedExistingRoleKeys ?? [])]);
  if (bindings.rows.some((binding) => !allowedRoleKeys.has(binding.role_key))) {
    fail(`the fictional ${input.roleKey} actor has an unapproved role binding`);
  }
  const roleBinding = bindings.rows.find((binding) => binding.role_id === roleId);
  if (!roleBinding) {
    await admin.query(
      `INSERT INTO membership_role (organization_id,membership_id,role_id,scope)
       VALUES ($1,$2,$3,$4::jsonb)`,
      [input.organizationId, membershipId, roleId, JSON.stringify(scope)],
    );
  } else {
    if (JSON.stringify(roleBinding.scope) !== JSON.stringify(scope)) {
      fail(`the fictional ${input.roleKey} actor has conflicting role or provider scope`);
    }
  }
  const actualPermissions = await admin.query<{ permission_key: string }>(
    "SELECT permission_key FROM role_permission WHERE organization_id=$1 AND role_id=$2",
    [input.organizationId, roleId],
  );
  const actual = new Set(actualPermissions.rows.map((row) => row.permission_key));
  if (input.permissions.some((permission) => !actual.has(permission)))
    fail(`the fictional ${input.roleKey} actor is missing an expected domain permission`);
}

async function ensureClinicalActors(
  admin: Client,
  organizationId: string,
  providerEntityId: string,
): Promise<{ physicianUserId: string; nurseUserId: string; donUserId: string }> {
  const medicalDirector = ROLE_TEMPLATES.find((role) => role.key === "medical_director");
  if (!medicalDirector) fail("the medical_director role template is unavailable");
  const physicianUserId = await ensureFixtureActorUser(admin, {
    email: FIXTURE_MD_EMAIL,
    name: FIXTURE_MD_NAME,
    username: FIXTURE_MD_USERNAME,
    displayRole: "UAT Hospice Medical Director",
  });
  await ensureRoleAndMembership(admin, {
    organizationId,
    providerEntityId,
    userId: physicianUserId,
    roleKey: medicalDirector.key,
    roleName: medicalDirector.name,
    category: medicalDirector.category,
    scopeLevel: medicalDirector.scopeLevel,
    permissions: [
      ...(medicalDirector.grants ?? []),
      "admission.read",
      "admission.record_recommendation",
      "cti.draft",
      "cti.read",
      "cti.sign_hospice_md",
    ],
    allowedExistingRoleKeys: ["hospice_physician"],
  });
  // M7's initial quorum requires the authenticated signer to hold the hospice_physician slot.
  // The same fictional medical director may fill that physician slot, but the actor needs the
  // owner-defined M7 role key as well as the M6 medical_director role; M7 verifies the exact
  // signerRole against the session's actual roles and will not accept the M6 title as a substitute.
  await ensureRoleAndMembership(admin, {
    organizationId,
    providerEntityId,
    userId: physicianUserId,
    roleKey: "hospice_physician",
    roleName: "Billing UAT Hospice Physician",
    category: "clinical_staff",
    scopeLevel: "provider_entity",
    permissions: [...(CARE_PLAN_DEFAULT_GRANTS.hospice_physician ?? [])],
    allowedExistingRoleKeys: [medicalDirector.key],
  });

  const nurseUserId = await ensureFixtureActorUser(admin, {
    email: FIXTURE_RN_EMAIL,
    name: FIXTURE_RN_NAME,
    username: FIXTURE_RN_USERNAME,
    displayRole: "UAT Registered Nurse",
  });
  await ensureRoleAndMembership(admin, {
    organizationId,
    providerEntityId,
    userId: nurseUserId,
    roleKey: "rn_case_manager",
    roleName: "Billing UAT RN Case Manager",
    category: "clinical_staff",
    scopeLevel: "provider_entity",
    permissions: [
      ...ADMITTING_CLINICIAN_DEFAULT_GRANTS.rn_case_manager,
      ...(CARE_PLAN_DEFAULT_GRANTS.rn_case_manager ?? []),
      "patient.read",
      "loc.change",
      "loc.read",
    ],
    allowedExistingRoleKeys: ["rn"],
  });
  // M7 keeps authoring authority (`rn_case_manager`) separate from discipline identity (`rn`).
  // Its intervention ABAC predicate derives the author's discipline only from the latter role key.
  // Both grants remain provider-scoped and are checked independently by the real M7 route.
  await ensureRoleAndMembership(admin, {
    organizationId,
    providerEntityId,
    userId: nurseUserId,
    roleKey: "rn",
    roleName: "Billing UAT Registered Nurse Discipline",
    category: "clinical_staff",
    scopeLevel: "provider_entity",
    permissions: [...(CARE_PLAN_DEFAULT_GRANTS.rn ?? [])],
    allowedExistingRoleKeys: ["rn_case_manager"],
  });

  const directorOfNursing = ROLE_TEMPLATES.find((role) => role.key === "director_of_nursing");
  if (!directorOfNursing) fail("the director_of_nursing role template is unavailable");
  const donUserId = await ensureFixtureActorUser(admin, {
    email: FIXTURE_DON_EMAIL,
    name: FIXTURE_DON_NAME,
    username: FIXTURE_DON_USERNAME,
    displayRole: "UAT Director of Nursing",
  });
  await ensureRoleAndMembership(admin, {
    organizationId,
    providerEntityId,
    userId: donUserId,
    roleKey: directorOfNursing.key,
    roleName: directorOfNursing.name,
    category: directorOfNursing.category,
    scopeLevel: directorOfNursing.scopeLevel,
    permissions: [...directorOfNursing.floor, ...(directorOfNursing.grants ?? [])],
  });
  return { physicianUserId, nurseUserId, donUserId };
}

/**
 * Key the M23-owned reimbursement inputs for this fictional provider through the same validated services
 * used by the API routes. This task-owned setup path has no network or submission capability. The provider's
 * synthetic CCN receives only the fixed local neutral wage factor; the M23 production adapter rejects that
 * provenance unless a separately server-authorized isolated preparation identity is supplied.
 */
async function ensureM23BillingInputs(
  admin: Client,
  appDb: ReturnType<typeof createDbClient>["db"],
  organizationId: string,
  providerEntityId: string,
): Promise<void> {
  const userId = await ensureFixtureActorUser(admin, {
    email: FIXTURE_RATE_ADMIN_EMAIL,
    name: FIXTURE_RATE_ADMIN_NAME,
    username: FIXTURE_RATE_ADMIN_USERNAME,
    displayRole: "UAT Billing Configuration Actor",
  });
  await ensureRoleAndMembership(admin, {
    organizationId,
    providerEntityId,
    userId,
    roleKey: FIXTURE_RATE_ADMIN_ROLE,
    roleName: "Billing UAT Rate and Policy Preparer",
    category: "billing_finance",
    scopeLevel: "provider_entity",
    permissions: FIXTURE_RATE_ADMIN_PERMISSIONS,
  });
  const membershipRows = await admin.query<{ membership_id: string }>(
    `SELECT m.id AS membership_id
       FROM membership m
       JOIN membership_role mr ON mr.membership_id=m.id AND mr.organization_id=m.organization_id
       JOIN role r ON r.id=mr.role_id AND r.organization_id=mr.organization_id
      WHERE m.organization_id=$1 AND m.user_id=$2 AND m.status='active'
        AND r.key=$3 AND mr.scope=$4::jsonb`,
    [
      organizationId,
      userId,
      FIXTURE_RATE_ADMIN_ROLE,
      JSON.stringify({ providerEntityIds: [providerEntityId] }),
    ],
  );
  if (membershipRows.rowCount !== 1)
    fail("the separate fictional M23 rate-preparer membership is missing or ambiguous");
  const membershipId = membershipRows.rows[0]!.membership_id;
  const rolePermissions = await admin.query<{ permission_key: string }>(
    `SELECT rp.permission_key
       FROM role_permission rp
       JOIN role r ON r.id=rp.role_id AND r.organization_id=rp.organization_id
      WHERE r.organization_id=$1 AND r.key=$2`,
    [organizationId, FIXTURE_RATE_ADMIN_ROLE],
  );
  const actualPermissions = new Set(rolePermissions.rows.map((row) => row.permission_key));
  if (
    rolePermissions.rowCount !== FIXTURE_RATE_ADMIN_PERMISSIONS.length ||
    FIXTURE_RATE_ADMIN_PERMISSIONS.some((permission) => !actualPermissions.has(permission))
  ) {
    fail(
      "the fictional M23 rate-preparer role has permissions beyond its six rate/policy read/write keys",
    );
  }

  // These owner services are the same implementations used by the M23 routes after M2/M3 have
  // assembled an actor. This is a one-time, identity-checked local fixture initializer, not an API
  // shortcut: the distinct role above is verified before the service call and all reads/writes use
  // chartwarden_app plus organization RLS.
  const actor: M23WriteActor = {
    organizationId,
    userId,
    roles: [FIXTURE_RATE_ADMIN_ROLE],
    membershipId,
    stepUpRecent: false,
    actorKind: "user",
    request: { correlationId: `billing-uat1e2:${organizationId}:m23-inputs` },
  };
  const referenceDate = validatedReferenceDate();
  const fiscalYearStarting = hospiceFiscalYearStartingOf(referenceDate);
  const reference = nationalRateReferenceFor(fiscalYearStarting);
  if (!reference)
    fail(
      `the packaged M23 national rate reference is unavailable for FY starting ${fiscalYearStarting}`,
    );
  const effectiveFrom = `${fiscalYearStarting}-10-01`;
  const effectiveTo = `${fiscalYearStarting + 1}-09-30`;
  const rateTableService = buildDrizzleRateTableService(appDb);
  const existingRates = await rateTableService.listRateTables(actor, providerEntityId, {
    includeSuperseded: true,
  });
  const rateTable = existingRates.find((row) => row.fiscalYearStarting === fiscalYearStarting);
  if (rateTable) {
    const expected = reference.hqrpCompliant;
    if (
      rateTable.effectiveFrom !== effectiveFrom ||
      rateTable.effectiveTo !== effectiveTo ||
      rateTable.rhcDays1to60PerDiemCents !== expected.rhcDays1to60PerDiemCents ||
      rateTable.rhcDays61PlusPerDiemCents !== expected.rhcDays61PlusPerDiemCents ||
      rateTable.chcPerDiemCents !== expected.chcPerDiemCents ||
      rateTable.chcHourlyRateCents !== expected.chcHourlyRateCents ||
      rateTable.ircPerDiemCents !== expected.ircPerDiemCents ||
      rateTable.gipPerDiemCents !== expected.gipPerDiemCents ||
      rateTable.laborShareRhc !== "0.6600" ||
      rateTable.laborShareChc !== "0.6600" ||
      rateTable.laborShareIrc !== "0.5400" ||
      rateTable.laborShareGip !== "0.6400" ||
      rateTable.hqrpCompliant !== true ||
      rateTable.supersededAt !== null
    ) {
      fail("an existing UAT rate-table version conflicts with the packaged CMS national reference");
    }
  } else {
    await rateTableService.createRateTable(actor, {
      providerEntityId,
      fiscalYearStarting,
      effectiveFrom,
      effectiveTo,
      ...reference.hqrpCompliant,
      laborShareRhc: "0.6600",
      laborShareChc: "0.6600",
      laborShareIrc: "0.5400",
      laborShareGip: "0.6400",
      hqrpCompliant: true,
      entryReason: `Billing UAT fictional provider; values copied from packaged ${reference.fiscalYearLabel} CMS national reference (${reference.sources.map((source) => source.cite).join("; ")}).`,
    });
  }

  const wageIndexService = buildDrizzleWageIndexService(appDb);
  const existingWageIndex = await wageIndexService.liveWageIndex(
    actor,
    SYNTHETIC_LOCAL_WAGE_INDEX_CCN,
    fiscalYearStarting,
  );
  if (existingWageIndex) {
    if (
      existingWageIndex.factorDecimal !== SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL ||
      existingWageIndex.cbsaCode !== null ||
      existingWageIndex.sourceReference !== SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_REFERENCE ||
      existingWageIndex.entryReason !== SYNTHETIC_LOCAL_WAGE_INDEX_ENTRY_REASON ||
      existingWageIndex.supersededAt !== null
    ) {
      fail("an existing UAT wage-index version conflicts with the fixed local synthetic contract");
    }
  } else {
    await wageIndexService.createWageIndex(actor, {
      ccn: SYNTHETIC_LOCAL_WAGE_INDEX_CCN,
      fiscalYearStarting,
      factorDecimal: SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL,
      sourceReference: SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_REFERENCE,
      entryReason: SYNTHETIC_LOCAL_WAGE_INDEX_ENTRY_REASON,
    });
  }

  // Claim assembly fails closed without an effective-dated sequestration row. Record the current-law
  // Medicare value through M23's validated owner service instead of relying on a platform fallback.
  // CMS FY 2026 Financial Report identifies 2% from 2022-07-01 through 2033-08-31.
  const sequestrationService = buildDrizzleSequestrationPolicyService(appDb);
  const policy = await sequestrationService.effectivePolicy(actor, providerEntityId, referenceDate);
  if (policy) {
    if (
      (policy.percentage !== "2.00" && policy.percentage !== "2.0") ||
      policy.effectiveFrom !== "2022-07-01" ||
      policy.effectiveTo !== "2033-08-31" ||
      policy.supersededAt !== null
    ) {
      fail(
        "an existing effective UAT sequestration policy conflicts with the CMS current-law reference",
      );
    }
  } else {
    await sequestrationService.createPolicy(actor, {
      providerEntityId,
      percentage: "2.00",
      effectiveFrom: "2022-07-01",
      effectiveTo: "2033-08-31",
      setReason:
        "Fictional Billing UAT fixture; 2.00% follows the CMS FY 2026 Financial Report current-law Medicare sequestration schedule.",
    });
  }
}

async function ensureSyntheticPhysician(admin: Client): Promise<string> {
  const rows = await admin.query<{
    id: string;
    first_name: string;
    last_name: string;
    credentials: string | null;
    status: string;
  }>("SELECT id, first_name, last_name, credentials, status FROM external_physician WHERE npi=$1", [
    FIXTURE_PHYSICIAN_NPI,
  ]);
  if (rows.rowCount === 1) {
    const row = rows.rows[0]!;
    if (
      row.first_name !== "Jordan" ||
      row.last_name !== "Example" ||
      row.credentials !== "MD" ||
      row.status !== "active"
    ) {
      fail("the synthetic canonical physician identifier conflicts with an existing row");
    }
    return row.id;
  }
  if (rows.rowCount !== 0) fail("the synthetic canonical physician identity is ambiguous");
  const inserted = await admin.query<{ id: string }>(
    `INSERT INTO external_physician (npi,first_name,last_name,credentials,license_states)
     VALUES ($1,'Jordan','Example','MD',ARRAY['OR']) RETURNING id`,
    [FIXTURE_PHYSICIAN_NPI],
  );
  return inserted.rows[0]!.id;
}

async function ensureSyntheticLicenseEvidence(
  admin: Client,
  organizationId: string,
  providerEntityId: string,
  actorUserId: string,
  canonicalPhysicianId: string,
): Promise<string> {
  const referenceDate = validatedReferenceDate();
  const evidenceReference = `billing-uat1e2:license:${organizationId}`;
  await admin.query("BEGIN");
  try {
    await admin.query(
      `SELECT set_config('app.org_id',$1,true), set_config('app.user_id',$2,true),
              set_config('app.provider_entity_id',$3,true), set_config('app.correlation_id',$4,true)`,
      [organizationId, actorUserId, providerEntityId, evidenceReference],
    );
    const existing = await admin.query<{ id: string; valid_from: string; valid_through: string }>(
      `SELECT id, valid_from::text AS valid_from, valid_through::text AS valid_through
       FROM mdm_physician_license_evidence
       WHERE organization_id=$1 AND canonical_physician_id=$2 AND license_state='OR'
         AND supersedes_evidence_id IS NULL`,
      [organizationId, canonicalPhysicianId],
    );
    let evidenceId: string;
    if (existing.rowCount === 1) {
      const row = existing.rows[0]!;
      if (row.valid_from !== referenceDate || row.valid_through < referenceDate)
        fail("existing fictional synthetic M40 evidence has conflicting effective dates");
      evidenceId = row.id;
    } else if (existing.rowCount === 0) {
      const inserted = await admin.query<{ id: string }>(
        `INSERT INTO mdm_physician_license_evidence
          (organization_id, canonical_physician_id, license_state, valid_from, valid_through,
           verification_status, evidence_source_type, source_reference, provenance, recorded_by)
         VALUES ($1,$2,'OR',$3,($3::date + interval '365 days')::date,'synthetic_test',
           'synthetic_test_fixture',$4,'synthetic_test',$5) RETURNING id`,
        [organizationId, canonicalPhysicianId, referenceDate, evidenceReference, actorUserId],
      );
      evidenceId = inserted.rows[0]!.id;
    } else {
      fail("the fictional synthetic M40 license evidence is ambiguous");
    }
    await admin.query("COMMIT");
    return evidenceId;
  } catch (error) {
    await admin.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function seedDomain(): Promise<void> {
  const admin = new Client({ connectionString: requiredEnv("DATABASE_ADMIN_URL") });
  const app = createDbClient({ connectionString: requiredEnv("DATABASE_URL"), max: 3 });
  const platform = createDbClient({
    connectionString: requiredEnv("DATABASE_PLATFORM_URL"),
    max: 2,
  });
  try {
    await admin.connect();
    const identity = await verifyConnections(admin, app, platform);
    const { providerEntityId, locationId } = await readOrCreateProvider(
      app,
      platform,
      identity.organizationId,
    );
    const payerId = await ensureSyntheticPayer(admin);
    const intakeUserId = await ensureIntakeActor(admin, identity.organizationId, providerEntityId);
    const { physicianUserId, nurseUserId, donUserId } = await ensureClinicalActors(
      admin,
      identity.organizationId,
      providerEntityId,
    );
    await ensureM23BillingInputs(admin, app.db, identity.organizationId, providerEntityId);
    const canonicalPhysicianId = await ensureSyntheticPhysician(admin);
    // M6 admission detail reads resolve the selected physician through M40's published seam.
    // Register the owner module's ordinary DB-backed provider; synthetic license assessment remains
    // an explicit isolated-test operation below and is never promoted into this general composition.
    registerMdmSeams({ db: app.db, store: createDbMdmStore(app.db) });
    const licenseEvidenceId = await ensureSyntheticLicenseEvidence(
      admin,
      identity.organizationId,
      providerEntityId,
      intakeUserId,
      canonicalPhysicianId,
    );
    const fixtureIdentity = `${DATABASE_NAME}:${identity.organizationId}`;
    const patientIntake = createDbPatientIntakeResolver(app.db);
    const intakeSubject = {
      organizationId: identity.organizationId,
      patientNameAtReceipt: "Avery Example",
      patientDobAtReceipt: "1945-03-14",
      medicareNumberAtReceipt: SYNTHETIC_MBI,
    };
    const match = await patientIntake.findPatientCandidates(intakeSubject);
    let patientId: string;
    if (match.outcome === "deterministic_match" && match.candidates.length === 1) {
      const candidate = await patientIntake.confirmPatient({
        organizationId: identity.organizationId,
        patientId: match.candidates[0]!.patientId,
      });
      if (
        candidate?.firstName !== "Avery" ||
        candidate.lastName !== "Example" ||
        candidate.dateOfBirth !== "1945-03-14" ||
        candidate.providerEntityId !== providerEntityId
      ) {
        fail(
          "a deterministic M5 match has conflicting fictional identity facts; refusing reassignment",
        );
      }
      patientId = candidate.id;
    } else if (match.outcome === "no_match") {
      patientId = (
        await patientIntake.createPatientFromIntake({
          ...intakeSubject,
          administrativeSex: "F",
          medicareNumberAtReceipt: SYNTHETIC_MBI,
          createdByUserId: intakeUserId,
          providerEntityId,
          locationId,
        })
      ).id;
    } else {
      fail("M5 returned an ambiguous patient match; refusing to create or select a patient");
    }
    const patientService = createDbPatientRouteService(
      app.db,
      {
        publish: (tx, emission) =>
          outboxPublisher.publish(tx as never, { ...emission, callerModule: "m5" }),
      },
      {
        // Patient address effective dating must follow this fictional admission's pinned clock.
        // The production HTTP composition leaves the M5 clock on wall time.
        clock: () => new Date(`${validatedReferenceDate()}T12:00:00.000Z`),
      },
    );
    const addresses = await patientService.listAddresses(identity.organizationId, patientId);
    if (
      !addresses?.some(
        (address) =>
          address.line1 === FIXTURE_ADDRESS.line1 &&
          address.city === FIXTURE_ADDRESS.city &&
          address.state === FIXTURE_ADDRESS.state &&
          address.postalCode === FIXTURE_ADDRESS.postalCode &&
          address.isPrimary &&
          address.current,
      )
    ) {
      const currentPrimaryAddresses = (addresses ?? []).filter(
        (address) => address.isPrimary && address.current,
      );
      const onlyLegacyFixtureAddress =
        currentPrimaryAddresses.length === 1 &&
        currentPrimaryAddresses[0]?.line1 === LEGACY_FIXTURE_ADDRESS.line1 &&
        currentPrimaryAddresses[0]?.city === LEGACY_FIXTURE_ADDRESS.city &&
        currentPrimaryAddresses[0]?.state === LEGACY_FIXTURE_ADDRESS.state &&
        currentPrimaryAddresses[0]?.postalCode === LEGACY_FIXTURE_ADDRESS.postalCode;
      if (currentPrimaryAddresses.length > 0 && !onlyLegacyFixtureAddress) {
        fail("an unrelated active primary patient address exists; refusing to replace it");
      }
      await patientService.addAddress(
        identity.organizationId,
        patientId,
        {
          kind: "home",
          line1: FIXTURE_ADDRESS.line1,
          city: FIXTURE_ADDRESS.city,
          state: FIXTURE_ADDRESS.state,
          postalCode: FIXTURE_ADDRESS.postalCode,
          isPrimary: true,
        },
        intakeUserId,
      );
    }
    const payers = await patientService.listPayers(identity.organizationId, patientId);
    if (
      !payers?.some(
        (payer) =>
          payer.payerId === payerId &&
          payer.rank === 1 &&
          payer.coverageKind === "medicare_ffs" &&
          payer.subscriberId === SYNTHETIC_MBI &&
          payer.effectiveFrom === validatedReferenceDate() &&
          payer.effectiveTo === null,
      )
    ) {
      if ((payers ?? []).some((payer) => payer.rank === 1 && payer.current))
        fail("an unrelated active primary payer exists; refusing to replace coverage");
      await patientService.addPayer(
        identity.organizationId,
        patientId,
        {
          payerId,
          rank: 1,
          coverageKind: "medicare_ffs",
          subscriberId: SYNTHETIC_MBI,
          effectiveFrom: validatedReferenceDate(),
        },
        intakeUserId,
      );
    }

    registerSeam("PatientIntakeResolver", patientIntake);
    registerSeam("PatientAdmissionClearanceReader", buildPatientAdmissionClearanceReader(app.db));
    const m6 = createDbAdmissionRouteService(
      app.db,
      {
        publish: (tx, emission) =>
          outboxPublisher.publish(tx as never, { ...emission, callerModule: "m6" }),
      },
      undefined,
      {
        async belongsToOrg(orgId, candidateProviderId) {
          if (orgId !== identity.organizationId || candidateProviderId !== providerEntityId)
            return false;
          const rows = await admin.query(
            "SELECT 1 FROM provider_entity WHERE id=$1 AND organization_id=$2 AND status='active'",
            [candidateProviderId, orgId],
          );
          return rows.rowCount === 1;
        },
      },
      {
        async activeLocationsFor(orgId, candidateProviderId) {
          if (orgId !== identity.organizationId || candidateProviderId !== providerEntityId)
            return [];
          return [locationId];
        },
      },
    );
    const externalReferralId = `billing-uat1e:${fixtureIdentity}:referral`;
    // `getReferral` is keyed by the database UUID; first resolve the stable external intake identity under RLS.
    const [existing] = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: identity.billingUserId },
      (tx) =>
        tx
          .select({ id: schema.referrals.id })
          .from(schema.referrals)
          .where(
            and(
              eq(schema.referrals.organizationId, identity.organizationId),
              eq(schema.referrals.externalReferralId, externalReferralId),
            ),
          )
          .limit(1),
    );
    let referral = existing ? await m6.getReferral(identity.organizationId, existing.id) : null;
    if (!referral) {
      const created = await m6.createReferral(
        identity.organizationId,
        {
          source: "physician_office",
          receivedAt: new Date().toISOString(),
          receivingUserId: intakeUserId,
          patientId,
          patientNameAtReceipt: "Avery Example",
          patientDobAtReceipt: "1945-03-14",
          medicareNumberAtReceipt: SYNTHETIC_MBI,
          sexAssignedAtBirth: "F",
          referringDxText: "Fictional hospice intake scenario; no real clinical record.",
          referrerName: "Casey Example",
          referrerOrganization: "Fictional UAT Referral Office",
          externalReferralId,
        },
        intakeUserId,
      );
      referral = await m6.getReferral(identity.organizationId, created.id);
    }
    if (!referral || referral.patientId !== patientId)
      fail("the durable referral does not resolve to the generated fictional patient");
    if (referral.state === "received")
      referral = await m6.getReferral(
        identity.organizationId,
        (
          await m6.triageReferral(
            identity.organizationId,
            referral.id,
            "eligible",
            referral.version,
          )
        ).id,
      );
    if (referral?.state === "under_review")
      referral = await m6.getReferral(
        identity.organizationId,
        (
          await m6.qualifyReferral(
            identity.organizationId,
            referral.id,
            referral.version,
            intakeUserId,
          )
        ).id,
      );
    if (referral?.state !== "qualified" && referral?.state !== "converted")
      fail(
        `supported M6 referral preparation stopped in unexpected state '${referral?.state ?? "missing"}'`,
      );

    const referenceDate = validatedReferenceDate();
    const admissionId =
      referral.state === "qualified"
        ? (
            await m6.acceptReferral(
              identity.organizationId,
              referral.id,
              {
                patientId,
                primaryDiagnosisIcd10: FIXTURE_DIAGNOSIS_ICD10,
                admissionDate: referenceDate,
                benefitPeriod: { sequence: 1, source: "staff_entered_unverified" },
              },
              referral.version,
              intakeUserId,
            )
          ).admissionId
        : referral.convertedAdmissionId;
    if (!admissionId) fail("the converted M6 referral has no durable admission binding");
    referral = await m6.getReferral(identity.organizationId, referral.id);
    if (
      referral?.state !== "converted" ||
      referral.convertedAdmissionId !== admissionId ||
      referral.icd10TerminalPrimary !== FIXTURE_DIAGNOSIS_ICD10
    ) {
      fail(
        "M6 referral read-back does not preserve the converted admission and fictional diagnosis binding",
      );
    }
    let admission = await m6.getAdmission(identity.organizationId, admissionId);
    if (
      !admission ||
      admission.patientId !== patientId ||
      admission.referralId !== referral.id ||
      (admission.state !== "pending" && admission.state !== "active")
    ) {
      fail(
        "M6 admission conversion did not produce the exact pending or legitimately active admission linked to the referral and patient",
      );
    }
    if (admission.admissionAt?.slice(0, 10) !== referenceDate)
      fail("the existing fixture admission date conflicts with the requested reference date");
    if (
      (admission.providerEntityId && admission.providerEntityId !== providerEntityId) ||
      (admission.locationId && admission.locationId !== locationId)
    ) {
      fail("the M6-generated admission has conflicting provider or location ownership");
    }
    if (
      (admission.providerEntityId && admission.providerEntityId !== providerEntityId) ||
      (admission.locationId && admission.locationId !== locationId) ||
      (admission.hospicePhysicianId && admission.hospicePhysicianId !== canonicalPhysicianId)
    ) {
      fail("the generated admission has conflicting provider, location, or physician ownership");
    }
    if (
      (admission.admissionTypeCode && admission.admissionTypeCode !== "3") ||
      (admission.admissionSourceCode && admission.admissionSourceCode !== "2")
    ) {
      fail("the existing fictional admission has conflicting institutional admission codes");
    }
    if (
      !admission.providerEntityId ||
      !admission.locationId ||
      !admission.hospicePhysicianId ||
      !admission.admissionTypeCode ||
      !admission.admissionSourceCode
    ) {
      await m6.updateAdmission(
        identity.organizationId,
        admission.id,
        {
          admissionAt: admission.admissionAt ?? `${referenceDate}T12:00:00.000Z`,
          providerEntityId,
          locationId,
          hospicePhysicianId: canonicalPhysicianId,
          admissionTypeCode: "3",
          admissionSourceCode: "2",
        },
        admission.version,
      );
      admission = await m6.getAdmission(identity.organizationId, admission.id);
    }
    const periodSummaries = await m6.listElectionPeriods(identity.organizationId, admission!.id);
    const periods = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: intakeUserId },
      (tx) =>
        tx
          .select({
            sequenceNumber: schema.electionPeriods.sequenceNumber,
            periodKind: schema.electionPeriods.periodKind,
            status: schema.electionPeriods.status,
            benefitPeriodSource: schema.electionPeriods.benefitPeriodSource,
            effectiveAt: schema.electionPeriods.effectiveAt,
          })
          .from(schema.electionPeriods)
          .where(eq(schema.electionPeriods.admissionId, admission!.id)),
    );
    const validBenefitPeriodState =
      (admission?.state === "pending" &&
        periods[0]?.status === "pending" &&
        periods[0]?.effectiveAt === null) ||
      (admission?.state === "active" &&
        periods[0]?.status === "active" &&
        periods[0]?.effectiveAt === referenceDate);
    if (
      !admission ||
      admission.providerEntityId !== providerEntityId ||
      admission.locationId !== locationId ||
      admission.hospicePhysicianId !== canonicalPhysicianId ||
      periodSummaries?.length !== 1 ||
      periods.length !== 1 ||
      Number(periods[0]?.sequenceNumber) !== 1 ||
      periods[0]?.periodKind !== "ninety_day" ||
      periods[0]?.benefitPeriodSource !== "staff_entered_unverified" ||
      !validBenefitPeriodState
    ) {
      fail(
        "M6 admission or initial benefit-period read-back does not match either supported pending or active fixture state",
      );
    }

    const patientReadBack = await patientService.getPatient(identity.organizationId, patientId);
    if (patientReadBack?.firstName !== "Avery" || patientReadBack.lastName !== "Example") {
      fail("M5 owner-service read-back did not return the exact fictional patient identity");
    }
    const domainFile = `${fixtureCredentialsPath()}.domain.json`;
    await writeFile(
      domainFile,
      `${JSON.stringify(
        {
          organizationId: identity.organizationId,
          providerEntityId,
          locationId,
          patientId,
          patientMrn: patientReadBack.mrn,
          admissionId: admission.id,
          electionPeriodId: periodSummaries[0]!.id,
          intakeUserId,
          physicianUserId,
          nurseUserId,
          donUserId,
          canonicalPhysicianId,
          referenceDate: validatedReferenceDate(),
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await chmod(domainFile, 0o600);

    console.log(
      JSON.stringify(
        {
          status: "partial",
          fixture:
            "fictional Medicare hospice referral, patient, admission and clinical fixture prerequisites",
          providerEntityCount: 1,
          locationCount: 1,
          patientCountForSyntheticMbiMatch: 1,
          primaryCoverageCount: 1,
          referralCount: 1,
          referralState: referral.state,
          intakeActorRole: "provider-scoped intake_supervisor; no clinician signer role",
          clinicalActors: {
            hospicePhysician: "separate authenticated synthetic medical_director account",
            registeredNurse: "separate authenticated provider-scoped rn account",
            billingActorClinicalRoleCount: 0,
          },
          syntheticM40License: {
            evidenceId: licenseEvidenceId,
            jurisdiction: "OR",
            validFrom: referenceDate,
            provenance: "synthetic_test; disposable UAT only",
          },
          m23BillingInputs: {
            nationalRateTable: `packaged ${nationalRateReferenceFor(hospiceFiscalYearStartingOf(referenceDate))?.fiscalYearLabel ?? "current FY"} CMS reference, provider-scoped, effective-dated, and service-validated`,
            wageIndex:
              "fixed 1.0000 local synthetic fixture only; ordinary production M23 reader refuses it",
            sequestrationPolicy:
              "current-law 2.00%; effective 2022-07-01 through 2033-08-31, persisted through the M23 policy service",
          },
          admissionCount: 1,
          admissionState: admission.state,
          firstBenefitPeriodCount: periods.length,
          firstBenefitPeriodSequence: Number(periods[0]!.sequenceNumber),
          referenceDate,
          claimCount: 0,
          submissionCount: 0,
          incomplete: [
            "Tenant-owned clearinghouse account and institutional route remain deferred to UAT1F.",
            "The operational NOE remains DRAFT; no MAC acceptance or simulated acknowledgment was promoted to operational history.",
            "No claim was assembled and no M23 validation or READY transition was attempted.",
          ],
          dispatchEnabled: false,
        },
        null,
        2,
      ),
    );
  } finally {
    await app.close();
    await platform.close();
    await admin.end().catch(() => undefined);
  }
}

async function verifyDomain(): Promise<void> {
  const admin = new Client({ connectionString: requiredEnv("DATABASE_ADMIN_URL") });
  const app = createDbClient({ connectionString: requiredEnv("DATABASE_URL"), max: 3 });
  const platform = createDbClient({
    connectionString: requiredEnv("DATABASE_PLATFORM_URL"),
    max: 2,
  });
  try {
    await admin.connect();
    const identity = await verifyConnections(admin, app, platform);
    const [provider] = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: identity.billingUserId },
      (tx) =>
        tx
          .select({
            id: schema.providerEntities.id,
            ccn: schema.providerEntities.ccn,
            legalName: schema.providerEntities.legalName,
            npi: schema.providerEntities.npi,
            status: schema.providerEntities.status,
            addresses: schema.providerEntities.addresses,
          })
          .from(schema.providerEntities)
          .where(
            and(
              eq(schema.providerEntities.organizationId, identity.organizationId),
              eq(schema.providerEntities.ccn, FIXTURE_PROVIDER_CCN),
            ),
          )
          .limit(1),
    );
    if (
      !provider ||
      provider.legalName !== FIXTURE_PROVIDER_NAME ||
      provider.npi !== FIXTURE_PROVIDER_NPI ||
      provider.status !== "active" ||
      !hasFixtureAddress(provider.addresses)
    )
      fail("restricted application read-back cannot verify the exact fictional provider");
    const patientMatches = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: identity.billingUserId },
      (tx) =>
        tx
          .select({ patientId: schema.patientIdentifiers.patientId })
          .from(schema.patientIdentifiers)
          .where(
            and(
              eq(schema.patientIdentifiers.organizationId, identity.organizationId),
              eq(schema.patientIdentifiers.kind, "mbi"),
              eq(schema.patientIdentifiers.value, SYNTHETIC_MBI),
              isNull(schema.patientIdentifiers.effectiveTo),
            ),
          ),
    );
    if (patientMatches.length !== 1) fail("M5 synthetic patient identity is missing or ambiguous");
    const patientId = patientMatches[0]!.patientId;
    const patientService = createDbPatientRouteService(app.db);
    const patient = await patientService.getPatient(identity.organizationId, patientId);
    const addresses = await patientService.listAddresses(identity.organizationId, patientId);
    const payers = await patientService.listPayers(identity.organizationId, patientId);
    const payerRows = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: identity.billingUserId },
      (tx) =>
        tx
          .select({ id: schema.payers.id })
          .from(schema.payers)
          .where(eq(schema.payers.payerId, FIXTURE_PAYER_ID))
          .limit(1),
    );
    if (payerRows.length !== 1) fail("the exact fictional payer mapping is missing or ambiguous");
    const referralRows = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: identity.billingUserId },
      (tx) =>
        tx
          .select({
            id: schema.referrals.id,
            state: schema.referrals.status,
            patientId: schema.referrals.patientId,
            convertedAdmissionId: schema.referrals.convertedAdmissionId,
            diagnosis: schema.referrals.icd10TerminalPrimary,
          })
          .from(schema.referrals)
          .where(
            and(
              eq(schema.referrals.organizationId, identity.organizationId),
              eq(
                schema.referrals.externalReferralId,
                `billing-uat1e:${DATABASE_NAME}:${identity.organizationId}:referral`,
              ),
            ),
          ),
    );
    if (referralRows.length !== 1)
      fail("M6 referral is missing or ambiguous under organization RLS");
    const admissionRows = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: identity.billingUserId },
      (tx) =>
        tx
          .select({
            id: schema.admissions.id,
            patientId: schema.admissions.patientId,
            referralId: schema.admissions.referralId,
            providerEntityId: schema.admissions.providerEntityId,
            locationId: schema.admissions.locationId,
            hospicePhysicianId: schema.admissions.hospicePhysicianId,
            state: schema.admissions.status,
            admissionAt: schema.admissions.admissionAt,
          })
          .from(schema.admissions)
          .where(
            and(
              eq(schema.admissions.organizationId, identity.organizationId),
              eq(schema.admissions.referralId, referralRows[0]!.id),
            ),
          ),
    );
    const fixtureReferenceDate =
      admissionRows[0]?.admissionAt?.toISOString().slice(0, 10) ?? validatedReferenceDate();
    const periods = admissionRows[0]
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                id: schema.electionPeriods.id,
                sequenceNumber: schema.electionPeriods.sequenceNumber,
                periodKind: schema.electionPeriods.periodKind,
                status: schema.electionPeriods.status,
                benefitPeriodSource: schema.electionPeriods.benefitPeriodSource,
                effectiveAt: schema.electionPeriods.effectiveAt,
              })
              .from(schema.electionPeriods)
              .where(eq(schema.electionPeriods.admissionId, admissionRows[0]!.id)),
        )
      : [];
    const admissionId = admissionRows[0]?.id;
    const electionStatements = admissionId
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                electionPeriodId: schema.electionStatements.electionPeriodId,
                patientId: schema.electionStatements.patientId,
                status: schema.electionStatements.status,
                signerKind: schema.electionStatements.signerKind,
                patientNameAtSigning: schema.electionStatements.patientNameAtSigning,
                signedAt: schema.electionStatements.signedAt,
                documentId: schema.electionStatements.documentId,
                electedProviderEntityId: schema.electionStatements.providerEntityId,
                electedAttendingPhysicianId: schema.electionStatements.attendingPhysicianId,
                diagnosis: schema.electionStatements.primaryDiagnosisIcd10AtElection,
              })
              .from(schema.electionStatements)
              .where(eq(schema.electionStatements.electionPeriodId, periods[0]?.id ?? "")),
        )
      : [];
    const notices = admissionId
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                admissionId: schema.noticeOfRightsAcknowledgments.admissionId,
                signerKind: schema.noticeOfRightsAcknowledgments.signerKind,
                method: schema.noticeOfRightsAcknowledgments.acknowledgmentMethod,
                witnessUserId: schema.noticeOfRightsAcknowledgments.witnessUserId,
              })
              .from(schema.noticeOfRightsAcknowledgments)
              .where(eq(schema.noticeOfRightsAcknowledgments.admissionId, admissionId)),
        )
      : [];
    const certifications = admissionId
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                electionPeriodId: schema.certificationsOfTerminalIllness.electionPeriodId,
                hospiceMdId: schema.certificationsOfTerminalIllness.hospiceMdId,
                hospiceMdSignedAt: schema.certificationsOfTerminalIllness.hospiceMdSignedAt,
                status: schema.certificationsOfTerminalIllness.status,
                terminalDiagnosisIcd10:
                  schema.certificationsOfTerminalIllness.terminalDiagnosisIcd10,
              })
              .from(schema.certificationsOfTerminalIllness)
              .where(
                eq(schema.certificationsOfTerminalIllness.electionPeriodId, periods[0]?.id ?? ""),
              ),
        )
      : [];
    const levelOfCare = admissionId
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                levelOfCare: schema.levelOfCarePeriods.levelOfCare,
                status: schema.levelOfCarePeriods.status,
                effectiveAt: schema.levelOfCarePeriods.effectiveAt,
                assignedBy: schema.levelOfCarePeriods.assignedBy,
              })
              .from(schema.levelOfCarePeriods)
              .where(eq(schema.levelOfCarePeriods.admissionId, admissionId)),
        )
      : [];
    const expectedNurse = await admin.query<{ id: string }>(
      "SELECT id FROM \"user\" WHERE email=$1 AND status='active'",
      [FIXTURE_RN_EMAIL],
    );
    const primaryNurseAssignments = admissionId
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({ clinicianUserId: schema.patientAssignments.clinicianUserId })
              .from(schema.patientAssignments)
              .where(
                and(
                  eq(schema.patientAssignments.patientId, patientId),
                  eq(schema.patientAssignments.role, "primary_rn"),
                  isNull(schema.patientAssignments.unassignedAt),
                ),
              ),
        )
      : [];
    const carePlans = admissionId
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                id: schema.carePlans.id,
                patientId: schema.carePlans.patientId,
                admissionId: schema.carePlans.admissionId,
                status: schema.carePlans.status,
                activeVersionId: schema.carePlans.activeVersionId,
              })
              .from(schema.carePlans)
              .where(eq(schema.carePlans.admissionId, admissionId)),
        )
      : [];
    const carePlanVersions = carePlans[0]
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                id: schema.carePlanVersions.id,
                kind: schema.carePlanVersions.kind,
                status: schema.carePlanVersions.status,
                version: schema.carePlanVersions.version,
              })
              .from(schema.carePlanVersions)
              .where(eq(schema.carePlanVersions.carePlanId, carePlans[0]!.id)),
        )
      : [];
    const carePlanSignatures = carePlanVersions[0]
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                membershipId: schema.carePlanSignatures.membershipId,
                signerRole: schema.carePlanSignatures.signerRole,
                signatureMethod: schema.carePlanSignatures.signatureMethod,
                invalidatedAt: schema.carePlanSignatures.invalidatedAt,
              })
              .from(schema.carePlanSignatures)
              .where(eq(schema.carePlanSignatures.carePlanVersionId, carePlanVersions[0]!.id)),
        )
      : [];
    const diagnosisTo = new Date(
      Date.parse(`${fixtureReferenceDate}T00:00:00.000Z`) + 27 * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    const m7Diagnoses = await claimDiagnosesForOrg(app.db, identity.organizationId, patientId, {
      from: fixtureReferenceDate,
      to: diagnosisTo,
    });
    const syntheticM40ApplicationGate = await createBillingUat1dSyntheticEvidenceAccess(
      app.db,
      {
        project: requiredEnv("CHARTWARDEN_BIL_UAT_PROJECT"),
        databaseName: requiredEnv("CHARTWARDEN_BIL_UAT_DATABASE_NAME"),
        // The fixture command runs with the restricted application role and an explicit user actor.
        // It does not inherit the background worker's userless local-rate allowance.
        processRole: "api",
      },
      readTenantAccountIdentityFactsOnTx,
    ).allowSyntheticM40EvidenceForOrg(identity.organizationId);
    const m23Terminology = await withOrgContext(
      app.db,
      { organizationId: identity.organizationId, userId: identity.billingUserId },
      async () =>
        buildM23TerminologyAdapter(() =>
          createTerminologyProvider(createDbTerminologyStore(app.db)),
        ).resolveForClaim(identity.organizationId, fixtureReferenceDate, [FIXTURE_DIAGNOSIS_ICD10]),
    );
    const operationalNoeRows = admissionId
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
          (tx) =>
            tx
              .select({
                noeId: schema.noeRecord.id,
                patientId: schema.noeRecord.patientId,
                providerEntityId: schema.noeRecord.providerEntityId,
                electionPeriodId: schema.noeRecord.electionPeriodId,
                state: schema.noeRecord.state,
                windowBreachedAt: schema.noeRecord.windowBreachedAt,
                acceptedAt: schema.noeRecord.acceptedAt,
                payerStatusDate: schema.noeRecord.payerStatusDate,
                payerStatusDateSource: schema.noeRecord.payerStatusDateSource,
              })
              .from(schema.noeRecord)
              .where(eq(schema.noeRecord.admissionId, admissionId)),
        )
      : [];
    const m6NoeSourceRead =
      operationalNoeRows.length === 1 &&
      periods.length === 1 &&
      typeof periods[0]?.effectiveAt === "string"
        ? await buildM6MedicareNoticeSource(app.db)
            .loadNoe({
              organizationId: identity.organizationId,
              admissionId: admissionRows[0]!.id,
              electionPeriodId: periods[0]!.id,
              patientId: admissionRows[0]!.patientId,
              providerEntityId: provider.id,
              electionEffectiveDate: periods[0]!.effectiveAt,
            })
            .then(() => "resolved" as const)
            .catch((error: unknown) =>
              error && typeof error === "object" && "code" in error && "field" in error
                ? `${String(error.code)}:${String(error.field)}`
                : "failed",
            )
        : "not_evaluated";
    const fixtureServiceTo = new Date(
      Date.parse(`${fixtureReferenceDate}T00:00:00.000Z`) + 27 * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    const electionAddendumSnapshot = admissionId
      ? await electionAddendumComplianceForOrg(app.db, identity.organizationId, admissionId)
      : null;
    const electionAddendumRuleResult = electionAddendumSnapshot
      ? electionAddendumSigned.check(
          {
            electionAddendum: electionAddendumSnapshot,
            claim: { serviceTo: fixtureServiceTo },
          } as never,
          electionAddendumSigned.defaultParameters ?? {},
        )
      : null;
    const missingAddendumRuleResult = electionAddendumSnapshot
      ? electionAddendumSigned.check(
          {
            electionAddendum: {
              ...electionAddendumSnapshot,
              anySigned: false,
              anyRefusalDocumented: false,
              anyExemptionDocumented: false,
              anyFurnished: false,
            },
            claim: { serviceTo: fixtureServiceTo },
          } as never,
          electionAddendumSigned.defaultParameters ?? {},
        )
      : null;
    const addendumEnforceFrom = String(
      electionAddendumSigned.defaultParameters?.enforceFrom ?? "2027-01-01",
    );
    const missingAddendumExpectedSeverity =
      fixtureServiceTo >= addendumEnforceFrom ? "error" : "warn";
    // This fixture uses a pinned historical timeline. The host date must not change its reported
    // filing-window result or contradict the isolated application validation clock.
    const noeValidationDate = new Date(
      Date.parse(`${fixtureReferenceDate}T00:00:00.000Z`) + 6 * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    const noeAdmissionDay = Math.max(
      0,
      Math.floor(
        (Date.parse(`${noeValidationDate}T00:00:00.000Z`) -
          Date.parse(`${fixtureReferenceDate}T00:00:00.000Z`)) /
          86_400_000,
      ),
    );
    const noeRuleResult = operationalNoeRows[0]
      ? noeTimeliness5d.check(
          {
            noe: {
              state: operationalNoeRows[0]!.state.toLowerCase(),
              admissionDay: noeAdmissionDay,
              windowBreached: operationalNoeRows[0].windowBreachedAt !== null,
              electionEffectiveDate: fixtureReferenceDate,
              acceptedDate:
                operationalNoeRows[0]!.payerStatusDate ??
                (operationalNoeRows[0]!.acceptedAt
                  ? operationalNoeRows[0]!.acceptedAt.toISOString().slice(0, 10)
                  : null),
              acceptedDateSource: operationalNoeRows[0]!.payerStatusDateSource,
            },
            claim: { admissionId },
          } as never,
          noeTimeliness5d.defaultParameters ?? {},
        )
      : null;
    const rateAdminRows = await admin.query<{ user_id: string; membership_id: string }>(
      `SELECT m.user_id, m.id AS membership_id
         FROM membership m
         JOIN membership_role mr ON mr.membership_id=m.id AND mr.organization_id=m.organization_id
         JOIN role r ON r.id=mr.role_id AND r.organization_id=mr.organization_id
         JOIN "user" u ON u.id=m.user_id
        WHERE m.organization_id=$1 AND m.status='active' AND u.status='active'
          AND u.email=$2 AND r.key=$3 AND mr.scope=$4::jsonb`,
      [
        identity.organizationId,
        FIXTURE_RATE_ADMIN_EMAIL,
        FIXTURE_RATE_ADMIN_ROLE,
        JSON.stringify({ providerEntityIds: [provider!.id] }),
      ],
    );
    if (rateAdminRows.rowCount !== 1)
      fail("the separate M23 rate-preparer actor is not active and provider-scoped");
    const rateAdmin = rateAdminRows.rows[0]!;
    const m23RateActor: M23WriteActor = {
      organizationId: identity.organizationId,
      userId: rateAdmin.user_id,
      roles: [FIXTURE_RATE_ADMIN_ROLE],
      membershipId: rateAdmin.membership_id,
      stepUpRecent: false,
      actorKind: "user",
    };
    const m23FiscalYearStarting = hospiceFiscalYearStartingOf(fixtureReferenceDate);
    const m23NationalReference = nationalRateReferenceFor(m23FiscalYearStarting);
    if (!m23NationalReference)
      fail("the packaged M23 national rate reference does not cover the fixture service date");
    const m23RateService = buildDrizzleRateTableService(app.db);
    const m23EffectiveRateTable = await m23RateService.effectiveRateTable(
      m23RateActor,
      provider!.id,
      fixtureReferenceDate,
    );
    const m23WageService = buildDrizzleWageIndexService(app.db);
    const m23WageIndexRow = await m23WageService.liveWageIndex(
      m23RateActor,
      FIXTURE_PROVIDER_CCN,
      m23FiscalYearStarting,
    );
    const isolatedM23ReferenceReader = buildM23ReferenceDataAdapter(
      app.db,
      (organizationId, userId) =>
        Promise.resolve(organizationId === identity.organizationId && userId === rateAdmin.user_id),
    );
    const m23SequestrationPolicy = await isolatedM23ReferenceReader.activeSequestrationPolicy(
      identity.organizationId,
      provider!.id,
      fixtureReferenceDate,
    );
    const isolatedWageIndex = await isolatedM23ReferenceReader.wageIndexForCcn(
      FIXTURE_PROVIDER_CCN,
      m23FiscalYearStarting,
      identity.organizationId,
      rateAdmin.user_id,
    );
    const ordinaryWageIndex = await buildM23ReferenceDataAdapter(app.db).wageIndexForCcn(
      FIXTURE_PROVIDER_CCN,
      m23FiscalYearStarting,
      identity.organizationId,
      rateAdmin.user_id,
    );
    const licenseProvider = createMdmEntityProvider(createDbMdmStore(app.db), {
      physicianLicenseAssessmentContext: "isolated_test",
    });
    const productionLicenseProvider = createMdmEntityProvider(createDbMdmStore(app.db));
    const licenseServiceTo = fixtureServiceTo;
    const licenseAssessment = admissionRows[0]?.hospicePhysicianId
      ? await licenseProvider.assessPhysicianLicense({
          organizationId: identity.organizationId,
          physicianId: admissionRows[0].hospicePhysicianId,
          jurisdiction: "OR",
          serviceFrom: fixtureReferenceDate,
          serviceTo: licenseServiceTo,
        })
      : null;
    const productionLicenseAssessment = admissionRows[0]?.hospicePhysicianId
      ? await productionLicenseProvider.assessPhysicianLicense({
          organizationId: identity.organizationId,
          physicianId: admissionRows[0].hospicePhysicianId,
          jurisdiction: "OR",
          serviceFrom: fixtureReferenceDate,
          serviceTo: licenseServiceTo,
        })
      : null;
    const expiredLicenseAssessment = admissionRows[0]?.hospicePhysicianId
      ? await licenseProvider.assessPhysicianLicense({
          organizationId: identity.organizationId,
          physicianId: admissionRows[0].hospicePhysicianId,
          jurisdiction: "OR",
          serviceFrom: licenseServiceTo,
          serviceTo: new Date(
            Date.parse(`${fixtureReferenceDate}T00:00:00.000Z`) + 366 * 86_400_000,
          )
            .toISOString()
            .slice(0, 10),
        })
      : null;
    const counts = await admin.query<{
      claims: number;
      institutionalSubmissions: number;
      noeSubmissions: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM claim WHERE organization_id=$1) AS claims,
         (SELECT count(*)::int FROM claim_submission
           WHERE organization_id=$1 AND kind='claim_837i') AS institutional_submissions,
         (SELECT count(*)::int FROM claim_submission
           WHERE organization_id=$1 AND kind='noe') AS noe_submissions`,
      [identity.organizationId],
    );
    const expectedRates = m23NationalReference.hqrpCompliant;
    if (
      !m23EffectiveRateTable ||
      m23EffectiveRateTable.fiscalYearStarting !== m23FiscalYearStarting ||
      m23EffectiveRateTable.hqrpCompliant !== true ||
      m23EffectiveRateTable.nationalReferenceWarnings.length !== 0 ||
      m23EffectiveRateTable.rhcDays1to60PerDiemCents !== expectedRates.rhcDays1to60PerDiemCents ||
      m23EffectiveRateTable.rhcDays61PlusPerDiemCents !== expectedRates.rhcDays61PlusPerDiemCents ||
      m23EffectiveRateTable.chcPerDiemCents !== expectedRates.chcPerDiemCents ||
      m23EffectiveRateTable.chcHourlyRateCents !== expectedRates.chcHourlyRateCents ||
      m23EffectiveRateTable.ircPerDiemCents !== expectedRates.ircPerDiemCents ||
      m23EffectiveRateTable.gipPerDiemCents !== expectedRates.gipPerDiemCents ||
      m23EffectiveRateTable.laborShareRhc !== "0.6600" ||
      m23EffectiveRateTable.laborShareChc !== "0.6600" ||
      m23EffectiveRateTable.laborShareIrc !== "0.5400" ||
      m23EffectiveRateTable.laborShareGip !== "0.6400" ||
      !m23SequestrationPolicy ||
      (m23SequestrationPolicy.percentage !== "2.00" &&
        m23SequestrationPolicy.percentage !== "2.0") ||
      m23SequestrationPolicy.effectiveFrom !== "2022-07-01" ||
      m23SequestrationPolicy.effectiveTo !== "2033-08-31" ||
      !m23WageIndexRow ||
      m23WageIndexRow.factorDecimal !== SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL ||
      m23WageIndexRow.cbsaCode !== null ||
      m23WageIndexRow.sourceReference !== SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_REFERENCE ||
      m23WageIndexRow.entryReason !== SYNTHETIC_LOCAL_WAGE_INDEX_ENTRY_REASON ||
      isolatedWageIndex?.factorDecimal !== SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL ||
      ordinaryWageIndex !== null
    ) {
      fail(
        "the real M23 rate or wage-index readers cannot resolve the exact isolated fixture inputs",
      );
    }
    const activeRhcFrom = levelOfCare[0]?.effectiveAt.toISOString().slice(0, 10);
    if (activeRhcFrom !== fixtureReferenceDate)
      fail("the M6 active RHC period does not begin on the fixture admission date");
    const m23RhcPricing = calculatePerDiemClass({
      claimServiceFrom: fixtureReferenceDate,
      claimServiceTo: fixtureServiceTo,
      hospiceAdmissionDate: fixtureReferenceDate,
      levelOfCarePeriods: [
        {
          levelOfCare: "routine_home_care",
          from: activeRhcFrom,
          to: fixtureServiceTo,
        },
      ],
      rateTable: toPerDiemRateTable(m23EffectiveRateTable),
      wageIndexCcn: FIXTURE_PROVIDER_CCN,
      wageIndexFiscalYear: m23FiscalYearStarting,
      wageIndexFactorDecimal: isolatedWageIndex!.factorDecimal,
    });
    if (
      m23RhcPricing.rhcDays1to60 !== 28 ||
      m23RhcPricing.rhcDays61Plus !== 0 ||
      m23RhcPricing.segments.length !== 1 ||
      m23RhcPricing.segments[0]?.levelOfCare !== "routine_home_care" ||
      m23RhcPricing.segments[0]?.rhcDayBucket !== "days_1_60" ||
      m23RhcPricing.segments[0]?.days !== 28 ||
      m23RhcPricing.segments[0]?.ratePerDiemCents !==
        m23EffectiveRateTable.rhcDays1to60PerDiemCents ||
      m23RhcPricing.totalCents !==
        m23EffectiveRateTable.rhcDays1to60PerDiemCents * m23RhcPricing.rhcDays1to60
    ) {
      fail("the actual M23 RHC calculator did not price the 28-day fixture window as expected");
    }
    const m23SequestrationCalculation = applySequestrationPolicy(m23RhcPricing.totalCents, {
      percentage: m23SequestrationPolicy.percentage,
    });
    if (
      m23SequestrationCalculation.source !== "policy" ||
      m23SequestrationCalculation.percentApplied !== m23SequestrationPolicy.percentage ||
      m23SequestrationCalculation.netCents + m23SequestrationCalculation.reductionCents !==
        m23RhcPricing.totalCents
    ) {
      fail("the actual M23 sequestration calculator did not consume the effective policy snapshot");
    }
    const crossTenant = await withOrgContext(
      app.db,
      { organizationId: "00000000-0000-4000-8000-000000000001", userId: identity.billingUserId },
      (tx) =>
        tx
          .select({ id: schema.patients.id })
          .from(schema.patients)
          .where(eq(schema.patients.id, patientId))
          .limit(1),
    );
    if (crossTenant.length !== 0)
      fail("cross-tenant application read unexpectedly exposed the patient");
    const patientAddressReadBack = Boolean(
      addresses?.some(
        (row) =>
          row.line1 === FIXTURE_ADDRESS.line1 &&
          row.city === FIXTURE_ADDRESS.city &&
          row.state === FIXTURE_ADDRESS.state &&
          row.postalCode === FIXTURE_ADDRESS.postalCode &&
          row.isPrimary &&
          row.current,
      ),
    );
    const primaryCoverage = payers?.find((row) => row.rank === 1 && row.current);
    const coverageChecks = {
      payerMatches: primaryCoverage?.payerId === payerRows[0]?.id,
      rankIsPrimary: primaryCoverage?.rank === 1,
      medicareFfs: primaryCoverage?.coverageKind === "medicare_ffs",
      syntheticSubscriberMatches: primaryCoverage?.subscriberId === SYNTHETIC_MBI,
      effectiveFromMatches: primaryCoverage?.effectiveFrom === fixtureReferenceDate,
      openEnded: primaryCoverage?.effectiveTo === null,
    };
    const primaryCoverageReadBack = Object.values(coverageChecks).every(Boolean);
    if (!patient || !patientAddressReadBack || !primaryCoverageReadBack) {
      fail(
        `patient read-back failed checks: patient=${Boolean(patient)}, address=${patientAddressReadBack}, primaryCoverage=${JSON.stringify(coverageChecks)}, payerRoute=${payerRows.length === 1}`,
      );
    }
    const clinicalChecks = {
      referralConverted:
        referralRows[0]!.state === "converted" &&
        referralRows[0]!.patientId === patientId &&
        referralRows[0]!.diagnosis === FIXTURE_DIAGNOSIS_ICD10,
      activeAdmission:
        admissionRows.length === 1 &&
        admissionRows[0]!.id === referralRows[0]!.convertedAdmissionId &&
        admissionRows[0]!.patientId === patientId &&
        admissionRows[0]!.providerEntityId === provider.id &&
        admissionRows[0]!.state === "active",
      initialBenefitPeriod:
        periods.length === 1 &&
        Number(periods[0]!.sequenceNumber) === 1 &&
        periods[0]!.periodKind === "ninety_day" &&
        periods[0]!.benefitPeriodSource === "staff_entered_unverified" &&
        periods[0]!.status === "active" &&
        Boolean(periods[0]!.effectiveAt),
      syntheticLicenseTestOnly:
        Boolean(admissionRows[0]?.hospicePhysicianId) &&
        licenseAssessment?.valid === true &&
        licenseAssessment.status === "synthetic_test" &&
        licenseAssessment.provenance === "synthetic_test" &&
        productionLicenseAssessment?.valid === false &&
        productionLicenseAssessment.status === "synthetic_test" &&
        expiredLicenseAssessment?.valid === false,
      admissionDate:
        admissionRows[0]!.admissionAt?.toISOString().slice(0, 10) === fixtureReferenceDate,
      witnessedNor:
        notices.length === 1 &&
        notices[0]!.admissionId === admissionId &&
        notices[0]!.signerKind === "patient" &&
        Boolean(notices[0]!.witnessUserId),
      signedElection:
        electionStatements.length === 1 &&
        electionStatements[0]!.status === "signed" &&
        electionStatements[0]!.signerKind === "patient" &&
        Boolean(electionStatements[0]!.patientNameAtSigning) &&
        Boolean(electionStatements[0]!.signedAt) &&
        Boolean(electionStatements[0]!.documentId) &&
        electionStatements[0]!.electedProviderEntityId === provider.id &&
        electionStatements[0]!.electedAttendingPhysicianId ===
          admissionRows[0]!.hospicePhysicianId &&
        electionStatements[0]!.diagnosis === FIXTURE_DIAGNOSIS_ICD10,
      signedElectionAddendum:
        electionAddendumSnapshot?.electionEffectiveDate === fixtureReferenceDate &&
        electionAddendumSnapshot.anySigned === true &&
        electionAddendumRuleResult?.passed === true &&
        missingAddendumRuleResult?.passed === false &&
        missingAddendumRuleResult?.severity === missingAddendumExpectedSeverity,
      signedCti:
        certifications.length === 1 &&
        certifications[0]!.status === "signed" &&
        certifications[0]!.hospiceMdId === admissionRows[0]!.hospicePhysicianId &&
        Boolean(certifications[0]!.hospiceMdSignedAt) &&
        certifications[0]!.terminalDiagnosisIcd10 === FIXTURE_DIAGNOSIS_ICD10,
      activeRhc:
        levelOfCare.length === 1 &&
        levelOfCare[0]!.levelOfCare === "routine_home_care" &&
        levelOfCare[0]!.status === "active" &&
        Boolean(levelOfCare[0]!.assignedBy),
      authorizedPrimaryRn:
        expectedNurse.rowCount === 1 &&
        primaryNurseAssignments.length === 1 &&
        primaryNurseAssignments[0]!.clinicianUserId === expectedNurse.rows[0]!.id,
      m7InitialCarePlan:
        carePlans.length === 1 &&
        carePlans[0]!.patientId === patientId &&
        carePlans[0]!.admissionId === admissionId &&
        carePlans[0]!.status === "active" &&
        carePlans[0]!.activeVersionId === carePlanVersions[0]?.id &&
        carePlanVersions.length === 1 &&
        carePlanVersions[0]!.id === carePlans[0]!.activeVersionId &&
        carePlanVersions[0]!.kind === "initial" &&
        carePlanVersions[0]!.status === "signed",
      m7SignerQuorum:
        carePlanSignatures.length === 2 &&
        new Set(carePlanSignatures.map((signature) => signature.membershipId)).size === 2 &&
        carePlanSignatures.every(
          (signature) =>
            signature.invalidatedAt === null && signature.signatureMethod === "passkey",
        ) &&
        carePlanSignatures.some((signature) => signature.signerRole === "rn_case_manager") &&
        carePlanSignatures.some((signature) => signature.signerRole === "hospice_physician"),
      m7TerminalDiagnosis:
        m7Diagnoses.sequence.length === 1 &&
        m7Diagnoses.sequence[0]!.code === FIXTURE_DIAGNOSIS_ICD10 &&
        m7Diagnoses.sequence[0]!.relationship === "terminal",
      operationalNoeBoundState:
        operationalNoeRows.length === 1 &&
        [
          "DRAFT",
          "READY",
          "SUBMITTED",
          "ACK_PENDING",
          "ACK_ACCEPTED",
          "ACK_REJECTED",
          "CANCELLED",
        ].includes(operationalNoeRows[0]!.state),
    };
    const missingChecks = Object.entries(clinicalChecks)
      .filter(([, passed]) => !passed)
      .map(([name]) => name);
    if (missingChecks.length > 0) {
      fail(
        `restricted owner-module read-back failed checks: ${missingChecks.join(", ")}; ` +
          JSON.stringify({
            signedElection: {
              count: electionStatements.length,
              status: electionStatements[0]?.status ?? null,
              patientSigner: electionStatements[0]?.signerKind === "patient",
              renderedDocumentBound: typeof electionStatements[0]?.documentId === "string",
              electionPatientMatchesAdmission:
                electionStatements[0]?.patientId === admissionRows[0]?.patientId,
              electionPeriodMatchesAdmission:
                electionStatements[0]?.electionPeriodId === periods[0]?.id,
              providerMatches: electionStatements[0]?.electedProviderEntityId === provider.id,
              attendingSet: typeof electionStatements[0]?.electedAttendingPhysicianId === "string",
              attendingMatchesHospicePhysician:
                electionStatements[0]?.electedAttendingPhysicianId ===
                admissionRows[0]?.hospicePhysicianId,
              diagnosisMatches: electionStatements[0]?.diagnosis === FIXTURE_DIAGNOSIS_ICD10,
            },
            operationalNoe: {
              count: operationalNoeRows.length,
              patientMatchesAdmission:
                operationalNoeRows[0]?.patientId === admissionRows[0]?.patientId,
              providerMatches: operationalNoeRows[0]?.providerEntityId === provider.id,
              electionPeriodMatches: operationalNoeRows[0]?.electionPeriodId === periods[0]?.id,
              m6AuthoritativeSource: m6NoeSourceRead,
            },
            electionAddendum: {
              electionEffectiveDate: electionAddendumSnapshot?.electionEffectiveDate ?? null,
              versionCount: electionAddendumSnapshot?.versionCount ?? 0,
              anySigned: electionAddendumSnapshot?.anySigned ?? false,
              anyFurnished: electionAddendumSnapshot?.anyFurnished ?? false,
              actualRule: electionAddendumRuleResult
                ? {
                    passed: electionAddendumRuleResult.passed,
                    severity: electionAddendumRuleResult.severity,
                    message: electionAddendumRuleResult.message,
                  }
                : null,
              missingEvidenceRule: missingAddendumRuleResult
                ? {
                    passed: missingAddendumRuleResult.passed,
                    severity: missingAddendumRuleResult.severity,
                    expectedSeverity: missingAddendumExpectedSeverity,
                  }
                : null,
            },
          }),
      );
    }
    console.log(
      JSON.stringify(
        {
          status: "partial",
          referenceDate: fixtureReferenceDate,
          databaseRole: "chartwarden_app / NOBYPASSRLS",
          provider: "visible in organization scope; fictional reserved CCN SYN001",
          patient: "M5 generated identity and exact synthetic-MBI matching verified",
          patientAddress: "fictional Oregon home address verified",
          primaryCoverage: "synthetic Medicare FFS coverage verified",
          m6Referral: referralRows[0]!.state,
          admissions: admissionRows.length,
          admissionState: admissionRows[0]!.state,
          firstBenefitPeriod: {
            sequenceNumber: Number(periods[0]!.sequenceNumber),
            kind: periods[0]!.periodKind,
            status: periods[0]!.status,
            source: periods[0]!.benefitPeriodSource,
            effectiveAt: periods[0]!.effectiveAt,
          },
          syntheticM40Assessment: {
            serviceDates: [fixtureReferenceDate, licenseServiceTo],
            isolatedTestContext: licenseAssessment,
            productionContextRefusesSynthetic: productionLicenseAssessment?.valid === false,
            outOfDateAssessmentRefuses: expiredLicenseAssessment?.valid === false,
            applicationRuntimeGateAllowsFixture: syntheticM40ApplicationGate,
          },
          m23Terminology: {
            diagnosisCodeCount: m7Diagnoses.sequence.length,
            diagnosisCodeMatchesFixture: m7Diagnoses.sequence[0]?.code === FIXTURE_DIAGNOSIS_ICD10,
            diagnosisIsBillableForServiceDate:
              m23Terminology.icd10Billable[FIXTURE_DIAGNOSIS_ICD10] === true,
          },
          m23BillingInputs: {
            effectiveRateTable: `packaged ${m23NationalReference.fiscalYearLabel} CMS national reference; all rate and labor-share values match M23's warning-free effective table`,
            isolatedWageIndex: `fixed local synthetic factor ${isolatedWageIndex!.factorDecimal}; ordinary M23 reader refusal verified`,
            ordinaryReaderRefusedSyntheticWageIndex: ordinaryWageIndex === null,
            actualM23RhcCalculation: {
              serviceDays: m23RhcPricing.rhcDays1to60,
              levelOfCare: "routine_home_care",
              tier: "days_1_60",
              perDiemCents: m23RhcPricing.segments[0]!.ratePerDiemCents,
              totalCents: m23RhcPricing.totalCents,
              wageIndexFactor: m23RhcPricing.wageIndexFactorApplied,
              calculator: "@chartwarden/billing calculatePerDiemClass",
            },
            effectiveSequestrationPolicy: {
              percentage: m23SequestrationCalculation.percentApplied,
              effectiveFrom: m23SequestrationPolicy.effectiveFrom,
              effectiveTo: m23SequestrationPolicy.effectiveTo,
              grossCents: m23RhcPricing.totalCents,
              reductionCents: m23SequestrationCalculation.reductionCents,
              netCents: m23SequestrationCalculation.netCents,
              calculator: "@chartwarden/billing applySequestrationPolicy",
            },
          },
          clinicalEvidence: {
            noticeOfRights: "recorded through M6 witnessed route for fictional patient",
            election:
              "signed through M6; signer is the fictional patient; intake actor is the audit witness",
            electedAttendingPhysician:
              electionStatements[0]?.electedAttendingPhysicianId ===
              admissionRows[0]?.hospicePhysicianId,
            electionAddendum:
              "furnished and beneficiary acknowledgement recorded through M6; the actual M23 rule passes, and its missing-evidence blocking case is exercised",
            cti: "signed by the authenticated fictional hospice medical director through M6",
            activeRhc: levelOfCare[0]!.levelOfCare,
            primaryRnAssignment: "authorized M5 assignment route read back under chartwarden_app",
            m7CarePlan:
              "active initial version with separate authenticated RN and hospice physician memberships signed using fresh passkey step-up",
          },
          noe: {
            operationalHistory: operationalNoeRows[0]!.state,
            acknowledgmentRecorded: operationalNoeRows[0]!.state === "ACK_ACCEPTED",
            m6AuthoritativeSource: m6NoeSourceRead,
            validationDate: noeValidationDate,
            admissionDay: noeAdmissionDay,
            frozenM23Rule: noeRuleResult?.annotations?.skipReason
              ? `not applicable (${noeRuleResult.annotations.skipReason})`
              : noeRuleResult?.passed
                ? "passed"
                : `${noeRuleResult?.severity ?? "unknown"} finding`,
            acceptedMacEvidence: false,
            syntheticNoeProviderCanReplaceThisHistory: false,
          },
          m23ElectionAddendum: {
            signedVersionPresent: electionAddendumSnapshot?.anySigned === true,
            ruleForFixtureServicePeriod: electionAddendumRuleResult?.passed ? "passed" : "blocked",
            missingEvidenceNegativeCase: missingAddendumRuleResult?.severity ?? "not_evaluated",
          },
          claims: Number(counts.rows[0]?.claims ?? 0),
          submissions: {
            institutional837i: Number(counts.rows[0]?.institutionalSubmissions ?? 0),
            operationalNoe: Number(counts.rows[0]?.noeSubmissions ?? 0),
          },
          crossTenantPatientRows: crossTenant.length,
          dispatchEnabled: false,
          notQualified: [
            "This domain-only verifier does not assert M23 READY; the authenticated qualify-noe-claim workflow owns that evidence.",
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    await app.close();
    await platform.close();
    await admin.end().catch(() => undefined);
  }
}

const outboxPublisher = buildTxOutboxPublisher(
  buildBootOutboxCatalog([M5_OUTBOX_EVENTS, M6_OUTBOX_EVENTS]),
);
const command = process.argv[2];
if (command === "seed-domain") {
  await seedDomain();
} else if (command === "verify-domain") {
  await verifyDomain();
} else {
  fail("expected seed-domain or verify-domain");
}
