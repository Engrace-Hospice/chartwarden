/**
 * M34 onboarding wizard v2 - LIVE Postgres, on the REAL runtime roles.
 *
 * The tenant surface runs as the NOBYPASSRLS `chartwarden_app` (a superuser connection would make every cross-tenant and
 * every "the tenant cannot write this" assertion vacuous); the platform surface runs on the BYPASSRLS
 * `chartwarden_platform_login` built by `scripts/db/provision-runtime-roles.ts` itself (executed here), so a missing
 * production grant fails in this suite, not in prod. It proves what the unit tests cannot:
 *   - migration 1327 seeds the ops wizard order, retires the dropped steps and backfills the tenant already mid-onboarding;
 *   - the strict sequence is refused server-side for both roles, and nothing changes;
 *   - an attestation is stored on the task with its evidence and attester, and the row audit records it;
 *   - the `auto`/`either` steps settle through the REAL fact readers (BAA register, MAC credential, org admin, officer);
 *   - the two-party go-live: attest -> approve -> active; approve without an attestation, and with a failing guard, are
 *     refused; revoke works; the sweep never activates; retired steps do not hold activation back;
 *   - the tenant role can neither approve (no UPDATE, a pending-only INSERT policy) nor write tenant_account.status.
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://... bun run test:m34:onboarding-wizard:live   (SUPERUSER url, THROWAWAY database)
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  createInMemoryEffectivePermissionStore,
  registerEffectivePermissionResolver,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import { createDbClient } from "@chartwarden/db";
import type { AlertEmitter } from "@chartwarden/messaging";
import { OnboardingRepository } from "@chartwarden/saas-tenant-platform";
import {
  registerPlatformJob,
  runWithRequestContext,
  withPlatformContext,
} from "@chartwarden/tenancy";
import { ChartWardenError, type ResolvedActor, STEP_UP_POLICY } from "@chartwarden/types";
import { sql } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createComplianceOfficerRoleBinder,
  createComplianceOfficerRoleUnbinder,
} from "../src/bootstrap/bind-compliance-officer-role";
import { buildServer, createSessionAuthenticate } from "../src/bootstrap/index";
import { createOrganizationStageReader } from "../src/bootstrap/onboarding-org-gate";
import { buildDrizzleOrgProfilePort } from "../src/bootstrap/org-profile";
import {
  buildOrgAdminCountReader,
  buildOrgSeedFactsReader,
} from "../src/bootstrap/org-spine-facts";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import { guardGoLiveOnBillingWrite, m34PlatformBypassAuditor } from "../src/index";
import { buildClearinghouseAuditPort } from "../src/m23-clearinghouse-audit";
import {
  createContextActorResolver,
  createInMemoryAuditExecutor,
  createInMemoryCollaboratorLinkStore,
  createInMemoryInvitationStore,
  createInMemoryMembershipRepository,
  createInMemorySessionWriter,
  createInMemoryUserDirectory,
  createOrgDataWriteScope,
  createOrganizationActivator,
  createOrganizationStatusReader,
  registerIdentityRoutes,
} from "../src/modules/02-identity";
import {
  isTenantBaaDocumentFiled,
  tenantBaaDocumentUploader,
} from "../src/modules/22-documents/onboarding-baa-document-port";
import {
  buildDrizzleOrgMacCredentialReader,
  buildMacFeedConfiguredReader,
} from "../src/modules/23-billing-medicare/jobs/mac-jurisdictions";
import { buildMacSecretCipherFromEnv } from "../src/modules/23-billing-medicare/routes/secret-cipher";
import { buildDrizzleM23WriteService } from "../src/modules/23-billing-medicare/routes/write-service-drizzle";
import { buildClearinghouseSecretCipher } from "../src/modules/23-billing-medicare/tenant-clearinghouse/secret-cipher";
import { createTenantClearinghouseService } from "../src/modules/23-billing-medicare/tenant-clearinghouse/service";
import { buildDrizzleTenantClearinghouseRouteService } from "../src/modules/23-billing-medicare/tenant-clearinghouse/tenant-service";
import { M34_OUTBOX_EVENTS } from "../src/modules/34-saas-tenant-platform/events-by-m34";
import {
  createOnboardingAdvancer,
  listPendingOrganizationActivations,
  recordOrganizationActivationReconciled,
  runOrganizationActivationReconcile,
} from "../src/modules/34-saas-tenant-platform/jobs/platform-sweeps-worker";
import {
  assertApproverDidNotWriteBaa,
  evaluateGoLiveGuards,
} from "../src/modules/34-saas-tenant-platform/onboarding/go-live";
import { voidPendingGoLiveForDataChange } from "../src/modules/34-saas-tenant-platform/onboarding/go-live-void";
import {
  GO_LIVE_DATA_CHANGED_REVOKE_REASON,
  type PlatformActor,
  type TenantActor,
} from "../src/modules/34-saas-tenant-platform/onboarding/model";
import { createOnboardingTenantReader } from "../src/modules/34-saas-tenant-platform/onboarding/onboarding-tenant-reader";
import {
  type OnboardingWizardDeps,
  createOnboardingWizard,
} from "../src/modules/34-saas-tenant-platform/onboarding/wizard-service";
import { createDrizzleWizardRunner } from "../src/modules/34-saas-tenant-platform/onboarding/wizard-store-drizzle";
import {
  type DrizzleTenantPlatformDeps,
  createDrizzleTenantPlatformBackend,
} from "../src/modules/34-saas-tenant-platform/routes/platform/service-drizzle";
import { lockTenantOnboardingShared } from "../src/modules/34-saas-tenant-platform/routes/platform/tenant-onboarding-lock";
import { LIVE_DROP_ROLES, appRoleConnectionString } from "./_live-app-role";
import { liveNoteClosureGate } from "./_live-note-closure-gate";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const JOB_ID = "m34-onboarding-wizard-live-test";
const PLATFORM_PASSWORD = "platform-live-password-1234";

const ORG_A = "11111111-1111-4111-8111-111111117701";
const ORG_B = "22222222-2222-4222-8222-222222227702";
const ORG_L = "33333333-3333-4333-8333-333333337703"; // the tenant already mid-onboarding when 1327 lands
const T_A = "44444444-4444-4444-8444-444444447701";
const T_B = "55555555-5555-4555-8555-555555557702";
const T_L = "66666666-6666-4666-8666-666666667703";
const OPS_USER = "a0000000-0000-4000-8000-000000007701";
const OPS_MEMBERSHIP = "b0000000-0000-4000-8000-000000007701";

const OPS: PlatformActor = { kind: "platform", userId: OPS_USER, membershipId: OPS_MEMBERSHIP };
/** What an operator's catalog write carries beyond the step: why, and which membership (the audit row names both). */
const TEMPLATE_REASON = "Add a staff training step, ticket CHG-6001";
const TEMPLATE_WRITE = { reason: TEMPLATE_REASON, operatorMembershipId: OPS_MEMBERSHIP };

const EXPECTED_ORDER = [
  "account_created",
  "plan_contract",
  "baa_executed",
  "provisioning_complete",
  "ccn_registered",
  "locations_seeded",
  "clearinghouse_selected",
  "mac_configured",
  "payer_enrollment",
  "dosespot_kickoff_initiated",
  "first_admin_invited",
  "compliance_officer_assigned",
  "sample_data_loaded",
  "go_live_checklist_complete",
];
const LEGACY_KEYS = [
  "account_created",
  "org_seeded",
  "ccn_registered",
  "mac_configured",
  "dosespot_kickoff_initiated",
  "xero_connected",
  "payroll_connected",
  "locations_seeded",
  "first_admin_invited",
  "sample_data_loaded",
  "go_live_checklist_complete",
];

