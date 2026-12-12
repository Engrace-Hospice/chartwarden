import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CommercialAcknowledgments } from "./acknowledgments";
import {
  type Call,
  ENTITY_ID,
  type Responder,
  entitiesRoute,
  mountScreen,
} from "./commercial-test-harness";

const ACK_ID = "77777777-7777-4777-8777-777777777777";
const QUARANTINE = "GET /api/v1/billing/commercial/ack-quarantine";

const row = (over: Record<string, unknown> = {}) => ({
  id: ACK_ID,
  providerEntityId: ENTITY_ID,
  reason: "no_receipt",
  controlNumber: "CCN-0001",
  clearinghouseKey: "stedi",
  hasEvent: true,
  createdAt: "2026-12-09T10:00:00.000Z",
  resolvedAt: null,
  resolution: null,
  ...over,
});

function mount(
  routes: Record<string, Responder>,
  calls: Call[] = [],
  permissions = ["commercial_billing.read", "commercial_billing.submit"],
): void {
  mountScreen({
    routes: {
      "GET /api/v1/provider-entities": entitiesRoute,
      "GET /api/v1/billing/commercial/payer-plans": () => ({ body: { items: [] } }),
      ...routes,
    },
    calls,
    element: <CommercialAcknowledgments />,
    routePath: "/commercial/billing/acknowledgments",
    entry: "/commercial/billing/acknowledgments",
    permissions,
  });
}

afterEach(cleanup);

describe("CommercialAcknowledgments", () => {
  it("shows held reason and stream, then replays only after explicit confirmation", async () => {
    const calls: Call[] = [];
    mount(
      {
        [QUARANTINE]: () => ({ body: { items: [row()] } }),
        "POST /api/v1/billing/commercial/ack-quarantine/replay": () => ({
          body: { applied: 1, abandoned: 0 },
        }),
      },
      calls,
    );

    expect(
      await screen.findByRole("table", { name: "Held and resolved acknowledgment events" }),
    ).toBeTruthy();
    expect(screen.getByText("No clearinghouse receipt")).toBeTruthy();
    expect(screen.getByText("stedi")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Replay eligible scope" }));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm replay" }));

    await screen.findByText(/Held acknowledgment history/);
    expect(
      await screen.findByText(
        "Replay completed: 1 acknowledgment applied and 0 held records closed. Remaining held records are still listed below.",
      ),
    ).toBeTruthy();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      providerEntityId: ENTITY_ID,
      confirmation: "REPLAY_HELD_ACKNOWLEDGMENTS",
    });
  });

  it("shows processing history and disables mutations without submit permission", async () => {
    mount(
      {
        [QUARANTINE]: () => ({
          body: { items: [row({ resolvedAt: "2026-12-09T12:00:00.000Z", resolution: "applied" })] },
        }),
      },
      [],
      ["commercial_billing.read"],
    );
    expect(await screen.findByText(/Applied/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Abandon foreign-stream held events" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText(/require commercial submit permission and fresh step-up/)).toBeTruthy();
  });
});
