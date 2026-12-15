#!/usr/bin/env bun
/**
 * ChartWarden — workflow matrix-size gate
 * ---------------------------------------------------------------------------
 * GitHub Actions documents a maximum of 256 jobs per `strategy.matrix`. A larger matrix does not fail
 * loudly: the workflow is accepted, the matrix job expands to ZERO jobs, and the run ends red with a
 * conclusion of "failure" while every job that DID get created is green. The `lifecycle-live` job in
 * ci.yml sat at 419 entries (so none of its suites ran on any full run) until an experiment showed that a
 * 256-entry matrix expands fully and a 257-entry one yields no jobs at all.
 *
 * WHAT IT ENFORCES, on every `.github/workflows/*.yml|yaml`:
 *   - the number of jobs each `strategy.matrix` expands to is at most {@link MAX_MATRIX_JOBS};
 *   - a matrix above {@link WARN_MATRIX_JOBS} is reported as a warning (room to grow is running out).
 *
 * The count follows GitHub's expansion: the cross product of the axis lists, minus the combinations an
 * `exclude` entry matches, plus every `include` entry that extends no existing combination. A matrix whose
 * size is not statically known (`matrix: ${{ fromJSON(...) }}`, an axis given as an expression) is listed
 * as unverifiable, never silently passed.
 *
 * Run:  bun run arch:matrix-size   (in `arch:fitness`)
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

/** GitHub's documented per-matrix job limit. */
export const MAX_MATRIX_JOBS = 256;
/** Above this, the gate warns: one more module's worth of rows would break the matrix. */
export const WARN_MATRIX_JOBS = 230;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOWS_DIR = ".github/workflows";

type Combo = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Does `combo` agree with `partial` on every key `partial` names (only the keys in `keys`, when given)? */
function matches(combo: Combo, partial: Combo, keys?: ReadonlySet<string>): boolean {
  return Object.entries(partial).every(
    ([key, value]) => (keys !== undefined && !keys.has(key)) || sameValue(combo[key], value),
  );
}

/**
 * How many jobs a `strategy.matrix` expands to, or `undefined` when that is not statically known.
 * Exported so the unit tests pin the expansion rules directly.
 */
export function matrixSize(matrix: unknown): number | undefined {
  if (!isRecord(matrix)) return undefined; // `matrix: ${{ fromJSON(...) }}`
  const { include, exclude, ...axes } = matrix;
  const axisEntries = Object.entries(axes);
  if (axisEntries.some(([, values]) => !Array.isArray(values))) return undefined;
  if (include !== undefined && !Array.isArray(include)) return undefined;
  if (exclude !== undefined && !Array.isArray(exclude)) return undefined;

  let combos: Combo[] = axisEntries.length === 0 ? [] : [{}];
  for (const [key, values] of axisEntries) {
    combos = combos.flatMap((combo) =>
      (values as unknown[]).map((value) => ({ ...combo, [key]: value })),
    );
  }
  const excludes = ((exclude as unknown[] | undefined) ?? []).filter(isRecord);
  combos = combos.filter((combo) => !excludes.some((rule) => matches(combo, rule)));

  const axisKeys = new Set(axisEntries.map(([key]) => key));
  // An include that agrees with at least one original combination on every axis key it names extends that
  // combination; otherwise it is a new job.
  const added = ((include as unknown[] | undefined) ?? [])
    .filter(isRecord)
    .filter((rule) => !combos.some((combo) => matches(combo, rule, axisKeys)));
  return combos.length + added.length;
}

export interface MatrixFinding {
  readonly file: string;
  readonly job: string;
  /** `undefined` = size not statically known. */
  readonly size: number | undefined;
}

/** Every `strategy.matrix` in one workflow file's text. */
export function matricesOf(file: string, text: string): MatrixFinding[] {
  const doc = yaml.load(text);
  if (!isRecord(doc) || !isRecord(doc.jobs)) return [];
  return Object.entries(doc.jobs).flatMap(([job, def]) => {
    const strategy = isRecord(def) ? def.strategy : undefined;
    if (!isRecord(strategy) || strategy.matrix === undefined) return [];
    return [{ file, job, size: matrixSize(strategy.matrix) }];
  });
}

export interface MatrixReport {
  readonly matrices: readonly MatrixFinding[];
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
  readonly unverifiable: readonly string[];
}

export function judge(matrices: readonly MatrixFinding[]): MatrixReport {
  const where = (m: MatrixFinding): string => `${m.file} job \`${m.job}\``;
  const problems = matrices
    .filter((m) => m.size !== undefined && m.size > MAX_MATRIX_JOBS)
    .map(
      (m) =>
        `${where(m)}: matrix expands to ${m.size} jobs, over GitHub's limit of ${MAX_MATRIX_JOBS} (it would expand to ZERO jobs); merge rows or split the job`,
    );
  const warnings = matrices
    .filter((m) => m.size !== undefined && m.size > WARN_MATRIX_JOBS && m.size <= MAX_MATRIX_JOBS)
    .map((m) => `${where(m)}: matrix has ${m.size} jobs, close to the limit of ${MAX_MATRIX_JOBS}`);
  const unverifiable = matrices.filter((m) => m.size === undefined).map(where);
  return { matrices, problems, warnings, unverifiable };
}

export function run(root = ROOT): MatrixReport {
  const dir = join(root, WORKFLOWS_DIR);
  const files = readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
  return judge(
    files.flatMap((name) =>
      matricesOf(`${WORKFLOWS_DIR}/${name}`, readFileSync(join(dir, name), "utf8")),
    ),
  );
}

function main(): void {
  const { matrices, problems, warnings, unverifiable } = run();
  for (const warning of warnings) console.warn(`WARN check-matrix-size: ${warning}`);
  if (problems.length > 0) {
    console.error(`FAIL check-matrix-size:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  // Guard on the guard: the repo has several matrices; finding none means the parse stopped working.
  if (matrices.length === 0) {
    console.error(
      `FAIL check-matrix-size: no strategy.matrix found under ${WORKFLOWS_DIR}; the parse is broken.`,
    );
    process.exit(1);
  }
  const largest = matrices.reduce((a, b) => ((b.size ?? 0) > (a.size ?? 0) ? b : a));
  const note =
    unverifiable.length > 0
      ? `; ${unverifiable.length} not statically sized (${unverifiable.join(", ")})`
      : "";
  console.log(
    `OK matrix-size: ${matrices.length} matrices, none over ${MAX_MATRIX_JOBS} jobs (largest: ${largest.file} \`${largest.job}\` with ${largest.size})${note}`,
  );
}

if (import.meta.main) main();
