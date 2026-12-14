// apps/backend/src/modules/22-documents/outbox-consumers — M22-T06 the §4.11 outbox subscriptions +
// §4.12 disclosure gates. PHASE-1: pure decision core + real-seam resolvers ship; the live dispatcher
// binding is forward-declared/deferred (M6-T11 / M7-T08 precedent — this dir is not scanned by the
// arch:gaps event-catalog / seam-registry gates, so consuming `m6.*`/`m11.*`/… adds no edge; M22 deps
// stay `[1, 5]`).

export {
  type RenderGuardRefusal,
  type RenderGuardRequest,
  appealEnclosureIds,
  buildAppealPacketRenderGuard,
} from "./appeal-render-guard";
export {
  type BaaStatusProviderPort,
  resolveExternalBaaActive,
} from "./baa-gate";
export {
  type DocumentRequestBinding,
  M22_DOCUMENT_RENDER_CONSUMER,
  M22_DOCUMENT_REQUEST_BINDINGS,
  M22_DOCUMENT_REQUEST_BINDINGS_DEFERRED,
} from "./bindings";
export {
  type ConsentEvaluatorPort,
  SUD_CONSENT_TYPE,
  resolveSudConsentPresent,
} from "./consent-gate";
export {
  type DocumentBackRef,
  type DocumentRequestAction,
  type DocumentRequestEvent,
  type DocumentRequestFacts,
  type DocumentRequestPayload,
  type ExternalRecipientRef,
  M22_ANTICIPATED_DOCUMENT_REQUEST_EVENTS,
  M22_DOCUMENT_REQUEST_EVENTS,
  type PlannedRender,
  decideDocumentRequest,
} from "./decide-document-request";
export {
  type DocumentRequestConsumerDeps,
  MalformedRenderRequestError,
  buildM22DocumentRequestConsumer,
  normalizeDocumentRequest,
} from "./render-consumer";
