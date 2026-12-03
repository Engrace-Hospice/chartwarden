// F-238 — records requested for a prospect (outbound cover sheet + inbound code matching).

export { normaliseFaxNumber } from "../fax/fax-number";
export {
  type OutboundFaxRequest,
  type OutboundFaxResult,
  type OutboundFaxTransport,
  createStubOutboundFaxTransport,
  createUnconfiguredOutboundFaxTransport,
  selectOutboundFaxTransport,
} from "../fax/outbound-fax";
export {
  COVER_SHEET_CODE_SIZE,
  type CoverSheetSubject,
  RECORDS_REQUEST_KIND_LABEL,
  type RenderedCoverSheet,
  renderRecordsRequestCoverSheetPdf,
} from "./cover-sheet";
export {
  M22_RECORDS_REQUEST_EXPIRY_PLATFORM_JOB_ID,
  M22_RECORDS_REQUEST_EXPIRY_QUEUE,
  registerRecordsRequestExpiryWorker,
  runRecordsRequestExpiryFanout,
  scheduleRecordsRequestExpiry,
} from "./expiry-worker";
export {
  RECORDS_REQUEST_SCAN_PAGES,
  type RecordsRequestConflictKind,
  type RecordsRequestConflictView,
  type RecordsRequestMatchSummary,
  markReceivedOnArrival,
  matchInboundRecordsRequest,
  recordsRequestConflicts,
} from "./inbound-match";
export {
  createDbRecordsRequestService,
  expireRecordsRequestsForOrg,
} from "./records-request-db";
export {
  FAX_SENDING_STALE_AFTER_MS,
  RECORDS_REQUEST_FAX_STATUSES,
  type RecordsRequestFaxStatus,
  type RecordsRequestFaxStore,
  type RecordsRequestFaxView,
  type SendRecordsRequestFaxResult,
  createInMemoryRecordsRequestFaxStore,
  sendRecordsRequestFax,
} from "./records-request-fax";
export { createDbRecordsRequestFaxStore } from "./records-request-fax-db";
export {
  type RecordsRequestRouteDeps,
  registerRecordsRequestRoutes,
} from "./records-request-routes";
export * from "./records-request-service";
