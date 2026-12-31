// @chartwarden/types — Module 22 (Document Management) leaf contracts (M22-T01).
//
// Per ADR-0005 D1/D3 the cross-module CONTRACTS live in this leaf package: the M22 spec's references to
// the §4.3 published-seam interfaces (`packages/domain/documents/seam-interfaces.ts`) and the §4.10 outbox
// event payloads (`packages/types/events/m22.ts`) resolve their TYPE surface HERE so the downstream
// consumers (M28 FHIR projection, M31 portal, M33/M30 reporting + AI-governance, every source module's
// `m22-document-backref.ts`) import them with no `dependsOn` edge. The runtime seam impls + the M1
// seam-registry wiring land in later M22 tasks (§4.3 publishes five reader seams); the outbox dispatch +
// M36 alert assembly land later still.
//
// M22-T01 ships the type-level surface every later M22 task builds on: the §3.2 pgEnum value mirrors, the
// §4.10 `m22.*` outbox event names, the §3.6 per-table audit denylist (the M4 trigger arguments for
// M22-T03), and the §4.3 published reader-seam interfaces + their read DTOs. The two FEATURE packages
// `@chartwarden/forms` (Pillar 2 render + form-template domain) and `@chartwarden/intake-extraction` (Pillar 3
// DocLens domain) carry the pure-data domain layout. This file is type-only and importable by everyone
// with no edge.

// ── Leaf-safe shared id aliases (single definition site elsewhere; imported for internal use only so the
// package surface stays unambiguous under `export *` — re-exporting would be a TS2308 collision) ───────
import type { AdmissionId, OrgId, PatientId } from "./admission";
import type { IsoInstant } from "./care-plan";
import type { ClinicalLinkSummary } from "./clinical-link";

// ── M22-owned id aliases (mirror the §3.3 uuid PKs; packages/types cannot import @chartwarden/db) ──────────
export type DocumentId = string;
export type DocumentVersionId = string;
export type DocumentTagId = string;
export type DocumentAccessLogId = string;
export type DocumentLegalHoldId = string;
export type FormTemplateId = string;
export type FormTemplateVersionId = string;
export type TenantTemplateOverlayId = string;
export type FormFillId = string;
export type IntakeUploadBatchId = string;
export type ClassifiedPageId = string;
export type ExtractionJobId = string;
export type ExtractionCandidateId = string;
export type ExtractionDiscrepancyId = string;
export type ExtractionReviewId = string;
export type ExtractionDecisionId = string;
export type ExtractionProvenanceId = string;

// ── §3.2 pgEnum value mirrors (kept in lock-step with `packages/db/src/enums.ts`) ─────────────────────

/** §3.2 / §2.2.1 — the document retention taxonomy (mirrors `document_retention_class`). */
export type DocumentRetentionClass =
  | "compliance"
  | "clinical_record"
  | "bereavement"
  | "operational"
  | "intake_artifact"
  | "compliance_42cfr_part2";

/** §3.2 — how the document entered the platform (mirrors `document_source_kind`). */
export type DocumentSourceKind =
  | "form_render"
  | "user_upload"
  | "api_ingest"
  | "fax_ingest"
  | "portal_upload"
  | "extraction_writeback"
  | "consent_capture";

