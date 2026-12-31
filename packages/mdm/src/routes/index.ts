// @chartwarden/mdm — the route service + shared in-memory backend (M40-T07, §4.1, §7.6).
// The write/admin surface the backend routes call (reads go through the MdmEntityProvider seam),
// plus the one in-memory backend that produces both an MdmStore and the service over shared state.
export {
  type BaaRegisterEntry,
  type InMemoryMdmBackendSeed,
  type MdmRouteService,
  type MergeRequestRow,
  type NppesSyncRun,
  type PhysicianLicenseVerificationInput,
  createInMemoryMdmBackend,
} from "./service";
