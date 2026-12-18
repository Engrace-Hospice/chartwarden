import { readFileSync } from "node:fs";
import type { AttentionCounter } from "@chartwarden/messaging";
import { type ApiClient, ApiClientProvider } from "@chartwarden/ui";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AlertInboxProvider, type AttentionInboxItem } from "../../shell/alert-inbox";
import { type Session, SessionProvider } from "../../shell/session";
import { NotificationsInbox } from "./notifications-inbox";
import { REVIEW_FIXTURE } from "./review-test-fixture";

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

function attentionItem(
  id: string,
  options: {
    summary?: string;
    eventType?: string;
    category?: AttentionInboxItem["category"];
    severity?: AttentionInboxItem["severity"];
    unread?: boolean;
    deepLink?: string | null;
    rnCoverage?: AttentionInboxItem["rnCoverage"];
  } = {},
): AttentionInboxItem {
  const unread = options.unread ?? true;
  const occurredAt = "2026-10-10T08:00:00.000Z";
  return {
    id,
    kind: "alert",
    presentationKind: "individual",
    eventType: options.eventType ?? "m20.safety.coverage_gap_detected",
    qualification: "conservative_default",
    semantics: null,
    summary: options.summary ?? `Summary ${id}`,
    deepLink: options.deepLink === undefined ? "/safety" : options.deepLink,
    severity: options.severity ?? "info",
    priority: { kind: "unassigned" },
    firstOccurredAt: occurredAt,
    lastOccurredAt: occurredAt,
    occurrenceCount: 1,
    unreadOccurrenceCount: unread ? 1 : 0,
    isUnread: unread,
    lifecycle: { state: "not_applicable", owner: null },
    ...(options.rnCoverage ? { rnCoverage: options.rnCoverage } : {}),
    acknowledgment: "unknown",
    actionOwnership: { kind: "none" },
    safety: { protectedWorkflow: false, groupingAllowed: true },
    technicalEventId: id,
    category: options.category ?? "field_safety",
    deliveryStatus: "delivered",
    createdAt: occurredAt,
  };
}

const attentionCounters = (
  unread = 0,
  rnCoverageActiveConditions: AttentionCounter = {
    status: "unavailable",
    value: null,
    reason: "source_unavailable",
  },
) => ({
  unreadPresentationItems: { status: "available" as const, value: unread },
  unreadOccurrences: { status: "available" as const, value: unread },
  activePersistentConditions: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
  activeCriticalConditions: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
  rnCoverageActiveConditions,
  outstandingAcknowledgments: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
  actionableWork: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
});

function attentionGet(
  items: readonly AttentionInboxItem[],
  counters = attentionCounters(items.filter((item) => item.isUnread).length),
) {
  return async (path: string, options?: { params?: { query?: { filter?: string } } }) => {
    if (path === "/api/v1/attention/counters") {
      return { data: counters };
    }
    if (path === "/api/v1/attention") {
      const filter = options?.params?.query?.filter ?? "all";
      const scoped =
        filter === "mentions"
          ? items.filter((item) => item.eventType === "m36.message.mentioned")
          : filter === "unread"
            ? items.filter((item) => item.isUnread)
            : filter === "important"
              ? items.filter((item) => item.severity !== "info")
              : items;
      return { data: { items: scoped, next_cursor: null, has_more: false }, error: undefined };
    }
    if (path === "/api/v1/attention/{id}") {
      const id = (options as { params?: { path?: { id?: string } } } | undefined)?.params?.path?.id;
      const item = items.find((candidate) => candidate.id === id);
      return item ? { data: { item }, error: undefined } : { error: { code: "NOT_FOUND" } };
    }
    if (path === "/api/v1/attention/{id}/history") {
      return { data: { occurrences: [], next_cursor: null, has_more: false }, error: undefined };
    }
    return { data: undefined, error: undefined };
  };
}

function mountNotifications(
  items: readonly AttentionInboxItem[],
  url = "/notifications",
  counters = attentionCounters(items.filter((item) => item.isUnread).length),
) {
  const client = {
    GET: vi.fn(attentionGet(items, counters)),
    POST: vi.fn(async () => ({ data: undefined, error: undefined })),
  } as unknown as ApiClient;
  render(
    <MemoryRouter initialEntries={[url]}>
      <ApiClientProvider client={client}>
        <SessionProvider session={session}>
          <AlertInboxProvider>
            <NotificationsInbox />
          </AlertInboxProvider>
        </SessionProvider>
      </ApiClientProvider>
    </MemoryRouter>,
  );
  return client;
}

