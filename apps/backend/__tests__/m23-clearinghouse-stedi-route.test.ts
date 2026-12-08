// M23 — a Stedi claim uses the authoritative raw X12 after the JSON parity check.
import { CH, type ClearinghouseContext, type StediClaimJson } from "@chartwarden/x12-837-client";
import { describe, expect, it, vi } from "vitest";

const disagreements = vi.hoisted(() => ({ value: [] as string[], calls: [] as unknown[][] }));
vi.mock("@chartwarden/x12-837-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chartwarden/x12-837-client")>()),
  compareStediClaimJsonToX12: (...args: unknown[]) => {
    disagreements.calls.push(args);
    return disagreements.value;
  },
}));

import {
  type M23TransportDeps,
  transportUpload,
} from "../src/modules/23-billing-medicare/jobs/clearinghouse-submission";

const ORG = "11111111-1111-1111-1111-111111111111";
const PE = "22222222-2222-2222-2222-222222222222";
const ctx = {
  organizationId: ORG,
  providerEntityId: PE,
  payerId: "ngs_j6",
  correlationId: "corr",
  usage: "test",
  jurisdiction: "ngs_j6",
} as ClearinghouseContext;
const JSON_DOC = { claimInformation: {} } as unknown as StediClaimJson;

function rig(vendor: string, usage: "test" | "production" = "test") {
  const sent: unknown[] = [];
  const receipt = {
    ok: true,
    data: { clearinghouseSubmissionId: "sub-1", replayed: false },
  };
  const port = {
    submitClaim: async (_c: unknown, s: { payload: unknown }) => {
      sent.push(s.payload);
      return receipt;
    },
    submitNotice: async (_c: unknown, s: { payload: unknown }) => {
      sent.push(s.payload);
      return receipt;
    },
  };
  const deps = {
    binding: { vendor, transport: port },
    contexts: {
      contextFor: async () => ({ ...ctx, usage }),
      providerEntitiesFor: async () => [PE],
    },
  } as unknown as M23TransportDeps;
  const upload = (kind: "claim_837i" | "noe", stediJson?: StediClaimJson) =>
    transportUpload(deps)({
      organizationId: ORG,
      providerEntityId: PE,
      kind,
      x12: "ISA*raw~",
      ...(stediJson ? { stediJson } : {}),
      controlNumber: "CCN1",
    });
  return { sent, upload };
}

describe("transportUpload payload by vendor", () => {
  it("sends a Stedi claim as raw X12 once the JSON agrees with the X12", async () => {
    disagreements.value = [];
    const r = rig("stedi");
    disagreements.calls = [];
    await r.upload("claim_837i", JSON_DOC);
    expect(r.sent).toEqual([{ format: "x12", x12: "ISA*raw~" }]);
    expect(disagreements.calls).toEqual([[JSON_DOC, "ISA*raw~"]]);
  });

  it("preserves the production JSON path", async () => {
    disagreements.value = [];
    const r = rig("stedi", "production");
    await r.upload("claim_837i", JSON_DOC);
    expect(r.sent).toEqual([{ format: "json", document: JSON_DOC }]);
  });

  it("refuses a Stedi claim whose JSON and X12 disagree, naming the fields, and sends nothing", async () => {
    disagreements.value = ["claim.totalCharge", "envelope.usage"];
    const r = rig("stedi");
    await expect(r.upload("claim_837i", JSON_DOC)).rejects.toThrow(
      /claim\.totalCharge, envelope\.usage/,
    );
    expect(r.sent).toEqual([]);
  });

  it("refuses Stedi notices and claims without a verified JSON path", async () => {
    disagreements.value = [];
    const stedi = rig("stedi");
    await expect(stedi.upload("noe", JSON_DOC)).rejects.toThrow(CH.NOT_WIRED);
    await expect(stedi.upload("claim_837i")).rejects.toThrow(CH.INVALID_REQUEST);
    const other = rig("in_memory");
    await other.upload("claim_837i", JSON_DOC);
    expect(stedi.sent).toEqual([]);
    expect(other.sent).toEqual([{ format: "x12", x12: "ISA*raw~" }]);
  });
});
