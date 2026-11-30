/**
 * Table helpers for guard tests that pin a verdict per command line (CW-CM-02 hardening). A row is a payload that was ALLOWED
 * before the change under test, with the verdict it has now; every table has its everyday neighbours that must stay allowed
 * (the Codex guard turns every ask into a deny, so a false ask is a lockout). A `knownLimit` row is a payload the text
 * heuristic CANNOT catch: it is pinned as allowed and named, so a later change that does catch it fails the row and the
 * documentation of the limit gets updated instead of going stale.
 *
 * Hosts and live env-file names are built from parts by the callers, so no row reads as a real host or a real secret file.
 */
import { describe, expect, it } from "vitest";
import { classifyBash } from "../../harness/patterns";

/** The live env file of the fixtures, built from parts. */
export const ENV_FILE = `${"."}e${"nv"}`;
/** A non-local host, built from parts. */
export const REMOTE_HOST = `prod${"."}example.com`;

const ctx = {
  root: "/repo",
  home: "/Users/dev",
  cwd: "/repo",
  exists: () => true,
  liveEnvFiles: () => [ENV_FILE],
};
const RANK: Record<string, number> = { allow: 0, ask: 1, deny: 2 };

/** The guard's decision for one command line, on a feature branch unless one is given. */
export const decide = (cmd: string, branch = "feature/x"): string =>
  classifyBash(cmd, { ...ctx, branch }).decision;

/** The guard's reason for one command line (empty on allow). */
export const reasonOf = (cmd: string, branch = "feature/x"): string =>
  classifyBash(cmd, { ...ctx, branch }).reason;

export type Row = readonly [id: string, cmd: string];

/** Rows that must be refused (ask or deny). */
export function refused(title: string, rows: readonly Row[]): void {
  describe(title, () => {
    it.each(rows.map((r) => [...r]))("%s refuses: %s", (_id, cmd) => {
      expect(RANK[decide(cmd as string)] ?? -1, cmd).toBeGreaterThanOrEqual(1);
    });
  });
}

/** Rows that must be denied outright. */
export function denied(title: string, rows: readonly Row[]): void {
  describe(title, () => {
    it.each(rows.map((r) => [...r]))("%s denies: %s", (_id, cmd) => {
      expect(decide(cmd as string), cmd).toBe("deny");
    });
  });
}

/** Everyday neighbours that must stay allowed. */
export function allowed(title: string, cmds: readonly string[]): void {
  describe(title, () => {
    it.each(cmds)("allows %s", (cmd) => {
      expect(decide(cmd), cmd).toBe("allow");
    });
  });
}

/** Rows the text heuristic cannot catch: pinned as allowed, each with the reason it stays a limit. */
export function knownLimit(title: string, rows: ReadonlyArray<readonly [string, string]>): void {
  describe(`KNOWN LIMIT: ${title}`, () => {
    it.each(rows.map((r) => [...r]))("not caught (%#): %s", (cmd, why) => {
      expect(
        decide(cmd as string),
        `${cmd} is now caught: update the documented limit (${why as string}) and move the row to a refused table`,
      ).toBe("allow");
    });
  });
}
