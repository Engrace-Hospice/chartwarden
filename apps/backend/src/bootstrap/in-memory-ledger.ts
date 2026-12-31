// apps/backend/src/bootstrap/in-memory-ledger.ts — the in-memory-binding ledger + boot
// assertion (production-readiness audit 2026-08-03, TASK-001 / ARCH-003/006/007/015).
//
// THE PROBLEM THIS CLOSES: on a `DATABASE_URL` boot the composition root still binds a set of
// seam registrars, eraser registrars and route deps over `createInMemory*` stores. Every one of
// those is a per-process Map wearing a production contract: an erase "succeeds" against rows that
// exist nowhere, an audit event is written to memory and dies with the process, a cross-module
// reader answers "no rows" about a database it never read. Nothing fails, which is exactly the
// defect — a compliance-grade attestation minted from nothing.
//
// THE MECHANISM: the composition root (apps/backend/src/index.ts) records a ledger note beside
// every binding decision that falls back to an in-memory store while a DB client is present,
// and `assertNoInMemoryBindingsOnDbBoot` runs after ALL wiring (seams, erasers, route mounts)
// and before `listen()`:
//   · production (or CHARTWARDEN_INMEM_ASSERT=enforce anywhere): REFUSE TO BOOT, naming every binding.
//   · everywhere else (or CHARTWARDEN_INMEM_ASSERT=warn as the audit's one-iteration rollback in
//     production): log the full list loudly and continue — dev keeps working while Phase 1
//     (TASK-002/003/004) burns the list down to empty. A production `warn` needs
//     CHARTWARDEN_INMEM_ASSERT_REASON (bootstrap/env.ts) and leaves one critical audit row per boot
//     (in-memory-assert-relaxation.ts).
// A db-less boot is NOT asserted: the in-memory slice is the documented test/dev-slice posture.
//
// The ledger is deliberately additive-only within a boot: a note records that a fallback was
// CHOSEN, and nothing un-chooses it. Tests reset via __resetInMemoryLedgerForTest().

/** One in-memory binding chosen at the composition root while a DB client was present. */
export interface InMemoryBindingNote {
  /** What kind of contract the in-memory store stands behind. */
  kind: "seam" | "eraser" | "route-dep";
  /** Composition-root-unique label: module + registrar/mount + the affected contract names. */
  label: string;
  /** The backlog task that replaces this binding with a Drizzle store (audit report 14). */
  task: string;
}

const notes = new Map<string, InMemoryBindingNote>();

/**
 * Record that a binding decision fell back to an in-memory store. Called by the composition
 * root beside the registrar/mount call that made the choice — the note and the fallback must
 * live in the same diff, so TASK-002/003/004 remove both together.
 */
export function noteInMemoryBinding(note: InMemoryBindingNote): void {
  notes.set(`${note.kind}:${note.label}`, note);
}

/** Every in-memory binding recorded this boot, stable-sorted for deterministic output. */
export function inMemoryBindingNotes(): InMemoryBindingNote[] {
  return [...notes.values()].sort((a, b) =>
    `${a.kind}:${a.label}`.localeCompare(`${b.kind}:${b.label}`),
  );
}

export class InMemoryBindingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InMemoryBindingError";
  }
}

/** How the assertion reacts to a non-empty ledger on a db boot. */
export type InMemoryAssertMode = "enforce" | "warn";

/** The flag that picks the mode, the written reason a production `warn` needs, and the values the flag understands (any other enforces). */
export const INMEM_ASSERT_ENV = "CHARTWARDEN_INMEM_ASSERT";
export const INMEM_ASSERT_REASON_ENV = "CHARTWARDEN_INMEM_ASSERT_REASON";
export const INMEM_ASSERT_REASON_MIN_LENGTH = 12;
export const INMEM_ASSERT_REASON_MAX_LENGTH = 200;
export const INMEM_ASSERT_MODES: readonly InMemoryAssertMode[] = ["enforce", "warn"];

/**
 * The operator's written reason for a production `warn`: control characters become spaces, the text is trimmed and cut one
 * character past the maximum (an over-long reason is still seen as over-long), empty when none. It is stored in an append-only
 * audit row and logged, so env.ts refuses an over-long or identifier-shaped one before the boot gets here.
 */
export function inMemoryAssertReason(env: { CHARTWARDEN_INMEM_ASSERT_REASON?: string }): string {
  return (
    env.CHARTWARDEN_INMEM_ASSERT_REASON?.replace(/\p{Cc}+/gu, " ")
      .trim()
      .slice(0, INMEM_ASSERT_REASON_MAX_LENGTH + 1) ?? ""
  );
}

/**
 * Resolve the assertion mode. `CHARTWARDEN_INMEM_ASSERT` wins when set (`enforce` anywhere,
 * `warn` as the audit's sanctioned one-iteration rollback in production); otherwise
 * production enforces and every other environment warns. An unrecognized value ENFORCES —
 * a typo in a safety flag must fail closed, not silently downgrade to a warning.
 */
export function resolveInMemoryAssertMode(env: {
  CHARTWARDEN_INMEM_ASSERT?: string;
  NODE_ENV?: string;
}): InMemoryAssertMode {
  const flag = env.CHARTWARDEN_INMEM_ASSERT?.trim().toLowerCase();
  if (flag === "warn") return "warn";
  if (flag) return "enforce"; // "enforce" or any unrecognized value — a typo'd safety flag fails closed
  return env.NODE_ENV === "production" ? "enforce" : "warn";
}

/**
 * The TASK-001 boot assertion. Call after ALL wiring (bootSeams + registerModuleRoutes) and
 * before `listen()`. No-op when no DB client is present (the in-memory slice is the documented
 * db-less posture). With a DB client and a non-empty ledger: throw in `enforce` mode, log the
 * full list in `warn` mode. Either way the list is never silent. Returns how many bindings the
 * boot was let continue past (0 when none or db-less), so a production `warn` can be audited
 * (in-memory-assert-relaxation.ts).
 */
export function assertNoInMemoryBindingsOnDbBoot(opts: {
  dbPresent: boolean;
  env?: { CHARTWARDEN_INMEM_ASSERT?: string; NODE_ENV?: string };
  /** Injected sink for the warn path (default console.warn) — testable, PHI-free by construction. */
  warn?: (message: string) => void;
}): number {
  if (!opts.dbPresent) return 0;
  const pending = inMemoryBindingNotes();
  if (pending.length === 0) return 0;
  const lines = pending.map((n) => `  · [${n.kind}] ${n.label} → ${n.task}`);
  const message = `${pending.length} in-memory binding(s) are standing behind production contracts on a DATABASE_URL boot — each one fakes success against a per-process Map (production-readiness audit TASK-001):\n${lines.join("\n")}`;
  const mode = resolveInMemoryAssertMode(opts.env ?? process.env);
  if (mode === "enforce") {
    throw new InMemoryBindingError(
      `Refusing to boot — ${message}\nSet ${INMEM_ASSERT_ENV}=warn and ${INMEM_ASSERT_REASON_ENV} (the change ticket and why) to continue; the boot audits the relaxation.`,
    );
  }
  (opts.warn ?? console.warn)(`⚠️  ${message}`);
  return pending.length;
}

/** Test-only: clear the ledger between cases. */
export function __resetInMemoryLedgerForTest(): void {
  notes.clear();
}
