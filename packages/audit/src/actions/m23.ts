// @chartwarden/audit — Module 23 (Billing — Medicare) action catalog slice: the operator backfill that moves idle stored secrets (the
// MAC-portal client secret and the tenant clearinghouse account key) onto the M34 tenant key ring (ADR-0117, ops runbook §8.3.3). The
// sibling of the `m24.credential_backfill.*` entries: ids and counts only, never a secret or its ciphertext (the denylist is empty
// because nothing sensitive is ever put in the context).
import type { ModuleActionCatalog } from "./types";

/** `m23` secret-backfill actions. */
export const M23_ACTION_CATALOG: ModuleActionCatalog = [
  {
    action: "m23.secret_backfill.batch", // ADR-0117 — one row per committed re-seal batch
    moduleOwner: "m23",
    defaultRetentionClass: "operational",
    description:
      "One batch of stored M23 secrets was re-sealed onto the tenant key ring (runId, kind, scanned, activeKeyId, migrated, wouldMigrate, skippedConcurrent, failedKeyUnavailable, failedUnreadable). Written in the batch's own transaction, so an interrupted run leaves an exact trail. Counts only; no secret or ciphertext.",
    denylistCategories: [],
    isPartTwoEligible: false,
  },
  {
    action: "m23.secret_backfill.run", // ADR-0117 — one row per finished (or stopped) per-tenant backfill run
    moduleOwner: "m23",
    defaultRetentionClass: "compliance",
    description:
      "A per-tenant M23 secret backfill run ended (runId, activeKeyId, stoppedBy, complete, counts and remainingStale per kind). complete=true means no stored secret is left outside the active DEK version by its stored prefix (a necessary condition for retiring the legacy master key, not proof that every value opens: the runbook's counts query must also show no unrecognised value). The outcome is failure (severity warn) when a value could not be moved. Counts only.",
    denylistCategories: [],
    isPartTwoEligible: false,
  },
];
