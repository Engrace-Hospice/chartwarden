// A matrix over GitHub's 256-job limit is accepted and then expands to ZERO jobs (confirmed by an experiment:
// 256 entries expand fully, 257 yield nothing), which is how the 419-row `lifecycle-live` matrix vanished.
import { describe, expect, it } from "vitest";
import {
  MAX_MATRIX_JOBS,
  WARN_MATRIX_JOBS,
  judge,
  matricesOf,
  matrixSize,
  run,
} from "../check-matrix-size";

/** A workflow whose one job carries `rows` single-script matrix entries. */
const workflowWithRows = (rows: number): string => {
  const entries = Array.from(
    { length: rows },
    (_, i) => `          - { name: "g${i}", scripts: "s${i}" }`,
  );
  return `name: x\non: push\njobs:\n  big:\n    runs-on: x\n    strategy:\n      matrix:\n        suite:\n${entries.join("\n")}\n    steps:\n      - run: echo\n`;
};

const verdict = (rows: number) =>
  judge(matricesOf(".github/workflows/x.yml", workflowWithRows(rows)));

const range = (length: number) => Array.from({ length }, (_, i) => i);

describe("check-matrix-size", () => {
  it("fails a 257-entry matrix, naming the file, the job and the count", () => {
    expect(verdict(MAX_MATRIX_JOBS + 1).problems).toEqual([
      expect.stringContaining(".github/workflows/x.yml job `big`: matrix expands to 257 jobs"),
    ]);
  });

  it("passes a 256-entry matrix, with a warning because it has no headroom", () => {
    const { problems, warnings } = verdict(MAX_MATRIX_JOBS);
    expect(problems).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it("warns above the warning line and is silent at it", () => {
    expect(verdict(WARN_MATRIX_JOBS).warnings).toEqual([]);
    expect(verdict(WARN_MATRIX_JOBS + 1).warnings).toHaveLength(1);
  });

  it("counts the cross product of several axes", () => {
    expect(matrixSize({ os: ["a", "b"], node: [1, 2, 3] })).toBe(6);
    expect(matrixSize({ x: range(16), y: range(17) })).toBe(272);
  });

  it("subtracts excluded combinations and adds includes that extend no combination", () => {
    expect(matrixSize({ os: ["a", "b"], node: [1, 2], exclude: [{ os: "a", node: 1 }] })).toBe(3);
    expect(matrixSize({ os: ["a", "b"], include: [{ os: "a", extra: true }] })).toBe(2);
    expect(matrixSize({ os: ["a", "b"], include: [{ os: "c" }] })).toBe(3);
  });

  it("counts a matrix made only of includes", () => {
    expect(matrixSize({ include: [{ a: 1 }, { a: 2 }] })).toBe(2);
  });

  it("reports a matrix it cannot size instead of passing it silently", () => {
    expect(matrixSize("${{ fromJSON(needs.plan.outputs.matrix) }}")).toBeUndefined();
    expect(matrixSize({ suite: "${{ fromJSON(x) }}" })).toBeUndefined();
    const text =
      "jobs:\n  j:\n    strategy:\n      matrix: ${{ fromJSON(needs.plan.outputs.m) }}\n";
    expect(judge(matricesOf("w.yml", text)).unverifiable).toEqual(["w.yml job `j`"]);
  });

  it("ignores a job with no strategy matrix", () => {
    expect(matricesOf("w.yml", "jobs:\n  j:\n    runs-on: x\n")).toEqual([]);
  });
});

describe("the repo baseline", () => {
  const report = run();

  it("keeps every matrix of every workflow within GitHub's limit", () => {
    expect(report.problems).toEqual([]);
  });

  it("still finds the lifecycle matrix, so a passing gate is not a vacuous one", () => {
    const lifecycle = report.matrices.find(
      (m) => m.file.endsWith("/ci.yml") && m.job === "lifecycle-live",
    );
    expect(lifecycle?.size).toBeGreaterThan(0);
    expect(lifecycle?.size).toBeLessThanOrEqual(MAX_MATRIX_JOBS);
  });
});
