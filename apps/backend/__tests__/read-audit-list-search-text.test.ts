/**
 * A list read's audit row records the shape of the request (which filters were used), never the text a
 * person typed into a search box or a tag value: that text is patient or referral content, not metadata.
 * The real route declarations are driven through the real emission hook, with a fake DB that captures the
 * audit insert. Synthetic values only.
 */
import type { DbClient } from "@chartwarden/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { listAuditFilter } from "../src/bootstrap/plugins/read-audit";
import { registerPatientRoutes } from "../src/modules/05-patient/routes/patient-routes";
import { registerAdmissionRoutes } from "../src/modules/06-admission/routes/admission-routes";
import { registerDocumentRoutes } from "../src/modules/22-documents/routes/documents-routes";

const SEARCH_TEXT = "Zzyzx-Testpatient 000-00-0000";
const TAG_VALUE = "Zzyzx-Tagvalue-Testpatient";

interface CapturedRow {
  eventType: string;
  context?: Record<string, unknown>;
}

let captured: CapturedRow[] = [];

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

function auth(request: FastifyRequest): void {
  request.context.userId = "u_1";
  request.context.organizationId = "org_a";
}

/** Run a registrar against a recording stand-in and keep each GET route's `config.auditRead`. */
function auditConfigsOf(register: (app: FastifyInstance) => void): Map<string, unknown> {
  const configs = new Map<string, unknown>();
  const stand = new Proxy(
    {},
    {
      get:
        (_target, method) =>
        (url: unknown, ...rest: unknown[]) => {
          if (method !== "get" || typeof url !== "string") return;
          const options = rest.find((r) => r !== null && typeof r === "object" && "config" in r) as
            | { config?: { auditRead?: unknown } }
            | undefined;
          if (options?.config?.auditRead) configs.set(url, options.config.auditRead);
        },
    },
  ) as unknown as FastifyInstance;
  register(stand);
  return configs;
}

const patientConfigs = () =>
  auditConfigsOf((app) =>
    registerPatientRoutes(app, {
      service: {} as never,
      mergePatients: async () => undefined as never,
    }),
  );

/** Serve `url` with the route's own audit declaration and return the one audit row the read produced. */
async function auditedRead(url: string, auditRead: unknown, search: string): Promise<CapturedRow> {
  const app = buildServer({
    db: fakeDb,
    authenticate: auth,
    readAuditPrefixes: ["/api/v1/patients", "/api/v1/referrals", "/api/v1/documents"],
    security: { rateLimitEnabled: false },
  });
  app.get(url, { config: { auditRead: auditRead as never } }, async () => ({
    items: [{ id: "a" }],
  }));
  const res = await app.inject({ method: "GET", url: `${url}?${search}` });
  expect(res.statusCode).toBe(200);
  expect(captured).toHaveLength(1);
  return captured[0] as CapturedRow;
}

beforeEach(() => {
  captured = [];
});

describe("search text is never recorded on a list read's audit row", () => {
  it("drops the value of q and search for any list route, whatever it declared", () => {
    expect(
      listAuditFilter({ q: SEARCH_TEXT, search: SEARCH_TEXT, status: "active" }, undefined),
    ).toEqual({ q: "[omitted]", search: "[omitted]", status: "active" });
  });

  it("still drops the keys a route names on top of that", () => {
    expect(listAuditFilter({ tagValue: TAG_VALUE, tagKey: "kind" }, ["tagValue"])).toEqual({
      tagValue: "[omitted]",
      tagKey: "kind",
    });
  });

  it("the patient census list", async () => {
    const row = await auditedRead(
      "/api/v1/patients",
      patientConfigs().get("/api/v1/patients"),
      `q=${encodeURIComponent(SEARCH_TEXT)}&status=active`,
    );
    expect(JSON.stringify(row)).not.toContain("Zzyzx");
    expect(row.context?.filter).toMatchObject({ q: "[omitted]", status: "active" });
  });

  it("the messaging patient picker", async () => {
    const row = await auditedRead(
      "/api/v1/patients/messaging-search",
      patientConfigs().get("/api/v1/patients/messaging-search"),
      `q=${encodeURIComponent(SEARCH_TEXT)}`,
    );
    expect(JSON.stringify(row)).not.toContain("Zzyzx");
    expect(row.context?.filter).toMatchObject({ q: "[omitted]" });
  });

  it("the referral list", async () => {
    const configs = auditConfigsOf((app) => registerAdmissionRoutes(app, { service: {} as never }));
    const row = await auditedRead(
      "/api/v1/referrals",
      configs.get("/api/v1/referrals"),
      `q=${encodeURIComponent(SEARCH_TEXT)}`,
    );
    expect(JSON.stringify(row)).not.toContain("Zzyzx");
    expect(row.context?.filter).toMatchObject({ q: "[omitted]" });
  });

  it("the document list, for a tag value", async () => {
    const configs = auditConfigsOf((app) => registerDocumentRoutes(app, {} as never));
    const row = await auditedRead(
      "/api/v1/documents",
      configs.get("/api/v1/documents"),
      `tagKey=kind&tagValue=${encodeURIComponent(TAG_VALUE)}`,
    );
    expect(JSON.stringify(row)).not.toContain("Zzyzx");
    expect(row.context?.filter).toMatchObject({ tagKey: "kind", tagValue: "[omitted]" });
  });
});