/** §3.2 — the owning-module artifact a document materializes (mirrors `document_aggregate_type`). */
export type DocumentAggregateType =
  | "election_statement"
  | "cti"
  | "f2f"
  | "notice_of_rights"
  | "nor"
  | "revocation"
  | "discharge_summary"
  | "nomnc"
  | "abn"
  | "hipaa_privacy_notice"
  | "code_status_directive"
  | "encounter"
  | "order_record"
  | "medication_order"
  | "medication_administration_record"
  | "medication_reconciliation_worksheet"
  | "patient_medication_list"
  | "comfort_kit_receipt"
  // M21 supply artifacts (mig 0196). `comfort_kit_receipt` above is M13's kit-DEPLOYMENT receipt;
  // these two are M21's dispatch manifest and its controlled-substance RETURN receipt.
  | "supply_bill_of_lading"
  | "comfort_kit_return_receipt"
  // M33 report artifacts (mig 0197) — the ad-hoc export, and one scheduled-report OCCURRENCE's render.
  | "report_export"
  | "report_schedule_run"
  // M6 referral inbox artifacts — uploaded before patient/admission matching, then linked in place.
  | "referral"
  // F-099 (mig 0239) — the artifacts behind six render requests that were emitted from production write
  // paths and consumed by nothing. M16's welcome packet files against `bereavement_letter` below and
  // needs no value here; M27's three are three types because they are separately retained and separately
  // superseded, and one type would make a PI render an idempotent skip of the ECR.
  | "hope_summary"
  | "safety_incident_report"
  | "appeal_packet"
  | "cost_report_ecr"
  | "cost_report_pi"
  | "cost_report_supporting_doc"
  | "body_release_authorization"
  | "idg_patient_packet"
  | "idg_minutes"
  | "aide_poc"
  | "msw_plan"
  | "spiritual_plan"
  | "volunteer_plan"
  | "bereavement_letter"
  // ADR-0109 D6 / D9 (mig 1347) — M16's two INTERNAL bereavement documents (the approved physician condolence letter and the
  // closure discharge summary). Each is its own type so M22 can refuse them by aggregate type: caseload membership never admits
  // them and the portal allowlist never lists them.
  | "bereavement_physician_letter"
  | "bereavement_discharge_summary"
  // ADR-0109 D10 (mig 1375) — the INTERNAL mailing batch PDF (every recipient's name and address), one per mailing run.
  | "bereavement_mailing_batch"
  // ADR-0109 D10 (mig 1392) — an org-level, PATIENT-FACING grief library item (a leaflet or a short video) M16 lists in the bereaved portal.
  | "bereavement_library_item"
  | "visit_confirmation"
  | "evv_verification"
  | "patient_amendment_statement_of_disagreement"
  | "consent_record"
  | "intake_source"
  // F-144 (#248, mig 0251) — the four M23 §4.10 document kinds behind
  // `m23.billing.document_render_requested`, the M24 §4.10 equivalent behind
  // `m24.medicaid_billing.document_render_requested`, and M25's `m25.denial_resolution_letter
  // .render_requested`. All six were catalogued render-request events with a published-in-spec
  // template and no producer emit site anywhere — a producer-side gap distinct from (and found by the
  // same sweep as) the catalog-declaration gaps F-099/F-100 fixed.
  | "noe_confirmation_receipt"
  | "notr_confirmation_receipt"
  | "claim_acknowledgment_letter"
  | "denial_appeal_cover_letter"
  | "medicaid_claim_acknowledgment_letter"
  | "denial_resolution_letter"
  // M25 ADR response packet (mig 1108) — the cover sheet and enclosure index for a filed ADR response.
  | "adr_response_packet"
  // M25 audit response packet (mig 1174) — the cover sheet and enclosure index for a filed audit response.
  | "audit_response_packet"
  // F-161 (#248, mig 0252) — the M7 care-plan PDF behind `m7.care_plan.version_signed`, whose own
  // catalog comment ("drives the M8 encounter gate + M22 PDF") was decisive and had no template at all.
  | "care_plan"
  // F-192 (#248, mig 0267) — the M6 transfer document behind `m6.transfer.created`, the M22 spec's own
  // "discharge_summary (transfer variant)" — a distinct type from `discharge_summary`, never a second
  // version of it.
  | "discharge_summary_transfer"
  // F-208 (#248, mig 0277) — the M9 printable assessment summary behind `m9.assessment.summary_requested`.
  // Distinct from `hope_summary` (M10's per-assessment render): no per-request id on the wire, so this
  // renders as one evolving per-patient document, versioned via the F-168 append mechanism.
  | "assessment_summary"
  // F-224 (#248, mig 0290) — the M19 caregiver / attending triage-call summaries (`recipientKind`).
  | "triage_summary_caregiver"
  | "triage_summary_attending"
  // FY2027 (mig 0380) — the 42 CFR 418.24(c) election statement addendum, one document per version.
  | "election_addendum"
  // Onboarding step 3 (mig 1423) — the signed BAA between ChartWarden and the tenant, uploaded by a platform operator.
  | "tenant_baa"
  | "other";

/** §3.2 / §2.2.1 — the document lifecycle (mirrors `document_status`). */
export type DocumentStatus = "active" | "superseded" | "legal_hold" | "destroyed_tombstone";

/** §3.2 — the two render backends (mirrors `form_render_engine`). */
export type FormRenderEngine = "react_pdf" | "puppeteer";

/** §3.2 / §2.2.4 — the render-instance lifecycle (mirrors `form_fill_status`). */
export type FormFillStatus = "queued" | "rendering" | "rendered" | "failed" | "delivered";

/** §3.2 / §2.2.5 — the intake-batch lifecycle incl. F19 split/parse-fail states (mirrors `intake_batch_status`). */
export type IntakeBatchStatus =
  | "uploaded"
  | "docling_complete"
  | "classifier_complete"
  | "extraction_complete"
  | "in_review"
  | "writeback_complete"
  | "discarded"
  | "split_into_children"
  | "split_resolved_no_split"
  | "parse_failed";

/** §3.2 — the per-page classifier output document type (mirrors `classified_page_doc_type`). */
export type ClassifiedPageDocType =
  | "discharge_summary"
  | "med_recon"
  | "hp"
  | "lab"
  | "imaging"
  | "consult"
  | "insurance_card"
  | "photo_id"
  | "advance_directive"
  | "dpoa"
  | "transfer_record"
  | "unknown";

