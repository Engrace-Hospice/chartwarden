// apps/web/src/modules/08-encounters/compose — the open section's statement menu in the composer: a single-choice select (with the reason's
// suggestion hint and the fall link), a grid of tickable statements with their detail slots, or the note that a section has no presets
// (moved out of encounter-compose.tsx).
import { isDyspneaAssessmentCode, isPainAssessmentCode } from "@chartwarden/types";
import { SelectField, StatusPill } from "@chartwarden/ui";
import type { JSX } from "react";
import { useState } from "react";
import { humanize } from "../compose-text";
import { DyspneaAssessmentHelper, showsDyspneaHelper } from "../dyspnea-assessment-helper";
import {
  emptyVocabulary,
  emptyVocabularyText,
  emptyVocabularyTitle,
  entryCard,
  entryCardSelected,
  entryCheckbox,
  entryContent,
  entryGrid,
  entryLabel,
  entryMetaRow,
  entryText,
  freeTextHint,
  slotGrid,
  slotPanel,
  slotPanelTitle,
} from "../encounter-compose-styles";
import {
  type DraftEntry,
  type DraftSections,
  type MenuEntry,
  type TemplateSection,
  isSingleChoice,
} from "../encounters-api";
import { FallLinkField, type FallLinkFieldProps } from "../fall-link-field";
import { PainAssessmentHelper, showsPainHelper } from "../pain-assessment-helper";
import { SlotInput } from "../slot-input";
import { PLAN_SECTION_ID, REASON_SECTION_ID, VITALS_SECTION_ID } from "./compose-model";

interface StatementGroup {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly MenuEntry[];
}

function groupStatements(entries: readonly MenuEntry[]): StatementGroup[] {
  const groups = new Map<string, StatementGroup>();
  for (const entry of entries) {
    const id = entry.bodySystem ?? "other";
    const existing = groups.get(id);
    groups.set(id, {
      id,
      label: id === "other" ? "Other" : humanize(id),
      entries: [...(existing?.entries ?? []), entry],
    });
  }
  return [...groups.values()];
}

export interface StatementMenuProps {
  /** The open section. */
  readonly section: TemplateSection;
  /** Every section of the template: a statement already recorded in another one is locked here. */
  readonly sections: readonly TemplateSection[];
  readonly draft: DraftSections;
  readonly disabled: boolean;
  readonly discipline: string;
  readonly encounterType: string;
  /** The reason the scheduled visit's purpose suggested, held as an unsaved choice. */
  readonly suggestion: { readonly code: string; readonly from: string } | null;
  readonly selectionsDirty: boolean;
  /** The reason is "follow-up after a fall": the fall link shows beside it. */
  readonly reasonIsFall: boolean;
  readonly fallLink: Omit<FallLinkFieldProps, "disabled">;
  readonly onChooseOne: (section: TemplateSection, code: string) => void;
  readonly onToggleEntry: (sectionId: string, entry: MenuEntry) => void;
  readonly onSetSlot: (sectionId: string, code: string, slot: string, value: string) => void;
  readonly onOpenPlan: () => void;
}

