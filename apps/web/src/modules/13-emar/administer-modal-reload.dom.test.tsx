// #1449 -- a reload of the orders list (a new array) while the administer dialog is open. The five-rights ticks
// belong to one order with one content: an identical reload keeps them, anything else clears them.
import { ApiClientProvider, createApiClient } from "@chartwarden/ui";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../../shell/session";
import { AdministerModal } from "./administer-modal";
import type { ActiveMedicationOrder } from "./emar-api";

const PATIENT = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const FIRST_ID = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const SECOND_ID = "cccccccc-3333-4333-8333-cccccccccccc";
const RIGHTS = ["Right patient", "Right drug", "Right dose", "Right route", "Right time"];

const order = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    patientId: PATIENT,
    medClass: "standard",
    status: "active",
    drugName: "Morphine Sulfate",
    strength: "5 mg",
    route: "oral",
    isControlledSubstance: false,
    ...over,
  }) as unknown as ActiveMedicationOrder;
const bothOrders = () => [order(FIRST_ID), order(SECOND_ID, { drugName: "Lorazepam" })];

const SESSION = {
  userId: "user-1",
  organizationId: "org-1",
  membershipId: "membership-1",
  roles: ["rn"],
  permissions: [],
  isAdmin: false,
};
const client = createApiClient({ baseUrl: "http://localhost" });

const modal = (orders: ActiveMedicationOrder[], initialOrderId?: string) => (
  <ApiClientProvider client={client}>
    <SessionProvider session={SESSION}>
      <MemoryRouter>
        <AdministerModal
          open
          patientId={PATIENT}
          orders={orders}
          {...(initialOrderId ? { initialOrderId } : {})}
          intent="administer"
          onClose={() => {}}
          onRecorded={() => {}}
        />
      </MemoryRouter>
    </SessionProvider>
  </ApiClientProvider>
);

const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const medication = () => screen.getByLabelText(/^Medication/) as HTMLSelectElement;
const notes = () => screen.getByLabelText(/^Notes/) as HTMLTextAreaElement;
const ticked = () => RIGHTS.filter((r) => box(r).checked).length;
const tickAll = () => {
  for (const r of RIGHTS) fireEvent.click(box(r));
};
const pickSecondAndFill = () => {
  fireEvent.change(medication(), { target: { value: SECOND_ID } });
  fireEvent.change(notes(), { target: { value: "given with water" } });
  tickAll();
};

describe("administer modal -- orders reload (#1449)", () => {
  it("keeps the ticks, the picked medication and typed notes when the same orders reload", () => {
    const view = render(modal(bothOrders()));
    pickSecondAndFill();
    view.rerender(modal(bothOrders()));
    expect(ticked()).toBe(RIGHTS.length);
    expect(medication().value).toBe(SECOND_ID);
    expect(notes().value).toBe("given with water");
  });

  it("clears the ticks when the selected order comes back with different content", () => {
    const view = render(modal(bothOrders()));
    tickAll();
    view.rerender(modal([order(FIRST_ID, { strength: "10 mg" }), order(SECOND_ID)]));
    expect(ticked()).toBe(0);
  });

  it("starts over when the picked order is no longer listed", () => {
    const view = render(modal(bothOrders()));
    pickSecondAndFill();
    view.rerender(modal([order(FIRST_ID)]));
    expect(medication().value).toBe(FIRST_ID);
    expect(ticked()).toBe(0);
    expect(notes().value).toBe("");
  });

  it("drops the picked order and its fields when the reloaded list is empty", () => {
    const view = render(modal(bothOrders()));
    pickSecondAndFill();
    view.rerender(modal([]));
    expect((screen.getByLabelText(/^Medication order id/) as HTMLInputElement).value).toBe("");
    expect(notes().value).toBe("");
    expect(ticked()).toBe(0);
  });

  it("refills route, dose and unit when the picked order's dose changes", () => {
    const dosed = (doseQuantity: number) => [
      order(FIRST_ID, { data: { doseQuantity, doseUnit: "mg" } }),
    ];
    const view = render(modal(dosed(5)));
    view.rerender(modal(dosed(2.5)));
    expect((screen.getByLabelText("Dose") as HTMLInputElement).value).toBe("2.5");
  });

  it("never shows another drug, or allows a commit, for a pre-selected order that is not listed", () => {
    render(modal([order(FIRST_ID)], SECOND_ID));
    expect(medication().value).toBe(SECOND_ID);
    expect(medication().selectedOptions[0]?.textContent).toBe("Select a medication");
    tickAll();
    const commit = screen.getAllByRole("button", { name: "Record administration" }).at(-1);
    expect((commit as HTMLButtonElement).disabled).toBe(true);
  });

  it("clears the ticks when another medication is picked, and does not bring them back", () => {
    render(modal(bothOrders()));
    tickAll();
    fireEvent.change(medication(), { target: { value: SECOND_ID } });
    expect(ticked()).toBe(0);
    fireEvent.change(medication(), { target: { value: FIRST_ID } });
    expect(ticked()).toBe(0);
  });

  it("selects the first order, unticked, when the orders arrive after the dialog opened", () => {
    const view = render(modal([]));
    tickAll();
    view.rerender(modal(bothOrders()));
    expect(medication().value).toBe(FIRST_ID);
    expect(ticked()).toBe(0);
  });
});