/** §3.2 / §2.2.6 — the extraction-job lifecycle incl. F19 capability states (mirrors `extraction_job_status`). */
export type ExtractionJobStatus =
  | "queued"
  | "extracting"
  | "verifying"
  | "discrepancy_check"
  | "ready_for_review"
  | "in_review"
  | "committed"
  | "discarded"
  | "failed"
  | "awaiting_capability"
  | "stalled";

/** §3.2 — the per-field risk tier that gates bulk-approve (mirrors `extraction_candidate_risk_level`). */
export type ExtractionCandidateRiskLevel = "low" | "medium" | "high";

/** §3.2 — the value shape of an extracted field (mirrors `extraction_candidate_field_kind`). */
export type ExtractionCandidateFieldKind =
  | "text"
  | "code"
  | "date"
  | "boolean"
  | "measurement"
  | "enum";

/** §3.2 — the canonical code system a value resolved to (mirrors `extraction_candidate_code_system`). */
export type ExtractionCandidateCodeSystem =
  | "rxnorm"
  | "icd10"
  | "loinc"
  | "snomed"
  | "ndc"
  | "none";

/** §3.2 — cross-source vs chart-existing disagreement (mirrors `extraction_discrepancy_kind`). */
export type ExtractionDiscrepancyKind = "cross_source" | "chart_existing";

/** §3.2 — open/resolved (mirrors `extraction_discrepancy_status`). */
export type ExtractionDiscrepancyStatus = "open" | "resolved";

/** §3.2 — the reviewer's per-field action (mirrors `extraction_decision_kind`). */
export type ExtractionDecisionKind = "approve" | "approve_with_edit" | "reject";

/** §3.2 / §2.2.7 — the review-session lifecycle (mirrors `extraction_review_status`). */
export type ExtractionReviewStatus = "in_progress" | "complete" | "abandoned";

/** §3.2 — the owning module a writeback drafts into (mirrors `chart_target_module`). */
export type ChartTargetModule = "m5" | "m7" | "m9" | "m11" | "m12" | "m13" | "m22" | "m40";

/** §3.2 — the `auditRead` / access-log access classification (mirrors `document_access_kind`). */
export type DocumentAccessKind =
  | "metadata_read"
  | "content_download"
  | "signed_url_issued"
  | "signed_url_consumed"
  | "portal_view"
  | "disclosure_export";

/** §3.2 — the §164.528 accounting-of-disclosures purpose (mirrors `document_access_purpose`). */
export type DocumentAccessPurpose =
  | "treatment"
  | "payment"
  | "operations"
  | "disclosure"
  | "patient_access"
  | "amendment_review"
  | "survey_export";

// ── §3.3 owned-table names + §3.6 audit denylist (the M4 trigger arguments for M22-T03) ───────────────

/** The M22 owned tables (the manifest `ownedTables` set). */
export type M22TableName =
  | "document"
  | "document_upload"
  | "document_version"
  | "document_tag"
  | "document_access_log"
  | "document_legal_hold"
  | "form_template"
  | "form_template_version"
  | "tenant_template_overlay"
  | "form_fill"
  | "intake_upload_batch"
  | "intake_batch_relink"
  | "intake_records_request"
  | "intake_records_request_fax"
  | "classified_page"
  | "extraction_job"
  | "extraction_candidate"
  | "extraction_discrepancy"
  | "extraction_review"
  | "extraction_decision"
  | "extraction_provenance"
  | "object_destruction_tombstone";

/** Per-table audit denylist (§3.6, M11 D11 pattern). Free-text PHI / tenant-confidential / structural
 * columns that must NOT enter `audit_event.before/after` values — the M4 trigger substitutes a
 * `<scrubbed:N chars>` marker instead. Empty array = structural fields only (the table has no denylisted
 * column). Tables absent from the §3.6 table — `classified_page`, `extraction_job` — denylist nothing. */