export function StatementMenu({
  section,
  sections,
  draft,
  disabled,
  discipline,
  encounterType,
  suggestion,
  selectionsDirty,
  reasonIsFall,
  fallLink,
  onChooseOne,
  onToggleEntry,
  onSetSlot,
  onOpenPlan,
}: StatementMenuProps): JSX.Element | null {
  const selectedEntries = draft[section.sectionId]?.entries ?? [];
  const selectedCodes = new Set(selectedEntries.map((entry) => entry.code));
  const statementEntries = section.entries.filter(
    (entry) => !isPainAssessmentCode(entry.code) && !isDyspneaAssessmentCode(entry.code),
  );
  const groups = groupStatements(statementEntries);
  const [openGroup, setOpenGroup] = useState<string | null>(
    () =>
      groups.find((group) => group.entries.some((entry) => selectedCodes.has(entry.code)))?.id ??
      groups[0]?.id ??
      null,
  );

  if (
    section.entries.length === 0 &&
    (section.recordedPanel ||
      section.sectionId === VITALS_SECTION_ID ||
      section.sectionId === PLAN_SECTION_ID)
  ) {
    return null;
  }
  if (section.entries.length === 0) {
    return (
      <div style={emptyVocabulary}>
        <strong style={emptyVocabularyTitle}>No preset statements for this section</strong>
        <p style={emptyVocabularyText}>
          Add the documentation for this {humanize(discipline)} {humanize(encounterType)} in the
          free-text field below.
        </p>
      </div>
    );
  }
  if (isSingleChoice(section.entries)) {
    return (
      <>
        <SelectField
          label={section.heading}
          value={draft[section.sectionId]?.entries[0]?.code ?? ""}
          disabled={disabled}
          onChange={(e) => onChooseOne(section, e.target.value)}
          options={[
            { value: "", label: "Select…" },
            ...section.entries.map((e) => ({ value: e.code, label: e.label })),
          ]}
        />
        {section.sectionId === REASON_SECTION_ID &&
        suggestion !== null &&
        selectionsDirty &&
        draft[section.sectionId]?.entries[0]?.code === suggestion.code ? (
          <p style={freeTextHint}>
            Suggested from the scheduled visit ({suggestion.from}). Save to keep it, or choose
            another.
          </p>
        ) : null}
        {section.sectionId === REASON_SECTION_ID && reasonIsFall ? (
          <FallLinkField {...fallLink} disabled={disabled} />
        ) : null}
      </>
    );
  }
  // One statement, one place: a statement already recorded in another section is locked here so the note cannot carry it twice with
  // different values. The statement cards and the pain and dyspnea helpers' rows read the same rule.
  const recordedElsewhere = (code: string): TemplateSection | undefined =>
    draft[section.sectionId]?.entries.some((e) => e.code === code)
      ? undefined
      : sections.find(
          (s) =>
            s.sectionId !== section.sectionId &&
            draft[s.sectionId]?.entries.some((e) => e.code === code),
        );

  const renderCard = (entry: MenuEntry): JSX.Element => {
    const picked = selectedEntries.find((selected) => selected.code === entry.code);
    return (
      <StatementCard
        key={entry.code}
        sectionId={section.sectionId}
        entry={entry}
        picked={picked}
        elsewhere={recordedElsewhere(entry.code)}
        disabled={disabled}
        onToggleEntry={onToggleEntry}
        onSetSlot={onSetSlot}
      />
    );
  };

  return (
    <div style={entryGrid}>
      {groups.length > 1
        ? groups.map((group) => {
            const selectedCount = group.entries.filter((entry) =>
              selectedCodes.has(entry.code),
            ).length;
            const expanded = openGroup === group.id;
            return (
              <details
                key={group.id}
                name={`statement-groups-${section.sectionId}`}
                open={expanded}
                onToggle={(event) => {
                  const isOpen = event.currentTarget.open;
                  setOpenGroup((current) =>
                    isOpen ? group.id : current === group.id ? null : current,
                  );
                }}
                style={statementGroup}
              >
                <summary style={statementGroupSummary}>
                  <span style={statementGroupTitle}>{group.label}</span>
                  <span
                    style={{
                      ...statementGroupCount,
                      ...(selectedCount > 0 ? statementGroupCountActive : null),
                    }}
                  >
                    <strong>{selectedCount}</strong> of {group.entries.length} selected
                  </span>
                </summary>
                <div style={{ ...entryGrid, padding: "0 0.65rem 0.65rem" }}>
                  {group.entries.map(renderCard)}
                </div>
              </details>
            );
          })
        : statementEntries.map(renderCard)}
      {showsPainHelper(section.entries, draft[section.sectionId]?.entries ?? []) ? (
        <PainAssessmentHelper
          menu={section.entries}
          selected={draft[section.sectionId]?.entries ?? []}
          allSelected={Object.values(draft).flatMap((s) => s.entries)}
          disabled={disabled}
          recordedElsewhere={recordedElsewhere}
          onToggle={(entry) => onToggleEntry(section.sectionId, entry)}
          onSlot={(code, slot, value) => onSetSlot(section.sectionId, code, slot, value)}
          onOpenPlan={onOpenPlan}
        />
      ) : null}
      {showsDyspneaHelper(section.entries, draft[section.sectionId]?.entries ?? []) ? (
        <DyspneaAssessmentHelper
          menu={section.entries}
          selected={draft[section.sectionId]?.entries ?? []}
          allSelected={Object.values(draft).flatMap((s) => s.entries)}
          disabled={disabled}
          recordedElsewhere={recordedElsewhere}
          onToggle={(entry) => onToggleEntry(section.sectionId, entry)}
          onSlot={(code, slot, value) => onSetSlot(section.sectionId, code, slot, value)}
          onOpenPlan={onOpenPlan}
        />
      ) : null}
    </div>
  );
}

