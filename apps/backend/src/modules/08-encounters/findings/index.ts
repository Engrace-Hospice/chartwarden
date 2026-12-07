// apps/backend/src/modules/08-encounters/findings — WF09: the per-visit findings of module 8 (ADLs, nutrition, weight history).
export * from "./adl";
export {
  type FindingsServiceDeps,
  createDrizzleFindingsService,
  loadRecordedFindings,
  loadRecordedRecords,
  readPriorAdl,
} from "./findings-drizzle";
export * from "./findings-guards";
export * from "./findings-memory";
export { type FindingsRouteDeps, registerFindingsRoutes } from "./findings-routes";
export * from "./findings-service";
export * from "./findings-typebox";
export * from "./nutrition";
export * from "./prior-adl";
export * from "./weight-history";
