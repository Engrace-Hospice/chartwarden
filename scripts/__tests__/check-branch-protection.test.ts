// CW-CM-01 / CW-SEC-01 — the committed `main` ruleset and what it relies on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  CHANGE_MANAGEMENT_CODEOWNED,
  GITHUB_ACTIONS_APP_ID,
  RULESET_PATH,
  codeownersProblems,
  requiredCheckProblems,
  rulesetProblems,
} from "../check-branch-protection";
import { REQUIRED_CODEOWNED } from "../check-compliance-controls";

const root = join(__dirname, "../..");
const read = (p: string): string => readFileSync(join(root, p), "utf8");
type Json = Record<string, any>;
const real = (): Json => JSON.parse(read(RULESET_PATH));
const workflow = (file: string) => ({ file, doc: yaml.load(read(`.github/workflows/${file}`)) });

/** A copy of the committed ruleset with `edit` applied, so each test weakens exactly one thing. */
function weakened(edit: (def: Json) => void): ReturnType<typeof rulesetProblems> {
  const def = structuredClone(real());
  edit(def);
  return rulesetProblems(def);
}
const rule = (def: Json, type: string): Json => def.rules.find((r: Json) => r.type === type);
const without = (def: Json, type: string): void => {
  def.rules = def.rules.filter((r: Json) => r.type !== type);
};

describe("the committed main ruleset", () => {
  it("passes, and requires the scan and the compliance gates", () => {
    const { problems, contexts } = rulesetProblems(real());
    expect(problems).toEqual([]);
    expect(contexts).toEqual(["Secret and PHI scan", "Compliance gates"]);
  });

  it("fails when it is not enforced", () => {
    for (const enforcement of ["evaluate", "disabled"])
      expect(
        weakened((d) => {
          d.enforcement = enforcement;
        }).problems,
      ).toEqual([expect.stringContaining("`enforcement` is not `active`")]);
  });

  it("fails when it stops covering main, or exempts a ref", () => {
    expect(
      weakened((d) => {
        d.conditions.ref_name.include = ["refs/heads/develop"];
      }).problems,
    ).toEqual([expect.stringContaining("does not name `refs/heads/main`")]);
    expect(
      weakened((d) => {
        d.conditions.ref_name.exclude = ["refs/heads/main"];
      }).problems,
    ).toEqual([expect.stringContaining("`conditions.ref_name.exclude` must be empty")]);
  });

  it("fails when deletion or force-push is allowed", () => {
    for (const type of ["deletion", "non_fast_forward"])
      expect(weakened((d) => without(d, type)).problems).toEqual([`no \`${type}\` rule`]);
  });

  it("fails when code-owner review, approvals or stale-review dismissal are weakened", () => {
    const pr = (d: Json): Json => rule(d, "pull_request").parameters;
    expect(
      weakened((d) => {
        pr(d).require_code_owner_review = false;
      }).problems,
    ).toEqual([expect.stringContaining("require_code_owner_review")]);
    expect(
      weakened((d) => {
        pr(d).required_approving_review_count = 0;
      }).problems,
    ).toEqual([expect.stringContaining("required_approving_review_count")]);
    expect(
      weakened((d) => {
        pr(d).dismiss_stale_reviews_on_push = false;
      }).problems,
    ).toEqual([expect.stringContaining("dismiss_stale_reviews_on_push")]);
    expect(weakened((d) => without(d, "pull_request")).problems).toEqual([
      expect.stringContaining("no `pull_request` rule"),
    ]);
  });

  it("fails when either PR-gate check stops being required", () => {
    const params = (d: Json): Json => rule(d, "required_status_checks").parameters;
    for (const context of ["Secret and PHI scan", "Compliance gates"])
      expect(
        weakened((d) => {
          params(d).required_status_checks = params(d).required_status_checks.filter(
            (c: Json) => c.context !== context,
          );
        }).problems,
      ).toEqual([`\`${context}\` is not a required status check`]);
  });

  it("fails when the scan stops being required, or a check is not pinned to GitHub Actions", () => {
    const params = (d: Json): Json => rule(d, "required_status_checks").parameters;
    expect(
      weakened((d) => {
        params(d).required_status_checks = params(d).required_status_checks.filter(
          (c: Json) => c.context !== "Secret and PHI scan",
        );
      }).problems,
    ).toEqual(["`Secret and PHI scan` is not a required status check"]);
    expect(
      weakened((d) => {
        params(d).required_status_checks[0].integration_id = undefined;
      }).problems,
    ).toEqual([expect.stringContaining(`integration_id ${GITHUB_ACTIONS_APP_ID}`)]);
    expect(weakened((d) => without(d, "required_status_checks")).problems).toEqual([
      "no `required_status_checks` rule",
    ]);
  });

  it("fails on a bypass actor that can push to main directly", () => {
    expect(
      weakened((d) => {
        d.bypass_actors[0].bypass_mode = "always";
      }).problems,
    ).toEqual([expect.stringContaining("only `pull_request` is allowed")]);
  });

  it("reports a definition that is not an object instead of passing it", () => {
    expect(rulesetProblems([]).problems).toEqual([`${RULESET_PATH} is not a JSON object`]);
    expect(rulesetProblems(null).problems).toEqual([`${RULESET_PATH} is not a JSON object`]);
  });
});

