#!/usr/bin/env bun
import { createHash, randomInt } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER,
  STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE,
  buildStediSingleInstitutionalProbe,
} from "../packages/x12-837-client/src/clearinghouse/stedi-single-institutional-probe";

const artifactPath = process.env.STEDI_CONTRACT_ARTIFACT_FILE?.trim() ?? "";
const privateRoot = `${resolve(homedir(), ".local/share/chartwarden/private")}${sep}`;
const runId =
  process.env.STEDI_CONTRACT_RUN_ID?.trim() ?? String(randomInt(0, 1_000_000_000)).padStart(9, "0");

if (!isAbsolute(artifactPath) || !resolve(artifactPath).startsWith(privateRoot)) {
  throw new Error("STEDI_CONTRACT_ARTIFACT_FILE must be an absolute path under private storage");
}
if (!/^\d{9}$/.test(runId)) throw new Error("STEDI_CONTRACT_RUN_ID must be nine digits");
const privateDirectory = dirname(resolve(artifactPath));
const directory = lstatSync(privateDirectory);
if (!directory.isDirectory() || (directory.mode & 0o077) !== 0) {
  throw new Error("single institutional probe private directory permissions are too broad");
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = readFileSync(
  join(
    repoRoot,
    "packages/x12-837-client/src/clearinghouse/__fixtures__/stedi-single-institutional-probe.x12",
  ),
  "utf8",
);
const createdAt = new Date();
const artifact = buildStediSingleInstitutionalProbe(fixture, runId, createdAt);
writeFileSync(resolve(artifactPath), artifact.x12, { flag: "wx", mode: 0o600 });
const written = lstatSync(resolve(artifactPath));
if (!written.isFile() || (written.mode & 0o777) !== 0o600) {
  throw new Error("single institutional probe artifact was not created as a private regular file");
}
process.stdout.write(
  `${JSON.stringify({
    preparedLocally: true,
    liveSendingEnabled: false,
    runId,
    patientControlNumber: artifact.patientControlNumber,
    serviceDate: STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE,
    transactionCreatedAt: artifact.transactionCreatedAt,
    transactionTimezone: "UTC",
    statementPeriod: {
      from: STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE,
      through: STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE,
    },
    payerName: STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.name,
    primaryPayerId: STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId,
    stediPayerId: STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.stediPayerId,
    endpoint:
      "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission",
    testUsageIndicator: "ISA15=T",
    artifactSha256: createHash("sha256").update(artifact.x12, "utf8").digest("hex"),
    artifactFile: resolve(artifactPath),
  })}\n`,
);
