import {
  Button,
  Drawer,
  EmptyState,
  Glyph,
  LoadingSpinner,
  PageHeader,
  StatusPill,
  type StatusTone,
  WorkQueueLayout,
  humanizeIdentifier,
} from "@chartwarden/ui";
import type { JSX } from "react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  type AttentionInboxFilter,
  type AttentionInboxItem,
  isInternalAlertDeepLink,
  useAlertInbox,
} from "../../shell/alert-inbox";
import { useSession } from "../../shell/session";
import { HandoffsList } from "./handoffs-list";
import { PromotionsList } from "./promotions-list";
import { ReviewQueueList } from "./review-queue-list";
import { REVIEW_TAB_LABEL } from "./review-wording";
import { TasksList } from "./tasks-list";
import { useHandoffs } from "./use-handoffs";
import { useHandoffsEnabled } from "./use-handoffs-enabled";
import { PROMOTE_PERMISSION, usePromotionsEnabled } from "./use-promotions-enabled";
import { useReviewEnabled } from "./use-review-enabled";
import { useReviewItems } from "./use-review-items";
import { useTasks } from "./use-tasks";
import "./notifications-inbox.css";

type WorkflowTab = "notifications" | "tasks" | "handoffs" | "promotions" | "review" | "mentions";
type NotificationFilter = "all" | "unread" | "important";

const SEVERITY_TONE: Record<AttentionInboxItem["severity"], StatusTone> = {
  critical: "error",
  warn: "warning",
  info: "neutral",
};
const SEVERITY_LABEL: Record<AttentionInboxItem["severity"], string> = {
  critical: "Critical",
  warn: "Warning",
  info: "Information",
};

function displayDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function relativeTime(iso: string): string {
  const timestamp = new Date(iso).getTime();
  if (Number.isNaN(timestamp)) return "Time unavailable";
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} days ago`;
}

function lifecycleLabel(item: AttentionInboxItem): string | null {
  if (item.rnCoverage) {
    switch (item.rnCoverage.state) {
      case "active":
        return "Current coverage: verified uncovered";
      case "resolved":
        return "Current coverage: restored";
      case "unavailable":
        return "Current coverage: unverified";
    }
  }
  switch (item.lifecycle.state) {
    case "unavailable":
      return "Current status unavailable";
    case "unknown":
      return "Current status unknown";
    case "active":
      return "Current status: Active";
    case "resolved":
      return "Current status: Resolved";
    case "completed":
      return "Current status: Completed";
    case "cancelled":
      return "Current status: Cancelled";
    case "expired":
      return "Current status: Expired";
    case "missed":
      return "Current status: Missed";
    default:
      return null;
  }
}

export function NotificationsInbox(): JSX.Element {
  const navigate = useNavigate();
  const session = useSession();
  const {
    feeds,
    counters,
    unreadCount,
    counterLoadFailed,
    load,
    loadMore,
    markRead,
    markAllRead,
    activateAttention,
    getDetail,
    getHistory,
  } = useAlertInbox();
  const rnCoverageCounter = counters?.rnCoverageActiveConditions;
  const rnCoverageCounterLabel =
    rnCoverageCounter?.status === "available"
      ? `${rnCoverageCounter.value.toLocaleString()} verified active RN coverage ${rnCoverageCounter.value === 1 ? "condition" : "conditions"} visible to you`
      : "RN coverage status could not be verified";
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<WorkflowTab>(() => {
    switch (searchParams.get("tab")) {
      case "tasks":
        return "tasks";
      case "handoffs":
        return "handoffs";
      case "promotions":
        return "promotions";
      case "review":
        return "review";
      case "mentions":
        return "mentions";
      default:
        return "notifications";
    }
  });
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    searchParams.get("attentionId"),
  );
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [markAllReadFailed, setMarkAllReadFailed] = useState(false);

  const handoffsEnabled = useHandoffsEnabled();
  const myHandoffs = useHandoffs("incoming", "active", !handoffsEnabled);
  const handoffCount =
    myHandoffs.view.status === "ready" && myHandoffs.view.enabled
      ? myHandoffs.view.handoffs.length
      : 0;
  const promotionsEnabled = usePromotionsEnabled(
    !(session?.permissions?.includes(PROMOTE_PERMISSION) ?? false),
  );
  const reviewEnabled = useReviewEnabled();
  const myReview = useReviewItems("open", !reviewEnabled);
  const reviewVisible =
    reviewEnabled &&
    myReview.view.status !== "denied" &&
    !(myReview.view.status === "ready" && !myReview.view.enabled);
  const reviewCount =
    myReview.view.status === "ready" && myReview.view.enabled ? myReview.view.items.length : 0;
  const effectiveTab: WorkflowTab =
    (tab === "handoffs" && !handoffsEnabled) ||
    (tab === "promotions" && !promotionsEnabled) ||
    (tab === "review" && !reviewVisible)
      ? "notifications"
      : tab;
  const myTasks = useTasks("assigned", "active", session?.userId ?? "");
  const tasksView = myTasks.view;
  const tasksEnabled = tasksView.status === "ready" && tasksView.enabled;
  const taskCount = tasksView.status === "ready" ? tasksView.tasks.length : 0;

  const feedFilter: NonNullable<AttentionInboxFilter> =
    effectiveTab === "mentions" ? "mentions" : filter;
  const feed = feeds[feedFilter];
  const items = feed.items ?? [];

  useEffect(() => {
    if (effectiveTab === "notifications" || effectiveTab === "mentions") {
      void load(feedFilter, { activate: true });
    }
  }, [effectiveTab, feedFilter, load]);

  useEffect(() => {
    const id = searchParams.get("attentionId");
    if (id !== selectedId) setSelectedId(id);
  }, [searchParams, selectedId]);

  const selectedItem = useMemo(
    () =>
      Object.values(feeds)
        .flatMap((candidate) => candidate.items ?? [])
        .find((item) => item.id === selectedId),
    [feeds, selectedId],
  );
  const importantItems = items.filter((item) => item.severity !== "info");
  const recentItems = items.filter((item) => item.severity === "info");

  function selectTab(next: WorkflowTab): void {
    setTab(next);
    const params = new URLSearchParams(searchParams);
    if (next === "notifications") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  }

  function selectFilter(next: NotificationFilter): void {
    setFilter(next);
    void load(next, { activate: true });
  }

  function openDetails(item: AttentionInboxItem): void {
    setSelectedId(item.id);
    const params = new URLSearchParams(searchParams);
    params.set("attentionId", item.id);
    setSearchParams(params, { replace: true });
  }

  function closeDetails(): void {
    setSelectedId(null);
    const params = new URLSearchParams(searchParams);
    params.delete("attentionId");
    setSearchParams(params, { replace: true });
  }

  const centerHeader = (
    <PageHeader title="Notifications">
      <div className="wx-notif-subtitle">
        Review important alerts and recent activity. Tasks and communication workflows stay in their
        own lists.
      </div>
    </PageHeader>
  );

  return (
    <WorkQueueLayout
      header={centerHeader}
      filters={
        <div className="wx-notif-filter-shell">
          {feed.loadFailed && feed.items !== null ? (
            <div role="status" className="wx-notif-stale">
              <Glyph name="info" size={16} />
              <span>Refresh failed. Showing the last notifications that loaded.</span>
            </div>
          ) : null}
          <div className="wx-notif-toolbar">
            <div
              className="wx-subtabs wx-subtabs-inline"
              role="tablist"
              aria-label="Messaging workflows"
            >
              <TabButton
                label={
                  unreadCount === null ? "Notifications" : `Notifications (${unreadCount} unread)`
                }
                active={effectiveTab === "notifications"}
                onClick={() => selectTab("notifications")}
              />
              <TabButton
                label={tasksEnabled ? `Tasks (${taskCount})` : "Tasks"}
                active={effectiveTab === "tasks"}
                onClick={() => selectTab("tasks")}
              />
              {handoffsEnabled ? (
                <TabButton
                  label={`Handoffs (${handoffCount})`}
                  active={effectiveTab === "handoffs"}
                  onClick={() => selectTab("handoffs")}
                />
              ) : null}
              {promotionsEnabled ? (
                <TabButton
                  label="Chart proposals"
                  active={effectiveTab === "promotions"}
                  onClick={() => selectTab("promotions")}
                />
              ) : null}
              {reviewVisible ? (
                <TabButton
                  label={`${REVIEW_TAB_LABEL} (${reviewCount})`}
                  active={effectiveTab === "review"}
                  onClick={() => selectTab("review")}
                />
              ) : null}
              <TabButton
                label="Mentions"
                active={effectiveTab === "mentions"}
                onClick={() => selectTab("mentions")}
              />
            </div>
            {effectiveTab === "notifications" || effectiveTab === "mentions" ? (
              <div className="wx-notif-controls">
                {unreadCount !== null && unreadCount > 0 ? (
                  <Button
                    size="sm"
                    tone="secondary"
                    disabled={markingAllRead}
                    onClick={() => {
                      setMarkingAllRead(true);
                      setMarkAllReadFailed(false);
                      void markAllRead()
                        .then((ok) => setMarkAllReadFailed(!ok))
                        .finally(() => setMarkingAllRead(false));
                    }}
                  >
                    {markingAllRead ? "Marking all read…" : "Mark all as read"}
                  </Button>
                ) : null}
                {markAllReadFailed ? (
                  <span role="alert">Could not mark all notifications as read.</span>
                ) : null}
                {unreadCount === null ? (
                  <span className="wx-notif-counter-unavailable" role="status">
                    {counterLoadFailed
                      ? "Unread count could not be loaded"
                      : "Unread count unavailable"}
                  </span>
                ) : counterLoadFailed ? (
                  <span className="wx-notif-counter-unavailable" role="status">
                    Unread count may be out of date
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          {effectiveTab === "notifications" ? (
            <fieldset className="wx-notif-filter-row">
              <legend className="wx-sr-only">Filter notifications</legend>
              <FilterButton
                label="All"
                active={filter === "all"}
                onClick={() => selectFilter("all")}
              />
              <FilterButton
                label="Unread"
                active={filter === "unread"}
                onClick={() => selectFilter("unread")}
              />
              <FilterButton
                label="Important"
                active={filter === "important"}
                onClick={() => selectFilter("important")}
              />
              <span className="wx-notif-filter-note">Filters apply across the full inbox.</span>
            </fieldset>
          ) : null}
        </div>
      }
      table={
        effectiveTab === "tasks" ? (
          <TasksList meId={session?.userId ?? ""} shared={myTasks} />
        ) : effectiveTab === "handoffs" ? (
          <HandoffsList meId={session?.userId ?? ""} shared={myHandoffs} />
        ) : effectiveTab === "promotions" ? (
          <PromotionsList />
        ) : effectiveTab === "review" ? (
          <ReviewQueueList meId={session?.userId ?? ""} shared={myReview} />
        ) : feed.items === null && feed.loading ? (
          <div className="wx-notif-state wx-notif-state-loading">
            <LoadingSpinner />
          </div>
        ) : feed.items === null && feed.loadFailed ? (
          <div className="wx-notif-state">
            <EmptyState
              title="Notifications unavailable"
              description="Notifications could not be loaded. Try refreshing this page."
            />
            <div className="wx-notif-retry">
              <Button tone="secondary" size="sm" onClick={() => void load(feedFilter)}>
                Try again
              </Button>
            </div>
          </div>
        ) : items.length === 0 ? (
          <div className="wx-notif-state">
            <EmptyState
              title={emptyTitle(effectiveTab, filter)}
              description={emptyDescription(effectiveTab, filter)}
            />
          </div>
        ) : (
          <section
            className="wx-attention-feed"
            aria-label={effectiveTab === "mentions" ? "Mentions" : "Notifications"}
          >
            {effectiveTab === "notifications" ? (
              <div className="wx-attention-summary" role="status">
                <span className="wx-attention-summary-icon" aria-hidden="true">
                  <Glyph name="bell" size={17} />
                </span>
                <div>
                  <strong>
                    {unreadCount === null
                      ? counterLoadFailed
                        ? "Unread count could not be loaded"
                        : "Unread count unavailable"
                      : unreadCount === 0
                        ? "No unread notification items"
                        : `${unreadCount.toLocaleString()} unread ${unreadCount === 1 ? "notification item" : "notification items"}`}
                  </strong>
                  <span>
                    Each grouped alert counts once, regardless of its recorded occurrences.
                  </span>
                  <span>
                    {rnCoverageCounterLabel}. This count is separate from unread notifications.
                  </span>
                </div>
              </div>
            ) : null}
            {importantItems.length > 0 ? (
              <section className="wx-attention-section" aria-labelledby="wx-important-heading">
                <div className="wx-attention-section-heading">
                  <div>
                    <h2 id="wx-important-heading">Important alerts</h2>
                    <p>Higher-priority notifications that may need review.</p>
                  </div>
                </div>
                <div className="wx-attention-list">
                  {importantItems.map((item) => (
                    <AttentionCard
                      key={item.id}
                      item={item}
                      onDetails={openDetails}
                      onOpen={(value) => activateAttention(value, navigate)}
                      onRead={markRead}
                    />
                  ))}
                </div>
              </section>
            ) : null}
            {recentItems.length > 0 ? (
              <section className="wx-attention-section" aria-labelledby="wx-recent-heading">
                <div className="wx-attention-section-heading">
                  <div>
                    <h2 id="wx-recent-heading">Recent activity</h2>
                    <p>Individual notifications and communication activity.</p>
                  </div>
                </div>
                <div className="wx-attention-list is-compact">
                  {recentItems.map((item) => (
                    <AttentionCard
                      key={item.id}
                      item={item}
                      onDetails={openDetails}
                      onOpen={(value) => activateAttention(value, navigate)}
                      onRead={markRead}
                    />
                  ))}
                </div>
              </section>
            ) : null}
            {feed.hasMore ? (
              <div className="wx-attention-load-more">
                <Button
                  tone="secondary"
                  disabled={feed.loadingMore}
                  onClick={() => void loadMore(feedFilter)}
                >
                  {feed.loadingMore ? "Loading notifications…" : "Load more notifications"}
                </Button>
              </div>
            ) : null}
            {feed.loadFailed && feed.items === null ? (
              <p role="alert">Notifications could not be loaded.</p>
            ) : null}
          </section>
        )
      }
      detail={
        selectedId ? (
          <AttentionDetailDrawer
            key={`${session?.organizationId ?? "anonymous"}:${session?.userId ?? "anonymous"}:${selectedId}`}
            id={selectedId}
            initialItem={selectedItem}
            onClose={closeDetails}
            getDetail={getDetail}
            getHistory={getHistory}
            markRead={markRead}
          />
        ) : undefined
      }
      fullPageScroll
    />
  );
}

function emptyTitle(tab: WorkflowTab, filter: NotificationFilter): string {
  if (tab === "mentions") return "No mentions";
  if (filter === "unread") return "No unread notifications";
  if (filter === "important") return "No important notifications";
  return "No notifications yet";
}

function emptyDescription(tab: WorkflowTab, filter: NotificationFilter): string {
  if (tab === "mentions") return "Mentions from secure conversations will appear here.";
  if (filter === "unread") return "New unread notifications will appear here.";
  if (filter === "important") return "Higher-priority notifications will appear here.";
  return "New alerts and activity will appear here.";
}

function TabButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        const tabs = Array.from(
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ??
            [],
        );
        if (tabs.length < 2) return;
        event.preventDefault();
        const current = tabs.indexOf(event.currentTarget);
        const offset = event.key === "ArrowRight" ? 1 : -1;
        tabs[(current + offset + tabs.length) % tabs.length]?.focus();
      }}
    >
      {label}
    </button>
  );
}

function FilterButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={`wx-attention-filter${active ? " is-active" : ""}`}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function AttentionCard({
  item,
  onDetails,
  onOpen,
  onRead,
}: {
  item: AttentionInboxItem;
  onDetails: (item: AttentionInboxItem) => void;
  onOpen: (item: AttentionInboxItem) => void;
  onRead: (item: AttentionInboxItem) => Promise<boolean>;
}): JSX.Element {
  const [markingRead, setMarkingRead] = useState(false);
  const [markReadFailed, setMarkReadFailed] = useState(false);
  const grouped = item.presentationKind === "group";
  const safeLink = isInternalAlertDeepLink(item.deepLink);
  const lifecycle = grouped ? lifecycleLabel(item) : null;
  const action = item.actionOwnership.kind === "domain" ? "Open related workflow" : "Open";

  async function mark(): Promise<void> {
    setMarkingRead(true);
    const success = await onRead(item);
    setMarkReadFailed(!success);
    setMarkingRead(false);
  }

  return (
    <article
      className={`wx-attention-card${grouped ? " is-group" : " is-individual"}${item.isUnread ? " is-unread" : ""}`}
    >
      <div className="wx-attention-card-main">
        <span className={`wx-attention-icon is-${item.severity}`} aria-hidden="true">
          <Glyph name={item.severity === "info" ? "info" : "alert"} size={grouped ? 20 : 17} />
        </span>
        <div className="wx-attention-copy">
          <div className="wx-attention-title-row">
            <h3>{item.summary}</h3>
            {item.isUnread ? (
              <span className="wx-attention-unread-label">
                <span aria-hidden="true" />
                Unread
              </span>
            ) : null}
          </div>
          <div className="wx-attention-meta">
            <span>{humanizeIdentifier(item.category)}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={item.lastOccurredAt} title={displayDate(item.lastOccurredAt)}>
              {relativeTime(item.lastOccurredAt)}
            </time>
            <StatusPill label={SEVERITY_LABEL[item.severity]} tone={SEVERITY_TONE[item.severity]} />
          </div>
          {grouped ? (
            <div className="wx-attention-group-context">
              <strong>{`${item.occurrenceCount.toLocaleString()} recorded ${item.occurrenceCount === 1 ? "notification" : "notifications"}`}</strong>
              {item.rnCoverage?.unitLabel ? <span>{item.rnCoverage.unitLabel}</span> : null}
              <span>
                {item.rnCoverage?.firstObservedAt
                  ? `Episode started ${displayDate(item.rnCoverage.firstObservedAt)}`
                  : `First reported ${displayDate(item.firstOccurredAt)}`}
              </span>
              {item.rnCoverage?.state === "active" && item.rnCoverage.lastVerifiedAt ? (
                <span>Last verified uncovered {displayDate(item.rnCoverage.lastVerifiedAt)}</span>
              ) : null}
              {item.rnCoverage?.state === "unavailable" ? (
                <span>
                  Current coverage cannot be confirmed
                  {item.rnCoverage.lastKnownCoverage === "uncovered"
                    ? "; last verified uncovered"
                    : ""}
                  {item.rnCoverage.lastVerifiedAt
                    ? ` ${displayDate(item.rnCoverage.lastVerifiedAt)}`
                    : ""}
                  .
                </span>
              ) : null}
              {item.rnCoverage?.state === "resolved" && item.rnCoverage.resolvedAt ? (
                <span>Resolved {displayDate(item.rnCoverage.resolvedAt)}</span>
              ) : null}
              {item.lastOccurredAt !== item.firstOccurredAt ? (
                <span>Latest notification {displayDate(item.lastOccurredAt)}</span>
              ) : null}
              {lifecycle ? <span className="wx-attention-lifecycle">{lifecycle}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
      <div className="wx-attention-actions">
        {safeLink ? (
          <Button size="sm" tone="secondary" onClick={() => onOpen(item)}>
            {action}
          </Button>
        ) : null}
        <Button size="sm" tone={grouped ? "primary" : "tertiary"} onClick={() => onDetails(item)}>
          {grouped ? "View history" : "Details"}
        </Button>
        {item.isUnread ? (
          <Button size="sm" tone="tertiary" disabled={markingRead} onClick={() => void mark()}>
            {markingRead ? "Marking…" : "Mark read"}
          </Button>
        ) : (
          <span className="wx-attention-read-state">
            <Glyph name="check" size={14} /> Read
          </span>
        )}
        {markReadFailed ? (
          <span role="alert" className="wx-attention-read-error">
            Could not update read status.
          </span>
        ) : null}
      </div>
    </article>
  );
}

function AttentionDetailDrawer({
  id,
  initialItem,
  onClose,
  getDetail,
  getHistory,
  markRead,
}: {
  id: string;
  initialItem?: AttentionInboxItem;
  onClose: () => void;
  getDetail: (id: string) => Promise<AttentionInboxItem | null>;
  getHistory: (
    id: string,
    cursor?: string | null,
  ) => Promise<{
    occurrences: AttentionHistoryOccurrence[];
    next_cursor: string | null;
    has_more: boolean;
  } | null>;
  markRead: (item: AttentionInboxItem) => Promise<boolean>;
}): JSX.Element {
  const navigate = useNavigate();
  const [item, setItem] = useState<AttentionInboxItem | undefined>(initialItem);
  const [detailFailed, setDetailFailed] = useState(false);
  const [history, setHistory] = useState<AttentionHistoryOccurrence[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [markReadFailed, setMarkReadFailed] = useState(false);
  const grouped = item?.presentationKind === "group";

  useEffect(() => {
    let active = true;
    setDetailFailed(false);
    void getDetail(id).then((result) => {
      if (!active) return;
      if (result) setItem(result);
      else setDetailFailed(true);
    });
    return () => {
      active = false;
    };
  }, [getDetail, id]);

  async function loadHistory(cursor?: string | null): Promise<void> {
    setHistoryLoading(true);
    setHistoryFailed(false);
    const result = await getHistory(id, cursor);
    if (!result) {
      setHistoryFailed(true);
      setHistoryLoading(false);
      return;
    }
    setHistory((current) => {
      const byId = new Map(current.map((row) => [row.alertId, row]));
      for (const row of result.occurrences) byId.set(row.alertId, row);
      return [...byId.values()];
    });
    setHistoryCursor(result.next_cursor);
    setHistoryHasMore(result.has_more);
    setHistoryLoaded(true);
    setHistoryLoading(false);
  }

  async function read(): Promise<void> {
    if (!item) return;
    const success = await markRead(item);
    setMarkReadFailed(!success);
    if (success)
      setItem((current) =>
        current ? { ...current, isUnread: false, unreadOccurrenceCount: 0 } : current,
      );
  }

  return (
    <Drawer
      title={item?.summary ?? "Notification details"}
      subtitle={
        item ? `${humanizeIdentifier(item.category)} · ${SEVERITY_LABEL[item.severity]}` : undefined
      }
      icon={grouped ? "alert" : "bell"}
      label="Notification details"
      onClose={onClose}
      resetKey={id}
    >
      {detailFailed ? (
        <div role="alert" className="wx-attention-detail-error">
          This notification is unavailable or you no longer have access.
        </div>
      ) : !item ? (
        <div className="wx-attention-detail-loading">
          <LoadingSpinner />
        </div>
      ) : (
        <div className="wx-attention-detail-content">
          <div className="wx-attention-detail-status">
            {item.isUnread ? (
              <span className="wx-attention-unread-label">
                <span aria-hidden="true" />
                Unread
              </span>
            ) : (
              <span className="wx-attention-read-state">
                <Glyph name="check" size={14} /> Read
              </span>
            )}
            <StatusPill label={SEVERITY_LABEL[item.severity]} tone={SEVERITY_TONE[item.severity]} />
          </div>
          <dl className="wx-attention-detail-list">
            <div>
              <dt>First reported</dt>
              <dd>{displayDate(item.firstOccurredAt)}</dd>
            </div>
            <div>
              <dt>Latest notification</dt>
              <dd>{displayDate(item.lastOccurredAt)}</dd>
            </div>
            {grouped ? (
              <div>
                <dt>Recorded notifications</dt>
                <dd>{item.occurrenceCount.toLocaleString()}</dd>
              </div>
            ) : null}
            {lifecycleLabel(item) ? (
              <div>
                <dt>Condition status</dt>
                <dd>{lifecycleLabel(item)}</dd>
              </div>
            ) : null}
            {item.rnCoverage?.unitLabel ? (
              <div>
                <dt>Inpatient unit</dt>
                <dd>{item.rnCoverage.unitLabel}</dd>
              </div>
            ) : null}
            {item.rnCoverage?.firstObservedAt ? (
              <div>
                <dt>Episode started</dt>
                <dd>{displayDate(item.rnCoverage.firstObservedAt)}</dd>
              </div>
            ) : null}
            {item.rnCoverage?.lastVerifiedAt ? (
              <div>
                <dt>
                  {item.rnCoverage.state === "unavailable"
                    ? "Last successful observation"
                    : "Last verified observation"}
                </dt>
                <dd>{displayDate(item.rnCoverage.lastVerifiedAt)}</dd>
              </div>
            ) : null}
            {item.rnCoverage?.state === "unavailable" ? (
              <div>
                <dt>Current coverage</dt>
                <dd>
                  Unavailable
                  {item.rnCoverage.lastKnownCoverage === "uncovered"
                    ? "; last verified state was uncovered"
                    : "; the last verified state is not available"}
                </dd>
              </div>
            ) : null}
            {item.rnCoverage?.resolvedAt ? (
              <div>
                <dt>Coverage restored</dt>
                <dd>{displayDate(item.rnCoverage.resolvedAt)}</dd>
              </div>
            ) : null}
            {item.acknowledgment === "required" ? (
              <div>
                <dt>Response</dt>
                <dd>Acknowledgment required in its existing workflow</dd>
              </div>
            ) : null}
          </dl>
          {item.isUnread ? (
            <div>
              <Button size="sm" tone="secondary" onClick={() => void read()}>
                Mark notification as read
              </Button>
              {markReadFailed ? <p role="alert">Could not update read status. Try again.</p> : null}
            </div>
          ) : null}
          {grouped ? (
            <section
              className="wx-attention-history"
              aria-labelledby="wx-attention-history-heading"
            >
              <div className="wx-attention-history-heading">
                <div>
                  <h3 id="wx-attention-history-heading">Occurrence history</h3>
                  <p>Each row is a recorded notification occurrence.</p>
                </div>
                <Button
                  size="sm"
                  tone="secondary"
                  disabled={historyLoading}
                  aria-expanded={historyExpanded}
                  onClick={() => {
                    if (!historyLoaded) {
                      setHistoryExpanded(true);
                      void loadHistory();
                    } else {
                      setHistoryExpanded((expanded) => !expanded);
                    }
                  }}
                >
                  {historyLoading
                    ? "Loading history…"
                    : historyLoaded
                      ? historyExpanded
                        ? "Hide history"
                        : "Show history"
                      : historyFailed
                        ? "Retry history"
                        : "Load history"}
                </Button>
              </div>
              {historyFailed ? (
                <div role="alert" className="wx-attention-detail-error">
                  History could not be loaded. Try again.
                </div>
              ) : null}
              {historyExpanded && historyLoaded && history.length === 0 ? (
                <p>No recorded history is available.</p>
              ) : null}
              {historyExpanded && history.length > 0 ? (
                <ol className="wx-attention-history-list">
                  {history.map((occurrence) => (
                    <li key={occurrence.alertId}>
                      <time dateTime={occurrence.occurredAt}>
                        {displayDate(occurrence.occurredAt)}
                      </time>
                      <span>{occurrence.summary}</span>
                      <span className="wx-attention-history-read">
                        {occurrence.readAt ? "Read" : "Unread"}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
              {historyExpanded && historyHasMore ? (
                <Button
                  size="sm"
                  tone="tertiary"
                  disabled={historyLoading}
                  onClick={() => void loadHistory(historyCursor)}
                >
                  {historyLoading ? "Loading history…" : "Load more history"}
                </Button>
              ) : null}
            </section>
          ) : null}
          {isInternalAlertDeepLink(item.deepLink) ? (
            <Button
              tone="primary"
              onClick={() => {
                if (item.isUnread) void markRead(item);
                navigate(item.deepLink as string);
              }}
            >
              Open related workflow
            </Button>
          ) : null}
        </div>
      )}
    </Drawer>
  );
}

type AttentionHistoryOccurrence = {
  alertId: string;
  eventType: string;
  severity: "info" | "warn" | "critical";
  occurredAt: string;
  readAt: string | null;
  summary: string;
  deepLink: string | null;
  occurrenceKind: "notification";
};