export const M22_AUDIT_DENYLIST: { readonly [K in M22TableName]: readonly string[] } = {
  document: ["title", "metadata"],
  document_upload: ["title", "object_key", "expected_sha256_hex", "source_metadata"],
  document_version: ["byte_payload_cipher", "object_key"],
  document_tag: ["tag_value"],
  document_access_log: ["purpose", "recipient_class"],
  document_legal_hold: [],
  // CW-DS-01 (migration 1560) — the record of a destroyed object: the key carries the patient's opaque id, so the insert's audit snapshot scrubs it.
  object_destruction_tombstone: ["object_key"],
  form_template: [],
  // `payload_schema` is a serialized TypeBox RENDER CONTRACT (field structure — types/labels/validation
  // rules), not patient data — the table's own schema comment (packages/db/src/schema/documents/
  // form-template-version.ts) says so explicitly: "DENYLISTED in the audit trigger (§3.6 — structural,
  // not PHI)". TASK-063/WX-PR-016 resolution: the constant was the one that disagreed, not the migration
  // (which correctly runs this platform-shared table through the plain `chartwarden_audit_trigger()`, no
  // redaction). Was previously listed here in error.
  form_template_version: [],
  tenant_template_overlay: ["branding", "state_addendum"],
  form_fill: ["render_payload"],
  intake_upload_batch: ["source_metadata", "sud_evidence_cipher", "sud_resolution_reason"],
  // F-238 — append-only relink history; the reviewer's reason may name people.
  intake_batch_relink: ["reason"],
  // F-238 — an outbound request for a prospect's older records: who holds them (recipient) and the
  // free-text note / cancel reason may name people; the code, kinds, dates and status are structural.
  intake_records_request: [
    "recipient_name",
    "recipient_organization",
    "recipient_fax",
    "recipient_email",
    "records_requested_note",
    "cancel_reason",
  ],
  // F-238 — a fax send of a records request: the destination number and the provider's failure text.
  intake_records_request_fax: ["fax_number", "failure_reason"],
  classified_page: ["document_title", "identity_resolution_reason"],
  extraction_job: [],
  extraction_candidate: [
    "coding_flags_cipher",
    "value_text",
    "value_cipher",
    "vision_disagreement",
    "source_bounding_box",
  ],
  extraction_discrepancy: ["chart_existing_value", "resolution_value"],
  extraction_review: [],
  extraction_decision: ["edited_value", "reason"],
  extraction_provenance: ["source_bounding_box", "target_field_path"],
} as const;

// ── §4.10 outbox event names (the canonical wire identifiers the dispatcher + arch:gaps validate) ─────

/** The full §4.10 M22 outbox taxonomy, in canonical `m22.<entity>.<verb>` form. `m22.document.rendered`
 * is the single render-handshake return signal every source module's `m22-document-backref.ts` consumes;
 * `m22.document.rendered_critical_results` is the parallel M36 high-priority push (ADR-0024);
 * `m22.intake.sud_detected` opens M5's interim PrivacyFlag (D8); `m22.extraction.commit_requested` drives
 * the per-candidate chart writeback to M5/M7/M9/M11/M12/M13 (D5). Full publication + subscription wiring
 * lands in later M22 tasks. */
export const M22_EVENT_NAMES = [
  // document spine
  "m22.document.created",
  "m22.document.versioned",
  "m22.document.rendered",
  "m22.document.rendered_critical_results",
  "m22.document.render_failed",
  "m22.document.delivered",
  "m22.document.legal_hold_applied",
  "m22.document.legal_hold_released",
  "m22.document.tombstoned",
  "m22.document.deferred",
  "m22.document.statement_of_disagreement_published",
  // eraser
  "m22.eraser.legal_hold_skip",
  "m22.eraser.completed",
  // intake pipeline
  "m22.intake.uploaded",
  "m22.intake.docling_complete",
  "m22.intake.page_classified",
  "m22.intake.classification_confirmed",
  "m22.intake.multidoc_detected",
  "m22.intake.split_completed",
  "m22.intake.sud_detected",
  "m22.intake.sud_confirmed",
  "m22.intake.sud_rejected",
  "m22.intake.sud_relinked",
  "m22.intake.sud_withdrawn",
  "m22.intake.completed",
  "m22.intake.rejected",
  // extraction
  "m22.extraction.job_ready_for_review",
  "m22.extraction.review_required",
  "m22.extraction.discrepancy_detected",
  "m22.extraction.review_opened",
  "m22.extraction.review_completed",
  "m22.extraction.commit_requested",
  "m22.extraction.commit_completed",
  "m22.extraction.commit_failed",
  // templates / overlays
  "m22.form_template.published",
  "m22.tenant_overlay.published",
  // signed URLs / PHI bundle / media
  "m22.signed_url.issued",
  "m22.signed_url.consumed",
  "m22.phi_bundle.exported",
  "m22.media.disclosure_restricted",
] as const;

/** An M22 outbox event name (§4.10). */
export type M22EventName = (typeof M22_EVENT_NAMES)[number];

// ── §4.3 published-seam read DTOs (read-only projections; never Drizzle rows) ──────────────────────────

/** §4.3 — the document digest M28 (FHIR `DocumentReference`), M31 (portal), M33 (reporting) read. No
 * binary; never the byte payload — the bytes are reached via a separately-audited signed URL. */
