import type { ScreenRegistryModule } from "@chartwarden/types";
import type { ComponentType } from "react";
// apps/web/src/modules/16-bereavement — M16 Bereavement screen registration (Track B / ADR-0030, §5.1).
// The read + write surface over the live /api/v1/bereavement backend (33 routes, M16-T06, plus the ADR-0109
// assessment-task, pre-death-draft and care-goal routes).
//
// Each `requiredPermission` is the REAL §4.7 M16 key the matching route gates on
// (apps/backend/src/modules/16-bereavement/permission-keys.ts → `M16_CONTRIBUTED_PERMISSIONS` in
// @chartwarden/auth) — this gates NAV VISIBILITY only; the server stays the authoritative enforcer, and an
// off-caseload plan is a non-leaking 404 from the server, never a frontend hide. A 404 there is deliberate:
// "this plan 403s" would tell an unauthorized caller that a particular patient died.
//
// TWO ROUTE-SHAPE DEPARTURES FROM §5.1, both because the architecture wins over the screen spec:
//
//   • §5.1 #7 proposes `/app/bereavement/contacts/:contactId`. M16 publishes no "get one contact" read —
//     a survivor is only ever returned inside their plan (route 2's rolled-up roster), which is what makes
//     the §7.13 redaction and the D10 volunteer scope ONE decision on ONE body. So the contact detail and
//     the §5.1 #13 grief screen are plan-scoped here rather than reading a route that does not exist.
//   • §5.1's paths are prefixed `/app/…`; the shell mounts module screens at the root, so the M15/M17/M18
//     convention (`/bereavement/…`) is followed.
//
// §5.1 modals are NOT separate registry entries — the assignment ceremonies, the add-contact form, the
// start/complete/cancel transitions, the opt-out review, the referral composer and the close ceremony each
// live inside the parent screen, because each one needs the parent's already-read row `version` for its
// `If-Match`. A modal that had to re-read the row could act on a version that moved in between.
import { lazy } from "react";

const BereavedContactDetail = lazy(() =>
  import("./contact-detail").then((m) => ({ default: m.BereavedContactDetail })),
);
const BereavementCloseoutView = lazy(() =>
  import("./closeout-view").then((m) => ({ default: m.BereavementCloseoutView })),
);
const BereavementCounselorDashboard = lazy(() =>
  import("./counselor-dashboard").then((m) => ({ default: m.BereavementCounselorDashboard })),
);
const BereavementGriefScreen = lazy(() =>
  import("./grief-screen").then((m) => ({ default: m.BereavementGriefScreen })),
);
const BereavementIntakeQueue = lazy(() =>
  import("./intake-queue").then((m) => ({ default: m.BereavementIntakeQueue })),
);
const MailingRunDetail = lazy(() =>
  import("./mailing-run-detail").then((m) => ({ default: m.MailingRunDetail })),
);
const MailingRuns = lazy(() => import("./mailing-runs").then((m) => ({ default: m.MailingRuns })));
const MailingSettings = lazy(() =>
  import("./mailing-settings").then((m) => ({ default: m.MailingSettings })),
);
const GriefLibrary = lazy(() =>
  import("./grief-library").then((m) => ({ default: m.GriefLibrary })),
);
const MemorialServiceDetail = lazy(() =>
  import("./memorial-detail").then((m) => ({ default: m.MemorialServiceDetail })),
);
const MemorialServices = lazy(() =>
  import("./memorial-list").then((m) => ({ default: m.MemorialServices })),
);
const SupportGroupDetail = lazy(() =>
  import("./group-detail").then((m) => ({ default: m.SupportGroupDetail })),
);
const SupportGroups = lazy(() =>
  import("./group-list").then((m) => ({ default: m.SupportGroups })),
);
const BereavementOutreachPlanner = lazy(() =>
  import("./outreach-planner").then((m) => ({ default: m.BereavementOutreachPlanner })),
);
const BereavementPlanDetail = lazy(() =>
  import("./plan-detail").then((m) => ({ default: m.BereavementPlanDetail })),
);
const BereavementPlanHistory = lazy(() =>
  import("./plan-history").then((m) => ({ default: m.BereavementPlanHistory })),
);
const PredeathAssessment = lazy(() =>
  import("./predeath-assessment").then((m) => ({ default: m.PredeathAssessment })),
);
const BereavementRiskView = lazy(() =>
  import("./risk-view").then((m) => ({ default: m.BereavementRiskView })),
);
const BereavementRosterSeed = lazy(() =>
  import("./roster-seed").then((m) => ({ default: m.BereavementRosterSeed })),
);
const BereavementSupervisorDashboard = lazy(() =>
  import("./supervisor-dashboard").then((m) => ({ default: m.BereavementSupervisorDashboard })),
);