describe("required checks must report on a pull request into main", () => {
  const contexts = ["Secret and PHI scan", "Compliance gates"];

  it("passes with the real pr-gate.yml", () => {
    expect(requiredCheckProblems(contexts, [workflow("pr-gate.yml")])).toEqual([]);
  });

  it("fails when no workflow reports the check", () => {
    expect(requiredCheckProblems(contexts, [workflow("deploy.yml")])).toHaveLength(2);
  });

  const withJob = (on: unknown, job: Json = {}) => ({
    file: "x.yml",
    doc: { on, jobs: { scan: { name: "Secret and PHI scan", ...job } } },
  });
  const missing = (w: ReturnType<typeof withJob>) =>
    requiredCheckProblems(["Secret and PHI scan"], [w]);

  it("accepts a job keyed by its id when it has no name, and the three spellings of `on`", () => {
    const byId = { file: "x.yml", doc: { on: "pull_request", jobs: { scan: {} } } };
    expect(requiredCheckProblems(["scan"], [byId])).toEqual([]);
    expect(missing(withJob(["push", "pull_request"]))).toEqual([]);
    expect(missing(withJob({ pull_request: { branches: ["main"] } }))).toEqual([]);
  });

  it("rejects a workflow a PR into main would not always start", () => {
    expect(missing(withJob({ pull_request: { branches: ["fix/admission"] } }))).toHaveLength(1);
    expect(missing(withJob({ pull_request: { paths: ["src/**"] } }))).toHaveLength(1);
    expect(missing(withJob({ pull_request: { "paths-ignore": ["docs/**"] } }))).toHaveLength(1);
    expect(missing(withJob({ pull_request: { "branches-ignore": ["main"] } }))).toHaveLength(1);
    expect(missing(withJob({ push: { branches: ["main"] } }))).toHaveLength(1);
    expect(missing(withJob("workflow_dispatch"))).toHaveLength(1);
  });

  it("rejects a job that can report green without running its steps", () => {
    for (const job of [
      { needs: "other" },
      { strategy: { matrix: { os: ["a"] } } },
      { "continue-on-error": true },
      { name: "Secret and PHI scan ${{ matrix.os }}" },
      { steps: [{ run: "true", if: "false" }] },
      { steps: [{ run: "bun run arch:compliance", "continue-on-error": true }] },
    ])
      expect(missing(withJob("pull_request", job)), JSON.stringify(job)).toHaveLength(1);
    expect(missing(withJob("pull_request", { "continue-on-error": false }))).toEqual([]);
  });

  it("rejects a pull_request trigger whose activity types skip open, push or reopen", () => {
    expect(missing(withJob({ pull_request: { types: ["labeled"] } }))).toHaveLength(1);
    expect(missing(withJob({ pull_request: { types: ["opened", "synchronize"] } }))).toHaveLength(
      1,
    );
    expect(
      missing(
        withJob({ pull_request: { types: ["opened", "synchronize", "reopened", "labeled"] } }),
      ),
    ).toEqual([]);
  });

  it("rejects a job that can be skipped or is a reusable-workflow call", () => {
    expect(missing(withJob("pull_request", { if: "github.actor != 'x'" }))).toHaveLength(1);
    expect(missing(withJob("pull_request", { uses: "./.github/workflows/ci.yml" }))).toHaveLength(
      1,
    );
  });
});

