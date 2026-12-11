// Vendor-facing qualification contract for issue #727. Ordinary Vitest and CI skip all network calls.
// See docs/audits/clearinghouse-integration/STEDI_SANDBOX_RUNBOOK_20261025.md.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { read277caStatusDates } from "../acks/ack-dates";
import { build837iClaim } from "../claims/build-837i-claim";
import { CLAIM_INPUT } from "../claims/claim-fixture-input";
import { tokenizeInterchange } from "../eligibility/x12-envelope";
import { InMemoryAttemptStore } from "./attempt-store";
import { compareStediClaimJsonToX12 } from "./stedi-claim-agreement";
import { buildStediClaimJson } from "./stedi-claim-json";
import type { ContractScenarioResult } from "./stedi-contract-qualification";
import {
  classifyVendorSubmission,
  contractRunGates,
  localScenario,
  summarizeQualification,
} from "./stedi-contract-qualification";
import {
  STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER,
  validateStediSingleInstitutionalProbeDates,
  verifyStediSingleInstitutionalProbeForDispatch,
} from "./stedi-single-institutional-probe";
import { StediTransport } from "./stedi-transport";
import { extractX12SubmissionEvidence } from "./submission-evidence";
import type { ClearinghouseContext, ClearinghouseSubmission } from "./types";
import { CH } from "./types";

const gates = contractRunGates(process.env);
const RUN = gates.ready;
const KEY = RUN ? process.env.STEDI_TEST_API_KEY?.trim() : undefined;
const RESULTS_FILE = RUN ? process.env.STEDI_CONTRACT_RESULTS_FILE?.trim() : undefined;
const SINGLE_ARTIFACT_FILE = RUN ? process.env.STEDI_CONTRACT_ARTIFACT_FILE?.trim() : undefined;
const SINGLE_RAW_CLAIM = process.env.STEDI_CONTRACT_SCOPE === "single-institutional-raw";
const REQUIRED_VENDOR_SCENARIOS = SINGLE_RAW_CLAIM
  ? ["raw_x12_claim"]
  : ["raw_x12_claim", "json_837i_claim", "noe_81a"];
const STEDI_ORIGIN = "https://healthcare.us.stedi.com";
const STEDI_PATH = "/2024-04-01/change/medicalnetwork/institutionalclaims/v1";
const STEDI_RAW_X12_ENDPOINT = `${STEDI_ORIGIN}${STEDI_PATH}/raw-x12-submission`;
const PRIVATE_ROOT = `${resolve(homedir(), ".local/share/chartwarden/private")}${sep}`;
const APPROVED_PROBE_SHA256 = "96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e";
const APPROVED_PROBE_RUN_ID = "261212001";
const APPROVED_PROBE_PCN = "CW261212001";
const APPROVED_PROBE_SIZE = 922;
const APPROVED_PROBE_PATH = join(
  resolve(homedir(), ".local/share/chartwarden/private/stedi-20261209-confirmation"),
  "stedi-oregon-hospice-raw-837i-20261212-r1.x12",
);

function pathExistsIncludingSymlinks(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error("protected qualification evidence path could not be checked");
  }
}

function assertFreshPrivateEvidencePath(path: string): void {
  const absolute = resolve(path);
  const parent = dirname(absolute);
  if (!absolute.startsWith(PRIVATE_ROOT))
    throw new Error("single institutional evidence must remain in private storage");
  const parentStat = lstatSync(parent);
  if (
    !parentStat.isDirectory() ||
    (parentStat.mode & 0o077) !== 0 ||
    realpathSync(parent) !== parent
  ) {
    throw new Error("single institutional evidence directory is not privately protected");
  }
  if (pathExistsIncludingSymlinks(absolute))
    throw new Error("single institutional evidence path already exists");
}

/** Exclusive creation is the durable one-send budget; a crash leaves the marker in place. */
function writePrivateFileOnce(path: string, contents: string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, contents, undefined, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const directoryFd = openSync(dirname(path), fsConstants.O_RDONLY);
  try {
    fsyncSync(directoryFd);
  } finally {
    closeSync(directoryFd);
  }
}

