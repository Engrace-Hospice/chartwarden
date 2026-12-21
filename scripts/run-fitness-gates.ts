#!/usr/bin/env bun
/**
 * `bun run arch:fitness` — run EVERY architecture-fitness gate, then report all of them.
 *
 * This replaces a 25-link `&&` chain. `&&` short-circuits, so a failure at link 2 meant links 3-25
 * never executed and the log read "one gate failed" when the true state of 23 gates was simply
 * unknown. That is not a cosmetic difference: at main@c526c79b the chain died on `arch:boundaries`
 * (link 2) and so never reached `arch:tenancy` (link 4) — the gate guarding tenant isolation, and one
 * that was ALREADY RED on the cross-org RLS leak filed as #15. Three gates were red; the chain could
 * only ever name one. A CI log that understates its own coverage is read by whoever is deciding
 * whether a change is safe to ship — the same reasoning as the existing note in ci.yml about step
 * names deliberately carrying no gate COUNT.
 *
 * Running them all is always safe: every gate here is a read-only check (the report generators run in
 * `--check` mode and write nothing), and no gate depends on an earlier one having passed. They run
 * sequentially rather than concurrently so streamed output stays attributable to the gate that
 * produced it; when everything is green the wall-clock is the same as the old chain.
 *
 * The exit code is unchanged in meaning: 0 only if EVERY gate passed, non-zero otherwise. This makes
 * the gate strictly more informative and never more permissive.
 */
import { spawnSync } from "node:child_process";

/**
 * The gate list. This is now the single definition of what `arch:fitness` covers — it used to be the
 * `&&` chain in package.json, and adding a gate means editing this array instead of that string.
 * Order is the historical chain order: cheap structural checks first, then the corpus/doc gates, then
 * the generated-artifact freshness checks.
 */
export const GATES = [
  "arch:merge-artifacts",
  // F-040/#100 — cheap, and it gates the one file that can disarm the release image scan. Ordered here
  // with the other "is the repo in a shape worth checking at all" gates rather than beside the build
  // ones: a suppression that expired last month is a fact about the repo, not about this build.
  "arch:vuln-allowlist",
  // #853 - services/docling-worker/uv.lock satisfies pyproject.toml (the image installs the lock with `--frozen`).
  "arch:docling-lock",
  // Same "is the repo in a shape worth checking" family: every HIPAA/SOC 2 claim in
  // compliance/controls.yaml still resolves to real evidence, and the agent harness is still wired.
  "arch:compliance",
  // CW-BA-01 - every integration the architecture says needs a BAA has a row in compliance/vendor-agreements.yaml, and a
  // row cannot read `signed` without its date, document reference and a role's confirmation. Metadata only.
  "arch:vendor-agreements",
  // CW-CM-01 - the committed `main` ruleset still demands review, code-owner review and the scan, and its required
  // checks report on PRs; CODEOWNERS owns what that review protects. Offline: it cannot prove the ruleset is applied.
  "arch:branch-protection",
  // CW-SEC-01 - the pre-commit scan is active in THIS clone (core.hooksPath). Skipped on GitHub Actions and where there is no .git; a bare CI variable does not skip it.
  "arch:hooks-installed",
  "arch:parity",
  // Before `arch:boundaries`: that gate resolves import boundaries THROUGH the .cjs mirror, so a mirror
  // that disagrees with the manifest makes its verdict meaningless. Better to say the mirror is wrong
  // than to report a boundary pass derived from the wrong architecture.
  "arch:manifest-mirror",
  // F-098 — beside the manifest mirror for the same reason: it is a check on whether the OTHER checks
  // mean anything. A green `typecheck` over a tree where 631 test files were compiled by nothing said
  // only that `src` compiles.
  "arch:test-typecheck",
  "arch:boundaries",
  "arch:tables",
  "arch:tenancy",
  "arch:ddl",
  "arch:migration-numbering",
  // #861 - every new migration declares expand|contract, and an expand claim has no obviously contracting DDL;
  // deploy.sh only auto-rolls back to the previous image over migrations that pass this.
  "arch:migration-compat",
  "arch:gaps",
  "arch:ai-governance",
  "arch:ai-messaging-readonly",
  "arch:architecture-docs",
  "arch:architecture-sync",
  "arch:module-docs",
  "arch:adr-docs",
  "arch:plan-integrity",
  "arch:status-matrix",
  "arch:ui-parity",
  "arch:frame-fidelity",
  "arch:e2e-coverage",
  "arch:design-tokens",
  "arch:interactive-rows",
  "arch:abac-predicates",
  "arch:abac-composed",
  "arch:request-header-auth",
  "arch:error-envelope",
  // #999 - offset pagination cursors stay signed and bound to their list/filter context.
  "arch:offset-cursors",
  // GAP-033 - every renderer template has a bespoke form or a reasoned allow-list entry; the two registries agree.
  "arch:pdf-templates",
  // #855/#856 - production compose images are digest-pinned and every service is resource-bounded.
  "arch:compose-policy",
  // CW-TX-01 - the edge TLS policy snippet equals the documented policy, every committed TLS server includes it, redirects are https 308, HSTS is at least a year.
  "arch:tls-policy",
  "arch:context-attributes",
  "arch:route-reachability",
  "arch:live-suites",
  // #846 - deploy.yml: `release` needs the full ci.yml and `deploy` needs `release` (a commented-out `verify` shipped untested for a month).
  "arch:release-gate",
  // A workflow matrix over GitHub's 256-job limit expands to ZERO jobs and the run fails with every created job green (lifecycle-live at 419 rows).
  "arch:matrix-size",
  // Two modules declaring one BullMQ queue name share a Redis queue and steal each other's jobs (M23/M27 `validation-run`).
  "arch:queue-names",
  "arch:outbox-bindings",
  "arch:org-indexes",
  "arch:audit-denylist-sync",
  "arch:audit-exceptions",
  // CW-VM-01 - offline half of the SAST ratchet: pins, a reason on every baselined finding, and a sast.yml that is cheap and
  // unreachable from release/deploy. The scan itself (`sast:scan`, docker + network) runs in sast.yml, not here.
  "arch:sast",
  // ADR-0117 - symmetric encryption goes through the shared seal/open module; no new hand-rolled cipher, and the baseline of
  // existing ones only shrinks.
  "arch:cipher-primitive",
  "docs:ui",
  "openapi:check",
  "arch:openapi-provenance",
  "arch:openapi-coverage",
  "arch:request-body-contract",
  "arch:inject-coverage",
  "client:check",
] as const;

