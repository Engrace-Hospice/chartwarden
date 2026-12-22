import { type ApiClient, ApiClientProvider } from "@chartwarden/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type JSX, useState } from "react";
import type { NavigateFunction } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
  AlertInboxProvider,
  type AttentionInboxItem,
  isInternalAlertDeepLink,
  useAlertInbox,
} from "./alert-inbox";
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

const unreadItem: AttentionInboxItem = {
  id: "alert-1",
  kind: "alert",
  presentationKind: "individual",
  eventType: "m20.field_safety.escalated",
  qualification: "conservative_default",
  semantics: null,
  summary: "A field clinician's overdue safety check-in has escalated.",
  deepLink: "/safety",
  severity: "critical",
  priority: { kind: "unassigned" },
  firstOccurredAt: "2026-10-07T00:00:00.000Z",
  lastOccurredAt: "2026-10-07T00:00:00.000Z",
  occurrenceCount: 1,
  unreadOccurrenceCount: 1,
  isUnread: true,
  lifecycle: { state: "not_applicable", owner: null },
  acknowledgment: "unknown",
  actionOwnership: { kind: "none" },
  safety: { protectedWorkflow: false, groupingAllowed: true },
  technicalEventId: "alert-1",
  category: "field_safety",
  deliveryStatus: "delivered",
  createdAt: "2026-10-07T00:00:00.000Z",
};

