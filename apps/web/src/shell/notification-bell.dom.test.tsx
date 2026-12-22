import { type ApiClient, ApiClientProvider } from "@chartwarden/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JSX } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AlertInboxProvider, type AttentionInboxItem } from "./alert-inbox";
import { NotificationBell } from "./notification-bell";
import { type Session, SessionProvider } from "./session";

const session: Session = {
  userId: "user-1",
  organizationId: "org-1",
  membershipId: "membership-1",
  displayName: "Test User",
  organizationName: "Test Organization",
  roles: [],
  isAdmin: false,
  permissions: [],
};

const rnGroup: AttentionInboxItem = {
  id: "rn-episode-1",
  kind: "alert",
  presentationKind: "group",
  eventType: "m37.shift.rn_uncovered",
  qualification: "qualified",
  semantics: ["persistent_condition"],
  summary: "RN coverage status unavailable",
  deepLink: "/ipu",
  severity: "critical",
  priority: { kind: "unassigned" },
  firstOccurredAt: "2026-10-14T08:00:00.000Z",
  lastOccurredAt: "2026-10-14T09:00:00.000Z",
  occurrenceCount: 48,
  unreadOccurrenceCount: 48,
  isUnread: true,
  lifecycle: { state: "unavailable", owner: "m37" },
  rnCoverage: {
    state: "unavailable",
    unitLabel: "IPU North",
    firstObservedAt: "2026-10-14T08:00:00.000Z",
    lastVerifiedAt: "2026-10-14T08:55:00.000Z",
    resolvedAt: null,
    lastKnownCoverage: "uncovered",
  },
  acknowledgment: "unknown",
  actionOwnership: { kind: "domain", owner: "m37" },
  safety: { protectedWorkflow: false, groupingAllowed: true },
  technicalEventId: null,
  category: "clinical_urgent",
  deliveryStatus: "delivered",
  createdAt: "2026-10-14T09:00:00.000Z",
};

const availableCounters = {
  unreadPresentationItems: { status: "available", value: 1 },
  unreadOccurrences: { status: "available", value: 48 },
  activePersistentConditions: { status: "unsupported", value: null, reason: "no_qualified_source" },
  activeCriticalConditions: { status: "unsupported", value: null, reason: "no_qualified_source" },
  rnCoverageActiveConditions: { status: "unavailable", value: null, reason: "source_unavailable" },
  outstandingAcknowledgments: { status: "unsupported", value: null, reason: "no_qualified_source" },
  actionableWork: { status: "unsupported", value: null, reason: "no_qualified_source" },
};

function makeClient(counterResponse: unknown = availableCounters) {
  return {
    GET: vi.fn(async (path: string) =>
      path === "/api/v1/attention/counters"
        ? { data: counterResponse, error: undefined }
        : { data: { items: [rnGroup], next_cursor: null, has_more: false }, error: undefined },
    ),
    POST: vi.fn(async () => ({ data: undefined, error: undefined, response: new Response() })),
  } as unknown as ApiClient;
}

function Location(): JSX.Element {
  const location = useLocation();
  return <output aria-label="location">{`${location.pathname}${location.search}`}</output>;
}

function mount(client: ApiClient) {
  render(
    <MemoryRouter>
      <ApiClientProvider client={client}>
        <SessionProvider session={session}>
          <AlertInboxProvider>
            <NotificationBell />
            <Location />
          </AlertInboxProvider>
        </SessionProvider>
      </ApiClientProvider>
    </MemoryRouter>,
  );
}

describe("global notification bell", () => {
  it("uses the authoritative presentation count and shows one grouped preview", async () => {
    const client = makeClient();
    mount(client);
    const trigger = await screen.findByRole("button", { name: "1 unread notification" });
    expect(trigger.textContent).toContain("1");
    fireEvent.click(trigger);
    expect(await screen.findByText("48 recorded notifications")).toBeTruthy();
    expect(screen.getAllByText("RN coverage status unavailable").length).toBe(1);
    expect(screen.getByText("IPU North")).toBeTruthy();
    expect(screen.queryByText(/All clear|caught up/i)).toBeNull();
  });

  it("opens the item's safe destination and marks the item read", async () => {
    const client = makeClient();
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "1 unread notification" }));
    fireEvent.click(await screen.findByRole("button", { name: /RN coverage status unavailable/ }));
    await waitFor(() => expect(screen.getByLabelText("location").textContent).toBe("/ipu"));
    expect(client.POST).toHaveBeenCalledWith("/api/v1/attention/{id}/read", {
      params: { path: { id: "rn-episode-1" } },
    });
  });

  it("shows a verified RN condition indicator separately from unread activity", async () => {
    const counters = {
      ...availableCounters,
      rnCoverageActiveConditions: { status: "available" as const, value: 1 },
    };
    mount(makeClient(counters));
    const trigger = await screen.findByRole("button", { name: "1 unread notification" });
    expect(screen.getByText("RN 1")).toBeTruthy();
    fireEvent.click(trigger);
    expect(
      await screen.findByText(
        "1 verified active RN coverage condition visible to you. Separate from unread notifications.",
      ),
    ).toBeTruthy();
  });

  it("does not turn an unavailable unread counter into zero or an all-clear message", async () => {
    const unavailable = {
      ...availableCounters,
      unreadPresentationItems: { status: "unavailable", value: null, reason: "source_unavailable" },
    };
    const client = makeClient(unavailable);
    mount(client);
    const trigger = await screen.findByRole("button", {
      name: "Notifications, unread count unavailable",
    });
    fireEvent.click(trigger);
    expect(await screen.findByText("Unread count unavailable")).toBeTruthy();
    expect(screen.queryByText(/You're all caught up|All clear|0 unread/i)).toBeNull();
  });
});