export interface DocumentDigest {
  readonly documentId: DocumentId;
  readonly organizationId: OrgId;
  readonly patientId: PatientId | null;
  readonly admissionId: AdmissionId | null;
  readonly aggregateType: DocumentAggregateType;
  readonly aggregateId: string | null;
  readonly title: string;
  readonly retentionClass: DocumentRetentionClass;
  readonly status: DocumentStatus;
  readonly patientFacing: boolean;
  readonly activeVersionId: DocumentVersionId | null;
  readonly createdAt: IsoInstant;
  readonly updatedAt: IsoInstant;
}

/**
 * ADR-0109 D6 / D9 / D10 — the aggregate types that are INTERNAL to the agency (M16's physician condolence letter, discharge summary and mailing batch):
 * read by role only, render-only (no hand write), never portal-facing and never enclosed in a payer filing. ONE definition: M22's
 * internal-documents leaf re-exports it and M25's enclosure rule (`appealEnclosureRefusal`) reads it. A new internal template flags its
 * renderer descriptor AND is added here (a test fails if they disagree).
 */
export const INTERNAL_ONLY_DOCUMENT_AGGREGATE_TYPES: ReadonlySet<DocumentAggregateType> =
  new Set<DocumentAggregateType>([
    "bereavement_physician_letter",
    "bereavement_discharge_summary",
    "bereavement_mailing_batch",
  ]);

/**
 * ADR-0109 D10 — the internal types that are SEAM-ONLY: no generic M22 read admits them, not even the scope-bypass or oversight roles
 * (the by-id read, the list, the content mint and the ABAC predicate all answer as if the document did not exist). M16's mailing batch holds
 * EVERY family's name and mailing address, so it is handed out by exactly one door, `OrgDocumentAccessProvider`, which the oversight-only
 * `bereavement.mailing.dispatch` route calls. Always a subset of {@link INTERNAL_ONLY_DOCUMENT_AGGREGATE_TYPES} (a test pins it).
 */
export const SEAM_ONLY_DOCUMENT_AGGREGATE_TYPES: ReadonlySet<DocumentAggregateType> =
  new Set<DocumentAggregateType>(["bereavement_mailing_batch"]);

/**
 * ADR-0109 D10 (PR 3) — the ORG-LEVEL, patient-facing library types: agency content (no patient) a bereaved family reaches only through
 * `OrgDocumentAccessProvider.mintPortalLibraryUrl` (and staff through `mintOrgDownloadUrl`). NOT internal: staff upload them through M22's verified
 * upload, which accepts `video/mp4` for these types only.
 */
export const ORG_LIBRARY_DOCUMENT_AGGREGATE_TYPES: ReadonlySet<DocumentAggregateType> =
  new Set<DocumentAggregateType>(["bereavement_library_item"]);

/** §4.3 — the portal-safe digest (internal-only tags stripped; SUD content filtered per consent by the
 * reader). M31 only ever sees this projection, never {@link DocumentDigest}. */
export interface PortalDocumentDigest {
  readonly documentId: DocumentId;
  readonly aggregateType: DocumentAggregateType;
  readonly title: string;
  readonly activeVersionId: DocumentVersionId | null;
  readonly createdAt: IsoInstant;
}

/** §4.3 — the intake-throughput metrics M33 reporting + M30 quality measures read. */
export interface IntakeMetrics {
  readonly organizationId: OrgId;
  readonly bundlesProcessed: number;
  readonly bundlesInReview: number;
  readonly avgTimeToReviewMinutes: number;
  readonly candidatesApproved: number;
  readonly candidatesRejected: number;
}

/** §4.3 — one per-chart-field provenance record M28 (FHIR Provenance) + M30 (HQRP AI-governance) read. */
export interface ProvenanceRecord {
  readonly provenanceId: ExtractionProvenanceId;
  readonly extractionDecisionId: ExtractionDecisionId;
  readonly extractionCandidateId: ExtractionCandidateId;
  readonly sourceDocumentId: DocumentId;
  readonly sourceDocumentVersionId: DocumentVersionId;
  readonly sourcePage: number;
  readonly targetModule: ChartTargetModule;
  readonly targetFieldPath: string;
  readonly targetAggregateId: string | null;
  readonly classifierModelVersionRef: string;
  readonly extractorModelVersionRef: string;
  readonly visionVerifierModelVersionRef: string | null;
  readonly committedAt: IsoInstant;
}

// ── §4.3 the five seams this module publishes (impls injected at boot in a later M22 task; type-checked
// at boot via the M1 SeamRegistry `validateSeams()` gate) ──────────────────────────────────────────────

/** §4.3 — used by every source module's `m22-document-backref.ts` consumer to resolve the rendered
 * document for one of its aggregates after the render handshake. */
export interface RenderedDocumentProvider {
  getRenderedDocumentForAggregate(args: {
    readonly aggregateType: DocumentAggregateType;
    readonly aggregateId: string;
    readonly organizationId: OrgId;
  }): Promise<{
    documentId: DocumentId;
    versionId: DocumentVersionId;
    renderedAt: IsoInstant;
  } | null>;
}

