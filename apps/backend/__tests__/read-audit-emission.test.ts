/**
 * M4 §3.4 — PHI read-audit EMISSION (apps/backend/src/bootstrap/plugins/read-audit.ts).
 *
 * The preSerialization hook writes the actual read event on a successful response: `<kind>.viewed`
 * for a single chart open, `<kind>.list_viewed` (count) for a list — through withOrgContext so the row
 * is org-scoped. A justified waiver emits nothing; a non-2xx emits nothing; an ordinary failure is
 * best-effort. Routes that opt into fail-closed auditing withhold the response when the audit write
 * fails. Here a fake transactional DB captures the audit rows the hook inserts.
 */

import {
  createInMemoryEffectivePermissionStore,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import type { DbClient } from "@chartwarden/db";
import type { FastifyRequest } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { registerM23AbacPredicates } from "../src/modules/23-billing-medicare/abac-predicates";
import { registerClaimsRoutes } from "../src/modules/23-billing-medicare/routes/claims.routes";
import type { M23ReadRouteService } from "../src/modules/23-billing-medicare/routes/read-service";
import type { M23WriteRouteService } from "../src/modules/23-billing-medicare/routes/write-service";
import type { ClaimAssemblyService } from "../src/modules/23-billing-medicare/services/claim-assembly";

interface CapturedRow {
  organizationId?: string;
  actorUserId?: string;
  severity?: string;
  eventType: string;
  resourceKind: string;
  resourceId?: string;
  context?: Record<string, unknown>;
}

let captured: CapturedRow[] = [];

/** Minimal transactional DB satisfying withOrgContext (transaction → tx.execute + tx.insert().values()). */
const fakeTx = {
  execute: async () => undefined,
  insert: () => ({
    values: async (row: CapturedRow) => {
      captured.push(row);
    },
  }),
};
const fakeDb = {
  transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx),
} as unknown as DbClient;

/** Stub auth: bind an org + user onto request.context so governed reads resolve + emit. */
function auth(request: FastifyRequest): void {
  request.context.userId = "u_1";
  request.context.organizationId = "org_a";
}

function makeApp(db: DbClient = fakeDb, readAuditPrefixes = ["/api/v1/patients"]) {
  return buildServer({
    db,
    authenticate: auth,
    readAuditPrefixes,
    security: { rateLimitEnabled: false },
  });
}

const ASSEMBLY_PROVIDER = "33333333-3333-4333-8333-333333333333";

function makeM23AssemblyApp(db: DbClient, patients: readonly Record<string, string>[]) {
  const permissions = createInMemoryEffectivePermissionStore([
    {
      orgId: "org_a",
      userId: "u_1",
      grants: [
        {
          roleKey: "biller",
          enabled: true,
          expiresAt: null,
          permissionKeys: ["billing.claim.assemble"],
        },
      ],
    },
  ]);
  registerEffectivePermissionResolver(permissions.store);
  registerAbacRegistry();
  registerM23AbacPredicates();

  const app = buildServer({
    db,
    authenticate: (request) => {
      auth(request);
      request.context.roles = ["biller"];
      request.context.providerEntityIds = [ASSEMBLY_PROVIDER];
    },
    readAuditPrefixes: ["/api/v1/billing"],
    security: { rateLimitEnabled: false },
  });
  const readService = {
    listAssemblyPatients: async () => patients,
  } as unknown as M23ReadRouteService;
  registerClaimsRoutes(app, {
    readService,
    writeService: {} as M23WriteRouteService,
    assemblyService: {} as ClaimAssemblyService,
    payerRouteStatus: async () => ({
      status: "not_configured",
      reasonCode: "CLAIMMD_PAYER_ROUTE_MISSING_OR_INACTIVE",
    }),
  });
  return app;
}

beforeEach(() => {
  captured = [];
  resetAuthorizationContract();
  resetRbacEngine();
});

