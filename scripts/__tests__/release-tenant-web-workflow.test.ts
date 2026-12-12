import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

// The tenant web release signs and publishes an image, so it follows the deploy workflow's rules: only the
// head of `main`, and only after the whole of ci.yml passed on that commit.
const WORKFLOWS = join(
  resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
  ".github/workflows",
);
const CI = "./.github/workflows/ci.yml";
const MAIN_ONLY = "github.ref == 'refs/heads/main'";

interface Step {
  readonly name?: string;
  readonly run?: string;
}
interface Job {
  readonly uses?: string;
  readonly needs?: string | readonly string[];
  readonly if?: string;
  readonly steps?: readonly Step[];
}
interface Workflow {
  readonly on?: { readonly workflow_dispatch?: { readonly inputs?: Record<string, unknown> } };
  readonly concurrency?: { readonly group?: string };
  readonly jobs?: Readonly<Record<string, Job>>;
}

const load = (file: string): Workflow =>
  yaml.load(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;

function gateProblems(wf: Workflow): string[] {
  const problems: string[] = [];
  const verify = wf.jobs?.verify;
  const release = wf.jobs?.release;
  if (verify?.uses !== CI) problems.push("`verify` does not call ci.yml");
  if (!verify?.if?.includes(MAIN_ONLY)) problems.push("`verify` is not limited to main");
  const needs = [release?.needs ?? []].flat();
  if (!needs.includes("verify")) problems.push("`release` does not need `verify`");
  if (!release?.if?.includes(MAIN_ONLY)) problems.push("`release` is not limited to main");
  if (!release?.if?.includes("needs.verify.result == 'success'"))
    problems.push("`release` does not require the CI result to be success");
  const resolveStep = release?.steps?.find((s) => s.name === "Resolve release SHA");
  if (!resolveStep?.run?.includes('"$release_sha" = "$GITHUB_SHA"'))
    problems.push("the built commit is not tied to the commit CI verified");
  return problems;
}

describe("release-tenant-web.yml", () => {
  it("runs only on main and only after the full CI passed on the built commit", () => {
    expect(gateProblems(load("release-tenant-web.yml"))).toEqual([]);
  });

  it("keeps its two dispatch inputs", () => {
    const inputs = load("release-tenant-web.yml").on?.workflow_dispatch?.inputs ?? {};
    expect(Object.keys(inputs)).toEqual(["base_domain", "ref"]);
  });

  it("names a missing gate, a missing main guard and an untied commit", () => {
    const wf = load("release-tenant-web.yml");
    const jobs: Readonly<Record<string, Job>> = wf.jobs ?? {};
    const { verify, ...others } = jobs;
    const ungated = {
      ...wf,
      jobs: { ...others, release: { ...others.release, needs: undefined } },
    };
    expect(verify).toBeDefined();
    expect(gateProblems(ungated)).toContain("`verify` does not call ci.yml");
    expect(gateProblems(ungated)).toContain("`release` does not need `verify`");
    const unguarded = {
      ...wf,
      jobs: {
        verify: { ...verify, if: undefined },
        release: { ...others.release, if: "needs.verify.result == 'success'", steps: [] },
      },
    };
    expect(gateProblems(unguarded)).toEqual([
      "`verify` is not limited to main",
      "`release` is not limited to main",
      "the built commit is not tied to the commit CI verified",
    ]);
  });

  it("lets ci.yml tell its callers apart, so a tenant release cannot cancel a deploy's CI", () => {
    expect(load("ci.yml").concurrency?.group).toContain("github.workflow");
  });
});