/** §4.3 — used by M28 (FHIR `DocumentReference`), M31 (portal list), M33 (reporting). */
export interface DocumentReader {
  documentsForPatient(args: {
    readonly patientId: PatientId;
    readonly organizationId: OrgId;
    readonly aggregateType?: DocumentAggregateType;
    readonly sinceCursor?: string;
    readonly limit?: number;
  }): Promise<ReadonlyArray<DocumentDigest>>;

  documentMetadata(args: {
    readonly documentId: DocumentId;
    readonly organizationId: OrgId;
  }): Promise<DocumentDigest | null>;

  /**
   * M36 WP 3.2 clinical link: ids and status ONLY (never `title`, which is denylisted and may carry a patient
   * name, nor aggregate/content). Org-explicit (opens its own tenant context; callable outside a request) and
   * fails closed on a blank org or id. `null` = no such document in that org.
   * `status` is the document's own lifecycle status: `active` or `superseded` (still a real record, so the caller can
   * label the link). A `legal_hold` or `destroyed_tombstone` document returns `null`, exactly like a missing one: its
   * lifecycle state is itself sensitive and a destroyed record must not be linkable.
   * `patientId` is the document's patient (null for an org-level document; the caller refuses that);
   * `occurredAt` is `created_at`.
   */
  linkSummary(organizationId: string, id: string): Promise<ClinicalLinkSummary | null>;

  /**
   * The patient/admission link of a document whose ACTIVE version is exactly `documentVersionId` — used by
   * M6 to validate an uploaded admission-evidence document (NOR / election statement / CTI) before it
   * records the evidence. Null when the document is not visible, the version does not belong to it, or the
   * version is no longer the document's active version (superseded).
   */
  activeVersionLink(args: {
    readonly documentId: DocumentId;
    readonly documentVersionId: DocumentVersionId;
    readonly organizationId: OrgId;
  }): Promise<ActiveDocumentVersionLink | null>;
}

/** §4.3 DocumentReader.activeVersionLink — who/what an active document version is linked to. */
export interface ActiveDocumentVersionLink {
  readonly documentId: DocumentId;
  readonly documentVersionId: DocumentVersionId;
  readonly patientId: PatientId | null;
  readonly admissionId: AdmissionId | null;
}

/** §4.3 — used by M31 portal; strips internal-only tags + filters SUD content per consent. */
export interface PortalDocumentReader {
  documentsForPatient(args: {
    readonly patientId: PatientId;
    readonly organizationId: OrgId;
    readonly aggregateType?: DocumentAggregateType;
    readonly sinceCursor?: string;
  }): Promise<ReadonlyArray<PortalDocumentDigest>>;

  /**
   * F-225 (#248) — resolve the GOVERNED version a portal session may download for one document: the
   * document's ACTIVE version, only when the document belongs to `patientId`, is patient-facing and is not
   * superseded / destroyed. `null` for every other case (unknown, other patient's, not patient-facing,
   * no active version) — one indistinguishable answer, never a leak of which gate failed. This is a
   * RESOLUTION, not a disclosure: nothing is logged; `mintPortalDownloadUrl` re-verifies every gate.
   */
  resolvePortalDocumentVersion(args: {
    readonly documentId: DocumentId;
    readonly patientId: PatientId;
    readonly organizationId: OrgId;
  }): Promise<{ readonly documentVersionId: DocumentVersionId } | null>;

  /**
   * Mint the short-lived (<= 60 min) download URL for one document version. F-225 (#248): a successful mint
   * appends ONE `document_access_log` row (M22's §164.528 disclosure ledger) BEFORE the URL is returned —
   * if the append fails the mint throws and no URL leaves. A `{ denied }` result logs nothing (a refusal is
   * not a disclosure). `portalAccountId` / `portalSessionId` come from the server-assembled session, never
   * from the wire.
   */
  mintPortalDownloadUrl(args: {
    readonly documentVersionId: DocumentVersionId;
    readonly portalSessionId: string;
    readonly portalAccountId: string;
    readonly patientId: PatientId;
    readonly organizationId: OrgId;
  }): Promise<
    | { url: string; expiresAt: IsoInstant }
    | {
        denied: true;
        reason: "sud_consent_absent" | "not_patient_facing" | "not_owner" | "not_active";
      }
  >;
}

/** §4.3 — used by M33 reporting + M30 quality measures (intake throughput, time-to-review). */
export interface IntakeMetricsProvider {
  metricsForOrg(args: {
    readonly organizationId: OrgId;
    readonly from: IsoInstant;
    readonly to: IsoInstant;
  }): Promise<IntakeMetrics>;
}