describe("Notifications inbox labels", () => {
  it("shows only structured message alerts in the Mentions tab", async () => {
    const items = [
      attentionItem("mention-1", {
        eventType: "m36.message.mentioned",
        category: "clinical_routine",
        summary: "You were mentioned in a secure conversation.",
        deepLink: "/messaging?channelId=channel-1&messageId=message-1",
      }),
      attentionItem("other-1", {
        eventType: "m20.safety.coverage_gap_detected",
        severity: "critical",
        summary: "Other operational alert",
        deepLink: "/safety",
      }),
    ];
    const client = {
      GET: vi.fn(attentionGet(items)),
      POST: vi.fn(),
    } as unknown as ApiClient;

    render(
      <MemoryRouter>
        <ApiClientProvider client={client}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Other operational alert");
    fireEvent.click(screen.getByRole("tab", { name: "Mentions" }));
    expect(await screen.findByText("You were mentioned in a secure conversation.")).toBeTruthy();
    expect(screen.queryByText("Other operational alert")).toBeNull();
  });

  it("shows the safe server summary without exposing the internal event enum", async () => {
    const eventType = "m20.safety.coverage_gap_detected";
    const items = [
      attentionItem("alert-1", {
        eventType,
        summary: "Coverage needs attention.",
        severity: "critical",
      }),
    ];
    const client = {
      GET: vi.fn(attentionGet(items)),
      POST: vi.fn(),
    } as unknown as ApiClient;

    render(
      <MemoryRouter>
        <ApiClientProvider client={client}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Coverage needs attention.")).toBeTruthy();
    await waitFor(() => expect(client.GET).toHaveBeenCalled());
    expect(screen.queryByText(eventType)).toBeNull();
  });

  it("presents a mandatory M19 response with its source action and unavailable lifecycle", async () => {
    const item: AttentionInboxItem = {
      ...attentionItem("mandatory-escalation", {
        eventType: "m19.triage.mandatory_escalation_sla_breached",
        summary: "Mandatory response required: a triage escalation passed its response window.",
        severity: "critical",
        deepLink: "/triage/escalations",
      }),
      qualification: "qualified",
      semantics: ["action_required", "acknowledgment_required"],
      priority: { kind: "fixed", value: "critical" },
      lifecycle: { state: "unavailable", owner: "m19" },
      acknowledgment: "required",
      actionOwnership: { kind: "domain", owner: "m19" },
      safety: { protectedWorkflow: true, groupingAllowed: false },
    };
    const client = {
      GET: vi.fn(attentionGet([item])),
      POST: vi.fn(),
    } as unknown as ApiClient;

    render(
      <MemoryRouter>
        <ApiClientProvider client={client}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(item.summary)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(
      await screen.findByText("Acknowledgment required in its existing workflow"),
    ).toBeTruthy();
    expect(screen.getByText("Current status unavailable")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Open related workflow" })).toHaveLength(2);
    expect(screen.queryByText(item.eventType)).toBeNull();
  });

  // The redesigned feed uses shared classes and no inline styling on its own elements.
  it("styles through classes, not inline style attributes", async () => {
    const items = [
      attentionItem("unread-info", { severity: "info", unread: true }),
      attentionItem("read-critical", {
        severity: "critical",
        unread: false,
        deepLink: "https://example.com",
      }),
    ];
    const client = {
      GET: vi.fn(attentionGet(items)),
      POST: vi.fn(),
    } as unknown as ApiClient;

    const { container } = render(
      <MemoryRouter>
        <ApiClientProvider client={client}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Summary unread-info");
    const own = container.querySelectorAll('[class*="wx-attention"][style]');
    expect(own.length).toBe(0);
    const unread = container.querySelector("article.wx-attention-card.is-unread");
    const read = container.querySelector("article.wx-attention-card:not(.is-unread)");
    expect(unread).toBeTruthy();
    expect(read).toBeTruthy();
    expect(unread?.querySelector(".wx-attention-icon")?.className).toContain("is-info");
    expect(read?.querySelector(".wx-attention-icon")?.className).toContain("is-critical");
  });

  it("shows one grouped item with exact occurrence language and unavailable lifecycle", async () => {
    const group: AttentionInboxItem = {
      ...attentionItem("episode-1", {
        summary: "RN coverage status unavailable",
        severity: "critical",
        rnCoverage: {
          state: "unavailable",
          unitLabel: "IPU North",
          firstObservedAt: "2026-10-08T08:00:00.000Z",
          lastVerifiedAt: "2026-10-10T07:55:00.000Z",
          resolvedAt: null,
          lastKnownCoverage: "uncovered",
        },
      }),
      presentationKind: "group",
      eventType: "m37.shift.rn_uncovered",
      qualification: "qualified",
      occurrenceCount: 48,
      unreadOccurrenceCount: 48,
      firstOccurredAt: "2026-10-08T08:00:00.000Z",
      lastOccurredAt: "2026-10-10T08:00:00.000Z",
      lifecycle: { state: "unavailable", owner: "m37" },
      technicalEventId: null,
    };
    mountNotifications([group]);
    await screen.findByText("RN coverage status unavailable");
    expect(await screen.findByText("48 recorded notifications")).toBeTruthy();
    expect(screen.getByText("Current coverage: unverified")).toBeTruthy();
    expect(screen.getAllByText("IPU North").length).toBeGreaterThan(0);
    expect(screen.getByText(/last verified uncovered/i)).toBeTruthy();
    expect(screen.getAllByRole("article").length).toBe(1);
    expect(screen.queryByText(/reminders sent/i)).toBeNull();
  });

  it("keeps verified active and confirmed resolved RN conditions distinct from read state", async () => {
    const active: AttentionInboxItem = {
      ...attentionItem("episode-active", {
        summary: "RN coverage gap",
        unread: false,
        severity: "critical",
        rnCoverage: {
          state: "active",
          unitLabel: "IPU North",
          firstObservedAt: "2026-10-08T08:00:00.000Z",
          lastVerifiedAt: "2026-10-10T07:55:00.000Z",
          resolvedAt: null,
          lastKnownCoverage: "uncovered",
        },
      }),
      presentationKind: "group",
      eventType: "m37.shift.rn_uncovered",
      qualification: "qualified",
      lifecycle: { state: "active", owner: "m37" },
      technicalEventId: null,
    };
    const resolved: AttentionInboxItem = {
      ...active,
      id: "episode-resolved",
      summary: "RN coverage restored",
      lifecycle: { state: "resolved", owner: "m37" },
      rnCoverage: {
        ...active.rnCoverage!,
        state: "resolved",
        resolvedAt: "2026-10-10T08:15:00.000Z",
        lastKnownCoverage: "recovered",
      },
    };
    mountNotifications(
      [active, resolved],
      "/notifications",
      attentionCounters(0, { status: "available", value: 1 }),
    );
    await screen.findByText("RN coverage gap");
    expect(screen.getByText("Current coverage: verified uncovered")).toBeTruthy();
    expect(screen.getByText("RN coverage restored")).toBeTruthy();
    expect(screen.getByText(/1 verified active RN coverage condition visible to you/)).toBeTruthy();
    expect(
      screen.getByText(/0 unread notification items|No unread notification items/),
    ).toBeTruthy();
  });

  it("loads group history only on request and leaves read state unchanged", async () => {
    const group: AttentionInboxItem = {
      ...attentionItem("episode-1", { summary: "RN coverage unavailable", severity: "critical" }),
      presentationKind: "group",
      eventType: "m37.shift.rn_uncovered",
      qualification: "qualified",
      occurrenceCount: 2,
      unreadOccurrenceCount: 2,
      lifecycle: { state: "unavailable", owner: "m37" },
      technicalEventId: null,
    };
    const client = mountNotifications([group]);
    fireEvent.click(await screen.findByRole("button", { name: "View history" }));
    await screen.findByText("Occurrence history");
    const historyReads = () =>
      (client.GET as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([path]) => path === "/api/v1/attention/{id}/history",
      ).length;
    expect(historyReads()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Load history" }));
    expect(await screen.findByText("No recorded history is available.")).toBeTruthy();
    expect(historyReads()).toBe(1);
    expect(client.POST).not.toHaveBeenCalled();
  });

  it("loads group history with the server cursor", async () => {
    const group: AttentionInboxItem = {
      ...attentionItem("episode-2", { summary: "RN coverage unavailable", severity: "critical" }),
      presentationKind: "group",
      eventType: "m37.shift.rn_uncovered",
      qualification: "qualified",
      occurrenceCount: 2,
      unreadOccurrenceCount: 2,
      lifecycle: { state: "unavailable", owner: "m37" },
      technicalEventId: null,
    };
    const getBase = attentionGet([group]);
    const first = {
      alertId: "occurrence-1",
      eventType: group.eventType,
      severity: "critical" as const,
      occurredAt: "2026-10-10T08:00:00.000Z",
      readAt: null,
      summary: "Coverage notification recorded.",
      deepLink: "/ipu",
      occurrenceKind: "notification" as const,
    };
    const second = {
      ...first,
      alertId: "occurrence-2",
      occurredAt: "2026-10-10T09:00:00.000Z",
      summary: "Second coverage notification.",
    };
    const client = {
      GET: vi.fn(
        async (
          path: string,
          options?: {
            params?: { query?: { filter?: string; cursor?: string }; path?: { id?: string } };
          },
        ) => {
          if (path === "/api/v1/attention/{id}/history") {
            return options?.params?.query?.cursor
              ? {
                  data: { occurrences: [second], next_cursor: null, has_more: false },
                  error: undefined,
                }
              : {
                  data: { occurrences: [first], next_cursor: "history-next", has_more: true },
                  error: undefined,
                };
          }
          return getBase(path, options);
        },
      ),
      POST: vi.fn(),
    } as unknown as ApiClient;
    render(
      <MemoryRouter>
        <ApiClientProvider client={client}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "View history" }));
    fireEvent.click(await screen.findByRole("button", { name: "Load history" }));
    expect(await screen.findByText("Coverage notification recorded.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more history" }));
    expect(await screen.findByText("Second coverage notification.")).toBeTruthy();
    expect(client.GET).toHaveBeenCalledWith("/api/v1/attention/{id}/history", {
      params: { path: { id: "episode-2" }, query: { limit: 20, cursor: "history-next" } },
    });
  });

  it("marks a group read only after the explicit action", async () => {
    const group: AttentionInboxItem = {
      ...attentionItem("episode-read", {
        summary: "RN coverage unavailable",
        severity: "critical",
      }),
      presentationKind: "group",
      eventType: "m37.shift.rn_uncovered",
      qualification: "qualified",
      occurrenceCount: 3,
      unreadOccurrenceCount: 3,
      lifecycle: { state: "unavailable", owner: "m37" },
      technicalEventId: null,
    };
    const client = mountNotifications([group]);
    await screen.findByText("RN coverage unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await waitFor(() =>
      expect(client.POST).toHaveBeenCalledWith("/api/v1/attention/{id}/read", {
        params: { path: { id: "episode-read" } },
      }),
    );
  });

  it("uses the server cursor to load more notification items", async () => {
    const first = attentionItem("feed-first", { summary: "First notification" });
    const second = attentionItem("feed-second", { summary: "Second notification" });
    const getBase = attentionGet([first, second]);
    const client = {
      GET: vi.fn(
        async (
          path: string,
          options?: { params?: { query?: { filter?: string; cursor?: string } } },
        ) => {
          if (path === "/api/v1/attention" && options?.params?.query?.cursor) {
            return {
              data: { items: [second], next_cursor: null, has_more: false },
              error: undefined,
            };
          }
          if (path === "/api/v1/attention") {
            return {
              data: { items: [first], next_cursor: "feed-next", has_more: true },
              error: undefined,
            };
          }
          return getBase(path, options);
        },
      ),
      POST: vi.fn(),
    } as unknown as ApiClient;
    render(
      <MemoryRouter>
        <ApiClientProvider client={client}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("First notification")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more notifications" }));
    expect(await screen.findByText("Second notification")).toBeTruthy();
    expect(client.GET).toHaveBeenCalledWith("/api/v1/attention", {
      params: { query: { filter: "all", limit: 20, cursor: "feed-next" } },
    });
  });
});

describe("Notifications inbox accessibility", () => {
  const css = readFileSync("apps/web/src/modules/36-messaging/notifications-inbox.css", "utf8");
  async function renderInbox(
    items = [attentionItem("unread-one"), attentionItem("read-one", { unread: false })],
  ) {
    const client = mountNotifications(items);
    await screen.findByText("Summary unread-one");
    return client;
  }
  const rowOf = (summary: string) => screen.getByText(summary).closest("article") as HTMLElement;

  it("exposes unread state as text, not colour alone, and hides the dot from AT", async () => {
    await renderInbox();
    const unreadRow = rowOf("Summary unread-one");
    expect(within(unreadRow).getByText("Unread")).toBeTruthy();
    expect(within(rowOf("Summary read-one")).queryByText("Unread")).toBeNull();
    const dot = unreadRow.querySelector(".wx-attention-unread-label > span");
    expect(dot?.getAttribute("aria-hidden")).toBe("true");
    expect(dot?.hasAttribute("aria-label")).toBe(false);
  });

  it("makes notification details keyboard reachable and operable", async () => {
    await renderInbox();
    const user = userEvent.setup();
    const row = rowOf("Summary unread-one");
    const details = within(row).getByRole("button", { name: "Details" });
    details.focus();
    expect(document.activeElement).toBe(details);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("complementary", { name: "Notification details" })).toBeTruthy();
  });

  it("gives notification actions a visible focus ring", () => {
    expect(css).toMatch(/\.wx-attention-card button:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });

  it("sizes Mark read as a 44px touch target", async () => {
    await renderInbox();
    const button = screen.getByRole("button", { name: "Mark read" });
    expect(button).toBeTruthy();
    expect(css).toMatch(/\.wx-attention-actions button\s*\{[^}]*min-height:\s*2\.75rem/);
  });
});

// WP 3.4: the Tasks tab is the real "My tasks" list; with tasks off it says so, and `?tab=tasks` (the alert and tile
// deep link) opens it.
describe("Notifications inbox Tasks tab", () => {
  const TASK_ROW = {
    id: "t1",
    message_id: "m1",
    channel_id: "c1",
    patient_id: null,
    created_by: "u2",
    assignee_id: "user-1",
    assignee_display_name: "Test User",
    created_by_display_name: "Sam Lead",
    due_at: null,
    status: "open",
    clinical_concern: false,
    closed_reason: null,
    needs_owner: false,
    overdue: false,
    created_at: "2026-10-14T08:00:00.000Z",
    updated_at: "2026-10-14T08:00:00.000Z",
    allowed_actions: ["accept"],
  };

  function mountTasks(enabled: boolean, url = "/notifications", post: unknown = vi.fn()) {
    const GET = vi.fn(
      async (path: string, options?: { params?: { query?: { filter?: string } } }) =>
        path === "/api/v1/messaging/tasks"
          ? { data: { enabled, tasks: enabled ? [TASK_ROW] : [] } }
          : path.startsWith("/api/v1/attention")
            ? attentionGet([])(path, options)
            : { data: { alerts: [] } },
    );
    const client = { GET, POST: post } as unknown as ApiClient;
    render(
      <MemoryRouter initialEntries={[url]}>
        <ApiClientProvider client={client}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );
    return GET;
  }
  const taskReads = (GET: ReturnType<typeof vi.fn>) =>
    GET.mock.calls.filter(([path]) => path === "/api/v1/messaging/tasks").length;

  it("opens the Tasks tab with one read, and tab switches do not re-read", async () => {
    const GET = mountTasks(true);
    fireEvent.click(await screen.findByRole("tab", { name: "Tasks (1)" }));
    await screen.findByRole("button", { name: "Accept" });
    fireEvent.click(screen.getByRole("tab", { name: "Mentions" }));
    fireEvent.click(screen.getByRole("tab", { name: "Tasks (1)" }));
    await screen.findByRole("button", { name: "Accept" });
    expect(taskReads(GET)).toBe(1);
  });

  it("drops the count on the tab after a task leaves the active list", async () => {
    const post = vi.fn().mockResolvedValue({
      data: { task: { ...TASK_ROW, status: "done", allowed_actions: [] } },
      response: { status: 200 },
    });
    mountTasks(true, "/notifications?tab=tasks", post);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    await screen.findByRole("tab", { name: "Tasks (0)" });
  });

  it("lists the caller's tasks, with the count on the tab", async () => {
    mountTasks(true);
    expect(await screen.findByRole("tab", { name: "Tasks (1)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Tasks (1)" }));
    expect(await screen.findByRole("button", { name: "Accept" })).toBeTruthy();
    expect(screen.queryByText(/arrives with the Tasks module/)).toBeNull();
  });

  it("opens on the Tasks tab from ?tab=tasks", async () => {
    mountTasks(true, "/notifications?tab=tasks");
    expect(await screen.findByRole("heading", { name: "My tasks" })).toBeTruthy();
  });

  it("says plainly that tasks are off for the organization", async () => {
    mountTasks(false);
    fireEvent.click(await screen.findByRole("tab", { name: "Tasks" }));
    expect(await screen.findByText(/not turned on/)).toBeTruthy();
  });
});

// WP 3.5: the Handoffs tab exists only while the list route says the tenant has handoffs on (a failed read is off), and
// `?tab=handoffs` (the alert deep link) opens it.
describe("Notifications inbox Handoffs tab", () => {
  const ROW = {
    id: "h1",
    from_user_id: "u2",
    from_display_name: "Sam Lead",
    to_user_id: "user-1",
    to_display_name: "Test User",
    state: "offered",
    offered_at: "2026-10-14T08:00:00.000Z",
    expires_at: "2099-10-14T12:00:00.000Z",
    accepted_at: null,
    closed_at: null,
    closed_reason: null,
    needs_attention: false,
    patient_count: 1,
    item_counts: { pending: 1, accepted: 0, declined: 0, expired: 0, cancelled: 0 },
    allowed_actions: ["accept", "decline"],
  };

  function mountHandoffs(handoffsAnswer: unknown, url = "/notifications") {
    const GET = vi.fn(
      async (path: string, options?: { params?: { query?: { filter?: string } } }) => {
        if (path === "/api/v1/messaging/handoffs") {
          if (handoffsAnswer instanceof Error) throw handoffsAnswer;
          return handoffsAnswer;
        }
        if (path.startsWith("/api/v1/attention")) return attentionGet([])(path, options);
        return { data: { alerts: [] } };
      },
    );
    render(
      <MemoryRouter initialEntries={[url]}>
        <ApiClientProvider client={{ GET, POST: vi.fn() } as unknown as ApiClient}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );
    return GET;
  }

  it("shows the tab with the incoming count and lists the handoffs", async () => {
    mountHandoffs({ data: { enabled: true, handoffs: [ROW] } });
    fireEvent.click(await screen.findByRole("tab", { name: "Handoffs (1)" }));
    expect(await screen.findByRole("button", { name: "Review" })).toBeTruthy();
  });

  it("opens on the Handoffs tab from ?tab=handoffs", async () => {
    mountHandoffs({ data: { enabled: true, handoffs: [ROW] } }, "/notifications?tab=handoffs");
    expect(await screen.findByRole("heading", { name: "Handoffs" })).toBeTruthy();
  });

  it("has no Handoffs tab while the tenant flag is off, even for a deep link", async () => {
    const GET = mountHandoffs(
      { data: { enabled: false, handoffs: [] } },
      "/notifications?tab=handoffs",
    );
    await screen.findByRole("tab", { name: "Mentions" });
    await waitFor(() =>
      expect(GET).toHaveBeenCalledWith("/api/v1/messaging/handoffs", expect.anything()),
    );
    expect(screen.queryByRole("tab", { name: /Handoffs/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Handoffs" })).toBeNull();
  });

  it.each([
    ["an error answer", { error: {}, response: { status: 500 } }],
    ["a rejected read", new Error("down")],
  ])("has no Handoffs tab after %s", async (_name, answer) => {
    const GET = mountHandoffs(answer);
    await screen.findByRole("tab", { name: "Mentions" });
    await waitFor(() =>
      expect(GET).toHaveBeenCalledWith("/api/v1/messaging/handoffs", expect.anything()),
    );
    expect(screen.queryByRole("tab", { name: /Handoffs/ })).toBeNull();
  });
});

// WP 3.8: the Review tab exists only while the review list answers enabled:true (any refusal or failure hides it, even for
// a deep link), carries the open count, and `?tab=review` (the supervisor alert deep link) opens it.
describe("Notifications inbox Review tab", () => {
  /** `reviewAnswer` may be a SEQUENCE (an array of answers; the last one repeats) to model a re-read that differs. */
  function mountReview(reviewAnswer: unknown, url = "/notifications") {
    let reads = 0;
    const GET = vi.fn(
      async (path: string, options?: { params?: { query?: { filter?: string } } }) => {
        if (path === "/api/v1/messaging/review-items") {
          const answer = Array.isArray(reviewAnswer)
            ? reviewAnswer[Math.min(reads++, reviewAnswer.length - 1)]
            : reviewAnswer;
          if (answer instanceof Error) throw answer;
          return answer;
        }
        if (path.startsWith("/api/v1/attention")) return attentionGet([])(path, options);
        return { data: { alerts: [] } };
      },
    );
    render(
      <MemoryRouter initialEntries={[url]}>
        <ApiClientProvider client={{ GET, POST: vi.fn() } as unknown as ApiClient}>
          <SessionProvider session={session}>
            <AlertInboxProvider>
              <NotificationsInbox />
            </AlertInboxProvider>
          </SessionProvider>
        </ApiClientProvider>
      </MemoryRouter>,
    );
    return GET;
  }

  it("shows the tab with the open count and lists the queue", async () => {
    mountReview({ data: { enabled: true, items: [REVIEW_FIXTURE] } });
    fireEvent.click(await screen.findByRole("tab", { name: "Review (1)" }));
    expect(await screen.findByRole("button", { name: "Close task" })).toBeTruthy();
  });

  it("opens on the Review tab from ?tab=review", async () => {
    mountReview({ data: { enabled: true, items: [REVIEW_FIXTURE] } }, "/notifications?tab=review");
    expect(await screen.findByRole("heading", { name: "Lifecycle review" })).toBeTruthy();
  });

  it("has no Review tab while the tenant flag is off, even for a deep link", async () => {
    const GET = mountReview({ data: { enabled: false, items: [] } }, "/notifications?tab=review");
    await screen.findByRole("tab", { name: "Mentions" });
    await waitFor(() =>
      expect(GET).toHaveBeenCalledWith("/api/v1/messaging/review-items", expect.anything()),
    );
    expect(screen.queryByRole("tab", { name: /Review/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Lifecycle review" })).toBeNull();
  });

  it("drops the Review tab when a later re-read answers enabled:false (the tenant turned the queue off)", async () => {
    const GET = mountReview(
      [
        { data: { enabled: true, items: [REVIEW_FIXTURE] } },
        { data: { enabled: false, items: [] } },
      ],
      "/notifications?tab=review",
    );
    await screen.findByRole("tab", { name: "Mentions" });
    await waitFor(() =>
      expect(
        GET.mock.calls.filter(([p]) => p === "/api/v1/messaging/review-items").length,
      ).toBeGreaterThanOrEqual(2),
    );
    await waitFor(() => expect(screen.queryByRole("tab", { name: /Review/ })).toBeNull());
    expect(screen.queryByRole("heading", { name: "Lifecycle review" })).toBeNull();
  });

  it.each([
    ["a 401", { error: {}, response: { status: 401 } }],
    ["a 403", { error: {}, response: { status: 403 } }],
    ["a 404", { error: {}, response: { status: 404 } }],
    ["a 500", { error: {}, response: { status: 500 } }],
    ["a rejected read", new Error("down")],
  ])("has no Review tab after %s", async (_name, answer) => {
    const GET = mountReview(answer, "/notifications?tab=review");
    await screen.findByRole("tab", { name: "Mentions" });
    await waitFor(() =>
      expect(GET).toHaveBeenCalledWith("/api/v1/messaging/review-items", expect.anything()),
    );
    expect(screen.queryByRole("tab", { name: /Review/ })).toBeNull();
  });
});
