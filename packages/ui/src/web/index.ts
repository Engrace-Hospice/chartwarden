// @chartwarden/ui web — the React DOM rendering layer (ADR-0035): presentational components and
// the layout kit. May import `../core`; `../core` may never import here (dependency-cruiser
// `ui-core-renderer-free`). A React Native consumer would replace this layer, not reuse it.

export type {
  BillingModePick,
  ChoiceContext,
  ChoiceErrors,
  ChoiceForm,
  ChoiceFormCopy,
} from "./clearinghouse/clearinghouse-choice-form";
export {
  BLANK_CHOICE,
  ChoiceFormCard,
  SECRET_MAX,
  SECRET_MIN,
  TRANSMITTING_VENDORS,
  VENDORS,
  consequenceOf,
  isLeavingOutside,
  validateChoice,
} from "./clearinghouse/clearinghouse-choice-form";
export type {
  ClearinghouseActions,
  ClearinghouseMode,
  ClearinghouseSharedView,
  ClearinghouseVendor,
  ClearinghouseView,
  ClearinghouseWording,
} from "./clearinghouse/clearinghouse-model";
export {
  MODE_LABEL,
  OPERATOR_WORDING,
  VENDOR_LABEL,
  clearinghouseActions,
  clearinghouseFacts,
  isChosen,
  isTransmitting,
  needsSecret,
  testOutcomeText,
} from "./clearinghouse/clearinghouse-model";
export type { BreadcrumbItem } from "./components/breadcrumbs";
export { Breadcrumbs } from "./components/breadcrumbs";
export type { ButtonProps, ButtonSize, ButtonTone, IconButtonProps } from "./components/button";
export { Button, IconButton, softDangerBackground } from "./components/button";
export type { CardProps } from "./components/card";
export { Card } from "./components/card";
export type {
  ClaimsBillingDenyReason,
  ClaimsBillingPosture,
  ClaimsBillingState,
} from "./components/claims-billing-notice";
export {
  CLAIMS_BILLING_ADDON_REQUIRED_CODE,
  ClaimsBillingNotice,
  __resetClaimsBillingForTest,
  claimsBillingRefusalReason,
  noteClaimsBillingRefusal,
  primeClaimsBilling,
  useClaimsBilling,
} from "./components/claims-billing-notice";
export type { CodeSearchInputProps, CodeSearchSystem } from "./components/code-search-input";
export { CodeSearchInput } from "./components/code-search-input";
export type { CorrelationIdBadgeProps } from "./components/correlation-id-badge";
// Components
export { CorrelationIdBadge } from "./components/correlation-id-badge";
export type { CursorPaginationProps } from "./components/cursor-pagination";
export { CursorPagination } from "./components/cursor-pagination";
export type {
  DataTableColumn,
  DataTableColumnPriority,
  DataTableProps,
} from "./components/data-table";
export { DataTable } from "./components/data-table";
export { DegradedBanner } from "./components/degraded-banner";
export type { DrawerProps } from "./components/drawer";
export { Drawer } from "./components/drawer";
export type { EmptyStateProps } from "./components/empty-state";
export { EmptyState } from "./components/empty-state";
export type {
  EntityLookupFieldProps,
  EntityLookupLoadInput,
  EntityLookupLoadResult,
  EntityLookupOption,
} from "./components/entity-lookup-field";
export { EntityLookupField } from "./components/entity-lookup-field";
export type { ErrorBoundaryProps } from "./components/error-boundary";
export { ErrorBoundary } from "./components/error-boundary";
export type { DeniedStateProps, ErrorStateProps } from "./components/error-state";
export { DeniedState, ErrorState } from "./components/error-state";
export type { Fact, FactListProps, FactState } from "./components/fact-list";
export { FactList } from "./components/fact-list";
export type {
  SelectFieldProps,
  SelectOption,
  TextAreaFieldProps,
  TextFieldProps,
} from "./components/fields";
export { SelectField, TextAreaField, TextField } from "./components/fields";
export type { FormSectionProps } from "./components/form-section";
export { FormSection } from "./components/form-section";
export type { FieldErrors } from "./components/form-validation";
// Submit-time form validation + the typed-form draft kept across the step-up round trip (#597)
export { focusFirstInvalid, isValid } from "./components/form-validation";
export type { InlineAlertProps } from "./components/inline-alert";
export { InlineAlert } from "./components/inline-alert";
export type { LoadingSpinnerProps } from "./components/loading-spinner";
export { LoadingSpinner } from "./components/loading-spinner";
export type { NavLinkProps } from "./components/nav-link";
export { NavLink } from "./components/nav-link";
export type { OffsetPaginationProps } from "./components/offset-pagination";
export { OffsetPagination } from "./components/offset-pagination";
export type { InfoRow, PanelProps } from "./components/panel";
export { CountBadge, FlagChip, InfoRows, Panel } from "./components/panel";
export type { PendingAttestationAudience } from "./components/pending-attestation-warning";
export { PendingAttestationWarning } from "./components/pending-attestation-warning";
export type { NotFoundMeaning, ReadStatus } from "./components/read-status";
export { classifyRead, settleRead } from "./components/read-status";
export type { ReasonDialogProps, ReasonDialogRecordLine } from "./components/reason-dialog";
export { ReasonDialog } from "./components/reason-dialog";
export { SECRET_INPUT_PROPS } from "./components/secret-input-props";
export { StaleNotice } from "./components/stale-notice";
export type { StatGridProps } from "./components/stat-grid";
export { StatGrid } from "./components/stat-grid";
export type { StatusPillProps, StatusTone } from "./components/status-pill";
export { StatusPill } from "./components/status-pill";
export type { StepRailItem, StepRailProps, StepRailState } from "./components/step-rail";
// Wizard kit (2026-11 tenant onboarding): the step rail, "what settles this step", and the prompt every platform write goes through
export { StepRail } from "./components/step-rail";
export type { StepUpCardProps } from "./components/step-up-card";
export {
  STEP_UP_RETURN_STATE,
  StepUpCard,
  isStepUpReturn,
  safeReturnTo,
} from "./components/step-up-card";
export {
  STEP_UP_DRAFT_TTL_MS,
  discardStepUpDrafts,
  peekStepUpDraft,
  peekStepUpMemoryDraft,
  stashStepUpDraft,
  stashStepUpMemoryDraft,
  useStepUpDraft,
  useStepUpMemoryDraft,
} from "./components/step-up-draft";
export type { ReverifyLinkProps } from "./components/step-up-link";
export {
  ReverifyLink,
  STEP_UP_REQUIRED_CODE,
  isStepUpRequired,
  stepUpPath,
} from "./components/step-up-link";
export { TableScroll } from "./components/table-scroll";
export type { UnstyledListProps } from "./components/unstyled-list";
export { UnstyledList } from "./components/unstyled-list";
export { useReloadFocus } from "./components/use-reload-focus";
export type {
  WorkflowStep,
  WorkflowStepState,
  WorkflowStepperProps,
} from "./components/workflow-stepper";
export { WorkflowStepper } from "./components/workflow-stepper";
export type { WriteFailureNoticeProps } from "./components/write-failure-notice";
export { WriteFailureNotice } from "./components/write-failure-notice";
export { DEFAULT_DEBOUNCE_MS, useDebouncedValue } from "./hooks/use-debounced-value";
export { useDisclosureDismiss } from "./hooks/use-disclosure-dismiss";
export type { DrawerA11yProps } from "./hooks/use-drawer-a11y";
export { useDrawerA11y } from "./hooks/use-drawer-a11y";
export { refocusEditorReturn, useEditorFocus } from "./hooks/use-editor-focus";
export type { Loaded } from "./hooks/use-load";
// Hoisted from the admin onboarding wizard so the tenant wizard shares them: one read (`useLoad`), the lane-neutral rail/progress
// helpers, and step 7's clearinghouse model + choice form (the view schema is the same on both lanes).
export { useLoad } from "./hooks/use-load";
export type { OffCanvasNav } from "./hooks/use-off-canvas-nav";
export { useOffCanvasNav } from "./hooks/use-off-canvas-nav";
export { useRequestGuard } from "./hooks/use-request-guard";
export { useRestoreFocus } from "./hooks/use-restore-focus";
export type { SelectionParam } from "./hooks/use-selection-param";
export { useSelectionParam } from "./hooks/use-selection-param";
export type { StaleSelectionOptions } from "./hooks/use-stale-selection";
export { STALE_SELECTION_MESSAGE, useStaleSelection } from "./hooks/use-stale-selection";
// Layout kit — Tier-1 regions + foundational pattern layouts (ADR-0030, CHARTWARDEN_UI_LAYOUT_PATTERNS.md)
export * from "./layouts";
export type { WizardOwnerKey, WizardRailStep, WizardRailView } from "./onboarding-wizard";
export {
  OUTSIDE_SKIP_RATIONALE,
  defaultStepKey,
  gatingProgress,
  isSettledStep,
  isSystemSkip,
  railItemsOf,
} from "./onboarding-wizard";
export type { ConfirmDialogProps } from "./system/confirm-dialog";
export { ConfirmDialog } from "./system/confirm-dialog";
export type { GlyphName, GlyphProps } from "./system/glyphs";
export { Glyph } from "./system/glyphs";
export type {
  BlockingDialogProps,
  CeremonyModalProps,
  CountdownChipProps,
  GateItem,
  GateStatus,
  GateStepperProps,
  GuardChipProps,
} from "./system/guardrail";
// ChartWarden system primitives (R0.3, DESIGN.md §7–§9) — the Guardrail / Sensitivity / Provenance
// systems that define ChartWarden, as reusable components mapped 1:1 to the D1–D3 boards.
export {
  BlockingDialog,
  CeremonyModal,
  CountdownChip,
  GateStepper,
  GuardChip,
} from "./system/guardrail";
export type { InteractiveRowProps } from "./system/interactive-row";
// The activatable data row (#32) — a <tr> that opens a drawer is a control, and must be reachable
// by keyboard, not only by pointer.
export { interactiveRowProps } from "./system/interactive-row";
export type { ModalProps } from "./system/modal";
// The focus-trapped modal shell (UI-005) — exported so callers build their own dialogs on it
// instead of hand-rolling a scrim+panel (the ≥9 module copies this task migrates); ConfirmDialog and
// the Guardrail ceremonies above already compose it.
export { Modal } from "./system/modal";
export type { AiSuggestionCardProps, DerivedBadgeProps } from "./system/provenance";
export { AiSuggestionCard, DerivedBadge } from "./system/provenance";
export type {
  BreakGlassBannerProps,
  ConsentBadgeProps,
  MaskedIdentifierProps,
  SealedBlockProps,
} from "./system/sensitivity";
export {
  BreakGlassBanner,
  ConsentBadge,
  MaskedIdentifier,
  SealedBlock,
  maskTail,
} from "./system/sensitivity";
export type { SkipLinkProps } from "./system/skip-link";
export { SkipLink } from "./system/skip-link";
export type { ToastContextValue, ToastOptions, ToastTone } from "./system/toast";
export { ToastProvider, useOptionalToast, useToast } from "./system/toast";
export type { ThemeMode } from "./theme/theme-mode";
export { applyTheme, initTheme, resolvedTheme, useTheme } from "./theme/theme-mode";
// Theme — Lantern token pointers (CSS-var references) + No-Line helpers (R0.2, DESIGN.md §2/§3/§10)
// `tint` is exported (F-077) because it was not: the care-plan guard chip hand-rolled
// `color-mix(… 14% …)` at a call site that could not import the 12% helper, and that 2-point
// deviation is what pushed it under the WCAG AA floor. A shared helper nothing can import is a
// shared helper that gets re-implemented slightly differently.
export { cardSurface, ghostBorder, t, tint } from "./theme/tokens";
