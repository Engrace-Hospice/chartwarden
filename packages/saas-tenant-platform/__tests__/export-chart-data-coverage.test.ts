// An export or DSAR job must not finish unless a registered shard declares real chart-data coverage.
// Driven with in-memory ports and synthetic ids only (no DB, no object store, no queue).
import { beforeEach, describe, expect, it } from "vitest";
import {
  type DsarDocumentUploadRequest,
  type DsarExportWorkerPorts,
  type FhirResourceSink,
  type TenantExportShard,
  __resetModule34SeamsForTest,
  bootstrapModule34,
  createInMemoryM34ExportShardStore,
  createInMemoryTenantExportPorts,
  createTenantExportShardForM34,
  listTenantExportShards,
  registerTenantExportShard,
  runDsarExportJob,
  runTenantExportJob,
} from "../src";

const NOW = new Date("2026-06-25T12:00:00.000Z");
const ORG = "org_synthetic";

function chartShard(options: { attestsPartTwo: boolean }): TenantExportShard {
  return {
    moduleKey: "m05",
    coversChartData: true,
    async streamShardForOrg(_orgId, sink) {
      await sink.write({ table: "patient", row: { id: "p1" } });
      return { rowCount: 1, tableCount: 1, sha256: "sha-m05" };
    },
    async streamDsarShardForPatient(_orgId, patientId, sink: FhirResourceSink) {
      await sink.write({ resourceType: "Patient", id: patientId });
      return {
        resourceCount: 1,
        sha256: "sha-m05",
        ...(options.attestsPartTwo ? { partTwoRedactionApplied: true } : {}),
      };
    },
  };
}

function dsarPorts() {
  const calls: string[] = [];
  const patches: string[] = [];
  const renders: DsarDocumentUploadRequest[] = [];
  const blocked: Array<{ reasonCode: string; registeredModuleKeys: readonly string[] }> = [];
  const ports: DsarExportWorkerPorts = {
    now: () => NOW,
    async resolveSubject() {
      calls.push("resolveSubject");
      return { resolvedPatientId: "pat_synthetic" };
    },
    async openBundleSink() {
      calls.push("openBundleSink");
      return { sink: { async write() {} }, objectKey: "exports/dsar/j1.ndjson.gz" };
    },
    async sealBundle() {
      calls.push("sealBundle");
      return { sizeBytes: 1 };
    },
    async updateJob(_jobId, patch) {
      patches.push(patch.status);
    },
    async appendEvent() {
      calls.push("appendEvent");
    },
    async renderBundleDocument(args) {
      renders.push(args);
      return { documentId: "doc_1" };
    },
    async publishOutbox() {
      calls.push("publishOutbox");
    },
    async recordExportBlocked(report) {
      blocked.push({
        reasonCode: report.reasonCode,
        registeredModuleKeys: report.registeredModuleKeys,
      });
    },
  };
  return { ports, calls, patches, renders, blocked };
}

const DSAR_INPUT = {
  jobId: "j1",
  orgId: ORG,
  tenantAccountId: "ta_synthetic",
  patientId: "pat_synthetic",
};

describe("export jobs fail closed without a chart-data shard", () => {
  beforeEach(() => __resetModule34SeamsForTest());

  it("does not let the default boot registration claim chart-data coverage", () => {
    bootstrapModule34({
      tenantKeyProvider: {
        async dekForOrg() {
          throw new Error("unused");
        },
        async dekForOrgVersion() {
          throw new Error("unused");
        },
        async keyRingState() {
          return "absent";
        },
      },
    });
    const shards = listTenantExportShards();
    expect(shards.map((s) => s.moduleKey)).toEqual(["m34"]);
    expect(shards.some((s) => s.coversChartData === true)).toBe(false);
  });

  it("refuses a DSAR job when only the M34 in-memory shard is registered, before any state change", async () => {
    registerTenantExportShard(createTenantExportShardForM34(createInMemoryM34ExportShardStore()));
    const { ports, calls, patches, renders, blocked } = dsarPorts();

    await expect(runDsarExportJob(DSAR_INPUT, ports)).rejects.toMatchObject({
      code: "EXPORT_SHARD_COVERAGE_MISSING",
      reasonCode: "no_chart_data_shard_registered",
    });

    expect(patches).toEqual([]);
    expect(renders).toEqual([]);
    expect(calls).toEqual([]);
    expect(blocked).toEqual([
      { reasonCode: "no_chart_data_shard_registered", registeredModuleKeys: ["m34"] },
    ]);
  });

  it("refuses a DSAR job when no shard is registered at all", async () => {
    const { ports, patches, blocked } = dsarPorts();

    await expect(runDsarExportJob(DSAR_INPUT, ports)).rejects.toMatchObject({
      reasonCode: "no_chart_data_shard_registered",
    });

    expect(patches).toEqual([]);
    expect(blocked).toHaveLength(1);
  });

  it("stays refused, without a state change, when recording the block itself fails", async () => {
    const { ports, patches } = dsarPorts();
    const ledgerFailure = new Error("ledger unavailable");
    const failing: DsarExportWorkerPorts = {
      ...ports,
      async recordExportBlocked() {
        throw ledgerFailure;
      },
    };

    await expect(runDsarExportJob(DSAR_INPUT, failing)).rejects.toMatchObject({
      name: "ExportShardCoverageError",
      code: "EXPORT_SHARD_COVERAGE_MISSING",
      cause: ledgerFailure,
    });
    expect(patches).toEqual([]);
  });

  it("completes a DSAR job with a chart-data shard and records Part 2 only when the shard attests it", async () => {
    registerTenantExportShard(chartShard({ attestsPartTwo: true }));
    const attested = dsarPorts();
    await runDsarExportJob(DSAR_INPUT, attested.ports);
    expect(attested.patches).toEqual(["generating", "review_pending"]);
    expect(attested.renders[0]?.partTwoRedactionApplied).toBe(true);

    __resetModule34SeamsForTest();
    registerTenantExportShard(chartShard({ attestsPartTwo: false }));
    const unattested = dsarPorts();
    await runDsarExportJob(DSAR_INPUT, unattested.ports);
    expect(unattested.renders[0]?.partTwoRedactionApplied).toBe(false);
  });

  it("refuses a tenant export when only the M34 shard is registered, before the job leaves requested", async () => {
    const m34Only = createTenantExportShardForM34(createInMemoryM34ExportShardStore());
    const { ports, capture } = createInMemoryTenantExportPorts({ shards: [m34Only], now: NOW });

    await expect(runTenantExportJob({ jobId: "e1", orgId: ORG }, ports)).rejects.toMatchObject({
      code: "EXPORT_SHARD_COVERAGE_MISSING",
      reasonCode: "no_chart_data_shard_registered",
    });

    expect(capture.generatingFlipped).toEqual([]);
    expect(capture.fulfilled).toEqual([]);
    expect(capture.bundle.packaged).toBeUndefined();
    expect(capture.blocked).toEqual([
      { jobId: "e1", reasonCode: "no_chart_data_shard_registered", registeredModuleKeys: ["m34"] },
    ]);
  });

  it("fulfils a tenant export that has a chart-data shard", async () => {
    const { ports, capture } = createInMemoryTenantExportPorts({
      shards: [chartShard({ attestsPartTwo: true })],
      now: NOW,
    });

    const result = await runTenantExportJob({ jobId: "e1", orgId: ORG }, ports);

    expect(result.outcome).toBe("fulfilled");
    expect(capture.blocked).toEqual([]);
  });
});
