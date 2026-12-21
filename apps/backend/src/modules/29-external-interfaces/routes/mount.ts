// apps/backend/src/modules/29-external-interfaces/routes/mount.ts — M29 route mount (§4.1/§4.2) + barrel.
//
// The six §4.1/§4.2 route plugin groups: feed + credential admin, ADT proposal review, HL7 message search /
// replay / retry / decrypt, NPPES administration, the read-mostly ops surface, and the clinician lab surface.
// `mountM29Routes` is the single composition-root entry (the M28/M32/M24 mount precedent), mounted behind the
// same authenticate / security / error chain as every other module.
import type { FastifyInstance } from "fastify";

import { registerFeedRoutes } from "./feed.routes";
import { registerLabRoutes } from "./labs.routes";
import { registerMessageRoutes } from "./message.routes";
import { type NppesSyncTriggerPort, registerNppesRoutes } from "./nppes.routes";
import { registerOpsRoutes } from "./ops.routes";
import { registerProposalRoutes } from "./proposal.routes";
import type { M29Store } from "./store";

export { type FeedRouteDeps, registerFeedRoutes } from "./feed.routes";
export { type LabRouteDeps, registerLabRoutes } from "./labs.routes";
export { type MessageRouteDeps, registerMessageRoutes } from "./message.routes";
export {
  type NppesRouteDeps,
  type NppesSyncTriggerPort,
  registerNppesRoutes,
} from "./nppes.routes";
export { type OpsRouteDeps, registerOpsRoutes } from "./ops.routes";
export { type ProposalRouteDeps, registerProposalRoutes } from "./proposal.routes";

/** The service surface every M29 route plugin composes over (bound at the composition root). */
export interface M29RouteServices {
  /** The Drizzle-backed repo (in-memory in tests / db-less boot). */
  readonly store: M29Store;
  /** GAP-045 — the §4.1.4 manual NPPES-sync enqueue. Absent ⇒ that one route 503s; everything else is
   *  unaffected (the nightly D11 repeatable is registered separately at the composition root). */
  readonly nppesSyncTrigger?: NppesSyncTriggerPort;
  /** F-181 — environment the feed-input production policy reads (defaults to `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Mount every M29 §4.1/§4.2 route plugin over the composed service surface. */
export function mountM29Routes(app: FastifyInstance, services: M29RouteServices): void {
  const { store } = services;
  registerFeedRoutes(app, { store, ...(services.env ? { env: services.env } : {}) });
  registerProposalRoutes(app, { store });
  registerMessageRoutes(app, { store });
  registerNppesRoutes(app, { store, syncTrigger: services.nppesSyncTrigger });
  registerOpsRoutes(app, { store });
  registerLabRoutes(app, { store });
}
