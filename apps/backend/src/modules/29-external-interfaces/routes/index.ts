// apps/backend/src/modules/29-external-interfaces/routes — M29's HTTP surface barrel (§4.1/§4.2, M29-T08).
export {
  type FeedRouteDeps,
  type LabRouteDeps,
  type M29RouteServices,
  type MessageRouteDeps,
  type NppesRouteDeps,
  type NppesSyncTriggerPort,
  type OpsRouteDeps,
  type ProposalRouteDeps,
  mountM29Routes,
  registerFeedRoutes,
  registerLabRoutes,
  registerMessageRoutes,
  registerNppesRoutes,
  registerOpsRoutes,
  registerProposalRoutes,
} from "./mount";
export {
  type FeedDetail,
  type FeedSummary,
  type LabObservationDetail,
  type M29Store,
  M29StoreError,
  type ProposalDetail,
  createInMemoryM29Store,
} from "./store";
export { createDrizzleM29Store } from "./store-drizzle";
