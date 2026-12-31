import { BACKGROUND_REQUEST_HEADERS, type operations, useApiClient } from "@chartwarden/ui";
import type { JSX, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { NavigateFunction } from "react-router-dom";
import { isOnboardingSession } from "./onboarding-stage";
import { useSessionState } from "./session";

/** One shared maintenance poll serves the shell bell and the full notification center. */
export const ALERT_INBOX_POLL_INTERVAL_MS = 60_000;
export const ATTENTION_PAGE_SIZE = 20;

type AttentionResponse =
  operations["getApiV1Attention"]["responses"][200]["content"]["application/json"];
export type AttentionInboxItem = AttentionResponse["items"][number];
export type AttentionInboxFilter = NonNullable<
  operations["getApiV1Attention"]["parameters"]["query"]
>["filter"];
type AttentionCounters =
  operations["getApiV1AttentionCounters"]["responses"][200]["content"]["application/json"];
type AttentionHistory =
  operations["getApiV1AttentionByIdHistory"]["responses"][200]["content"]["application/json"];

export interface AttentionFeed {
  readonly items: readonly AttentionInboxItem[] | null;
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly loadFailed: boolean;
}

type AttentionFeedMap = Record<NonNullable<AttentionInboxFilter>, AttentionFeed>;
type LoadOptions = {
  background?: boolean;
  activate?: boolean;
  includeCounters?: boolean;
};

interface AlertInboxContextValue {
  readonly feeds: AttentionFeedMap;
  readonly counters: AttentionCounters | null;
  readonly counterLoadFailed: boolean;
  readonly unreadCount: number | null;
  load: (filter?: AttentionInboxFilter, options?: LoadOptions) => Promise<void>;
  loadMore: (filter: AttentionInboxFilter) => Promise<void>;
  markRead: (item: AttentionInboxItem) => Promise<boolean>;
  markAllRead: () => Promise<boolean>;
  activateAttention: (item: AttentionInboxItem, navigate: NavigateFunction) => void;
  getDetail: (id: string) => Promise<AttentionInboxItem | null>;
  getHistory: (id: string, cursor?: string | null) => Promise<AttentionHistory | null>;
}

const emptyFeed = (): AttentionFeed => ({
  items: null,
  nextCursor: null,
  hasMore: false,
  loading: false,
  loadingMore: false,
  loadFailed: false,
});
const emptyFeeds = (): AttentionFeedMap => ({
  all: emptyFeed(),
  unread: emptyFeed(),
  important: emptyFeed(),
  mentions: emptyFeed(),
});
const AlertInboxContext = createContext<AlertInboxContextValue | null>(null);

/** Deep links are data, never instructions to leave the authenticated SPA. */
export function isInternalAlertDeepLink(deepLink: string | null): deepLink is string {
  return deepLink !== null && /^\/(?![/\\])/.test(deepLink.replace(/[\t\r\n]/g, ""));
}

export function AlertInboxProvider({ children }: { children: ReactNode }): JSX.Element {
  const client = useApiClient();
  const { session, status } = useSessionState();
  const [feeds, setFeeds] = useState<AttentionFeedMap>(emptyFeeds);
  const [counters, setCounters] = useState<AttentionCounters | null>(null);
  const [counterLoadFailed, setCounterLoadFailed] = useState(false);
  const markingRead = useRef(new Set<string>());
  const inFlight = useRef(new Map<string, Promise<void>>());
  const scopeRef = useRef<string | null>(null);
  const activeFilter = useRef<NonNullable<AttentionInboxFilter>>("all");
  const scope =
    status === "authenticated" && session ? `${session.organizationId}:${session.userId}` : null;
  const confined = isOnboardingSession(session);
  const feedsRef = useRef(feeds);

  const updateFeed = useCallback(
    (filter: NonNullable<AttentionInboxFilter>, update: (feed: AttentionFeed) => AttentionFeed) => {
      setFeeds((current) => {
        const next = { ...current, [filter]: update(current[filter]) };
        feedsRef.current = next;
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    scopeRef.current = scope;
    const initial = emptyFeeds();
    feedsRef.current = initial;
    setFeeds(initial);
    setCounters(null);
    setCounterLoadFailed(false);
    markingRead.current.clear();
    activeFilter.current = "all";
    inFlight.current.clear();
  }, [scope]);

  const loadCounters = useCallback(
    async (requestScope: string, background: boolean): Promise<void> => {
      try {
        const { data, error } = await client.GET("/api/v1/attention/counters", {
          ...(background ? { headers: BACKGROUND_REQUEST_HEADERS } : {}),
        });
        if (scopeRef.current !== requestScope) return;
        if (error || !data) {
          setCounterLoadFailed(true);
          return;
        }
        setCounters(data);
        setCounterLoadFailed(false);
      } catch {
        if (scopeRef.current === requestScope) setCounterLoadFailed(true);
      }
    },
    [client],
  );

  const load = useCallback(
    async (requestedFilter: AttentionInboxFilter = "all", options?: LoadOptions): Promise<void> => {
      if (scope === null || confined) return;
      const filter = requestedFilter ?? "all";
      if (options?.activate) activeFilter.current = filter;
      const requestScope = scope;
      const key = `feed:${filter}:first`;
      const existing = inFlight.current.get(key);
      if (existing) return existing;

      updateFeed(filter, (current) => ({
        ...current,
        loading: current.items === null,
        loadFailed: false,
      }));
      const request = (async () => {
        const params = { params: { query: { filter, limit: ATTENTION_PAGE_SIZE } } };
        const requestOptions = options?.background
          ? { ...params, headers: BACKGROUND_REQUEST_HEADERS }
          : params;
        const [feedResult] = await Promise.allSettled([
          client.GET("/api/v1/attention", requestOptions),
          options?.includeCounters === false
            ? Promise.resolve(undefined)
            : loadCounters(requestScope, options?.background ?? false),
        ]);
        if (scopeRef.current !== requestScope) return;

        if (feedResult.status === "rejected" || feedResult.value.error || !feedResult.value.data) {
          updateFeed(filter, (current) => ({
            ...current,
            loading: false,
            loadFailed: true,
          }));
          return;
        }

        const result = feedResult.value.data;
        updateFeed(filter, (current) => {
          const currentItems = current.items ?? [];
          const refreshedIds = new Set(result.items.map((item) => item.id));
          const items =
            options?.background && current.items !== null
              ? [...result.items, ...currentItems.filter((item) => !refreshedIds.has(item.id))]
              : result.items;
          return {
            items,
            nextCursor: result.next_cursor,
            hasMore: result.has_more,
            loading: false,
            loadingMore: false,
            loadFailed: false,
          };
        });
      })()
        .catch(() => {
          if (scopeRef.current === requestScope) {
            updateFeed(filter, (current) => ({ ...current, loading: false, loadFailed: true }));
          }
        })
        .finally(() => {
          if (inFlight.current.get(key) === request) inFlight.current.delete(key);
        });
      inFlight.current.set(key, request);
      return request;
    },
    [client, confined, loadCounters, scope, updateFeed],
  );

  const loadMore = useCallback(
    async (requestedFilter: AttentionInboxFilter): Promise<void> => {
      if (scope === null || confined) return;
      const filter = requestedFilter ?? "all";
      const feed = feedsRef.current[filter];
      if (!feed.hasMore || !feed.nextCursor || feed.loadingMore) return;
      const cursor = feed.nextCursor;
      const requestScope = scope;
      const key = `feed:${filter}:${cursor}`;
      const existing = inFlight.current.get(key);
      if (existing) return existing;
      updateFeed(filter, (current) => ({ ...current, loadingMore: true }));
      const request = (async () => {
        const { data, error } = await client.GET("/api/v1/attention", {
          params: { query: { filter, limit: ATTENTION_PAGE_SIZE, cursor } },
        });
        if (scopeRef.current !== requestScope) return;
        if (error || !data) {
          updateFeed(filter, (current) => ({ ...current, loadingMore: false, loadFailed: true }));
          return;
        }
        updateFeed(filter, (current) => {
          const byId = new Map((current.items ?? []).map((item) => [item.id, item]));
          for (const item of data.items) byId.set(item.id, item);
          return {
            ...current,
            items: [...byId.values()],
            nextCursor: data.next_cursor,
            hasMore: data.has_more,
            loadingMore: false,
            loadFailed: false,
          };
        });
      })()
        .catch(() => {
          if (scopeRef.current === requestScope) {
            updateFeed(filter, (current) => ({ ...current, loadingMore: false, loadFailed: true }));
          }
        })
        .finally(() => {
          if (inFlight.current.get(key) === request) inFlight.current.delete(key);
        });
      inFlight.current.set(key, request);
      return request;
    },
    [client, confined, scope, updateFeed],
  );

  const refreshVisibleFeeds = useCallback(
    (background: boolean) => {
      const selected = activeFilter.current;
      void load("all", { background, includeCounters: true });
      if (selected !== "all") void load(selected, { background, includeCounters: false });
    },
    [load],
  );

  useEffect(() => {
    if (scope === null || confined) return;
    refreshVisibleFeeds(false);
    const refreshWhenVisible = (): void => {
      if (!document.hidden) refreshVisibleFeeds(true);
    };
    const interval = window.setInterval(() => {
      if (!document.hidden) refreshVisibleFeeds(true);
    }, ALERT_INBOX_POLL_INTERVAL_MS);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.clearInterval(interval);
    };
  }, [confined, refreshVisibleFeeds, scope]);

  const reconcile = useCallback(async (): Promise<boolean> => {
    if (!scope) return false;
    const requestScope = scope;
    const filter = activeFilter.current;
    await Promise.all([
      load("all", { background: true, includeCounters: true }),
      filter === "all"
        ? Promise.resolve()
        : load(filter, { background: true, includeCounters: false }),
    ]);
    return scopeRef.current === requestScope && !feedsRef.current.all.loadFailed;
  }, [load, scope]);

  const markRead = useCallback(
    async (item: AttentionInboxItem): Promise<boolean> => {
      if (!scope || !item.isUnread || markingRead.current.has(item.id)) return false;
      const requestScope = scope;
      markingRead.current.add(item.id);
      try {
        const { error } = await client.POST("/api/v1/attention/{id}/read", {
          params: { path: { id: item.id } },
        });
        if (error || scopeRef.current !== requestScope) return false;
        await reconcile();
        return scopeRef.current === requestScope;
      } catch {
        if (scopeRef.current === requestScope) await reconcile();
        return false;
      } finally {
        markingRead.current.delete(item.id);
      }
    },
    [client, reconcile, scope],
  );

  const markAllRead = useCallback(async (): Promise<boolean> => {
    if (!scope || counters?.unreadPresentationItems.status !== "available") return false;
    if (counters.unreadPresentationItems.value <= 0) return false;
    const requestScope = scope;
    try {
      const { error } = await client.POST("/api/v1/attention/read-all");
      if (error || scopeRef.current !== requestScope) return false;
      await reconcile();
      return scopeRef.current === requestScope;
    } catch {
      if (scopeRef.current === requestScope) await reconcile();
      return false;
    }
  }, [client, counters, reconcile, scope]);

  const activateAttention = useCallback(
    (item: AttentionInboxItem, navigate: NavigateFunction): void => {
      if (item.isUnread) void markRead(item);
      if (isInternalAlertDeepLink(item.deepLink)) navigate(item.deepLink);
      else navigate(`/notifications?attentionId=${encodeURIComponent(item.id)}`);
    },
    [markRead],
  );

  const getDetail = useCallback(
    async (id: string): Promise<AttentionInboxItem | null> => {
      const requestScope = scopeRef.current;
      if (requestScope === null) return null;
      try {
        const { data, error } = await client.GET("/api/v1/attention/{id}", {
          params: { path: { id } },
        });
        return error || scopeRef.current !== requestScope ? null : (data?.item ?? null);
      } catch {
        return null;
      }
    },
    [client],
  );

  const getHistory = useCallback(
    async (id: string, cursor?: string | null): Promise<AttentionHistory | null> => {
      const requestScope = scopeRef.current;
      if (requestScope === null) return null;
      try {
        const { data, error } = await client.GET("/api/v1/attention/{id}/history", {
          params: { path: { id }, query: { limit: 20, ...(cursor ? { cursor } : {}) } },
        });
        return error || scopeRef.current !== requestScope ? null : (data ?? null);
      } catch {
        return null;
      }
    },
    [client],
  );

  const unreadCounter = counters?.unreadPresentationItems;
  const unreadCount = unreadCounter?.status === "available" ? unreadCounter.value : null;
  const value = useMemo(
    () => ({
      feeds,
      counters,
      counterLoadFailed,
      unreadCount,
      load,
      loadMore,
      markRead,
      markAllRead,
      activateAttention,
      getDetail,
      getHistory,
    }),
    [
      activateAttention,
      counterLoadFailed,
      counters,
      feeds,
      getDetail,
      getHistory,
      load,
      loadMore,
      markAllRead,
      markRead,
      unreadCount,
    ],
  );

  return <AlertInboxContext.Provider value={value}>{children}</AlertInboxContext.Provider>;
}

export function useAlertInbox(): AlertInboxContextValue {
  const value = useContext(AlertInboxContext);
  if (!value) throw new Error("useAlertInbox must be used within <AlertInboxProvider>");
  return value;
}
