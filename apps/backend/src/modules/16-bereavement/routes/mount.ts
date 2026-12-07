// apps/backend/src/modules/16-bereavement/routes/mount.ts — M16 route mount (§4.1) + plugin barrel.
//
// The four §4.1 route plugins (plans/lifecycle/risk · bereaved contacts · touchpoints · dashboards).
// `mountM16Routes` is the single composition-root entry (the M15/M24/M25/M26 mount precedent), mounted
// behind the same authenticate / security / error chain as every other module. Every route gates on its
// §4.7 `requirePermission` key plus its §4.8 ABAC binding; the two close routes add the step-up gate; every
// mutation declares `Idempotency-Key` (ADR-0021) and every state transition requires `If-Match` (§2.5).
import type { FastifyInstance } from "fastify";
import { registerBereavementAssessmentDraftRoutes } from "./assessment-draft.routes";
import { registerBereavedContactRoutes } from "./contacts.routes";
import { registerBereavementDashboardRoutes } from "./dashboard.routes";
import { registerBereavementGroupRoutes } from "./group.routes";
import type { M16RouteServices } from "./index";
import { registerBereavementLibraryRoutes } from "./library.routes";
import { registerBereavementMailingRoutes } from "./mailing.routes";
import { registerBereavementMemorialRoutes } from "./memorial.routes";
import { registerBereavementOutreachRoutes } from "./outreach.routes";
import { registerBereavementPhysicianLetterRoutes } from "./physician-letter.routes";
import { registerBereavementPlanRoutes } from "./plans.routes";

export {
  type DraftRouteDeps,
  registerBereavementAssessmentDraftRoutes,
} from "./assessment-draft.routes";
export { type ContactRouteDeps, registerBereavedContactRoutes } from "./contacts.routes";
export { type DashboardRouteDeps, registerBereavementDashboardRoutes } from "./dashboard.routes";
export { type GroupRouteDeps, registerBereavementGroupRoutes } from "./group.routes";
export { type LibraryRouteDeps, registerBereavementLibraryRoutes } from "./library.routes";
export { type MailingRouteDeps, registerBereavementMailingRoutes } from "./mailing.routes";
export { type MemorialRouteDeps, registerBereavementMemorialRoutes } from "./memorial.routes";
export { type OutreachRouteDeps, registerBereavementOutreachRoutes } from "./outreach.routes";
export {
  type LetterRouteDeps,
  registerBereavementPhysicianLetterRoutes,
} from "./physician-letter.routes";
export { type PlanRouteDeps, registerBereavementPlanRoutes } from "./plans.routes";

/** Mount every M16 §4.1 route plugin over the Drizzle-backed (or in-memory) read + write services. */
export function mountM16Routes(app: FastifyInstance, services: M16RouteServices): void {
  const { readService, writeService, draftService, letterService, mailingService, groupService } =
    services;
  registerBereavementPlanRoutes(app, { readService, writeService });
  registerBereavedContactRoutes(app, { writeService, readService });
  registerBereavementOutreachRoutes(app, { writeService });
  registerBereavementDashboardRoutes(app, { readService });
  registerBereavementAssessmentDraftRoutes(app, { draftService });
  registerBereavementPhysicianLetterRoutes(app, { letterService });
  registerBereavementMailingRoutes(app, { mailingService });
  registerBereavementGroupRoutes(app, { groupService });
  registerBereavementMemorialRoutes(app, { memorialService: services.memorialService });
  registerBereavementLibraryRoutes(app, { libraryService: services.libraryService });
}
