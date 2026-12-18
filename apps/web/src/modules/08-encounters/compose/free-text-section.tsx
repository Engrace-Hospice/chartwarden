// apps/web/src/modules/08-encounters/compose — the "Additional clinical notes" box under a section's statements in the composer: the
// author's own words, stored verbatim (moved out of encounter-compose.tsx).
import { Button, TextAreaField } from "@chartwarden/ui";
import type { JSX } from "react";
import { useEffect, useRef, useState } from "react";
import {
  freeTextHeading,
  freeTextHint,
  freeTextSection,
  freeTextTitle,
  verbatimBadge,
} from "../encounter-compose-styles";

export interface FreeTextSectionProps {
  /** What writing here means for this section (see `notesHint`). */
  readonly hint: string | null;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}

export function FreeTextSection({
  hint,
  value,
  onChange,
  disabled,
}: FreeTextSectionProps): JSX.Element {
  const hasText = value.trim().length > 0;
  const optional = hint?.startsWith("Optional.") === true;
  const [expanded, setExpanded] = useState(!optional || hasText);
  const wasRequired = useRef(!optional);
  useEffect(() => {
    if (optional && wasRequired.current && !hasText) setExpanded(false);
    wasRequired.current = !optional;
  }, [hasText, optional]);
  const showField = expanded || hasText || !optional;

  return (
    <div style={freeTextSection}>
      <div style={freeTextHeading}>
        <div>
          <strong style={freeTextTitle}>Additional clinical notes</strong>
          <p style={freeTextHint}>{hint}</p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.65rem" }}>
          {showField ? <span style={verbatimBadge}>Recorded verbatim</span> : null}
          {optional && !hasText ? (
            <Button tone="tertiary" size="sm" onClick={() => setExpanded((open) => !open)}>
              {showField ? "Hide notes" : "Add optional note"}
            </Button>
          ) : null}
        </div>
      </div>

      {showField ? (
        <TextAreaField
          label="Additional notes"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={5}
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}