const counters = (unread: number) => ({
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
  rnCoverageActiveConditions: {
    status: "unavailable" as const,
    value: null,
    reason: "source_unavailable" as const,
  },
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

function attentionResult(items: readonly AttentionInboxItem[], nextCursor: string | null = null) {
  return { items, next_cursor: nextCursor, has_more: nextCursor !== null };
}

function sessionWrapper(children: JSX.Element): JSX.Element {
  return (
    <SessionProvider session={session}>
      <AlertInboxProvider>{children}</AlertInboxProvider>
    </SessionProvider>
  );
}

function Harness({
  alert,
  navigate,
}: {
  alert: AttentionInboxItem;
  navigate: NavigateFunction;
}): JSX.Element {
  const { activateAttention, markRead } = useAlertInbox();
  return (
    <>
      <button type="button" onClick={() => activateAttention(alert, navigate)}>
        Activate
      </button>
      <button type="button" onClick={() => void markRead(alert)}>
        Mark read
      </button>
    </>
  );
}

function mount(alert: AttentionInboxItem) {
  const api = {
    GET: vi.fn(async (path: string) =>
      path === "/api/v1/attention/counters"
        ? { data: counters(1), error: undefined }
        : { data: attentionResult([alert]), error: undefined },
    ),
    POST: vi.fn(async () => ({ data: undefined, error: undefined, response: new Response() })),
  } as unknown as ApiClient;
  const navigate = vi.fn() as unknown as NavigateFunction;
  render(
    <ApiClientProvider client={api}>
      {sessionWrapper(<Harness alert={alert} navigate={navigate} />)}
    </ApiClientProvider>,
  );
  return { api, navigate };
}

describe("shared attention activation", () => {
  it("marks an unread linked notification in the background and navigates immediately", async () => {
    const { api, navigate } = mount(unreadItem);
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    expect(navigate).toHaveBeenCalledWith("/safety");
    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith("/api/v1/attention/{id}/read", {
        params: { path: { id: "alert-1" } },
      }),
    );
  });

  it("does not send a duplicate receipt for a read notification", () => {
    const { api, navigate } = mount({ ...unreadItem, isUnread: false, unreadOccurrenceCount: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    expect(navigate).toHaveBeenCalledWith("/safety");
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("opens the attention detail route when a notification has no destination", () => {
    const { api, navigate } = mount({ ...unreadItem, deepLink: null });
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    expect(navigate).toHaveBeenCalledWith("/notifications?attentionId=alert-1");
    expect(api.POST).toHaveBeenCalled();
  });

  it.each(["https://example.com", "//example.com", "javascript:alert(1)"])(
    "does not navigate to an unsafe deep link: %s",
    (deepLink) => {
      const { navigate } = mount({
        ...unreadItem,
        isUnread: false,
        unreadOccurrenceCount: 0,
        deepLink,
      });
      fireEvent.click(screen.getByRole("button", { name: "Activate" }));
      expect(navigate).toHaveBeenCalledWith("/notifications?attentionId=alert-1");
    },
  );
});

function FreshnessHarness(): JSX.Element {
  const { feeds, unreadCount, load } = useAlertInbox();
  return (
    <>
      <output aria-label="alert count">{feeds.all.items?.length ?? "loading"}</output>
      <output aria-label="unread count">{unreadCount ?? "unavailable"}</output>
      <button type="button" onClick={() => void load("all")}>
        Refresh
      </button>
    </>
  );
}

function BulkReadHarness(): JSX.Element {
  const { unreadCount, markAllRead } = useAlertInbox();
  const [result, setResult] = useState("pending");
  return (
    <>
      <output aria-label="unread count">{unreadCount ?? "unavailable"}</output>
      <output aria-label="bulk result">{result}</output>
      <button type="button" onClick={() => void markAllRead().then((ok) => setResult(String(ok)))}>
        Mark all
      </button>
    </>
  );
}

function DetailRequestHarness({
  capture,
}: {
  capture: (request: Promise<AttentionInboxItem | null>) => void;
}): JSX.Element {
  const { getDetail } = useAlertInbox();
  return (
    <button type="button" onClick={() => capture(getDetail("alert-1"))}>
      Load detail
    </button>
  );
}

function ScopedDetailHarness({
  capture,
}: {
  capture: (request: Promise<AttentionInboxItem | null>) => void;
}): JSX.Element {
  const [activeSession, setActiveSession] = useState(session);
  return (
    <>
      <button type="button" onClick={() => setActiveSession({ ...session, userId: "user-2" })}>
        Switch user
      </button>
      <SessionProvider session={activeSession}>
        <AlertInboxProvider>
          <DetailRequestHarness capture={capture} />
        </AlertInboxProvider>
      </SessionProvider>
    </>
  );
}

describe("shared attention freshness and counters", () => {
  it("uses the authoritative unread presentation counter rather than the loaded page size", async () => {
    const group = {
      ...unreadItem,
      id: "rn-episode-1",
      presentationKind: "group" as const,
      eventType: "m37.shift.rn_uncovered",
      summary: "RN coverage unavailable",
      occurrenceCount: 48,
      unreadOccurrenceCount: 48,
      lifecycle: { state: "unavailable" as const, owner: "m37" },
      safety: { protectedWorkflow: false, groupingAllowed: true },
    };
    const api = {
      GET: vi.fn(async (path: string) =>
        path === "/api/v1/attention/counters"
          ? { data: counters(1), error: undefined }
          : { data: attentionResult([group]), error: undefined },
      ),
      POST: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiClientProvider client={api}>
        <SessionProvider session={session}>
          <AlertInboxProvider>
            <FreshnessHarness />
          </AlertInboxProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText("alert count").textContent).toBe("1"));
    expect(screen.getByLabelText("unread count").textContent).toBe("1");
  });

  it("retains cached items when a background refresh fails", async () => {
    let itemRequest = 0;
    const api = {
      GET: vi.fn(async (path: string) => {
        if (path === "/api/v1/attention/counters") return { data: counters(1), error: undefined };
        itemRequest += 1;
        return itemRequest === 1
          ? { data: attentionResult([unreadItem]), error: undefined }
          : { data: undefined, error: { code: "NETWORK" } };
      }),
      POST: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiClientProvider client={api}>
        <SessionProvider session={session}>
          <AlertInboxProvider>
            <FreshnessHarness />
          </AlertInboxProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText("alert count").textContent).toBe("1"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(itemRequest).toBe(2));
    expect(screen.getByLabelText("alert count").textContent).toBe("1");
  });

  it("uses snapshot bulk read and preserves a notification that arrives after the snapshot", async () => {
    let currentItems = [unreadItem];
    let unread = 1;
    const api = {
      GET: vi.fn(async (path: string) =>
        path === "/api/v1/attention/counters"
          ? { data: counters(unread), error: undefined }
          : { data: attentionResult(currentItems), error: undefined },
      ),
      POST: vi.fn(async (path: string) => {
        if (path === "/api/v1/attention/read-all") {
          currentItems = [
            { ...unreadItem, isUnread: false, unreadOccurrenceCount: 0 },
            { ...unreadItem, id: "alert-after-snapshot" },
          ];
          unread = 1;
        }
        return { data: undefined, error: undefined };
      }),
    } as unknown as ApiClient;
    render(
      <ApiClientProvider client={api}>
        <SessionProvider session={session}>
          <AlertInboxProvider>
            <BulkReadHarness />
          </AlertInboxProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText("unread count").textContent).toBe("1"));
    fireEvent.click(screen.getByRole("button", { name: "Mark all" }));
    await waitFor(() => expect(screen.getByLabelText("bulk result").textContent).toBe("true"));
    expect(api.POST).toHaveBeenCalledWith("/api/v1/attention/read-all");
    expect(screen.getByLabelText("unread count").textContent).toBe("1");
  });

  it("ignores a notification detail response from the previous user scope", async () => {
    let resolveOld!: (value: { data: { item: AttentionInboxItem }; error: undefined }) => void;
    const oldResponse = new Promise<{ data: { item: AttentionInboxItem }; error: undefined }>(
      (resolve) => {
        resolveOld = resolve;
      },
    );
    let detailReads = 0;
    const currentUserItem = { ...unreadItem, summary: "Current user's notification" };
    const api = {
      GET: vi.fn(async (path: string) => {
        if (path === "/api/v1/attention/counters") return { data: counters(1), error: undefined };
        if (path === "/api/v1/attention/{id}") {
          detailReads += 1;
          return detailReads === 1
            ? oldResponse
            : { data: { item: currentUserItem }, error: undefined };
        }
        return { data: attentionResult([unreadItem]), error: undefined };
      }),
      POST: vi.fn(),
    } as unknown as ApiClient;
    const requests: Promise<AttentionInboxItem | null>[] = [];
    render(
      <ApiClientProvider client={api}>
        <ScopedDetailHarness capture={(request) => requests.push(request)} />
      </ApiClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Load detail" }));
    const oldRequest = requests[0];
    fireEvent.click(screen.getByRole("button", { name: "Switch user" }));
    fireEvent.click(screen.getByRole("button", { name: "Load detail" }));
    await waitFor(() => expect(requests.length).toBe(2));
    await expect(requests[1]).resolves.toMatchObject({ summary: "Current user's notification" });
    resolveOld({ data: { item: unreadItem }, error: undefined });
    await expect(oldRequest).resolves.toBeNull();
  });
});

describe("isInternalAlertDeepLink", () => {
  it.each(["/", "/ok/path", "/patients/p-1?tab=emar"])("accepts same-origin path %j", (link) => {
    expect(isInternalAlertDeepLink(link)).toBe(true);
  });
  it.each([
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\t\\evil.example",
    "\t//evil.example",
    "\u0000//evil.example",
    " //evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "evil",
    "",
    null,
  ])("rejects %j", (link) => {
    expect(isInternalAlertDeepLink(link)).toBe(false);
  });
});
