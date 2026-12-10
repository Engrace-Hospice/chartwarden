import { ApiClientProvider, ToastProvider, createApiClient } from "@chartwarden/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate, useSearchParams } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../../shell/session";
import { markStepUpReturn } from "../../shell/step-up-redirect";
import { MedicaidClaimEditor } from "./claim-editor";

const CLAIM_ID = "ac100000-0000-4000-8000-000000000001";
const SECOND_CLAIM_ID = "ac100000-0000-4000-8000-000000000008";
const PATIENT_ID = "ac100000-0000-4000-8000-000000000002";
const SUCCESSOR_ID = "ac100000-0000-4000-8000-000000000003";
const PREVIEW_DIGESTS = ["a".repeat(64), "b".repeat(64)];

const claim = {
  id: CLAIM_ID,
  providerEntityId: "ac100000-0000-4000-8000-000000000004",
  patientId: PATIENT_ID,
  admissionId: "ac100000-0000-4000-8000-000000000005",
  serviceState: "OR",
  kind: "rb_only",
  tob: "811",
  serviceFrom: "2026-05-01",
  serviceTo: "2026-05-01",
  mcoId: null,
  medicareClaimId: null,
  rbArrangementId: "ac100000-0000-4000-8000-000000000006",
  replacesClaimId: null,
  replacedByClaimId: null,
  adjustmentSuccessor: null,
  adjustmentLineageConflict: false,
  financialReconciliationRequired: false,
  medicaidClaimControlNumber: "MCN-SYNTHETIC",
  state: "PAID",
  version: 3,
  validationRunIdLatest: null,
  eligibilityOutcomeSnapshot: null,
  electronicSubmissionRefusal: null,
  routeReadiness: {
    serviceState: "OR",
    programKind: "managed_care",
    programAssignmentVerified: false,
    requestedChannel: null,
    localPreparationAvailable: true,
    transportConfigured: false,
    providerEnrollmentVerified: false,
    tradingPartnerCertificationVerified: false,
    outboundFormat: "unverified",
    submissionAvailable: false,
    status: "transport_unconfigured",
    reasonCode: "MEDICAID_STATE_TRANSPORT_UNCONFIGURED",
    message: "Oregon electronic submission is not configured.",
  },
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-01T00:00:00.000Z",
};

const reviewablePreview = (digest: string) => ({
  status: "reviewable",
  originalClaimId: CLAIM_ID,
  originalVersion: 3,
  originalState: "PAID",
  replacementTob: "817",
  previewDigest: digest,
  externalQualification: "not_qualified",
  originalLines: [
    {
      lineNumber: 1,
      serviceDate: "2026-05-01",
      revenueCode: "0658",
      qCode: "Q5003",
      levelOfCare: "NF_RB",
      units: 1,
      rateAtAssemblyCents: 19000,
      chargesCents: 19000,
      rbDayId: "ac100000-0000-4000-8000-000000000007",
    },
  ],
  proposedLines: [
    {
      lineNumber: 1,
      serviceDate: "2026-05-01",
      revenueCode: "0658",
      qCode: "Q5003",
      levelOfCare: "NF_RB",
      units: 1,
      rateAtAssemblyCents: 20000,
      chargesCents: 20000,
      rbDayId: "ac100000-0000-4000-8000-000000000007",
    },
  ],
  originalChargesCents: 19000,
  originalPaidAmountCents: null,
  proposedChargesCents: 20000,
  retainedDays: ["2026-05-01"],
  removedDays: [],
  addedDays: [],
  unresolvedDates: [],
  changedLines: [{ rbDayId: "ac100000-0000-4000-8000-000000000007", fields: ["rate", "charges"] }],
  blockers: [],
  persistedSuccessor: null,
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function requestPath(input: RequestInfo | URL): string {
  const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
  return new URL(url, "http://localhost").pathname;
}

function LocalStepUpReturn(): JSX.Element {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => {
        const returnTo = params.get("returnTo") ?? `/medicaid/billing/claims/${CLAIM_ID}`;
        markStepUpReturn(returnTo);
        navigate(returnTo, { state: { fromStepUp: true } });
      }}
    >
      Complete local step-up
    </button>
  );
}

function ClaimRouteSwitch(): JSX.Element {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(`/medicaid/billing/claims/${SECOND_CLAIM_ID}`)}>
      Open another synthetic claim
    </button>
  );
}