const statementGroup = {
  border: "1px solid color-mix(in srgb, var(--color-outline-variant) 45%, transparent)",
  borderRadius: "0.75rem",
  background: "var(--color-surface-container-low)",
} as const;

const statementGroupSummary = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "0.65rem",
  minHeight: "2.75rem",
  padding: "0.6rem 0.75rem",
  cursor: "pointer",
  listStylePosition: "inside",
} as const;

const statementGroupTitle = {
  fontSize: "0.78rem",
  fontWeight: 700,
  color: "var(--color-on-surface)",
} as const;

const statementGroupCount = {
  display: "inline-flex",
  alignItems: "center",
  gap: "0.2rem",
  flexShrink: 0,
  fontSize: "0.68rem",
  color: "var(--color-on-surface-variant)",
} as const;

const statementGroupCountActive = {
  color: "var(--color-primary)",
} as const;

const entrySelectedMark = {
  alignSelf: "flex-start",
  padding: "0.12rem 0.4rem",
  borderRadius: 999,
  background: "color-mix(in srgb, var(--color-primary) 17%, var(--color-surface))",
  color: "var(--color-primary)",
  fontSize: "0.66rem",
  lineHeight: 1.35,
  fontWeight: 750,
} as const;

interface StatementCardProps {
  readonly sectionId: string;
  readonly entry: MenuEntry;
  /** The author's selection of this statement, with the details they filled in; undefined when it is not ticked. */
  readonly picked: DraftEntry | undefined;
  /** The other section this statement is already recorded in, if any. */
  readonly elsewhere: TemplateSection | undefined;
  readonly disabled: boolean;
  readonly onToggleEntry: (sectionId: string, entry: MenuEntry) => void;
  readonly onSetSlot: (sectionId: string, code: string, slot: string, value: string) => void;
}

function StatementCard({
  sectionId,
  entry,
  picked,
  elsewhere,
  disabled,
  onToggleEntry,
  onSetSlot,
}: StatementCardProps): JSX.Element {
  const selected = picked !== undefined;
  return (
    <div
      style={{
        ...entryCard,
        ...(selected ? entryCardSelected : null),
      }}
    >
      <label style={entryLabel}>
        <input
          type="checkbox"
          checked={selected}
          disabled={disabled || elsewhere !== undefined}
          onChange={() => onToggleEntry(sectionId, entry)}
          style={entryCheckbox}
        />

        <span style={entryContent}>
          <span style={entryText}>{entry.label}</span>
          {selected ? (
            <span style={entrySelectedMark} aria-hidden="true">
              ✓ Selected
            </span>
          ) : null}

          {entry.bodySystem ? (
            <span style={entryMetaRow}>
              <StatusPill label={humanize(entry.bodySystem)} tone="neutral" />
            </span>
          ) : null}

          {elsewhere ? (
            <span style={entryMetaRow}>Already recorded in {elsewhere.heading}</span>
          ) : null}
        </span>
      </label>

      {picked && entry.slots.length > 0 ? (
        <div style={slotPanel}>
          <div style={slotPanelTitle}>Complete selected details</div>

          <div style={slotGrid}>
            {entry.slots.map((slot) => (
              <SlotInput
                key={slot}
                slot={slot}
                spec={entry.slotSpecs[slot]}
                value={String(picked.params[slot] ?? "")}
                onChange={(value) => onSetSlot(sectionId, entry.code, slot, value)}
                disabled={disabled}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