describe("read-audit emission (preSerialization)", () => {
  it("emits <kind>.viewed for a single chart open with the resource id", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/:id",
      { config: { auditRead: { resourceKind: "patient", patientIdParam: "id" } } },
      async () => ({ id: "p1" }),
    );
    const res = await app.inject({ method: "GET", url: "/api/v1/patients/p1" });
    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(1);
    expect(captured[0].eventType).toBe("patient.viewed");
    expect(captured[0].resourceKind).toBe("patient");
    expect(captured[0].resourceId).toBe("p1");
  });

  it("attributes a privileged platform read to the authorized target tenant and server-derived patient", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/platform/:organizationId/:id",
      {
        config: {
          auditRead: {
            resourceKind: "intake_review_workspace",
            resourceIdParam: "id",
            organizationIdParam: "organizationId",
            patientIdContextAttribute: "readAuditPatientId",
            severity: "critical",
            failClosed: true,
          },
        },
      },
      async (request) => {
        request.context.attributes.readAuditPatientId = "patient-1";
        return { ok: true };
      },
    );
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/patients/platform/tenant-target/batch-1",
    });
    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      organizationId: "tenant-target",
      actorUserId: "u_1",
      severity: "critical",
      resourceKind: "intake_review_workspace",
      resourceId: "batch-1",
      context: { patientId: "patient-1" },
    });
  });

  it("withholds a privileged platform response when its fail-closed audit write fails", async () => {
    const failingDb = {
      transaction: async () => {
        throw new Error("synthetic audit outage");
      },
    } as unknown as DbClient;
    const app = makeApp(failingDb);
    app.get(
      "/api/v1/patients/platform/:organizationId/:id",
      {
        config: {
          auditRead: {
            resourceKind: "intake_review_workspace",
            resourceIdParam: "id",
            organizationIdParam: "organizationId",
            failClosed: true,
          },
        },
      },
      async () => ({ protectedValue: "must not be disclosed" }),
    );

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/patients/platform/tenant-target/batch-1",
    });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("must not be disclosed");
  });

  it("withholds binary page bytes when the fail-closed onSend audit write fails", async () => {
    const failingDb = {
      transaction: async () => {
        throw new Error("synthetic binary audit outage");
      },
    } as unknown as DbClient;
    const app = makeApp(failingDb);
    app.get(
      "/api/v1/patients/platform-page/:organizationId/:id",
      {
        config: {
          auditRead: {
            resourceKind: "intake_page_image",
            resourceIdParam: "id",
            organizationIdParam: "organizationId",
            failClosed: true,
          },
        },
      },
      async (_request, reply) => reply.type("image/png").send(Buffer.from("protected-binary-page")),
    );

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/patients/platform-page/tenant-target/batch-1",
    });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("protected-binary-page");
  });

  it("withholds a fail-closed response whose read cannot be accounted against an organization or a resource", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/no-organization/:id",
      {
        config: {
          auditRead: {
            resourceKind: "intake_review_workspace",
            resourceIdParam: "id",
            organizationIdParam: "absent",
            failClosed: true,
          },
        },
      },
      async () => ({ protectedValue: "no organization to audit against" }),
    );
    app.get(
      "/api/v1/patients/no-resource/:organizationId",
      {
        config: {
          auditRead: {
            resourceKind: "intake_review_workspace",
            organizationIdParam: "organizationId",
            failClosed: true,
          },
        },
      },
      async () => ({ protectedValue: "no resource to audit" }),
    );

    for (const [url, secret] of [
      ["/api/v1/patients/no-organization/batch-1", "no organization to audit against"],
      ["/api/v1/patients/no-resource/tenant-target", "no resource to audit"],
    ] as const) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain(secret);
    }
    expect(captured).toEqual([]);
  });

  describe("list events and resourceIdParam (fix round 4)", () => {
    const CHANNEL = "11111111-1111-4111-8111-111111111111";
    const listApp = (flags: Record<string, unknown>) => {
      const app = makeApp();
      app.get(
        "/api/v1/things/:id/items",
        {
          config: {
            auditRead: { resourceKind: "thing_line", list: true, resourceIdParam: "id", ...flags },
          },
        },
        async () => ({ items: [{ id: "a" }] }),
      );
      return app;
    };
    it("a list route WITHOUT the opt-in keeps an empty resource id, as every other module's list rows did", async () => {
      await listApp({}).inject({ method: "GET", url: `/api/v1/things/${CHANNEL}/items` });
      expect(captured[0].eventType).toBe("thing_line.list_viewed");
      expect(captured[0].resourceId ?? "").toBe("");
      // main recorded only the request query here; the path param must not start appearing in the filter.
      expect(captured[0].context?.filter ?? {}).not.toHaveProperty("id");
    });
    it("with listResourceId the uuid param is the event's resource id", async () => {
      await listApp({ listResourceId: true }).inject({
        method: "GET",
        url: `/api/v1/things/${CHANNEL}/items`,
      });
      expect(captured[0].resourceId).toBe(CHANNEL);
    });
    it("a param that is not a uuid never becomes the resource id (it stays in the filter)", async () => {
      await listApp({ listResourceId: true }).inject({
        method: "GET",
        url: "/api/v1/things/not-a-uuid/items",
      });
      expect(captured[0].resourceId ?? "").toBe("");
      expect(captured[0].context).toMatchObject({ filter: { id: "not-a-uuid" } });
    });
  });

  it("emits <kind>.list_viewed with a row count for a list read", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients",
      { config: { auditRead: { resourceKind: "patient", list: true } } },
      async () => ({ items: [{ id: "a" }, { id: "b" }, { id: "c" }] }),
    );
    const res = await app.inject({ method: "GET", url: "/api/v1/patients?status=active" });
    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(1);
    expect(captured[0].eventType).toBe("patient.list_viewed");
    expect(captured[0].context?.count).toBe(3);
  });

  it("accounts the M23 assembly patient route against each returned patient", async () => {
    const patientA = "11111111-1111-4111-8111-111111111111";
    const patientB = "22222222-2222-4222-8222-222222222222";
    const app = makeM23AssemblyApp(fakeDb, [
      { patientId: patientA, firstName: "A", lastName: "Synthetic", mrn: "UAT-A" },
      { patientId: patientB, firstName: "B", lastName: "Synthetic", mrn: "UAT-B" },
    ]);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/billing/claims/assembly-patients?providerEntityId=${ASSEMBLY_PROVIDER}`,
    });

    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(2);
    expect(captured).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: "patient.viewed",
          resourceKind: "patient",
          resourceId: patientA,
          context: { patientId: patientA },
        }),
        expect.objectContaining({
          eventType: "patient.viewed",
          resourceKind: "patient",
          resourceId: patientB,
          context: { patientId: patientB },
        }),
      ]),
    );
  });

  it("emits nothing for a justified waiver route", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/census-metrics",
      { config: { auditRead: { none: "aggregate counts only" } } },
      async () => ({ active: 5 }),
    );
    const res = await app.inject({ method: "GET", url: "/api/v1/patients/census-metrics" });
    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(0);
  });

  it("emits nothing on a non-2xx response", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/:id",
      { config: { auditRead: { resourceKind: "patient", patientIdParam: "id" } } },
      async (_req, reply) => reply.code(404).send({ error: "not found" }),
    );
    const res = await app.inject({ method: "GET", url: "/api/v1/patients/nope" });
    expect(res.statusCode).toBe(404);
    expect(captured).toHaveLength(0);
  });

  it("emits nothing for a non-PHI route (no config.auditRead)", async () => {
    const app = makeApp();
    app.get("/api/v1/widgets", async () => ({ ok: true }));
    const res = await app.inject({ method: "GET", url: "/api/v1/widgets" });
    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(0);
  });
});

/**
 * GAP-079 — where the emitted event gets its `context.patientId`. This matters because the §164.528
 * accounting query joins on exactly that field (`touchesPatient` in the audit query): a read event
 * that cannot name its patient never appears in the patient's accounting report, so it answers the
 * only question the read trail exists to answer with silence. A route keyed by resource id rather
 * than patient id (M39's `/consents/:consentId`) names its patient in the response instead.
 */
describe("read-audit emission — patient attribution (GAP-079)", () => {
  it("attributes the billing assembly coverage list to its patient path parameter", async () => {
    const app = makeApp(fakeDb, ["/api/v1/billing/claims"]);
    app.get(
      "/api/v1/billing/claims/assembly-patients/:patientId/coverage",
      {
        config: {
          auditRead: {
            resourceKind: "patient_payer",
            patientIdParam: "patientId",
            list: true,
          },
        },
      },
      async () => ({ items: [] }),
    );
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/billing/claims/assembly-patients/patient-assembly-test/coverage",
    });
    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      eventType: "patient_payer.list_viewed",
      context: { patientId: "patient-assembly-test" },
    });
  });

  it("attributes a read-only POST preview to the patient id in its request body", async () => {
    const app = makeApp();
    app.post(
      "/api/v1/patients/assembly-preview",
      {
        config: {
          auditRead: {
            resourceKind: "claim_assembly_preview",
            patientIdBodyPath: "patientId",
            fields: ["coverage", "eligibility"],
          },
        },
      },
      async () => ({ available: true }),
    );
    await app.inject({
      method: "POST",
      url: "/api/v1/patients/assembly-preview",
      payload: { patientId: "p_from_body", sensitivePayload: "must not be audited" },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0].eventType).toBe("claim_assembly_preview.viewed");
    expect(captured[0].resourceId).toBe("p_from_body");
    expect(captured[0].context?.patientId).toBe("p_from_body");
    expect(JSON.stringify(captured[0])).not.toContain("must not be audited");
  });

  it("prefers the route param when the route names its patient in the path", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/:patientId/thing",
      {
        config: {
          auditRead: {
            resourceKind: "thing",
            patientIdParam: "patientId",
            patientIdPayloadPath: "data.patientId",
          },
        },
      },
      async () => ({ data: { patientId: "p_from_payload" } }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/p_from_path/thing" });
    expect(captured[0].context?.patientId).toBe("p_from_path");
  });

  it("falls back to the query param (…/eval-audit/by-patient?patientId=…)", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/by-patient",
      {
        config: {
          auditRead: {
            resourceKind: "consent_eval_audit",
            patientIdQueryParam: "patientId",
            list: true,
          },
        },
      },
      async () => ({ data: [{ id: "e1" }] }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/by-patient?patientId=p_from_query" });
    expect(captured[0].eventType).toBe("consent_eval_audit.list_viewed");
    expect(captured[0].context?.patientId).toBe("p_from_query");
  });

  it("falls back to a payload path, indexing arrays by numeric segment", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/consent/:consentId",
      {
        config: {
          auditRead: {
            resourceKind: "consent",
            resourceIdParam: "consentId",
            patientIdPayloadPath: "data.0.patientId",
          },
        },
      },
      async () => ({ data: [{ patientId: "p_from_payload" }] }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/consent/c1" });
    expect(captured[0].resourceId).toBe("c1");
    expect(captured[0].context?.patientId).toBe("p_from_payload");
  });

  it("takes the first payload path that resolves (M39's two ancestor chains — either may be empty)", async () => {
    const app = makeApp();
    const cfg = {
      config: {
        auditRead: {
          resourceKind: "consent_version_chain",
          resourceIdParam: "consentId",
          patientIdPayloadPath: ["data.supersedes.0.patientId", "data.renewedFrom.0.patientId"],
        },
      },
    };
    app.get("/api/v1/patients/chain/:consentId", cfg, async () => ({
      data: { supersedes: [], renewedFrom: [{ patientId: "p_renewed" }] },
    }));
    await app.inject({ method: "GET", url: "/api/v1/patients/chain/c1" });
    expect(captured[0].context?.patientId).toBe("p_renewed");
  });

  it("emits with no patientId — rather than throwing — when no path resolves", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/empty/:consentId",
      {
        config: {
          auditRead: {
            resourceKind: "consent_renewal_cycle",
            resourceIdParam: "consentId",
            patientIdPayloadPath: "data.0.patientId",
          },
        },
      },
      // No rows → nothing about a patient was disclosed, so an unattributed event is correct.
      async () => ({ data: [] }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/empty/c1" });
    expect(captured).toHaveLength(1);
    expect(captured[0].context?.patientId).toBeUndefined();
    expect(captured[0].resourceId).toBe("c1");
  });
});

describe("read-audit emission for a multi-patient read (patientIdsPayload)", () => {
  it("emits one <kind>.viewed event per distinct patient, skipping rows without a patient id", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/handoff/:handoffId",
      {
        config: {
          auditRead: {
            resourceKind: "clinical_handoff",
            resourceIdParam: "handoffId",
            patientIdsPayload: { path: "handoff.items", key: "patient_id" },
          },
        },
      },
      async () => ({
        handoff: {
          items: [
            { patient_id: "p1" },
            { patient_id: "p2" },
            { patient_id: "p1" },
            { patient_id: null },
          ],
        },
      }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/handoff/h1" });
    expect(captured.map((r) => r.context?.patientId).sort()).toEqual(["p1", "p2"]);
    expect(captured.every((r) => r.resourceId === "h1")).toBe(true);
    expect(captured.every((r) => r.eventType === "clinical_handoff.viewed")).toBe(true);
  });

  it("still emits one unattributed event when the array is empty", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/handoff/:handoffId",
      {
        config: {
          auditRead: {
            resourceKind: "clinical_handoff",
            resourceIdParam: "handoffId",
            patientIdsPayload: { path: "handoff.items", key: "patient_id" },
          },
        },
      },
      async () => ({ handoff: { items: [] } }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/handoff/h1" });
    expect(captured).toHaveLength(1);
    expect(captured[0].context?.patientId).toBeUndefined();
  });
});

describe("read-audit emission for a read that discloses nothing", () => {
  it("emits no event (and no failing insert) when the result names no resource and no patient", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/review-items",
      {
        config: {
          auditRead: {
            resourceKind: "messaging_review_item",
            resourceIdPayloadPath: "items.0.id",
            patientIdsPayload: { path: "items", key: "patient_id" },
          },
        },
      },
      async () => ({ items: [] }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/review-items" });
    expect(captured).toHaveLength(0);
  });
});

describe("read-audit emission for a PHI-bearing POST (resourceIdPayloadPath)", () => {
  it("accounts a created resource against its payload id, one event per distinct patient", async () => {
    const app = makeApp();
    app.post(
      "/api/v1/patients/handoff",
      {
        config: {
          auditRead: {
            resourceKind: "clinical_handoff",
            resourceIdPayloadPath: "handoff.id",
            patientIdsPayload: { path: "handoff.items", key: "patient_id" },
          },
        },
      },
      async () => ({
        handoff: { id: "h9", items: [{ patient_id: "p1" }, { patient_id: "p2" }] },
      }),
    );
    await app.inject({ method: "POST", url: "/api/v1/patients/handoff", payload: {} });
    expect(captured.map((r) => r.context?.patientId).sort()).toEqual(["p1", "p2"]);
    expect(captured.every((r) => r.resourceId === "h9")).toBe(true);
  });
});

/** GAP-013 — Fastify skips preSerialization for Buffer/string payloads; onSend must still audit them. */
describe("read-audit emission for binary replies (GAP-013)", () => {
  it("writes exactly one <kind>.viewed row for a Buffer reply and no payload bytes", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/:id/image",
      { config: { auditRead: { resourceKind: "page_image", resourceIdParam: "id" } } },
      async (_req, reply) =>
        reply.header("content-type", "image/png").send(Buffer.from("SECRET-PHI-BYTES")),
    );
    const res = await app.inject({ method: "GET", url: "/api/v1/patients/up1/image" });
    expect(res.statusCode).toBe(200);
    expect(captured).toHaveLength(1);
    expect(captured[0].eventType).toBe("page_image.viewed");
    expect(captured[0].resourceId).toBe("up1");
    expect(JSON.stringify(captured[0])).not.toContain("SECRET-PHI-BYTES");
  });

  it("does not double-emit for a JSON reply", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/:id",
      { config: { auditRead: { resourceKind: "patient", patientIdParam: "id" } } },
      async () => ({ id: "p1" }),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/p1" });
    expect(captured).toHaveLength(1);
  });

  it("emits nothing for a non-2xx binary reply", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/:id/image",
      { config: { auditRead: { resourceKind: "page_image", resourceIdParam: "id" } } },
      async (_req, reply) => reply.code(404).send(Buffer.from("x")),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/up1/image" });
    expect(captured).toHaveLength(0);
  });

  it("refuses to honor a list config on a binary reply (writes no misleading row)", async () => {
    const app = makeApp();
    app.get(
      "/api/v1/patients/export",
      { config: { auditRead: { resourceKind: "patient", list: true } } },
      async (_req, reply) => reply.send(Buffer.from("csv")),
    );
    await app.inject({ method: "GET", url: "/api/v1/patients/export" });
    expect(captured).toHaveLength(0);
  });
});