/** §4.3 — used by M28 (FHIR Provenance) + M30 (HQRP AI-governance signal): per-chart-field provenance. */
export interface ExtractionProvenanceReader {
  provenanceForTargetAggregate(args: {
    readonly targetModule: ChartTargetModule;
    readonly targetAggregateId: string;
    readonly organizationId: OrgId;
  }): Promise<ReadonlyArray<ProvenanceRecord>>;
}

/** ADR-0109 D10 — why {@link OrgDocumentAccessProvider} refused to hand out a document. One indistinguishable family: the caller learns no more than "no". */
export type OrgDocumentDenialReason =
  | "not_found"
  | "wrong_type"
  | "not_org_level"
  | "not_active"
  | "no_active_version";

/**
 * CW-BR-10 — why {@link OrgDocumentAccessProvider.destroyOrgDocument} left a document alone. `held` = an active legal hold, status `legal_hold` or Part 2
 * class (nothing was touched). `held_after_destroy` = a hold (or another writer) got in AFTER the objects were deleted: the row is unchanged but the bytes are gone.
 */
export type OrgDocumentDestroyRefusalReason =
  | "not_found"
  | "wrong_type"
  | "not_org_level"
  | "held"
  | "held_after_destroy"
  | "already_destroyed";

/** CW-BR-10 — one not-yet-destroyed org-level document the seam offers a retention job. Ids and a timestamp only. */
export interface OrgDocumentPurgeCandidate {
  readonly documentId: DocumentId;
  readonly createdAt: IsoInstant;
  /** An active legal hold (M22 hold row or status), or Part 2 class: the job must leave it alone. */
  readonly held: boolean;
}

/**
 * ADR-0109 D10 — the ORG-LEVEL document door: a module that owns a document with NO patient (M16's mailing batch PDF: every recipient's name and mailing
 * address, filed under an internal-only aggregate type) mints its short-lived download URL through M22, instead of reaching into M22's tables or storing a
 * bucket key of its own. It is NOT a general document door: the caller names the aggregate types it may hand out (intersected with the seam-only
 * types), and the seam refuses any document of another type, any document that belongs to a patient, and anything not `active`. The accessor recorded
 * on the ledger is derived from the request context, never supplied by the caller. A successful mint appends ONE `document_access_log` row (the
 * §164.528 ledger) BEFORE the URL is returned; if the append fails the mint throws and no URL leaves. A `{ denied }` result logs nothing.
 */
export interface OrgDocumentAccessProvider {
  mintOrgDownloadUrl(args: {
    readonly organizationId: OrgId;
    readonly documentId: DocumentId;
    /** The aggregate types the CALLER's module may hand out. The seam INTERSECTS this with {@link SEAM_ONLY_DOCUMENT_AGGREGATE_TYPES} plus the
     *  org-level library types ({@link ORG_LIBRARY_DOCUMENT_AGGREGATE_TYPES}): it hands out nothing else, whatever the caller names. */
    readonly allowedAggregateTypes: readonly DocumentAggregateType[];
    // No accessor id: the seam derives the requesting member from the ambient request context (org + user -> their active membership), so a
    // caller cannot record the mint against someone else.
  }): Promise<
    | {
        readonly url: string;
        readonly expiresAt: IsoInstant;
        readonly documentVersionId: DocumentVersionId;
      }
    | { readonly denied: true; readonly reason: OrgDocumentDenialReason }
  >;
  /**
   * ADR-0109 D10 (PR 3) — describe an org-level document of a caller-named type (intersected exactly as above) WITHOUT handing it out: its active
   * version's MIME type and size. M16 checks a grief-library upload with it before listing it. Logs nothing (no URL leaves).
   */
  describeOrgDocument(args: {
    readonly organizationId: OrgId;
    readonly documentId: DocumentId;
    readonly allowedAggregateTypes: readonly DocumentAggregateType[];
  }): Promise<
    | { readonly mimeType: string; readonly byteSize: number }
    | { readonly denied: true; readonly reason: OrgDocumentDenialReason }
  >;
  /**
   * ADR-0109 D10 (PR 3) — the PORTAL door: a bereaved family's session mints a short-lived URL for a GRIEF-LIBRARY document only
   * ({@link ORG_LIBRARY_DOCUMENT_AGGREGATE_TYPES}; never a seam-only, internal or patient document, whatever the caller asks). The ledger row names
   * the portal account and session and lands BEFORE the URL is returned. The caller (M16) has already checked the item is published.
   */
  mintPortalLibraryUrl(args: {
    readonly organizationId: OrgId;
    readonly documentId: DocumentId;
    readonly portalAccountId: string;
    readonly portalSessionId: string;
  }): Promise<
    | {
        readonly url: string;
        readonly expiresAt: IsoInstant;
        readonly documentVersionId: DocumentVersionId;
      }
    | { readonly denied: true; readonly reason: OrgDocumentDenialReason }
  >;
  /**
   * CW-BR-10 — the retention job's list: the org-level, not-yet-destroyed documents of ONE seam-only type created before `createdBefore`, oldest first.
   * Ids, timestamps and the hold flag only. At most `limit` come back; `truncated` says there were more (the caller must then refuse to plan,
   * never act on a partial list). Any type that is not seam-only is `{ denied }`. Reads under the caller's org request context.
   */
  listOrgDocumentsForPurge(args: {
    readonly organizationId: OrgId;
    readonly aggregateType: DocumentAggregateType;
    readonly createdBefore: IsoInstant;
    readonly limit: number;
  }): Promise<
    | { readonly documents: readonly OrgDocumentPurgeCandidate[]; readonly truncated: boolean }
    | { readonly denied: true; readonly reason: "wrong_type" }
  >;
  /**
   * CW-BR-10 — destroy ONE org-level document of a seam-only type: every object version in the tenant bucket (version-aware, DR-019), then the row goes
   * `destroyed_tombstone` with no active version and its in-row cipher shredded. The `document` and `document_version` rows stay (ids, hashes, keys: no
   * PHI), and the audit trigger on both records the change. Refuses a held document (M22 hold row, status `legal_hold`, Part 2 class), a patient's
   * document, another type and a missing one; a second call is `already_destroyed`. Idempotent, so an interrupted run resumes. The caller (M16) owns the
   * retention rule and the M4 legal-hold check (it serialises against hold application with M4's per-org advisory lock, the M36 protocol); this seam
   * checks only M22's own holds. If a hold still lands after the objects were deleted the row is left as it was and the answer is
   * `held_after_destroy`: the bytes are gone, so the caller must alarm, never count it as a quiet refusal.
   */
  destroyOrgDocument(args: {
    readonly organizationId: OrgId;
    readonly documentId: DocumentId;
    /** The aggregate types the CALLER may destroy; intersected with the seam-only types, as the mint is. */
    readonly allowedAggregateTypes: readonly DocumentAggregateType[];
  }): Promise<
    | { readonly destroyed: true; readonly objectVersionsDestroyed: number }
    | { readonly refused: true; readonly reason: OrgDocumentDestroyRefusalReason }
  >;
}