export const bereavementScreens: ScreenRegistryModule<ComponentType> = {
  moduleId: 16,
  slug: "16-bereavement",
  screens: [
    // --- the two dashboards (§5.1 #1, #2) — the module's nav entry points ---
    {
      id: "bereavement.caseload",
      path: "/bereavement",
      title: "Bereavement",
      navGroup: "Bereavement",
      requiredPermission: "bereavement.dashboard.counselor",
      screen: BereavementCounselorDashboard,
    },
    {
      id: "bereavement.supervisor",
      path: "/bereavement/supervisor",
      title: "Bereavement Program",
      navGroup: "Bereavement",
      requiredPermission: "bereavement.dashboard.supervisor",
      screen: BereavementSupervisorDashboard,
    },
    // --- intake (§5.1 #4, with the #5 volunteer-assignment modal) ---
    {
      id: "bereavement.intake",
      path: "/bereavement/eligible",
      title: "Bereavement Intake",
      navGroup: "Bereavement",
      requiredPermission: "bereavement.plan.assign_counselor",
      screen: BereavementIntakeQueue,
    },
    // --- the plan (§5.1 #3), its opening ceremony (#6) and its closeout (#18) ---
    {
      id: "bereavement.plan",
      path: "/bereavement/plans/:planId",
      title: "Bereavement Plan",
      requiredPermission: "bereavement.plan.read",
      screen: BereavementPlanDetail,
    },
    {
      id: "bereavement.plan.seed",
      path: "/bereavement/plans/:planId/seed",
      title: "Seed Roster + Schedule",
      requiredPermission: "bereavement.plan.activate",
      screen: BereavementRosterSeed,
    },
    {
      id: "bereavement.plan.closeout",
      path: "/bereavement/plans/:planId/closeout",
      title: "Bereavement Closeout",
      requiredPermission: "bereavement.plan.read",
      screen: BereavementCloseoutView,
    },
    // --- the mailing program (ADR-0109 D10, routes 42-51): bereavement oversight only; the server enforces every key ---
    {
      id: "bereavement.mailings",
      path: "/bereavement/mailings",
      title: "Bereavement Mailings",
      navGroup: "Bereavement",
      requiredPermission: "bereavement.mailing.read",
      screen: MailingRuns,
    },
    {
      id: "bereavement.mailings.settings",
      path: "/bereavement/mailings/settings",
      title: "Mailing Settings",
      requiredPermission: "bereavement.mailing.manage",
      screen: MailingSettings,
    },
    {
      id: "bereavement.mailings.run",
      path: "/bereavement/mailings/runs/:runId",
      title: "Mailing Run",
      requiredPermission: "bereavement.mailing.read",
      screen: MailingRunDetail,
    },
    // --- the family programs (ADR-0109 D10 PR 3, routes 53-81): groups, memorial services, the grief library ---
    {
      id: "bereavement.groups",
      path: "/bereavement/groups",
      title: "Support Groups",
      navGroup: "Bereavement",
      requiredPermission: "bereavement.group.read",
      screen: SupportGroups,
    },
    {
      id: "bereavement.groups.detail",
      path: "/bereavement/groups/:groupId",
      title: "Support Group",
      requiredPermission: "bereavement.group.read",
      screen: SupportGroupDetail,
    },
    {
      id: "bereavement.memorials",
      path: "/bereavement/memorials",
      title: "Memorial Services",
      navGroup: "Bereavement",
      requiredPermission: "bereavement.memorial.rsvp",
      screen: MemorialServices,
    },
    {
      id: "bereavement.memorials.detail",
      path: "/bereavement/memorials/:serviceId",
      title: "Memorial Service",
      requiredPermission: "bereavement.memorial.rsvp",
      screen: MemorialServiceDetail,
    },
    {
      id: "bereavement.library",
      path: "/bereavement/library",
      title: "Grief Library",
      navGroup: "Bereavement",
      requiredPermission: "bereavement.library.read",
      screen: GriefLibrary,
    },
    // --- the touchpoint book (§5.1 #9, with the #10 / #11 modals) ---
    {
      id: "bereavement.plan.outreach",
      path: "/bereavement/plans/:planId/outreach",
      title: "Outreach Planner",
      requiredPermission: "bereavement.outreach.read",
      screen: BereavementOutreachPlanner,
    },
    // --- risk (§5.1 #12) ---
    {
      id: "bereavement.plan.risk",
      path: "/bereavement/plans/:planId/risk",
      title: "Bereavement Risk",
      requiredPermission: "bereavement.risk.read",
      screen: BereavementRiskView,
    },
    // --- the pre-death risk-assessment draft (ADR-0109 D5): addressed by ADMISSION, before any plan exists ---
    {
      id: "bereavement.predeath",
      path: "/bereavement/pre-death/:admissionId",
      title: "Pre-death Risk Assessment",
      requiredPermission: "bereavement.assessment_draft.read",
      screen: PredeathAssessment,
    },
    // --- the survivor (§5.1 #7, with the #15 opt-out modal) and their screen (#13, with #14) ---
    {
      id: "bereavement.contact",
      path: "/bereavement/plans/:planId/contacts/:contactId",
      title: "Bereaved Contact",
      requiredPermission: "bereavement.plan.read",
      screen: BereavedContactDetail,
    },
    {
      id: "bereavement.contact.screen",
      path: "/bereavement/plans/:planId/contacts/:contactId/screen",
      title: "Complicated Grief Screen",
      requiredPermission: "bereavement.contact.flag_complicated_grief",
      screen: BereavementGriefScreen,
    },
    // --- §7.15 survey reconstruction (§5.1 #19) ---
    {
      id: "bereavement.plan.history",
      path: "/bereavement/plans/:planId/history",
      title: "Bereavement Plan History",
      requiredPermission: "bereavement.plan.read",
      screen: BereavementPlanHistory,
    },
  ],
};
