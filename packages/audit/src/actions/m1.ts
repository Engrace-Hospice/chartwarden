// @chartwarden/audit — Module 1 (Foundation) action catalog (M4-T10; M4 spec §4.6.1 `m1.ts`).
//
// M1 captures mutations through the DB write-audit triggers (per-table `<table>.<op>` events)
// and the transactional outbox, not through app-level `mN.*` audit() calls. The one exception is the
// audit.archive mechanism: its three SECURITY DEFINER functions (migration 1584) write an org-less row of their own, from inside the
// function, through the platform audit writer, so a call is attributable to a partition and a caller wherever it came from.
import type { ModuleActionCatalog } from "./types";

/** The three actions the audit.archive functions write (migration 1584). Ids, a partition name, a month, a caller login and counts only. */
export const AUDIT_ARCHIVE_ACTIONS = {
  candidatesListed: "m1.audit_archive.candidates_listed",
  partitionRead: "m1.audit_archive.partition_read",
  partitionDetached: "m1.audit_archive.partition_detached",
} as const;

/** `m1` Foundation actions: the audit.archive functions' own per-call rows (CW-MON-01, CW-AU-01). */
export const M1_ACTION_CATALOG: ModuleActionCatalog = [
  {
    action: AUDIT_ARCHIVE_ACTIONS.candidatesListed,
    moduleOwner: "m1",
    defaultRetentionClass: "compliance",
    description:
      "audit_archive_candidates listed the closed audit partitions older than the hot window (caller login, hot-window months, partition count); written by the function itself, no partition content.",
    denylistCategories: [],
    isPartTwoEligible: false,
  },
  {
    action: AUDIT_ARCHIVE_ACTIONS.partitionRead,
    moduleOwner: "m1",
    defaultRetentionClass: "compliance",
    description:
      "audit_archive_read_batch returned one page of a closed audit partition, whole rows of every tenant (caller login, partition, month, row count); written by the function itself, never the rows.",
    denylistCategories: [],
    isPartTwoEligible: false,
  },
  {
    action: AUDIT_ARCHIVE_ACTIONS.partitionDetached,
    moduleOwner: "m1",
    defaultRetentionClass: "compliance",
    description:
      "audit_archive_detach took a closed audit partition out of audit_event (caller login, partition, month, row count, whether the caller attested a verified archive manifest); written by the function itself.",
    denylistCategories: [],
    isPartTwoEligible: false,
  },
];
