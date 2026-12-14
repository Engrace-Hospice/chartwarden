// The operator alert for a refused export or DSAR job: a critical, PHI-free message to the platform
// alert audience that a tenant administrator cannot silence. Synthetic ids only.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  M34_ALERT_RULES,
  TENANT_ALERT_AUDIENCE_ROLE_KEY,
} from "../src/modules/34-saas-tenant-platform/alert-rules";
import {
  emitExportBlockedAlert,
  recordExportRefusal,
} from "../src/modules/34-saas-tenant-platform/jobs/export-blocked-alert";

const REPORT = {
  orgId: "org_synthetic",
  jobId: "job_synthetic",
  reasonCode: "no_chart_data_shard_registered",
  registeredModuleKeys: ["m34"],
} as const;

describe("export blocked alert", () => {
  afterEach(() => vi.restoreAllMocks());

  it("emits a critical alert carrying ids, the reason code and module keys only", async () => {
    const emit = vi.fn(async () => undefined);

    await emitExportBlockedAlert("dsar_export", REPORT, () => ({ emit }) as never);

    expect(emit).toHaveBeenCalledTimes(1);
    const [orgId, alert] = emit.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(orgId).toBe("org_synthetic");
    expect(alert.eventType).toBe("m34.export.blocked_no_chart_shard");
    expect(alert.severity).toBe("critical");
    expect(alert.payload).toEqual({
      jobKind: "dsar_export",
      jobId: "job_synthetic",
      orgId: "org_synthetic",
      reasonCode: "no_chart_data_shard_registered",
      registeredModuleKeys: ["m34"],
    });
  });

  it("does not turn an undeliverable alert into a different failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const emit = vi.fn(async () => {
      throw new Error("alert engine unavailable");
    });

    await expect(
      emitExportBlockedAlert("tenant_export", REPORT, () => ({ emit }) as never),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("job_synthetic");
  });

  it("logs when the alert resolved no recipient", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const emit = vi.fn(async () => ({ alertId: "alert_synthetic", resolvedRecipientCount: 0 }));

    await emitExportBlockedAlert("dsar_export", REPORT, () => ({ emit }) as never);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("no recipient");
  });

  it("still raises the alert when the ledger row cannot be written, then rethrows the ledger failure", async () => {
    const emit = vi.fn(async () => ({ alertId: "alert_synthetic", resolvedRecipientCount: 1 }));
    const ledgerFailure = new Error("ledger unavailable");

    await expect(
      recordExportRefusal(
        "dsar_export",
        REPORT,
        async () => {
          throw ledgerFailure;
        },
        () => ({ emit }) as never,
      ),
    ).rejects.toBe(ledgerFailure);

    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("writes the ledger row and raises the alert when both work", async () => {
    const emit = vi.fn(async () => ({ alertId: "alert_synthetic", resolvedRecipientCount: 1 }));
    const writeLedger = vi.fn(async () => undefined);

    await recordExportRefusal("tenant_export", REPORT, writeLedger, () => ({ emit }) as never);

    expect(writeLedger).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("seeds a locked, critical rule on that event routed at the platform alert audience", () => {
    const rule = M34_ALERT_RULES.find((r) => r.eventType === "m34.export.blocked_no_chart_shard");
    expect(rule?.ruleKey).toBe("export.blocked_no_chart_shard");
    expect(rule?.severityFloor).toBe("critical");
    expect(rule?.recipientResolver).toBe("role_set");
    expect(rule?.resolverArgs).toEqual({ roleKeys: [TENANT_ALERT_AUDIENCE_ROLE_KEY] });
    expect(rule?.systemLocked).toBe(true);
    expect(rule?.enabled).toBe(true);
  });
});