// ── §2.2 / D1 per-tenant object storage PORT (interface only; the real MinIO client is injected at boot
// in a later M22 task). M22-T03 models storage as a pure planning surface: the lifecycle machines derive
// the per-tenant object key + presign descriptor as DATA; no network IO, no MinIO SDK import here. ───────

/** §11 D11 — the opaque presigned-download descriptor a lifecycle plan returns as data. The object key and
 * filename are PHI-free by construction (`{documentType}-{shortVersionId}.pdf`, the short id a random 12-char
 * token); the human-readable name is applied client-side via `Content-Disposition`, never in the key/URL. */
export interface SignedUrlDescriptor {
  readonly bucket: string;
  readonly objectKey: string;
  readonly ttlSeconds: number;
  readonly accessKind: DocumentAccessKind;
}

/** §11 D1 — the per-tenant object-storage seam. The lifecycle machines compute keys + presign descriptors
 * purely (see {@link deriveTenantBucket} / {@link deriveObjectKey}); the runtime impl (MinIO presign +
 * version-aware delete) is injected at boot. Modeled as a PORT so M22-T03 stays IO-free and unit-testable. */
export interface DocumentStorageProvider {
  /** Mint a short-TTL presigned GET URL for one object version (§4.12; the URL itself is never logged). */
  presignDownload(args: {
    readonly descriptor: SignedUrlDescriptor;
    readonly organizationId: OrgId;
  }): Promise<{ readonly url: string; readonly expiresAt: IsoInstant }>;
  /** Version-aware destruction: delete EVERY object version + delete-marker for the key (D12 / DR-019). */
  destroyAllObjectVersions(args: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly organizationId: OrgId;
  }): Promise<void>;
}

// ── A render-handshake back-ref shape reused across consumers (the §4.10 `m22.document.rendered` payload
// core that every source module's `m22-document-backref.ts` applies to its own row) ────────────────────

/** §2 / §4.10 — the back-ref every source module applies on `m22.document.rendered`. */
export interface DocumentBackRef {
  readonly aggregateType: DocumentAggregateType;
  readonly aggregateId: string;
  readonly documentId: DocumentId;
  readonly versionId: DocumentVersionId;
}

// Shared ids (`MembershipId` reviewer/accessor identity, etc.) are owned + re-exported by the
// `admission.ts` / `care-plan.ts` leaves; M22 DTOs that need them import-not-redefine to avoid a TS2308
// `export *` collision.
