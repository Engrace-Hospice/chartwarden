// The Medicare claim assembly screen (one compact form): it sends exactly the existing assemble body, opens the new
// claim in the existing editor by id, surfaces a server refusal inline without leaving, and never assembles from an
// incomplete or backwards request. The lookup fields are stubbed as plain inputs (they have their own tests).

import type { ApiClient } from "@chartwarden/ui";
import {
  ApiClientProvider,
  __resetClaimsBillingForTest,
  noteClaimsBillingRefusal,
} from "@chartwarden/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../../../shell/session";
import { clearAllDrafts } from "../write-workflow";

vi.mock("../../../shell/entity-lookups", () => {
  const field =
    (id: string) =>
    ({
      label,
      value,
      onChange,
    }: {
      label: string;
      value: string;
      onChange: (v: string) => void;
    }) => (
      <input
        aria-label={label}
        data-testid={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  return { ProviderEntityLookupField: field("pe"), PatientLookupField: field("pt") };
});

import { ClaimAssemblyWizard } from "../claim-assembly-wizard";

afterEach(() => {
  cleanup();
  clearAllDrafts();
  __resetClaimsBillingForTest();
});

function mount(post: ReturnType<typeof vi.fn>, syntheticBillingPreparation = false) {
  const client = {
    POST: post,
    GET: vi.fn(async () => ({
      data: {
        items: [{ patientId: "pt1", firstName: "Fictional", lastName: "Patient", mrn: "UAT-PT-1" }],
      },
    })),
  } as unknown as ApiClient;
  render(
    <ApiClientProvider client={client}>
      <SessionProvider
        session={{
          userId: "synthetic-user",
          organizationId: "synthetic-org",
          syntheticBillingPreparation,
        }}
      >
        <MemoryRouter initialEntries={["/billing/claims/new"]}>
          <Routes>
            <Route path="/billing/claims/new" element={<ClaimAssemblyWizard />} />
            <Route path="/billing/claims/:claimId" element={<p>editor opened</p>} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </ApiClientProvider>,
  );
}

async function fill(over: { from?: string; to?: string } = {}) {
  fireEvent.change(screen.getByLabelText("Provider entity"), { target: { value: "pe1" } });
  const patient = screen.getByRole("combobox", { name: /Patient/ });
  fireEvent.focus(patient);
  fireEvent.change(patient, { target: { value: "Fictional" } });
  fireEvent.click(await screen.findByRole("option", { name: /Patient, Fictional/ }));
  fireEvent.change(screen.getByLabelText("Service from"), {
    target: { value: over.from ?? "2026-10-01" },
  });
  fireEvent.change(screen.getByLabelText("Service to"), {
    target: { value: over.to ?? "2026-10-31" },
  });
}
const button = () => screen.getByRole("button", { name: /assemble claim|assembling/i });

describe("ClaimAssemblyWizard", () => {
  it("cannot assemble until provider, patient and both dates are given, or when the dates run backwards", async () => {
    mount(vi.fn());
    expect((button() as HTMLButtonElement).disabled).toBe(true);
    await fill({ from: "2026-11-01", to: "2026-10-01" });
    expect(screen.getByRole("alert").textContent).toMatch(/on or before/);
    expect((button() as HTMLButtonElement).disabled).toBe(true);
    await fill();
    expect((button() as HTMLButtonElement).disabled).toBe(false);
  });

  it("allows only the server-marked synthetic preparation UI past the add-on warning", async () => {
    noteClaimsBillingRefusal({
      error: { code: "CLAIMS_BILLING_ADDON_REQUIRED", details: [{ code: "never_purchased" }] },
    });
    mount(vi.fn(), true);
    await fill();
    expect((button() as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(/draft assembly and validation only/i)).toBeTruthy();
  });

  it("keeps assembly disabled for a normal tenant without the add-on", async () => {
    noteClaimsBillingRefusal({
      error: { code: "CLAIMS_BILLING_ADDON_REQUIRED", details: [{ code: "never_purchased" }] },
    });
    mount(vi.fn());
    await fill();
    expect((button() as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends exactly the assemble body and opens the new claim in the editor", async () => {
    const post = vi.fn(async () => ({
      data: { claimId: "c-new" },
      response: new Response(null, { status: 201 }),
    }));
    mount(post);
    await fill();
    fireEvent.click(screen.getByLabelText(/813/));
    fireEvent.click(button());
    expect(await screen.findByText("editor opened")).toBeTruthy();
    expect(post).toHaveBeenCalledWith("/api/v1/billing/claims/assemble", {
      body: {
        providerEntityId: "pe1",
        patientId: "pt1",
        serviceFrom: "2026-10-01",
        serviceTo: "2026-10-31",
        tob: "813",
      },
    });
  });

  it("shows a server refusal inline and stays on the form", async () => {
    const post = vi.fn(async () => ({
      data: undefined,
      error: { error: { code: "NON_MEDICARE_PRIMARY_PAYER", message: "x" } },
      response: new Response(null, { status: 409 }),
    }));
    mount(post);
    await fill();
    fireEvent.click(button());
    await waitFor(() =>
      expect(
        screen.getByText(/primary payer|Medicare/i, { selector: "[role=alert]" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByText("editor opened")).toBeNull();
    expect((button() as HTMLButtonElement).disabled).toBe(false);
  });

  it("recovers from a thrown request: says so inline and lets the user try again", async () => {
    mount(vi.fn(async () => Promise.reject(new Error("network"))));
    await fill();
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect((button() as HTMLButtonElement).disabled).toBe(false);
  });

  it("restores the in-progress form after leaving and coming back", async () => {
    mount(vi.fn());
    await fill();
    cleanup();
    mount(vi.fn());
    expect((screen.getByRole("combobox", { name: /Patient/ }) as HTMLInputElement).value).toBe(
      "pt1",
    );
    expect((screen.getByLabelText("Service to") as HTMLInputElement).value).toBe("2026-10-31");
  });
});
