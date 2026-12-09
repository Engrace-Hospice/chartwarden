/**
 * The receiving hospice's Medicare transfer notice (TOB 8xC), END TO END over real Postgres.
 *
 * CMS Pub. 100-04 ch. 11 §20.1.3 (Rev. 12847): "The admitting hospice submits a transfer notice after the
 * transfer has occurred ... The 8XC does not get submitted until after the other provider has finalized their
 * billing." Transfers from the same CCN are not allowed; a beneficiary changes hospices once per benefit
 * period; the receiving hospice's From date must equal the transferring hospice's Through date.
 *
 * Nothing on the path is stubbed except the two external wires (the X12 gateway and the MAC transport): the
 * REAL M6 write service records the transfer-in as the NOBYPASSRLS `chartwarden_app` role → the REAL
 * catalog-validating publisher writes `m6.transfer.created` → the REAL dispatcher delivers it → M23's
 * consumer drafts through the real repository under RLS → the real transfer-notice service confirms and
 * submits → the real worker processor transmits → the real 999 / 277CA ack crons route the acks by the
 * submission's kind.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m23:transfer-notice:live
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resetAbacRegistry, resetAuthorizationContract, resetRbacEngine } from "@chartwarden/auth";
import { createDbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ActiveOrgEnumerator } from "../src/bootstrap/active-org-enumerator";
import { createOutboxDispatcher } from "../src/bootstrap/outbox-dispatcher";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import {
  buildProviderEntityLocationLister,
  buildRequiredProviderEntityCcnResolver,
} from "../src/bootstrap/provider-entity-resolver";
import { getSeam, registerSeam } from "../src/bootstrap/seams/registry";
import { createDbAdmissionRouteService } from "../src/modules/06-admission/admission-route-service-db";
import {
  M6_OUTBOX_EVENTS,
  claimAssemblyRangeContextForOrg,
  transferInNoticeContextForOrg,
} from "../src/modules/06-admission/index";
import { M10_OUTBOX_EVENTS } from "../src/modules/10-hope/index";
import { M11_OUTBOX_EVENTS } from "../src/modules/11-orders/index";
import { M12_OUTBOX_EVENTS } from "../src/modules/12-dosespot/index";
import { M13_OUTBOX_EVENTS } from "../src/modules/13-emar/index";
import { M14_OUTBOX_EVENTS } from "../src/modules/14-idg/index";
import { M15_OUTBOX_EVENTS } from "../src/modules/15-discipline-care-plans/index";
import { M16_OUTBOX_EVENTS } from "../src/modules/16-bereavement/index";
import { M20_OUTBOX_EVENTS } from "../src/modules/20-field-safety/index";
import { M21_OUTBOX_EVENTS } from "../src/modules/21-supplies/index";
import { M22_OUTBOX_EVENTS } from "../src/modules/22-documents/index";
import {
  M23_OUTBOX_EVENTS,
  buildM23TransferNoticeDraftConsumer,
  buildTransferNoticeService,
} from "../src/modules/23-billing-medicare/index";
import {
  type M23WorkerDeps,
  runAckPull277ca,
  runAckPull999,
  runTransferNoticeSubmitJob,
} from "../src/modules/23-billing-medicare/jobs/m23-jobs";
import { runTransferNoticeSubmit } from "../src/modules/23-billing-medicare/jobs/transfer-notice-jobs";
import {
  buildM23ApplicationNoticeWriteService,
  buildM23ApplicationTransferNoticeService,
} from "../src/modules/23-billing-medicare/services/application-notice-services";
import { resolveRhcCarryOver } from "../src/modules/23-billing-medicare/services/rhc-carry-over";
import { createTenantClearinghouseReader } from "../src/modules/23-billing-medicare/tenant-clearinghouse/choice";
import { M25_OUTBOX_EVENTS } from "../src/modules/25-remittance/index";
import { M27_OUTBOX_EVENTS } from "../src/modules/27-cost-report/index";
import { M33_OUTBOX_EVENTS } from "../src/modules/33-reporting/index";
import { M37_OUTBOX_EVENTS } from "../src/modules/37-ipu/index";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";
import { admitViaQualifiedReferral, registerM5IntakeSeams } from "./_m6-admit";
import {
  buildM23NoticeRouteTestApp,
  mountM23NoticeRouteGroup,
} from "./_m23-outside-notice-route-app";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const USER = "33333333-3333-3333-3333-333333333333";
const ATTENDING = "77777777-7777-7777-7777-777777777777";
const MD = "66666666-6666-6666-6666-666666666666";
const CCN: Record<string, string> = { [ORG_A]: "381501", [ORG_B]: "381502" };
const SENDING_CCN = "381777";
const SENDING_NPI = "1234567893";
const TRANSFER_DATE = "2026-03-10";
type NoticePorts = NonNullable<Parameters<typeof buildTransferNoticeService>[1]>;

describe.skipIf(!DB_URL)("M23 transfer notice (TOB 8xC) — LIVE Postgres", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  let svc: ReturnType<typeof createDbAdmissionRouteService>;
  let dispatcher: ReturnType<typeof createOutboxDispatcher>;
  let notices: ReturnType<typeof buildTransferNoticeService>;
  let noticePorts: NoticePorts;
  /** The same service with the composition root's `billsOutside` binding over the real choice table (CW-AC-20). */
  let noticesWithChoice: ReturnType<typeof buildTransferNoticeService>;
  let workerDeps: M23WorkerDeps;
  const providerOf: Record<string, string> = {};
  const membershipOf: Record<string, string> = {};
  const enqueued: { queue: string; payload: Record<string, unknown> }[] = [];
  const generated: Record<string, unknown>[] = [];
  let pending999: { rawFileUri: string }[] = [];
  let pending277: { rawFileUri: string }[] = [];
  let parsed999: unknown[] = [];
  let parsed277: unknown[] = [];

  const actor = (org: string) => ({
    organizationId: org,
    userId: USER,
    roles: ["billing_manager"],
    membershipId: membershipOf[org] as string,
    stepUpRecent: true,
    actorKind: "user",
  });

  async function applyMigrations() {
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES)
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort())
      await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
  }

  /** An admission in intake, sited on the org's provider, dated on the transfer date. */
  async function intakeAdmission(org: string): Promise<string> {
    const { admissionId } = await admitViaQualifiedReferral(svc, admin, {
      hospicePhysicianId: MD,
      organizationId: org,
      actorUserId: USER,
      patientId: randomUUID(),
      admissionAt: `${TRANSFER_DATE}T12:00:00.000Z`,
    });
    const { rows } = await admin.query("SELECT version FROM admission WHERE id=$1", [admissionId]);
    await svc.updateAdmission(
      org,
      admissionId,
      { providerEntityId: providerOf[org] } as never,
      Number(rows[0].version),
    );
    return admissionId;
  }

  async function transferIn(
    org: string,
    admissionId: string,
    over: Record<string, unknown> = {},
  ): Promise<void> {
    await svc.transferIn(
      org,
      admissionId,
      {
        effectiveDate: TRANSFER_DATE,
        otherHospiceName: "Sending Hospice of Oregon",
        otherHospiceCcn: SENDING_CCN,
        otherHospiceNpi: SENDING_NPI,
        // accept seeded period 1 on this admission, so the carried sequence is 2.
        priorBenefitPeriodSequence: 2,
        priorElectionStartDate: "2026-01-01",
        hospiceMedicalDirectorId: MD,
        attendingPhysicianId: ATTENDING,
        narrative: "Family relocated; records received from the sending hospice.",
        ...over,
      } as never,
      USER,
    );
  }

  async function noticeRowsFor(admissionId: string) {
    const { rows } = await admin.query(
      `SELECT id, organization_id, action, state, tob, statement_from_date::text AS from_date,
              admission_date::text AS admission_date, benefit_period_sequence, prior_hospice_ccn,
              prior_hospice_npi, provider_ccn, attending_physician_id, certifying_physician_id,
              payer_control_number, version
         FROM transfer_notice_record WHERE admission_id=$1 ORDER BY created_at`,
      [admissionId],
    );
    return rows;
  }

  async function draftedNoticeFor(org: string): Promise<{ admissionId: string; id: string }> {
    const admissionId = await intakeAdmission(org);
    await transferIn(org, admissionId);
    await dispatcher.tick();
    const rows = await noticeRowsFor(admissionId);
    expect(rows).toHaveLength(1);
    return { admissionId, id: rows[0].id as string };
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await applyMigrations();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A'),($2,'org-b','B','B')",
      [ORG_A, ORG_B],
    );
    await admin.query(
      `INSERT INTO "user" (id,email) VALUES ($1,'tn@x.test'),($2,'tnmd@x.test'),($3,'tnat@x.test')`,
      [USER, MD, ATTENDING],
    );
    for (const org of [ORG_A, ORG_B]) {
      providerOf[org] = (
        await admin.query(
          `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
           VALUES ($1,$2,$3,$4,'\\x00','12-31') RETURNING id`,
          [
            org,
            CCN[org],
            `Hospice ${org.slice(0, 4)}`,
            org === ORG_A ? "1245319599" : "1679576722",
          ],
        )
      ).rows[0].id as string;
      await admin.query(
        `INSERT INTO location (provider_entity_id, name, address_line1, city, state, postal_code, timezone, status)
         VALUES ($1,'Loc','1 St','Town','OR','97000','America/Los_Angeles','active')`,
        [providerOf[org]],
      );
      membershipOf[org] = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [USER, org],
        )
      ).rows[0].id as string;
    }
    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    handle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
    registerM5IntakeSeams(handle.db);

    const catalog = buildBootOutboxCatalog([
      M6_OUTBOX_EVENTS,
      M10_OUTBOX_EVENTS,
      M11_OUTBOX_EVENTS,
      M12_OUTBOX_EVENTS,
      M13_OUTBOX_EVENTS,
      M14_OUTBOX_EVENTS,
      M15_OUTBOX_EVENTS,
      M16_OUTBOX_EVENTS,
      M20_OUTBOX_EVENTS,
      M21_OUTBOX_EVENTS,
      M22_OUTBOX_EVENTS,
      M23_OUTBOX_EVENTS,
      M25_OUTBOX_EVENTS,
      M27_OUTBOX_EVENTS,
      M33_OUTBOX_EVENTS,
      M37_OUTBOX_EVENTS,
    ]);
    const publisher = buildTxOutboxPublisher(catalog);
    const bind = (module: string) => ({
      publish: (tx: unknown, e: Record<string, unknown>) =>
        publisher.publish(tx as never, { ...e, callerModule: module } as never),
    });

    svc = createDbAdmissionRouteService(
      handle.db,
      bind("m6") as never,
      undefined,
      {
        async belongsToOrg(organizationId: string, providerEntityId: string) {
          const { rows } = await admin.query(
            "SELECT 1 FROM provider_entity WHERE id=$1 AND organization_id=$2",
            [providerEntityId, organizationId],
          );
          return rows.length > 0;
        },
      },
      { activeLocationsFor: buildProviderEntityLocationLister(handle.db) },
    );

    const orgs: ActiveOrgEnumerator = {
      listActiveOrgs: async () => [{ organizationId: ORG_A }, { organizationId: ORG_B }],
    };
    dispatcher = createOutboxDispatcher({
      db: handle.db,
      orgs,
      consumers: [
        buildM23TransferNoticeDraftConsumer({
          db: handle.db as never,
          outbox: bind("m23") as never,
          resolveTransferIn: (org, transferEventId) =>
            transferInNoticeContextForOrg(handle.db, org, transferEventId),
          resolveCcn: buildRequiredProviderEntityCcnResolver(handle.db),
        }),
      ],
      eventCatalog: catalog,
      options: { log: () => {} },
    });

    noticePorts = {
      outbox: bind("m23") as never,
      jobs: {
        async enqueue(queue, dedupeKey, payload) {
          enqueued.push({ queue, payload });
          return { jobId: `outbox:${dedupeKey}` };
        },
      },
      transferInFacts: (org, transferEventId) =>
        transferInNoticeContextForOrg(handle.db, org, transferEventId),
    };
    notices = buildTransferNoticeService(handle.db as never, noticePorts);
    // The composition root's own binding (index.ts): the org's real choice row, read as the app role on its RLS scope, no cache.
    const choices = createTenantClearinghouseReader({
      db: handle.db as never,
      platformFallback: () => null,
    });
    noticesWithChoice = buildTransferNoticeService(handle.db as never, {
      ...noticePorts,
      billsOutside: async (org) => (await choices.choiceForOrg(org)).vendor === "outside",
    });

    workerDeps = {
      connection: {} as never,
      db: handle.db as never,
      outbox: bind("m23") as never,
      x12: {
        generate837i: async () => ({ x12: "", correlationId: "" }),
        generateNoe: async () => ({ x12: "", correlationId: "" }),
        generateNotr: async () => ({ x12: "", correlationId: "" }),
        async generateTransferNotice(input) {
          generated.push(input as never);
          return { x12: "ISA*...~", correlationId: `corr-${input.transferNoticeId}` };
        },
        parse999: async () => parsed999 as never,
        parse277ca: async () => parsed277 as never,
      },
      macPortal: {
        upload: async (input) => ({
          accepted: true,
          generatedFileUri: `s3://notices/${input.controlNumber}.x12`,
        }),
        pullPending999: async () => pending999,
        pullPending277ca: async () => pending277,
        probeHealth: async () => true,
      },
      jurisdictions: { listJurisdictions: async () => [{ macJurisdiction: "ngs_j6" }] },
    };
  }, 180_000);

  afterAll(async () => {
    await handle?.close();
    if (admin) await admin.end();
  });

  it("drafts an original 81C when M6 records a transfer-in — dated from the transfer, held for the prior hospice", async () => {
    const admissionId = await intakeAdmission(ORG_A);
    await transferIn(ORG_A, admissionId);
    expect(await noticeRowsFor(admissionId)).toHaveLength(0);

    await dispatcher.tick();

    const rows = await noticeRowsFor(admissionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      organization_id: ORG_A,
      action: "original",
      state: "DRAFT",
      tob: "81C",
      from_date: TRANSFER_DATE,
      admission_date: TRANSFER_DATE,
      benefit_period_sequence: 2,
      prior_hospice_ccn: SENDING_CCN,
      prior_hospice_npi: SENDING_NPI,
      provider_ccn: CCN[ORG_A],
      attending_physician_id: ATTENDING,
      certifying_physician_id: MD,
    });
    const { rows: events } = await admin.query(
      "SELECT organization_id FROM outbox_event WHERE event_type='m23.transfer_notice.draft_created' AND payload->>'transferNoticeId'=$1",
      [rows[0].id],
    );
    expect(events).toEqual([{ organization_id: ORG_A }]);

    const view = await notices.get(actor(ORG_A), rows[0].id as string);
    expect(view.blockers.map((b) => b.code)).toEqual(["PRIOR_BILLING_NOT_CONFIRMED"]);
    expect(view.allowedActions).not.toContain("submit");
    await expect(
      notices.submit(actor(ORG_A), view.transferNoticeId, { expectedVersion: view.version }),
    ).rejects.toMatchObject({ code: "TRANSFER_NOTICE_BLOCKED", statusCode: 422 });
  });

  it("confirm → submit → worker → 999 → 277CA accepted, the whole filing", async () => {
    const { id } = await draftedNoticeFor(ORG_A);
    let view = await notices.get(actor(ORG_A), id);

    // A Through date one day short is a gap in care: Medicare would reject the transfer.
    view = await notices.confirmPriorBilling(actor(ORG_A), id, {
      expectedVersion: view.version,
      priorHospiceThroughDate: "2026-03-09",
      priorHospicePatientStatus: "50",
    });
    expect(view.blockers.map((b) => b.code)).toEqual(["CONTINUITY_GAP"]);

    view = await notices.confirmPriorBilling(actor(ORG_A), id, {
      expectedVersion: view.version,
      priorHospiceThroughDate: TRANSFER_DATE,
      priorHospicePatientStatus: "51",
    });
    expect(view.blockers).toEqual([]);
    expect(view.allowedActions).toContain("submit");

    const accepted = await notices.submit(actor(ORG_A), id, { expectedVersion: view.version });
    expect(accepted.kind).toBe("transfer_notice");
    expect(enqueued.at(-1)).toEqual({
      queue: "transfer_notice.submit",
      payload: { transferNoticeId: id, submissionId: accepted.submissionId },
    });
    const { rows: subs } = await admin.query(
      "SELECT kind::text AS kind, outcome::text AS outcome, transfer_notice_id FROM claim_submission WHERE id=$1",
      [accepted.submissionId],
    );
    expect(subs).toEqual([{ kind: "transfer_notice", outcome: "queued", transfer_notice_id: id }]);
    expect((await noticeRowsFor(view.admissionId))[0].state).toBe("READY");

    // The BullMQ processor, as the app role in an org-scoped tx, holds: dispatch is not authorized until CM-4A wires an
    // authoritative source, so it transmits nothing and changes nothing.
    const job = {
      organizationId: ORG_A,
      transferNoticeId: id,
      submissionId: accepted.submissionId,
    };
    await expect(
      withOrgContext(handle.db, { organizationId: ORG_A, userId: "" }, (tx) =>
        runTransferNoticeSubmitJob(tx as never, workerDeps, job),
      ),
    ).rejects.toThrow("M23_NOTICE_DISPATCH_NOT_AUTHORIZED");
    expect((await noticeRowsFor(view.admissionId))[0].state).toBe("READY");

    // The filing itself runs through the underlying 8xC/8xD processor with the ports the worker used to hand it.
    const { x12, macPortal, outbox } = workerDeps;
    if (!x12?.generateTransferNotice || !macPortal || !outbox)
      throw new Error("the suite's worker deps are missing the transfer-notice ports");
    const generateTransferNotice = x12.generateTransferNotice.bind(x12);
    await withOrgContext(handle.db, { organizationId: ORG_A, userId: "" }, (tx) =>
      runTransferNoticeSubmit(
        tx as never,
        {
          generate: generateTransferNotice,
          upload: (input) => macPortal.upload(input),
          outbox: outbox as never,
          now: () => new Date(),
        },
        job,
      ),
    );
    expect(generated.at(-1)).toMatchObject({
      transferNoticeId: id,
      document: {
        tob: "81C",
        frequencyCode: "C",
        statementFromDate: TRANSFER_DATE,
        admissionDate: TRANSFER_DATE,
        conditionCodes: [],
        attendingPhysicianId: ATTENDING,
        otherPhysicianId: MD,
      },
    });
    expect((await noticeRowsFor(view.admissionId))[0].state).toBe("SUBMITTED");

    pending999 = [{ rawFileUri: `999-${id}` }];
    parsed999 = [
      {
        organizationId: ORG_A,
        claimId: "",
        submissionId: accepted.submissionId,
        claimControlNumber: view.controlNumber,
        accepted: true,
        reasonCodes: [],
        ackFileUri: `s3://acks/999-${id}`,
      },
    ];
    await runAckPull999(workerDeps);
    expect((await noticeRowsFor(view.admissionId))[0].state).toBe("ACK_PENDING");

    pending277 = [{ rawFileUri: `277-${id}` }];
    parsed277 = [
      {
        organizationId: ORG_A,
        claimId: "",
        submissionId: accepted.submissionId,
        outcome: "accepted",
        payerClaimControlNumber: "PAYER-8XC-1",
        reasonCodes: [],
        ackFileUri: `s3://acks/277-${id}`,
      },
    ];
    await runAckPull277ca(workerDeps);
    const done = (await noticeRowsFor(view.admissionId))[0];
    expect(done.state).toBe("ACK_ACCEPTED");
    expect(done.payer_control_number).toBe("PAYER-8XC-1");
    const { rows: acks } = await admin.query(
      "SELECT kind::text AS kind, claim_id FROM claim_acknowledgment WHERE submission_id=$1 ORDER BY ack_received_at, kind",
      [accepted.submissionId],
    );
    expect(acks.map((a) => a.kind).sort()).toEqual(["ack_277ca", "ack_999"]);
    expect(acks.every((a) => a.claim_id === null)).toBe(true);
    const { rows: acceptedEvents } = await admin.query(
      "SELECT 1 FROM outbox_event WHERE event_type='m23.transfer_notice.accepted' AND payload->>'transferNoticeId'=$1",
      [id],
    );
    expect(acceptedEvents).toHaveLength(1);

    // §20.1.3 correction: a new 8xC whose From is the corrected date, with OC 56 (date on file) + CC D0.
    const corrected = await notices.correctDate(actor(ORG_A), id, {
      correctedTransferDate: "2026-03-11",
    });
    expect(corrected).toMatchObject({
      action: "correction",
      supersedesNoticeId: id,
      tob: "81C",
      statementFromDate: "2026-03-11",
      originalTransferDate: TRANSFER_DATE,
      conditionCodes: ["D0"],
    });
    expect(corrected.occurrenceCodes).toEqual([{ code: "56", date: TRANSFER_DATE }]);
    // The original now has a live follow-up, so it offers no second correction or void.
    expect((await notices.get(actor(ORG_A), id)).allowedActions).toEqual([]);
    await expect(notices.voidNotice(actor(ORG_A), id)).rejects.toThrow(/in progress/);
  });

  it("refuses a transfer-in from our own CCN, and records nothing", async () => {
    const admissionId = await intakeAdmission(ORG_A);
    await expect(
      transferIn(ORG_A, admissionId, { otherHospiceCcn: CCN[ORG_A] }),
    ).rejects.toMatchObject({ code: "TRANSFER_SAME_PROVIDER", statusCode: 422 });
    const { rows } = await admin.query("SELECT 1 FROM transfer_event WHERE admission_id=$1", [
      admissionId,
    ]);
    expect(rows).toHaveLength(0);
    await dispatcher.tick();
    expect(await noticeRowsFor(admissionId)).toHaveLength(0);
  });

  it("refuses a second change of hospice in the same benefit period", async () => {
    const admissionId = await intakeAdmission(ORG_A);
    await transferIn(ORG_A, admissionId);
    await expect(
      transferIn(ORG_A, admissionId, { priorBenefitPeriodSequence: 2 }),
    ).rejects.toMatchObject({ code: "TRANSFER_LIMIT_EXCEEDED", statusCode: 409 });
  });

  it("cancels a draft with a reason, then redrafts it as a fresh original", async () => {
    const { admissionId, id } = await draftedNoticeFor(ORG_A);
    const view = await notices.get(actor(ORG_A), id);
    await expect(
      notices.cancel(actor(ORG_A), id, { expectedVersion: view.version, reason: " " }),
    ).rejects.toMatchObject({ statusCode: 422 });
    const cancelled = await notices.cancel(actor(ORG_A), id, {
      expectedVersion: view.version,
      reason: "Recorded against the wrong admission.",
    });
    expect(cancelled.state).toBe("cancelled");
    expect(cancelled.allowedActions).toEqual(["redraft"]);
    const redrafted = await notices.redraft(actor(ORG_A), id);
    expect(redrafted).toMatchObject({
      action: "original",
      state: "draft",
      supersedesNoticeId: null,
    });
    expect(redrafted.controlNumber).not.toBe(cancelled.controlNumber);
    expect(await noticeRowsFor(admissionId)).toHaveLength(2);
  });

  it("keeps each tenant's notices to itself — service, list and RLS as the app role", async () => {
    const a = await draftedNoticeFor(ORG_A);
    const b = await draftedNoticeFor(ORG_B);
    expect((await noticeRowsFor(b.admissionId))[0].organization_id).toBe(ORG_B);

    await expect(notices.get(actor(ORG_B), a.id)).rejects.toMatchObject({ statusCode: 404 });
    const listB = await notices.list(actor(ORG_B), {}, undefined, 200);
    expect(listB.items.map((n) => n.transferNoticeId)).toContain(b.id);
    expect(listB.items.map((n) => n.transferNoticeId)).not.toContain(a.id);

    const seenFromB = await withOrgContext(
      handle.db,
      { organizationId: ORG_B, userId: USER },
      (tx) => tx.execute(sql`SELECT id FROM transfer_notice_record WHERE id = ${a.id}`),
    );
    expect(seenFromB.rows).toHaveLength(0);
  });
  // CW-AC-20: a tenant that bills outside ChartWarden files its own transfer notices. m23-transfer-notice-outside.test.ts proves the
  // service branch with a stub port; these two prove it over the real choice table, read as the NOBYPASSRLS app role.

  /** A drafted notice whose prior hospice's billing is confirmed: only the clearinghouse choice stands between it and a queued filing. */
  async function submitReadyNoticeFor(org: string) {
    const { admissionId, id } = await draftedNoticeFor(org);
    const draft = await notices.get(actor(org), id);
    const view = await notices.confirmPriorBilling(actor(org), id, {
      expectedVersion: draft.version,
      priorHospiceThroughDate: TRANSFER_DATE,
      priorHospicePatientStatus: "51",
    });
    expect(view.blockers).toEqual([]);
    expect(view.allowedActions).toContain("submit");
    return { admissionId, id, version: view.version };
  }

  /** Everything a submit would touch: its submission rows, the org's outbox, queued jobs, and the notice's own state and version. */
  async function submitFootprint(org: string, id: string, admissionId: string) {
    const submissions = await admin.query(
      "SELECT count(*)::int AS n FROM claim_submission WHERE transfer_notice_id=$1",
      [id],
    );
    const outbox = await admin.query(
      "SELECT count(*)::int AS n FROM outbox_event WHERE organization_id=$1",
      [org],
    );
    const [notice] = await noticeRowsFor(admissionId);
    return {
      submissions: submissions.rows[0].n as number,
      outboxEvents: outbox.rows[0].n as number,
      queuedJobs: enqueued.length,
      state: notice.state as string,
      version: notice.version as number,
    };
  }

  async function outsideTransferRouteApp() {
    return buildM23NoticeRouteTestApp({
      db: handle.db,
      actors: [ORG_A, ORG_B].map((organizationId) => ({
        organizationId,
        userId: USER,
        membershipId: membershipOf[organizationId] as string,
        providerEntityId: providerOf[organizationId] as string,
      })),
      permissions: ["billing.noe.submit", "billing.noe.read"],
      platformFallback: { organizationIds: ORG_A, vendor: "claimmd" },
      mountRoutes(app) {
        const writeService = buildM23ApplicationNoticeWriteService(handle.db as never, {});
        const transferNoticeService = buildM23ApplicationTransferNoticeService(handle.db as never, {
          ...noticePorts,
        });
        mountM23NoticeRouteGroup(app, { writeService, transferNoticeService });
      },
    });
  }

  it("CW-AC-20: refuses a transfer notice at submit with 409 for a tenant whose recorded choice is 'outside', touches nothing, and follows the choice row", async () => {
    // Arrange — the handle really is the NOBYPASSRLS app role (a superuser or BYPASSRLS connection would make this proof empty).
    const who = await withOrgContext(handle.db, { organizationId: ORG_A, userId: "" }, (tx) =>
      tx.execute(
        sql`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      ),
    );
    expect(who.rows).toEqual([
      { rolname: "chartwarden_app", rolsuper: false, rolbypassrls: false },
    ]);
    // ORG_A bills outside (its real config row); ORG_B has recorded no choice. Both notices are ready to submit.
    const outside = await submitReadyNoticeFor(ORG_A);
    const other = await submitReadyNoticeFor(ORG_B);
    await admin.query(
      "INSERT INTO tenant_clearinghouse_config (organization_id, vendor, status, set_by_membership_id) VALUES ($1,'outside','active',$2)",
      [ORG_A, membershipOf[ORG_A]],
    );
    try {
      const before = await submitFootprint(ORG_A, outside.id, outside.admissionId);
      expect(before).toMatchObject({ submissions: 0, state: "DRAFT" });

      // Act + Assert — the refusal is typed and leaves no trace: nothing recorded, published or queued.
      await expect(
        noticesWithChoice.submit(actor(ORG_A), outside.id, { expectedVersion: outside.version }),
      ).rejects.toMatchObject({ code: "CLAIMS_FILE_WITH_YOUR_BILLER", statusCode: 409 });
      expect(await submitFootprint(ORG_A, outside.id, outside.admissionId)).toEqual(before);

      // The choice is per org: ORG_A's row does not hold ORG_B's notice back.
      const queuedBefore = enqueued.length;
      const accepted = await noticesWithChoice.submit(actor(ORG_B), other.id, {
        expectedVersion: other.version,
      });
      expect(accepted.kind).toBe("transfer_notice");
      expect(enqueued.length).toBe(queuedBefore + 1);

      // Nothing is cached or latched: with the row gone the very same notice is queued for filing.
      await admin.query("DELETE FROM tenant_clearinghouse_config WHERE organization_id=$1", [
        ORG_A,
      ]);
      const released = await noticesWithChoice.submit(actor(ORG_A), outside.id, {
        expectedVersion: outside.version,
      });
      expect(released.kind).toBe("transfer_notice");
      const after = await submitFootprint(ORG_A, outside.id, outside.admissionId);
      expect(after).toMatchObject({ submissions: 1, state: "READY" });
    } finally {
      await admin.query("DELETE FROM tenant_clearinghouse_config WHERE organization_id=$1", [
        ORG_A,
      ]);
    }
  });

  it("CW-AC-20: the boot-wired transfer submit route honors the persisted outside choice before the platform fallback", async () => {
    const outside = await submitReadyNoticeFor(ORG_A);
    const other = await submitReadyNoticeFor(ORG_B);
    await admin.query(
      "INSERT INTO tenant_clearinghouse_config (organization_id, vendor, status, set_by_membership_id) VALUES ($1,'outside','active',$2)",
      [ORG_A, membershipOf[ORG_A]],
    );
    const app = await outsideTransferRouteApp();
    try {
      const before = await submitFootprint(ORG_A, outside.id, outside.admissionId);
      const refused = await app.inject({
        method: "POST",
        url: `/api/v1/billing/transfer-notices/${outside.id}/submit`,
        headers: {
          "x-test-org": ORG_A,
          "idempotency-key": `outside-${randomUUID()}`,
        },
        payload: { expectedVersion: outside.version },
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ error: { code: "CLAIMS_FILE_WITH_YOUR_BILLER" } });
      expect(await submitFootprint(ORG_A, outside.id, outside.admissionId)).toEqual(before);

      // A live route whose persisted choice cannot be read returns the typed fail-closed 503 and touches nothing.
      const reader = getSeam("TenantClearinghouseReader");
      registerSeam("TenantClearinghouseReader", {
        choiceForOrg: async () => {
          throw new Error("synthetic tenant clearinghouse read failure");
        },
      });
      try {
        const unreadable = await app.inject({
          method: "POST",
          url: `/api/v1/billing/transfer-notices/${outside.id}/submit`,
          headers: {
            "x-test-org": ORG_A,
            "idempotency-key": `unreadable-${randomUUID()}`,
          },
          payload: { expectedVersion: outside.version },
        });
        expect(unreadable.statusCode).toBe(503);
        expect(unreadable.json()).toMatchObject({
          error: { code: "CLEARINGHOUSE_CHOICE_UNAVAILABLE" },
        });
        expect(await submitFootprint(ORG_A, outside.id, outside.admissionId)).toEqual(before);
      } finally {
        registerSeam("TenantClearinghouseReader", reader);
      }

      // The configured platform fallback is scoped only to ORG_A; it neither overrides its explicit outside row
      // nor changes ORG_B, which has no choice. That tenant may still queue through its ordinary route.
      const accepted = await app.inject({
        method: "POST",
        url: `/api/v1/billing/transfer-notices/${other.id}/submit`,
        headers: {
          "x-test-org": ORG_B,
          "idempotency-key": `in-app-${randomUUID()}`,
        },
        payload: { expectedVersion: other.version },
      });
      expect(accepted.statusCode).toBe(202);
      expect(accepted.json()).toMatchObject({ kind: "transfer_notice" });
    } finally {
      await app.close();
      resetAuthorizationContract();
      resetRbacEngine();
      resetAbacRegistry();
      await admin.query("DELETE FROM tenant_clearinghouse_config WHERE organization_id=$1", [
        ORG_A,
      ]);
    }
  });

  it("CW-AC-20: fails closed with a typed 503 when the clearinghouse choice cannot be read, and touches nothing", async () => {
    // Arrange — a ready notice, and a service whose choice reader sits on a connection pool that is already closed.
    const ready = await submitReadyNoticeFor(ORG_A);
    const brokenHandle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
    await brokenHandle.close();
    const brokenChoices = createTenantClearinghouseReader({
      db: brokenHandle.db as never,
      platformFallback: () => null,
    });
    const failClosed = buildTransferNoticeService(handle.db as never, {
      outbox: {
        publish: () => {
          throw new Error("must not publish");
        },
      } as never,
      jobs: {
        enqueue: async () => {
          throw new Error("must not enqueue");
        },
      },
      billsOutside: async (org) => (await brokenChoices.choiceForOrg(org)).vendor === "outside",
    });
    const before = await submitFootprint(ORG_A, ready.id, ready.admissionId);

    // Act + Assert — never "no" (it could transmit for a tenant that files elsewhere), never "yes" either.
    await expect(
      failClosed.submit(actor(ORG_A), ready.id, { expectedVersion: ready.version }),
    ).rejects.toMatchObject({ code: "CLEARINGHOUSE_CHOICE_UNAVAILABLE", statusCode: 503 });
    expect(await submitFootprint(ORG_A, ready.id, ready.admissionId)).toEqual(before);
  });

  it("carries the sending hospice's inherited-period days into the transfer-in's two-tier RHC count", async () => {
    // Arrange — a transfer-in on 03/10 whose inherited period started 01/01 at the sending hospice.
    const admissionId = await intakeAdmission(ORG_A);
    await transferIn(ORG_A, admissionId);
    const { rows } = await admin.query("SELECT patient_id FROM admission WHERE id=$1", [
      admissionId,
    ]);
    // Act — the claim-assembly range read, as the app role.
    const range = await claimAssemblyRangeContextForOrg(handle.db, ORG_A, rows[0].patient_id, {
      from: TRANSFER_DATE,
      to: TRANSFER_DATE,
    });
    // Assert — the sending hospice's span (with its captured NPI) is a prior stay; our day 1 is the transfer date.
    expect(range?.admission.admissionId).toBe(admissionId);
    expect(range?.admission.rhcPriorStays).toEqual([
      {
        admissionId,
        startedOn: "2026-01-01",
        endedOn: TRANSFER_DATE,
        otherHospice: { npi: SENDING_NPI },
      },
    ]);
    const carry = resolveRhcCarryOver({
      electionDate: TRANSFER_DATE,
      priorStays: range?.admission.rhcPriorStays,
      fallbackPriorDays: range?.admission.rhcPriorHospiceDays ?? 0,
      check: null,
      now: new Date(`${TRANSFER_DATE}T12:00:00.000Z`),
    });
    // 01/01 … 03/09 = 68 days ⇒ the high-rate days are used up at the sending hospice.
    expect(carry.chainDays).toBe(68);
    expect(carry.priorDays).toBe(60);
    expect(carry.highRateDaysRemaining).toBe(0);
    // M6's own fallback count (no stays list, no HETS) counts the same sending span by the same rule.
    expect(range?.admission.rhcPriorHospiceDays).toBe(60);
    const fallbackOnly = resolveRhcCarryOver({
      electionDate: TRANSFER_DATE,
      priorStays: undefined,
      fallbackPriorDays: range?.admission.rhcPriorHospiceDays ?? 0,
      check: null,
      now: new Date(`${TRANSFER_DATE}T12:00:00.000Z`),
    });
    expect(fallbackOnly.priorDays).toBe(carry.priorDays);
  });
});
