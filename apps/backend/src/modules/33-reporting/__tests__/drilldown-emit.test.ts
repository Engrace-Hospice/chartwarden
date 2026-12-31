// M33 drilldown emit (#35) through the production wiring (`buildDrizzleM33ExportDrilldownService`): the
// REAL service, the REAL audit writer, the REAL URL-template resolver and the REAL catalog-validating
// transactional outbox publisher (never NOOP_OUTBOX). Only the database edge is replaced (the report session,
// the catalog read, the audit append and the tx the publisher inserts through), so the audit rows and outbox
// rows the route would write are captured and asserted.
//
// Two defects are pinned here:
//  (a) ids: the production wiring passes no id factory, so the service's DEFAULT must be random v4 UUIDs. A
//      process-local counter repeats after a restart (and across instances), and `report_drilldown_audit`'s
//      unique `drilldown_trace_id` / composite key then fail the insert (500, no audit row).
//  (b) a base without a usable drilldown template answers a typed 4xx and writes NO audit row / emits NO event
//      (it used to emit `targetModule: 0`, which fails the catalog schema and surfaced as a 500).
import { randomBytes } from "node:crypto";
import type { DbClient } from "@chartwarden/db";
import type { ChartWardenError } from "@chartwarden/types";
import { Value } from "@sinclair/typebox/value";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildBootOutboxCatalog,
  buildTxOutboxPublisher,
} from "../../../bootstrap/outbox-persister";

const captured = vi.hoisted(() => ({
  base: null as null | {
    drilldownUrlTemplate: string | null;
    dimensions: { dimensionKey: string }[];
  },
  auditRows: [] as Record<string, unknown>[],
  outboxRows: [] as Record<string, unknown>[],
}));

vi.mock("@chartwarden/tenancy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chartwarden/tenancy")>()),
  withOrgContext: async (_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      insert: () => ({
        values: async (row: Record<string, unknown>) => void captured.outboxRows.push(row),
      }),
    }),
}));

vi.mock("@chartwarden/reporting", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chartwarden/reporting")>()),
  withReportSession: async (
    _ctx: unknown,
    _ports: unknown,
    fn: (db: unknown) => Promise<unknown>,
  ) => fn({}),
  ReportCatalogRepository: class {
    async findBaseByKey() {
      return captured.base;
    }
  },
  ReportDrilldownAuditRepository: class {
    async append(row: Record<string, unknown>) {
      captured.auditRows.push(row);
      return row;
    }
  },
}));

const ORG = "11111111-1111-4111-8111-111111111111";
const ACTOR = {
  organizationId: ORG,
  userId: "22222222-2222-4222-8222-222222222222",
  membershipId: "33333333-3333-4333-8333-333333333333",
  roles: ["org_admin"],
};
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TEMPLATE = "/m8/late-entries?location={location_id}";

/** A fresh module graph = a fresh process: the service's module-level state (a counter) restarts. */
async function bootService() {
  vi.resetModules();
  const { M33_OUTBOX_EVENTS } = await import("../events-by-m33");
  const { buildDrizzleM33ExportDrilldownService } = await import("../wiring");
  const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M33_OUTBOX_EVENTS]));
  return buildDrizzleM33ExportDrilldownService({
    db: {} as DbClient,
    tenantKeys: { dekForOrg: async () => ({ version: "1", key: randomBytes(32) }) },
    outbox: {
      publish: (tx, input) =>
        publisher.publish(tx as never, { ...input, callerModule: "m33" } as never),
    },
  }).service;
}

type Service = Awaited<ReturnType<typeof bootService>>;

const emit = (
  service: Service,
  dimensionContext: Record<string, string> = { location_id: "loc-1" },
) => service.emitDrilldown(ACTOR, { tileKey: "census_org_daily", dimensionContext });

beforeEach(() => {
  captured.base = { drilldownUrlTemplate: TEMPLATE, dimensions: [{ dimensionKey: "location_id" }] };
  captured.auditRows.length = 0;
  captured.outboxRows.length = 0;
});

