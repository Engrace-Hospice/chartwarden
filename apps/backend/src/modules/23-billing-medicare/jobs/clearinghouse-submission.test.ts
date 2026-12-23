import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { tenantClaimMdAccountReference } from "../claimmd-evidence/store";
import {
  ClearinghouseTransportError,
  OFFLINE_CLEARINGHOUSE_AUTHORITY_STALE,
  authorizeOfflineClearinghouseTransaction,
  transportUpload,
} from "./clearinghouse-submission";

const x12 = readFileSync(
  new URL(
    "../../../../../../packages/x12-837-client/src/clearinghouse/__fixtures__/stedi-claim.x12",
    import.meta.url,
  ),
  "utf8",
);
const noticeX12 = (kind: "noe" | "notr" | "transfer_notice") =>
  readFileSync(
    new URL(
      `../../../../../../packages/x12-837-client/src/clearinghouse/__fixtures__/stedi-${kind === "noe" ? "NOE_81A" : kind === "notr" ? "NOTR_81B" : "TRANSFER_81C"}.x12`,
      import.meta.url,
    ),
    "utf8",
  )
    .replace(/(ISA(?:\*[^*]*){7}\*)[^*]*/, `$1${"CLAIMMD".padEnd(15, " ")}`)
    .replace(/(GS\*HC\*[^*]+\*)[^*]*/, "$1CLAIMMD");
const context = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  providerEntityId: "00000000-0000-4000-8000-000000000002",
  payerId: "payer-context-is-not-used-as-evidence",
  correlationId: "correlation-synthetic",
  usage: "test" as const,
  billingNpi: "1234567893",
  claimMdRouteFingerprint: "a".repeat(64),
};

function makeTransport(
  order: string[],
  reserve: (input: unknown) => Promise<string> = async () => "evidence-synthetic",
  ctx = context,
) {
  return {
    binding: {
      vendor: "claimmd",
      transport: {
        submitClaim: vi.fn(async () => {
          order.push("upload");
          return {
            ok: true as const,
            data: {
              clearinghouseSubmissionId: "claim-synthetic",
              idempotencyKey: "k",
              controlNumber: "WXHOSP0001",
              receivedAt: new Date().toISOString(),
              replayed: false,
            },
          };
        }),
        submitNotice: vi.fn(),
      },
    },
    contexts: { contextFor: async () => ctx, providerEntitiesFor: async () => [] },
    claimMdEvidence: {
      accountReference: "acct-synthetic",
      usage: "test" as const,
      reserve: async (input: unknown) => {
        order.push("reserve");
        return reserve(input);
      },
      observe: async () => {
        order.push("observe");
      },
    },
  } as never;
}

