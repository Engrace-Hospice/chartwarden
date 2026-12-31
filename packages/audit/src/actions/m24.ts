// @chartwarden/audit — Module 24 (Billing — Medicaid) action catalog slice: the operator backfill that moves idle
// trading-partner credential secrets onto the M34 tenant key ring (ADR-0117, ops runbook §8.3.3). The sibling of the M36
// `m36.body_backfill.*` entries: ids and counts only, never a credential or its ciphertext (the denylist is empty because nothing
// sensitive is ever put in the context).
import type { ModuleActionCatalog } from "./types";

/** `m24` credential-backfill actions. */
export const M24_ACTION_CATALOG: ModuleActionCatalog = [
  {
    action: "m24.credential_backfill.batch", // ADR-0117 — one row per committed re-seal batch
    moduleOwner: "m24",
    defaultRetentionClass: "operational",
    description:
      "One batch of trading-partner credential secrets was re-sealed onto the tenant key ring (runId, scanned, activeKeyId, migrated, wouldMigrate, skippedConcurrent, failedKeyUnavailable, failedUnreadable). Written in the batch's own transaction, so an interrupted run leaves an exact trail. Counts only; no secret or ciphertext.",
    denylistCategories: [],
    isPartTwoEligible: false,
  },
  {
    action: "m24.credential_backfill.run", // ADR-0117 — one row per finished (or stopped) per-tenant backfill run
    moduleOwner: "m24",
    defaultRetentionClass: "compliance",
    description:
      "A per-tenant trading-partner credential backfill run ended (runId, activeKeyId, stoppedBy, complete, counts, remainingStale per column). complete=true means no credential cell is left outside the active DEK version by its stored prefix (a necessary condition for retiring the legacy master key or dropping an old DEK version, not proof that every cell opens: the runbook's counts query must also show no unrecognised cell). The outcome is failure (severity warn) when a cell could not be moved. Counts only.",
    denylistCategories: [],
    isPartTwoEligible: false,
  },
];
