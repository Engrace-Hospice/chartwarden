import { describe, expect, it } from "vitest";
import {
  StediReadOnlyGetBudget,
  isStediKnownAckRecoveryGetAllowed,
  isStediKnownAckRecoveryRequestAllowed,
  isStediReconciliationGetAllowed,
} from "./stedi-readonly-get-budget";
import { buildStediOriginal837SearchUrl } from "./stedi-test-original-837-discovery";
import type { StediArtifactAccountBinding } from "./stedi-test-temporary-document";

const scope = {
  pcn: "CW261212001",
  acknowledgmentTransactionId: "ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9",
  acknowledgmentExecutionId: "1613f670-8414-4db3-aec9-e30c2984cba6",
  originalExecutionId: null,
  from: "2026-12-11T23:34:39.759Z",
  to: "2026-12-12T01:39:39.759Z",
  authorizedPageToken: null,
};

describe("bounded read-only Stedi GET attempts", () => {
  it("reserves at most seven attempts and never restores an attempt after failure", () => {
    const budget = new StediReadOnlyGetBudget(7);
    expect(Array.from({ length: 7 }, () => budget.reserve())).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(budget.attempts).toBe(7);
    expect(() => budget.reserve()).toThrow("read-only GET request budget exhausted");
    expect(budget.attempts).toBe(7);
  });

  it("consumes a reserved GET when its intercepted transport fails", async () => {
    const budget = new StediReadOnlyGetBudget(2);
    const failedGet = async () => {
      budget.reserve();
      throw new Error("synthetic transport failure");
    };

    await expect(failedGet()).rejects.toThrow("synthetic transport failure");
    expect(budget.attempts).toBe(1);
    budget.reserve();
    expect(budget.attempts).toBe(2);
    expect(() => budget.reserve()).toThrow("read-only GET request budget exhausted");
  });

  it("does not let concurrent reservations exceed the two-GET campaign cap", async () => {
    const budget = new StediReadOnlyGetBudget(2);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, async () => budget.reserve()),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(6);
    expect(budget.attempts).toBe(2);
  });

  it("rejects invalid limits", () => {
    expect(() => new StediReadOnlyGetBudget(0)).toThrow(RangeError);
    expect(() => new StediReadOnlyGetBudget(1.5)).toThrow(RangeError);
  });

  it("caps the prepared known-277 recovery at its exact input and storage requests", () => {
    const budget = new StediReadOnlyGetBudget(2);
    const input = new URL(
      `https://core.us.stedi.com/2023-08-01/executions/${scope.acknowledgmentExecutionId}/input`,
    );
    const download = new URL(
      "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/ack?X-Amz-Signature=synthetic",
    );
    const binding = {
      mode: "test",
      credentialReference: "chartwarden-stedi-api-key",
      fileExecutionId: scope.acknowledgmentExecutionId,
    } as const;
    expect(isStediReconciliationGetAllowed({ ...scope, kind: "input_277", url: input })).toBe(true);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "download_277",
        url: download,
        artifactAccountBinding: binding,
      }),
    ).toBe(true);
    expect(isStediKnownAckRecoveryGetAllowed("input_277")).toBe(true);
    expect(isStediKnownAckRecoveryGetAllowed("download_277")).toBe(true);
    expect(isStediKnownAckRecoveryGetAllowed("report_277")).toBe(false);
    expect(isStediKnownAckRecoveryGetAllowed("list_837_clm01")).toBe(false);
    expect(isStediKnownAckRecoveryGetAllowed("input_837")).toBe(false);
    budget.reserve();
    budget.reserve();
    expect(() => budget.reserve()).toThrow("read-only GET request budget exhausted");
    expect(budget.attempts).toBe(2);
  });

  it("allows only the exact structured 277CA report route", () => {
    const route = `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/reports/v2/${scope.acknowledgmentTransactionId}/277`;
    expect(
      isStediReconciliationGetAllowed({ ...scope, kind: "report_277", url: new URL(route) }),
    ).toBe(true);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "report_277",
        url: new URL(`${route}?extra=true`),
      }),
    ).toBe(false);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "report_277",
        url: new URL(route.replace("healthcare.us.stedi.com", "example.invalid")),
      }),
    ).toBe(false);
  });

  it("allows only identified execution-input routes and approved temporary documents", () => {
    const acknowledgmentInput = `https://core.us.stedi.com/2023-08-01/executions/${scope.acknowledgmentExecutionId}/input`;
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "input_277",
        url: new URL(acknowledgmentInput),
      }),
    ).toBe(true);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "input_837",
        url: new URL(acknowledgmentInput),
      }),
    ).toBe(false);
    const document =
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/abc123?signature=synthetic";
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "download_277",
        url: new URL(document),
      }),
    ).toBe(true);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "download_277",
        url: new URL(document.replace("stedi-default-core-artifacts", "other-bucket")),
      }),
    ).toBe(false);

    const accountDocument =
      "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/abc123?X-Amz-Signature=synthetic";
    const accountBinding = {
      mode: "test",
      credentialReference: "chartwarden-stedi-api-key",
      fileExecutionId: scope.acknowledgmentExecutionId,
    } as const;
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "download_277",
        url: new URL(accountDocument),
      }),
    ).toBe(false);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "download_277",
        url: new URL(accountDocument),
        artifactAccountBinding: accountBinding,
      }),
    ).toBe(true);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "download_277",
        url: new URL(accountDocument),
        artifactAccountBinding: {
          ...accountBinding,
          fileExecutionId: "33333333-3333-4333-8333-333333333333",
        },
      }),
    ).toBe(false);
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "download_837",
        url: new URL(accountDocument),
        originalExecutionId: "33333333-3333-4333-8333-333333333333",
        artifactAccountBinding: accountBinding,
      }),
    ).toBe(false);
  });

  it("allows only the bounded Test-mode original 837 searches", () => {
    const first = buildStediOriginal837SearchUrl({
      claimControlNumber: scope.pcn,
      from: scope.from,
      to: scope.to,
      elementId: "102",
    });
    expect(isStediReconciliationGetAllowed({ ...scope, kind: "list_837_clm01", url: first })).toBe(
      true,
    );
    const wrongPath = new URL(first);
    wrongPath.pathname = "/transactions";
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "list_837_clm01",
        url: wrongPath,
      }),
    ).toBe(false);
    const anyElement = buildStediOriginal837SearchUrl({
      claimControlNumber: scope.pcn,
      from: scope.from,
      to: scope.to,
    });
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "list_837_any_pcn_element",
        url: anyElement,
      }),
    ).toBe(true);
    anyElement.searchParams.set("pageToken", "unapproved");
    expect(
      isStediReconciliationGetAllowed({
        ...scope,
        kind: "list_837_any_pcn_element",
        url: anyElement,
      }),
    ).toBe(false);
  });

  it("permits only the exact F2B-R1 GET and account-bound download", () => {
    const accountBinding = {
      mode: "test",
      credentialReference: "chartwarden-stedi-api-key",
      fileExecutionId: scope.acknowledgmentExecutionId,
    } as const;
    const input = new URL(
      `https://core.us.stedi.com/2023-08-01/executions/${scope.acknowledgmentExecutionId}/input`,
    );
    const download = new URL(
      "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/opaque-key?X-Amz-Signature=synthetic",
    );

    expect(
      isStediKnownAckRecoveryRequestAllowed({ method: "GET", kind: "input_277", url: input }),
    ).toBe(true);
    expect(
      isStediKnownAckRecoveryRequestAllowed({
        method: "GET",
        kind: "download_277",
        url: download,
        artifactAccountBinding: accountBinding,
      }),
    ).toBe(true);
  });

  it("refuses POST, report, discovery, and outbound-input operations in F2B-R1", () => {
    const input = new URL(
      `https://core.us.stedi.com/2023-08-01/executions/${scope.acknowledgmentExecutionId}/input`,
    );
    for (const request of [
      { method: "POST", kind: "input_277" as const, url: input },
      { method: "GET", kind: "report_277" as const, url: input },
      { method: "GET", kind: "list_837_clm01" as const, url: input },
      { method: "GET", kind: "input_837" as const, url: input },
    ])
      expect(isStediKnownAckRecoveryRequestAllowed(request)).toBe(false);
  });

  it("refuses an unauthorized acknowledgment execution ID", () => {
    const wrongExecution = new URL(
      "https://core.us.stedi.com/2023-08-01/executions/33333333-3333-4333-8333-333333333333/input",
    );
    expect(
      isStediKnownAckRecoveryRequestAllowed({
        method: "GET",
        kind: "input_277",
        url: wrongExecution,
      }),
    ).toBe(false);
  });

  it("refuses mismatched account or credential binding", () => {
    const download = new URL(
      "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/opaque-key?X-Amz-Signature=synthetic",
    );
    for (const artifactAccountBinding of [
      {
        mode: "production",
        credentialReference: "chartwarden-stedi-api-key",
        fileExecutionId: scope.acknowledgmentExecutionId,
      },
      {
        mode: "test",
        credentialReference: "wardenx-stedi-api",
        fileExecutionId: scope.acknowledgmentExecutionId,
      },
      {
        mode: "test",
        credentialReference: "chartwarden-stedi-api-key",
        fileExecutionId: "33333333-3333-4333-8333-333333333333",
      },
    ] as const)
      expect(
        isStediKnownAckRecoveryRequestAllowed({
          method: "GET",
          kind: "download_277",
          url: download,
          artifactAccountBinding: artifactAccountBinding as unknown as StediArtifactAccountBinding,
        }),
      ).toBe(false);
  });

  it("refuses generic or unapproved storage hosts before the download request", () => {
    const binding = {
      mode: "test",
      credentialReference: "chartwarden-stedi-api-key",
      fileExecutionId: scope.acknowledgmentExecutionId,
    } as const;
    for (const hostname of [
      "stedi-default-core-artifacts.s3.us-east-1.amazonaws.com",
      "stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com.attacker.test",
      "stedi-default-core-artifacts-999999999999.s3.us-east-1.amazonaws.com",
    ]) {
      const url = new URL(`https://${hostname}/write/input/opaque-key?X-Amz-Signature=synthetic`);
      expect(
        isStediKnownAckRecoveryRequestAllowed({
          method: "GET",
          kind: "download_277",
          url,
          artifactAccountBinding: binding,
        }),
      ).toBe(false);
    }
  });
});
