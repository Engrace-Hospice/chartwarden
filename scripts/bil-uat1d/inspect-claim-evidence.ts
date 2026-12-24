import { Client } from "pg";

const databaseName = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME ?? "";
const project = process.env.CHARTWARDEN_BIL_UAT_PROJECT ?? "";
const organizationId = process.env.CHARTWARDEN_BIL_UAT_ORG_ID ?? "";
const claimId = process.env.CHARTWARDEN_BIL_UAT_CLAIM_ID ?? "";
if (
  process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
  !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(databaseName) ||
  !/^chartwarden-bil-uat1d-[a-f0-9]{8}$/.test(project) ||
  databaseName.slice(-8) !== project.slice(-8) ||
  databaseName === "bilch1t" ||
  !/^[0-9a-f-]{36}$/i.test(organizationId) ||
  !/^[0-9a-f-]{36}$/i.test(claimId)
) {
  throw new Error("claim evidence read-back refused an unrecognized task-owned identity");
}

const client = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.org_id', $1, true)", [organizationId]);
  const identity = await client.query<{
    current_database: string;
    current_user: string;
    rolbypassrls: boolean;
  }>(
    "SELECT current_database(), current_user, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user",
  );
  const actual = identity.rows[0];
  if (
    !actual ||
    actual.current_database !== databaseName ||
    actual.current_user !== "chartwarden_app" ||
    actual.rolbypassrls
  ) {
    throw new Error("claim evidence read-back requires chartwarden_app on the exact RLS database");
  }
  const rows = await client.query<{
    id: string;
    submission_id: string;
    pcn: string;
    payload_sha256: string;
    payload_ciphertext: string | null;
    account_reference: string;
    usage: string;
    vendor: string;
  }>(
    `SELECT id, submission_id, pcn, payload_sha256, payload_ciphertext, account_reference, usage, vendor
       FROM claimmd_submission_evidence
      WHERE organization_id = $1 AND claim_id = $2 AND billing_module = 'M23'
      ORDER BY created_at, id`,
    [organizationId, claimId],
  );
  if (rows.rows.length !== 1) throw new Error("expected exactly one protected M23 claim artifact");
  const row = rows.rows[0]!;
  if (
    !row.payload_ciphertext ||
    !/^[a-f0-9]{64}$/.test(row.payload_sha256) ||
    row.vendor !== "claimmd" ||
    row.usage !== "test"
  ) {
    throw new Error("protected institutional claim artifact is incomplete or misbound");
  }
  const submission = await client.query<{
    id: string;
    outcome: string;
    dispatch_state: string;
    worker_correlation_id: string | null;
    clearinghouse_vendor: string | null;
    clearinghouse_mode: string | null;
    clearinghouse_account_reference: string | null;
  }>(
    `SELECT id, outcome, dispatch_state, worker_correlation_id, clearinghouse_vendor,
            clearinghouse_mode, clearinghouse_account_reference
       FROM claim_submission
      WHERE organization_id = $1 AND claim_id = $2 AND kind = 'claim_837i'
      ORDER BY created_at, id`,
    [organizationId, claimId],
  );
  if (submission.rowCount !== 1 || submission.rows[0]?.id !== row.submission_id) {
    throw new Error("claim submission did not bind to its protected outbound artifact");
  }
  const sent = submission.rows[0]!;
  const receipts = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM claimmd_submission_receipt_observation
      WHERE organization_id = $1 AND evidence_id = $2`,
    [organizationId, row.id],
  );
  const acknowledgments = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM claim_acknowledgment
      WHERE organization_id = $1 AND claim_id = $2 AND submission_id = $3`,
    [organizationId, claimId, sent.id],
  );
  const outbox = await client.query<{ status: string; submission_bound: boolean }>(
    `SELECT status::text, payload->>'submissionId' = $3 AS submission_bound
       FROM outbox_event
      WHERE organization_id = $1 AND aggregate_id = $2
        AND event_type = 'm23.claim.submit_requested'`,
    [organizationId, claimId, sent.id],
  );
  if (
    outbox.rowCount !== 1 ||
    outbox.rows[0]?.submission_bound !== true ||
    !sent.worker_correlation_id ||
    sent.outcome !== "submitted" ||
    sent.dispatch_state !== "finished" ||
    sent.clearinghouse_vendor !== "claimmd" ||
    sent.clearinghouse_mode !== "test" ||
    !sent.clearinghouse_account_reference ||
    receipts.rows[0]?.count !== 2 ||
    acknowledgments.rows[0]?.count !== 2
  ) {
    throw new Error("submission, outbox, worker, receipt, or acknowledgment binding is incomplete");
  }
  await client.query("ROLLBACK");
  console.log(
    JSON.stringify({
      status: "protected_artifact_persisted",
      organizationId,
      claimId,
      submissionId: row.submission_id,
      claimControlNumber: row.pcn,
      payloadSha256: row.payload_sha256,
      payloadCiphertextPersisted: true,
      clearinghouseVendor: row.vendor,
      clearinghouseMode: row.usage,
      accountReferenceBound: row.account_reference.length > 0,
      outcome: sent.outcome,
      dispatchState: sent.dispatch_state,
      workerCorrelationPresent: true,
      receiptObservationCount: receipts.rows[0]?.count,
      acknowledgmentCount: acknowledgments.rows[0]?.count,
      outboxEventStatus: outbox.rows[0]?.status,
      databaseRole: actual.current_user,
      rowLevelSecurityBypass: actual.rolbypassrls,
    }),
  );
} finally {
  await client.end().catch(() => undefined);
}
