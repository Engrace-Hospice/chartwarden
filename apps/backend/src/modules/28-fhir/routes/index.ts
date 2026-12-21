// apps/backend/src/modules/28-fhir/routes/index.ts — M28 route surface barrel.

export { sampleFhirBaaCoverage, warnOnFhirBaaGap } from "./client-baa-ops";
export {
  ABAC_BULK_EXPORT_CANCEL,
  ABAC_CLIENT_ORG,
  ABAC_INBOUND_OWNER_MATCH,
  ABAC_IN_ORG,
  P,
  STEP_UP,
} from "./guards";
export { parse, parseQuery } from "./m28-typebox";
export {
  type AdminClientsRouteDeps,
  type AdminConfigRouteDeps,
  type AdminExportRouteDeps,
  type AdminInboundRouteDeps,
  type FhirAssertionReplayGuard,
  type FhirDisclosureAuditPort,
  type FhirJwksFetcher,
  type FhirR4RouteDeps,
  type FhirReplayRedis,
  type FhirServedResource,
  type M28RouteServices,
  SERVED_RESOURCES,
  createHttpFhirJwksFetcher,
  createInMemoryFhirClientRateLimiter,
  createInMemoryFhirReplayGuard,
  createRedisFhirClientRateLimiter,
  createRedisFhirReplayGuard,
  mintFhirToken,
  mountM28Routes,
  projectResourceById,
  projectSearch,
  registerAdminClientRoutes,
  registerAdminConfigRoutes,
  registerAdminExportRoutes,
  registerAdminInboundRoutes,
  registerFhirR4Routes,
} from "./mount";
export {
  FHIR_JSON_CONTENT_TYPE,
  type FhirOperationOutcome,
  operationOutcome,
  sendOutcome,
} from "./operation-outcome";
export {
  type FhirRevocationCascadePort,
  type FhirRevocationCascadeResult,
  cascadeClientRevocation,
} from "./revocation-cascade";
export {
  type CreateClientArgs,
  type FhirBearerContext,
  type FhirBulkExportJobView,
  type FhirClientCreateResult,
  type FhirCredentialRotationResult,
  type FhirGatewayStore,
  type FhirInboundProposalView,
  type FhirSessionSummary,
  FhirStoreError,
  type FhirTenantConfigView,
  type FhirWriteOutboxPort,
  type InMemoryFhirGatewaySeed,
  NOOP_FHIR_OUTBOX,
  createInMemoryFhirGatewayStore,
} from "./store";
export {
  type FhirGatewayStoreDeps,
  createDrizzleFhirGatewayStore,
  mintFhirJti,
} from "./store-drizzle";
