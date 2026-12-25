#!/usr/bin/env bun
/** Runs the explicitly gated vendor contract and finalizes its artifact with Vitest's actual exit status. */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contractRunGates } from "../packages/x12-837-client/src/clearinghouse/stedi-contract-qualification";

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const singleRawClaim = process.env.STEDI_CONTRACT_SCOPE === "single-institutional-raw";
const requiredVendorScenarios = singleRawClaim
  ? ["raw_x12_claim"]
  : ["raw_x12_claim", "json_837i_claim", "noe_81a"];
const outputPath = resolve(
  process.env.STEDI_CONTRACT_RESULTS_FILE?.trim() || `/tmp/stedi-contract-results-${stamp}.json`,
);
const partialPath = `${outputPath}.${process.pid}.partial`;
const gates = contractRunGates({
  ...process.env,
  STEDI_CONTRACT_RUNNER: "dedicated-command",
  STEDI_CONTRACT_RESULTS_FILE: process.env.STEDI_CONTRACT_RESULTS_FILE?.trim()
    ? outputPath
    : undefined,
});
const privateRoot = `${resolve(homedir(), ".local/share/chartwarden/private")}/`;

function requireFreshPrivateResult(path: string): void {
  const absolute = resolve(path);
  const directory = dirname(absolute);
  if (!absolute.startsWith(privateRoot))
    throw new Error("single institutional results must stay in private storage");
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || realpathSync(directory) !== directory) {
    throw new Error("single institutional results directory is not privately protected");
  }
  try {
    lstatSync(absolute);
    throw new Error("single institutional results file already exists");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function writeArtifact(value: Record<string, unknown>): void {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  const key = process.env.STEDI_TEST_API_KEY?.trim();
  if (key && serialized.includes(key)) throw new Error("contract artifact contains a credential");
  writeFileSync(outputPath, serialized, { flag: "wx", mode: 0o600 });
}

if (!gates.ready) {
  const artifact = {
    schemaVersion: 1,
    runId: `not-run-${stamp}`,
    executedAt: new Date().toISOString(),
    authorizationRef: gates.authorizationRef,
    vendorConfirmationRef: gates.vendorConfirmationRef,
    overallQualification: "NOT_RUN",
    gateReasonCodes: gates.reasonCodes,
    process: { runner: "vitest", exitCode: null, wrapperExitCode: 2 },
    localAssertions: [],
    vendorObservations: [],
    requiredVendorScenarios,
    responseRetrieval: { initial277ca: "NOT_RUN", payer277ca: "NOT_RUN", era835: "NOT_RUN" },
    liveSendingEnabled: false,
  };
  writeArtifact(artifact);
  process.stderr.write(`Stedi contract NOT_RUN; see sanitized artifact: ${outputPath}\n`);
  process.exitCode = 2;
} else {
  if (singleRawClaim) {
    if (!process.versions.bun)
      throw new Error("single institutional dispatch requires the pinned Bun runtime");
    requireFreshPrivateResult(outputPath);
    requireFreshPrivateResult(partialPath);
  }
  const env = {
    ...process.env,
    STEDI_CONTRACT_RUNNER: "dedicated-command",
    STEDI_CONTRACT_RESULTS_FILE: partialPath,
  };
  const nodeVersion = spawnSync("node", ["--version"], {
    cwd: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    env: { PATH: process.env.PATH ?? "" },
    encoding: "utf8",
  });
  const version = nodeVersion.stdout?.trim().match(/^v(\d+)\.(\d+)\.(\d+)$/);
  const major = version ? Number(version[1]) : 0;
  const minor = version ? Number(version[2]) : 0;
  if (
    nodeVersion.status !== 0 ||
    !version ||
    !(major >= 26 || (major === 24 && minor >= 0) || (major === 22 && minor >= 12))
  ) {
    throw new Error("Stedi contract runner requires supported Node.js for Vitest 5");
  }
  const command = spawnSync(
    "node",
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--retry=0",
      "packages/x12-837-client/src/clearinghouse/stedi-sandbox-contract.test.ts",
    ],
    { cwd: resolve(dirname(fileURLToPath(import.meta.url)), ".."), env, stdio: "inherit" },
  );
  const vitestExitCode = command.status;
  let partial: Record<string, unknown> | null = null;
  try {
    if (existsSync(partialPath))
      partial = JSON.parse(readFileSync(partialPath, "utf8")) as Record<string, unknown>;
  } catch {
    partial = null;
  } finally {
    if (existsSync(partialPath)) rmSync(partialPath, { force: true });
  }

  const testOutcome =
    typeof partial?.overallQualification === "string"
      ? partial.overallQualification
      : vitestExitCode === 0
        ? "NOT_RUN"
        : "FAIL";
  const overall =
    vitestExitCode === 0 && testOutcome === "PASS"
      ? "PASS"
      : testOutcome === "PASS"
        ? "FAIL"
        : testOutcome;
  const artifact = {
    ...(partial ?? {
      schemaVersion: 1,
      runId: `failed-${stamp}`,
      executedAt: new Date().toISOString(),
      authorizationRef: gates.authorizationRef,
      vendorConfirmationRef: gates.vendorConfirmationRef,
      localAssertions: [],
      vendorObservations: [],
      requiredVendorScenarios,
      responseRetrieval: { initial277ca: "NOT_RUN", payer277ca: "NOT_RUN", era835: "NOT_RUN" },
      liveSendingEnabled: false,
    }),
    overallQualification: overall,
    process: {
      runner: "vitest",
      exitCode: vitestExitCode,
      signal: command.signal,
      wrapperExitCode:
        overall === "PASS" ? 0 : vitestExitCode && vitestExitCode > 0 ? vitestExitCode : 2,
    },
  };
  writeArtifact(artifact);
  process.stderr.write(
    `Stedi contract ${overall}; Vitest exit=${vitestExitCode}; sanitized artifact: ${outputPath}\n`,
  );
  process.exitCode = artifact.process.wrapperExitCode as number;
}
