import { randomUUID } from "node:crypto";
import { INTAKE_DEFAULT_GRANTS } from "@chartwarden/auth";
import { createDbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Client } from "pg";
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
import { M6_OUTBOX_EVENTS } from "../../apps/backend/src/modules/06-admission/events-by-m6";
import { buildKeyProvider } from "../../apps/backend/src/modules/34-saas-tenant-platform/seam-registration";

const DATABASE_NAME = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME;
const ORG_SLUG = "juniper-valley-hospice-uat";
const FIXTURE_PROVIDER_CCN = "SYN001";
const FIXTURE_PROVIDER_NPI = "1234567893";
const FIXTURE_PAYER_ID = "SYN001";
const FIXTURE_PROVIDER_NAME = "Juniper Valley Hospice UAT — Fictional Provider";
const FIXTURE_LOCATION_NAME = "Juniper Valley UAT Home";
const FIXTURE_ADDRESS = {
  line1: "123 Test St",
  city: "Fictional City",
  state: "OR",
  postalCode: "00000",
} as const;
const SYNTHETIC_MBI = "1EG4TE5MK73";
const FIXTURE_INTAKE_EMAIL = "intake.uat@chartwarden.local";
const FIXTURE_INTAKE_NAME = "Riley UAT Intake";
const FIXTURE_INTAKE_USERNAME = "billing-uat-intake";
const FIXTURE_INTAKE_ROLE = "intake_supervisor";
const FIXTURE_REFERRAL_PERMISSIONS = [
  "referral.create",
  "referral.read",
  "referral.triage",
  "referral.accept",
] as const;
const FIXTURE_DIAGNOSIS_ICD10 = "C34.90";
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
  if (provider.legalName !== FIXTURE_PROVIDER_NAME || provider.npi !== FIXTURE_PROVIDER_NPI)
    fail("reserved synthetic provider identity conflicts with existing data; refusing overwrite");
  if (provider.status !== "active" || !provider.billingAddress) {
    if (provider.status !== "created" && provider.status !== "active")
      fail("synthetic provider is suspended or closed; refusing reactivation");
    const updated = await updateProviderEntityForOrg(writeDeps, organizationId, provider.id, {
      ...(provider.status === "created" ? { status: "active" } : {}),
      ...(!provider.billingAddress ? { billingAddress: FIXTURE_ADDRESS } : {}),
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
  const expectedName = "Fictional Medicare payer — local UAT only";
  if (rows.rowCount === 1) {
    const row = rows.rows[0]!;
    if (row.kind !== "medicare" || row.name !== expectedName || row.status !== "active")
      fail("reserved synthetic payer identity conflicts with existing data; refusing overwrite");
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
  if (
    permissionRows.rows.map((row) => row.permission_key).join("\n") !==
    expectedPermissionKeys.join("\n")
  ) {
    fail("the fictional intake role has unexpected permissions; refusing to widen or reuse it");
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
  return userId;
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
    const patientService = createDbPatientRouteService(app.db, {
      publish: (tx, emission) =>
        outboxPublisher.publish(tx as never, { ...emission, callerModule: "m5" }),
    });
    const addresses = await patientService.listAddresses(identity.organizationId, patientId);
    if (
      !addresses?.some(
        (address) =>
          address.line1 === FIXTURE_ADDRESS.line1 &&
          address.city === FIXTURE_ADDRESS.city &&
          address.state === FIXTURE_ADDRESS.state &&
          address.postalCode === FIXTURE_ADDRESS.postalCode,
      )
    ) {
      if ((addresses ?? []).some((address) => address.isPrimary && address.effectiveTo === null))
        fail("an unrelated active primary patient address exists; refusing to replace it");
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
      admission.state !== "pending"
    ) {
      fail(
        "M6 admission conversion did not produce the expected pending admission linked to the exact referral and patient",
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
    if (!admission.providerEntityId || !admission.locationId) {
      await m6.updateAdmission(
        identity.organizationId,
        admission.id,
        {
          admissionAt: admission.admissionAt ?? `${referenceDate}T12:00:00.000Z`,
          providerEntityId,
          locationId,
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
    if (
      !admission ||
      admission.providerEntityId !== providerEntityId ||
      admission.locationId !== locationId ||
      periodSummaries?.length !== 1 ||
      periods.length !== 1 ||
      Number(periods[0]?.sequenceNumber) !== 1 ||
      periods[0]?.periodKind !== "ninety_day" ||
      periods[0]?.benefitPeriodSource !== "staff_entered_unverified" ||
      periods[0]?.status !== "pending" ||
      periods[0]?.effectiveAt !== null
    ) {
      fail(
        "M6 admission or initial benefit-period read-back does not match the supported fixture context",
      );
    }

    console.log(
      JSON.stringify(
        {
          status: "partial",
          fixture:
            "fictional Medicare hospice referral, patient, and pending admission prerequisites",
          providerEntityCount: 1,
          locationCount: 1,
          patientCountForSyntheticMbiMatch: 1,
          primaryCoverageCount: 1,
          referralCount: 1,
          referralState: referral.state,
          intakeActorRole: "provider-scoped intake_supervisor; no clinician signer role",
          admissionCount: 1,
          admissionState: admission.state,
          firstBenefitPeriodCount: periods.length,
          firstBenefitPeriodSequence: Number(periods[0]!.sequenceNumber),
          referenceDate,
          claimCount: 0,
          submissionCount: 0,
          incomplete: [
            "A legitimate fictional canonical clinician identity and authenticated clinical signing actors are not provisioned by this fixture; admission remains pending with no CTI or election signature.",
            "Date-bounded synthetic license assessment depends on unmerged PR #1406 and its restricted M40 fixture capability.",
            "Timed NOE evidence depends on the isolated test contract in unmerged PR #1407; no operational ACK_ACCEPTED was written.",
            "Official provider enrollment, clearinghouse route, official wage index, and account configuration remain for UAT1F or operator/vendor evidence.",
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
    const periods = admissionRows[0]
      ? await withOrgContext(
          app.db,
          { organizationId: identity.organizationId, userId: identity.billingUserId },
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
              .where(eq(schema.electionPeriods.admissionId, admissionRows[0]!.id)),
        )
      : [];
    const counts = await admin.query<{
      claims: number;
      submissions: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM claim WHERE organization_id=$1) AS claims,
         (SELECT count(*)::int FROM claim_submission WHERE organization_id=$1) AS submissions`,
      [identity.organizationId],
    );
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
    if (
      !patient ||
      !addresses?.some(
        (row) =>
          row.line1 === FIXTURE_ADDRESS.line1 &&
          row.city === FIXTURE_ADDRESS.city &&
          row.state === FIXTURE_ADDRESS.state &&
          row.postalCode === FIXTURE_ADDRESS.postalCode,
      ) ||
      !payers?.some(
        (row) =>
          row.payerId === payerRows[0]!.id &&
          row.rank === 1 &&
          row.coverageKind === "medicare_ffs" &&
          row.subscriberId === SYNTHETIC_MBI &&
          row.effectiveFrom === validatedReferenceDate() &&
          row.effectiveTo === null,
      )
    )
      fail("patient address or primary coverage read-back is incomplete");
    if (
      referralRows[0]!.state !== "converted" ||
      referralRows[0]!.patientId !== patientId ||
      referralRows[0]!.diagnosis !== FIXTURE_DIAGNOSIS_ICD10 ||
      admissionRows.length !== 1 ||
      admissionRows[0]!.id !== referralRows[0]!.convertedAdmissionId ||
      admissionRows[0]!.patientId !== patientId ||
      admissionRows[0]!.providerEntityId !== provider.id ||
      admissionRows[0]!.state !== "pending" ||
      periods.length !== 1 ||
      Number(periods[0]!.sequenceNumber) !== 1 ||
      periods[0]!.periodKind !== "ninety_day" ||
      periods[0]!.benefitPeriodSource !== "staff_entered_unverified" ||
      periods[0]!.status !== "pending" ||
      periods[0]!.effectiveAt !== null ||
      admissionRows[0]!.admissionAt?.toISOString().slice(0, 10) !== validatedReferenceDate()
    ) {
      fail(
        "restricted M6 read-back cannot verify the exact pending admission and first benefit period",
      );
    }
    console.log(
      JSON.stringify(
        {
          status: "partial",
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
          claims: Number(counts.rows[0]?.claims ?? 0),
          submissions: Number(counts.rows[0]?.submissions ?? 0),
          crossTenantPatientRows: crossTenant.length,
          dispatchEnabled: false,
          notQualified: [
            "No signed election or CTI, active RHC period, or M7 care plan exists because this branch has no approved fictional MDM canonical physician setup or authenticated clinical signer fixture.",
            "No M40 synthetic license evidence or synthetic NOE was created; PRs #1406 and #1407 are open and not merged.",
            "No claim or submission was created. This command does not claim M23 READY or vendor readiness.",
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