describe("M33 drilldown emit — ids (a)", () => {
  it("writes random v4 UUIDs for the audit row id and the trace id, not a sequential counter", async () => {
    const service = await bootService();

    const res = await emit(service);

    const [row] = captured.auditRows;
    expect(res.outcome).toBe("emitted");
    expect(row?.id).toMatch(UUID_V4);
    expect(row?.drilldownTraceId).toMatch(UUID_V4);
    expect(res.drilldownTraceId).toBe(row?.drilldownTraceId);
    expect(String(row?.id)).not.toMatch(/^00000000-/);
    expect(String(row?.drilldownTraceId)).not.toMatch(/^00000000-/);
    expect(captured.outboxRows).toHaveLength(1);
  });

  it("never repeats an id across a restart (two freshly booted services)", async () => {
    const first = await bootService();
    await emit(first);
    const second = await bootService();
    await emit(second);

    const [a, b] = captured.auditRows;
    expect(captured.auditRows).toHaveLength(2);
    expect(a?.id).not.toBe(b?.id);
    expect(a?.drilldownTraceId).not.toBe(b?.drilldownTraceId);
  });
});

describe("M33 drilldown emit — a base without a usable template (b)", () => {
  async function expectRefused(
    service: Service,
    dimensionContext: Record<string, string> | undefined,
    statusCode: number,
    code: string,
  ) {
    const err = await emit(service, dimensionContext).then(
      () => null,
      (e: unknown) => e,
    );
    // By name, not `instanceof`: `vi.resetModules()` gives the service its own copy of @chartwarden/types.
    expect((err as ChartWardenError).name).toBe("ChartWardenError");
    expect((err as ChartWardenError).statusCode).toBe(statusCode);
    expect((err as ChartWardenError).code).toBe(code);
    expect(captured.auditRows).toEqual([]);
    expect(captured.outboxRows).toEqual([]);
  }

  it("answers 409 DRILLDOWN_NOT_SUPPORTED for a base with no drilldown_url_template", async () => {
    captured.base = { drilldownUrlTemplate: null, dimensions: [{ dimensionKey: "location_id" }] };
    await expectRefused(await bootService(), undefined, 409, "DRILLDOWN_NOT_SUPPORTED");
  });

  it("answers 409 DRILLDOWN_NOT_SUPPORTED for an empty template", async () => {
    captured.base = { drilldownUrlTemplate: "", dimensions: [{ dimensionKey: "location_id" }] };
    await expectRefused(await bootService(), undefined, 409, "DRILLDOWN_NOT_SUPPORTED");
  });

  it("answers 422 DRILLDOWN_TEMPLATE_UNKNOWN_DIMENSION when the template names a non-whitelisted dimension", async () => {
    captured.base = {
      drilldownUrlTemplate: "/m8/late-entries?x={secret}",
      dimensions: [{ dimensionKey: "location_id" }],
    };
    await expectRefused(
      await bootService(),
      undefined,
      422,
      "DRILLDOWN_TEMPLATE_UNKNOWN_DIMENSION",
    );
  });

  it("answers 422 DRILLDOWN_CONTEXT_MISSING_VALUE when the tile context lacks a templated dimension", async () => {
    await expectRefused(await bootService(), {}, 422, "DRILLDOWN_CONTEXT_MISSING_VALUE");
  });

  it("answers 422 DRILLDOWN_TEMPLATE_INVALID when the resolved URL names no owner module (/mN)", async () => {
    captured.base = {
      drilldownUrlTemplate: "/encounters?location={location_id}",
      dimensions: [{ dimensionKey: "location_id" }],
    };
    await expectRefused(await bootService(), undefined, 422, "DRILLDOWN_TEMPLATE_INVALID");
  });
});

describe("m33.drilldown.emitted catalog schema", () => {
  it("still refuses module 0 (the contract the refused cases above must never reach)", async () => {
    const { M33_OUTBOX_EVENTS } = await import("../events-by-m33");
    const entry = M33_OUTBOX_EVENTS.find((e) => e.eventName === "m33.drilldown.emitted");
    const base = {
      drilldownTraceId: ORG,
      actorMembershipId: ORG,
      sourceTileKey: ORG,
      isConsentNarrowed: false,
      organizationId: ORG,
    };
    expect(Value.Check(entry?.payloadSchema as never, { ...base, targetModule: 0 })).toBe(false);
    expect(Value.Check(entry?.payloadSchema as never, { ...base, targetModule: 8 })).toBe(true);
  });
});
