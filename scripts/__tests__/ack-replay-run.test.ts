import { describe, expect, it } from "vitest";
import { replayReport } from "../../apps/backend/src/modules/41-billing-commercial/jobs/ack-replay-tool";
import {
  DEFAULT_MAX_ROWS,
  MAX_ROWS_CEILING,
  connectionProblem,
  parseRunArgs,
} from "../lib/ack-replay-run";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("parseRunArgs (CW-PI-07 held-acknowledgment replay CLI)", () => {
  it("defaults to a dry run with the conservative cap and every tenant", () => {
    expect(parseRunArgs(["--vendor", "stedi"])).toEqual({
      ok: true,
      args: {
        apply: false,
        maxRows: DEFAULT_MAX_ROWS,
        orgIds: null,
        vendor: "stedi",
        operator: "",
        reason: "",
      },
    });
    expect(DEFAULT_MAX_ROWS).toBeLessThanOrEqual(50);
  });

  it("needs the stream to replay, even for a dry run", () => {
    expect(parseRunArgs([]).ok).toBe(false);
    expect(parseRunArgs(["--org", ORG]).ok).toBe(false);
  });

  it("applies only with --apply, and then requires an operator label AND a reason code", () => {
    const msg =
      "--apply requires --operator <label> and --reason <code> (both recorded on every event)";
    expect(parseRunArgs(["--vendor", "stedi", "--apply"])).toEqual({ ok: false, message: msg });
    expect(parseRunArgs(["--vendor", "stedi", "--apply", "--operator", "ops-jane"])).toEqual({
      ok: false,
      message: msg,
    });
    expect(parseRunArgs(["--vendor", "stedi", "--apply", "--reason", "INC-1234"])).toEqual({
      ok: false,
      message: msg,
    });
    expect(
      parseRunArgs([
        "--vendor",
        "stedi",
        "--apply",
        "--operator",
        "ops-jane",
        "--reason",
        "INC-1234",
        "--max-rows",
        "5",
      ]),
    ).toEqual({
      ok: true,
      args: {
        apply: true,
        maxRows: 5,
        orgIds: null,
        vendor: "stedi",
        operator: "ops-jane",
        reason: "INC-1234",
      },
    });
  });

  it("limits to the named tenants, de-duplicated and lower-cased", () => {
    const parsed = parseRunArgs(["--vendor", "stedi", "--org", ORG.toUpperCase(), "--org", ORG]);
    expect(parsed.ok && parsed.args.orgIds).toEqual([ORG]);
  });

  it.each([
    [["--max-rows", "0"]],
    [["--max-rows", "-3"]],
    [["--max-rows", "2.5"]],
    [["--max-rows", String(MAX_ROWS_CEILING + 1)]],
    [["--max-rows"]],
    [["--org", "not-a-uuid"]],
    [["--operator", "Jane Doe; rm -rf"]],
    [["--reason", "a sentence with spaces"]],
    [["--reason", "x"]],
    [["--reason", "123-45-6789"]],
    [["--reason", "smith.john"]],
    [["--reason", "INC-"]],
    [["--vendor", "claimmd"]],
    [["--vendor", "direct_mac"]],
    [["--vendor", "in_memory"]],
    [["--delete"]],
    [["--org", "--apply"]],
  ])("refuses %j", (argv) => {
    expect(parseRunArgs(["--vendor", "stedi", ...argv]).ok).toBe(false);
  });
});

describe("replayReport", () => {
  it("counts blocked rows by code and keeps only ids and codes", () => {
    const report = replayReport({
      organizationId: ORG,
      vendor: "stedi",
      scanned: 3,
      truncated: false,
      replay: [{ rowId: "r1", reason: "no_receipt" }],
      blocked: [
        { rowId: "r2", reason: "scope_mismatch", verdict: "scope_elsewhere" },
        { rowId: "r3", reason: "no_receipt", verdict: "aged" },
        { rowId: "r4", reason: "no_receipt", verdict: "aged" },
      ],
      excluded: { aged: 5, foreignStream: 1 },
      reviewOnlyMalformed: 2,
    });
    expect(report.counts).toEqual({
      replay: 1,
      blocked: { scope_elsewhere: 1, aged: 7, foreign_stream: 1 },
      reviewOnlyMalformed: 2,
    });
    expect(Object.keys(report).sort()).toEqual(
      [
        "blocked",
        "counts",
        "excluded",
        "organizationId",
        "replay",
        "reviewOnlyMalformed",
        "scanned",
        "truncated",
        "vendor",
      ].sort(),
    );
  });
});

describe("connectionProblem (TLS on a non-local database host)", () => {
  it("accepts local hosts and non-local hosts that verify the server", () => {
    expect(connectionProblem({})).toBeNull();
    expect(connectionProblem({ DATABASE_URL: "postgres://u:pw@127.0.0.1:5432/x" })).toBeNull();
    expect(connectionProblem({ DATABASE_URL: "postgres://u:pw@localhost/x" })).toBeNull();
    expect(
      connectionProblem({ DATABASE_URL: "postgres://u:pw@db.example.test/x?sslmode=verify-full" }),
    ).toBeNull();
  });

  it("refuses a non-local host without sslmode=verify-full, for either URL, and never echoes the URL", () => {
    // a marker standing in for the URL's password, built at run time so no password-shaped literal sits in the file
    const marker = ["marker", "token"].join("-");
    for (const name of ["DATABASE_URL", "DATABASE_ADMIN_URL"]) {
      for (const url of [
        `postgres://u:${marker}@db.example.test/x`,
        `postgres://u:${marker}@db.example.test/x?sslmode=require`,
        `not a url ${marker}`,
      ]) {
        const problem = connectionProblem({ [name]: url });
        expect(problem).toContain(name);
        expect(problem).not.toContain(marker);
      }
    }
  });
});
