import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ClaimMdTransport, InMemoryAttemptStore } from "@chartwarden/x12-837-client";
import { describe, expect, it } from "vitest";
import { syntheticClaimMdTestArtifactMatches } from "./synthetic-claim-transport";

const fixturePath = fileURLToPath(
  new URL(
    "../../../../../../packages/x12-837-client/src/clearinghouse/__fixtures__/stedi-claim.x12",
    import.meta.url,
  ),
);

describe("isolated Claim.MD test adapter HTTP interception", () => {
  it("constructs one test-account upload without opening a network connection", async () => {
    const controlNumber = "SYNTHETIC-QUAL-1";
    const x12 = readFileSync(fixturePath, "utf8")
      .replaceAll("CHARTWARDEN01", "34652")
      .replaceAll("STEDI", "CLAIMMD")
      .replace("1234567893", "1111111112")
      .replace("931234567", "999999999")
      .replace(/(NM1\*PR\*[^~]*\*PI\*)CLAIMMD/, (_match, prefix: string) => `${prefix}02001`)
      .replaceAll("WXHOSP0001", controlNumber)
      .replaceAll("\n", "");
    expect(syntheticClaimMdTestArtifactMatches(x12, controlNumber)).toBe(true);
    expect(
      syntheticClaimMdTestArtifactMatches(x12.replace("999999999", "123456789"), controlNumber),
    ).toBe(false);
    const requests: { url: string; body: FormData | URLSearchParams }[] = [];
    const intercept: typeof fetch = async (input, init) => {
      const body = init?.body;
      if (!(body instanceof FormData || body instanceof URLSearchParams)) {
        throw new Error("unexpected Claim.MD request body");
      }
      requests.push({ url: String(input), body });
      expect(String(input)).toBe("https://svc.claim.md/services/upload/");
      expect(body.get("AccountKey")).toBe("synthetic-fixture-key");
      const file = body.get("File");
      expect(file).toBeInstanceOf(Blob);
      expect(await (file as Blob).text()).toBe(x12);
      return Response.json({
        claim: [
          { pcn: controlNumber, bill_npi: "1111111112", status: "A", fileid: "F-INTERCEPTED" },
        ],
      });
    };
    const transport = new ClaimMdTransport({
      keys: { test: "synthetic-fixture-key" },
      attempts: new InMemoryAttemptStore(),
      fetch: intercept,
    });
    const context = {
      organizationId: "8154d7b0-af0e-46fa-9231-3c0f989b4560",
      providerEntityId: "e2723ee8-2cad-4987-a42c-8cb73b860978",
      payerId: "02001",
      correlationId: "synthetic-intercept",
      usage: "test" as const,
      billingNpi: "1111111112",
    };
    const submission = {
      kind: "claim" as const,
      controlNumber,
      idempotencyKey: "synthetic-intercept-1",
      payload: { format: "x12" as const, x12 },
    };
    const first = await transport.submitClaim(context, submission);
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.data.clearinghouseSubmissionId).toBe("file:F-INTERCEPTED");
    const replay = await transport.submitClaim(context, submission);
    expect(replay.ok && replay.data.replayed).toBe(true);
    expect(requests).toHaveLength(1);
  });
});
