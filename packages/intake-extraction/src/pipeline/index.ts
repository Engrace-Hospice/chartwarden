// @chartwarden/intake-extraction — §7.1 W1 the DocLens extraction PIPELINE barrel.
export {
  CAPABILITY_UNAVAILABLE,
  type CapabilityResult,
  type ClassifiedPageResult,
  type DocLensCapabilityPort,
  type ExtractedCandidate,
  type VisionVerificationResult,
  denyStubDocLensCapability,
} from "./capability";
// F-236 (ADR-0048) — quote grounding: a model's verbatim quote → the Docling block box, or a refusal.
export {
  type GroundingBBox,
  type GroundingPage,
  type GroundingResult,
  groundQuote,
  normalizeForMatch,
} from "./grounding";
export {
  type ChartValue,
  type ClassifiedPage,
  type CommitIntent,
  DEFAULT_CLASSIFIER_CONFIDENCE_FLOOR,
  type Discrepancy,
  type PageRun,
  type PipelineCandidate,
  type PipelineRunInput,
  type PipelineRunResult,
  type ProvenanceRecord,
  type ReviewSession,
  type ReviewerDecision,
  buildProvenance,
  buildReviewSession,
  classifyPages,
  detectDiscrepancies,
  groupContiguousRuns,
  mergeVisionVerification,
  planCommitIntents,
  runExtractionPipeline,
} from "./pipeline";
// F-238 — the fax-packet splitter: one inbound fax → the documents inside it.
export {
  DUPLICATE_THRESHOLD,
  type PacketSegment,
  type SegmentBoundary,
  type SplitterBlock,
  type SplitterPage,
  headerDate,
  splitPacket,
} from "./splitter";
