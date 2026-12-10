import { ApiClientProvider, ToastProvider, createApiClient } from "@chartwarden/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { SessionProvider } from "../../shell/session";
import { markStepUpReturn } from "../../shell/step-up-redirect";
import { MedicaidClaimWorkbench } from "./claim-workbench";

const claim = {
  id: "cccccccc-1111-4111-8111-cccccccccccc",
  patientId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
  serviceState: "OR",
  kind: "rb_only",
  tob: "811",
  serviceFrom: "2026-05-01",
  serviceTo: "2026-05-31",
  mcoId: null,
  medicaidClaimControlNumber: "MCN-SYNTHETIC-1",
  state: "DRAFT",
  version: 4,
  updatedAt: "2026-12-09T12:00:00.000Z",
};
const reason =
  "Correct the draft after a verified synthetic billing configuration change before submission.";
const WORKBENCH_PATH = "/medicaid/billing/claims";

function CurrentLocation() {
  const location = useLocation();
  return <div data-testid="current-location">{`${location.pathname}${location.search}`}</div>;
}

describe("Medicaid claim workbench draft abandonment", () => {
  afterEach(cleanup);

  it("requires a reason and sends a versioned, idempotent abandonment request", async () => {
    const abandonRequests: Array<{ headers: Headers; body: string }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/v1/medicaid-claims") {
        return Response.json({ items: [claim], nextCursor: null, hasMore: false });
      }
      if (request.method === "POST" && url.pathname.endsWith("/abandon")) {
        abandonRequests.push({
          headers: new Headers(request.headers),
          body: await request.clone().text(),
        });
        return Response.json({
          ...claim,
          state: "ABANDONED",
          version: 5,
          roomAndBoardRelease: {
            releasedDayCount: 31,
            billableDayCount: 30,
            excludedDayCount: 1,
            voidedDayCount: 0,
          },
        });
      }
      return Response.json([], { status: 200 });
    };

    render(
      <ApiClientProvider client={createApiClient({ baseUrl: "http://localhost", fetch: fetcher })}>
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
            <MemoryRouter initialEntries={["/medicaid/billing/claims"]}>
              <MedicaidClaimWorkbench />
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    fireEvent.click(await screen.findByLabelText("Select claim MCN-SYNTHETIC-1"));
    fireEvent.click(screen.getByRole("button", { name: "Abandon" }));
    expect(screen.getByText(/eligible days will be re-evaluated/i)).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "Confirm abandonment" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason for Room and Board draft abandonment"), {
      target: { value: reason },
    });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(abandonRequests).toHaveLength(1));
    const sent = abandonRequests[0]!;
    expect(sent.headers.get("If-Match")).toBe("4");
    expect(sent.headers.get("Idempotency-Key")).toBeTruthy();
    expect(JSON.parse(sent.body)).toEqual({ reason });
    await screen.findByText(/31 Room & Board days were re-evaluated: 30 billable, 1 excluded/);
    expect(screen.getByRole("link", { name: "Open claim assembly" }).getAttribute("href")).toBe(
      "/medicaid/billing/claims/new",
    );
  });

  it("shows actionable reconciliation guidance when day ownership is inconsistent", async () => {
    const fetcher: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/v1/medicaid-claims") {
        return Response.json({ items: [claim], nextCursor: null, hasMore: false });
      }
      if (request.method === "POST" && url.pathname.endsWith("/abandon")) {
        return Response.json(
          { error: { code: "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT" } },
          { status: 409 },
        );
      }
      return Response.json([], { status: 200 });
    };
    render(
      <ApiClientProvider client={createApiClient({ baseUrl: "http://localhost", fetch: fetcher })}>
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
            <MemoryRouter initialEntries={["/medicaid/billing/claims"]}>
              <MedicaidClaimWorkbench />
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    fireEvent.click(await screen.findByLabelText("Select claim MCN-SYNTHETIC-1"));
    fireEvent.click(screen.getByRole("button", { name: "Abandon" }));
    fireEvent.change(screen.getByLabelText("Reason for Room and Board draft abandonment"), {
      target: { value: reason },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm abandonment" }));

    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain(
      "Claim and day ownership references need operator reconciliation",
    );
  });

  it("refreshes the workbench and reports an unknown outcome after a lost response", async () => {
    let listReads = 0;
    let abandonRequests = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/v1/medicaid-claims") {
        listReads += 1;
        return Response.json({ items: [claim], nextCursor: null, hasMore: false });
      }
      if (request.method === "POST" && url.pathname.endsWith("/abandon")) {
        abandonRequests += 1;
        throw new TypeError("synthetic network failure");
      }
      return Response.json([], { status: 200 });
    };
    render(
      <ApiClientProvider client={createApiClient({ baseUrl: "http://localhost", fetch: fetcher })}>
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
            <MemoryRouter initialEntries={["/medicaid/billing/claims"]}>
              <MedicaidClaimWorkbench />
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    fireEvent.click(await screen.findByLabelText("Select claim MCN-SYNTHETIC-1"));
    fireEvent.click(screen.getByRole("button", { name: "Abandon" }));
    fireEvent.change(screen.getByLabelText("Reason for Room and Board draft abandonment"), {
      target: { value: reason },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm abandonment" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The outcome is unknown for 1 request");
    expect(alert.textContent).toContain(
      "review each claim's current state and history before retrying",
    );
    expect(alert.textContent).not.toContain("could not be abandoned");
    await waitFor(() => expect(listReads).toBeGreaterThan(1));
    expect(abandonRequests).toBe(1);
    expect(screen.queryByRole("button", { name: "Confirm abandonment" })).toBeNull();
  });

  it("redirects on fresh-step-up refusal and restores the selected claims and reason for confirmation", async () => {
    let abandonRequests = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/v1/medicaid-claims") {
        return Response.json({ items: [claim], nextCursor: null, hasMore: false });
      }
      if (request.method === "POST" && url.pathname.endsWith("/abandon")) {
        abandonRequests += 1;
        if (abandonRequests === 1) {
          return Response.json({ error: { code: "STEP_UP_REQUIRED" } }, { status: 403 });
        }
        return Response.json({ ...claim, state: "ABANDONED", version: 5 });
      }
      return Response.json([], { status: 200 });
    };
    const mount = () =>
      render(
        <ApiClientProvider
          client={createApiClient({ baseUrl: "http://localhost", fetch: fetcher })}
        >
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
              <MemoryRouter initialEntries={[WORKBENCH_PATH]}>
                <Routes>
                  <Route path={WORKBENCH_PATH} element={<MedicaidClaimWorkbench />} />
                  <Route path="/step-up" element={<CurrentLocation />} />
                </Routes>
              </MemoryRouter>
            </ToastProvider>
          </SessionProvider>
        </ApiClientProvider>,
      );

    mount();
    fireEvent.click(await screen.findByLabelText("Select claim MCN-SYNTHETIC-1"));
    fireEvent.click(screen.getByRole("button", { name: "Abandon" }));
    fireEvent.change(screen.getByLabelText("Reason for Room and Board draft abandonment"), {
      target: { value: reason },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm abandonment" }));

    const returnTo = encodeURIComponent(WORKBENCH_PATH);
    await waitFor(() =>
      expect(screen.getByTestId("current-location").textContent).toBe(
        `/step-up?returnTo=${returnTo}`,
      ),
    );
    expect(abandonRequests).toBe(1);

    cleanup();
    markStepUpReturn(WORKBENCH_PATH);
    mount();
    const reasonField = (await screen.findByLabelText(
      "Reason for Room and Board draft abandonment",
    )) as HTMLTextAreaElement;
    expect(reasonField.value).toBe(reason);
    expect(
      (screen.getByLabelText("Select claim MCN-SYNTHETIC-1") as HTMLInputElement).checked,
    ).toBe(true);
    expect(abandonRequests).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Confirm abandonment" }));
    await waitFor(() => expect(abandonRequests).toBe(2));
    await screen.findByText(/1 claim reached state ABANDONED/);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Confirm abandonment" })).toBeNull(),
    );
  });

  it.each(["MEDICAID_RB_ADMISSION_END_PENDING", "MEDICAID_RB_ADMISSION_END_UNVERIFIED"])(
    "explains how to resolve admission evidence blocker %s",
    async (code) => {
      const fetcher: typeof fetch = async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/api/v1/medicaid-claims") {
          return Response.json({ items: [claim], nextCursor: null, hasMore: false });
        }
        if (request.method === "POST" && url.pathname.endsWith("/abandon")) {
          return Response.json({ error: { code } }, { status: 409 });
        }
        return Response.json([], { status: 200 });
      };
      render(
        <ApiClientProvider
          client={createApiClient({ baseUrl: "http://localhost", fetch: fetcher })}
        >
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
              <MemoryRouter initialEntries={["/medicaid/billing/claims"]}>
                <MedicaidClaimWorkbench />
              </MemoryRouter>
            </ToastProvider>
          </SessionProvider>
        </ApiClientProvider>,
      );

      fireEvent.click(await screen.findByLabelText("Select claim MCN-SYNTHETIC-1"));
      fireEvent.click(screen.getByRole("button", { name: "Abandon" }));
      fireEvent.change(screen.getByLabelText("Reason for Room and Board draft abandonment"), {
        target: { value: reason },
      });
      fireEvent.click(screen.getByRole("button", { name: "Confirm abandonment" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(
        "The admission discharge or stay end is pending or unverified. Reconcile the admission and stay evidence before releasing any Room & Board days.",
      );
    },
  );

  it("keeps validation available while hiding abandonment for submitted R&B claims", async () => {
    const submittedClaim = { ...claim, state: "ACK_REJECTED" };
    const fetcher: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/v1/medicaid-claims") {
        return Response.json({ items: [submittedClaim], nextCursor: null, hasMore: false });
      }
      return Response.json([], { status: 200 });
    };
    render(
      <ApiClientProvider client={createApiClient({ baseUrl: "http://localhost", fetch: fetcher })}>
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
            <MemoryRouter initialEntries={["/medicaid/billing/claims"]}>
              <MedicaidClaimWorkbench />
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    fireEvent.click(await screen.findByLabelText("Select claim MCN-SYNTHETIC-1"));
    expect(
      (screen.getByRole("button", { name: "Validate now" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect((screen.getByRole("button", { name: "Abandon" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Remove submitted or unsupported Room & Board claims",
    );
  });
});
