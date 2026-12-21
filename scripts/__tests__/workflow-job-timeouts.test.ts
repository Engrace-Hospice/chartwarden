import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

// Every job in every workflow states how long it may run. The runners are shared and few, so a job that
// hangs holds the queue until the platform default (six hours) ends it. A job that calls a reusable
// workflow cannot carry the key; the jobs of the called workflow are checked in their own file.
const WORKFLOWS = join(
  resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
  ".github/workflows",
);

interface Job {
  readonly uses?: string;
  readonly "timeout-minutes"?: unknown;
}
interface Workflow {
  readonly jobs?: Readonly<Record<string, Job>>;
}

function jobsWithoutTimeout(text: string): string[] {
  const jobs = (yaml.load(text) as Workflow).jobs ?? {};
  return Object.entries(jobs)
    .filter(([, job]) => job.uses === undefined)
    .filter(([, job]) => {
      const limit = job["timeout-minutes"];
      return typeof limit !== "number" || !Number.isInteger(limit) || limit <= 0;
    })
    .map(([name]) => name);
}

const files = readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"));

describe("workflow job run-time limits", () => {
  it("finds the workflows", () => {
    expect(files).toContain("ci.yml");
    expect(files).toContain("deploy.yml");
  });

  it.each(files)("%s: every job that runs steps has a positive timeout-minutes", (file) => {
    expect(jobsWithoutTimeout(readFileSync(join(WORKFLOWS, file), "utf8"))).toEqual([]);
  });

  it("names a job without a limit, a zero limit and a non-numeric limit", () => {
    const text = [
      "jobs:",
      "  bounded:",
      "    timeout-minutes: 5",
      "    steps: []",
      "  unbounded:",
      "    steps: []",
      "  zero:",
      "    timeout-minutes: 0",
      "    steps: []",
      "  text:",
      "    timeout-minutes: soon",
      "    steps: []",
      "  called:",
      "    uses: ./.github/workflows/ci.yml",
      "",
    ].join("\n");
    expect(jobsWithoutTimeout(text)).toEqual(["unbounded", "zero", "text"]);
  });
});
