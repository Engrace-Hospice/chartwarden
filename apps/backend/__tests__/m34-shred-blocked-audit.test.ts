// The shred's blocked-destruction audit row must still exist after the job's own transaction rolls back (the
// job throws once it has recorded the block). Runs the real platform-context envelope over a fake pool whose
// transactions discard their writes on a throw. Synthetic ids only.
import { ShredStorageNotVerifiedEmpty } from "@chartwarden/saas-tenant-platform";
import {
  registerPlatformJob,
  resetPlatformJobRegistry,
  withPlatformContext,
} from "@chartwarden/tenancy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type M34WorkerDeps,
  buildM34ShredJobPorts,
} from "../src/modules/34-saas-tenant-platform/jobs/saas-jobs";

const PLATFORM_JOB_ID = "m34.platform_ops";
const ENTRY = {
  orgId: "org_synthetic",
  actorMembershipId: "membership_synthetic",
  destructionCertId: "cert_synthetic",
} as const;

type AuditRow = Record<string, unknown>;

/** A pool whose transactions keep their inserts only when the callback returns. */
function fakePool() {
  const committed: AuditRow[] = [];
  const writer = (sink: AuditRow[]) => ({
    insert: () => ({
      values: async (row: AuditRow) => {
        sink.push(row);
      },
    }),
  });
  const pool = {
    ...writer(committed),
    async transaction<T>(fn: (tx: ReturnType<typeof writer>) => Promise<T>): Promise<T> {
      const pending: AuditRow[] = [];
      const result = await fn(writer(pending));
      committed.push(...pending);
      return result;
    },
  };
  return { pool, committed };
}

describe("shred blocked-destruction audit", () => {
  beforeEach(() => registerPlatformJob(PLATFORM_JOB_ID));
  afterEach(() => resetPlatformJobRegistry());

  async function runBlockedJob(withTransactionLocalRecord: boolean) {
    const { pool, committed } = fakePool();
    const deps = { connection: {}, db: pool, platformDb: pool } as unknown as M34WorkerDeps;
    const outcome = withPlatformContext(
      pool as never,
      { jobId: PLATFORM_JOB_ID, reason: "test shred", crossTenant: true },
      async () => undefined,
      async (tx) => {
        const ports = buildM34ShredJobPorts(deps, tx as never);
        if (withTransactionLocalRecord) {
          await ports.audit.recordDestructionDeferred({ ...ENTRY, refusedRowsByModule: [] });
        }
        await ports.audit.recordDestructionBlocked({
          ...ENTRY,
          reasonCode: "storage_scope_not_empty",
          remainingEntries: 3,
        });
        throw new ShredStorageNotVerifiedEmpty("storage_scope_not_empty", 3);
      },
    );
    await expect(outcome).rejects.toBeInstanceOf(ShredStorageNotVerifiedEmpty);
    return committed;
  }

  it("keeps the blocked row after the job transaction rolls back", async () => {
    const committed = await runBlockedJob(false);

    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({
      eventType: "data.destruction_blocked",
      outcome: "failure",
      severity: "critical",
      organizationId: "org_synthetic",
      resourceId: "cert_synthetic",
      context: {
        reasonCode: "storage_scope_not_empty",
        remainingEntries: 3,
        actorMembershipId: "membership_synthetic",
      },
    });
  });

  it("still discards what the job wrote on its own transaction", async () => {
    const committed = await runBlockedJob(true);

    expect(committed.map((row) => row.eventType)).toEqual(["data.destruction_blocked"]);
  });
});
