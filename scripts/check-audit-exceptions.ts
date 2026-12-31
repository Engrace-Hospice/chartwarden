/**
 * ChartWarden — dependency-vulnerability audit gate (WX-PR-017 / SEC-003)
 * ---------------------------------------------------------------------
 * `bun audit` had no CI gate at all before this — a new vulnerable dependency could land and no
 * check would ever see it. This is a RATCHET, matching every other gate in this repo
 * (`report-openapi-coverage.ts`, `check-audit-denylist-sync.ts`): every advisory `bun audit` reports
 * must be in the reviewed `ACCEPTED_ADVISORIES` allowlist below, each with a written reason. A NEW,
 * unlisted advisory fails the build; a listed one that `bun audit` no longer reports (the dependency
 * got patched) is a STALE ENTRY this script also flags, so an accepted exception doesn't quietly
 * outlive the vulnerability it was excusing.
 *
 * Usage: `bun run arch:audit-exceptions` (wired into `arch:fitness`).
 */
import { spawnSync } from "node:child_process";

interface Advisory {
  id: number;
  url: string;
  title: string;
  severity: string;
  vulnerable_versions: string;
}

/**
 * Every entry here is a REVIEWED, TIME-BOUNDED exception, not a permanent waiver — `until` records
 * what would make it obsolete, so a future maintainer knows when to re-check rather than assuming
 * "it's on the list, so it's fine forever."
 */
const ACCEPTED_ADVISORIES: ReadonlyArray<{
  readonly ghsaId: string;
  readonly reason: string;
  readonly until: string;
}> = [
  {
    ghsaId: "GHSA-r9w7-75q6-r884",
    reason:
      "Medium heap-exhaustion DoS in cron-parser <= 5.10.0. The vulnerable copy, cron-parser 4.9.0, is pinned by bullmq 5.81.6 and is reached only through job-scheduler registration. Every cron pattern passed to BullMQ is a constant in the repository; no environment, tenant or database value reaches it. Tenant-supplied cron expressions (scheduled reports) use the separate direct cron-parser 5.10.7, which is not affected. No bullmq 5.x release pins a fixed cron-parser. The upgrade needs the scheduler stage to boot in production first.",
    until:
      "Remove after the BullMQ 6 upgrade (issue #1269, stages 2-3); reassess no later than 2027-01-31.",
  },
];

const result = spawnSync("bun", ["audit", "--json"], { encoding: "utf8" });
// bun audit exits 1 when it finds ANY advisory — that is not itself a failure for this gate; only an
// UNLISTED advisory is. A clean run prints `{}` and exits 0. A genuine tool failure (missing binary,
// unreachable registry) prints nothing to stdout and exits non-zero (or fails to spawn), and must FAIL
// here: reading empty output as "no advisories" would let an offline run pass with an empty allowlist.
const rawReport = result.stdout.trim();
if (result.error || (rawReport === "" && result.status !== 0)) {
  console.error(
    "FAIL check-audit-exceptions: `bun audit --json` could not run, so nothing was checked.",
  );
  console.error(result.error?.message ?? `exit ${result.status}`);
  console.error(result.stderr);
  process.exit(1);
}
let report: Record<string, Advisory[]>;
try {
  report = JSON.parse(rawReport || "{}");
} catch {
  console.error("FAIL check-audit-exceptions: `bun audit --json` did not return parseable JSON.");
  console.error(result.stdout);
  console.error(result.stderr);
  process.exit(1);
}

const found = new Set<string>();
for (const advisories of Object.values(report)) {
  for (const a of advisories) {
    const ghsaId = a.url.split("/").pop() ?? a.url;
    found.add(ghsaId);
  }
}

const accepted = new Set(ACCEPTED_ADVISORIES.map((a) => a.ghsaId));
const unaccepted = [...found].filter((id) => !accepted.has(id));
const stale = ACCEPTED_ADVISORIES.filter((a) => !found.has(a.ghsaId));

if (unaccepted.length > 0) {
  console.error(
    `FAIL check-audit-exceptions: ${unaccepted.length} advisory(ies) not in ACCEPTED_ADVISORIES:`,
  );
  for (const id of unaccepted) console.error(`  - ${id} — https://github.com/advisories/${id}`);
  console.error("\nEither fix the dependency, or add a reviewed exception to");
  console.error("scripts/check-audit-exceptions.ts with a written reason + expiry condition.");
  process.exit(1);
}

if (stale.length > 0) {
  console.error(
    `FAIL check-audit-exceptions: ${stale.length} accepted exception(s) no longer reported by bun audit — the dependency was patched. Remove the now-obsolete entry:`,
  );
  for (const a of stale) console.error(`  - ${a.ghsaId}`);
  process.exit(1);
}

console.log(
  `OK audit-exceptions: ${found.size} advisory(ies), all reviewed and accepted (see scripts/check-audit-exceptions.ts)`,
);
