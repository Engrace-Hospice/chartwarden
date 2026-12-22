// apps/web/src/modules/08-encounters/compose — the heading of the open section in the composer: its title and chip, what to do in it, and how
// many statements are selected (moved out of encounter-compose.tsx).
import type { JSX, RefObject } from "react";
import {
  editorAction,
  editorDescription,
  editorHeader,
  editorTitle,
  editorTitleRow,
  eyebrow,
  optionalBadge,
  requiredBadge,
  selectionCounter,
} from "../encounter-compose-styles";
import { type TemplateSection, isSingleChoice } from "../encounters-api";
import type { SectionChip, SectionFacts } from "../section-status";
import { PLAN_SECTION_ID, VITALS_SECTION_ID } from "./compose-model";

/** What the author does in the section, said under its title. */
function describeSection(active: TemplateSection): string {
  return isSingleChoice(active.entries)
    ? "Choose the option that best describes this visit."
    : active.sectionId === VITALS_SECTION_ID && active.entries.length === 0
      ? "Record the available vital signs below. Saved measurements appear in the note automatically."
      : active.sectionId === PLAN_SECTION_ID && active.entries.length === 0
        ? "Document the care plan and arrange the next visit below."
        : active.entries.length === 0
          ? "Document this section in Additional clinical notes below."
          : "Select every statement that applies. Complete any detail fields that appear.";
}

function sectionAction(facts: SectionFacts): string {
  if (facts.needsDetails) return "Complete the highlighted detail fields before finalizing.";
  if (facts.populated) return "Content is present. Review or update it as needed.";
  if (facts.required) return "Required before finalizing.";
  return "Optional. Leave blank if there is nothing to document.";
}

export interface SectionEditorHeaderProps {
  readonly section: TemplateSection;
  readonly chip: SectionChip | null;
  readonly facts: SectionFacts;
  readonly selectionCount: number;
  /** Receives focus after opening a section from the rail, step controls, or draft strip. */
  readonly headingRef: RefObject<HTMLHeadingElement>;
}

export function SectionEditorHeader({
  section,
  chip,
  facts,
  selectionCount,
  headingRef,
}: SectionEditorHeaderProps): JSX.Element {
  return (
    <header className="wx-encounter-compose-editor-header" style={editorHeader}>
      <div style={{ minWidth: 0 }}>
        <div style={eyebrow}>Current section</div>
        <div style={editorTitleRow}>
          <h2 ref={headingRef} tabIndex={-1} style={editorTitle}>
            {section.heading}
          </h2>
          {chip?.blocksFinalize ? (
            <span className="wx-encounter-required-badge" style={requiredBadge}>
              {chip.label}
            </span>
          ) : (
            <span style={optionalBadge}>{chip?.label}</span>
          )}
        </div>
        <p style={editorDescription}>{describeSection(section)}</p>
        <p style={editorAction}>{sectionAction(facts)}</p>
      </div>

      {section.entries.length > 0 ? (
        <div style={selectionCounter}>
          <strong>{selectionCount}</strong>
          <span>{selectionCount === 1 ? "statement selected" : "statements selected"}</span>
        </div>
      ) : null}
    </header>
  );
}