function renderClaim(fetch: typeof globalThis.fetch) {
  return render(
    <ApiClientProvider client={createApiClient({ baseUrl: "http://localhost", fetch })}>
      <SessionProvider
        session={{
          userId: "synthetic-user",
          organizationId: "synthetic-org",
          membershipId: "synthetic-membership",
          roles: ["billing_manager"],
          permissions: [],
          isAdmin: false,
        }}
      >
        <ToastProvider>
          <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
            <Routes>
              <Route
                path="/medicaid/billing/claims/:claimId"
                element={
                  <>
                    <MedicaidClaimEditor />
                    <ClaimRouteSwitch />
                  </>
                }
              />
              <Route path="/step-up" element={<LocalStepUpReturn />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </SessionProvider>
    </ApiClientProvider>,
  );
}

describe("Medicaid replacement reconstruction review", () => {
  it("shows server blockers and keeps preparation disabled when reconstruction is incomplete", async () => {
    let writeCount = 0;
    const fetcher: typeof globalThis.fetch = async (input) => {
      const path = requestPath(input);
      if (path.endsWith("/replacement-preview")) {
        return jsonResponse({
          ...reviewablePreview(PREVIEW_DIGESTS[0]!),
          status: "blocked",
          previewDigest: null,
          blockers: [
            {
              code: "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION",
              message: "An eligible Room & Board day has not been materialized.",
            },
          ],
        });
      }
      if (path.endsWith("/replace")) {
        writeCount += 1;
        return jsonResponse({ id: SUCCESSOR_ID }, 201);
      }
      if (path.endsWith("/lines")) return jsonResponse([]);
      if (path.includes("/patients/"))
        return jsonResponse({ firstName: "Jamie", lastName: "Sample" });
      return jsonResponse(claim);
    };

    renderClaim(fetcher);
    fireEvent.click(await screen.findByRole("button", { name: "Review replacement" }));
    expect(
      await screen.findByText("An eligible Room & Board day has not been materialized."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prepare local replacement draft" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(writeCount).toBe(0);
  });

  it("refreshes the preview after step-up and waits for a new explicit confirmation", async () => {
    let previewRequest = 0;
    const writeBodies: string[] = [];
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, "http://localhost").pathname;
      if (path.endsWith("/replacement-preview")) {
        const digest = PREVIEW_DIGESTS[Math.min(previewRequest, 1)]!;
        previewRequest += 1;
        return jsonResponse(reviewablePreview(digest));
      }
      if (path.endsWith("/replace")) {
        const bodyText =
          init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
        const body = JSON.parse(String(bodyText)) as { previewDigest?: string };
        writeBodies.push(body.previewDigest ?? "");
        return writeBodies.length === 1
          ? jsonResponse(
              { error: { code: "STEP_UP_REQUIRED", message: "Fresh verification required." } },
              403,
            )
          : jsonResponse(
              { ...claim, id: SUCCESSOR_ID, tob: "817", state: "DRAFT", replacesClaimId: CLAIM_ID },
              201,
            );
      }
      if (path.endsWith("/lines")) return jsonResponse([]);
      if (path.includes("/patients/"))
        return jsonResponse({ firstName: "Jamie", lastName: "Sample" });
      return jsonResponse(claim);
    };

    renderClaim(fetcher);
    fireEvent.click(await screen.findByRole("button", { name: "Review replacement" }));
    expect(
      await screen.findByRole("region", { name: "Replacement reconstruction review" }),
    ).toBeTruthy();
    expect(screen.getByText("Original charges").parentElement?.textContent).toContain("$190.00");
    expect(screen.getByText("Proposed charges").parentElement?.textContent).toContain("$200.00");
    expect(screen.getByText("Recorded payment").parentElement?.textContent).toContain(
      "Unavailable in M24 evidence",
    );
    expect(screen.getByText(/Any charge difference is proposed only/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Reason for replacing the claim"), {
      target: { value: "Correct the synthetic claim using current authoritative day evidence." },
    });
    expect(screen.getByLabelText("Reason for replacing the claim")).toHaveProperty(
      "value",
      "Correct the synthetic claim using current authoritative day evidence.",
    );
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).toHaveProperty("checked", true);
    const prepareButton = screen.getByRole("button", { name: "Prepare local replacement draft" });
    expect(prepareButton).toHaveProperty("disabled", false);
    fireEvent.click(prepareButton);
    await waitFor(() => expect(writeBodies).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Complete local step-up" })).toBeTruthy();
    expect(writeBodies).toEqual([PREVIEW_DIGESTS[0]]);

    fireEvent.click(screen.getByRole("button", { name: "Complete local step-up" }));
    await waitFor(() => expect(previewRequest).toBe(2));
    expect(await screen.findByRole("heading", { name: "Replace claim (TOB 817)" })).toBeTruthy();
    expect(screen.getByLabelText("Reason for replacing the claim")).toHaveProperty(
      "value",
      "Correct the synthetic claim using current authoritative day evidence.",
    );
    expect(screen.getByRole("checkbox")).toHaveProperty("checked", false);
    expect(writeBodies).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Prepare local replacement draft" })).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Prepare local replacement draft" }));
    await waitFor(() => expect(writeBodies).toHaveLength(2));
    expect(writeBodies).toEqual(PREVIEW_DIGESTS);
    expect(await screen.findByText(/A local replacement draft was created/)).toBeTruthy();
  });

  it("clears a stale preview and requires the operator to refresh and confirm again", async () => {
    let previewRequest = 0;
    let writes = 0;
    const fetcher: typeof globalThis.fetch = async (input) => {
      const path = requestPath(input);
      if (path.endsWith("/replacement-preview")) {
        previewRequest += 1;
        const preview = reviewablePreview(PREVIEW_DIGESTS[Math.min(previewRequest - 1, 1)]!);
        return jsonResponse(
          previewRequest === 1
            ? preview
            : {
                ...preview,
                proposedLines: preview.proposedLines.map((line) => ({
                  ...line,
                  rateAtAssemblyCents: 21_000,
                  chargesCents: 21_000,
                })),
                proposedChargesCents: 21_000,
              },
        );
      }
      if (path.endsWith("/replace")) {
        writes += 1;
        return jsonResponse(
          {
            error: {
              code: "MEDICAID_REPLACEMENT_PREVIEW_STALE",
              message: "Authoritative source facts changed.",
            },
          },
          409,
        );
      }
      if (path.endsWith("/lines")) return jsonResponse([]);
      if (path.includes("/patients/"))
        return jsonResponse({ firstName: "Jamie", lastName: "Sample" });
      return jsonResponse(claim);
    };

    renderClaim(fetcher);
    fireEvent.click(await screen.findByRole("button", { name: "Review replacement" }));
    await screen.findByRole("region", { name: "Replacement reconstruction review" });
    const reason = "Correct the synthetic claim using current authoritative day evidence.";
    fireEvent.change(screen.getByLabelText("Reason for replacing the claim"), {
      target: { value: reason },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Prepare local replacement draft" }));

    expect(await screen.findByText(/The claim or source facts changed after review/)).toBeTruthy();
    expect(writes).toBe(1);
    expect(screen.getByRole("button", { name: "Prepare local replacement draft" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh replacement preview" }));
    await waitFor(() => expect(previewRequest).toBe(2));
    expect(screen.getByText("Proposed charges").parentElement?.textContent).toContain("$210.00");
    expect(screen.getByLabelText("Reason for replacing the claim")).toHaveProperty("value", reason);
    expect(screen.getByRole("checkbox")).toHaveProperty("checked", false);
    expect(writes).toBe(1);
    expect(screen.getByRole("button", { name: "Prepare local replacement draft" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("discards the previous claim's open preview and reason when navigation changes claims", async () => {
    const fetcher: typeof globalThis.fetch = async (input) => {
      const path = requestPath(input);
      if (path.endsWith("/replacement-preview"))
        return jsonResponse(reviewablePreview(PREVIEW_DIGESTS[0]!));
      if (path.endsWith("/lines")) return jsonResponse([]);
      if (path.includes("/patients/"))
        return jsonResponse({ firstName: "Jamie", lastName: "Sample" });
      if (path.includes(SECOND_CLAIM_ID))
        return jsonResponse({
          ...claim,
          id: SECOND_CLAIM_ID,
          state: "DRAFT",
          tob: "818",
          replacesClaimId: CLAIM_ID,
        });
      return jsonResponse(claim);
    };

    renderClaim(fetcher);
    fireEvent.click(await screen.findByRole("button", { name: "Review replacement" }));
    await screen.findByRole("region", { name: "Replacement reconstruction review" });
    fireEvent.change(screen.getByLabelText("Reason for replacing the claim"), {
      target: { value: "Correct the synthetic claim using current authoritative day evidence." },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Open another synthetic claim" }));

    expect(
      await screen.findByRole("button", { name: "Cancel local adjustment draft" }),
    ).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Replacement reconstruction review" })).toBeNull();
    expect(screen.queryByLabelText("Reason for replacing the claim")).toBeNull();
  });
});
