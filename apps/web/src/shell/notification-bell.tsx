import { Glyph, StatusPill, type StatusTone, humanizeIdentifier } from "@chartwarden/ui";
import type { JSX } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { type AttentionInboxItem, useAlertInbox } from "./alert-inbox";
import "./notification-bell.css";

const severityLabel: Record<AttentionInboxItem["severity"], string> = {
  critical: "Critical",
  warn: "Warning",
  info: "Information",
};
const severityTone: Record<AttentionInboxItem["severity"], StatusTone> = {
  critical: "error",
  warn: "warning",
  info: "neutral",
};

function relativeTime(value: string): string {
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return "Time unavailable";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

function occurrenceLabel(item: AttentionInboxItem): string | null {
  if (item.presentationKind !== "group") return null;
  const count = item.occurrenceCount.toLocaleString();
  return `${count} recorded ${item.occurrenceCount === 1 ? "notification" : "notifications"}`;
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

export function NotificationBell(): JSX.Element {
  const navigate = useNavigate();
  const { feeds, counters, unreadCount, counterLoadFailed, load, activateAttention } =
    useAlertInbox();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const feed = feeds.all;
  const previews = useMemo(() => (feed.items ?? []).slice(0, 4), [feed.items]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent): void {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function openAllNotifications(): void {
    setOpen(false);
    navigate("/notifications");
  }

  function closePopover(): void {
    setOpen(false);
    triggerRef.current?.focus();
  }

  const countLabel =
    unreadCount === null
      ? "Unread count unavailable"
      : counterLoadFailed
        ? `Last known count: ${unreadCount.toLocaleString()} unread ${unreadCount === 1 ? "item" : "items"}`
        : `${unreadCount.toLocaleString()} unread ${unreadCount === 1 ? "item" : "items"}`;
  const rnCounter = counters?.rnCoverageActiveConditions;
  const rnConditionLabel =
    counterLoadFailed || rnCounter?.status !== "available"
      ? "RN coverage status unavailable"
      : `${rnCounter.value.toLocaleString()} verified active RN coverage ${rnCounter.value === 1 ? "condition" : "conditions"} visible to you`;
  const rnIndicator = rnCounter?.status === "available" ? `RN ${rnCounter.value}` : "RN ?";

  return (
    <div className="wx-notification-bell" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="wx-icon-btn wx-notification-bell-trigger"
        onClick={() => {
          setOpen((current) => !current);
          if (!open) void load("all");
        }}
        aria-label={
          unreadCount === null
            ? "Notifications, unread count unavailable"
            : `${unreadCount} unread ${unreadCount === 1 ? "notification" : "notifications"}`
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="wx-notification-popover"
        aria-describedby="wx-notification-rn-indicator-description"
        title="Notifications"
      >
        <Glyph name="bell" size={20} strokeWidth={1.75} />
        {unreadCount !== null && unreadCount > 0 ? (
          <span className="wx-notification-badge" aria-hidden="true">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : unreadCount === null ? (
          <span className="wx-notification-badge is-unavailable" aria-hidden="true">
            !
          </span>
        ) : null}
        <span
          className={`wx-notification-rn-badge${rnCounter?.status === "available" && rnCounter.value > 0 ? " is-active" : " is-unavailable"}`}
          aria-hidden="true"
        >
          {rnIndicator}
        </span>
      </button>
      <span id="wx-notification-rn-indicator-description" className="wx-sr-only">
        {rnConditionLabel}. This is separate from unread notifications.
      </span>

      {open ? (
        <div
          id="wx-notification-popover"
          className="wx-notification-popover"
          role="dialog"
          aria-label="Notifications"
        >
          <div className="wx-notification-popover-header">
            <div>
              <h2>Notifications</h2>
              <p className={unreadCount === null || counterLoadFailed ? "is-unavailable" : ""}>
                {counterLoadFailed && unreadCount === null
                  ? "Unread count could not be loaded"
                  : countLabel}
              </p>
              <p
                className={
                  rnCounter?.status === "available" && !counterLoadFailed ? "" : "is-unavailable"
                }
              >
                {rnConditionLabel}. Separate from unread notifications.
              </p>
            </div>
            <button
              type="button"
              className="wx-notification-close"
              aria-label="Close notifications"
              onClick={closePopover}
            >
              <Glyph name="close" size={16} />
            </button>
          </div>

          <div className="wx-notification-popover-body">
            {feed.items === null && feed.loading ? (
              <div className="wx-notification-popover-state" role="status">
                Loading notifications…
              </div>
            ) : feed.items === null && feed.loadFailed ? (
              <div className="wx-notification-popover-state" role="alert">
                Notifications could not be loaded.
              </div>
            ) : feed.items === null ? (
              <div className="wx-notification-popover-state" role="status">
                Notifications are not available for this session.
              </div>
            ) : feed.loadFailed ? (
              <div className="wx-notification-popover-refresh-error" role="status">
                Refresh failed. Showing the last loaded notifications.
              </div>
            ) : previews.length === 0 ? (
              <div className="wx-notification-popover-empty">
                <span className="wx-notification-empty-icon">
                  <Glyph name="bell" size={18} />
                </span>
                <strong>No notifications yet</strong>
                <span>New alerts and activity will appear here.</span>
              </div>
            ) : (
              <ul className="wx-notification-preview-list">
                {previews.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`wx-notification-preview${item.isUnread ? " is-unread" : ""}`}
                      onClick={() => {
                        setOpen(false);
                        activateAttention(item, navigate);
                      }}
                    >
                      <span
                        className={`wx-notification-preview-icon is-${item.severity}`}
                        aria-hidden="true"
                      >
                        <Glyph name={item.severity === "info" ? "info" : "alert"} size={16} />
                      </span>
                      <span className="wx-notification-preview-copy">
                        <span className="wx-notification-preview-title-row">
                          <strong>{item.summary}</strong>
                          {item.isUnread ? (
                            <span className="wx-notification-preview-unread">Unread</span>
                          ) : null}
                        </span>
                        {occurrenceLabel(item) ? (
                          <span className="wx-notification-preview-count">
                            {occurrenceLabel(item)}
                          </span>
                        ) : null}
                        {item.presentationKind === "group" && lifecycleLabel(item) ? (
                          <span className="wx-notification-preview-count">
                            {lifecycleLabel(item)}
                          </span>
                        ) : null}
                        {item.rnCoverage?.unitLabel ? (
                          <span className="wx-notification-preview-count">
                            {item.rnCoverage.unitLabel}
                          </span>
                        ) : null}
                        <span className="wx-notification-preview-meta">
                          {humanizeIdentifier(item.category)} <span aria-hidden="true">·</span>{" "}
                          {relativeTime(item.lastOccurredAt)}
                        </span>
                      </span>
                      <StatusPill
                        label={severityLabel[item.severity]}
                        tone={severityTone[item.severity]}
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="wx-notification-popover-footer">
            <button type="button" onClick={openAllNotifications}>
              View all notifications <Glyph name="arrow-right" size={15} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
