import type { ScreenRegistryModule } from "@chartwarden/types";
import type { ComponentType } from "react";
// apps/web/src/modules/13-emar — M13 eMAR screen registration (Track B, ADR-0030, M13-T10).
// The §6.1 administration (eMAR) screens: the Patient eMAR (§6.1 #1, the bedside MAR-grid projection), the
// Administration Detail (§6.1 #11), the IV Continuous Session (§6.1 #5), the patient Missed-Dose inbox
// (§6.1 #8), the Reconciliation Worksheet (§6.1 #6), the Comfort Kit view (§6.1 #7), and the Administration
// Policy admin (§6.1 #12). Nav visibility is gated by the matching M13 permission key; the SERVER stays the
// only enforcement point (no frontend authz, ADR-0030 — out-of-scope resources 404, never 403; SUD-flagged
// rows redacted/skipped server-side).
//
// F-031 — this header used to end "…fill in as those write paths harden", which made the screens.ts corpus
// the only accurate inventory of what the app could not do. It is accurate the other way now. WHAT IS BUILT:
// single-dose / PRN / controlled-substance-with-witness administration + refusal + intentional hold (Patient
// eMAR); correct / void / acknowledge-caregiver / dispute-caregiver (Administration Detail); acknowledge
// (Missed-Dose inbox); record / update / add-caregiver-line / finalize / void (Reconciliation Worksheet);
// acknowledge-return (Comfort Kit); the tighten-only policy PUT (Administration Policy).
//
// The two surfaces this task first declined are built too, each once its missing PRODUCER was built:
//   • IV start / titrate / pause / resume / stop (§2.11 D11, #134). `administration_record.iv_session_id`
//     was written NOWHERE — no route could append a segment to a session, so `IV_SESSION_GRAPH`,
//     `assertIvSegmentLegal` and `checkIvRateBounds` were enforced at runtime by nothing.
//     `iv_continuous_start` mints the session now and every continuation names it; the buttons offered are
//     the ones the session's published state accepts, and the server still refuses the rest.
//   • The reconciliation "Send to prescriber" M12 draft mint (§2.8 D17). The draft is created against
//     M12's own route and linked back onto the decision via `resulting_medication_order_id` — a column
//     that had existed since M13-T02 with no writer, so a worksheet could not show which lines it had
//     actioned.
// The M22 eMAR PDF (apps/admin) and M28 FHIR MedicationAdministration projection remain deferred (Wave F/H
// deny-stubs).
import { lazy } from "react";

const AdministrationDetail = lazy(() =>
  import("./administration-detail").then((m) => ({ default: m.AdministrationDetail })),
);
const AdministrationPolicy = lazy(() =>
  import("./administration-policy").then((m) => ({ default: m.AdministrationPolicy })),
);
const ComfortKitView = lazy(() =>
  import("./comfort-kit-view").then((m) => ({ default: m.ComfortKitView })),
);
const IvSession = lazy(() => import("./iv-session").then((m) => ({ default: m.IvSession })));
const MissedDoseInbox = lazy(() =>
  import("./missed-dose-inbox").then((m) => ({ default: m.MissedDoseInbox })),
);
const PatientEmar = lazy(() => import("./patient-emar").then((m) => ({ default: m.PatientEmar })));
const ReconciliationWorksheet = lazy(() =>
  import("./reconciliation-worksheet").then((m) => ({ default: m.ReconciliationWorksheet })),
);

export const emarScreens: ScreenRegistryModule<ComponentType> = {
  moduleId: 13,
  slug: "13-emar",
  screens: [
    {
      // Patient eMAR — the bedside default landing surface; reached from the patient chart "eMAR" tab.
      id: "emar.patient-emar",
      path: "/patients/:patientId/emar",
      title: "eMAR",
      requiredPermission: "administration.read",
      screen: PatientEmar,
    },
    {
      // Administration detail — read-only audit-boundary detail; reached from the eMAR administrations list.
      id: "emar.administration-detail",
      path: "/patients/:patientId/administrations/:id",
      title: "Administration",
      requiredPermission: "administration.read",
      screen: AdministrationDetail,
    },
    {
      // IV continuous session — the IPU start→titrate→stop segment sequence; param path (no nav).
      id: "emar.iv-session",
      path: "/patients/:patientId/iv-sessions/:sessionId",
      title: "IV Continuous Session",
      requiredPermission: "administration.read",
      screen: IvSession,
    },
    {
      // Missed-dose inbox — patient-scoped queue of unacknowledged misses (route requires `patient`).
      id: "emar.missed-doses",
      path: "/patients/:patientId/missed-doses",
      title: "Missed Doses",
      requiredPermission: "administration.read_missed",
      screen: MissedDoseInbox,
    },
    {
      // Reconciliation worksheet — per-line decision view; reached from the patient chart; param path (no nav).
      id: "emar.reconciliation-worksheet",
      path: "/patients/:patientId/reconciliation/:worksheetId",
      title: "Medication Reconciliation",
      requiredPermission: "reconciliation.read",
      screen: ReconciliationWorksheet,
    },
    {
      // Comfort-kit view — drawdown/disposal detail; reached from the patient chart; param path (no nav).
      id: "emar.comfort-kit",
      path: "/patients/:patientId/comfort-kit/:deploymentId",
      title: "Comfort Kit",
      requiredPermission: "comfort_kit.read",
      screen: ComfortKitView,
    },
    {
      // Administration policy admin — grace window + PRN reassessment defaults (org-scoped, step-up).
      id: "emar.administration-policy",
      path: "/admin/administration-policy",
      title: "Administration Policy",
      navGroup: "Admin",
      requiredPermission: "administration.admin.policy",
      screen: AdministrationPolicy,
    },
  ],
};
