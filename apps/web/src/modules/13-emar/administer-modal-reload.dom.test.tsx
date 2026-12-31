// #1449 -- a reload of the orders list (a new array) while the administer dialog is open. The five-rights ticks
// belong to one order with one content: an identical reload keeps them, anything else clears them.
import { ApiClientProvider, createApiClient } from "@chartwarden/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  const controlled = (over: Record<string, unknown> = {}) => [
    order(FIRST_ID, { medClass: "controlled_substance", isControlledSubstance: true, ...over }),
  ];
  const changed = () => controlled({ strength: "10 mg" });
  const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;
  const notice = () => screen.queryByText(/this order changed/i);
  const type = (label: RegExp, value: string) =>
    fireEvent.change(field(label), { target: { value } });
  // An old administration time brings up the late-entry reason; PRN brings up its own.
  const fillEverything = () => {
    type(/^Administered at/, "2020-01-01T08:00");
    fireEvent.click(box("This is a PRN dose"));
    type(/^Notes/, "given with water");
    type(/^Scanned NDC/, "00000-0000-00");
    type(/^Scan patient wristband/, "scanned-band");
    type(/^Witness attestation token/, "witness-token");
    type(/^What prompted/, "breakthrough pain");
    type(/^Late-entry reason/, "charted after the visit ended");
    tickAll();
  };
  const TYPED = [
    ["notes", /^Notes/],
    ["NDC scan", /^Scanned NDC/],
    ["wristband scan", /^Scan patient wristband/],
    ["witness token", /^Witness attestation token/],
    ["late-entry reason", /^Late-entry reason/],
  ] as const;

  it.each(TYPED)("clears the %s when the same order comes back changed", (_name, label) => {
    const view = render(modal(controlled()));
    fillEverything();
    view.rerender(modal(changed()));
    expect(field(label).value).toBe("");
  });

  it("clears the PRN flag and reason when the same order comes back changed", () => {
    const view = render(modal(controlled()));
    fillEverything();
    view.rerender(modal(changed()));
    expect(box("This is a PRN dose").checked).toBe(false);
    fireEvent.click(box("This is a PRN dose"));
    expect(field(/^What prompted/).value).toBe("");
  });

  it("refills the dose from the changed order and keeps the administration time", () => {
    const dosed = { data: { doseQuantity: 5, doseUnit: "mg" } };
    const view = render(modal(controlled(dosed)));
    type(/^Dose/, "7");
    type(/^Administered at/, "2020-01-01T08:00");
    view.rerender(modal(controlled({ ...dosed, strength: "10 mg" })));
    expect(field(/^Dose/).value).toBe("5");
    expect(field(/^Administered at/).value).toBe("2020-01-01T08:00");
  });

  it("says the order changed and must be re-checked", () => {
    const view = render(modal(controlled()));
    expect(notice()).toBeNull();
    view.rerender(modal(changed()));
    expect(notice()?.textContent).toMatch(/re-check/i);
  });

  it("keeps every typed field, with no notice, when the order reloads unchanged", () => {
    const view = render(modal(controlled()));
    fillEverything();
    view.rerender(modal(controlled()));
    for (const [, label] of TYPED) expect(field(label).value).not.toBe("");
    expect(box("This is a PRN dose").checked).toBe(true);
    expect(field(/^What prompted/).value).toBe("breakthrough pain");
    expect(ticked()).toBe(RIGHTS.length);
    expect(notice()).toBeNull();
  });

  it("clears the ticks when the selected order comes back with different content", () => {
    const view = render(modal(bothOrders()));
    tickAll();
    view.rerender(modal([order(FIRST_ID, { strength: "10 mg" }), order(SECOND_ID)]));
    expect(ticked()).toBe(0);
  });

  // #1453 -- a discontinued pick is never replaced by another drug; the user is told and picks again.
  const gone = () => screen.queryByText(/no longer available/i);
  const commitDisabled = () =>
    (screen.getAllByRole("button", { name: "Record administration" }).at(-1) as HTMLButtonElement)
      .disabled;
  const expectNoPick = () => {
    expect(medication().selectedOptions[0]?.textContent).toBe("Select a medication");
    expect(gone()).not.toBeNull();
    tickAll();
    expect(commitDisabled()).toBe(true);
  };

  it("selects nothing and says so when the picked order is no longer listed", () => {
    const view = render(modal(bothOrders()));
    pickSecondAndFill();
    view.rerender(modal([order(FIRST_ID)]));
    expect(ticked()).toBe(0);
    expect(notes().value).toBe("");
    expectNoPick();
  });

  it("drops the notice once the user picks again", () => {
    const view = render(modal(bothOrders()));
    pickSecondAndFill();
    view.rerender(modal([order(FIRST_ID)]));
    fireEvent.change(medication(), { target: { value: FIRST_ID } });
    expect(gone()).toBeNull();
    tickAll();
    expect(commitDisabled()).toBe(false);
  });

  it("does not pick a drug when the list comes back after being empty", () => {
    const view = render(modal(bothOrders()));
    pickSecondAndFill();
    view.rerender(modal([]));
    expect(gone()).not.toBeNull();
    view.rerender(modal([order(FIRST_ID)]));
    expectNoPick();
  });

  it("does not move when the selected dose disappears along with its order", () => {
    const view = render(modal(bothOrders(), SECOND_ID));
    view.rerender(modal([order(FIRST_ID)]));
    expectNoPick();
  });

  it.each(["administer", "refuse"] as const)(
    "never sends the dropped drug's scheduled dose with another drug (%s)",
    async (intent) => {
      const posts: Record<string, unknown>[] = [];
      const fetch = async (input: RequestInfo | URL) => {
        posts.push(JSON.parse(await (input as Request).clone().text()));
        return new Response("{}", { status: 201 });
      };
      const dosed = (orders: ActiveMedicationOrder[]) => (
        <ApiClientProvider client={createApiClient({ baseUrl: "http://localhost", fetch })}>
          <SessionProvider session={SESSION}>
            <AdministerModal
              open
              patientId={PATIENT}
              orders={orders}
              initialOrderId={SECOND_ID}
              scheduledDoseId="dose-of-second"
              intent={intent}
              onClose={() => {}}
              onRecorded={() => {}}
            />
          </SessionProvider>
        </ApiClientProvider>
      );
      const view = render(dosed(bothOrders()));
      view.rerender(dosed([order(FIRST_ID)]));
      fireEvent.change(medication(), { target: { value: FIRST_ID } });
      if (intent === "administer") tickAll();
      const name = intent === "administer" ? "Record administration" : "Record refusal";
      fireEvent.click(screen.getAllByRole("button", { name }).at(-1) as Element);
      await waitFor(() => expect(posts.length).toBe(1));
      expect(posts[0]?.medicationOrderId).toBe(FIRST_ID);
      expect(posts[0]).not.toHaveProperty("scheduledDoseId");
    },
  );

  it("keeps the picked drug when only the selected dose disappears", () => {
    const view = render(modal(bothOrders(), SECOND_ID));
    view.rerender(modal(bothOrders()));
    expect(medication().value).toBe(SECOND_ID);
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
    expectNoPick();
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
