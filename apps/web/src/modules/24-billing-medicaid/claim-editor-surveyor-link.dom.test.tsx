import { ApiClientProvider, ToastProvider, createApiClient } from "@chartwarden/ui";
// apps/web/src/modules/24-billing-medicaid — the claim page links to the read-only surveyor view.
// Navigation only: the target route enforces medicaid.claim.read server-side.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../../shell/session";
import { MedicaidClaimEditor } from "./claim-editor";

const CLAIM_ID = "cccccccc-1111-4111-8111-cccccccccccc";
const ADJUSTMENT_ID = "dddddddd-2222-4222-8222-dddddddddddd";

async function stubFetch(
  input: RequestInfo | URL,
  claimOverrides: Record<string, unknown> = {},
): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, "http://localhost").pathname;
  const body = path.endsWith("/lines")
    ? []
    : path.includes("/patients/")
      ? { firstName: "Ada", lastName: "Vance" }
      : {
          id: CLAIM_ID,
          providerEntityId: "p",
          patientId: "pat",
          admissionId: "adm",
          serviceState: "OR",
          kind: "original",
          tob: "811",
          serviceFrom: "2025-11-01",
          serviceTo: "2025-11-30",
          mcoId: null,
          medicareClaimId: null,
          rbArrangementId: null,
          medicaidClaimControlNumber: "MCN-1",
          state: "READY",
          version: 1,
          validationRunIdLatest: null,
          eligibilityOutcomeSnapshot: null,
          // Readiness is the authoritative submit gate even if the legacy refusal string is absent.
          electronicSubmissionRefusal: null,
          routeReadiness: {
            serviceState: "OR",
            programKind: "unresolved",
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
          createdAt: "2025-11-01T00:00:00.000Z",
          updatedAt: "2025-11-01T00:00:00.000Z",
          ...claimOverrides,
        };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("Medicaid claim page — surveyor view link", () => {
  it("links to the read-only surveyor view for this claim", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({ baseUrl: "http://localhost", fetch: stubFetch })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );
    const link = await screen.findByRole("link", { name: "Surveyor view" });
    expect(link.getAttribute("href")).toBe(`/admin/medicaid-billing-audit/${CLAIM_ID}`);
    expect(screen.getByText("State program unresolved")).toBeTruthy();
    expect(screen.getByText("Electronic submission").parentElement?.textContent).toContain(
      "Unavailable — not certified",
    );
    expect(screen.getByRole("button", { name: "Submit" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Replace" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Prepare void" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("shows a void successor as local pending lineage and preserves the original claim reference", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) =>
            stubFetch(input, {
              tob: "818",
              id: ADJUSTMENT_ID,
              state: "DRAFT",
              replacesClaimId: CLAIM_ID,
            }),
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Adjustment lineage" })).toBeTruthy();
    expect(screen.getByText(/local void draft is pending/).textContent).toContain(
      "did not cancel the original claim",
    );
    expect(screen.getByRole("link", { name: CLAIM_ID.slice(0, 8) }).getAttribute("href")).toBe(
      `/medicaid/billing/claims/${CLAIM_ID}`,
    );
  });

  it("describes a submitted void by its current state instead of stale draft copy", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) =>
            stubFetch(input, {
              id: ADJUSTMENT_ID,
              tob: "818",
              state: "SUBMITTED",
              replacesClaimId: CLAIM_ID,
            }),
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${ADJUSTMENT_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    expect(await screen.findByText(/This void claim is Submitted/)).toBeTruthy();
    expect(screen.queryByText(/This local void draft is pending/)).toBeNull();
    expect(
      screen.getByText(
        /Its current state does not by itself establish payer adjustment completion/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Its draft status does not establish/)).toBeNull();
  });

  it("disables new void preparation when the original already has a successor", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) => stubFetch(input, { state: "PAID", replacedByClaimId: ADJUSTMENT_ID }),
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    expect(await screen.findByRole("button", { name: "Prepare void" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows the pending adjustment on the original and disables another void", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) =>
            stubFetch(input, {
              state: "PAID",
              adjustmentSuccessor: { id: ADJUSTMENT_ID, tob: "818", state: "DRAFT" },
            }),
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    expect(await screen.findByText(/Local adjustment draft: 818/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: `Review draft ${ADJUSTMENT_ID.slice(0, 8)}` }),
    ).toHaveProperty("href", `http://localhost:3000/medicaid/billing/claims/${ADJUSTMENT_ID}`);
    expect(screen.getByRole("button", { name: "Prepare void" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/does not complete the adjustment/)).toBeTruthy();
  });

  it("labels a submitted successor as a claim rather than a draft", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) =>
            stubFetch(input, {
              state: "PAID",
              adjustmentSuccessor: { id: ADJUSTMENT_ID, tob: "818", state: "SUBMITTED" },
            }),
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    const link = await screen.findByRole("link", {
      name: `Review claim ${ADJUSTMENT_ID.slice(0, 8)}`,
    });
    expect(link.getAttribute("href")).toBe(`/medicaid/billing/claims/${ADJUSTMENT_ID}`);
  });

  it("does not start another adjustment from a paid void successor", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) =>
            stubFetch(input, {
              id: ADJUSTMENT_ID,
              tob: "818",
              state: "PAID",
              replacesClaimId: CLAIM_ID,
            }),
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${ADJUSTMENT_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    expect(await screen.findByRole("button", { name: "Prepare void" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("disables the commit while a void preparation request is in flight", async () => {
    let finishVoidRequest: ((response: Response) => void) | undefined;
    let voidRequests = 0;
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (new URL(url, "http://localhost").pathname.endsWith("/void")) {
              voidRequests += 1;
              return new Promise<Response>((resolve) => {
                finishVoidRequest = resolve;
              });
            }
            return stubFetch(input, { state: "PAID" });
          },
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Prepare void" }));
    fireEvent.change(screen.getByLabelText("Reason for voiding the claim"), {
      target: { value: "Prepare local adjustment record after payer remittance review." },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("Re-enter your credentials to continue"), {
      target: { value: "synthetic-step-up" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Prepare local void draft" }));

    const busyButton = await screen.findByRole("button", { name: "Working…" });
    expect(busyButton).toHaveProperty("disabled", true);
    fireEvent.click(busyButton);
    expect(voidRequests).toBe(1);
    finishVoidRequest?.(
      new Response(JSON.stringify({ id: ADJUSTMENT_ID }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    await waitFor(() => expect(screen.getByText(/A local void draft was created/)).toBeTruthy());
  });

  it("holds void preparation when M25 recoupment evidence requires reconciliation", async () => {
    render(
      <ApiClientProvider
        client={createApiClient({
          baseUrl: "http://localhost",
          fetch: (input) =>
            stubFetch(input, {
              state: "PAID",
              financialReconciliationRequired: true,
            }),
        })}
      >
        <SessionProvider
          session={{
            userId: "u",
            organizationId: "o",
            membershipId: "m",
            roles: ["biller"],
            permissions: [],
            isAdmin: false,
          }}
        >
          <ToastProvider>
            <MemoryRouter initialEntries={[`/medicaid/billing/claims/${CLAIM_ID}`]}>
              <Routes>
                <Route path="/medicaid/billing/claims/:claimId" element={<MedicaidClaimEditor />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(/M25 recorded a recoupment/);
    expect(screen.getByRole("button", { name: "Prepare void" }).hasAttribute("disabled")).toBe(
      true,
    );
  });
});