describe("M23 Claim.MD evidence boundary", () => {
  const request = {
    organizationId: context.organizationId,
    providerEntityId: context.providerEntityId,
    kind: "claim_837i" as const,
    x12,
    controlNumber: "WXHOSP0001",
    claimId: "00000000-0000-4000-8000-000000000003",
    submissionId: "00000000-0000-4000-8000-000000000004",
    attemptIndex: 0,
    expectedRouteFingerprint: context.claimMdRouteFingerprint,
  };

  it("commits evidence before upload and appends the receipt afterward", async () => {
    const order: string[] = [];
    const result = await transportUpload(makeTransport(order))(request);
    expect(result.accepted).toBe(true);
    expect(order).toEqual(["reserve", "upload", "observe"]);
  });

  it("reads back the exact protected 837I before the isolated adapter dispatch", async () => {
    const order: string[] = [];
    const submissionId = "00000000-0000-4000-8000-000000000004";
    const claimId = "00000000-0000-4000-8000-000000000003";
    const routeFingerprint = "a".repeat(64);
    const reserve = vi.fn(async (input: { outboundX12: string; payloadSha256: string }) => {
      expect(input.outboundX12).toBe(x12);
      expect(input.payloadSha256).toMatch(/^[a-f0-9]{64}$/);
      order.push("protected-artifact-reserved");
      return "offline-evidence";
    });
    const readOutboundX12 = vi.fn(async () => {
      order.push("protected-artifact-read-back");
      return x12;
    });
    const submitClaim = vi.fn(async () => {
      order.push("adapter-upload");
      return {
        ok: true as const,
        data: {
          clearinghouseSubmissionId: "OFFLINE-837I-1",
          idempotencyKey: "offline-claim-key",
          controlNumber: "WXHOSP0001",
          receivedAt: new Date().toISOString(),
          replayed: false,
        },
      };
    });
    const allowed = vi.fn(async () => true);
    const transport = {
      binding: {
        vendor: "claimmd",
        account: "tenant",
        accountReference: "offline-credential-ref",
        transport: { submitClaim, submitNotice: vi.fn() },
      },
      offlineExecution: {
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        accountReference: `tenant:${context.organizationId}`,
        credentialReference: "offline-credential-ref",
        runtimeProject: "chartwarden-bil-uat1d-test",
        allowsTransaction: allowed,
      },
      contexts: {
        contextFor: async () => ({ ...context, claimMdRouteFingerprint: routeFingerprint }),
        providerEntitiesFor: async () => [],
      },
      tenantClaimMdEvidence: {
        submission: () => ({
          accountReference: `tenant:${context.organizationId}`,
          usage: "test" as const,
          reserve,
          readOutboundX12,
          observe: async () => order.push("receipt-observed"),
        }),
        notice: () => ({}) as never,
      },
    };
    await expect(
      transportUpload(transport as never)({
        ...request,
        submissionId,
        claimId,
        expectedRouteFingerprint: routeFingerprint,
        reviewedSourceFingerprint: "b".repeat(64),
      }),
    ).resolves.toMatchObject({ accepted: true });
    expect(order).toEqual([
      "protected-artifact-reserved",
      "protected-artifact-read-back",
      "adapter-upload",
      "receipt-observed",
    ]);
    expect(allowed).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: "837i",
        claimId,
        submissionId,
        routeFingerprint,
        payloadSha256: expect.any(String),
        claimControlNumber: "WXHOSP0001",
      }),
    );
    expect(submitClaim).toHaveBeenCalledTimes(1);
  });

  it("refuses an offline upload when the route fingerprint changes at the final dispatch fence", async () => {
    const order: string[] = [];
    const submitClaim = vi.fn(async () => {
      order.push("upload");
      return {
        ok: true as const,
        data: {
          clearinghouseSubmissionId: "synthetic-unexpected-upload",
          idempotencyKey: "synthetic-key",
          controlNumber: "WXHOSP0001",
          receivedAt: new Date().toISOString(),
          replayed: false,
        },
      };
    });
    let contextReads = 0;
    const evidence = {
      accountReference: `tenant:${context.organizationId}`,
      usage: "test" as const,
      reserve: async () => {
        order.push("protected-artifact-reserved");
        return "synthetic-evidence-id";
      },
      readOutboundX12: async () => x12,
      observe: async () => {},
    };
    const route = "b".repeat(64);
    const transport = {
      binding: {
        vendor: "claimmd",
        account: "tenant",
        accountReference: "credential-reference-synthetic",
        transport: { submitClaim, submitNotice: vi.fn() },
      },
      contexts: {
        contextFor: async () => {
          contextReads += 1;
          return {
            ...context,
            claimMdRouteFingerprint: contextReads === 1 ? route : "c".repeat(64),
          };
        },
        providerEntitiesFor: async () => [],
      },
      offlineExecution: {
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        accountReference: `tenant:${context.organizationId}`,
        credentialReference: "credential-reference-synthetic",
        runtimeProject: "chartwarden-bil-uat1d-test",
        allowsTransaction: async () => true,
      },
      tenantClaimMdEvidence: {
        submission: () => evidence,
        notice: () => ({}) as never,
      },
    };

    await expect(
      transportUpload(transport as never)({
        ...request,
        expectedRouteFingerprint: route,
        reviewedSourceFingerprint: "d".repeat(64),
      }),
    ).rejects.toMatchObject({
      code: OFFLINE_CLEARINGHOUSE_AUTHORITY_STALE,
      ambiguous: false,
    });

    expect(contextReads).toBe(2);
    expect(order).toEqual(["protected-artifact-reserved"]);
    expect(submitClaim).not.toHaveBeenCalled();
  });

  it("fails closed before upload when evidence reservation fails", async () => {
    const order: string[] = [];
    const upload = transportUpload(
      makeTransport(order, async (_input: unknown) => {
        throw new Error("storage unavailable");
      }),
    );
    await expect(upload(request)).rejects.toThrow(/Claim\.MD|claim/i);
    expect(order).toEqual(["reserve"]);
  });

  it("a tenant's own Claim.MD account records evidence under its own org and account reference, never the platform's", async () => {
    const order: string[] = [];
    const platform = makeTransport(order) as unknown as Record<string, unknown>;
    const reserved: unknown[] = [];
    const observed: unknown[] = [];
    const asked: unknown[] = [];
    const tenant = {
      ...platform,
      binding: { ...(platform.binding as object), account: "tenant" },
      tenantClaimMdEvidence: {
        submission: (organizationId: string, usage: string) => {
          asked.push({ organizationId, usage });
          return {
            accountReference: `tenant:${organizationId}`,
            usage,
            reserve: async (input: unknown) => {
              order.push("tenant-reserve");
              reserved.push(input);
              return "tenant-evidence";
            },
            observe: async (input: unknown) => {
              order.push("tenant-observe");
              observed.push(input);
            },
          };
        },
        notice: () => ({}) as never,
      },
    };
    await expect(transportUpload(tenant as never)(request)).resolves.toMatchObject({
      accepted: true,
    });
    expect(order).toEqual(["tenant-reserve", "upload", "tenant-observe"]);
    expect(asked).toEqual([{ organizationId: context.organizationId, usage: "test" }]);
    expect(reserved[0]).toMatchObject({
      organizationId: context.organizationId,
      accountReference: `tenant:${context.organizationId}`,
    });
    expect(observed[0]).toMatchObject({
      evidenceId: "tenant-evidence",
      organizationId: context.organizationId,
      accountReference: `tenant:${context.organizationId}`,
    });
  });

  it("a tenant's account reference passes the evidence tables' CHECK and is never a platform reference", () => {
    const ref = tenantClaimMdAccountReference("0A1B2C3D-0000-4000-8000-000000000001");
    // the same pattern as migration 1352's account_reference CHECK
    expect(ref).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    expect(ref).toBe("tenant:0a1b2c3d-0000-4000-8000-000000000001");
  });

  it("a tenant's own Claim.MD account with no tenant evidence store fails closed and never borrows the platform's", async () => {
    const order: string[] = [];
    const platform = makeTransport(order) as unknown as Record<string, unknown>;
    const tenant = { ...platform, binding: { ...(platform.binding as object), account: "tenant" } };
    await expect(transportUpload(tenant as never)(request)).rejects.toThrow(/evidence/);
    expect(order).toEqual([]);
  });

  it("holds an already queued attempt when the configured payer route changes", async () => {
    const order: string[] = [];
    const transport = makeTransport(order, undefined, {
      ...context,
      claimMdRouteFingerprint: "b".repeat(64),
    });
    await expect(transportUpload(transport)(request)).rejects.toThrow(
      /route changed after submission was authorized/,
    );
    expect(order).toEqual([]);
  });

  it("preserves known pre-send refusal versus ambiguous transport outcome without vendor text", async () => {
    const known = makeTransport([]) as {
      binding: { transport: { submitClaim: () => Promise<unknown> } };
    };
    known.binding.transport.submitClaim = async () => ({
      ok: false,
      degraded: { code: "CH_UNAVAILABLE", reason: "synthetic refused" },
    });
    await expect(transportUpload(known as never)(request)).rejects.toMatchObject({
      name: "ClearinghouseTransportError",
      code: "CH_UNAVAILABLE",
      ambiguous: false,
    });

    const uncertain = makeTransport([]) as {
      binding: { transport: { submitClaim: () => Promise<unknown> } };
    };
    uncertain.binding.transport.submitClaim = async () => ({
      ok: false,
      degraded: { code: "CH_UNAVAILABLE", reason: "synthetic timeout", ambiguous: true },
    });
    await expect(transportUpload(uncertain as never)(request)).rejects.toMatchObject({
      name: "ClearinghouseTransportError",
      code: "CH_UNAVAILABLE",
      ambiguous: true,
    });
    expect(new ClearinghouseTransportError("claim", "CH_UNAVAILABLE").message).not.toContain(
      "SYNTHETIC",
    );
  });

  it("refuses unverified Claim.MD notice transactions even when the rollout flag is enabled", async () => {
    for (const kind of ["noe", "notr", "transfer_notice"] as const) {
      const order: string[] = [];
      const submitNotice = vi.fn(async () => {
        order.push("upload");
        return {
          ok: true as const,
          data: {
            clearinghouseSubmissionId: "file-synthetic",
            idempotencyKey: "notice-key",
            controlNumber: "NOTICE-REF",
            receivedAt: new Date().toISOString(),
            replayed: false,
            vendorIdentifiers: [{ field: "fileid", value: "file-synthetic" }],
          },
        };
      });
      const base = {
        binding: { vendor: "claimmd", transport: { submitClaim: vi.fn(), submitNotice } },
        contexts: {
          contextFor: async () => ({ ...context, payerId: "STEDI" }),
          providerEntitiesFor: async () => [],
        },
        claimMdNoticeEvidence: {
          accountReference: "acct-synthetic",
          usage: "test" as const,
          reserve: async (v: unknown) => {
            order.push("reserve");
            expect(v).toMatchObject({
              noticeKind: kind,
              noticeId: "00000000-0000-4000-8000-000000000005",
              submissionId: "00000000-0000-4000-8000-000000000006",
            });
            return "notice-evidence";
          },
          observe: async () => {
            order.push("observe");
          },
        },
      };
      const notice = {
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        kind,
        x12: noticeX12(kind),
        controlNumber: kind === "notr" ? "WXNOTR0001" : "WXNOE0001",
        noticeId: "00000000-0000-4000-8000-000000000005",
        submissionId: "00000000-0000-4000-8000-000000000006",
        attemptIndex: 0,
      };
      await expect(transportUpload(base as never)({ ...notice })).rejects.toMatchObject({
        code: "CH_NOT_WIRED",
        ambiguous: false,
      });
      expect(submitNotice).not.toHaveBeenCalled();
      const enabled = transportUpload({ ...base, claimMdNoticeUploadsEnabled: true } as never);
      await expect(enabled(notice)).rejects.toMatchObject({
        code: "CH_NOT_WIRED",
        ambiguous: false,
      });
      expect(submitNotice).not.toHaveBeenCalled();
      expect(order).toEqual([]);
    }
  });

  it("a tenant Claim.MD account cannot bypass the unverified notice capability boundary", async () => {
    const order: string[] = [];
    const submitNotice = vi.fn(async () => {
      order.push("upload");
      return {
        ok: true as const,
        data: {
          clearinghouseSubmissionId: "file-synthetic",
          idempotencyKey: "notice-key",
          controlNumber: "NOTICE-REF",
          receivedAt: new Date().toISOString(),
          replayed: false,
          vendorIdentifiers: [{ field: "fileid", value: "file-synthetic" }],
        },
      };
    });
    const asked: { organizationId: string; usage: string }[] = [];
    const platformMustNotBeUsed = {
      accountReference: "acct-synthetic",
      usage: "test" as const,
      reserve: async () => {
        throw new Error("MUST-NOT-BE-USED: the platform notice store");
      },
      observe: async () => {
        throw new Error("MUST-NOT-BE-USED: the platform notice store");
      },
    };
    const tenant = {
      binding: {
        vendor: "claimmd",
        account: "tenant",
        transport: { submitClaim: vi.fn(), submitNotice },
      },
      contexts: {
        contextFor: async () => ({ ...context, payerId: "STEDI" }),
        providerEntitiesFor: async () => [],
      },
      claimMdNoticeEvidence: platformMustNotBeUsed,
      claimMdNoticeUploadsEnabled: true,
      tenantClaimMdEvidence: {
        submission: () => ({}) as never,
        notice: (organizationId: string, usage: string) => {
          asked.push({ organizationId, usage });
          return {
            accountReference: tenantClaimMdAccountReference(organizationId),
            usage,
            reserve: async () => {
              order.push("tenant-reserve");
              return "tenant-notice-evidence";
            },
            observe: async () => {
              order.push("tenant-observe");
            },
          };
        },
      },
    };
    await expect(
      transportUpload(tenant as never)({
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        kind: "noe",
        x12: noticeX12("noe"),
        controlNumber: "WXNOE0001",
        noticeId: "00000000-0000-4000-8000-000000000005",
        submissionId: "00000000-0000-4000-8000-000000000006",
        attemptIndex: 0,
      }),
    ).rejects.toMatchObject({ code: "CH_NOT_WIRED", ambiguous: false });
    expect(asked).toEqual([]);
    expect(order).toEqual([]);
    expect(submitNotice).not.toHaveBeenCalled();
  });

  it("permits only the exact offline NOE account and route through the real transport port", async () => {
    const order: string[] = [];
    const submitNotice = vi.fn(async () => ({
      ok: true as const,
      data: {
        clearinghouseSubmissionId: "offline-noe-receipt",
        idempotencyKey: "notice-key",
        controlNumber: "WXNOE0001",
        receivedAt: new Date().toISOString(),
        replayed: false,
        vendorIdentifiers: [{ field: "fileid", value: "offline-noe-receipt" }],
      },
    }));
    // The fixture's payer-facing identifier is `STEDI`; the runtime context has
    // to agree because the transport validates the actual rendered X12 parties.
    const routeContext = {
      ...context,
      payerId: "STEDI",
      claimMdRouteFingerprint: "c".repeat(64),
    };
    const allowed = vi.fn(async (input: unknown) => {
      expect(input).toMatchObject({
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        accountReference: `tenant:${context.organizationId}`,
        usage: "test",
        transaction: "noe",
        routeFingerprint: "c".repeat(64),
      });
      return true;
    });
    const transport = {
      binding: {
        vendor: "claimmd",
        account: "tenant",
        accountReference: "credential-ref-synthetic",
        transport: { submitClaim: vi.fn(), submitNotice },
      },
      offlineExecution: {
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        accountReference: `tenant:${context.organizationId}`,
        credentialReference: "credential-ref-synthetic",
        allowsTransaction: allowed,
      },
      contexts: {
        contextFor: vi.fn(async () => routeContext),
        providerEntitiesFor: async () => [],
      },
      tenantClaimMdEvidence: {
        submission: () => ({}) as never,
        notice: () => ({
          accountReference: `tenant:${context.organizationId}`,
          usage: "test" as const,
          reserve: async () => {
            order.push("reserve");
            return "offline-evidence";
          },
          observe: async () => order.push("observe"),
        }),
      },
    };
    const result = await transportUpload(transport as never)({
      organizationId: context.organizationId,
      providerEntityId: context.providerEntityId,
      effectiveDate: "2026-10-01",
      kind: "noe",
      x12: noticeX12("noe"),
      controlNumber: "WXNOE0001",
      noticeId: "00000000-0000-4000-8000-000000000005",
      submissionId: "00000000-0000-4000-8000-000000000006",
      attemptIndex: 0,
    });
    expect(result).toMatchObject({ accepted: true });
    expect(allowed).toHaveBeenCalledTimes(1);
    expect(transport.contexts.contextFor).toHaveBeenCalledWith(
      context.organizationId,
      context.providerEntityId,
      { effectiveDate: "2026-10-01" },
    );
    expect(order).toEqual(["reserve", "observe"]);
    expect(submitNotice).toHaveBeenCalledTimes(1);
  });

  it("refuses a queued offline NOE when its current transaction capability is revoked before upload", async () => {
    const order: string[] = [];
    let routeAuthorized = true;
    const allowed = vi.fn(async () => routeAuthorized);
    const submitNotice = vi.fn(async () => {
      order.push("upload");
      return {
        ok: true as const,
        data: {
          clearinghouseSubmissionId: "offline-noe-receipt",
          idempotencyKey: "notice-key",
          controlNumber: "WXNOE0001",
          receivedAt: new Date().toISOString(),
          replayed: false,
          vendorIdentifiers: [{ field: "fileid", value: "offline-noe-receipt" }],
        },
      };
    });
    const transport = {
      binding: {
        vendor: "claimmd",
        account: "tenant",
        accountReference: "credential-ref-synthetic",
        transport: { submitClaim: vi.fn(), submitNotice },
      },
      offlineExecution: {
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        accountReference: `tenant:${context.organizationId}`,
        credentialReference: "credential-ref-synthetic",
        allowsTransaction: allowed,
      },
      contexts: {
        contextFor: vi.fn(async () => ({
          ...context,
          claimMdRouteFingerprint: "c".repeat(64),
        })),
        providerEntitiesFor: async () => [],
      },
      tenantClaimMdEvidence: {
        submission: () => ({}) as never,
        notice: () => ({
          accountReference: `tenant:${context.organizationId}`,
          usage: "test" as const,
          reserve: async () => {
            order.push("evidence-reserved");
            return "offline-evidence";
          },
          observe: async () => order.push("receipt-observed"),
        }),
      },
    };
    const scope = {
      organizationId: context.organizationId,
      providerEntityId: context.providerEntityId,
      effectiveDate: "2026-10-01",
    };

    await expect(
      authorizeOfflineClearinghouseTransaction(transport as never, {
        ...scope,
        transaction: "noe",
      }),
    ).resolves.toMatchObject({ claimMdRouteFingerprint: "c".repeat(64) });
    routeAuthorized = false;

    await expect(
      transportUpload(transport as never)({
        ...scope,
        kind: "noe",
        x12: noticeX12("noe"),
        controlNumber: "WXNOE0001",
        noticeId: "00000000-0000-4000-8000-000000000005",
        submissionId: "00000000-0000-4000-8000-000000000006",
        attemptIndex: 0,
      }),
    ).rejects.toMatchObject({ code: "CH_NOT_WIRED", ambiguous: false });
    expect(allowed).toHaveBeenCalledTimes(2);
    expect(submitNotice).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });

  it("refuses an offline NOE when the tenant transport credential identity drifts", async () => {
    const submitNotice = vi.fn();
    const transport = {
      binding: {
        vendor: "claimmd",
        account: "tenant",
        accountReference: "different-credential-reference",
        transport: { submitClaim: vi.fn(), submitNotice },
      },
      offlineExecution: {
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        accountReference: `tenant:${context.organizationId}`,
        credentialReference: "credential-ref-synthetic",
        allowsTransaction: vi.fn(async () => true),
      },
      contexts: {
        contextFor: vi.fn(async () => context),
        providerEntitiesFor: async () => [],
      },
    };
    await expect(
      transportUpload(transport as never)({
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        effectiveDate: "2026-10-01",
        kind: "noe",
        x12: noticeX12("noe"),
        controlNumber: "WXNOE0001",
        noticeId: "00000000-0000-4000-8000-000000000005",
        submissionId: "00000000-0000-4000-8000-000000000006",
        attemptIndex: 0,
      }),
    ).rejects.toMatchObject({ code: "CH_NOT_WIRED", ambiguous: false });
    expect(submitNotice).not.toHaveBeenCalled();
  });
});

describe("M23 vendor-specific claim representations", () => {
  it("fails closed for Stedi when a valid raw X12 claim has no Stedi JSON representation", async () => {
    const submitClaim = vi.fn();
    const stedi = {
      binding: { vendor: "stedi", transport: { submitClaim } },
      contexts: { contextFor: async () => context, providerEntitiesFor: async () => [] },
    };
    await expect(
      transportUpload(stedi as never)({
        organizationId: context.organizationId,
        providerEntityId: context.providerEntityId,
        kind: "claim_837i",
        x12,
        controlNumber: "WXHOSP0001",
      }),
    ).rejects.toMatchObject({ code: "CH_INVALID_REQUEST", ambiguous: false });
    expect(submitClaim).not.toHaveBeenCalled();
  });
});