interface GateResult {
  readonly gate: string;
  readonly ok: boolean;
  readonly code: number;
  readonly ms: number;
}

/**
 * Guarded by `import.meta.main` so the gate LIST above can be imported by a test without the import
 * itself running 25 gates. `bun run scripts/run-fitness-gates.ts` still executes normally.
 */
function main(): never {
  /** Colour only when stdout is a TTY, so CI logs and piped output stay clean. */
  const tty = process.stdout.isTTY === true;
  const bold = (s: string): string => (tty ? `[1m${s}[0m` : s);
  const green = (s: string): string => (tty ? `[32m${s}[0m` : s);
  const red = (s: string): string => (tty ? `[31m${s}[0m` : s);

  const results: GateResult[] = [];

  for (const gate of GATES) {
    const started = Date.now();
    console.log(`\n${bold(`-- ${gate} ${"-".repeat(Math.max(0, 58 - gate.length))}`)}`);
    const run = spawnSync("bun", ["run", gate], { stdio: "inherit" });
    // A gate that could not be LAUNCHED (spawn error) or that was killed by a signal must count as a
    // FAILURE, not a pass: `status` is null in both cases, so it must never be coerced toward 0.
    const code = run.error ? -1 : (run.status ?? -1);
    if (run.error) console.error(`could not run '${gate}': ${run.error.message}`);
    results.push({ gate, ok: code === 0, code, ms: Date.now() - started });
  }

  const failed = results.filter((r) => !r.ok);

  console.log(`\n${bold(`-- arch:fitness summary ${"-".repeat(43)}`)}`);
  for (const r of results) {
    const mark = r.ok ? green("PASS") : red("FAIL");
    const suffix = r.ok ? "" : ` (exit ${r.code})`;
    console.log(`${mark}  ${r.gate.padEnd(26)} ${String(r.ms).padStart(6)}ms${suffix}`);
  }

  if (failed.length === 0) {
    console.log(`\n${green(`OK arch:fitness: all ${results.length} gates pass`)}`);
    process.exit(0);
  }

  console.error(
    `\n${red(`FAIL arch:fitness: ${failed.length} of ${results.length} gate(s) failed`)} — ${failed.map((f) => f.gate).join(", ")}`,
  );
  console.error(
    "  Each failing gate's own output is above, under its heading. Every gate ran, so this is the\n" +
      "  COMPLETE red set, not just the first failure.",
  );
  process.exit(1);
}

if (import.meta.main) main();