function reserveSingleProbeAttempt(input: {
  readonly markerPath: string;
  readonly artifactSha256: string;
  readonly patientControlNumber: string;
  readonly authorizationRef: string;
  readonly attemptedAt: string;
}): void {
  try {
    writePrivateFileOnce(
      input.markerPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          artifactSha256: input.artifactSha256,
          patientControlNumber: input.patientControlNumber,
          payerId: STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId,
          endpoint: STEDI_RAW_X12_ENDPOINT,
          authorizationRef: input.authorizationRef,
          attemptedAt: input.attemptedAt,
          disposition: "POST_MAY_HAVE_BEEN_SENT",
        },
        null,
        2,
      )}\n`,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("single institutional artifact already has a dispatch attempt");
    throw new Error("single institutional dispatch attempt could not be durably recorded");
  }
}

describe("single Stedi probe durable one-send budget", () => {
  it("refuses a repeated invocation in a fresh process after reserving the artifact", () => {
    const directory = mkdtempSync(join(tmpdir(), "stedi-one-shot-test-"));
    try {
      const markerPath = join(directory, "attempt.json");
      writePrivateFileOnce(markerPath, '{"disposition":"POST_MAY_HAVE_BEEN_SENT"}\n');
      expect(lstatSync(markerPath).mode & 0o777).toBe(0o600);

      const retrySource = `
        const { openSync, closeSync } = require("node:fs");
        try { const fd = openSync(${JSON.stringify(markerPath)}, "wx", 0o600); closeSync(fd); process.exit(7); }
        catch (error) { process.exit(error && error.code === "EEXIST" ? 0 : 8); }
      `;
      const retry = spawnSync(process.execPath, ["--eval", retrySource], {
        env: { PATH: process.env.PATH ?? "" },
        encoding: "utf8",
      });
      expect(retry.status).toBe(0);
      expect(retry.stdout).toBe("");
      expect(retry.stderr).toBe("");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

const fixture = (name: string): string =>
  readFileSync(join(__dirname, "__fixtures__", `stedi-${name}.x12`), "utf8");
const RUN_ID = SINGLE_RAW_CLAIM
  ? (process.env.STEDI_CONTRACT_RUN_ID?.trim() ?? "")
  : String(Date.now() % 1_000_000_000).padStart(9, "0");
const withIsa13 = (x12: string, controlNumber: string): string =>
  x12.replace(/^(ISA(?:\*[^*]*){12}\*)[^*]*/, `$1${controlNumber}`);

const CTX: ClearinghouseContext = {
  organizationId: "contract-org-synthetic",
  providerEntityId: "contract-provider-synthetic",
  payerId: SINGLE_RAW_CLAIM ? STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId : "STEDI",
  correlationId: `contract-${RUN_ID}`,
  usage: "test",
  billingNpi: "1234567893",
};

const vendorScenarios: ContractScenarioResult[] = [];
const localScenarios: ContractScenarioResult[] = [];
const sentByScenario = new Map<string, number>();
let currentScenario = "unassigned";
let testResponseEvidence: Record<string, unknown> | undefined;

function submission(
  kind: ClearinghouseSubmission["kind"],
  x12Name: string,
  suffix: string,
): ClearinghouseSubmission {
  if (SINGLE_RAW_CLAIM) {
    if (kind !== "claim" || !SINGLE_ARTIFACT_FILE)
      throw new Error("single institutional probe requires its prepared artifact");
    const artifactPath = resolve(SINGLE_ARTIFACT_FILE);
    if (artifactPath !== APPROVED_PROBE_PATH)
      throw new Error("prepared single institutional artifact path is not the approved file");
    const stat = lstatSync(artifactPath);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0)
      throw new Error("prepared single institutional artifact permissions are too broad");
    const x12 = readFileSync(artifactPath, "utf8");
    const verification = verifyStediSingleInstitutionalProbeForDispatch({
      x12,
      approvedSha256: process.env.STEDI_CONTRACT_APPROVED_ARTIFACT_SHA256?.trim(),
      expectedSha256: APPROVED_PROBE_SHA256,
      expectedByteLength: APPROVED_PROBE_SIZE,
      expectedControlNumber: APPROVED_PROBE_RUN_ID,
      expectedPatientControlNumber: APPROVED_PROBE_PCN,
      expectedPayerId: "06014",
      expectedServiceDate: "20261210",
    });
    if (RUN_ID !== APPROVED_PROBE_RUN_ID || !verification.valid)
      throw new Error(
        `prepared single institutional artifact failed exact digest, structural, identity, or date checks: ${verification.issues.join(",")}`,
      );
    return {
      kind: "claim",
      controlNumber: APPROVED_PROBE_PCN,
      idempotencyKey: `contract-${APPROVED_PROBE_PCN}`,
      payload: { format: "x12", x12 },
    };
  }
  const controlNumber = `${RUN_ID.slice(0, 8)}${suffix}`;
  return {
    kind,
    controlNumber,
    idempotencyKey: `contract-${kind}-${RUN_ID}-${suffix}`,
    payload: {
      format: "x12",
      x12: withIsa13(fixture(x12Name), controlNumber).replace(/CLM\*[^*]*/, `CLM*${controlNumber}`),
    },
  };
}

/** The same mapper and agreement check used by M23 before its Raw X12 dispatch. */
function productionJsonSubmission(): ClearinghouseSubmission & {
  readonly jsonDocument: ReturnType<typeof buildStediClaimJson>;
} {
  const patientControlNumber = `WX${RUN_ID}`;
  const input = {
    ...CLAIM_INPUT,
    envelope: { ...CLAIM_INPUT.envelope, usage: "T" as const },
    claim: { ...CLAIM_INPUT.claim, controlNumber: patientControlNumber },
  };
  const x12 = build837iClaim(input);
  const document = buildStediClaimJson(input);
  const differences = compareStediClaimJsonToX12(document, x12);
  if (differences.length > 0) throw new Error("synthetic JSON/X12 mapper agreement failed");
  return {
    kind: "claim",
    controlNumber: patientControlNumber,
    idempotencyKey: `contract-json-${RUN_ID}`,
    payload: { format: "json", document },
    jsonDocument: document,
  };
}

function recordVendor(
  scenario: string,
  result: Awaited<ReturnType<StediTransport["submitClaim"]>>,
): void {
  const outcome = classifyVendorSubmission(
    scenario,
    result,
    (sentByScenario.get(scenario) ?? 0) > 0,
  );
  vendorScenarios.push(outcome);
}

function safeLiveFetch(): typeof fetch {
  return async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const allowedPath =
      `${STEDI_PATH}/raw-x12-submission` === url.pathname ||
      `${STEDI_PATH}/submission` === url.pathname;
    if (
      url.origin !== STEDI_ORIGIN ||
      !allowedPath ||
      method !== "POST" ||
      init?.redirect !== "error" ||
      !body
    ) {
      throw new Error("Stedi contract network boundary refused an unexpected request");
    }
    if (
      SINGLE_RAW_CLAIM &&
      (url.href !== STEDI_RAW_X12_ENDPOINT ||
        !url.pathname.endsWith("/raw-x12-submission") ||
        [...sentByScenario.values()].reduce((sum, count) => sum + count, 0) >= 1)
    )
      throw new Error("single institutional probe refused an additional transaction");
    if (url.pathname.endsWith("/raw-x12-submission")) {
      const x12 = body.x12;
      if (
        typeof x12 !== "string" ||
        tokenizeInterchange(x12).segments.find((s) => s[0] === "ISA")?.[15] !== "T" ||
        (SINGLE_RAW_CLAIM &&
          (tokenizeInterchange(x12).segments.find((s) => s[0] === "BHT")?.[6] !== "CH" ||
            tokenizeInterchange(x12).segments.filter((s) => s[0] === "CLM").length !== 1))
      ) {
        throw new Error("Stedi contract network boundary refused non-Test X12");
      }
      if (SINGLE_RAW_CLAIM) {
        const authorization = new Headers(init.headers).get("Authorization");
        const approvedDigest = process.env.STEDI_CONTRACT_APPROVED_ARTIFACT_SHA256?.trim();
        if (
          process.env.STEDI_API_KEY !== undefined ||
          process.env.NODE_ENV === "production" ||
          authorization !== KEY ||
          init.keepalive !== false ||
          approvedDigest !== APPROVED_PROBE_SHA256 ||
          RUN_ID !== APPROVED_PROBE_RUN_ID ||
          typeof x12 !== "string" ||
          Buffer.byteLength(x12, "utf8") !== APPROVED_PROBE_SIZE ||
          createHash("sha256").update(x12, "utf8").digest("hex") !== APPROVED_PROBE_SHA256 ||
          readFileSync(SINGLE_ARTIFACT_FILE ?? "", "utf8") !== x12
        ) {
          throw new Error("single institutional probe failed exact credential or artifact checks");
        }

        const independentEvidence = extractX12SubmissionEvidence(x12, APPROVED_PROBE_RUN_ID);
        const claim = independentEvidence.claims[0];
        const isa = tokenizeInterchange(x12).segments.find((segment) => segment[0] === "ISA");
        const dateEvidence = validateStediSingleInstitutionalProbeDates(x12);
        const preDispatch = verifyStediSingleInstitutionalProbeForDispatch({
          x12,
          approvedSha256: approvedDigest,
          expectedSha256: APPROVED_PROBE_SHA256,
          expectedByteLength: APPROVED_PROBE_SIZE,
          expectedControlNumber: APPROVED_PROBE_RUN_ID,
          expectedPatientControlNumber: APPROVED_PROBE_PCN,
          expectedPayerId: "06014",
          expectedServiceDate: "20261210",
        });
        if (
          independentEvidence.transactionSet !== "837I" ||
          independentEvidence.claims.length !== 1 ||
          claim?.pcn !== APPROVED_PROBE_PCN ||
          claim.payerId !== "06014" ||
          claim.serviceFrom !== "20261210" ||
          claim.serviceTo !== "20261210" ||
          isa?.[15] !== "T" ||
          !dateEvidence.valid ||
          !preDispatch.valid
        ) {
          throw new Error(
            "single institutional probe failed independent identity or date evidence checks",
          );
        }

        const artifactDirectory = dirname(APPROVED_PROBE_PATH);
        const markerPath = join(
          artifactDirectory,
          `.stedi-dispatch-attempt-${APPROVED_PROBE_SHA256}.json`,
        );
        const rawResponsePath = join(
          artifactDirectory,
          `.stedi-raw-response-${APPROVED_PROBE_SHA256}.body`,
        );
        if (!RESULTS_FILE || !gates.authorizationRef)
          throw new Error("single institutional probe evidence authorization is missing");
        assertFreshPrivateEvidencePath(RESULTS_FILE);
        assertFreshPrivateEvidencePath(rawResponsePath);
        assertFreshPrivateEvidencePath(markerPath);
        reserveSingleProbeAttempt({
          markerPath,
          artifactSha256: APPROVED_PROBE_SHA256,
          patientControlNumber: APPROVED_PROBE_PCN,
          authorizationRef: gates.authorizationRef,
          attemptedAt: new Date().toISOString(),
        });
      }
    } else if (body.usageIndicator !== "T") {
      throw new Error("Stedi contract network boundary refused non-Test JSON");
    }
    sentByScenario.set(currentScenario, (sentByScenario.get(currentScenario) ?? 0) + 1);
    return fetch(input, init);
  };
}

function localTransport() {
  let requests = 0;
  const transport = new StediTransport({
    apiKey: "local-only-never-sent",
    attempts: new InMemoryAttemptStore(),
    fetch: (async () => {
      requests += 1;
      throw new Error("local contract assertion attempted network access");
    }) as typeof fetch,
  });
  return { transport, requests: () => requests };
}

describe.skipIf(!RUN || SINGLE_RAW_CLAIM)("Stedi Test-mode vendor qualification (#727)", () => {
  it("records raw X12, production JSON 837I and NOE vendor outcomes without false PASS", async () => {
    const attempts = new InMemoryAttemptStore();
    const transport = new StediTransport({ apiKey: KEY ?? "", attempts, fetch: safeLiveFetch() });
    const rawClaim = submission("claim", "claim", "1");
    const jsonClaim = productionJsonSubmission();
    const noe = submission("noe", "NOE_81A", "2");

    for (const [name, x12Submission] of [
      ["raw_x12_claim", rawClaim],
      ["noe_81a", noe],
    ] as const) {
      currentScenario = name;
      const isa =
        x12Submission.payload.format === "x12"
          ? tokenizeInterchange(x12Submission.payload.x12).segments.find((s) => s[0] === "ISA")
          : undefined;
      const segments =
        x12Submission.payload.format === "x12"
          ? tokenizeInterchange(x12Submission.payload.x12).segments
          : [];
      const transaction = segments.find((s) => s[0] === "ST");
      const claim = segments.find((s) => s[0] === "CLM");
      const bht = segments.find((s) => s[0] === "BHT");
      const expectedBht06 = name === "raw_x12_claim" ? "CH" : "RP";
      const localEnvelopeValid =
        isa?.[13]?.trim() === x12Submission.controlNumber &&
        isa?.[15] === "T" &&
        transaction?.[1] === "837" &&
        (name !== "raw_x12_claim" || claim?.[1] === x12Submission.controlNumber) &&
        bht?.[6] === expectedBht06;
      localScenarios.push(
        localScenario(
          `${name}_local_envelope`,
          localEnvelopeValid ? "PASS" : "FAIL",
          "isa13_isa15_st_837_and_bht06",
        ),
      );
      expect(localEnvelopeValid, `${name} local X12 safety validation`).toBe(true);
      const result =
        x12Submission.kind === "claim"
          ? await transport.submitClaim(CTX, x12Submission)
          : await transport.submitNotice(CTX, x12Submission);
      recordVendor(name, result);
    }

    currentScenario = "json_837i_claim";
    const document = jsonClaim.jsonDocument;
    const claimInformation = document.claimInformation;
    const billing = document.billing;
    localScenarios.push(
      localScenario(
        "json_837i_mapping_and_identity",
        document.usageIndicator === "T" &&
          billing?.npi === CTX.billingNpi &&
          claimInformation?.patientControlNumber === jsonClaim.controlNumber &&
          compareStediClaimJsonToX12(
            document,
            build837iClaim({
              ...CLAIM_INPUT,
              envelope: { ...CLAIM_INPUT.envelope, usage: "T" },
              claim: { ...CLAIM_INPUT.claim, controlNumber: jsonClaim.controlNumber },
            }),
          ).length === 0
          ? "PASS"
          : "FAIL",
        "production_mapper_json_x12_agreement_and_test_identity",
      ),
    );
    const jsonResult = await transport.submitClaim(CTX, jsonClaim);
    recordVendor("json_837i_claim", jsonResult);

    // Identical replay and changed-body conflict are local attempt-store behavior. They never prove vendor replay semantics.
    if (jsonResult.ok) {
      const sendsBeforeReplay = sentByScenario.get("json_837i_claim") ?? 0;
      const replay = await transport.submitClaim(CTX, jsonClaim);
      localScenarios.push(
        localScenario(
          "json_local_replay",
          replay.ok &&
            replay.data.replayed &&
            (sentByScenario.get("json_837i_claim") ?? 0) === sendsBeforeReplay
            ? "PASS"
            : "FAIL",
          "same_local_attempt_no_second_request",
        ),
      );
      const changed = {
        ...jsonClaim,
        payload: {
          format: "json" as const,
          document: {
            ...(jsonClaim.payload.format === "json"
              ? (jsonClaim.payload.document as Record<string, unknown>)
              : {}),
            changedSyntheticField: true,
          },
        },
      };
      const changedBody = await transport.submitClaim(CTX, changed);
      localScenarios.push(
        localScenario(
          "json_changed_body_same_key",
          !changedBody.ok && changedBody.degraded.code === CH.IDEMPOTENCY_CONFLICT
            ? "PASS"
            : "FAIL",
          "local_identity_conflict_without_vendor_replay_claim",
        ),
      );
      const reusedControlNumber = await transport.submitClaim(CTX, {
        ...jsonClaim,
        idempotencyKey: `contract-json-reused-${RUN_ID}`,
      });
      localScenarios.push(
        localScenario(
          "control_number_reuse_conflict",
          !reusedControlNumber.ok && reusedControlNumber.degraded.code === CH.IDEMPOTENCY_CONFLICT
            ? "PASS"
            : "FAIL",
          "control_number_reserved_locally",
        ),
      );
    } else {
      localScenarios.push(
        localScenario("json_local_replay", "NOT_RUN", "vendor_submission_did_not_succeed"),
        localScenario("json_changed_body_same_key", "NOT_RUN", "vendor_submission_did_not_succeed"),
        localScenario(
          "control_number_reuse_conflict",
          "NOT_RUN",
          "vendor_submission_did_not_succeed",
        ),
      );
    }

    const local = localTransport();
    const productionJson = {
      ...jsonClaim,
      idempotencyKey: `contract-json-production-${RUN_ID}`,
      payload: {
        format: "json" as const,
        document: {
          ...document,
          usageIndicator: "P",
          claimInformation: { ...claimInformation, patientControlNumber: `WP${RUN_ID}` },
        },
      },
    };
    const prodResult = await local.transport.submitClaim(CTX, productionJson);
    localScenarios.push(
      localScenario(
        "production_json_refused_before_request",
        !prodResult.ok && prodResult.degraded.code === CH.INVALID_REQUEST && local.requests() === 0
          ? "PASS"
          : "FAIL",
        "usage_mismatch_no_network",
        local.requests() > 0,
      ),
    );
    const wrongNpi = await local.transport.submitClaim(
      { ...CTX, billingNpi: "1000000004" },
      { ...jsonClaim, idempotencyKey: `contract-json-npi-${RUN_ID}` },
    );
    localScenarios.push(
      localScenario(
        "provider_identity_mismatch_refused_before_request",
        !wrongNpi.ok && wrongNpi.degraded.code === CH.INVALID_REQUEST && local.requests() === 0
          ? "PASS"
          : "FAIL",
        "billing_npi_mismatch_no_network",
        local.requests() > 0,
      ),
    );
    const malformed = await local.transport.submitClaim(CTX, {
      ...rawClaim,
      idempotencyKey: `contract-malformed-${RUN_ID}`,
      payload: { format: "x12", x12: "ISA*not-a-valid-interchange" },
    });
    localScenarios.push(
      localScenario(
        "malformed_x12_refused_before_request",
        !malformed.ok && malformed.degraded.code === CH.INVALID_REQUEST && local.requests() === 0
          ? "PASS"
          : "FAIL",
        "invalid_x12_no_network",
        local.requests() > 0,
      ),
    );
    const adjustment = await local.transport.submitClaim(CTX, {
      ...jsonClaim,
      idempotencyKey: `contract-adjustment-${RUN_ID}`,
      adjustment: { kind: "replacement", originalControlNumber: jsonClaim.controlNumber },
    });
    const voidAdjustment = await local.transport.submitClaim(CTX, {
      ...jsonClaim,
      idempotencyKey: `contract-void-${RUN_ID}`,
      adjustment: { kind: "void", originalControlNumber: jsonClaim.controlNumber },
    });
    localScenarios.push(
      localScenario(
        "frequency_7_replacement_refused_before_request",
        !adjustment.ok && adjustment.degraded.code === CH.INVALID_REQUEST && local.requests() === 0
          ? "PASS"
          : "FAIL",
        "adjustment_remains_fail_closed_pending_q17_q28",
        local.requests() > 0,
      ),
      localScenario(
        "frequency_8_void_refused_before_request",
        !voidAdjustment.ok &&
          voidAdjustment.degraded.code === CH.INVALID_REQUEST &&
          local.requests() === 0
          ? "PASS"
          : "FAIL",
        "adjustment_remains_fail_closed_pending_q17_q28",
        local.requests() > 0,
      ),
    );
    const notrControlNumber = `${RUN_ID.slice(0, 8)}3`;
    const notrTransport = new StediTransport({
      apiKey: "local-only-never-sent",
      attempts: new InMemoryAttemptStore(),
      fetch: (async () =>
        Response.json({ claimReference: { correlationId: "local-notr-receipt" } })) as typeof fetch,
    });
    const notr = await notrTransport.submitNotice(CTX, {
      kind: "notr",
      controlNumber: notrControlNumber,
      idempotencyKey: `contract-local-notr-${RUN_ID}`,
      payload: {
        format: "x12",
        x12: withIsa13(fixture("NOTR_81B"), notrControlNumber),
      },
    });
    const notrBht06 = tokenizeInterchange(
      withIsa13(fixture("NOTR_81B"), notrControlNumber),
    ).segments.find((s) => s[0] === "BHT")?.[6];
    localScenarios.push(
      localScenario(
        "notr_81b_local_transport_shape",
        notr.ok && notrBht06 === "RP" ? "PASS" : "FAIL",
        "fake_http_bht06_rp_vendor_behavior_not_verified",
      ),
    );

    const all = [...localScenarios, ...vendorScenarios];
    const summary = summarizeQualification(all, REQUIRED_VENDOR_SCENARIOS, true);
    const artifact = {
      schemaVersion: 1,
      runId: RUN_ID,
      executedAt: new Date().toISOString(),
      authorizationRef: gates.authorizationRef,
      vendorConfirmationRef: gates.vendorConfirmationRef,
      overallQualification: summary.overall,
      process: {
        runner: "vitest",
        exitCode: null,
        note: "final exit code is written by the wrapper after Vitest exits",
      },
      localAssertions: localScenarios,
      vendorObservations: vendorScenarios,
      requiredVendorScenarios: REQUIRED_VENDOR_SCENARIOS,
      responseRetrieval: { initial277ca: "NOT_RUN", payer277ca: "NOT_RUN", era835: "NOT_RUN" },
      liveSendingEnabled: false,
    };
    if (!RESULTS_FILE) throw new Error("result artifact path missing despite execution gates");
    writeFileSync(RESULTS_FILE, `${JSON.stringify(artifact, null, 2)}\n`, { mode: 0o600 });
    expect(summary.overall, `vendor qualification outcome: ${summary.overall}`).toBe("PASS");
  });
});

describe.skipIf(!RUN || !SINGLE_RAW_CLAIM)(
  "single institutional Raw X12 vendor probe (#727)",
  () => {
    it("allows exactly one synthetic 837I and records only its vendor outcome", async () => {
      const rawClaim = submission("claim", "claim", "1");
      const x12 = rawClaim.payload.format === "x12" ? rawClaim.payload.x12 : "";
      const segments = tokenizeInterchange(x12).segments;
      const localValid =
        segments.find((s) => s[0] === "ISA")?.[15] === "T" &&
        segments.find((s) => s[0] === "ST")?.[3] === "005010X223A2" &&
        segments.find((s) => s[0] === "CLM")?.[1] === rawClaim.controlNumber &&
        segments.find((s) => s[0] === "BHT")?.[6] === "CH" &&
        segments.find((s) => s[0] === "NM1" && s[1] === "PR")?.[9] ===
          STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId;
      localScenarios.push(
        localScenario("raw_x12_claim_local_envelope", localValid ? "PASS" : "FAIL"),
      );
      expect(localValid).toBe(true);
      currentScenario = "raw_x12_claim";
      const artifactDirectory = dirname(APPROVED_PROBE_PATH);
      const responsePath = join(
        artifactDirectory,
        `.stedi-raw-response-${APPROVED_PROBE_SHA256}.body`,
      );
      const transport = new StediTransport({
        apiKey: KEY ?? "",
        attempts: new InMemoryAttemptStore(),
        fetch: safeLiveFetch(),
        onTestClaimResponse: async (response) => {
          assertFreshPrivateEvidencePath(responsePath);
          writePrivateFileOnce(responsePath, response.rawBody);
          const responseDigest = createHash("sha256")
            .update(response.rawBody, "utf8")
            .digest("hex");
          let parsed: Record<string, unknown> | null = null;
          try {
            const candidate: unknown = JSON.parse(response.rawBody);
            if (candidate !== null && typeof candidate === "object" && !Array.isArray(candidate))
              parsed = candidate as Record<string, unknown>;
          } catch {
            parsed = null;
          }
          const reference =
            parsed?.claimReference !== null && typeof parsed?.claimReference === "object"
              ? (parsed.claimReference as Record<string, unknown>)
              : null;
          const responseX12 = typeof parsed?.x12 === "string" ? parsed.x12 : undefined;
          let acknowledgmentRows: ReturnType<typeof read277caStatusDates> = [];
          if (responseX12) {
            try {
              acknowledgmentRows = read277caStatusDates(responseX12);
            } catch {
              acknowledgmentRows = [];
            }
          }
          const stringField = (value: unknown): string | undefined =>
            typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : undefined;
          const errors = Array.isArray(parsed?.errors) ? parsed.errors : [];
          const errorCodes = [
            parsed?.code,
            ...errors.map((entry) =>
              entry !== null && typeof entry === "object"
                ? (entry as Record<string, unknown>).code
                : undefined,
            ),
          ]
            .filter(
              (value): value is string =>
                typeof value === "string" && /^[A-Za-z0-9_.-]{1,24}$/.test(value),
            )
            .slice(0, 5);
          testResponseEvidence = {
            httpStatus: response.httpStatus,
            responseSha256: responseDigest,
            rawResponseFile: responsePath,
            initialAckState: response.initialAckState,
            ...(response.vendorSubmissionId === null
              ? {}
              : { stediClaimIdentifier: response.vendorSubmissionId }),
            ...(stringField(reference?.patientControlNumber) === undefined
              ? {}
              : { returnedPatientControlNumber: stringField(reference?.patientControlNumber) }),
            ...(stringField(reference?.payerId) === undefined
              ? {}
              : { returnedPayerId: stringField(reference?.payerId) }),
            errorCodes,
            synchronous277ca: {
              present: responseX12 !== undefined,
              claimCount: acknowledgmentRows.length,
              ...(acknowledgmentRows.length === 1
                ? {
                    claimControlNumber: acknowledgmentRows[0]?.claimControlNumber,
                    statusCategoryCode: acknowledgmentRows[0]?.statusCategoryCode,
                    statusEffectiveDate: acknowledgmentRows[0]?.statusEffectiveDate,
                    correlatedToApprovedClaim:
                      acknowledgmentRows[0]?.claimControlNumber === APPROVED_PROBE_PCN,
                  }
                : {}),
            },
          };
        },
      });
      recordVendor("raw_x12_claim", await transport.submitClaim(CTX, rawClaim));
      const requests = sentByScenario.get("raw_x12_claim") ?? 0;
      localScenarios.push(
        localScenario("exactly_one_outbound_request", requests === 1 ? "PASS" : "FAIL"),
      );
      const summary = summarizeQualification(
        [...localScenarios, ...vendorScenarios],
        REQUIRED_VENDOR_SCENARIOS,
        true,
      );
      if (!RESULTS_FILE) throw new Error("result artifact path missing despite execution gates");
      writeFileSync(
        RESULTS_FILE,
        `${JSON.stringify(
          {
            schemaVersion: 1,
            runId: RUN_ID,
            executedAt: new Date().toISOString(),
            authorizationRef: gates.authorizationRef,
            vendorConfirmationRef: gates.vendorConfirmationRef,
            scope: "single-institutional-raw",
            preparedArtifactSha256: createHash("sha256").update(x12, "utf8").digest("hex"),
            patientControlNumber: rawClaim.controlNumber,
            payerId: STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId,
            overallQualification: summary.overall,
            process: { runner: "vitest", exitCode: null },
            localAssertions: localScenarios,
            vendorObservations: vendorScenarios,
            ...(testResponseEvidence === undefined
              ? {}
              : { responseEvidence: testResponseEvidence }),
            requiredVendorScenarios: REQUIRED_VENDOR_SCENARIOS,
            responseRetrieval: {
              initial277ca: "NOT_RUN",
              payer277ca: "NOT_RUN",
              era835: "NOT_RUN",
            },
            liveSendingEnabled: false,
          },
          null,
          2,
        )}\n`,
        { flag: "wx", mode: 0o600 },
      );
      expect(summary.overall).toBe("PASS");
    });
  },
);

describe("Stedi contract safety gating", () => {
  it("does not run the vendor suite unless every human and environment prerequisite is present", () => {
    expect(RUN).toBe(gates.ready);
    if (!RUN) expect(gates.reasonCodes.length).toBeGreaterThan(0);
  });
});