describe.skipIf(!DB_URL)("M34 onboarding wizard v2, LIVE Postgres on the real roles", () => {
  let admin: Client;
  let platform: ReturnType<typeof createDbClient>;
  let app: ReturnType<typeof createDbClient>;
  let appUrl = "";
  const alertCalls: string[] = [];
  const users: Record<string, string> = {};
  const memberships: Record<string, string> = {};

  const urlAs = (role: string, password: string): string => {
    const u = new URL(DB_URL as string);
    u.username = role;
    u.password = password;
    return u.toString();
  };
  const sqlFiles = () =>
    readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort();
  const apply = async (files: string[]) => {
    for (const f of files) await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
  };

  async function person(org: string, label: string, roleKeys: string[]): Promise<TenantActor> {
    const userId = (
      await admin.query(`INSERT INTO "user" (email) VALUES ($1) RETURNING id`, [
        `${label}@wizard.test`,
      ])
    ).rows[0].id as string;
    const membershipId = (
      await admin.query(
        `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
        [userId, org],
      )
    ).rows[0].id as string;
    for (const key of roleKeys) {
      const role = await admin.query(
        `INSERT INTO role (organization_id, key, name, category) VALUES ($1,$2,$2,'admin_executive')
         ON CONFLICT (organization_id, key) DO UPDATE SET name = excluded.name RETURNING id`,
        [org, key],
      );
      await admin.query(
        "INSERT INTO membership_role (organization_id, membership_id, role_id) VALUES ($1,$2,$3)",
        [org, membershipId, role.rows[0].id],
      );
    }
    users[label] = userId;
    memberships[label] = membershipId;
    return { kind: "tenant", userId, membershipId, roles: roleKeys };
  }

  let adminA: TenantActor;
  let officerA: TenantActor;
  let strangerB: TenantActor;
  let adminL: TenantActor;
  let officerL: TenantActor;

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of LIVE_DROP_ROLES) {
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
    }
    const files = sqlFiles();
    const before = files.filter((f) => f < "1327");
    // A tenant already in onboarding when the wizard v2 migration lands: the OLD eleven-step catalog, some steps done.
    await apply(before);
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'wiz-l','Legacy Hospice LLC','Legacy Hospice')",
      [ORG_L],
    );
    await admin.query(
      "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding','Legacy Hospice LLC','b@l.test','p@l.test')",
      [T_L, ORG_L],
    );
    for (const key of LEGACY_KEYS) {
      const status = ["account_created", "org_seeded", "ccn_registered"].includes(key)
        ? "done"
        : "pending";
      await admin.query(
        "INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status) VALUES ($1,$2,$3,$4)",
        [ORG_L, T_L, key, status],
      );
    }
    // A tenant org_admin role materialized BEFORE the onboarding.manage_own key existed (review fix: 1329 must backfill it).
    await admin.query(
      "INSERT INTO role (organization_id, key, name, category) VALUES ($1,'org_admin','org_admin','admin_executive')",
      [ORG_L],
    );
    await apply(files.filter((f) => f >= "1327"));

    const provisioned = spawnSync("bun", ["run", "scripts/db/provision-runtime-roles.ts"], {
      cwd: join(__dirname, "../../.."),
      env: {
        ...process.env,
        PROVISION_DATABASE_URL: DB_URL,
        CHARTWARDEN_PLATFORM_PASSWORD: PLATFORM_PASSWORD,
      },
      encoding: "utf8",
    });
    expect(provisioned.status, provisioned.stderr).toBe(0);

    for (const [org, slug] of [
      [ORG_A, "wiz-a"],
      [ORG_B, "wiz-b"],
    ] as const) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$3,$3)",
        [org, slug, slug],
      );
    }
    for (const [tenant, org, name] of [
      [T_A, ORG_A, "Alpha Hospice"],
      [T_B, ORG_B, "Beta Hospice"],
    ] as const) {
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
        [tenant, org, name],
      );
      // Provisioning materializes one task per ACTIVE template.
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key)
         SELECT $1, $2, key FROM onboarding_task_template WHERE retired_at IS NULL`,
        [org, tenant],
      );
    }
    // The platform operator is a real user: platform writes run with app.user_id = the operator, and the row-audit
    // trigger writes it to audit_event.actor_user_id (a foreign key to user).
    await admin.query(`INSERT INTO "user" (id, email) VALUES ($1, 'ops@wizard.test')`, [OPS_USER]);
    adminA = await person(ORG_A, "admin-a", ["org_admin"]);
    officerA = await person(ORG_A, "officer-a", ["compliance_officer"]);
    strangerB = await person(ORG_B, "stranger-b", ["org_admin"]);
    adminL = await person(ORG_L, "admin-l", ["org_admin"]);
    officerL = await person(ORG_L, "officer-l", ["compliance_officer"]);

    platform = createDbClient({
      connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
    });
    registerPlatformJob(JOB_ID);
    appUrl = await appRoleConnectionString(admin, DB_URL as string);
    app = createDbClient({ connectionString: appUrl });
  }, 300_000);

  afterAll(async () => {
    await platform?.close();
    await app?.close();
    await admin?.end();
  });

  // ── assembly: every collaborator real, the alert emitter a spy ───────────────────────────────────────────
  const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M34_OUTBOX_EVENTS]));
  const outbox: DrizzleTenantPlatformDeps["outbox"] = {
    publish: (tx, input) => publisher.publish(tx, { ...input, callerModule: "m34" } as never),
  };
  const alerts: AlertEmitter = {
    async emit(_orgId, input) {
      alertCalls.push(input.eventType);
      return { alertId: `a-${alertCalls.length}`, resolvedRecipientCount: 0 };
    },
  };
  /** The facts as the composition root wires them: step 3 also needs the governing BAA's document to verify (M22's check). */
  const facts = () => ({
    orgSeed: buildOrgSeedFactsReader(app.db),
    orgAdminCount: buildOrgAdminCountReader(app.db),
    macFeedConfigured: buildMacFeedConfiguredReader(buildDrizzleOrgMacCredentialReader(app.db)),
    baaDocumentFiled: isTenantBaaDocumentFiled,
  });
  const advancer = (
    readers:
      | ReturnType<typeof facts>
      | Omit<ReturnType<typeof facts>, "baaDocumentFiled"> = facts(),
  ) => createOnboardingAdvancer({ db: app.db, outbox, alerts, facts: readers });
  const backend = (
    opts: Partial<Pick<DrizzleTenantPlatformDeps, "advanceOnboarding" | "warn">> = {},
  ) =>
    createDrizzleTenantPlatformBackend({
      ...opts,
      baaDocuments: { isFiled: isTenantBaaDocumentFiled },
      platformDb: platform.db,
      enqueue: { enqueue: async (q, k) => ({ jobId: `${q}-${k}` }) },
      legalHoldClear: async () => true,
      invitationDelivery: {
        acceptBaseUrl: "http://localhost/x",
        send: async () => undefined as never,
      },
      provisionJobs: {
        status: async () => undefined as never,
        retry: async () => undefined as never,
      },
      auditBypass: m34PlatformBypassAuditor,
      outbox,
      organizations: { ensure: async () => undefined as never },
      featureFlags: {
        list: async () => undefined as never,
        upsert: async () => undefined as never,
        setKillSwitch: async () => undefined as never,
      },
      lifecycleAlerts: alerts,
      supportSessionPorts: {
        now: () => new Date(),
        bind() {
          throw new Error("support-session ports are not bound in this suite");
        },
      },
      platformJobId: JOB_ID,
    });
  const wizard = (withAdvance = true, extra: Partial<OnboardingWizardDeps> = {}) =>
    createOnboardingWizard({
      // An explicit no-op unless a test passes the real activator: most live cases do not exercise the organization's opening.
      activateOrganization: async () => undefined,
      ...extra,
      runner: createDrizzleWizardRunner({
        db: app.db,
        platformDb: platform.db,
        auditBypass: m34PlatformBypassAuditor,
        platformJobId: JOB_ID,
        activation: backend().activateApprovedTenant,
        orgProfileFor: (tx) => buildDrizzleOrgProfilePort(tx),
        baaDocumentFiled: isTenantBaaDocumentFiled,
        baaDocumentUploader: tenantBaaDocumentUploader,
      }),
      orgProfile: buildDrizzleOrgProfilePort(app.db),
      ...(withAdvance
        ? {
            advance: async ({ tenantAccountId, organizationId }) => {
              await advancer()({ tenantAccountId, orgId: organizationId });
            },
          }
        : {}),
    });

  const taskId = async (tenant: string, key: string): Promise<string> =>
    (
      await admin.query(
        "SELECT id FROM onboarding_task WHERE tenant_account_id=$1 AND template_key=$2",
        [tenant, key],
      )
    ).rows[0].id;
  /** A document row in `org` (the signed BAA kind unless another is named), as the upload route would have filed it. */
  const fileDocument = async (
    org: string,
    kind = "tenant_baa",
    createdBy = "e5000000-0000-4000-8000-0000000000e5",
  ): Promise<string> =>
    (
      await admin.query(
        `INSERT INTO document (organization_id, retention_class, source_kind, aggregate_type, title, created_by_membership_id)
         VALUES ($1,'compliance','user_upload',$2::document_aggregate_type,'Signed agreement',$3) RETURNING id`,
        [org, kind, createdBy],
      )
    ).rows[0].id;
  const statusOf = async (tenant: string, key: string): Promise<string> =>
    (
      await admin.query(
        "SELECT status FROM onboarding_task WHERE tenant_account_id=$1 AND template_key=$2",
        [tenant, key],
      )
    ).rows[0].status;
  const tenantStatus = async (tenant: string): Promise<string> =>
    (await admin.query("SELECT status FROM tenant_account WHERE id=$1", [tenant])).rows[0].status;
  const refusal = async (p: Promise<unknown>): Promise<ChartWardenError> => {
    try {
      await p;
    } catch (e) {
      expect(e).toBeInstanceOf(ChartWardenError);
      return e as ChartWardenError;
    }
    throw new Error("expected a typed refusal");
  };
  const evidence = (note: string) => ({
    evidenceNote: note,
    evidenceRef: "DOC-1",
    reason: "confirmed with the customer",
  });
  const attestPlatform = (
    tenant: string,
    slug: string,
    key: string,
    note = "checked and on file",
  ) => taskId(tenant, key).then((id) => wizard().attestPlatform(slug, id, OPS, evidence(note)));
  const attestTenant = (
    actor: TenantActor,
    org: string,
    tenant: string,
    key: string,
    note = "confirmed by the administrator",
  ) =>
    taskId(tenant, key).then((id) => wizard().attestTask(actor, org, id, { evidenceNote: note }));

  // ── migration 1327 ───────────────────────────────────────────────────────────────────────────────────────
  it("seeds the ops wizard order with owners and modes, and retires the three dropped steps", async () => {
    const active = await admin.query(
      "SELECT key, required_role, completion_mode, is_optional FROM onboarding_task_template WHERE retired_at IS NULL ORDER BY canonical_order",
    );
    expect(active.rows.map((r) => r.key)).toEqual(EXPECTED_ORDER);
    const byKey = Object.fromEntries(active.rows.map((r) => [r.key, r]));
    expect(byKey.baa_executed).toMatchObject({
      completion_mode: "auto",
      required_role: "platform_ops",
    });
    expect(byKey.mac_configured).toMatchObject({
      completion_mode: "either",
      required_role: "either",
    });
    expect(byKey.sample_data_loaded).toMatchObject({ is_optional: true });
    expect(byKey.go_live_checklist_complete).toMatchObject({ required_role: "compliance_officer" });
    const retired = await admin.query(
      "SELECT key FROM onboarding_task_template WHERE retired_at IS NOT NULL ORDER BY key",
    );
    expect(retired.rows.map((r) => r.key)).toEqual([
      "org_seeded",
      "payroll_connected",
      "xero_connected",
    ]);
  });

  it("keeps a tenant already mid-onboarding: its history stays, the new steps arrive pending, retired ones are hidden", async () => {
    const view = await wizard(false).getPlatform("wiz-l");
    expect(view.steps.map((s) => s.key)).toEqual(EXPECTED_ORDER);
    expect(view.steps.find((s) => s.key === "account_created")?.status).toBe("done");
    expect(view.steps.find((s) => s.key === "plan_contract")?.status).toBe("pending");
    const rows = await admin.query(
      "SELECT template_key FROM onboarding_task WHERE tenant_account_id=$1",
      [T_L],
    );
    expect(rows.rowCount).toBe(11 + 6); // the eleven it had + the six new steps; the retired rows are kept
    expect(
      view.steps.some((s) => ["xero_connected", "payroll_connected", "org_seeded"].includes(s.key)),
    ).toBe(false);
  });

  it("registers the five new permission keys", async () => {
    const { rows } = await admin.query(
      "SELECT key FROM permission WHERE key = ANY($1) ORDER BY key",
      [
        [
          "go_live.approve_platform",
          "go_live.attest",
          "onboarding.manage_own",
          "onboarding.manage_platform",
          "platform_tenant_baa.write_platform",
        ],
      ],
    );
    expect(rows).toHaveLength(5);
  });

  // ── the strict sequence, on both roles ──────────────────────────────────────────────────────────────────
  it("review fix (code M2): 1329 gives onboarding.manage_own to org_admin roles that existed before the key, and re-applying it is idempotent", async () => {
    const holders = async (org: string) =>
      (
        await admin.query(
          `SELECT count(*)::int AS n FROM role_permission rp JOIN role r ON r.id = rp.role_id
            WHERE rp.permission_key = 'onboarding.manage_own' AND r.key IN ('org_admin','administrator') AND r.organization_id = $1`,
          [org],
        )
      ).rows[0].n as number;
    // ORG_L's org_admin role was materialized BEFORE migration 1329; it holds the key because the migration backfilled it.
    expect(await holders(ORG_L)).toBe(1);
    await apply(sqlFiles().filter((f) => f.startsWith("1329_")));
    expect(await holders(ORG_L)).toBe(1); // ON CONFLICT DO NOTHING: no duplicate grant
    const duplicated = await admin.query(
      `SELECT role_id FROM role_permission WHERE permission_key = 'onboarding.manage_own' GROUP BY role_id HAVING count(*) > 1`,
    );
    expect(duplicated.rowCount).toBe(0);
  });

  it("migration 1461 revokes the dead onboarding.manage_own grant from tenant administrator roles only, and re-applying it is a no-op", async () => {
    // The state 1329 left: an `administrator` role holding the key beside the org_admin that holds it.
    await admin.query(
      `INSERT INTO role (organization_id, key, name, category) VALUES ($1,'administrator','administrator','admin_executive')
       ON CONFLICT (organization_id, key) DO NOTHING`,
      [ORG_L],
    );
    await apply(sqlFiles().filter((f) => f.startsWith("1329_")));
    const holdersOf = async (roleKey: string) =>
      (
        await admin.query(
          `SELECT count(*)::int AS n FROM role_permission rp JOIN role r ON r.id = rp.role_id
            WHERE rp.permission_key = 'onboarding.manage_own' AND r.key = $2 AND r.organization_id = $1`,
          [ORG_L, roleKey],
        )
      ).rows[0].n as number;
    expect(await holdersOf("administrator")).toBe(1);
    expect(await holdersOf("org_admin")).toBe(1);
    for (const _again of [1, 2]) {
      await apply(sqlFiles().filter((f) => f.startsWith("1461_")));
      expect(await holdersOf("administrator")).toBe(0); // the dead grant is gone
      expect(await holdersOf("org_admin")).toBe(1); // the key the predicate admits is untouched
    }
  });

  it("refuses an out-of-order step on the platform and the tenant roles, and changes nothing", async () => {
    const ccn = await taskId(T_A, "ccn_registered");
    const platformRefusal = await refusal(
      wizard().attestPlatform("wiz-a", ccn, OPS, evidence("too early to attest")),
    );
    expect(platformRefusal).toMatchObject({
      code: "ONBOARDING_STEP_OUT_OF_ORDER",
      statusCode: 409,
    });
    expect(platformRefusal.details?.[0]?.code).toBe("account_created");
    expect((await refusal(wizard().startTask(adminA, ORG_A, ccn))).code).toBe(
      "ONBOARDING_STEP_OUT_OF_ORDER",
    );
    expect(await statusOf(T_A, "ccn_registered")).toBe("pending");
  });

  it("refuses a tenant org_admin the platform-owned step, and a foreign tenant's task id, with no write", async () => {
    const first = await taskId(T_A, "account_created");
    expect(
      (
        await refusal(
          wizard().attestTask(adminA, ORG_A, first, { evidenceNote: "not mine to attest" }),
        )
      ).code,
    ).toBe("ONBOARDING_STEP_OWNER_MISMATCH");
    // Beta's task id, addressed from Alpha, is a 404: RLS hides it from the tenant role, the slug scope from the platform.
    const foreign = await taskId(T_B, "account_created");
    expect(
      (
        await refusal(
          wizard().attestTask(adminA, ORG_A, foreign, { evidenceNote: "cross tenant attempt" }),
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await refusal(
          wizard().attestPlatform("wiz-a", foreign, OPS, evidence("cross tenant attempt")),
        )
      ).statusCode,
    ).toBe(404);
    expect(await statusOf(T_B, "account_created")).toBe("pending");
    expect(await statusOf(T_A, "account_created")).toBe("pending");
  });

  // ── attestation stored and audited ──────────────────────────────────────────────────────────────────────
  it("stores an attestation with its evidence and attester on the task, and the row audit records it", async () => {
    const step = await attestPlatform(
      T_A,
      "wiz-a",
      "account_created",
      "legal name and time zone confirmed by phone",
    );
    expect(step).toMatchObject({
      status: "done",
      evidence: { note: "legal name and time zone confirmed by phone", ref: "DOC-1" },
      attestedBy: { membershipId: OPS_MEMBERSHIP, actorKind: "platform_ops" },
    });
    const row = (await admin.query("SELECT * FROM onboarding_task WHERE id=$1", [step.id])).rows[0];
    expect(row).toMatchObject({
      status: "done",
      evidence_note: "legal name and time zone confirmed by phone",
      evidence_ref: "DOC-1",
      attested_by_membership_id: OPS_MEMBERSHIP,
      attested_by_actor_kind: "platform_ops",
    });
    expect(row.attested_at).toBeInstanceOf(Date);
    expect(row.completion_evidence.attestation.reason).toBe("confirmed with the customer");
    const audit = await admin.query(
      `SELECT after FROM audit_event WHERE resource_kind='onboarding_task' AND resource_id=$1 AND event_type='onboarding_task.update' ORDER BY created_at DESC LIMIT 1`,
      [step.id],
    );
    expect(audit.rows[0].after).toMatchObject({
      evidence_note: "legal name and time zone confirmed by phone",
      attested_by_membership_id: OPS_MEMBERSHIP,
      status: "done",
    });
  });

  it("the database refuses an attestation that has no attester or evidence it cannot hold", async () => {
    const id = await taskId(T_B, "account_created");
    await expect(
      admin.query("UPDATE onboarding_task SET evidence_note='x' WHERE id=$1", [id]),
    ).rejects.toThrow(/onboarding_task_attestation_ck/);
    await expect(
      admin.query(
        "UPDATE onboarding_task SET evidence_note=$2, attested_by_membership_id=$3, attested_by_actor_kind='tenant', attested_at=now() WHERE id=$1",
        [id, " ".repeat(5), OPS_MEMBERSHIP],
      ),
    ).rejects.toThrow(/onboarding_task_evidence_note_ck/);
  });

  // ── auto / either steps settle from real facts ──────────────────────────────────────────────────────────
  it("settles the BAA and provisioning steps from the real BAA register once the plan step is attested", async () => {
    await admin.query(
      `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
       VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
      [ORG_A, T_A, await fileDocument(ORG_A)],
    );
    await attestPlatform(T_A, "wiz-a", "plan_contract", "order form countersigned");
    // The wizard's post-change advance ran the sweep for this tenant: both auto steps settled in one pass.
    expect(await statusOf(T_A, "baa_executed")).toBe("done");
    expect(await statusOf(T_A, "provisioning_complete")).toBe("done");
    expect(await statusOf(T_A, "ccn_registered")).toBe("pending");
  });

  it("re-opening a step keeps later steps as they are and re-locks the unsettled ones (history is kept)", async () => {
    const step = await wizard().reopenPlatform(
      "wiz-a",
      await taskId(T_A, "plan_contract"),
      OPS,
      "wrong plan tier on the order form",
    );
    expect(step).toMatchObject({ status: "in_progress", evidence: null, attestedBy: null });
    expect(await statusOf(T_A, "baa_executed")).toBe("done"); // later steps untouched
    const ccn = await taskId(T_A, "ccn_registered");
    expect(
      (
        await refusal(
          wizard().attestTask(adminA, ORG_A, ccn, { evidenceNote: "provider entity verified" }),
        )
      ).code,
    ).toBe("ONBOARDING_STEP_OUT_OF_ORDER");
    const bag = (
      await admin.query("SELECT completion_evidence FROM onboarding_task WHERE id=$1", [step.id])
    ).rows[0].completion_evidence;
    expect(bag.reopened[0]).toMatchObject({
      reason: "wrong plan tier on the order form",
      previous: { evidenceNote: "order form countersigned" },
    });
    await attestPlatform(T_A, "wiz-a", "plan_contract", "corrected order form countersigned");
  });

  it("the tenant org_admin attests its own step on the app role; an `either` step waits silently for its fact", async () => {
    const done = await attestTenant(
      adminA,
      ORG_A,
      T_A,
      "ccn_registered",
      "provider entity and NPI verified against NPPES",
    );
    expect(done.attestedBy).toMatchObject({
      membershipId: adminA.membershipId,
      actorKind: "tenant",
    });
    // locations_seeded is `either` with a fact (a location) that does not exist yet: no block, no alert, still pending.
    await advancer()({ tenantAccountId: T_A, orgId: ORG_A });
    expect(await statusOf(T_A, "locations_seeded")).toBe("pending");
    const blocked = await admin.query(
      "SELECT 1 FROM outbox_event WHERE event_type='m34.tenant.onboarding_step_blocked' AND organization_id=$1",
      [ORG_A],
    );
    expect(blocked.rowCount).toBe(0);
    await attestPlatform(T_A, "wiz-a", "locations_seeded", "two locations created, one primary");
    await attestTenant(adminA, ORG_A, T_A, "clearinghouse_selected", "bills through Claim.MD");
  });

  it("settles the MAC step from a real submitter credential, and not before", async () => {
    await advancer()({ tenantAccountId: T_A, orgId: ORG_A });
    expect(await statusOf(T_A, "mac_configured")).toBe("pending");
    const providerEntityId = (
      await admin.query(
        `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
         VALUES ($1, '999704', 'Alpha Hospice', '1234567885', 'synthetic-ciphertext', '1231')
         RETURNING id`,
        [ORG_A],
      )
    ).rows[0].id as string;
    await admin.query(
      `INSERT INTO mac_submitter_credential
         (organization_id, provider_entity_id, mac_jurisdiction, submitter_id, trading_partner_id,
          client_id, client_secret_cipher, client_secret_dek_version, set_by_membership_id)
       VALUES ($1, $2, 'ngs_j6', 'SUB-ALPHA', 'TP-TEST', 'client-test', 'synthetic-ciphertext', 1, $3)`,
      [ORG_A, providerEntityId, memberships["admin-a"]],
    );
    await advancer()({ tenantAccountId: T_A, orgId: ORG_A });
    expect(await statusOf(T_A, "mac_configured")).toBe("done");
  });

  it("review fix (skip allowlist): the server refuses to skip the plan or the provider entity, and lets a listed step be skipped", async () => {
    const planBefore = await statusOf(T_A, "plan_contract");
    const ccnBefore = await statusOf(T_A, "ccn_registered");
    for (const key of ["plan_contract", "ccn_registered"]) {
      expect(
        await refusal(
          wizard().skipPlatform("wiz-a", await taskId(T_A, key), OPS, "does not apply here"),
        ),
      ).toMatchObject({ code: "ONBOARDING_STEP_NOT_SKIPPABLE", statusCode: 409 });
    }
    expect(await statusOf(T_A, "plan_contract")).toBe(planBefore);
    expect(await statusOf(T_A, "ccn_registered")).toBe(ccnBefore);
    const skipped = await wizard().skipPlatform(
      "wiz-a",
      await taskId(T_A, "payer_enrollment"),
      OPS,
      "enrollment handled by the tenant's billing company",
    );
    expect(skipped.status).toBe("skipped");
    const view = await wizard(false).getPlatform("wiz-a");
    const flags = Object.fromEntries(view.steps.map((st) => [st.key, st.skippable]));
    expect(flags).toMatchObject({
      plan_contract: false,
      ccn_registered: false,
      payer_enrollment: true,
      mac_configured: true,
    });
  });

  it("settles the first-admin and compliance-officer steps from the org's members; the officer must be an active member", async () => {
    await attestPlatform(
      T_A,
      "wiz-a",
      "dosespot_kickoff_initiated",
      "clinic registration submitted",
    );
    expect(await statusOf(T_A, "first_admin_invited")).toBe("done"); // an active org_admin exists
    expect(await statusOf(T_A, "compliance_officer_assigned")).toBe("pending");
    expect(
      (
        await refusal(
          wizard().setComplianceOfficer(adminA, ORG_A, memberships["stranger-b"] as string),
        )
      ).code,
    ).toBe("COMPLIANCE_OFFICER_NOT_A_MEMBER");
    await wizard().setComplianceOfficer(adminA, ORG_A, memberships["officer-a"] as string); // the tenant role's one-column UPDATE
    expect(
      (
        await admin.query(
          "SELECT compliance_officer_membership_id FROM tenant_account WHERE id=$1",
          [T_A],
        )
      ).rows[0].compliance_officer_membership_id,
    ).toBe(memberships["officer-a"]);
    expect(await statusOf(T_A, "compliance_officer_assigned")).toBe("done");
  });

  it("the org profile (time zone, display name) is validated and stored on the organization, by either surface", async () => {
    expect(
      (await refusal(wizard().setOrgProfile(adminA, ORG_A, { orgTimezone: "Mars/Olympus" }))).code,
    ).toBe("INVALID_ORG_TIMEZONE");
    expect(
      await wizard().setOrgProfilePlatform("wiz-a", OPS, {
        orgTimezone: "America/Chicago",
        displayName: "Alpha Hospice of Illinois",
      }),
    ).toEqual({
      orgTimezone: "America/Chicago",
      displayName: "Alpha Hospice of Illinois",
    });
    const org = (
      await admin.query("SELECT display_name, settings FROM organization WHERE id=$1", [ORG_A])
    ).rows[0];
    expect(org).toMatchObject({
      display_name: "Alpha Hospice of Illinois",
      settings: { org_timezone: "America/Chicago" },
    });
    expect(
      await wizard().setOrgProfile(adminA, ORG_A, { orgTimezone: "America/Denver" }),
    ).toMatchObject({ orgTimezone: "America/Denver" });
    expect((await wizard(false).getTenant(ORG_A)).orgProfile).toEqual({
      displayName: "Alpha Hospice of Illinois",
      orgTimezone: "America/Denver",
    });
  });

  // ── the tenant role is boxed in ─────────────────────────────────────────────────────────────────────────
  it("the tenant role cannot change the tenant's status, approve a go-live, or file anything but a pending one", async () => {
    const tenantClient = new Client({ connectionString: appUrl });
    await tenantClient.connect();
    try {
      await tenantClient.query("BEGIN");
      await tenantClient.query("SELECT set_config('app.org_id', $1, true)", [ORG_A]);
      await expect(
        tenantClient.query("UPDATE tenant_account SET status='active' WHERE id=$1", [T_A]),
      ).rejects.toThrow(/permission denied/);
      await tenantClient.query("ROLLBACK");
      await tenantClient.query("BEGIN");
      await tenantClient.query("SELECT set_config('app.org_id', $1, true)", [ORG_A]);
      await expect(
        tenantClient.query(
          `INSERT INTO tenant_go_live_attestation (organization_id, tenant_account_id, status, attested_by_membership_id, attested_by_user_id, approved_by_membership_id, approved_by_user_id, approved_at, approval_reason)
           VALUES ($1,$2,'approved',$3,$4,$5,$6,now(),'self approved by the tenant')`,
          [ORG_A, T_A, memberships["officer-a"], users["officer-a"], OPS_MEMBERSHIP, OPS_USER],
        ),
        // the INSERT grant is a column list (migration 1328): `status` and the approve columns are not insertable at all
      ).rejects.toThrow(/permission denied/);
      await tenantClient.query("ROLLBACK");
      // The tenant role may VOID its own pending attestation (how a data change revokes a stale one in the same
      // transaction) and nothing more: never approve, never rewrite who attested, never revoke in another user's name.
      await admin.query(
        `INSERT INTO tenant_go_live_attestation (organization_id, tenant_account_id, attested_by_membership_id, attested_by_user_id)
         VALUES ($1,$2,$3,$4)`,
        [ORG_A, T_A, memberships["officer-a"], users["officer-a"]],
      );
      const asTenant = async (
        sqlText: string,
        params: unknown[] = [],
        userId: string = users["officer-a"] as string,
      ) => {
        await tenantClient.query("BEGIN");
        try {
          await tenantClient.query("SELECT set_config('app.org_id', $1, true)", [ORG_A]);
          await tenantClient.query("SELECT set_config('app.user_id', $1, true)", [userId]);
          return await tenantClient.query(sqlText, params);
        } finally {
          await tenantClient.query("ROLLBACK");
        }
      };
      await expect(
        asTenant("UPDATE tenant_go_live_attestation SET status='approved'"),
      ).rejects.toThrow(/row-level security/);
      await expect(
        asTenant("UPDATE tenant_go_live_attestation SET attested_by_user_id = $1", [OPS_USER]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asTenant("UPDATE tenant_go_live_attestation SET approved_by_user_id = $1", [OPS_USER]),
      ).rejects.toThrow(/permission denied/);
      // revoking in someone else's name, or without a reason, is refused by the policy / the state CHECK
      await expect(
        asTenant(
          "UPDATE tenant_go_live_attestation SET status='revoked', revoked_by_user_id=$1, revoked_at=now(), revoke_reason='onboarding data changed after attestation'",
          [OPS_USER],
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        asTenant(
          "UPDATE tenant_go_live_attestation SET status='revoked', revoked_by_user_id=$1, revoked_at=now()",
          [users["officer-a"]],
        ),
      ).rejects.toThrow(/row-level security/);
      // a membership may be named only if it is the session user's own ACTIVE membership of THIS organisation
      for (const [label, membership] of [
        ["an operator's home-organisation membership", OPS_MEMBERSHIP],
        ["another user's membership of the same organisation", memberships["admin-a"]],
      ] as const) {
        await expect(
          asTenant(
            "UPDATE tenant_go_live_attestation SET status='revoked', revoked_by_user_id=$1, revoked_by_membership_id=$2, revoked_at=now(), revoke_reason='onboarding data changed after attestation'",
            [users["officer-a"], membership],
          ),
          label,
        ).rejects.toThrow(/row-level security/);
      }
      // a reason shorter than the table's own minimum is refused too (the policy and the CHECK agree)
      await expect(
        asTenant(
          "UPDATE tenant_go_live_attestation SET status='revoked', revoked_by_user_id=$1, revoked_at=now(), revoke_reason='x'",
          [users["officer-a"]],
        ),
      ).rejects.toThrow();
      // the one thing it may do: void it as itself, with a reason, optionally naming its own membership
      const voidedWithMembership = await asTenant(
        "UPDATE tenant_go_live_attestation SET status='revoked', revoked_by_user_id=$1, revoked_by_membership_id=$2, revoked_at=now(), revoke_reason='onboarding data changed after attestation' RETURNING status",
        [users["officer-a"], memberships["officer-a"]],
      );
      expect(voidedWithMembership.rowCount).toBe(1);
      const voided = await asTenant(
        "UPDATE tenant_go_live_attestation SET status='revoked', revoked_by_user_id=$1, revoked_at=now(), revoke_reason='onboarding data changed after attestation' RETURNING status",
        [users["officer-a"]],
      );
      expect(voided.rowCount).toBe(1);
      await admin.query("DELETE FROM tenant_go_live_attestation WHERE tenant_account_id=$1", [T_A]);
    } finally {
      await tenantClient.end();
    }
  });

  it("review fix L1: the tenant's INSERT grant is a column list, so an attestation cannot be back-dated and attested_at is the database's now()", async () => {
    const tenantClient = new Client({ connectionString: appUrl });
    await tenantClient.connect();
    const asTenant = async (sqlText: string, params: unknown[]) => {
      await tenantClient.query("BEGIN");
      try {
        await tenantClient.query("SELECT set_config('app.org_id', $1, true)", [ORG_A]);
        await tenantClient.query("SELECT set_config('app.user_id', $1, true)", [
          users["officer-a"],
        ]);
        return await tenantClient.query(sqlText, params);
      } finally {
        await tenantClient.query("ROLLBACK");
      }
    };
    try {
      await expect(
        asTenant(
          `INSERT INTO tenant_go_live_attestation (organization_id, tenant_account_id, attested_by_membership_id, attested_by_user_id, attested_at)
           VALUES ($1,$2,$3,$4, now() - interval '30 days')`,
          [ORG_A, T_A, memberships["officer-a"], users["officer-a"]],
        ),
      ).rejects.toThrow(/permission denied/);
      const ok = await asTenant(
        `INSERT INTO tenant_go_live_attestation (organization_id, tenant_account_id, attested_by_membership_id, attested_by_user_id, attestation_note)
         VALUES ($1,$2,$3,$4,'ready') RETURNING status, attested_at > now() - interval '1 minute' AS fresh`,
        [ORG_A, T_A, memberships["officer-a"], users["officer-a"]],
      );
      expect(ok.rows[0]).toMatchObject({ status: "pending", fresh: true });
    } finally {
      await tenantClient.end();
    }
  });

  // ── the two-party go-live ───────────────────────────────────────────────────────────────────────────────
  const readyGoLivePrerequisites = async () => {
    // Isolate approval-time BAA assertions from the earlier suite's independent MAC fixture; the route still loads and judges every
    // prerequisite from the real database and roles.
    await admin.query(
      `UPDATE onboarding_task SET status='done'
        WHERE tenant_account_id=$1 AND template_key NOT IN ('go_live_checklist_complete', 'sample_data_loaded')`,
      [T_A],
    );
    await admin.query("UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1", [
      T_A,
      officerA.membershipId,
    ]);
  };

  it("approve with no attestation is refused, the manual status path is closed, and the sweep never activates", async () => {
    await readyGoLivePrerequisites();
    expect((await wizard(false).getPlatform("wiz-a")).goLive.state).toBe("awaiting_attestation");
    expect(
      (await refusal(wizard().approveGoLive("wiz-a", OPS, "reviewed the evidence and the BAA")))
        .code,
    ).toBe("GO_LIVE_NOT_ATTESTED");
    const manual = await refusal(
      backend().service.transitionStatus("wiz-a", OPS_MEMBERSHIP, {
        toStatus: "active",
        transitionReason: "activating by hand",
      }),
    );
    expect(manual).toMatchObject({ code: "GO_LIVE_TWO_PARTY_REQUIRED", statusCode: 409 });
    await advancer()({ tenantAccountId: T_A, orgId: ORG_A });
    expect(await tenantStatus(T_A)).toBe("onboarding");
  });

  it("only the compliance officer attests; then approval re-checks the guards at approval time and lists what failed", async () => {
    await readyGoLivePrerequisites();
    expect((await refusal(wizard().attestGoLive(adminA, ORG_A, undefined))).code).toBe(
      "GO_LIVE_NOT_COMPLIANCE_OFFICER",
    );
    const attested = await wizard().attestGoLive(officerA, ORG_A, "all checks reviewed");
    expect(attested.goLive).toMatchObject({
      state: "awaiting_approval",
      attestation: { status: "pending", attestedByMembershipId: officerA.membershipId },
    });
    expect(await statusOf(T_A, "go_live_checklist_complete")).toBe("in_progress");

    // Term validity is distinct from the later 90-day go-live safety window. The actual wizard approval path refuses both a future
    // effective date and a term that ended yesterday, even though the synthetic executed record and its tenant-owned document link exist.
    await admin.query(
      "UPDATE platform_tenant_baa_record SET effective_on=(now() + interval '1 day')::date WHERE tenant_account_id=$1",
      [T_A],
    );
    const futureEffective = await refusal(
      wizard().approveGoLive("wiz-a", OPS, "reviewed the evidence and the BAA"),
    );
    expect(futureEffective.details?.map((d) => d.code)).toEqual([
      "baaExecuted",
      "baaExpiryClearsNinetyDays",
    ]);

    await admin.query(
      "UPDATE platform_tenant_baa_record SET effective_on=(now() - interval '30 days')::date, expires_on=(now() - interval '1 day')::date WHERE tenant_account_id=$1",
      [T_A],
    );
    const ended = await refusal(
      wizard().approveGoLive("wiz-a", OPS, "reviewed the evidence and the BAA"),
    );
    expect(ended.details?.map((d) => d.code)).toEqual(["baaExecuted", "baaExpiryClearsNinetyDays"]);

    await admin.query(
      "UPDATE platform_tenant_baa_record SET effective_on=(now() - interval '30 days')::date, expires_on=(now() + interval '2 years')::date WHERE tenant_account_id=$1",
      [T_A],
    );
    // The BAA now expires inside 90 days: the guard fails at APPROVAL time, so the tenant stays in onboarding.
    await admin.query(
      "UPDATE platform_tenant_baa_record SET expires_on=(now() + interval '30 days')::date WHERE tenant_account_id=$1",
      [T_A],
    );
    const failed = await refusal(
      wizard().approveGoLive("wiz-a", OPS, "reviewed the evidence and the BAA"),
    );
    expect(failed).toMatchObject({ code: "ACTIVATION_GUARDS_FAILED", statusCode: 409 });
    expect(failed.details?.map((d) => d.code)).toEqual(["baaExpiryClearsNinetyDays"]);
    expect(await tenantStatus(T_A)).toBe("onboarding");
    expect(
      (
        await admin.query(
          "SELECT status FROM tenant_go_live_attestation WHERE tenant_account_id=$1",
          [T_A],
        )
      ).rows[0].status,
    ).toBe("pending");
  });

  it("platform approval takes the tenant active, recording both actors, the ledger row and the completion event", async () => {
    await admin.query(
      "UPDATE platform_tenant_baa_record SET expires_on=(now() + interval '2 years')::date WHERE tenant_account_id=$1",
      [T_A],
    );
    const live = await wizard().approveGoLive("wiz-a", OPS, "reviewed the evidence and the BAA");
    expect(live).toMatchObject({
      tenantStatus: "active",
      goLive: {
        state: "live",
        attestation: { status: "approved", approvedByMembershipId: OPS_MEMBERSHIP },
      },
    });
    expect(await tenantStatus(T_A)).toBe("active");
    expect(await statusOf(T_A, "go_live_checklist_complete")).toBe("done");
    const att = (
      await admin.query("SELECT * FROM tenant_go_live_attestation WHERE tenant_account_id=$1", [
        T_A,
      ])
    ).rows[0];
    expect(att).toMatchObject({
      status: "approved",
      attested_by_membership_id: officerA.membershipId,
      approved_by_membership_id: OPS_MEMBERSHIP,
      approval_reason: "reviewed the evidence and the BAA",
    });
    const ledger = (
      await admin.query(
        "SELECT from_status, to_status, actor_kind, actor_membership_id FROM tenant_account_status_event WHERE tenant_account_id=$1 ORDER BY occurred_at DESC LIMIT 1",
        [T_A],
      )
    ).rows[0];
    expect(ledger).toMatchObject({
      from_status: "onboarding",
      to_status: "active",
      actor_kind: "platform_ops",
      actor_membership_id: OPS_MEMBERSHIP,
    });
    const event = await admin.query(
      "SELECT payload FROM outbox_event WHERE event_type='m34.tenant.onboarding_completed' AND organization_id=$1",
      [ORG_A],
    );
    expect(event.rowCount).toBe(1);
    expect(event.rows[0].payload).toMatchObject({ tenantAccountId: T_A, orgId: ORG_A });
    // both decisions are in the audit trail
    const audited = await admin.query(
      "SELECT event_type FROM audit_event WHERE resource_kind='tenant_go_live_attestation' AND resource_id=$1 ORDER BY created_at",
      [att.id],
    );
    expect(audited.rows.map((r) => r.event_type)).toEqual([
      "tenant_go_live_attestation.insert",
      "tenant_go_live_attestation.update",
    ]);
    // an active tenant's wizard is closed
    expect(
      (
        await refusal(
          wizard().attestPlatform(
            "wiz-a",
            await taskId(T_A, "sample_data_loaded"),
            OPS,
            evidence("too late for sample data"),
          ),
        )
      ).code,
    ).toBe("TENANT_NOT_ONBOARDING");
  });

  it("the platform login can approve or revoke but never rewrite who attested or what they said", async () => {
    const platformClient = new Client({
      connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
    });
    await platformClient.connect();
    try {
      await expect(
        platformClient.query(
          "UPDATE tenant_go_live_attestation SET attestation_note='edited', attested_by_membership_id=$1",
          [OPS_MEMBERSHIP],
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(platformClient.query("DELETE FROM tenant_go_live_attestation")).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await platformClient.end();
    }
  });

  // ── the legacy tenant: retired steps do not hold activation back; revoke; the sweep ──────────────────────
  it("lets the legacy tenant go live although its retired steps (xero, payroll, org_seeded) are still open", async () => {
    // Everything required settled, the officer assigned, a long BAA: only the retired rows and sample data are not done.
    await admin.query(
      `UPDATE onboarding_task SET status='done' WHERE tenant_account_id=$1 AND template_key = ANY($2)`,
      [
        T_L,
        EXPECTED_ORDER.filter(
          (k) => !["go_live_checklist_complete", "sample_data_loaded"].includes(k),
        ),
      ],
    );
    await admin.query("UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1", [
      T_L,
      memberships["officer-l"],
    ]);
    await admin.query(
      `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
       VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
      [ORG_L, T_L, await fileDocument(ORG_L)],
    );
    expect(await statusOf(T_L, "xero_connected")).toBe("pending");
    expect(await statusOf(T_L, "org_seeded")).toBe("done");

    // The sweep walks it and still does not activate.
    await advancer()({ tenantAccountId: T_L, orgId: ORG_L });
    expect(await tenantStatus(T_L)).toBe("onboarding");

    // attest -> platform revokes -> attest again -> approve
    await wizard().attestGoLive(officerL, ORG_L, undefined);
    const revoked = await wizard().revokeGoLive("wiz-l", OPS, "BAA addendum is being renegotiated");
    expect(revoked.goLive).toMatchObject({
      state: "awaiting_attestation",
      attestation: { status: "revoked", revokedByMembershipId: OPS_MEMBERSHIP },
    });
    expect(await statusOf(T_L, "go_live_checklist_complete")).toBe("pending");
    await wizard().attestGoLive(officerL, ORG_L, undefined);
    const live = await wizard().approveGoLive(
      "wiz-l",
      OPS,
      "addendum renegotiated; evidence reviewed",
    );
    expect(live.goLive.state).toBe("live");
    expect(await tenantStatus(T_L)).toBe("active");
    expect(await statusOf(T_L, "xero_connected")).toBe("pending"); // history untouched
    const history = await admin.query(
      "SELECT status FROM tenant_go_live_attestation WHERE tenant_account_id=$1 ORDER BY attested_at",
      [T_L],
    );
    expect(history.rows.map((r) => r.status)).toEqual(["revoked", "approved"]);
    expect(adminL.roles).toContain("org_admin");
  });

  it("tenant B was never touched, and the platform credential's bypass is audited for every platform entry", async () => {
    expect(await tenantStatus(T_B)).toBe("onboarding");
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM onboarding_task WHERE tenant_account_id=$1 AND status <> 'pending'",
          [T_B],
        )
      ).rows[0].n,
    ).toBe(0);
    const { rows } = await admin.query(
      "SELECT count(*)::int AS n FROM audit_event WHERE event_type='platform.bypass_invoked' AND correlation_id LIKE $1",
      [`platform-bypass:${JOB_ID}:%`],
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(10);
    expect((await wizard(false).getTenant(ORG_B)).steps.every((s) => s.status === "pending")).toBe(
      true,
    );
    expect(strangerB.roles).toEqual(["org_admin"]);
  });

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // Security review: go-live integrity. Fresh organisations, so the sequential story above is untouched.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  describe("go-live integrity (security review)", () => {
    const ORG_C = "77777777-7777-4777-8777-777777777c01";
    const ORG_D = "88888888-8888-4888-8888-888888888d01";
    const ORG_E = "99999999-9999-4999-8999-999999999e01";
    const ORG_PLATFORM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
    const T_C = "77777777-7777-4777-8777-777777777c02";
    const T_D = "88888888-8888-4888-8888-888888888d02";
    const T_E = "99999999-9999-4999-8999-999999999e02";

    let dual: { userId: string; tenantMembershipId: string; platformMembershipId: string };
    let officerC: TenantActor;
    let officerD1: TenantActor;
    let officerD2: TenantActor;
    let memberE: TenantActor;
    let inactiveE: TenantActor;
    let adminE: TenantActor;
    let officerE2: TenantActor;
    let adminC: TenantActor;
    let officerC2: TenantActor;
    let opsTwo: PlatformActor;

    /** A tenant whose every gating step is done and whose BAA is long: only go-live is left. */
    async function readyTenant(org: string, tenant: string, slug: string): Promise<void> {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
        [org, slug],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
        [tenant, org, slug],
      );
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [org, tenant],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [org, tenant, await fileDocument(org)],
      );
    }
    const assignOfficer = (tenant: string, membership: string) =>
      admin.query("UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1", [
        tenant,
        membership,
      ]);
    const attestationRows = async (tenant: string) =>
      (
        await admin.query(
          "SELECT * FROM tenant_go_live_attestation WHERE tenant_account_id=$1 ORDER BY attested_at",
          [tenant],
        )
      ).rows;
    const stepped = (membershipId: string, userId: string): PlatformActor => ({
      kind: "platform",
      userId,
      membershipId,
    });

    beforeAll(async () => {
      for (const [org, tenant, slug] of [
        [ORG_C, T_C, "wiz-c"],
        [ORG_D, T_D, "wiz-d"],
        [ORG_E, T_E, "wiz-e"],
      ] as const) {
        await readyTenant(org, tenant, slug);
      }
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'wiz-platform','ChartWarden Operations','ChartWarden Operations')",
        [ORG_PLATFORM],
      );
      // ONE human with two hats: the tenant's compliance officer (ORG_C) and a platform operator (the platform org).
      officerC = await person(ORG_C, "dual-tenant-hat", ["compliance_officer"]);
      const platformMembership = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [officerC.userId, ORG_PLATFORM],
        )
      ).rows[0].id as string;
      dual = {
        userId: officerC.userId,
        tenantMembershipId: officerC.membershipId,
        platformMembershipId: platformMembership,
      };
      await assignOfficer(T_C, officerC.membershipId);
      // The genuine second party: a different human with a platform membership.
      const second = await person(ORG_PLATFORM, "ops-two", []);
      opsTwo = stepped(second.membershipId, second.userId);

      officerD1 = await person(ORG_D, "officer-d1", ["compliance_officer"]);
      officerD2 = await person(ORG_D, "officer-d2", ["compliance_officer"]);
      await assignOfficer(T_D, officerD1.membershipId);

      memberE = await person(ORG_E, "member-e", ["compliance_officer"]);
      inactiveE = await person(ORG_E, "inactive-e", ["compliance_officer"]);
      await admin.query("UPDATE membership SET status='suspended' WHERE id=$1", [
        inactiveE.membershipId,
      ]);
      adminE = await person(ORG_E, "admin-e", ["org_admin"]);
      officerE2 = await person(ORG_E, "officer-e2", ["compliance_officer"]);
      adminC = await person(ORG_C, "admin-c", ["org_admin"]);
      officerC2 = await person(ORG_C, "officer-c2", ["compliance_officer"]);
    }, 120_000);

    // ── HIGH 1: two people, not two memberships ───────────────────────────────────────────────────────────
    it("refuses one human attesting AND approving through two memberships (tenant officer + platform operator)", async () => {
      await wizard(false).attestGoLive(officerC, ORG_C, "all checks reviewed");
      const samePerson = stepped(dual.platformMembershipId, dual.userId);

      const refused = await refusal(
        wizard(false).approveGoLive("wiz-c", samePerson, "reviewed the evidence and the BAA"),
      );

      expect(refused).toMatchObject({ code: "GO_LIVE_SAME_PERSON", statusCode: 409 });
      expect(await tenantStatus(T_C)).toBe("onboarding");
      expect((await attestationRows(T_C))[0]).toMatchObject({
        status: "pending",
        attested_by_user_id: dual.userId,
        attested_by_membership_id: dual.tenantMembershipId,
      });
    });

    it("the database itself refuses an approval by the same user, or the same membership, on the platform login", async () => {
      const platformClient = new Client({
        connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
      });
      await platformClient.connect();
      try {
        const approve = (membership: string, user: string) =>
          platformClient.query(
            `UPDATE tenant_go_live_attestation
                SET status='approved', approved_by_membership_id=$2, approved_by_user_id=$3,
                    approved_at=now(), approval_reason='approved by the very same person', updated_at=now()
              WHERE tenant_account_id=$1 AND status='pending'`,
            [T_C, membership, user],
          );
        await expect(approve(dual.platformMembershipId, dual.userId)).rejects.toThrow(
          /tenant_go_live_attestation_state_ck/,
        );
        await expect(approve(opsTwo.membershipId, dual.userId)).rejects.toThrow(
          /tenant_go_live_attestation_state_ck/,
        );
        await expect(approve(dual.tenantMembershipId, opsTwo.userId)).rejects.toThrow(
          /tenant_go_live_attestation_state_ck/,
        );
      } finally {
        await platformClient.end();
      }
      expect((await attestationRows(T_C))[0]?.status).toBe("pending");
    });

    it("a different human approves it, and both users are recorded on the row", async () => {
      const live = await wizard(false).approveGoLive(
        "wiz-c",
        opsTwo,
        "reviewed the evidence and the BAA",
      );
      expect(live.goLive.state).toBe("live");
      expect(await tenantStatus(T_C)).toBe("active");
      expect((await attestationRows(T_C))[0]).toMatchObject({
        status: "approved",
        attested_by_user_id: dual.userId,
        approved_by_user_id: opsTwo.userId,
        approved_by_membership_id: opsTwo.membershipId,
      });
    });

    it("the tenant's own view of that approval carries no operator id, only ChartWarden operations, the reason and the time", async () => {
      const view = await wizard(false).getTenant(ORG_C);
      const body = JSON.stringify(view);
      expect(body).not.toContain(opsTwo.membershipId);
      expect(body).not.toContain(opsTwo.userId);
      expect(view.goLive.attestation).toMatchObject({
        status: "approved",
        approvedByMembershipId: null,
        approvedByLabel: "ChartWarden operations",
        approvalReason: "reviewed the evidence and the BAA",
        attestedByMembershipId: dual.tenantMembershipId,
      });
      expect(view.goLive.attestation?.approvedAt).not.toBeNull();
      // the platform's own view still names the operator
      expect(
        (await wizard(false).getPlatform("wiz-c")).goLive.attestation?.approvedByMembershipId,
      ).toBe(opsTwo.membershipId);
    });

    // ── MEDIUM 2: a stale or expired attestation is not approvable ───────────────────────────────────────
    const staleCase = async (label: string, change: () => Promise<unknown>, detail: string) => {
      await wizard(false).attestGoLive(officerD1, ORG_D, label);
      await change();
      const err = await refusal(
        wizard(false).approveGoLive("wiz-d", opsTwo, "reviewed the evidence and the BAA"),
      );
      expect(err).toMatchObject({ code: "GO_LIVE_ATTESTATION_STALE", statusCode: 409 });
      expect(err.details?.map((d) => d.code)).toEqual([detail]);
      expect(await tenantStatus(T_D)).toBe("onboarding");
      // platform operations revoke it, which frees the tenant's single pending slot
      await wizard(false).revokeGoLive("wiz-d", opsTwo, "attester changed; attestation voided");
    };

    it("refuses to approve once the attester is no longer an active member", async () => {
      await staleCase(
        "attested, then the officer was suspended",
        () =>
          admin.query("UPDATE membership SET status='suspended' WHERE id=$1", [
            officerD1.membershipId,
          ]),
        "attester_not_active",
      );
      await admin.query("UPDATE membership SET status='active' WHERE id=$1", [
        officerD1.membershipId,
      ]);
    });

    it("refuses to approve once the attester no longer holds compliance_officer", async () => {
      await staleCase(
        "attested, then the role was taken away",
        () =>
          admin.query(
            `DELETE FROM membership_role WHERE membership_id=$1
               AND role_id = (SELECT id FROM role WHERE organization_id=$2 AND key='compliance_officer')`,
            [officerD1.membershipId, ORG_D],
          ),
        "attester_not_compliance_officer",
      );
      await admin.query(
        `INSERT INTO membership_role (organization_id, membership_id, role_id)
         SELECT $1, $2, id FROM role WHERE organization_id=$1 AND key='compliance_officer'`,
        [ORG_D, officerD1.membershipId],
      );
    });

    it("refuses to approve once the attester is no longer the assigned officer", async () => {
      await staleCase(
        "attested, then another officer was assigned out of band",
        () => assignOfficer(T_D, officerD2.membershipId),
        "attester_not_assigned_officer",
      );
      await assignOfficer(T_D, officerD1.membershipId);
    });

    it("refuses to approve a 15-day-old attestation, blocks a fresh one until it is revoked, then approves the new one", async () => {
      await wizard(false).attestGoLive(officerD1, ORG_D, "attested a fortnight ago");
      await admin.query(
        "UPDATE tenant_go_live_attestation SET attested_at = now() - interval '15 days' WHERE tenant_account_id=$1 AND status='pending'",
        [T_D],
      );
      expect(
        (
          await refusal(
            wizard(false).approveGoLive("wiz-d", opsTwo, "reviewed the evidence and the BAA"),
          )
        ).code,
      ).toBe("GO_LIVE_ATTESTATION_EXPIRED");
      expect((await refusal(wizard(false).attestGoLive(officerD1, ORG_D, undefined))).code).toBe(
        "GO_LIVE_ATTESTATION_EXPIRED",
      );
      await wizard(false).revokeGoLive("wiz-d", opsTwo, "expired after fourteen days");
      await wizard(false).attestGoLive(officerD1, ORG_D, "attested again today");
      const live = await wizard(false).approveGoLive(
        "wiz-d",
        opsTwo,
        "reviewed the evidence and the BAA",
      );
      expect(live.goLive.state).toBe("live");
      expect((await attestationRows(T_D)).map((r) => r.status)).toEqual([
        "revoked",
        "revoked",
        "revoked",
        "revoked",
        "approved",
      ]);
    });

    // ── MEDIUM 3: the database refuses a forged or cross-organisation write ─────────────────────────────
    /** Runs `fn` on the NOBYPASSRLS app role inside a transaction that is always rolled back. */
    async function asTenant<T>(
      org: string,
      user: string,
      fn: (c: Client) => Promise<T>,
    ): Promise<T> {
      const client = new Client({ connectionString: appUrl });
      await client.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.org_id', $1, true)", [org]);
        await client.query("SELECT set_config('app.user_id', $1, true)", [user]);
        return await fn(client);
      } finally {
        await client.query("ROLLBACK").catch(() => undefined);
        await client.end();
      }
    }
    const file = (
      c: Client,
      v: { org: string; tenant: string; membership: string; user: string },
    ) =>
      c.query(
        `INSERT INTO tenant_go_live_attestation (organization_id, tenant_account_id, attested_by_membership_id, attested_by_user_id)
         VALUES ($1,$2,$3,$4)`,
        [v.org, v.tenant, v.membership, v.user],
      );
    const RLS = /row-level security/;

    it("lets a tenant session file an attestation as itself (the positive control for every refusal below)", async () => {
      await asTenant(ORG_E, memberE.userId, async (c) => {
        const out = await file(c, {
          org: ORG_E,
          tenant: T_E,
          membership: memberE.membershipId,
          user: memberE.userId,
        });
        expect(out.rowCount).toBe(1);
      });
    });

    it("refuses an attestation filed in another user's name, or by a membership of another organisation", async () => {
      await asTenant(ORG_E, memberE.userId, async (c) => {
        await expect(
          file(c, {
            org: ORG_E,
            tenant: T_E,
            membership: memberE.membershipId,
            user: officerD1.userId,
          }),
        ).rejects.toThrow(RLS);
      });
      // The user binding holds (the session user is officer D1) but the membership belongs to ANOTHER organisation.
      await asTenant(ORG_E, officerD1.userId, async (c) => {
        await expect(
          file(c, {
            org: ORG_E,
            tenant: T_E,
            membership: officerD1.membershipId,
            user: officerD1.userId,
          }),
        ).rejects.toThrow(RLS);
      });
    });

    it("refuses an attestation by an inactive membership, and one filed into another organisation", async () => {
      await asTenant(ORG_E, inactiveE.userId, async (c) => {
        await expect(
          file(c, {
            org: ORG_E,
            tenant: T_E,
            membership: inactiveE.membershipId,
            user: inactiveE.userId,
          }),
        ).rejects.toThrow(RLS);
      });
      await asTenant(ORG_E, memberE.userId, async (c) => {
        await expect(
          file(c, {
            org: ORG_D,
            tenant: T_D,
            membership: memberE.membershipId,
            user: memberE.userId,
          }),
        ).rejects.toThrow(RLS);
      });
    });

    it("refuses a row that pairs this organisation with ANOTHER organisation's tenant (composite foreign key)", async () => {
      await asTenant(ORG_E, memberE.userId, async (c) => {
        await expect(
          file(c, {
            org: ORG_E,
            tenant: T_D,
            membership: memberE.membershipId,
            user: memberE.userId,
          }),
        ).rejects.toThrow(/tenant_go_live_attestation_tenant_org_fk/);
      });
    });

    const setOfficer = (c: Client, tenant: string, membership: string | null) =>
      c.query("UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1", [
        tenant,
        membership,
      ]);

    it("lets the tenant set its officer to an active member of its own organisation", async () => {
      await asTenant(ORG_E, memberE.userId, async (c) => {
        expect((await setOfficer(c, T_E, memberE.membershipId)).rowCount).toBe(1);
      });
    });

    it("refuses to point the officer at another organisation's member, an inactive member, or nobody", async () => {
      await asTenant(ORG_E, memberE.userId, async (c) => {
        await expect(setOfficer(c, T_E, officerD1.membershipId)).rejects.toThrow(RLS);
      });
      await asTenant(ORG_E, memberE.userId, async (c) => {
        await expect(setOfficer(c, T_E, inactiveE.membershipId)).rejects.toThrow(RLS);
      });
      await asTenant(ORG_E, memberE.userId, async (c) => {
        await expect(setOfficer(c, T_E, null)).rejects.toThrow(RLS);
      });
    });

    it("touches no row of another organisation's tenant", async () => {
      await asTenant(ORG_E, memberE.userId, async (c) => {
        expect((await setOfficer(c, T_D, memberE.membershipId)).rowCount).toBe(0);
      });
      expect(
        (
          await admin.query(
            "SELECT compliance_officer_membership_id AS m FROM tenant_account WHERE id=$1",
            [T_D],
          )
        ).rows[0].m,
      ).toBe(officerD1.membershipId);
    });

    it("lets the officer change while the tenant is onboarding or ACTIVE, and freezes it otherwise", async () => {
      // Decision: a compliance officer legitimately changes after go-live (staff turnover), so `active` is allowed;
      // a suspended or closing tenant is frozen. T_D went active above.
      expect(await tenantStatus(T_D)).toBe("active");
      await asTenant(ORG_D, officerD2.userId, async (c) => {
        expect((await setOfficer(c, T_D, officerD2.membershipId)).rowCount).toBe(1);
      });
      for (const frozen of ["suspended", "offboarding_initiated"]) {
        await admin.query("UPDATE tenant_account SET status=$2 WHERE id=$1", [T_E, frozen]);
        await asTenant(ORG_E, memberE.userId, async (c) => {
          expect((await setOfficer(c, T_E, memberE.membershipId)).rowCount).toBe(0);
        });
      }
      await admin.query("UPDATE tenant_account SET status='onboarding' WHERE id=$1", [T_E]);
    });

    // ── MEDIUM 4: a platform officer assignment is attributed and says why ───────────────────────────────
    it("a platform assignment needs a reason, and names the operator, the organisation and the reason in the audit trail", async () => {
      const reason = "customer named a new officer on the call";
      expect(
        (
          await refusal(
            wizard(false).setComplianceOfficerPlatform(
              "wiz-e",
              OPS,
              officerE2.membershipId,
              "short",
            ),
          )
        ).code,
      ).toBe("ONBOARDING_REASON_REQUIRED");

      await wizard(false).setComplianceOfficerPlatform(
        "wiz-e",
        OPS,
        officerE2.membershipId,
        reason,
      );

      expect(
        (
          await admin.query(
            "SELECT compliance_officer_membership_id AS m FROM tenant_account WHERE id=$1",
            [T_E],
          )
        ).rows[0].m,
      ).toBe(officerE2.membershipId);
      // the explicit entry: operator, organisation, reason, and who it replaced
      const entry = await admin.query(
        `SELECT context FROM audit_event WHERE event_type='m34.onboarding.compliance_officer_assigned' AND resource_id=$1`,
        [T_E],
      );
      expect(entry.rowCount).toBe(1);
      expect(entry.rows[0].context).toMatchObject({
        organizationId: ORG_E,
        operatorUserId: OPS_USER,
        operatorMembershipId: OPS_MEMBERSHIP,
        reason,
        newOfficerMembershipId: officerE2.membershipId,
      });
      // and the row trigger now names the operator too (app.user_id is set on the platform transaction)
      const row = await admin.query(
        `SELECT actor_user_id FROM audit_event WHERE event_type='tenant_account.update' AND resource_id=$1 ORDER BY created_at DESC LIMIT 1`,
        [T_E],
      );
      expect(row.rows[0].actor_user_id).toBe(OPS_USER);
    });

    it("refuses an officer who is a member of the organisation but does not hold the compliance_officer role", async () => {
      expect(
        (await refusal(wizard(false).setComplianceOfficer(adminE, ORG_E, adminE.membershipId)))
          .code,
      ).toBe("COMPLIANCE_OFFICER_LACKS_ROLE");
      expect(
        (
          await refusal(
            wizard(false).setComplianceOfficerPlatform(
              "wiz-e",
              OPS,
              adminE.membershipId,
              "trying an org_admin as the officer",
            ),
          )
        ).statusCode,
      ).toBe(422);
    });

    it("a tenant org_admin's reassignment voids the pending attestation (on a platform transaction, as the admin)", async () => {
      await wizard(false).setComplianceOfficer(adminE, ORG_E, memberE.membershipId);
      await wizard(false).attestGoLive(memberE, ORG_E, "ready from where I sit");
      expect((await attestationRows(T_E)).map((r) => r.status)).toEqual(["pending"]);

      await wizard(false).setComplianceOfficer(adminE, ORG_E, officerE2.membershipId);

      const [voided] = await attestationRows(T_E);
      expect(voided).toMatchObject({
        status: "revoked",
        revoked_by_membership_id: adminE.membershipId,
      });
      expect(voided.revoke_reason).toContain("reassigned");
      expect(await statusOf(T_E, "go_live_checklist_complete")).toBe("pending");
      expect(
        (
          await refusal(
            wizard(false).approveGoLive("wiz-e", opsTwo, "reviewed the evidence and the BAA"),
          )
        ).code,
      ).toBe("GO_LIVE_NOT_ATTESTED");
      // the new officer attests; the previous one no longer may
      expect((await refusal(wizard(false).attestGoLive(memberE, ORG_E, undefined))).code).toBe(
        "GO_LIVE_NOT_ASSIGNED_OFFICER",
      );
      await wizard(false).attestGoLive(officerE2, ORG_E, undefined);
      expect((await attestationRows(T_E)).map((r) => r.status)).toEqual(["revoked", "pending"]);
    });

    it("changes the officer of an ACTIVE tenant on the real roles, and refuses a frozen one", async () => {
      expect(await tenantStatus(T_C)).toBe("active");
      await wizard(false).setComplianceOfficer(adminC, ORG_C, officerC2.membershipId);
      expect(
        (
          await admin.query(
            "SELECT compliance_officer_membership_id AS m FROM tenant_account WHERE id=$1",
            [T_C],
          )
        ).rows[0].m,
      ).toBe(officerC2.membershipId);
      await admin.query("UPDATE tenant_account SET status='suspended' WHERE id=$1", [T_C]);
      expect(
        (await refusal(wizard(false).setComplianceOfficer(adminC, ORG_C, officerC.membershipId)))
          .code,
      ).toBe("COMPLIANCE_OFFICER_LOCKED");
      await admin.query("UPDATE tenant_account SET status='active' WHERE id=$1", [T_C]);
    });

    // ── LOW: the sweep's write is compare-and-set ───────────────────────────────────────────────────────
    it("a sweep that read `pending` cannot overwrite a step that has since moved", async () => {
      const id = await taskId(T_E, "go_live_checklist_complete");
      await admin.query("UPDATE onboarding_task SET status='in_progress' WHERE id=$1", [id]);

      const missed = await new OnboardingRepository(platform.db).updateTaskStatus(id, "pending", {
        status: "done",
        completedAt: new Date(),
      });
      expect(missed).toBeNull();
      expect(await statusOf(T_E, "go_live_checklist_complete")).toBe("in_progress");

      const landed = await new OnboardingRepository(platform.db).updateTaskStatus(
        id,
        "in_progress",
        { status: "pending" },
      );
      expect(landed?.status).toBe("pending");
    });

    // ── the onboarding-data advisory lock (routes/platform/tenant-onboarding-lock.ts) ──────────────────────
    // An operator's onboarding-data write holds the SHARED lock from before it reads the tenant status until it commits.
    // The go-live approval is the one thing that moves a tenant out of onboarding now, so it takes it EXCLUSIVE.
    it("the approval waits for an onboarding-data write in flight, then activates", async () => {
      const ORG_F = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbf01";
      const T_F = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbf02";
      await readyTenant(ORG_F, T_F, "wiz-f");
      const officerF = await person(ORG_F, "officer-f", ["compliance_officer"]);
      await assignOfficer(T_F, officerF.membershipId);
      await wizard(false).attestGoLive(officerF, ORG_F, "all checks reviewed");

      const writer = new Client({ connectionString: DB_URL });
      await writer.connect();
      await writer.query("BEGIN");
      await writer.query(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('tenant-onboarding:' || $1::text, 0))",
        [ORG_F],
      );
      let released = false;
      const release = async () => {
        if (released) return;
        released = true;
        await writer.query("COMMIT");
        await writer.end();
      };
      try {
        const approval = wizard(false).approveGoLive(
          "wiz-f",
          opsTwo,
          "reviewed the evidence and the BAA",
        );
        const settled = await Promise.race([
          approval.then(
            () => true,
            () => true,
          ),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 750)),
        ]);
        expect(settled, "the approval must wait for the in-flight write").toBe(false);
        expect(await tenantStatus(T_F)).toBe("onboarding");

        await release();
        const live = await approval;
        expect(live.goLive.state).toBe("live");
        expect(await tenantStatus(T_F)).toBe("active");
      } finally {
        await release();
      }
    });
  });
  // ── the Docker-stack smoke-test gaps (slice 1 fixes) ───────────────────────────────────────────────────────
  describe("smoke-test gaps: BAA register writes on the real platform carrier", () => {
    const ORG_S = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
    const T_S = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";
    // A second tenant for the advance-pass tests: the first test ends its BAA `terminated`, which would govern here.
    const ORG_S2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb03";
    const T_S2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb04";
    // A third for the review-fix tests, which leave executed BAA records behind.
    const ORG_S3 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb07";
    const T_S3 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb08";
    // A fourth and a fifth for the document-link tests (the register's link check, and step 3's own judgement of the link).
    const ORG_S4 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb09";
    const T_S4 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb0a";
    const ORG_S5 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb0b";
    const T_S5 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb0c";
    const ORG_S6 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb0d";
    const T_S6 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb0e";

    beforeAll(async () => {
      for (const [org, tenant, slug] of [
        [ORG_S, T_S, "wiz-s"],
        [ORG_S2, T_S2, "wiz-s2"],
        [ORG_S3, T_S3, "wiz-s3"],
        [ORG_S4, T_S4, "wiz-s4"],
        [ORG_S5, T_S5, "wiz-s5"],
        [ORG_S6, T_S6, "wiz-s6"],
      ] as const) {
        await admin.query(
          "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
          [org, slug],
        );
        await admin.query(
          "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
          [tenant, org, slug],
        );
        await admin.query(
          `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key)
           SELECT $1, $2, key FROM onboarding_task_template WHERE retired_at IS NULL`,
          [org, tenant],
        );
      }
    }, 60_000);

    const baaRow = async (id: string) =>
      (await admin.query("SELECT * FROM platform_tenant_baa_record WHERE id=$1", [id])).rows[0];

    it("creates and updates a BAA record on the real platform carrier (the register was a 42501 before)", async () => {
      const created = await backend().service.createBaaRecord(OPS_USER, {
        tenantAccountId: T_S,
        addendumVersion: "v1",
        baaStatus: "executed",
        executedOn: "2026-10-01",
        effectiveOn: "2026-10-01",
        expiresOn: "2028-10-01",
        breachNotificationContactEmail: "privacy@wiz-s.test",
        breachNotificationContactPhone: null,
        documentId: await fileDocument(ORG_S),
      });
      expect(await baaRow(created.id)).toMatchObject({
        organization_id: ORG_S,
        tenant_account_id: T_S,
        baa_status: "executed",
        breach_notification_contact_email: "privacy@wiz-s.test",
      });

      const updated = await backend().service.updateBaaRecord(created.id, OPS_USER, {
        baaStatus: "terminated",
        breachNotificationContactEmail: "privacy2@wiz-s.test",
      });
      expect(updated.baaStatus).toBe("terminated");
      expect(await baaRow(created.id)).toMatchObject({
        baa_status: "terminated",
        breach_notification_contact_email: "privacy2@wiz-s.test",
      });
    });

    it("migration 1332 alone grants the same (a database where the carrier already exists when it lands)", async () => {
      const can = async (priv: "INSERT" | "UPDATE", column: string) =>
        (
          await admin.query(
            "SELECT has_column_privilege('chartwarden_platform','platform_tenant_baa_record',$1,$2) AS ok",
            [column, priv],
          )
        ).rows[0].ok as boolean;
      await admin.query(
        "REVOKE INSERT, UPDATE ON platform_tenant_baa_record FROM chartwarden_platform",
      );
      expect(await can("INSERT", "baa_status")).toBe(false);
      expect(await can("UPDATE", "baa_status")).toBe(false);

      await apply(sqlFiles().filter((f) => f.startsWith("1332_")));

      for (const column of [
        "organization_id",
        "tenant_account_id",
        "addendum_version",
        "baa_status",
        "executed_on",
        "effective_on",
        "expires_on",
        "breach_notification_contact_email",
        "breach_notification_contact_phone",
        "document_id",
        "recorded_by_user_id",
      ]) {
        expect(await can("INSERT", column), `INSERT ${column}`).toBe(true);
      }
      // The INSERT grant is a column list: not the subcontractor set, not the tenant officer's attestation, not the key.
      for (const column of [
        "id",
        "subcontractor_disclosure_set",
        "compliance_officer_attestation_membership_id",
        "attested_at",
        "updated_by_user_id",
      ]) {
        expect(await can("INSERT", column), `INSERT ${column}`).toBe(false);
      }
      for (const column of [
        "baa_status",
        "executed_on",
        "effective_on",
        "expires_on",
        "breach_notification_contact_email",
        "breach_notification_contact_phone",
        "document_id",
        "updated_by_user_id",
      ]) {
        expect(await can("UPDATE", column), `UPDATE ${column}`).toBe(true);
      }
      for (const column of [
        "attested_at",
        "organization_id",
        "tenant_account_id",
        "recorded_by_user_id",
      ]) {
        expect(await can("UPDATE", column), `UPDATE ${column}`).toBe(false);
      }
    });

    it("review fix M4: an executed BAA needs its document (422), on create and on update, and a row records who filed and who last changed it", async () => {
      const base = {
        tenantAccountId: T_S3,
        addendumVersion: "v-doc",
        executedOn: "2026-10-01",
        effectiveOn: "2026-10-01",
        expiresOn: "2028-10-01",
        breachNotificationContactEmail: null,
        breachNotificationContactPhone: null,
      };
      const refused = await refusal(
        backend().service.createBaaRecord(OPS_USER, {
          ...base,
          baaStatus: "executed",
          documentId: null,
        }),
      );
      expect(refused.code).toBe("BAA_DOCUMENT_REQUIRED");
      expect(refused.statusCode).toBe(422);
      expect(
        (
          await admin.query(
            "SELECT 1 FROM platform_tenant_baa_record WHERE addendum_version='v-doc'",
          )
        ).rowCount,
      ).toBe(0);

      const pending = await backend().service.createBaaRecord(OPS_USER, {
        ...base,
        baaStatus: "pending",
        documentId: null,
      });
      expect(await baaRow(pending.id)).toMatchObject({
        recorded_by_user_id: OPS_USER,
        updated_by_user_id: null,
      });
      const noDoc = await refusal(
        backend().service.updateBaaRecord(pending.id, OPS_USER, { baaStatus: "executed" }),
      );
      expect(noDoc.code).toBe("BAA_DOCUMENT_REQUIRED");
      expect(await baaRow(pending.id)).toMatchObject({
        baa_status: "pending",
        updated_by_user_id: null,
      });

      const document = await fileDocument(ORG_S3);
      await backend().service.updateBaaRecord(pending.id, OPS_USER, {
        baaStatus: "executed",
        documentId: document,
      });
      expect(await baaRow(pending.id)).toMatchObject({
        baa_status: "executed",
        document_id: document,
        recorded_by_user_id: OPS_USER,
        updated_by_user_id: OPS_USER,
      });
    });

    describe("the link must be a signed BAA filed for THIS tenant", () => {
      const record = (documentId: string | null, baaStatus = "executed") => ({
        tenantAccountId: T_S4,
        addendumVersion: "v-link",
        baaStatus,
        executedOn: "2026-10-01",
        effectiveOn: "2026-10-01",
        expiresOn: "2028-10-01",
        breachNotificationContactEmail: null,
        breachNotificationContactPhone: null,
        documentId,
      });
      const recordsOf = async (tenant: string) =>
        (
          await admin.query(
            "SELECT document_id, baa_status FROM platform_tenant_baa_record WHERE tenant_account_id=$1",
            [tenant],
          )
        ).rows;

      it("refuses another tenant's BAA document, a document of another kind and an unknown id (422 BAA_DOCUMENT_INVALID) on create and on update, writing nothing", async () => {
        const othersBaa = await fileDocument(ORG_S2);
        const notABaa = await fileDocument(ORG_S4, "other");
        const unknown = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00ff";
        for (const [label, id] of [
          ["another tenant's BAA", othersBaa],
          ["a document of another kind", notABaa],
          ["an unknown id", unknown],
        ] as const) {
          const refused = await refusal(backend().service.createBaaRecord(OPS_USER, record(id)));
          expect(refused.code, label).toBe("BAA_DOCUMENT_INVALID");
          expect(refused.statusCode, label).toBe(422);
        }
        expect(await recordsOf(T_S4)).toEqual([]);

        const pending = await backend().service.createBaaRecord(OPS_USER, record(null, "pending"));
        for (const [label, id] of [
          ["another tenant's BAA", othersBaa],
          ["a document of another kind", notABaa],
        ] as const) {
          const refused = await refusal(
            backend().service.updateBaaRecord(pending.id, OPS_USER, {
              baaStatus: "executed",
              documentId: id,
            }),
          );
          expect(refused.code, label).toBe("BAA_DOCUMENT_INVALID");
        }
        expect(await baaRow(pending.id)).toMatchObject({
          baa_status: "pending",
          document_id: null,
          updated_by_user_id: null,
        });

        const own = await fileDocument(ORG_S4);
        await backend().service.updateBaaRecord(pending.id, OPS_USER, {
          baaStatus: "executed",
          documentId: own,
        });
        expect(await baaRow(pending.id)).toMatchObject({
          baa_status: "executed",
          document_id: own,
        });
      });

      it("review fix (register dead end): an unrelated edit of an executed row with a legacy link is accepted; a new link or a transition is judged", async () => {
        // a legacy row from before the link check: executed, linked to a document that is not this tenant's BAA
        const legacy = (
          await admin.query(
            `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
             VALUES ($1,$2,'v-legacy','executed','2025-10-01','2025-10-01','2026-12-01',$3) RETURNING id`,
            [ORG_S4, T_S4, await fileDocument(ORG_S2)],
          )
        ).rows[0].id as string;
        await backend().service.updateBaaRecord(legacy, OPS_USER, { expiresOn: "2027-12-01" });
        expect(await baaRow(legacy)).toMatchObject({ updated_by_user_id: OPS_USER });
        expect(
          (
            await admin.query(
              "SELECT expires_on::text AS e FROM platform_tenant_baa_record WHERE id=$1",
              [legacy],
            )
          ).rows[0].e,
        ).toBe("2027-12-01");
        // re-linking it is judged: another tenant's document is still refused, its own filed renewal is accepted
        const refused = await refusal(
          backend().service.updateBaaRecord(legacy, OPS_USER, {
            documentId: await fileDocument(ORG_S2),
          }),
        );
        expect(refused.code).toBe("BAA_DOCUMENT_INVALID");
        const renewal = await fileDocument(ORG_S4);
        await backend().service.updateBaaRecord(legacy, OPS_USER, { documentId: renewal });
        expect(await baaRow(legacy)).toMatchObject({ document_id: renewal });
        await admin.query(
          "UPDATE platform_tenant_baa_record SET baa_status='terminated' WHERE id=$1",
          [legacy],
        );
      });

      it("go-live judges the governing BAA's document too: the wizard store says whether the link verifies, with the real adapter", async () => {
        const governing = async () =>
          createDrizzleWizardRunner({
            db: app.db,
            platformDb: platform.db,
            auditBypass: m34PlatformBypassAuditor,
            platformJobId: JOB_ID,
            activation: backend().activateApprovedTenant,
            orgProfileFor: (tx) => buildDrizzleOrgProfilePort(tx),
            baaDocumentFiled: isTenantBaaDocumentFiled,
            baaDocumentUploader: tenantBaaDocumentUploader,
          }).inPlatform("review: the governing BAA of a tenant", (store) => store.latestBaa(T_S6));
        const insert = async (documentId: string | null) =>
          admin.query(
            `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
             VALUES ($1,$2,'v-golive','executed','2026-10-01','2026-10-01','2028-10-01',$3)`,
            [ORG_S6, T_S6, documentId],
          );
        // executed, but linked to ANOTHER tenant's document: the status rests on nothing
        await insert(await fileDocument(ORG_S2));
        expect(await governing()).toMatchObject({
          baaStatus: "executed",
          documentFiled: false,
          // not a filed BAA, so there is no uploader to name
          documentUploadedByMembershipId: null,
        });
        const guards = evaluateGoLiveGuards({
          templates: [],
          tasks: [],
          latestBaa: (await governing()) ?? undefined,
          today: new Date(),
        });
        expect(guards.baaExecuted).toBe(false);

        const ownDocument = await fileDocument(ORG_S6);
        await admin.query(
          "UPDATE platform_tenant_baa_record SET document_id=$2 WHERE tenant_account_id=$1",
          [T_S6, ownDocument],
        );
        // read on the real platform carrier: migration 1477 lets it read the document's creator (go-live approval refuses that operator)
        expect(await governing()).toMatchObject({
          documentFiled: true,
          documentUploadedByMembershipId: "e5000000-0000-4000-8000-0000000000e5",
        });

        // The uploader is named by USER too, resolved on the carrier from the membership the document recorded. A revoked membership is
        // terminal (a returning operator is re-invited as a new row), so an uploader whose membership was revoked and re-granted has a new
        // membership id that never equals the recorded one: the user is what still matches the approver.
        const [oldGrant] = (
          await admin.query(
            `INSERT INTO membership (user_id, organization_id, status, revoked_at) VALUES ($1,$2,'revoked', now()) RETURNING id`,
            [OPS_USER, ORG_S6],
          )
        ).rows;
        const revokedUpload = await fileDocument(ORG_S6, "tenant_baa", oldGrant.id);
        await admin.query(
          "UPDATE platform_tenant_baa_record SET document_id=$2 WHERE tenant_account_id=$1",
          [T_S6, revokedUpload],
        );
        const named = await governing();
        expect(named).toMatchObject({
          documentFiled: true,
          documentUploadedByMembershipId: oldGrant.id,
          documentUploadedByUserId: OPS_USER,
        });
        // the approver's CURRENT membership is a different id, yet the approval is refused on the user
        expect(OPS_MEMBERSHIP).not.toBe(oldGrant.id);
        const refusalFor = (approver: { userId: string; membershipId: string }): string | null => {
          try {
            assertApproverDidNotWriteBaa(named ?? undefined, approver);
            return null;
          } catch (error) {
            return (error as ChartWardenError).code;
          }
        };
        expect(refusalFor({ userId: OPS_USER, membershipId: OPS_MEMBERSHIP })).toBe(
          "GO_LIVE_APPROVER_WROTE_BAA",
        );
        // another operator (another user, another membership) is not refused
        expect(
          refusalFor({
            userId: "a0000000-0000-4000-8000-000000007799",
            membershipId: "b0000000-0000-4000-8000-000000007799",
          }),
        ).toBeNull();
        await admin.query(
          "UPDATE platform_tenant_baa_record SET document_id=$2 WHERE tenant_account_id=$1",
          [T_S6, ownDocument],
        );

        // a document whose content was destroyed (a tombstone) is not a filed agreement: the status rests on nothing again
        await admin.query("UPDATE document SET status = 'destroyed_tombstone' WHERE id = $1", [
          ownDocument,
        ]);
        expect(await governing()).toMatchObject({
          documentFiled: false,
          documentUploadedByMembershipId: null,
        });
        // legal hold still holds the signed copy
        await admin.query("UPDATE document SET status = 'legal_hold' WHERE id = $1", [ownDocument]);
        expect(await governing()).toMatchObject({ documentFiled: true });
      });

      it("settles step 3 only when the governing BAA's document verifies", async () => {
        await attestPlatform(T_S5, "wiz-s5", "account_created", "organisation confirmed");
        await attestPlatform(T_S5, "wiz-s5", "plan_contract", "order form countersigned");
        // An executed BAA written before the link was checked (a legacy row), linked to ANOTHER tenant's document.
        const insert = async (documentId: string) =>
          admin.query(
            `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
             VALUES ($1,$2,'v-legacy','executed','2026-10-01','2026-10-01','2028-10-01',$3)`,
            [ORG_S5, T_S5, documentId],
          );
        await insert(await fileDocument(ORG_S2));
        await advancer()({ tenantAccountId: T_S5, orgId: ORG_S5 });
        expect(await statusOf(T_S5, "baa_executed")).toBe("blocked");

        await admin.query(
          "UPDATE platform_tenant_baa_record SET document_id=$2 WHERE tenant_account_id=$1",
          [T_S5, await fileDocument(ORG_S5)],
        );
        // A pass built WITHOUT the reader never settles step 3 on the status alone, even over a link that would verify.
        const { baaDocumentFiled: _unwired, ...unwired } = facts();
        await advancer(unwired)({ tenantAccountId: T_S5, orgId: ORG_S5 });
        expect(await statusOf(T_S5, "baa_executed")).toBe("blocked");
        await advancer()({ tenantAccountId: T_S5, orgId: ORG_S5 });
        expect(await statusOf(T_S5, "baa_executed")).toBe("done");
      });
    });

    it("review fix (INSERT grant): the platform login can file a record's columns but not the subcontractor set or the officer's attestation", async () => {
      const login = new Client({
        connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
      });
      await login.connect();
      try {
        for (const column of [
          "subcontractor_disclosure_set",
          "attested_at",
          "compliance_officer_attestation_membership_id",
        ]) {
          await expect(
            login.query(
              `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, ${column})
               VALUES ($1,$2,$3,'pending', ${column === "subcontractor_disclosure_set" ? "'[]'::jsonb" : column === "attested_at" ? "now()" : `'${OPS_MEMBERSHIP}'`})`,
              [ORG_S3, T_S3, `v-grant-${column}`],
            ),
            column,
          ).rejects.toMatchObject({ code: "42501" });
        }
      } finally {
        await login.end();
      }
    });

    it("review fix (security M3): a BAA write voids a pending go-live attestation in the same transaction, on the platform carrier", async () => {
      const officer = await person(ORG_S3, "officer-s3", ["compliance_officer"]);
      const attested = (
        await admin.query(
          `INSERT INTO tenant_go_live_attestation (organization_id, tenant_account_id, attested_by_membership_id, attested_by_user_id)
           VALUES ($1,$2,$3,$4) RETURNING id`,
          [ORG_S3, T_S3, officer.membershipId, officer.userId],
        )
      ).rows[0].id as string;
      await admin.query(
        "UPDATE onboarding_task SET status='in_progress' WHERE tenant_account_id=$1 AND template_key='go_live_checklist_complete'",
        [T_S3],
      );
      await backend().service.createBaaRecord(OPS_USER, {
        tenantAccountId: T_S3,
        addendumVersion: "v-void",
        baaStatus: "pending",
        executedOn: null,
        effectiveOn: null,
        expiresOn: null,
        breachNotificationContactEmail: null,
        breachNotificationContactPhone: null,
        documentId: null,
      });
      const row = (
        await admin.query("SELECT * FROM tenant_go_live_attestation WHERE id=$1", [attested])
      ).rows[0];
      expect(row).toMatchObject({
        status: "revoked",
        revoke_reason: "onboarding data changed after attestation",
        revoked_by_user_id: OPS_USER,
        revoked_by_membership_id: null,
      });
      expect(await statusOf(T_S3, "go_live_checklist_complete")).toBe("pending");
    });

    it("review fix (security M4): the operator who recorded the governing BAA cannot approve the go-live (real roles)", async () => {
      const ORG_W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb05";
      const T_W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb06";
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'wiz-w','wiz-w','wiz-w')",
        [ORG_W],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding','wiz-w','b@x.test','p@x.test')",
        [T_W, ORG_W],
      );
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [ORG_W, T_W],
      );
      const officer = await person(ORG_W, "officer-w", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_W, officer.membershipId],
      );
      // OPS files the executed BAA (with its document) through the real service, then the officer attests.
      await backend().service.createBaaRecord(OPS_USER, {
        tenantAccountId: T_W,
        addendumVersion: "v1",
        baaStatus: "executed",
        executedOn: "2026-10-01",
        effectiveOn: "2026-10-01",
        expiresOn: (await admin.query("SELECT (now() + interval '2 years')::date AS d")).rows[0].d
          .toISOString()
          .slice(0, 10),
        breachNotificationContactEmail: null,
        breachNotificationContactPhone: null,
        documentId: await fileDocument(ORG_W),
      });
      await wizard(false).attestGoLive(officer, ORG_W, "ready");

      const err = await refusal(
        wizard(false).approveGoLive("wiz-w", OPS, "reviewed the evidence and the BAA"),
      );
      expect(err.code).toBe("GO_LIVE_APPROVER_WROTE_BAA");
      expect(await tenantStatus(T_W)).toBe("onboarding");

      // A different operator approves.
      const OTHER_OPS = "a0000000-0000-4000-8000-000000007799";
      await admin.query(`INSERT INTO "user" (id, email) VALUES ($1, 'ops2@wizard.test')`, [
        OTHER_OPS,
      ]);
      const other: PlatformActor = {
        kind: "platform",
        userId: OTHER_OPS,
        membershipId: "b0000000-0000-4000-8000-000000007799",
      };
      const live = await wizard(false).approveGoLive(
        "wiz-w",
        other,
        "reviewed the evidence and the BAA",
      );
      expect(live.goLive.state).toBe("live");
    });

    it("a BAA write runs the advance pass for that tenant at once: the blocked step settles without waiting for the sweep", async () => {
      await attestPlatform(T_S2, "wiz-s2", "account_created", "organisation confirmed");
      await attestPlatform(T_S2, "wiz-s2", "plan_contract", "order form countersigned");
      await advancer()({ tenantAccountId: T_S2, orgId: ORG_S2 });
      expect(await statusOf(T_S2, "baa_executed")).toBe("blocked"); // no BAA yet: an auto step blocks

      const advanced: string[] = [];
      const warned: string[] = [];
      await backend({
        warn: (message, context) => warned.push(`${message} ${JSON.stringify(context)}`),
        advanceOnboarding: async (tenant) => {
          advanced.push(tenant.tenantAccountId);
          await advancer()({
            tenantAccountId: tenant.tenantAccountId,
            orgId: tenant.organizationId,
          });
        },
      }).service.createBaaRecord(OPS_USER, {
        tenantAccountId: T_S2,
        addendumVersion: "v-advance",
        baaStatus: "executed",
        executedOn: "2026-10-01",
        effectiveOn: "2026-10-01",
        expiresOn: "2028-10-01",
        breachNotificationContactEmail: null,
        breachNotificationContactPhone: null,
        documentId: await fileDocument(ORG_S2),
      });

      expect(warned).toEqual([]);
      expect(advanced).toEqual([T_S2]);
      expect(await statusOf(T_S2, "baa_executed")).toBe("done");
      expect(await statusOf(T_S2, "provisioning_complete")).toBe("done");
    });

    it("a BAA register create and update on a LIVE tenant run no onboarding pass: its past-due tasks stay as they are and nothing is emitted", async () => {
      const ORG_LIVE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb10";
      const T_LIVE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb11";
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'wiz-live','wiz-live','wiz-live')",
        [ORG_LIVE],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'active','wiz-live','b@x.test','p@x.test')",
        [T_LIVE, ORG_LIVE],
      );
      // Every task past due: a pass over this tenant WOULD flag them overdue.
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, due_at)
         SELECT $1, $2, key, now() - interval '30 days' FROM onboarding_task_template WHERE retired_at IS NULL`,
        [ORG_LIVE, T_LIVE],
      );
      const tasks = async () =>
        (
          await admin.query(
            "SELECT * FROM onboarding_task WHERE tenant_account_id=$1 ORDER BY template_key",
            [T_LIVE],
          )
        ).rows;
      const onboardingEvents = async () =>
        (
          await admin.query(
            "SELECT event_type FROM outbox_event WHERE organization_id=$1 AND event_type LIKE 'm34.tenant.onboarding%'",
            [ORG_LIVE],
          )
        ).rows;
      const before = await tasks();
      expect(before.length).toBeGreaterThan(0);
      const alertsBefore = alertCalls.length;
      const advanced: string[] = [];
      const live = backend({
        advanceOnboarding: async (tenant) => {
          advanced.push(tenant.tenantAccountId);
          await advancer()({
            tenantAccountId: tenant.tenantAccountId,
            orgId: tenant.organizationId,
          });
        },
      }).service;

      const created = await live.createBaaRecord(OPS_USER, {
        tenantAccountId: T_LIVE,
        addendumVersion: "v-renewal",
        baaStatus: "executed",
        executedOn: "2026-10-01",
        effectiveOn: "2026-10-01",
        expiresOn: "2028-10-01",
        breachNotificationContactEmail: null,
        breachNotificationContactPhone: null,
        documentId: await fileDocument(ORG_LIVE),
      });
      await live.updateBaaRecord(created.id, OPS_USER, { expiresOn: "2029-10-01" });

      expect(advanced).toEqual([T_LIVE, T_LIVE]); // the pass was asked for, and declined: the tenant is live
      expect(await tasks()).toEqual(before);
      expect(await onboardingEvents()).toEqual([]);
      expect(alertCalls.length).toBe(alertsBefore);

      // Control: the same pass over the same tasks, once the tenant is onboarding, does flag them.
      await admin.query("UPDATE tenant_account SET status='onboarding' WHERE id=$1", [T_LIVE]);
      await advancer()({ tenantAccountId: T_LIVE, orgId: ORG_LIVE });
      expect((await onboardingEvents()).map((r) => r.event_type)).toContain(
        "m34.tenant.onboarding_overdue",
      );
      await admin.query("UPDATE tenant_account SET status='active' WHERE id=$1", [T_LIVE]);
    });

    it("an advance failure after a BAA write is logged, never thrown: the write stays", async () => {
      const warnings: string[] = [];
      const created = await backend({
        advanceOnboarding: async () => {
          throw new Error("advance pass unavailable");
        },
        warn: (message) => warnings.push(message),
      }).service.createBaaRecord(OPS_USER, {
        tenantAccountId: T_S2,
        addendumVersion: "v-advance-fails",
        baaStatus: "pending",
        executedOn: null,
        effectiveOn: null,
        expiresOn: null,
        breachNotificationContactEmail: null,
        breachNotificationContactPhone: null,
        documentId: null,
      });
      expect(await baaRow(created.id)).toMatchObject({ baa_status: "pending" });
      expect(warnings).toHaveLength(1);
    });

    it("the grant is narrow: the platform login cannot rewrite the tenant, the version or the officer's attestation", async () => {
      const row = (
        await admin.query(
          `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status)
           VALUES ($1,$2,'v-narrow','pending') RETURNING id`,
          [ORG_S, T_S],
        )
      ).rows[0];
      const login = new Client({
        connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
      });
      await login.connect();
      try {
        for (const set of [
          "attested_at = now()",
          `compliance_officer_attestation_membership_id = '${OPS_MEMBERSHIP}'`,
          `organization_id = '${ORG_A}'`,
          "addendum_version = 'v9'",
          "subcontractor_disclosure_set = '[]'::jsonb",
        ]) {
          await expect(
            login.query(`UPDATE platform_tenant_baa_record SET ${set} WHERE id = $1`, [row.id]),
            set,
          ).rejects.toMatchObject({ code: "42501" });
        }
      } finally {
        await login.end();
      }
    });
  });

  describe("smoke-test gaps: designating a new tenant's compliance officer", () => {
    const ORG_O = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
    const T_O = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
    const ORG_NR = "cccccccc-cccc-4ccc-8ccc-cccccccccc03"; // an organization that has no compliance_officer role row
    const T_NR = "cccccccc-cccc-4ccc-8ccc-cccccccccc04";
    const REASON = "customer named its administrator as the compliance officer";
    let adminO: TenantActor;
    let secondAdminO: TenantActor;
    let adminNr: TenantActor;
    const bound: Array<[string, string]> = [];
    const withBinder = () =>
      wizard(false, {
        bindComplianceOfficerRole: createComplianceOfficerRoleBinder(app.db, (org, user) =>
          bound.push([org, user]),
        ),
      });
    const grants = async (membershipId: string) =>
      (
        await admin.query(
          `SELECT r.key, mr.granted_by, mr.expires_at, mr.organization_id FROM membership_role mr
             JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = $1 AND r.key = 'compliance_officer'`,
          [membershipId],
        )
      ).rows;
    const officerOf = async (tenant: string) =>
      (
        await admin.query(
          "SELECT compliance_officer_membership_id AS m FROM tenant_account WHERE id=$1",
          [tenant],
        )
      ).rows[0].m as string | null;

    beforeAll(async () => {
      for (const [org, tenant, slug] of [
        [ORG_O, T_O, "wiz-o"],
        [ORG_NR, T_NR, "wiz-nr"],
      ] as const) {
        await admin.query(
          "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
          [org, slug],
        );
        await admin.query(
          "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
          [tenant, org, slug],
        );
      }
      // The org's role rows exist (provisioning materializes them); nobody holds compliance_officer yet.
      await person(ORG_O, "seed-officer-o", ["compliance_officer"]);
      await admin.query("DELETE FROM membership_role WHERE membership_id = $1", [
        memberships["seed-officer-o"],
      ]);
      adminO = await person(ORG_O, "admin-o", ["org_admin"]);
      secondAdminO = await person(ORG_O, "admin-o2", ["org_admin"]);
      adminNr = await person(ORG_NR, "admin-nr", ["org_admin"]);
    }, 60_000);

    it("the tenant's own route stays strict: its org_admin cannot designate a member who lacks the role", async () => {
      const err = await refusal(
        withBinder().setComplianceOfficer(adminO, ORG_O, adminO.membershipId),
      );
      expect(err.code).toBe("COMPLIANCE_OFFICER_LACKS_ROLE");
      expect(await grants(adminO.membershipId)).toEqual([]);
      expect(await officerOf(T_O)).toBeNull();
    });

    it("the platform route binds the role on the tenant's RLS scope, designates the member, and audits operator, organisation and reason", async () => {
      bound.length = 0;
      const out = await withBinder().setComplianceOfficerPlatform(
        "wiz-o",
        OPS,
        adminO.membershipId,
        REASON,
      );
      expect(out).toEqual({ complianceOfficerMembershipId: adminO.membershipId });

      expect(await officerOf(T_O)).toBe(adminO.membershipId);
      expect(await grants(adminO.membershipId)).toEqual([
        {
          key: "compliance_officer",
          granted_by: OPS_USER,
          expires_at: null,
          organization_id: ORG_O,
        },
      ]);
      expect(bound).toEqual([[ORG_O, adminO.userId]]);

      const role = await admin.query(
        `SELECT actor_user_id, organization_id, after FROM audit_event
          WHERE event_type='m3.role.assigned' AND resource_id=$1 ORDER BY created_at DESC LIMIT 1`,
        [adminO.membershipId],
      );
      expect(role.rows[0]).toMatchObject({
        actor_user_id: OPS_USER,
        organization_id: ORG_O,
        after: {
          roleKey: "compliance_officer",
          assignedBy: "platform_ops",
          operatorUserId: OPS_USER,
          operatorMembershipId: OPS_MEMBERSHIP,
          tenantAccountId: T_O,
          reason: REASON,
        },
      });
      const assigned = await admin.query(
        `SELECT context FROM audit_event WHERE event_type='m34.onboarding.compliance_officer_assigned' AND resource_id=$1`,
        [T_O],
      );
      expect(assigned.rows[0].context).toMatchObject({
        operatorUserId: OPS_USER,
        organizationId: ORG_O,
        reason: REASON,
        roleBoundByOperator: "true",
      });
    });

    it("a repeat assignment binds nothing new", async () => {
      bound.length = 0;
      await withBinder().setComplianceOfficerPlatform("wiz-o", OPS, adminO.membershipId, REASON);
      expect(bound).toEqual([]);
      expect(await grants(adminO.membershipId)).toHaveLength(1);
    });

    it("binds only while the tenant is onboarding: once it is live the platform route needs the role already", async () => {
      await admin.query("UPDATE tenant_account SET status='active' WHERE id=$1", [T_O]);
      try {
        const err = await refusal(
          withBinder().setComplianceOfficerPlatform(
            "wiz-o",
            OPS,
            secondAdminO.membershipId,
            REASON,
          ),
        );
        expect(err.code).toBe("COMPLIANCE_OFFICER_LACKS_ROLE");
        expect(await grants(secondAdminO.membershipId)).toEqual([]);
      } finally {
        await admin.query("UPDATE tenant_account SET status='onboarding' WHERE id=$1", [T_O]);
      }
    });

    it("never reaches across tenants: another organization's member is refused and keeps no grant", async () => {
      const err = await refusal(
        withBinder().setComplianceOfficerPlatform("wiz-o", OPS, strangerB.membershipId, REASON),
      );
      expect(err.code).toBe("COMPLIANCE_OFFICER_NOT_A_MEMBER");
      // The binder itself, as the NOBYPASSRLS tenant role, refuses a membership of another org too.
      const bind = createComplianceOfficerRoleBinder(app.db);
      await expect(
        bind({
          organizationId: ORG_O,
          tenantAccountId: T_O,
          membershipId: strangerB.membershipId,
          operator: { userId: OPS_USER, membershipId: OPS_MEMBERSHIP },
          reason: REASON,
        }),
      ).rejects.toMatchObject({ code: "COMPLIANCE_OFFICER_NOT_A_MEMBER" });
      expect(await grants(strangerB.membershipId)).toEqual([]);
    });

    it("review fix: the unbinder expires a grant the assignment bound (history kept, audited), and does nothing for a member without one", async () => {
      const bind = createComplianceOfficerRoleBinder(app.db);
      const unbind = createComplianceOfficerRoleUnbinder(app.db, (org, user) =>
        bound.push([org, user]),
      );
      const input = {
        organizationId: ORG_O,
        tenantAccountId: T_O,
        membershipId: secondAdminO.membershipId,
        operator: { userId: OPS_USER, membershipId: OPS_MEMBERSHIP },
        reason: REASON,
      };
      await bind(input);
      expect(await grants(secondAdminO.membershipId)).toHaveLength(1);

      bound.length = 0;
      await unbind(input);
      const rows = (
        await admin.query(
          `SELECT mr.expires_at FROM membership_role mr JOIN role r ON r.id = mr.role_id
            WHERE mr.membership_id = $1 AND r.key = 'compliance_officer'`,
          [secondAdminO.membershipId],
        )
      ).rows;
      expect(rows).toHaveLength(1); // expired, never deleted
      expect(new Date(rows[0].expires_at).getTime()).toBeLessThanOrEqual(Date.now());
      expect(bound).toEqual([[ORG_O, secondAdminO.userId]]);
      const audit = await admin.query(
        `SELECT actor_user_id, after FROM audit_event WHERE event_type='m3.role.revoked' AND resource_id=$1`,
        [secondAdminO.membershipId],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].actor_user_id).toBe(OPS_USER);
      expect(audit.rows[0].after).toMatchObject({
        roleKey: "compliance_officer",
        revokedBy: "platform_ops",
      });

      bound.length = 0;
      await unbind(input); // nothing live to expire: a no-op, no second audit row
      expect(bound).toEqual([]);
      expect(
        (
          await admin.query(
            `SELECT 1 FROM audit_event WHERE event_type='m3.role.revoked' AND resource_id=$1`,
            [secondAdminO.membershipId],
          )
        ).rowCount,
      ).toBe(1);
    });

    it("an organization with no compliance_officer role is refused with a typed 422 and nothing is bound", async () => {
      const err = await refusal(
        withBinder().setComplianceOfficerPlatform("wiz-nr", OPS, adminNr.membershipId, REASON),
      );
      expect(err.code).toBe("COMPLIANCE_OFFICER_ROLE_UNAVAILABLE");
      expect(err.statusCode).toBe(422);
      expect(await officerOf(T_NR)).toBeNull();
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM membership_role WHERE organization_id=$1",
            [ORG_NR],
          )
        ).rows[0].n,
      ).toBe(1); // admin-nr's own org_admin grant only
    });
  });

  describe("review fix H2: ChartWarden platform staff are never the compliance officer or the go-live attester", () => {
    const ORG_S = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01";
    const T_S = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02";
    const ORG_HOME = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee03"; // the operators' home organization
    const REASON = "customer named its administrator as the compliance officer";
    let adminS: TenantActor;
    let audienceBound: TenantActor; // an operator bound to platform_alert_audience in the tenant, holding compliance_officer
    let homeHolder: TenantActor; // a plain tenant membership whose USER holds platform_ops at home
    let opsOwn: TenantActor; // the acting operator's own membership in the tenant
    const grants = async (membershipId: string) =>
      (
        await admin.query(
          `SELECT r.key FROM membership_role mr JOIN role r ON r.id = mr.role_id
            WHERE mr.membership_id = $1 AND r.key = 'compliance_officer'`,
          [membershipId],
        )
      ).rows;
    const withBinder = () =>
      wizard(false, { bindComplianceOfficerRole: createComplianceOfficerRoleBinder(app.db) });
    const platformRole = async (key: string): Promise<string> =>
      (
        await admin.query(
          `INSERT INTO role (organization_id, key, name, category, scope_level)
           VALUES (NULL, $1, $1, 'platform_staff', 'organization')
           ON CONFLICT (key) WHERE organization_id IS NULL DO UPDATE SET name = excluded.name RETURNING id`,
          [key],
        )
      ).rows[0].id as string;

    beforeAll(async () => {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'h2-tenant','h2-tenant','h2-tenant'), ($2,'h2-home','h2-home','h2-home')",
        [ORG_S, ORG_HOME],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding','h2-tenant','b@x.test','p@x.test')",
        [T_S, ORG_S],
      );
      adminS = await person(ORG_S, "admin-s", ["org_admin"]);
      await person(ORG_S, "seed-officer-s", ["compliance_officer"]); // materializes the org's role rows
      await admin.query("DELETE FROM membership_role WHERE membership_id = $1", [
        memberships["seed-officer-s"],
      ]);
      audienceBound = await person(ORG_S, "colleague-s", ["compliance_officer"]);
      homeHolder = await person(ORG_S, "home-holder-s", ["org_admin"]);
      // The operators: platform_ops at home (platform-owned role row), audience-bound in the tenant.
      const platformOps = await platformRole("platform_ops");
      const audience = await platformRole("platform_alert_audience");
      await admin.query(
        "INSERT INTO membership_role (organization_id, membership_id, role_id) VALUES ($1,$2,$3)",
        [ORG_S, audienceBound.membershipId, audience],
      );
      for (const user of [audienceBound.userId, homeHolder.userId, OPS_USER]) {
        const home = (
          await admin.query(
            `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
            [user, ORG_HOME],
          )
        ).rows[0].id as string;
        await admin.query(
          "INSERT INTO membership_role (organization_id, membership_id, role_id) VALUES ($1,$2,$3)",
          [ORG_HOME, home, platformOps],
        );
      }
      // The acting operator also has a plain membership in the tenant (every operator does).
      const own = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [OPS_USER, ORG_S],
        )
      ).rows[0].id as string;
      opsOwn = { kind: "tenant", userId: OPS_USER, membershipId: own, roles: [] };
    }, 60_000);

    it("the platform route refuses the operator's own membership, an audience-bound colleague and a home-org platform role holder, and binds nothing", async () => {
      for (const member of [opsOwn, audienceBound, homeHolder]) {
        const err = await refusal(
          withBinder().setComplianceOfficerPlatform("h2-tenant", OPS, member.membershipId, REASON),
        );
        expect(err.code, member.membershipId).toBe("COMPLIANCE_OFFICER_PLATFORM_STAFF");
        expect(err.statusCode).toBe(422);
        expect(await grants(member.membershipId), member.membershipId).toEqual(
          member === audienceBound ? [{ key: "compliance_officer" }] : [],
        );
      }
      const officer = await admin.query(
        "SELECT compliance_officer_membership_id AS m FROM tenant_account WHERE id=$1",
        [T_S],
      );
      expect(officer.rows[0].m).toBeNull();
    });

    it("the real binder refuses the same members on its own, as the tenant role", async () => {
      const bind = createComplianceOfficerRoleBinder(app.db);
      for (const member of [opsOwn, homeHolder]) {
        await expect(
          bind({
            organizationId: ORG_S,
            tenantAccountId: T_S,
            membershipId: member.membershipId,
            operator: { userId: OPS_USER, membershipId: OPS_MEMBERSHIP },
            reason: REASON,
          }),
        ).rejects.toMatchObject({ code: "COMPLIANCE_OFFICER_PLATFORM_STAFF", statusCode: 422 });
        expect(await grants(member.membershipId)).toEqual([]);
      }
    });

    it("the tenant route refuses platform staff even when they already hold the role, on the tenant role's own holder read", async () => {
      const err = await refusal(
        wizard(false).setComplianceOfficer(adminS, ORG_S, audienceBound.membershipId),
      );
      expect(err.code).toBe("COMPLIANCE_OFFICER_PLATFORM_STAFF");
    });

    it("a platform operator who already holds the role and is the assigned officer cannot attest go-live", async () => {
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [ORG_S, T_S],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [ORG_S, T_S, await fileDocument(ORG_S)],
      );
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_S, audienceBound.membershipId],
      );
      const err = await refusal(wizard(false).attestGoLive(audienceBound, ORG_S, "ready"));
      expect(err.code).toBe("COMPLIANCE_OFFICER_PLATFORM_STAFF");
      expect(
        (
          await admin.query("SELECT 1 FROM tenant_go_live_attestation WHERE tenant_account_id=$1", [
            T_S,
          ])
        ).rowCount,
      ).toBe(0);
    });

    it("an attestation whose attester is now platform staff is stale at approval, read on the platform pool", async () => {
      const ordinary = await person(ORG_S, "ordinary-officer-s", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_S, ordinary.membershipId],
      );
      await wizard(false).attestGoLive(ordinary, ORG_S, "ready");
      const platformOps = await platformRole("platform_ops");
      const home = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [ordinary.userId, ORG_HOME],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership_role (organization_id, membership_id, role_id) VALUES ($1,$2,$3)",
        [ORG_HOME, home, platformOps],
      );
      const err = await refusal(
        wizard(false).approveGoLive("h2-tenant", OPS, "reviewed the evidence and the BAA"),
      );
      expect(err.code).toBe("GO_LIVE_ATTESTATION_STALE");
      expect(err.details?.map((d) => d.code)).toEqual(["attester_platform_staff"]);
      expect(await tenantStatus(T_S)).toBe("onboarding");
    });
  });

  describe("review fix L3 / security M3: the org-profile write is one transaction with its status check and the attestation void", () => {
    const ORG_P = "ffffffff-ffff-4fff-8fff-ffffffffff11";
    const T_P = "ffffffff-ffff-4fff-8fff-ffffffffff12";
    let adminP: TenantActor;
    let officerP: TenantActor;
    const displayName = async () =>
      (await admin.query("SELECT display_name FROM organization WHERE id=$1", [ORG_P])).rows[0]
        .display_name as string;

    beforeAll(async () => {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'l3-profile','l3-profile','Before')",
        [ORG_P],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding','l3-profile','b@x.test','p@x.test')",
        [T_P, ORG_P],
      );
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [ORG_P, T_P],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [ORG_P, T_P, await fileDocument(ORG_P)],
      );
      adminP = await person(ORG_P, "admin-p", ["org_admin"]);
      officerP = await person(ORG_P, "officer-p", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_P, officerP.membershipId],
      );
    }, 60_000);

    it("an edit that waits behind an activation re-reads the status under the lock and is refused, writing nothing", async () => {
      const holder = new Client({ connectionString: DB_URL });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        // go-live approval's lock: EXCLUSIVE on the same key the onboarding-data writes and this edit take SHARED
        await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
          `tenant-onboarding:${ORG_P}`,
        ]);
        const racing = wizard(false)
          .setOrgProfile(adminP, ORG_P, { displayName: "Racing Edit" })
          .then(
            () => null,
            (e) => e as ChartWardenError,
          );
        await new Promise((resolve) => setTimeout(resolve, 400)); // it is now parked on the shared lock
        await holder.query("UPDATE tenant_account SET status='active' WHERE id=$1", [T_P]);
        await holder.query("COMMIT");
        const refused = await racing;
        expect(refused?.code).toBe("TENANT_NOT_ONBOARDING");
        expect(await displayName()).toBe("Before");
      } finally {
        await holder.end();
        await admin.query("UPDATE tenant_account SET status='onboarding' WHERE id=$1", [T_P]);
      }
    });

    it("an edit voids the pending attestation in the same transaction, as the real tenant and platform roles", async () => {
      await wizard(false).attestGoLive(officerP, ORG_P, "ready");
      await wizard(false).setOrgProfile(adminP, ORG_P, { displayName: "After Tenant Edit" });
      const row = (
        await admin.query(
          "SELECT status, revoke_reason, revoked_by_user_id FROM tenant_go_live_attestation WHERE tenant_account_id=$1 ORDER BY created_at DESC LIMIT 1",
          [T_P],
        )
      ).rows[0];
      expect(row).toMatchObject({
        status: "revoked",
        revoke_reason: "onboarding data changed after attestation",
        revoked_by_user_id: adminP.userId,
      });
      expect(await displayName()).toBe("After Tenant Edit");
      expect(await statusOf(T_P, "go_live_checklist_complete")).toBe("pending");

      await wizard(false).attestGoLive(officerP, ORG_P, "ready again");
      await wizard(false).setOrgProfilePlatform("l3-profile", OPS, {
        orgTimezone: "America/Chicago",
      });
      const second = (
        await admin.query(
          "SELECT status, revoked_by_user_id, revoked_by_membership_id FROM tenant_go_live_attestation WHERE tenant_account_id=$1 ORDER BY created_at DESC LIMIT 1",
          [T_P],
        )
      ).rows[0];
      expect(second).toMatchObject({
        status: "revoked",
        revoked_by_user_id: OPS_USER,
        // the operator's membership is in their home organisation, so only their user is recorded
        revoked_by_membership_id: null,
      });
    });
  });

  describe("re-review fixes: lock order, the activation re-check, ai_safety_owner, and the organization's names", () => {
    const ORG_R2 = "ffffffff-ffff-4fff-8fff-ffffffffff21";
    const T_R2 = "ffffffff-ffff-4fff-8fff-ffffffffff22";
    const ORG_DL = "ffffffff-ffff-4fff-8fff-ffffffffff23";
    const T_DL = "ffffffff-ffff-4fff-8fff-ffffffffff24";
    const ORG_V = "ffffffff-ffff-4fff-8fff-ffffffffff25";
    const T_V = "ffffffff-ffff-4fff-8fff-ffffffffff26";
    let adminR2: TenantActor;
    let officerR2: TenantActor;
    let officerDl: TenantActor;
    let officerV: TenantActor;
    let otherV: TenantActor;

    const readyTenant = async (org: string, tenant: string, slug: string) => {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,'Before')",
        [org, slug],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
        [tenant, org, slug],
      );
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [org, tenant],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [org, tenant, await fileDocument(org)],
      );
    };
    const pendingAttestation = async (org: string) =>
      (
        await admin.query(
          "SELECT status, revoke_reason, revoked_by_user_id, revoked_by_membership_id FROM tenant_go_live_attestation WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 1",
          [org],
        )
      ).rows[0] as {
        status: string;
        revoke_reason: string | null;
        revoked_by_user_id: string | null;
        revoked_by_membership_id: string | null;
      };
    const writeScope = () =>
      createOrgDataWriteScope(
        app.db,
        async (tx, scope) => {
          await voidPendingGoLiveForDataChange(tx, {
            organizationId: scope.organizationId,
            revokedByUserId: scope.userId,
            revokedByMembershipId: scope.membershipId,
          });
        },
        async (tx, scope) => {
          await lockTenantOnboardingShared(tx, scope.organizationId);
        },
      );

    beforeAll(async () => {
      await readyTenant(ORG_R2, T_R2, "rr-scope");
      adminR2 = await person(ORG_R2, "admin-r2", ["org_admin"]);
      officerR2 = await person(ORG_R2, "officer-r2", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_R2, officerR2.membershipId],
      );
      await readyTenant(ORG_DL, T_DL, "rr-lock");
      officerDl = await person(ORG_DL, "officer-dl", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_DL, officerDl.membershipId],
      );
      await readyTenant(ORG_V, T_V, "rr-reassign");
      officerV = await person(ORG_V, "officer-v", ["compliance_officer"]);
      otherV = await person(ORG_V, "officer-v2", ["compliance_officer"]);
    }, 60_000);

    it("M1: PATCH /orgs/:id's write (the organization's names) voids a pending attestation in the same transaction, for the tenant admin and for an operator, and rolls back with a failing write", async () => {
      await wizard(false).attestGoLive(officerR2, ORG_R2, "ready");
      const names = await writeScope()(
        { organizationId: ORG_R2, userId: adminR2.userId, membershipId: adminR2.membershipId },
        (stores) => stores.updateOrganization(ORG_R2, { displayName: "After Tenant Edit" }),
      );
      expect(names?.displayName).toBe("After Tenant Edit");
      expect(await pendingAttestation(ORG_R2)).toMatchObject({
        status: "revoked",
        revoke_reason: "onboarding data changed after attestation",
        revoked_by_user_id: adminR2.userId,
        revoked_by_membership_id: adminR2.membershipId,
      });

      // an operator: their membership is in their HOME organisation, so only the user is recorded (the policy would refuse it)
      await wizard(false).attestGoLive(officerR2, ORG_R2, "ready again");
      await writeScope()(
        { organizationId: ORG_R2, userId: OPS_USER, membershipId: OPS_MEMBERSHIP },
        (stores) => stores.updateOrganization(ORG_R2, { legalName: "Operator Corrected LLC" }),
      );
      expect(await pendingAttestation(ORG_R2)).toMatchObject({
        status: "revoked",
        revoked_by_user_id: OPS_USER,
        revoked_by_membership_id: null,
      });

      // a write that fails after the store call rolls the void back with it
      await wizard(false).attestGoLive(officerR2, ORG_R2, "ready a third time");
      await expect(
        writeScope()(
          { organizationId: ORG_R2, userId: adminR2.userId, membershipId: adminR2.membershipId },
          async (stores) => {
            await stores.updateOrganization(ORG_R2, { displayName: "Rolled Back" });
            throw new Error("the write failed after the store call");
          },
        ),
      ).rejects.toThrow("the write failed after the store call");
      expect(await pendingAttestation(ORG_R2)).toMatchObject({ status: "pending" });
      expect(
        (await admin.query("SELECT display_name FROM organization WHERE id=$1", [ORG_R2])).rows[0]
          .display_name,
      ).toBe("After Tenant Edit");
    });

    it("M2: an approval waiting behind a data writer's shared lock does not deadlock with it; the writer voids, the approval then refuses", async () => {
      await wizard(false).attestGoLive(officerDl, ORG_DL, "ready");
      const writer = new Client({ connectionString: DB_URL });
      await writer.connect();
      try {
        await writer.query("BEGIN");
        // what an onboarding-data write holds from before its status read until it commits
        await writer.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))", [
          `tenant-onboarding:${ORG_DL}`,
        ]);
        const approving = wizard(false)
          .approveGoLive("rr-lock", OPS, "reviewed the evidence and the BAA")
          .then(
            () => null,
            (e) => e as ChartWardenError,
          );
        await new Promise((resolve) => setTimeout(resolve, 600)); // the approval is now parked on the exclusive lock
        // The writer now updates the attestation row. If the approval had row-locked it first (the old order) this is a
        // deadlock: the approval waits for our shared lock, we wait for its row lock, and Postgres aborts one of us (40P01).
        await writer.query(
          `UPDATE tenant_go_live_attestation SET status='revoked', revoked_by_user_id=$1, revoked_at=now(),
                  revoke_reason='onboarding data changed after attestation'
            WHERE organization_id=$2 AND status='pending'`,
          [OPS_USER, ORG_DL],
        );
        await writer.query("COMMIT");
        const refused = await approving;
        expect(refused?.code).toBe("GO_LIVE_NOT_ATTESTED");
        expect(await tenantStatus(T_DL)).toBe("onboarding");
      } finally {
        await writer.end();
      }
    }, 30_000);

    it("L5: activation re-checks, under the lock, that the attester is still the assigned officer", async () => {
      await admin.query(
        `INSERT INTO tenant_go_live_attestation (organization_id, tenant_account_id, status, attested_by_membership_id, attested_by_user_id,
           approved_by_membership_id, approved_by_user_id, approved_at, approval_reason)
         VALUES ($1,$2,'approved',$3,$4,$5,$6,now(),'reviewed the evidence and the BAA')`,
        [ORG_V, T_V, officerV.membershipId, officerV.userId, OPS_MEMBERSHIP, OPS_USER],
      );
      await admin.query("UPDATE onboarding_task SET status='done' WHERE tenant_account_id=$1", [
        T_V,
      ]);
      const activate = () =>
        withPlatformContext(
          platform.db,
          { jobId: JOB_ID, reason: "live: activation re-check", crossTenant: true },
          m34PlatformBypassAuditor,
          (tx) =>
            backend().activateApprovedTenant(tx, {
              tenant: {
                tenantAccountId: T_V,
                organizationId: ORG_V,
                orgSlug: "rr-reassign",
                status: "onboarding",
                legalBusinessName: "rr-reassign",
                complianceOfficerMembershipId: officerV.membershipId,
              },
              actor: OPS,
              reason: "reviewed the evidence and the BAA",
              tasksCompleted: 1,
              tasksSkipped: 0,
            }),
        );

      // the officer was reassigned after the attestation: the activation refuses and the transaction rolls back
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_V, otherV.membershipId],
      );
      const stale = await refusal(activate());
      expect(stale.code).toBe("GO_LIVE_ATTESTATION_STALE");
      expect(await tenantStatus(T_V)).toBe("onboarding");

      // the attester is the assigned officer: it activates
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_V, officerV.membershipId],
      );
      await activate();
      expect(await tenantStatus(T_V)).toBe("active");
    });

    it("L2: a person holding only the platform-owned ai_safety_owner role is platform staff (migration 1333), reported by the holder reader and refused as an officer", async () => {
      const ORG_HOME2 = "ffffffff-ffff-4fff-8fff-ffffffffff27";
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'rr-home','rr-home','rr-home')",
        [ORG_HOME2],
      );
      const safety = await person(ORG_R2, "ai-safety-r2", ["org_admin"]);
      const role = (
        await admin.query(
          `INSERT INTO role (organization_id, key, name, category, scope_level)
           VALUES (NULL, 'ai_safety_owner', 'ai_safety_owner', 'platform_staff', 'organization')
           ON CONFLICT (key) WHERE organization_id IS NULL DO UPDATE SET name = excluded.name RETURNING id`,
        )
      ).rows[0].id as string;
      const home = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [safety.userId, ORG_HOME2],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership_role (organization_id, membership_id, role_id) VALUES ($1,$2,$3)",
        [ORG_HOME2, home, role],
      );
      const holders = await platform.db.execute<{ user_id: string }>(
        sql`SELECT user_id FROM m34_platform_role_holders(ARRAY['ai_safety_owner']::text[])`,
      );
      expect(holders.rows.map((r) => r.user_id)).toContain(safety.userId);
      const err = await refusal(
        wizard(false).setComplianceOfficerPlatform(
          "rr-scope",
          OPS,
          safety.membershipId,
          "customer named this person its officer",
        ),
      );
      expect(err.code).toBe("COMPLIANCE_OFFICER_PLATFORM_STAFF");
    });
  });

  describe("review fix M3: a go-live whose organization activation failed is recoverable", () => {
    const ORG_R = "ffffffff-ffff-4fff-8fff-ffffffffff01";
    const T_R = "ffffffff-ffff-4fff-8fff-ffffffffff02";
    const ORG_Q = "ffffffff-ffff-4fff-8fff-ffffffffff03";
    const T_Q = "ffffffff-ffff-4fff-8fff-ffffffffff04";
    let officerR: TenantActor;
    const orgStatus = async (org: string) =>
      (await admin.query("SELECT status FROM organization WHERE id=$1", [org])).rows[0]
        .status as string;
    const sweepDeps = () => ({ platformDb: platform.db, auditBypass: m34PlatformBypassAuditor });
    const activator = () =>
      createOrganizationActivator(app.db, createOnboardingTenantReader(app.db));

    beforeAll(async () => {
      registerPlatformJob("m34.platform_ops");
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'m3-recover','m3-recover','m3-recover'), ($2,'m1-baa-pick','m1-baa-pick','m1-baa-pick')",
        [ORG_R, ORG_Q],
      );
      for (const [org, tenant, slug] of [
        [ORG_R, T_R, "m3-recover"],
        [ORG_Q, T_Q, "m1-baa-pick"],
      ] as const) {
        await admin.query(
          "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
          [tenant, org, slug],
        );
        await admin.query(
          `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
           SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
             FROM onboarding_task_template WHERE retired_at IS NULL`,
          [org, tenant],
        );
        await admin.query(
          `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
           VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
          [org, tenant, await fileDocument(org)],
        );
      }
      officerR = await person(ORG_R, "officer-r", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_R, officerR.membershipId],
      );
    }, 60_000);

    it("a first approval whose organization activation fails leaves the tenant live and the organization `created`; repeating the approval opens it", async () => {
      await wizard(false).attestGoLive(officerR, ORG_R, "ready");
      const failing = wizard(false, {
        activateOrganization: async () => {
          throw new Error("organization update unavailable");
        },
      });
      const err = await refusal(
        failing.approveGoLive("m3-recover", OPS, "reviewed the evidence and the BAA"),
      );
      expect(err.code).toBe("ORGANIZATION_ACTIVATION_FAILED");
      expect(err.statusCode).toBe(503);
      expect(await tenantStatus(T_R)).toBe("active");
      expect(await orgStatus(ORG_R)).toBe("created");

      const repeat = wizard(false, {
        activateOrganization: async ({ organizationId, operator, reason }) => {
          await activator()(organizationId, {
            reason: `go-live approved: ${reason}`,
            actorUserId: operator.userId,
            actorMembershipId: operator.membershipId,
          });
        },
      });
      const view = await repeat.approveGoLive(
        "m3-recover",
        OPS,
        "completing the organization activation",
      );
      expect(view.goLive.state).toBe("live");
      expect(await orgStatus(ORG_R)).toBe("active");
      // the tenant was activated once and the attestation was approved once
      const approved = await admin.query(
        "SELECT count(*)::int AS n FROM tenant_go_live_attestation WHERE tenant_account_id=$1 AND status='approved'",
        [T_R],
      );
      expect(approved.rows[0].n).toBe(1);
    });

    it("the daily reconcile opens an organization still `created` whose tenant is active with an approved go-live, audited, and leaves live ones alone", async () => {
      await admin.query("UPDATE organization SET status='created' WHERE id=$1", [ORG_R]);
      const listed = await listPendingOrganizationActivations(sweepDeps());
      // Earlier suites in this file approved go-lives without opening their organizations: those are pending too.
      expect(listed.map((p) => p.organizationId)).toContain(ORG_R);
      expect(listed.find((p) => p.organizationId === ORG_R)).toMatchObject({
        tenantAccountId: T_R,
        approvedByUserId: OPS_USER,
      });

      const result = await runOrganizationActivationReconcile({
        listPending: () => listPendingOrganizationActivations(sweepDeps()),
        activate: async (input) => {
          await activator()(input.organizationId, {
            reason: input.reason,
            actorUserId: input.operatorUserId,
            actorMembershipId: input.operatorMembershipId,
          });
        },
        recordReconciled: (entry) => recordOrganizationActivationReconciled(sweepDeps(), entry),
      });
      expect(result).toEqual({ pending: listed.length, activated: listed.length, failed: 0 });
      expect(await orgStatus(ORG_R)).toBe("active");
      const audit = await admin.query(
        "SELECT context FROM audit_event WHERE event_type='m34.onboarding.organization_activation_reconciled' AND resource_id=$1",
        [T_R],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].context).toMatchObject({ organizationId: ORG_R, actor: "system" });
      // nothing left to do on the next tick
      expect(await listPendingOrganizationActivations(sweepDeps())).toEqual([]);
    });

    it("review fix M1: an undated pending renewal does not hide the executed BAA from the advance sweep", async () => {
      // `ORDER BY executed_on DESC` puts the undated pending row FIRST in Postgres; the sweep used rows[0] and read it as
      // "not executed", so the BAA step stuck. The governing BAA is the newest DATED one.
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status)
         VALUES ($1,$2,'v2','pending')`,
        [ORG_Q, T_Q],
      );
      await admin.query(
        "UPDATE onboarding_task SET status='pending' WHERE tenant_account_id=$1 AND template_key IN ('baa_executed','provisioning_complete')",
        [T_Q],
      );
      await advancer()({ tenantAccountId: T_Q, orgId: ORG_Q });
      expect(await statusOf(T_Q, "baa_executed")).toBe("done");
    });
  });

  describe("smoke-test gaps: a new tenant's first admin during onboarding (organization still `created`)", () => {
    const ORG_G = "dddddddd-dddd-4ddd-8ddd-dddddddddd01";
    const T_G = "dddddddd-dddd-4ddd-8ddd-dddddddddd02";
    const ORG_X = "dddddddd-dddd-4ddd-8ddd-dddddddddd03"; // a created organization nobody provisioned: no tenant account
    const ORG_Y = "dddddddd-dddd-4ddd-8ddd-dddddddddd04"; // created, but its tenant is suspended
    const T_Y = "dddddddd-dddd-4ddd-8ddd-dddddddddd05";
    let adminG: TenantActor;
    let officerG: TenantActor;
    const orgStatus = async (org: string) =>
      (await admin.query("SELECT status FROM organization WHERE id=$1", [org])).rows[0]
        .status as string;

    const stage = createOrganizationStageReader(() =>
      createOrganizationStatusReader(app.db)(ORG_G),
    );
    const readerFor = (org: string) =>
      createOrganizationStageReader(() => createOrganizationStatusReader(app.db)(org));

    /** The real authenticate hook, a stub session, the REAL organization-status reader on the real tenant role. */
    const hookFor = (org: string, reader: ReturnType<typeof readerFor>, user: TenantActor) => {
      const actor: ResolvedActor = {
        userId: user.userId,
        membershipId: user.membershipId,
        organizationId: org,
        roles: [...user.roles],
        providerEntityIds: [],
        locationIds: [],
        sessionClass: "staff",
        portalAccountId: null,
        sessionPatientId: null,
        deviceAttestation: null,
        externalActorId: null,
      };
      return createSessionAuthenticate({
        getSnapshot: async () => ({
          sessionId: "s-1",
          userId: user.userId,
          activeOrganizationId: org,
        }),
        getResolver: () => ({
          resolveActor: async () => actor,
          resolveStepUpState: async () => null,
          resolveStepUpPolicy: async () => ({
            qualifyingFactors: STEP_UP_POLICY.qualifyingFactors,
            maxAgeSec: STEP_UP_POLICY.defaultMaxAgeSec,
          }),
        }),
        organizationStage: reader,
        noteClosureGate: liveNoteClosureGate,
      });
    };
    const req = (method: string, url: string, template?: string) =>
      ({
        method,
        url,
        // Fastify sets the matched route template before the onRequest hooks run; the gate decides on it.
        routeOptions: { url: template ?? url.split("?")[0] },
        headers: {},
        context: {
          userId: "",
          organizationId: "",
          roles: [],
          providerEntityIds: [],
          locationIds: [],
          attributes: {},
        },
      }) as unknown as FastifyRequest;

    beforeAll(async () => {
      // G: a tenant ready to go live (every gating step done, a long BAA, an assigned officer) whose organization is `created`.
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'wiz-g','wiz-g','wiz-g')",
        [ORG_G],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding','wiz-g','b@x.test','p@x.test')",
        [T_G, ORG_G],
      );
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [ORG_G, T_G],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [ORG_G, T_G, await fileDocument(ORG_G)],
      );
      adminG = await person(ORG_G, "admin-g", ["org_admin"]);
      officerG = await person(ORG_G, "officer-g", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_G, officerG.membershipId],
      );
      // X and Y: created organizations that must NOT be admitted.
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'wiz-x','wiz-x','wiz-x'), ($2,'wiz-y','wiz-y','wiz-y')",
        [ORG_X, ORG_Y],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'suspended','wiz-y','b@x.test','p@x.test')",
        [T_Y, ORG_Y],
      );
    }, 60_000);

    it("the onboarding-tenant fact, read as the tenant role, is true only for a provisioning or onboarding tenant of that organization", async () => {
      const reader = createOnboardingTenantReader(app.db);
      expect(await reader.isOnboarding(ORG_G)).toBe(true);
      expect(await reader.isOnboarding(ORG_X)).toBe(false); // no tenant account
      expect(await reader.isOnboarding(ORG_Y)).toBe(false); // suspended tenant
      expect(await reader.isOnboarding("00000000-0000-4000-8000-000000000000")).toBe(false);
      await admin.query("UPDATE tenant_account SET status='provisioning' WHERE id=$1", [T_G]);
      try {
        expect(await reader.isOnboarding(ORG_G)).toBe(true);
      } finally {
        await admin.query("UPDATE tenant_account SET status='onboarding' WHERE id=$1", [T_G]);
      }
    });

    it("while the organization is created, the admin's session reaches the onboarding routes and is refused every clinical route", async () => {
      expect(await orgStatus(ORG_G)).toBe("created");
      const hook = hookFor(ORG_G, stage, adminG);
      for (const [method, url] of [
        ["GET", "/api/v1/tenant/onboarding"],
        ["POST", "/api/v1/tenant/go-live/attest"],
        ["GET", "/api/v1/me/permissions"],
      ] as const) {
        await expect(hook(req(method, url)), `${method} ${url}`).resolves.toBeUndefined();
      }
      for (const [method, url] of [
        ["GET", "/api/v1/patients"],
        ["POST", "/api/v1/patients"],
        ["GET", "/api/v1/admissions"],
      ] as const) {
        await expect(hook(req(method, url)), `${method} ${url}`).rejects.toMatchObject({
          code: "ORGANIZATION_ONBOARDING",
          statusCode: 403,
        });
      }
    });

    it("go-live approval activates the organization on the real roles: audited as the operator, the gate lifts at once", async () => {
      const attested = await wizard(false).attestGoLive(officerG, ORG_G, "all checks reviewed");
      expect(attested.goLive.state).toBe("awaiting_approval");
      expect(await orgStatus(ORG_G)).toBe("created"); // an attestation opens nothing

      const activateOrg = createOrganizationActivator(
        app.db,
        createOnboardingTenantReader(app.db),
        undefined,
        (org) => stage.invalidate(org),
      );
      const live = await wizard(false, {
        activateOrganization: async ({ organizationId, operator, reason }) => {
          await activateOrg(organizationId, {
            reason: `go-live approved: ${reason}`,
            actorUserId: operator.userId,
            actorMembershipId: operator.membershipId,
          });
        },
      }).approveGoLive("wiz-g", OPS, "reviewed the evidence and the BAA");

      expect(live.goLive.state).toBe("live");
      expect(await tenantStatus(T_G)).toBe("active");
      expect(await orgStatus(ORG_G)).toBe("active");
      const audit = await admin.query(
        `SELECT actor_user_id, before, after, context FROM audit_event
          WHERE event_type='m2.organization.activated' AND organization_id=$1`,
        [ORG_G],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].actor_user_id).toBe(OPS_USER);
      expect(JSON.stringify(audit.rows[0])).toContain(
        "go-live approved: reviewed the evidence and the BAA",
      );

      // The same session, no new sign-in: the clinical routes are open now.
      expect(await stage.isConfined(ORG_G)).toBe(false);
      await expect(
        hookFor(ORG_G, stage, adminG)(req("GET", "/api/v1/patients")),
      ).resolves.toBeUndefined();
    });

    it("security L1: a real `suspended` organization is confined to the allowlist too (the gate used to fail open for it)", async () => {
      const ORG_SUSP = "dddddddd-dddd-4ddd-8ddd-dddddddddd09";
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,'wiz-susp','wiz-susp','wiz-susp','suspended')",
        [ORG_SUSP],
      );
      const hook = hookFor(ORG_SUSP, readerFor(ORG_SUSP), adminG);
      await expect(hook(req("GET", "/api/v1/patients"))).rejects.toMatchObject({
        code: "ORGANIZATION_ONBOARDING",
      });
      await expect(
        hook(req("GET", "/api/v1/tenant/dsar-export-jobs", "/api/v1/tenant/dsar-export-jobs")),
      ).rejects.toMatchObject({ code: "ORGANIZATION_ONBOARDING" });
      await expect(hook(req("GET", "/api/v1/tenant/onboarding"))).resolves.toBeUndefined();
    });

    it("an organization with no onboarding tenant is not admitted by the fact, and the gate reads its real status", async () => {
      // Nothing about X or Y becomes pre-activation-allowed: the select-organization fact is false for both (above), so no
      // session can be bound to them; the gate still treats a `created` organization as pre-activation if one ever were.
      const hook = hookFor(ORG_X, readerFor(ORG_X), adminG);
      await expect(hook(req("GET", "/api/v1/patients"))).rejects.toMatchObject({
        code: "ORGANIZATION_ONBOARDING",
      });
    });
  });

  describe("slice 7 (7K): the organization's own skip, on a created organization as the real chartwarden_app role", () => {
    const ORG_K = "eeeeeeee-eeee-4eee-8eee-eeeeeeee7b01";
    const T_K = "eeeeeeee-eeee-4eee-8eee-eeeeeeee7b02";
    const UNSETTLED = [
      "mac_configured",
      "payer_enrollment",
      "dosespot_kickoff_initiated",
      "sample_data_loaded",
      "go_live_checklist_complete",
    ];
    const MAC_RATIONALE = "We bill our payers through our own clearinghouse";
    let adminK: TenantActor;
    let administratorK: TenantActor;
    let officerK: TenantActor;
    const skipUrl = "/api/v1/tenant/onboarding/:taskId/skip";

    /** The real authenticate hook, a stub session, the REAL organization-status reader on the real tenant role. */
    const gateFor = (user: TenantActor) => {
      const actor: ResolvedActor = {
        userId: user.userId,
        membershipId: user.membershipId,
        organizationId: ORG_K,
        roles: [...user.roles],
        providerEntityIds: [],
        locationIds: [],
        sessionClass: "staff",
        portalAccountId: null,
        sessionPatientId: null,
        deviceAttestation: null,
        externalActorId: null,
      };
      return createSessionAuthenticate({
        getSnapshot: async () => ({
          sessionId: "s-k",
          userId: user.userId,
          activeOrganizationId: ORG_K,
        }),
        getResolver: () => ({
          resolveActor: async () => actor,
          resolveStepUpState: async () => null,
          resolveStepUpPolicy: async () => ({
            qualifyingFactors: STEP_UP_POLICY.qualifyingFactors,
            maxAgeSec: STEP_UP_POLICY.defaultMaxAgeSec,
          }),
        }),
        organizationStage: createOrganizationStageReader(() =>
          createOrganizationStatusReader(app.db)(ORG_K),
        ),
        noteClosureGate: liveNoteClosureGate,
      });
    };
    const gateRequest = (method: string, template: string) =>
      ({
        method,
        url: template.replace(":taskId", "00000000-0000-4000-8000-000000000000"),
        routeOptions: { url: template },
        headers: {},
        context: {
          userId: "",
          organizationId: "",
          roles: [],
          providerEntityIds: [],
          locationIds: [],
          attributes: {},
        },
      }) as unknown as FastifyRequest;
    const completionEvidence = async (key: string) =>
      (
        await admin.query(
          "SELECT completion_evidence FROM onboarding_task WHERE tenant_account_id=$1 AND template_key=$2",
          [T_K, key],
        )
      ).rows[0].completion_evidence as Record<string, unknown>;
    const goLiveRows = async () =>
      (
        await admin.query(
          "SELECT status, revoked_by_user_id, revoked_by_membership_id, revoke_reason FROM tenant_go_live_attestation WHERE tenant_account_id=$1 ORDER BY attested_at",
          [T_K],
        )
      ).rows;

    beforeAll(async () => {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'wiz-k','wiz-k','wiz-k')",
        [ORG_K],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding','wiz-k','b@x.test','p@x.test')",
        [T_K, ORG_K],
      );
      // Every step before MAC credentials is settled; MAC, payer enrollment, DoseSpot, sample data and go-live are open.
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = ANY($3::text[]) THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [ORG_K, T_K, UNSETTLED],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [ORG_K, T_K, await fileDocument(ORG_K)],
      );
      adminK = await person(ORG_K, "admin-k", ["org_admin"]);
      administratorK = await person(ORG_K, "administrator-k", ["administrator"]);
      officerK = await person(ORG_K, "officer-k", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_K, officerK.membershipId],
      );
    }, 60_000);

    it("the allowlist pair answers: the real hook admits POST /tenant/onboarding/:taskId/skip on a `created` organization and still refuses a clinical route", async () => {
      expect(
        (await admin.query("SELECT status FROM organization WHERE id=$1", [ORG_K])).rows[0].status,
      ).toBe("created");
      const hook = gateFor(adminK);
      await expect(hook(gateRequest("POST", skipUrl))).resolves.toBeUndefined();
      await expect(hook(gateRequest("GET", "/api/v1/patients"))).rejects.toMatchObject({
        code: "ORGANIZATION_ONBOARDING",
      });
    });

    it("the view offers the skip to the org_admin alone, on the one of the three steps the order has reached", async () => {
      const offered = async (roles: string[]) =>
        (await wizard(false).getTenant(ORG_K, { roles })).steps
          .filter((s) => s.tenantSkippable)
          .map((s) => s.key);
      // payer enrollment and DoseSpot kickoff are locked by MAC credentials, so the skip is not offered there
      expect(await offered(["org_admin"])).toEqual(["mac_configured"]);
      expect(await offered(["administrator"])).toEqual([]);
      expect(await offered(["compliance_officer"])).toEqual([]);
    });

    it("refuses, as the real role, everything but the three steps, a non-owner, a PHI-shaped rationale and an out-of-order skip: nothing is written", async () => {
      const before = JSON.stringify(
        (
          await admin.query(
            "SELECT id, status, completion_evidence FROM onboarding_task WHERE tenant_account_id=$1 ORDER BY id",
            [T_K],
          )
        ).rows,
      );
      const skip = async (who: TenantActor, key: string, rationale = MAC_RATIONALE) =>
        wizard(false).tenantSkip(who, ORG_K, await taskId(T_K, key), rationale);
      expect((await refusal(skip(adminK, "sample_data_loaded"))).code).toBe(
        "ONBOARDING_STEP_NOT_TENANT_SKIPPABLE",
      );
      expect((await refusal(skip(adminK, "go_live_checklist_complete"))).code).toBe(
        "ONBOARDING_STEP_NOT_TENANT_SKIPPABLE",
      );
      expect((await refusal(skip(adminK, "baa_executed"))).code).toBe(
        "ONBOARDING_STEP_NOT_TENANT_SKIPPABLE",
      );
      const notOwner = await refusal(skip(administratorK, "mac_configured"));
      expect([notOwner.code, notOwner.statusCode]).toEqual(["ONBOARDING_STEP_OWNER_MISMATCH", 403]);
      expect((await refusal(skip(officerK, "mac_configured"))).code).toBe(
        "ONBOARDING_STEP_OWNER_MISMATCH",
      );
      const phi = await refusal(skip(adminK, "mac_configured", "not needed for 900-12-3456"));
      expect([phi.code, phi.statusCode]).toEqual(["EVIDENCE_LOOKS_LIKE_PHI", 422]);
      expect((await refusal(skip(adminK, "payer_enrollment"))).code).toBe(
        "ONBOARDING_STEP_OUT_OF_ORDER",
      );
      expect(
        JSON.stringify(
          (
            await admin.query(
              "SELECT id, status, completion_evidence FROM onboarding_task WHERE tenant_account_id=$1 ORDER BY id",
              [T_K],
            )
          ).rows,
        ),
      ).toBe(before);
    });

    it("the org_admin skips MAC credentials: stored as the tenant's, audited under their user, shown to the operator and not as an operator to the tenant", async () => {
      const macId = await taskId(T_K, "mac_configured");
      const step = await wizard(false).tenantSkip(adminK, ORG_K, macId, MAC_RATIONALE);
      expect(step).toMatchObject({
        key: "mac_configured",
        status: "skipped",
        skipRationale: MAC_RATIONALE,
        skippedBy: "tenant",
        skippedByLabel: "Your organization",
        systemSkipped: false,
      });
      expect(await statusOf(T_K, "mac_configured")).toBe("skipped");
      expect((await completionEvidence("mac_configured")).skip).toMatchObject({
        rationale: MAC_RATIONALE,
        skippedByActorKind: "tenant",
        skippedByUserId: adminK.userId,
        skippedByMembershipId: adminK.membershipId,
      });
      const audit = await admin.query(
        `SELECT actor_user_id, after FROM audit_event WHERE resource_kind='onboarding_task' AND resource_id=$1 AND event_type='onboarding_task.update' ORDER BY created_at DESC LIMIT 1`,
        [macId],
      );
      expect(audit.rows[0].actor_user_id).toBe(adminK.userId);
      expect(audit.rows[0].after).toMatchObject({ status: "skipped" });

      // The platform view reports it, with the rationale: the go-live approver sees what the tenant said does not apply.
      const platformView = await wizard(false).getPlatform("wiz-k");
      expect(platformView.steps.find((s) => s.key === "mac_configured")).toMatchObject({
        status: "skipped",
        skippedBy: "tenant",
        skipRationale: MAC_RATIONALE,
      });
      expect(platformView.steps.filter((s) => s.skippedBy === "tenant").map((s) => s.key)).toEqual([
        "mac_configured",
      ]);

      // An operator skips the next step; the tenant sees ChartWarden operations for it and no operator identity anywhere.
      await wizard(false).skipPlatform(
        "wiz-k",
        await taskId(T_K, "payer_enrollment"),
        OPS,
        "the customer confirmed by phone",
      );
      const tenantView = await wizard(false).getTenant(ORG_K, { roles: adminK.roles });
      const byKey = (key: string) => tenantView.steps.find((s) => s.key === key);
      expect(byKey("mac_configured")).toMatchObject({
        skippedBy: "tenant",
        skippedByLabel: "Your organization",
        tenantSkippable: false,
      });
      expect(byKey("payer_enrollment")).toMatchObject({
        skippedBy: "platform_ops",
        skippedByLabel: "ChartWarden operations",
      });
      expect(JSON.stringify(tenantView)).not.toContain(OPS_USER);
      expect(JSON.stringify(tenantView)).not.toContain(OPS_MEMBERSHIP);
      expect((await completionEvidence("payer_enrollment")).skip).toMatchObject({
        skippedByActorKind: "platform_ops",
        skippedByMembershipId: OPS_MEMBERSHIP,
      });
    });

    it("refuses a second skip of a settled step, and the org_admin can re-open its own skip as the tenant role", async () => {
      const macId = await taskId(T_K, "mac_configured");
      expect(
        (await refusal(wizard(false).tenantSkip(adminK, ORG_K, macId, MAC_RATIONALE))).code,
      ).toBe("ONBOARDING_STEP_ALREADY_SETTLED");
      const reopened = await wizard(false).reopenTask(
        adminK,
        ORG_K,
        macId,
        "we do bill Medicare through ChartWarden after all",
      );
      expect(reopened).toMatchObject({
        status: "in_progress",
        skippedBy: null,
        skipRationale: null,
      });
      const bag = await completionEvidence("mac_configured");
      expect(bag.skip).toBeUndefined();
      expect(bag.reopened).toMatchObject([
        { previous: { status: "skipped", skippedByActorKind: "tenant" } },
      ]);
      // and it can be skipped again, as many times as it is true
      const again = await wizard(false).tenantSkip(adminK, ORG_K, macId, MAC_RATIONALE);
      expect(again).toMatchObject({ status: "skipped", skippedBy: "tenant" });
    });

    it("a skip voids a pending go-live attestation in its own transaction, as the real roles (forced into a state a skip cannot normally meet)", async () => {
      // Every gating step settled, the officer attests; then DoseSpot kickoff is put back to open, which the wizard itself never does
      // while an attestation is pending: the skip must still void the attestation, because it is onboarding data.
      await admin.query(
        `UPDATE onboarding_task SET status='done'
          WHERE tenant_account_id=$1 AND template_key NOT IN ('go_live_checklist_complete', 'sample_data_loaded')`,
        [T_K],
      );
      const attested = await wizard(false).attestGoLive(officerK, ORG_K, "all reviewed");
      expect(attested.goLive.state).toBe("awaiting_approval");
      expect((await goLiveRows()).map((r) => r.status)).toEqual(["pending"]);
      await admin.query(
        "UPDATE onboarding_task SET status='pending' WHERE tenant_account_id=$1 AND template_key='dosespot_kickoff_initiated'",
        [T_K],
      );

      await wizard(false).tenantSkip(
        adminK,
        ORG_K,
        await taskId(T_K, "dosespot_kickoff_initiated"),
        "We do not use e-prescribing through ChartWarden",
      );

      const rows = await goLiveRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        status: "revoked",
        revoked_by_user_id: adminK.userId,
        revoked_by_membership_id: adminK.membershipId,
        revoke_reason: "onboarding data changed after attestation",
      });
      expect(await statusOf(T_K, "go_live_checklist_complete")).toBe("pending");
      // the officer's attestation is gone, so a reopen of the tenant's own skip is allowed again (nothing is pending)
      const reopened = await wizard(false).reopenTask(
        adminK,
        ORG_K,
        await taskId(T_K, "dosespot_kickoff_initiated"),
        "we will use e-prescribing after all",
      );
      expect(reopened.status).toBe("in_progress");
    });
  });

  describe("slice 7 (7K) review round: an operator's skip does not void, and a step write waits for go-live approval's lock", () => {
    const ORG_N = "eeeeeeee-eeee-4eee-8eee-eeeeeeee7c01";
    const T_N = "eeeeeeee-eeee-4eee-8eee-eeeeeeee7c02";
    // One tenant per case: each case ends with go-live approval having made its tenant live.
    const LOCK_TENANTS = [
      { name: "tenant skip", who: "tenant", write: "skip", n: 1 },
      { name: "operator skip", who: "operator", write: "skip", n: 2 },
      { name: "tenant re-open", who: "tenant", write: "reopen", n: 3 },
      { name: "operator re-open", who: "operator", write: "reopen", n: 4 },
    ].map((c) => ({
      ...c,
      org: `eeeeeeee-eeee-4eee-8eee-eeeeeeee7c${c.n}1`,
      tenant: `eeeeeeee-eeee-4eee-8eee-eeeeeeee7c${c.n}2`,
      slug: `wiz-n${c.n}`,
    }));
    const RATIONALE = "We bill our payers through our own clearinghouse";
    let officerN: TenantActor;
    const admins: Record<string, TenantActor> = {};

    /** A `created` organization mid-onboarding: every step settled except `open`, an executed BAA, an assigned officer. */
    async function seed(org: string, tenant: string, slug: string, open: string[]) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
        [org, slug],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
        [tenant, org, slug],
      );
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = ANY($3::text[]) THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [org, tenant, open],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [org, tenant, await fileDocument(org)],
      );
    }

    beforeAll(async () => {
      await seed(ORG_N, T_N, "wiz-n", ["sample_data_loaded", "go_live_checklist_complete"]);
      officerN = await person(ORG_N, "officer-n", ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [T_N, officerN.membershipId],
      );
      for (const { name, org, tenant, slug } of LOCK_TENANTS) {
        await seed(org, tenant, slug, [
          "mac_configured",
          "payer_enrollment",
          "dosespot_kickoff_initiated",
          "sample_data_loaded",
          "go_live_checklist_complete",
        ]);
        admins[name] = await person(org, `admin-${slug}`, ["org_admin"]);
      }
    }, 60_000);

    it("an operator's skip of the optional sample-data step leaves the officer's pending attestation pending, as the real platform carrier", async () => {
      const attested = await wizard(false).attestGoLive(officerN, ORG_N, "all reviewed");
      expect(attested.goLive.state).toBe("awaiting_approval");
      const sampleId = await taskId(T_N, "sample_data_loaded");
      await wizard(false).skipPlatform("wiz-n", sampleId, OPS, "the customer asked us to");
      expect(await statusOf(T_N, "sample_data_loaded")).toBe("skipped");
      const rows = (
        await admin.query(
          "SELECT status FROM tenant_go_live_attestation WHERE tenant_account_id=$1",
          [T_N],
        )
      ).rows;
      expect(rows.map((r) => r.status)).toEqual(["pending"]);
      expect(await statusOf(T_N, "go_live_checklist_complete")).toBe("in_progress");
      // the tenant's own skip of a step is refused here (sample data is the operator's), so nothing else could have voided it
      expect(
        (await refusal(wizard(false).tenantSkip(officerN, ORG_N, sampleId, RATIONALE))).code,
      ).toBe("ONBOARDING_STEP_NOT_TENANT_SKIPPABLE");
    });

    /** The lock go-live approval takes exclusive as its first statement: this tenant's onboarding key, as `tenant-onboarding-lock.ts` hashes it. */
    const lockKey = (org: string) => `tenant-onboarding:${org}`;
    /** True once a SHARED request on THIS tenant's key, in this database, is waiting: another waiter on the cluster does not count. */
    const waitingOnTheLock = async (org: string): Promise<boolean> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const { rows } = await admin.query(
          `SELECT count(*)::int AS n FROM pg_locks
            WHERE locktype = 'advisory' AND NOT granted AND mode = 'ShareLock'
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1::text, 0)`,
          [lockKey(org)],
        );
        if (rows[0].n > 0) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };

    it.each(LOCK_TENANTS)(
      "the $name waits behind go-live approval's exclusive lock, then finds the tenant live and answers 409 TENANT_NOT_ONBOARDING",
      async ({ name, who, write, org, tenant, slug }) => {
        const macId = await taskId(tenant, "mac_configured");
        const ccnId = await taskId(tenant, "ccn_registered");
        const reopenReason = "the number was entered wrongly";
        const attempt = () => {
          if (write === "skip") {
            return who === "tenant"
              ? wizard(false).tenantSkip(admins[name] as TenantActor, org, macId, RATIONALE)
              : wizard(false).skipPlatform(slug, macId, OPS, RATIONALE);
          }
          return who === "tenant"
            ? wizard(false).reopenTask(admins[name] as TenantActor, org, ccnId, reopenReason)
            : wizard(false).reopenPlatform(slug, ccnId, OPS, reopenReason);
        };
        const untouched = async () => {
          expect(await statusOf(tenant, "mac_configured")).toBe("pending");
          expect(await statusOf(tenant, "ccn_registered")).toBe("done");
        };
        // Go-live approval's exclusive lock, held on its own connection; cleanup always runs, whatever fails before the commit.
        const holder = new Client({ connectionString: DB_URL });
        try {
          await holder.connect();
          await holder.query("BEGIN");
          await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
            lockKey(org),
          ]);
          let finished = false;
          const waiting = attempt()
            .then(
              () => null,
              (error: unknown) => error,
            )
            .finally(() => {
              finished = true;
            });
          expect(await waitingOnTheLock(org), "the write must be waiting for the lock").toBe(true);
          expect(finished).toBe(false);
          await untouched();
          // the approval commits: the tenant is live when the write finally reads it
          await holder.query("UPDATE tenant_account SET status='active' WHERE id=$1", [tenant]);
          await holder.query("COMMIT");
          const error = await waiting;
          expect(error).toBeInstanceOf(ChartWardenError);
          expect([
            (error as ChartWardenError).code,
            (error as ChartWardenError).statusCode,
          ]).toEqual(["TENANT_NOT_ONBOARDING", 409]);
          await untouched();
        } finally {
          await holder.query("ROLLBACK").catch(() => undefined);
          await holder.end().catch(() => undefined);
        }
      },
      30_000,
    );
  });

  describe("the onboarding-template catalog cannot overwrite a canonical template", () => {
    it("a POST naming a canonical key is 409 ONBOARDING_TEMPLATE_CANONICAL on the real platform carrier and the row is unchanged", async () => {
      const row = async () =>
        (
          await admin.query(
            "SELECT display_label, canonical_order, is_canonical FROM onboarding_task_template WHERE key='baa_executed'",
          )
        ).rows[0];
      const before = await row();
      expect(before.is_canonical).toBe(true);
      await expect(
        backend().service.upsertOnboardingTemplate(OPS_USER, {
          key: "baa_executed",
          title: "Hijacked",
          description: null,
          canonicalOrder: 99,
          isCanonical: false,
          ...TEMPLATE_WRITE,
        }),
      ).rejects.toMatchObject({ code: "ONBOARDING_TEMPLATE_CANONICAL", statusCode: 409 });
      expect(await row()).toEqual(before);
    });

    it("never promotes a step to canonical, new or existing: the upsert is 409 and the row stays non-canonical (the code answers 409 first; migration 1476 makes the database refuse it too)", async () => {
      const upsert = (key: string, isCanonical: boolean) =>
        backend().service.upsertOnboardingTemplate(OPS_USER, {
          key,
          title: "Promotable",
          description: null,
          canonicalOrder: 152,
          isCanonical,
          ...TEMPLATE_WRITE,
        });
      await upsert("promote_guard_custom_step", false);
      for (const key of ["promote_guard_custom_step", "promote_guard_new_step"]) {
        await expect(upsert(key, true), key).rejects.toMatchObject({
          code: "ONBOARDING_TEMPLATE_CANONICAL",
          statusCode: 409,
        });
      }
      const rows = await admin.query(
        "SELECT key, is_canonical FROM onboarding_task_template WHERE key LIKE 'promote_guard_%' ORDER BY key",
      );
      expect(rows.rows).toEqual([{ key: "promote_guard_custom_step", is_canonical: false }]);
    });

    it("migration 1425: platform ops add and re-edit a non-canonical step on the real platform carrier (it was a 42501 before)", async () => {
      const created = await backend().service.upsertOnboardingTemplate(OPS_USER, {
        key: "grant_1425_custom_step",
        title: "Custom training",
        description: "Staff walkthrough",
        canonicalOrder: 150,
        isCanonical: false,
        ...TEMPLATE_WRITE,
      });
      expect(created).toMatchObject({ key: "grant_1425_custom_step", isCanonical: false });
      const edited = await backend().service.upsertOnboardingTemplate(OPS_USER, {
        key: "grant_1425_custom_step",
        title: "Custom training (renamed)",
        description: null,
        canonicalOrder: 151,
        isCanonical: false,
        ...TEMPLATE_WRITE,
      });
      expect(edited).toMatchObject({ title: "Custom training (renamed)", canonicalOrder: 151 });

      // The UPDATE grant is column-level: a step's key, owner role and settings cannot be rewritten by the carrier.
      const login = new Client({
        connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
      });
      await login.connect();
      try {
        for (const set of [
          "key = 'grant_1369_renamed'",
          "required_role = 'org_admin'",
          "completion_mode = 'attestation'",
          "retired_at = now()",
        ]) {
          await expect(
            login.query(
              `UPDATE onboarding_task_template SET ${set} WHERE key = 'grant_1425_custom_step'`,
            ),
            set,
          ).rejects.toMatchObject({ code: "42501" });
        }
        await expect(
          login.query("DELETE FROM onboarding_task_template WHERE key = 'grant_1425_custom_step'"),
        ).rejects.toMatchObject({ code: "42501" });
        // Migration 1476: "the narrowest grant" no longer includes the canonical flag (the route never writes it), so promoting a step
        // is 42501 for the carrier ...
        await expect(
          login.query(
            "UPDATE onboarding_task_template SET is_canonical = true WHERE key = 'grant_1425_custom_step'",
          ),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await login.end();
      }
      await admin.query(
        "DELETE FROM onboarding_task_template WHERE key = 'grant_1425_custom_step'",
      );
    });

    it("migration 1476: the database itself refuses the platform carrier a canonical row (a trigger), however the statement is shaped", async () => {
      const login = new Client({
        connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
      });
      await login.connect();
      try {
        // INSERT is table-wide, so the column grant cannot stop a canonical INSERT: the trigger does
        await expect(
          login.query(
            `INSERT INTO onboarding_task_template (key, display_label, description, canonical_order, required_role, default_due_days_after_provisioning, is_canonical)
             VALUES ('grant_1476_promoted', 'Promoted', '', 160, 'platform_ops', 0, true)`,
          ),
        ).rejects.toMatchObject({
          code: "23001",
          message: expect.stringContaining("migration only"),
        });
        // a canonical row's title (a column the carrier may update on a custom step) is refused too: a canonical step changes by migration
        await expect(
          login.query(
            "UPDATE onboarding_task_template SET display_label = 'Hijacked' WHERE key = 'baa_executed'",
          ),
        ).rejects.toMatchObject({ code: "23001" });
        // a custom step is still editable by the carrier (the route's own write)
        await login.query(
          `INSERT INTO onboarding_task_template (key, display_label, description, canonical_order, required_role, default_due_days_after_provisioning, is_canonical)
           VALUES ('grant_1476_custom_step', 'Custom', '', 161, 'platform_ops', 0, false)`,
        );
        await login.query(
          "UPDATE onboarding_task_template SET display_label = 'Custom (renamed)' WHERE key = 'grant_1476_custom_step'",
        );
      } finally {
        await login.end();
      }
      const baa = await admin.query(
        "SELECT display_label, is_canonical FROM onboarding_task_template WHERE key = 'baa_executed'",
      );
      expect(baa.rows[0]).toMatchObject({ is_canonical: true });
      expect(baa.rows[0].display_label).not.toBe("Hijacked");
      expect(
        (
          await admin.query(
            "SELECT 1 FROM onboarding_task_template WHERE key = 'grant_1476_promoted'",
          )
        ).rows,
      ).toHaveLength(0);
      // a superuser (a migration, which is how a canonical step is changed) is not refused
      await admin.query(
        "UPDATE onboarding_task_template SET description = description WHERE key = 'baa_executed'",
      );
      await admin.query(
        "DELETE FROM onboarding_task_template WHERE key = 'grant_1476_custom_step'",
      );
    });

    it("names its operator: the upsert leaves one m34.onboarding_template.upserted event with the operator, the reason and the step (the org-less row trigger records no actor, so this event is where the operator is named)", async () => {
      await backend().service.upsertOnboardingTemplate(OPS_USER, {
        key: "named_actor_step",
        title: "Named actor step",
        description: null,
        canonicalOrder: 170,
        isCanonical: false,
        ...TEMPLATE_WRITE,
      });
      const events = await admin.query(
        `SELECT actor_user_id, context FROM audit_event
          WHERE event_type = 'm34.onboarding_template.upserted' AND context->>'templateKey' = 'named_actor_step'`,
      );
      expect(events.rows).toHaveLength(1);
      expect(events.rows[0].context).toMatchObject({
        operatorUserId: OPS_USER,
        operatorMembershipId: OPS_MEMBERSHIP,
        reason: TEMPLATE_REASON,
        title: "Named actor step",
        canonicalOrder: 170,
      });
      // the row's own trigger (the M1 org-less baseline) records the change but never an actor: without the event above it is nameless
      const trail = await admin.query(
        `SELECT actor_user_id FROM audit_event
          WHERE event_type = 'onboarding_task_template.insert' AND after->>'key' = 'named_actor_step'`,
      );
      expect(trail.rows).toHaveLength(1);
      await admin.query("DELETE FROM onboarding_task_template WHERE key = 'named_actor_step'");
    });
  });
  describe("7A: tenant-lane billing writes void a pending go-live attestation, and auth/context reports the stage", () => {
    const ORG_H = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a701";
    const T_H = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a702";
    const ORG_I = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a703";
    const T_I = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a704";
    const ORG_J = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a708";
    const T_J = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a709";
    const PE_H = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a705";
    const PE_REFUSED = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a706";
    const PE_ROLLBACK = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a707";
    let adminH: TenantActor;
    let officerH: TenantActor;
    let adminI: TenantActor;
    let officerI: TenantActor;
    let adminJ: TenantActor;
    let officerJ: TenantActor;

    /** A tenant ready to go live (every gating step done, a long BAA, an assigned officer) whose organization is `created`. */
    async function readyTenant(org: string, tenant: string, slug: string, label: string) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
        [org, slug],
      );
      await admin.query(
        "INSERT INTO tenant_account (id, organization_id, status, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,$2,'onboarding',$3,'b@x.test','p@x.test')",
        [tenant, org, slug],
      );
      await admin.query(
        `INSERT INTO onboarding_task (organization_id, tenant_account_id, template_key, status)
         SELECT $1, $2, key, CASE WHEN key = 'go_live_checklist_complete' THEN 'pending' ELSE 'done' END::onboarding_task_status
           FROM onboarding_task_template WHERE retired_at IS NULL`,
        [org, tenant],
      );
      await admin.query(
        `INSERT INTO platform_tenant_baa_record (organization_id, tenant_account_id, addendum_version, baa_status, executed_on, effective_on, expires_on, document_id)
         VALUES ($1,$2,'v1','executed','2026-10-01','2026-10-01', (now() + interval '2 years')::date, $3)`,
        [org, tenant, await fileDocument(org)],
      );
      const orgAdmin = await person(org, `admin-${label}`, ["org_admin"]);
      const officer = await person(org, `officer-${label}`, ["compliance_officer"]);
      await admin.query(
        "UPDATE tenant_account SET compliance_officer_membership_id=$2 WHERE id=$1",
        [tenant, officer.membershipId],
      );
      return { orgAdmin, officer };
    }

    // The M23 services exactly as the composition root builds them for the tenant routes (apps/backend/src/index.ts).
    const clearinghouse = () =>
      buildDrizzleTenantClearinghouseRouteService({
        db: app.db,
        service: createTenantClearinghouseService({
          cipher: buildClearinghouseSecretCipher(Buffer.alloc(32, 21)),
          probes: { claimmd: async () => "ok" },
        }),
        audit: buildClearinghouseAuditPort(),
        onOnboardingDataChanging: guardGoLiveOnBillingWrite,
      });
    const macCredentials = () =>
      buildDrizzleM23WriteService(app.db, {
        onOnboardingDataChanging: guardGoLiveOnBillingWrite,
        secretCipher: buildMacSecretCipherFromEnv({
          M24_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 22).toString("base64"),
        }),
      });
    const writeActor = (a: TenantActor, organizationId: string) => ({
      organizationId,
      userId: a.userId,
      membershipId: a.membershipId,
      roles: [...a.roles],
      stepUpRecent: true,
      actorKind: "user",
    });
    const MAC_ARGS = {
      providerEntityId: PE_H,
      macJurisdiction: "cgs_j15",
      submitterId: "SUB-1",
      tradingPartnerId: "TP-1",
      clientId: "client-1",
      clientSecret: "synthetic-mac-client-secret-0001",
    };

    /** A fresh pending attestation: a leftover one (a case whose write did not void it) is closed first, so every case stands alone. */
    const attestPending = async (): Promise<void> => {
      await admin.query(
        `UPDATE tenant_go_live_attestation
            SET status='revoked', revoked_by_user_id=$2, revoked_at=now(), revoke_reason='reset between test cases'
          WHERE organization_id=$1 AND status='pending'`,
        [ORG_H, officerH.userId],
      );
      await admin.query(
        `UPDATE onboarding_task SET status='pending', started_at=NULL
          WHERE organization_id=$1 AND template_key='go_live_checklist_complete'`,
        [ORG_H],
      );
      const view = await wizard(false).attestGoLive(officerH, ORG_H, "all checks reviewed");
      expect(view.goLive.state).toBe("awaiting_approval");
    };
    const latestAttestation = async (org: string) =>
      (
        await admin.query(
          `SELECT status, revoke_reason, revoked_by_user_id FROM tenant_go_live_attestation
            WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 1`,
          [org],
        )
      ).rows[0] as {
        status: string;
        revoke_reason: string | null;
        revoked_by_user_id: string | null;
      };
    const expectVoidedBy = async (org: string, actor: TenantActor): Promise<void> => {
      expect(await latestAttestation(org)).toEqual({
        status: "revoked",
        revoke_reason: GO_LIVE_DATA_CHANGED_REVOKE_REASON,
        revoked_by_user_id: actor.userId,
      });
    };

    beforeAll(async () => {
      ({ orgAdmin: adminH, officer: officerH } = await readyTenant(ORG_H, T_H, "wiz-h", "h"));
      ({ orgAdmin: adminI, officer: officerI } = await readyTenant(ORG_I, T_I, "wiz-i", "i"));
      ({ orgAdmin: adminJ, officer: officerJ } = await readyTenant(ORG_J, T_J, "wiz-j", "j"));
      await admin.query(
        `INSERT INTO provider_entity (id, organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
         VALUES ($1,$2,'999701','Hotel Hospice','1234567893','sealed-elsewhere','1231'),
                ($3,$2,'999702','Hotel Hospice Two','1234567901','sealed-elsewhere','1231'),
                ($4,$2,'999703','Hotel Hospice Three','1234567919','sealed-elsewhere','1231')`,
        [PE_H, ORG_H, PE_REFUSED, PE_ROLLBACK],
      );
    }, 60_000);

    it("a clearinghouse choice (PUT) by the tenant's admin revokes a pending attestation", async () => {
      await attestPending();
      await clearinghouse().put(
        writeActor(adminH, ORG_H),
        { vendor: "claimmd", mode: "test", secret: "synthetic-claimmd-key-0001" },
        undefined,
      );
      await expectVoidedBy(ORG_H, adminH);
    });

    it("recording the vendor BAA revokes a pending attestation", async () => {
      await attestPending();
      const route = clearinghouse();
      const current = await route.get(writeActor(adminH, ORG_H));
      await route.recordBaa(
        writeActor(adminH, ORG_H),
        {
          heldBy: "tenant",
          effectiveDate: "2026-01-02",
          documentRef: "BAA folder 2026",
        },
        current.version as number,
      );
      await expectVoidedBy(ORG_H, adminH);
    });

    it("verifying the connection revokes a pending attestation", async () => {
      await attestPending();
      const route = clearinghouse();
      const current = await route.get(writeActor(adminH, ORG_H));
      const done = await route.verify(writeActor(adminH, ORG_H), {}, current.version as number);
      expect(done.view.status).toBe("verified");
      await expectVoidedBy(ORG_H, adminH);
    });

    it("activating the clearinghouse revokes a pending attestation", async () => {
      // the operator's verification of the tenant's BAA (the platform lane's own write) is what lets the tenant activate
      await admin.query(
        "UPDATE tenant_clearinghouse_config SET baa_verified_at = now(), baa_verified_by_membership_id = $2 WHERE organization_id = $1",
        [ORG_H, officerH.membershipId],
      );
      await attestPending();
      const view = await clearinghouse().activate(writeActor(adminH, ORG_H));
      expect(view.status).toBe("active");
      await expectVoidedBy(ORG_H, adminH);
    });

    it("saving a MAC credential revokes a pending attestation", async () => {
      await attestPending();
      await macCredentials().upsertMacCredential(writeActor(adminH, ORG_H), MAC_ARGS);
      await expectVoidedBy(ORG_H, adminH);
    });

    it("approval waits behind an actual M23 writer; the writer voids and approval then refuses", async () => {
      await wizard(false).attestGoLive(officerJ, ORG_J, "all checks reviewed");
      const base = createTenantClearinghouseService({
        cipher: buildClearinghouseSecretCipher(Buffer.alloc(32, 24)),
        probes: { claimmd: async () => "ok" },
      });
      let mutationEntered!: () => void;
      let releaseMutation!: () => void;
      const entered = new Promise<void>((resolve) => {
        mutationEntered = resolve;
      });
      const release = new Promise<void>((resolve) => {
        releaseMutation = resolve;
      });
      const writer = buildDrizzleTenantClearinghouseRouteService({
        db: app.db,
        service: {
          ...base,
          async put(...args) {
            // The route acquired M34's shared lock before it called this mutation.
            mutationEntered();
            await release;
            return base.put(...args);
          },
        },
        audit: buildClearinghouseAuditPort(),
        onOnboardingDataChanging: guardGoLiveOnBillingWrite,
      });
      const writing = writer.put(
        writeActor(adminJ, ORG_J),
        { vendor: "claimmd", mode: "test", secret: "synthetic-claimmd-key-0002" },
        undefined,
      );
      await entered;
      const approving = wizard(false)
        .approveGoLive("wiz-j", OPS, "reviewed the evidence and the BAA")
        .then(
          () => null,
          (cause) => cause as ChartWardenError,
        );
      const settled = await Promise.race([
        approving.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 750)),
      ]);
      expect(settled, "approval must wait for the in-flight M23 write").toBe(false);

      releaseMutation();
      await writing;
      expect((await approving)?.code).toBe("GO_LIVE_NOT_ATTESTED");
      expect(await latestAttestation(ORG_J)).toMatchObject({
        status: "revoked",
        revoked_by_user_id: adminJ.userId,
      });
    });

    it("a refused write changes nothing: the attestation stays pending (the void rolls back with the write)", async () => {
      await macCredentials().upsertMacCredential(writeActor(adminH, ORG_H), {
        ...MAC_ARGS,
        providerEntityId: PE_REFUSED,
      });
      await attestPending();
      await expect(
        // the credential row is bound to one MAC jurisdiction: a different one is a 409 before anything is written
        macCredentials().upsertMacCredential(writeActor(adminH, ORG_H), {
          ...MAC_ARGS,
          providerEntityId: PE_REFUSED,
          macJurisdiction: "ngs_j6",
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect((await latestAttestation(ORG_H)).status).toBe("pending");
    });

    it("a void-hook failure rolls the MAC credential write back and leaves the attestation pending", async () => {
      await attestPending();
      const service = buildDrizzleM23WriteService(app.db, {
        onOnboardingDataChanging: async () => async () => {
          throw new Error("synthetic void failure");
        },
        secretCipher: buildMacSecretCipherFromEnv({
          M24_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 23).toString("base64"),
        }),
      });

      await expect(
        service.upsertMacCredential(writeActor(adminH, ORG_H), {
          ...MAC_ARGS,
          providerEntityId: PE_ROLLBACK,
        }),
      ).rejects.toThrow("synthetic void failure");

      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM mac_submitter_credential WHERE provider_entity_id=$1",
            [PE_ROLLBACK],
          )
        ).rows[0].n,
      ).toBe(0);
      expect((await latestAttestation(ORG_H)).status).toBe("pending");
    });

    it("an organization with nothing pending: a billing write is a no-op for the attestation table", async () => {
      const before = (
        await admin.query(
          "SELECT count(*)::int AS n FROM tenant_go_live_attestation WHERE organization_id=$1",
          [ORG_I],
        )
      ).rows[0].n;
      await clearinghouse().put(writeActor(adminI, ORG_I), { vendor: "outside" }, undefined);
      const after = (
        await admin.query(
          "SELECT count(*)::int AS n FROM tenant_go_live_attestation WHERE organization_id=$1",
          [ORG_I],
        )
      ).rows[0].n;
      expect(after).toBe(before);
    });

    it.each(["active", "suspended", "offboarding_initiated"] as const)(
      "the pre-write guard permits %s-tenant maintenance without voiding an attestation",
      async (status) => {
        await admin.query("UPDATE tenant_account SET status='onboarding' WHERE id=$1", [T_I]);
        await admin.query(
          `UPDATE tenant_go_live_attestation
              SET status='revoked', revoked_by_user_id=$2, revoked_at=now(), revoke_reason='reset between test cases'
            WHERE organization_id=$1 AND status='pending'`,
          [ORG_I, adminI.userId],
        );
        await admin.query(
          `UPDATE onboarding_task SET status='pending', started_at=NULL
            WHERE organization_id=$1 AND template_key='go_live_checklist_complete'`,
          [ORG_I],
        );
        await wizard(false).attestGoLive(officerI, ORG_I, "maintenance status case");
        await admin.query("UPDATE tenant_account SET status=$2 WHERE id=$1", [T_I, status]);

        await platform.db.transaction(async (tx) => {
          const finalize = await guardGoLiveOnBillingWrite(tx, {
            organizationId: ORG_I,
            userId: adminI.userId,
            membershipId: adminI.membershipId,
          });
          await finalize();
        });

        expect((await latestAttestation(ORG_I)).status).toBe("pending");
        await admin.query(
          `UPDATE tenant_go_live_attestation
              SET status='revoked', revoked_by_user_id=$2, revoked_at=now(), revoke_reason='maintenance status case complete'
            WHERE organization_id=$1 AND status='pending'`,
          [ORG_I, adminI.userId],
        );
        await admin.query("UPDATE tenant_account SET status='onboarding' WHERE id=$1", [T_I]);
      },
    );

    it("the pre-write guard treats a missing tenant account as maintenance and returns a no-op finalizer", async () => {
      await expect(
        platform.db.transaction(async (tx) => {
          const finalize = await guardGoLiveOnBillingWrite(tx, {
            organizationId: "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7afff",
            userId: adminI.userId,
            membershipId: adminI.membershipId,
          });
          await finalize();
        }),
      ).resolves.toBeUndefined();
    });

    it("GET /api/v1/auth/context says `onboarding` while the organization is created, then `live` after go-live approval", async () => {
      const reader = createOrganizationStageReader(() =>
        createOrganizationStatusReader(app.db)(ORG_I),
      );
      const memberRepo = createInMemoryMembershipRepository([
        {
          membershipId: adminI.membershipId,
          userId: adminI.userId,
          organizationId: ORG_I,
          organizationName: "wiz-i",
          status: "active",
          isAdmin: true,
          defaultLocationIds: [],
        },
      ]);
      const actor: ResolvedActor = {
        userId: adminI.userId,
        membershipId: adminI.membershipId,
        organizationId: ORG_I,
        roles: ["org_admin"],
        providerEntityIds: [],
        locationIds: [],
        sessionClass: "staff",
        portalAccountId: null,
        sessionPatientId: null,
        deviceAttestation: null,
        externalActorId: null,
      };
      registerEffectivePermissionResolver(
        createInMemoryEffectivePermissionStore([
          {
            orgId: ORG_I,
            userId: adminI.userId,
            grants: [
              {
                roleKey: "org_admin",
                enabled: true,
                expiresAt: null,
                permissionKeys: ["onboarding.read_own"],
              },
            ],
          },
        ]).store,
      );
      // The REAL authenticate hook (the not-yet-live gate on the real status reader) in front of the REAL identity routes.
      const app2 = buildServer({
        authenticate: createSessionAuthenticate({
          getSnapshot: async () => ({
            sessionId: "s-ctx",
            userId: adminI.userId,
            activeOrganizationId: ORG_I,
          }),
          getResolver: () => ({
            resolveActor: async () => actor,
            resolveStepUpState: async () => null,
            resolveStepUpPolicy: async () => ({
              qualifyingFactors: STEP_UP_POLICY.qualifyingFactors,
              maxAgeSec: STEP_UP_POLICY.defaultMaxAgeSec,
            }),
          }),
          organizationStage: reader,
          noteClosureGate: liveNoteClosureGate,
        }),
        security: { rateLimitEnabled: false },
      });
      registerIdentityRoutes(app2, {
        actors: createContextActorResolver(),
        memberships: memberRepo.repo,
        sessions: createInMemorySessionWriter().writer,
        invitations: createInMemoryInvitationStore().store,
        collaborators: createInMemoryCollaboratorLinkStore().store,
        users: createInMemoryUserDirectory(memberRepo.repo).directory,
        audit: createInMemoryAuditExecutor().executor,
        organizationStage: reader,
      });
      try {
        const stageOf = async () => {
          const res = await app2.inject({ method: "GET", url: "/api/v1/auth/context" });
          expect(res.statusCode, res.body).toBe(200);
          return res.json().organizationStage as string;
        };
        expect(await stageOf()).toBe("onboarding");

        const officerI = (
          await admin.query(
            "SELECT compliance_officer_membership_id AS id FROM tenant_account WHERE id=$1",
            [T_I],
          )
        ).rows[0].id as string;
        const officer: TenantActor = {
          kind: "tenant",
          userId: (await admin.query("SELECT user_id FROM membership WHERE id=$1", [officerI]))
            .rows[0].user_id,
          membershipId: officerI,
          roles: ["compliance_officer"],
        };
        await wizard(false).attestGoLive(officer, ORG_I, "all checks reviewed");
        expect(await stageOf()).toBe("onboarding"); // an attestation opens nothing

        const activateOrg = createOrganizationActivator(
          app.db,
          createOnboardingTenantReader(app.db),
          undefined,
          (org) => reader.invalidate(org),
        );
        await wizard(false, {
          activateOrganization: async ({ organizationId, operator, reason }) => {
            await activateOrg(organizationId, {
              reason: `go-live approved: ${reason}`,
              actorUserId: operator.userId,
              actorMembershipId: operator.membershipId,
            });
          },
        }).approveGoLive("wiz-i", OPS, "reviewed the evidence and the BAA");
        expect(await stageOf()).toBe("live");
      } finally {
        await app2.close();
        resetAuthorizationContract();
        resetRbacEngine();
      }
    });
  });

  it("a refused shred request leaves a data.destruction_blocked audit row, written by the real platform login", async () => {
    const org = "99999999-9999-4999-8999-999999997709";
    const certificate = "33333333-3333-4333-8333-333333337709";
    await admin.query(
      `INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,'wiz-shred','Shred Hospice LLC','Shred Hospice','active')`,
      [org],
    );
    await admin.query(
      `INSERT INTO tenant_account (organization_id,status,legal_business_name,billing_contact_email,breach_notification_email)
       VALUES ($1,'destruction_pending','Shred Hospice LLC','billing@shred.test','breach@shred.test')`,
      [org],
    );

    await expect(
      runWithRequestContext(
        { organizationId: org, userId: OPS_USER, correlationId: "wiz-shred-refusal" },
        () =>
          backend().service.requestShred("wiz-shred", OPS_MEMBERSHIP, {
            transitionReason: "retention window elapsed",
            destructionCertificateId: certificate,
          }),
      ),
    ).rejects.toMatchObject({ code: "SHRED_ERASER_SET_NOT_READY" });

    const { rows } = await admin.query(
      `SELECT organization_id, actor_user_id, correlation_id, outcome, severity, context FROM audit_event
        WHERE event_type = 'data.destruction_blocked' AND resource_id = $1`,
      [certificate],
    );
    expect(rows).toEqual([
      {
        organization_id: org,
        actor_user_id: OPS_USER,
        correlation_id: "wiz-shred-refusal",
        outcome: "failure",
        severity: "critical",
        context: { actorMembershipId: OPS_MEMBERSHIP, reasonCode: "eraser_set_not_ready" },
      },
    ]);
  });
});