describe("CODEOWNERS", () => {
  it("owns every path the ruleset's code-owner review protects", () => {
    expect(codeownersProblems(read(".github/CODEOWNERS"))).toEqual([]);
  });

  it("checks both the harness list and the change-management list", () => {
    expect(REQUIRED_CODEOWNED.length).toBeGreaterThan(0);
    expect(CHANGE_MANAGEMENT_CODEOWNED).toContain("/deploy/production/");
  });

  // What a PR can change to alter what the gates and the images run, without touching a path owned above.
  const INSTALL_BUILD_AND_GATE_INPUTS = [
    "/bun.lock",
    "/patches/",
    "/Dockerfile*",
    "/services/",
    "/architecture/",
    "**/package.json",
    "**/tsconfig*.json",
    "/scripts/check-*.ts",
    "/deploy/clamav/",
    "/.archon/",
    "/.codeden/",
  ];

  it("owns the install, build and gate inputs", () => {
    for (const p of INSTALL_BUILD_AND_GATE_INPUTS) expect(CHANGE_MANAGEMENT_CODEOWNED).toContain(p);
    const lines = read(".github/CODEOWNERS").split("\n");
    for (const p of INSTALL_BUILD_AND_GATE_INPUTS) {
      const withoutPath = lines.filter((l) => !l.startsWith(`${p} `)).join("\n");
      expect(codeownersProblems(withoutPath), p).toContain(
        `.github/CODEOWNERS has no owner for \`${p}\``,
      );
    }
  });

  it("reports a path that lost its owner, one with no owner, and a missing file", () => {
    const lines = read(".github/CODEOWNERS")
      .split("\n")
      .filter((l) => !l.startsWith("/deploy/production/"));
    expect(codeownersProblems(lines.join("\n"))).toEqual([
      ".github/CODEOWNERS has no owner for `/deploy/production/`",
    ]);
    expect(codeownersProblems(`${lines.join("\n")}\n/deploy/production/\n`)).toHaveLength(1);
    expect(codeownersProblems(undefined)).toEqual([".github/CODEOWNERS is missing"]);
  });
});

