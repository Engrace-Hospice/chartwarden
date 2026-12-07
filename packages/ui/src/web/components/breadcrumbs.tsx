import type { JSX } from "react";
import { Link } from "react-router-dom";

export interface BreadcrumbItem {
  label: string;
  /** Omit for the current page or a parent the actor cannot open. */
  href?: string;
}

/** One accessible, route-driven breadcrumb for a chromed page. */
export function Breadcrumbs({
  items,
  onBack,
}: {
  items: readonly BreadcrumbItem[];
  /** When set, a "Back" button precedes the trail and calls this (history back). */
  onBack?: () => void;
}): JSX.Element | null {
  if (items.length === 0) return null;
  // Keyed by target + label plus how many earlier crumbs matched, never by bare position.
  const seen = new Map<string, number>();
  const keyed = items.map((item, index) => {
    const base = `${item.href ?? "current"}|${item.label}`;
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { item, index, key: `${base}#${occurrence}` };
  });
  return (
    <nav className="wx-route-breadcrumbs" aria-label="Breadcrumb">
      {onBack ? (
        <button type="button" className="wx-route-breadcrumb-back" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
      ) : null}
      <ol>
        {keyed.map(({ item, index, key }) => (
          <li key={key}>
            {index > 0 ? (
              <span className="wx-route-breadcrumb-separator" aria-hidden="true">
                /
              </span>
            ) : null}
            {item.href && index < items.length - 1 ? (
              <Link to={item.href}>{item.label}</Link>
            ) : (
              <span aria-current={index === items.length - 1 ? "page" : undefined}>
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
