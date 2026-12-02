// @chartwarden/db — foundation helper (M1). Exposes the Drizzle schema surface (TYPES are
// universally importable per ADR-0005 D4; cross-module table ACCESS is still blocked by
// check-table-ownership.ts). Phase 0: schema barrel is empty (no tables yet).

// F-022 (#55) — business-rule constraint registry: what a UNIQUE index means to a CALLER, declared
// beside the index itself, so a `23505` on it can answer 409 instead of a bare 500.
export * from "./business-rules";
// AUTH-T01 (ADR-0033) — the production pooled pg + Drizzle client factory (M1 infra; injected at boot).
export * from "./client";
// Per-request "did a write COMMIT" tracker over the pool (the idempotency middleware's release rule).
export {
  type CommitTracker,
  WRITE_FENCED_CODE,
  WriteFencedError,
  createCommitTracker,
  currentCommitTracker,
  fenceIfUncommitted,
  instrumentPoolForCommits,
  mayHaveCommitted,
  resetCommitTracker,
  runOutsideCommitTracker,
  runWithCommitTracker,
} from "./commit-tracker";
// M1-T07 — Organization-Settings Registry pattern (§3.15): typed reader + collision-
// guarded registry over `organization.settings`, plus the boot UPSERT projection.
export * from "./organization-settings/index";
export * as schema from "./schema/index";