describe("pr-gate.yml", () => {
  const prGate = read(".github/workflows/pr-gate.yml");
  const ci = read(".github/workflows/ci.yml");
  const pin = (text: string, name: string): string | undefined =>
    new RegExp(`${name}: "([^"]+)"`).exec(text)?.[1];

  it("pins the same gitleaks release and checksum as ci.yml (one scanner, two copies)", () => {
    for (const name of ["GITLEAKS_VERSION", "GITLEAKS_SHA256"]) {
      expect(pin(prGate, name), name).toBeDefined();
      expect(pin(prGate, name), name).toBe(pin(ci, name));
    }
  });

  it("scans the tree and the commits of the PR, so a secret added and then removed is still found", () => {
    expect(prGate).toContain("gitleaks dir . --config .gitleaks.toml");
    expect(prGate).toMatch(
      /gitleaks git \. --config \.gitleaks\.toml .*--log-opts="\$\{BASE_SHA\}\.\.\$\{HEAD_SHA\}"/,
    );
    expect(prGate).toMatch(/fetch-depth: 0/);
  });

  it("cannot be silenced by the PR it scans: no ignore file, no inline allow", () => {
    expect(prGate).toMatch(/if \[ -e \.gitleaksignore \]/);
    const invocations = prGate.split("\n").filter((l) => /^\s+run: gitleaks (dir|git) /.test(l));
    expect(invocations).toHaveLength(2);
    for (const l of invocations) expect(l).toContain("--ignore-gitleaks-allow");
    expect(read(".github/CODEOWNERS")).toMatch(/^\/\.gitleaksignore\s+@\S+/m);
    expect(read(".githooks/pre-commit")).toContain("--ignore-gitleaks-allow");
  });

  it("pins every action to a commit and leaves no token behind for the PR's scripts", () => {
    const uses = [...prGate.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1] as string);
    expect(uses.length).toBeGreaterThanOrEqual(4);
    for (const u of uses) expect(u, u).toMatch(/@[0-9a-f]{40}$/);
    const checkouts = prGate.split("actions/checkout@").slice(1);
    expect(checkouts).toHaveLength(3);
    for (const c of checkouts)
      expect(c.split("- name:")[0]).toContain("persist-credentials: false");
  });

  // The lint job is split off here: it is the one job that installs dependencies and runs a package script, so it
  // cannot carry the config-off flags (the install needs bunfig.toml's hoisted linker and the trusted `@biomejs/biome`
  // install script). Its own shape is pinned in the test after the next one.
  const [scanAndComplianceJobs = "", lintJob = ""] = prGate.split("\n  repo-wide-lint:\n");

  it("runs every repo script with Bun's config, env file and tsconfig switched off", () => {
    // A PR's own bunfig.toml, .env or tsconfig must not change what these checks execute.
    const flags = ["--config=/dev/null", "--no-env-file", "--tsconfig-override=/dev/null"];
    const bunRuns = scanAndComplianceJobs.split("\n").filter((l) => /^\s+run: bun /.test(l));
    // A package script would start a second bun without the flags, so each step runs the file itself, except the
    // one command the compliance register cites by name, whose script body carries the flags.
    const packaged = bunRuns.filter((l) => !l.includes(" scripts/"));
    expect(packaged.map((l) => l.trim())).toEqual(["run: bun run arch:branch-protection"]);
    const body = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts[
      "arch:branch-protection"
    ];
    for (const f of flags) expect(body, f).toContain(f);
    const direct = bunRuns.filter((l) => l.includes(" scripts/"));
    expect(direct.length).toBeGreaterThanOrEqual(4);
    for (const l of direct) for (const f of flags) expect(l, l).toContain(f);
  });

  it("keeps the lint job to a frozen install and `bun run lint`, with nothing that can skip or soften it", () => {
    expect(lintJob).not.toBe("");
    // `(?:- )?` so a step written `- run: ...` (the key is the first one of the step) is counted too.
    const runs = lintJob
      .split("\n")
      .filter((l) => /^\s*(?:- )?run:/.test(l))
      .map((l) => l.trim().replace(/^- /, ""));
    expect(runs).toEqual(["run: bun install --frozen-lockfile", "run: bun run lint"]);
    // A check that a condition can skip never reports (and would block a PR once required); one that can be told to
    // continue on error is advisory, whatever value it is given.
    const code = lintJob
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    expect(code).not.toMatch(/^\s*(?:- )?(?:if|needs):|continue-on-error:/m);
    // It runs the PR's own scripts, so it keeps the workflow-level read-only token: no job-level `permissions:` to
    // widen it and no reference to `secrets`.
    expect(code).not.toMatch(/^\s*permissions:/m);
    expect(code).not.toMatch(/\bsecrets\b/);
  });

  it("runs the lint job on a GitHub-hosted runner and the scan and compliance jobs on the self-hosted ci label", () => {
    // The lint job installs packages and runs the PR's own scripts, so it stays off the runner that deploys production
    // and off the deploy queue; the two original jobs keep the label the rest of CI uses.
    const runnersOf = (text: string): string[] =>
      [...text.matchAll(/^\s*runs-on:\s*(.+?)\s*$/gm)].map((m) => m[1] as string);
    expect(runnersOf(lintJob)).toEqual(["ubuntu-latest"]);
    expect(runnersOf(scanAndComplianceJobs)).toEqual([
      "[self-hosted, Linux, X64, ci]",
      "[self-hosted, Linux, X64, ci]",
    ]);
  });

  it("runs on pull_request, never pull_request_target, with a read-only token", () => {
    const code = prGate
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    expect(code).not.toContain("pull_request_target");
    expect(code).toMatch(/permissions:\n {2}contents: read/);
  });
});
