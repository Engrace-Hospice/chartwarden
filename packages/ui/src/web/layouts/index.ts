// @chartwarden/ui — layout kit (F0-T04, ADR-0030). Tier-1 regions + foundational Tier-2 pattern
// layouts from CHARTWARDEN_UI_LAYOUT_PATTERNS.md. Screens compose these instead of reinventing layout.

export type {
  AdminSplitLayoutProps,
  CenteredCardLayoutProps,
  CenteredStatusLayoutProps,
  DashboardLayoutProps,
  DetailPageLayoutProps,
  PatientWorkspaceLayoutProps,
  StepperWorkflowLayoutProps,
  WorkQueueLayoutProps,
} from "./patterns";
export {
  AdminSplitLayout,
  CenteredCardLayout,
  CenteredStatusLayout,
  DashboardLayout,
  DetailPageLayout,
  PatientWorkspaceLayout,
  StepperWorkflowLayout,
  WorkQueueLayout,
} from "./patterns";
export type {
  KpiCardProps,
  PageHeaderProps,
  PatientBannerProps,
  RightDetailPanelProps,
} from "./regions";
export {
  FilterBar,
  KpiCard,
  KpiStrip,
  LeftNavRail,
  PageHeader,
  PatientBanner,
  RightDetailPanel,
  StickyFooterActions,
} from "./regions";
