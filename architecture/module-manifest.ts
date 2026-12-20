/**
 * ChartWarden — Module Manifest (single source of truth for architecture fitness)
 * ---------------------------------------------------------------------------
 * Encodes, per logical module (the 41 in ARCHITECTURE §11):
 *   - codePaths:   the package(s) and backend route dir(s) that BELONG to the module
 *   - dependsOn:   the modules it MAY import from. This STARTED as a verbatim copy of the
 *                  ARCHITECTURE §20 dependency table and is no longer one — the manifest is the
 *                  source of truth and §20 is the derived view (AD-10). Deliberate divergences are
 *                  recorded, with their reasons, in the divergences table in ARCHITECTURE §20, and
 *                  `arch:architecture-sync` fails when a §20 row differs from this array without one.
 *                  There is no generator: change this array, then update the §20 row by hand.
 *   - ownedTables: the DB tables it owns. As of the M07-F02 manifest pass, ALL 41
 *                  modules are populated from their specs, so the ownership
 *                  check enforces the full corpus — no longer "enforces only what is
 *                  declared." A new module's tables are added here when its spec lands.
 *
 * SCOPE OF ownedTables — SERVER POSTGRESQL ONLY:
 *   ownedTables governs the central multi-tenant PostgreSQL schema only. It does NOT
 *   enumerate on-device / client-side stores. In particular, the mobile offline drafts
 *   in the @chartwarden/mobile-offline package — M09 `assessment_draft` and M10
 *   `hope_assessment_draft` (encrypted sqlcipher tables, device-derived keys, defined
 *   in their specs as raw CREATE TABLE, evict-on-logout) — are deliberately OUT OF SCOPE
 *   and are not manifest-owned. They carry no org_id/RLS server contract and are never
 *   referenced by check-table-ownership.ts, which scans server source paths only. New
 *   on-device tables follow the same rule: spec-documented, manifest-exempt.
 *
 * Read by:
 *   - .dependency-cruiser.cjs   (generates the import-boundary rules)
 *   - check-table-ownership.ts  (enforces table ownership)
 *   - the seam registry         (cross-module contracts live alongside dependsOn)
 *
 * CONVENTIONS
 *   - Backend code for a module lives at  apps/backend/src/modules/<NN-slug>/
 *   - Shared domain-area logic lives in   packages/<area>/
 *   - LEAVES (importable by everyone, depend on nothing app-specific):
 *       packages/shared, packages/types, packages/ui
 *   - FOUNDATION HELPERS (implicitly importable by every module — see ADR-0005 D4):
 *       packages/audit, packages/auth, packages/tenancy, packages/db/src/schema.
 *       A module may call audit()/requirePermission/withOrgContext and import its
 *       own Drizzle schema TYPES without listing 1–4 in dependsOn. Data access to
 *       another module's tables is still blocked by check-table-ownership.ts and the
 *       helper-only-table rule; the no-circular rule still forbids the foundation
 *       tier (M1–M3) from closing a cycle through a helper.
 *   - A module may import from: its own codePaths + its dependsOn's codePaths +
 *       LEAVES + FOUNDATION HELPERS.
 *   - Anything else is a boundary violation and fails CI.
 *
 * SEAM / OUTBOX CONSUMPTION NEEDS NO IMPORT EDGE (ADR-0005 D1):
 *   - A `dependsOn` edge is required ONLY for a compile-time import of the
 *     producer's package (its exported repository/service/reader/types).
 *   - Consuming another module ONLY via (a) an OUTBOX event (event name + payload
 *     type in packages/types) or (b) a BOOT-REGISTERED SEAM (interface type in
 *     packages/types, implementation injected at boot, listed in REQUIRED_SEAMS and
 *     validated by validateSeams()) adds NO dependsOn edge. Both channels are
 *     leaf-typed + runtime-wired, so there is no cross-package import to forbid.
 *   - `packages/foundation` is BANNED (ADR-0005 D3): it is in no codePath and no
 *     architecture §4 package list. Seam interfaces live in packages/types; outbox
 *     helper in packages/shared; withOrgContext+RLS in packages/tenancy; audit in
 *     packages/audit. A leaf must NEVER re-export a feature package.
 *
 * When a new module is specced: fill ownedTables, confirm codePaths, and (if it
 * compile-time-imports a new module) update dependsOn. Any dependsOn delta beyond
 * this manifest is made as ONE consolidated ADR per module, with a TRANSITIVE cycle
 * analysis (not just direct edges) — ADR-0005 D5. Nothing else changes.
 *
 * ⚠ DO NOT bulk-apply the "proposed manifest patch" / "Depends on:" lists from the module
 * specs. Those are RELATIONSHIP INVENTORIES (compile imports + seams + outbox + foundation
 * helpers), NOT the edge set. Per D1/D4 above, seam/outbox consumption and foundation helpers
 * (M1–M4) are NO-EDGE; applying the spec targets verbatim creates import cycles. The add-edge
 * proposals were reviewed and confirmed all no-edge — see audit/MANIFEST_DEPENDSON_REVIEW.md.
 */

export const LEAF_PACKAGES = ["packages/shared", "packages/types", "packages/ui"] as const;

/**
 * Foundation helper packages every module may import WITHOUT a dependsOn edge
 * (ADR-0005 D4). These expose the mandated platform calls that every PHI route
 * must make — audit(), requirePermission/requireAbac/requireSession, withOrgContext
 * + the RLS generator — plus the centralized Drizzle schema TYPE surface.
 *
 * Note: these are NOT leaves (they perform I/O and have internal deps). They are
 * appended to every module's allowed-import set so a module whose dependsOn omits
 * 1–4 can still satisfy the audit/authz/tenancy mandates. Guard rails that remain:
 *   - check-table-ownership.ts still blocks reading another module's tables;
 *   - the helper-only-table rule still blocks audit_event/outbox/idempotency schema;
 *   - no-circular still forbids the foundation tier (M1–M3) from importing a helper
 *     in a way that closes a cycle (the foundation tier audits via M1's trigger
 *     mechanism, not audit()).
 * Within packages/auth, only the published guard/identity/seams barrels are the
 * intended public surface; a depcruise sub-path refinement is a follow-up.
 */
export const FOUNDATION_HELPER_PACKAGES = [
  "packages/audit", // audit() / auditRead()  (M4)
  "packages/auth", // requireSession / requirePermission / requireAbac  (M2/M3)
  "packages/tenancy", // withOrgContext() + RLS policy generator  (M1)
  "packages/db/src/schema", // Drizzle schema TYPES (ownership enforced separately)
] as const;

/**
 * Tables that are written ONLY through a foundation helper, never by direct
 * insert/select from a feature module. The ownership check treats direct schema
 * imports of these from a non-owner module as a violation EXCEPT where the module
 * goes through the named helper (audit via packages/audit, outbox/idempotency via
 * packages/shared middleware). They are intentionally not "owned" by feature modules.
 */
export const HELPER_ONLY_TABLES = {
  audit_event: "packages/audit (audit()/auditRead() — never direct)",
  outbox_event: "packages/shared (outbox dispatcher — never direct)",
  idempotency_key: "packages/shared (idempotency middleware — never direct)",
} as const;

/**
 * Vendor npm packages that may be imported ONLY inside their adapter package
 * (ARCHITECTURE §25.14 adapter mandate). Any other import is a violation.
 */
export const VENDOR_ADAPTERS: Record<string, string> = {
  // npm package (regex)        ->  the only package allowed to import it
  "better-auth": "packages/auth",
  // Stripe is M35 Subscription Billing's vendor SDK (the former M34 `packages/saas` stub was
  // removed when M34's codePaths were renamed to packages/saas-tenant-platform).
  stripe: "packages/subscription-billing",
  twilio: "packages/messaging",
  postmark: "packages/messaging",
  "@anthropic-ai/sdk": "packages/ai-platform",
  "xero-node": "packages/xero-client", // ADR-0028
  "@gusto/embedded-api": "packages/gusto-client", // ADR-0028
  // ADR-0054 — Socket.IO server, Valkey adapter and the worker-side emitter live in one M1 directory.
  "socket.io": "apps/backend/src/bootstrap/realtime",
  "@socket.io/redis-adapter": "apps/backend/src/bootstrap/realtime",
  "@socket.io/redis-emitter": "apps/backend/src/bootstrap/realtime",
  // DoseSpot client is hand-rolled in packages/dosespot. Xero/Gusto SDKs are registered
  // above (ADR-0028) so they cannot leak out of their adapter; evv-aggregators and
  // triage-vendors are hand-rolled HTTP (no single SDK) but are codePath-governed.
};

export type ModuleId = number;

export interface ModuleDef {
  id: ModuleId;
  name: string;
  /** glob-able path prefixes this module owns */
  codePaths: string[];
  /** module ids this module may import from (ARCHITECTURE §20) */
  dependsOn: ModuleId[];
  /** DB tables owned by this module ([] until specced) */
  ownedTables: string[];
}

export const MODULES: ModuleDef[] = [
  {
    id: 1,
    name: "Foundation",
    codePaths: [
      "packages/db",
      "packages/shared",
      "packages/types",
      "packages/tenancy",
      "apps/backend/src/bootstrap",
      "apps/web/src/shell",
    ],
    dependsOn: [],
    ownedTables: [
      "organization",
      "organization_slug_alias",
      "provider_entity",
      "location",
      "user",
      "membership",
      "session",
      "account",
      "verification",
      "audit_event",
      "system_status",
      "feature_flag",
      "idempotency_key",
      "outbox_event",
      "outbox_consumer_receipt",
      // M01-F02: declared in the M1 spec but previously absent here (enforcement hole).
      "feature_flag_evaluation",
      "organization_settings_registry",
      "outbox_event_catalog",
      // WX-PR-014: the §4.8 BullMQ worker consumer-idempotency ledger (ProcessingLogPort).
      "processing_log",
    ],
  },
  {
    id: 2,
    name: "Identity & Org",
    codePaths: [
      "packages/auth/src/identity",
      "apps/backend/src/modules/02-identity",
      "apps/web/src/modules/02-identity",
    ],
    dependsOn: [1],
    // M02-F04: tenant_step_up_policy_override added (M2's step-up subsystem table).
    ownedTables: [
      "two_factor",
      "passkey",
      "organization_invitation",
      "tenant_step_up_policy_override",
      // GAP-011: the durable auditor magic-link token store (hash only) behind M2's AuditorSessionMinter.
      "auditor_magic_link",
      // GAP-115 follow-up: the durable, hash-only, bounded-use collaborator / funeral-home link store.
      "collaborator_link",
      // M2 §7.7: the append-only per-auditor BAA / engagement-terms acceptance evidence.
      "auditor_baa_acceptance",
      // GAP-043: the per-membership named-approval-authority registry M27's approver predicate keys on.
      "membership_elevated_approval",
      // ADR-0023 D2 (adjudicated): the device-attestation surface M3's `device_attestation_valid`
      // predicate and M18's `evv_device.m2_device_attestation_id` both already assert on. D2 offered
      // exactly two exits — a real ownedTables edit or deletion from the consuming specs — and this
      // surface has two consumers, one of which stores a row id for it.
      "device_attestation",
    ],
  },
  {
    id: 3,
    name: "Authorization",
    codePaths: [
      "packages/auth/src/rbac",
      "packages/auth/src/abac",
      "packages/auth/src/permissions",
      "packages/auth/src/roles",
      "packages/auth/src/breakglass",
      "packages/auth/src/engagements",
      "apps/backend/src/modules/03-authorization",
      "apps/web/src/modules/03-authorization",
    ],
    dependsOn: [1, 2], // +1: M3's production RBAC data layer (effective-permission Drizzle store) needs
    // M1's Drizzle client (@chartwarden/db), like M2's db-session-store; its §2.2 join also
    // reads the M1-owned `membership` table.
    ownedTables: [
      "role",
      "permission",
      "role_permission",
      "membership_role",
      "break_glass_event",
      "auditor_engagement",
    ],
  },
  {
    id: 4,
    name: "Audit & Compliance Log",
    codePaths: [
      "packages/audit",
      "apps/backend/src/modules/04-audit",
      "apps/web/src/modules/04-audit",
    ],
    dependsOn: [1, 2, 3],
    // M04-F02: audit_denylist_catalog + audit_action_catalog added (platform-shared reference tables
    // the M4 spec creates). The audit_event table itself stays M1-owned + helper-only.
    ownedTables: [
      "legal_hold",
      "legal_hold_audit_event",
      "destruction_certificate",
      "state_retention_override",
      "audit_export",
      "audit_seal",
      "audit_integrity_run",
      "audit_denylist_catalog",
      "audit_action_catalog",
    ],
  },
  {
    id: 36,
    name: "Secure Messaging & Alerts",
    codePaths: [
      "packages/messaging",
      "apps/backend/src/modules/36-messaging",
      "apps/web/src/modules/36-messaging",
      "apps/admin/src/modules/36-messaging",
    ],
    dependsOn: [1, 2, 3, 4],
    ownedTables: [
      "alert",
      "alert_payload_catalog",
      "alert_receipt",
      "alert_rule",
      "channel",
      "channel_member",
      "delivery_endpoint",
      "message",
      "message_entity_reference",
      "clinical_link",
      "communication_task",
      "communication_task_event",
      "clinical_handoff",
      "clinical_handoff_item",
      "clinical_handoff_event",
      "message_acknowledgment_request",
      "message_acknowledgment_event",
      "message_thread_access_grant",
      "message_break_glass_grant",
      "message_break_glass_review",
      "message_break_glass_read",
      "message_export_job",
      "message_export_download",
      "message_external_share",
      "message_external_session",
      "message_external_share_read",
      "message_family_setting",
      "message_family_contact",
      "message_family_invitation",
      "message_family_session",
      "message_family_access",
      "message_ack_broadcast",
      "message_ack_broadcast_recipient",
      "message_emergency",
      "message_emergency_recipient",
      "message_group_tag_recipient",
      "death_board",
      "death_board_item",
      "death_board_item_event",
      "death_notification",
      "alarm_source",
      "alarm_source_mapping",
      "alarm_ingest_event",
      "legal_hold_message",
      "message_redaction",
      "message_destruction_batch",
      "messaging_review_item",
      "chart_promotion_request",
      "tenant_handoff_policy",
      "tenant_sbar_policy",
      "message_pin",
      "message_poll",
      "message_poll_option",
      "message_poll_vote",
      "message_reaction",
      "message_revision",
      "message_draft",
      "scheduled_message",
      "message_afterhours_triage_link",
      "message_snooze",
      "message_reminder",
      "message_attachment",
      "attachment_access_event",
      "messaging_erase_block",
      "message_template",
      "tenant_message_template_overlay",
      "message_search_token",
      "message_search_index_state",
      "tenant_messaging_search_setting",
      "message_receipt",
      "notification_delivery",
      "presence",
      "tenant_alert_routing_override",
      "user_notification_preferences",
      "notification_template",
      "tenant_notification_template_overlay",
    ], // filled from M36 spec; +notification_template +overlay per ADR-0024 (moved from M14)
  },
  {
    id: 38,
    name: "Clinical Terminology Service",
    codePaths: [
      "packages/terminology",
      "packages/terminology-loader",
      "apps/backend/src/modules/38-terminology",
      "apps/web/src/modules/38-terminology",
    ],
    dependsOn: [1, 2, 3, 4],
    ownedTables: [
      "code_system",
      "code_system_version",
      "concept_carc",
      "concept_cvx",
      "concept_embedding",
      "concept_hcpcs",
      "concept_icd10cm",
      "concept_icd10pcs",
      "concept_loinc",
      "concept_ndc",
      "concept_rarc",
      "concept_revenue",
      "concept_rxnorm",
      "concept_snomed",
      "concept_staging",
      "deprecation_mapping",
      "terminology_license_attestation",
      "terminology_update_log",
      "value_set",
      "value_set_expansion",
      "value_set_member",
      "value_set_tenant_extension",
    ],
  },
  {
    id: 40,
    name: "Master Data Management",
    codePaths: ["packages/mdm", "apps/backend/src/modules/40-mdm", "apps/web/src/modules/40-mdm"],
    dependsOn: [1, 2, 3, 4],
    ownedTables: [
      "entity_relationship",
      "external_physician",
      "external_physician_tenant_overlay",
      "facility",
      "mdm_baa_record",
      "mdm_baa_required",
      "mdm_license_record",
      "mdm_physician_license_evidence",
      "mdm_provisional",
      "merge_request",
      "nppes_sync_coordination",
      "emergency_service_jurisdiction",
      "external_grief_resource",
      "nppes_sync_log",
      "payer",
      "mdm_medicaid_payer_program_classification",
    ],
  },
  {
    id: 41,
    name: "Billing — Commercial",
    codePaths: [
      "apps/backend/src/modules/41-billing-commercial",
      "apps/web/src/modules/41-billing-commercial",
    ],
    dependsOn: [1, 23, 40],
    ownedTables: [
      "commercial_payer_plan",
      "commercial_payer_route", // #721 - the payer id each clearinghouse routes a plan on
      "commercial_contract_rate", // #721 - contract rate terms per level of care
      "commercial_payer_enrollment",
      "commercial_enrollment_report", // ADR-0053 D7 - advisory clearinghouse enrollment reports (staff confirm)
      "commercial_authorization",
      "commercial_eligibility_check",
      "commercial_claim",
      "commercial_claim_line",
      "commercial_claim_state_history",
      "commercial_submission",
      "commercial_acknowledgment",
      "commercial_ack_cursor", // the acknowledgment pull position (an opaque vendor token, no PHI)
      "commercial_ack_quarantine", // acknowledgment events that were not applied (ids and a reason code, no PHI)
      "commercial_validation_run",
      "commercial_validation_result",
      "commercial_validation_override",
    ],
  },
  {
    id: 5,
    name: "Patient & Demographics",
    codePaths: ["apps/backend/src/modules/05-patient", "apps/web/src/modules/05-patient"],
    dependsOn: [1, 2, 3, 4, 36, 38, 40], // +1: M5 closes M1 boot-gate seams via the M1-owned bootstrap registry (M5-T07)
    ownedTables: [
      "patient",
      "patient_identifier",
      "patient_name_alias",
      "patient_address",
      "patient_phone",
      "patient_email",
      "patient_payer",
      "patient_code_status", // ADR-0104 — clinician-set code status history
      "patient_allergy", // F-238 — architecture §10.6.6 "Allergies → Module 5"
      "patient_wristband", // GAP-020 - the on-file side of the BCMA wrong_patient arm (digest only)
      "caregiver",
      "patient_caregiver",
      "emergency_contact",
      "patient_assignment",
      "patient_communication_preference",
      "patient_privacy_flag_snapshot",
      "patient_amendment_request",
      "patient_match_review",
      "patient_merge",
      "patient_intake_creation_correlation",
    ], // M07-F02 analogue
  },
  {
    id: 39,
    name: "Consent & Authorization Management",
    codePaths: [
      "packages/consent",
      "apps/backend/src/modules/39-consent",
      "apps/web/src/modules/39-consent",
    ],
    // ADR-0006: dropped 22 to break the manifest's 22↔39 cycle. Consent consumes
    // Module 22 document rendering/storage via a boot-registered forward seam
    // (DocumentRenderer/DocumentStorageProvider, deny-stub) — no import edge (ADR-0005 D1).
    dependsOn: [1, 2, 3, 4, 5],
    ownedTables: [
      "consent_document_link",
      "consent_eval_audit",
      "consent_expiration_reminder",
      "consent_record",
      "consent_record_dpoa_agent",
      "consent_record_recipient",
      "consent_renewal_cycle",
      "consent_revocation",
      "consent_type_catalog",
      "delegated_access",
      "tenant_consent_type_overlay",
    ],
  },
  {
    id: 6,
    name: "Admission, Election & Certification",
    codePaths: ["apps/backend/src/modules/06-admission", "apps/web/src/modules/06-admission"],
    dependsOn: [1, 5, 38, 40, 39], // +1: M6 registers its §4.7 reader seams via the M1-owned bootstrap registry (M6-T05)
    ownedTables: [
      "admission",
      "election_period",
      "election_statement",
      "certification_of_terminal_illness",
      "face_to_face_encounter",
      "level_of_care_period",
      "revocation_event",
      "discharge_event",
      "transfer_event",
      "referral",
      "referral_activity",
      "referral_note",
      "notice_of_rights_acknowledgment",
      "compliance_window",
      "admission_evidence",
      "medicaid_election_history_evidence",
      "election_addendum", // FY2027 — 42 CFR 418.24(c) election statement addendum (ADR-0015 D1 amendment)
      "nomnc_notice", // 10a — NOMNC delivery record per admission (ADR-0015 D5 amendment; record-keeping only)
      "expedited_review", // 10a — BFCC-QIO fast-track review facts (0..1 per notice)
      "expedited_deadline", // 10a — deadlines typed from the notice / the QIO's call, to the minute
    ],
  },
  {
    id: 7,
    name: "Care Plan (IPOC)",
    codePaths: ["apps/backend/src/modules/07-care-plan", "apps/web/src/modules/07-care-plan"],
    dependsOn: [1, 6, 38, 39], // +1: M7 registers its §7.8 CarePlanReader seam via the M1-owned bootstrap registry (M7-T04); +web: Track B in-task screens (ADR-0030), land in M7-T09
    ownedTables: [
      "care_plan",
      "care_plan_version",
      "care_plan_signature",
      "problem",
      "goal",
      "intervention",
      "care_plan_idg_decision_application",
      "care_plan_idg_proposed_change",
      "care_plan_change_proposal", // WF09 — a visit's proposed plan changes (draft → pending → accepted/dismissed)
      "problem_proposal", // F-238 — DocLens-extracted diagnoses awaiting clinician accept/dismiss
    ],
  }, // M07-F02
  {
    id: 8,
    name: "Encounters & Visit Notes",
    codePaths: [
      "apps/backend/src/modules/08-encounters",
      "packages/hearthnote",
      "packages/narrative-vocab",
      "apps/web/src/modules/08-encounters",
    ], // +web: Track B in-task screens (ADR-0030), land in M8-T12
    dependsOn: [1, 6, 7, 9, 36, 38], // +1: M8 registers its §4.7 owned seams (+ consumes M7's CarePlanReader, M9's LatestAssessmentProvider #125) via the M1-owned bootstrap registry (M8-T08)
    ownedTables: [
      "encounter",
      "encounter_signature",
      "encounter_addendum",
      "encounter_care_plan_link",
      "cosignature_request",
      "vitals",
      "mileage",
      "encounter_adl", // WF09 — per-visit ADL record
      "encounter_nutrition", // WF09 — per-visit nutrition and hydration record
      "hearthnote_selection",
      "hearthnote_assembled_output",
      "hearthnote_llm_modification",
      "documentation_obligation_policy", // ADR-0113 — per-tenant closure-clock mode + threshold (org-level, no patient)
      "documentation_obligation_override", // ADR-0113 — supervisor override of the block (append-only, org-level)
      "encounter_draft_confirmation", // ADR-0114 — per-section confirmation of a drafted visit note (PHI satellite)
      "encounter_discipline_plan_link", // ADR-0114 S4b — the M15 goals/interventions a drafted social-work or chaplain plan keeps (PHI satellite)
      "encounter_idg_action_item_link", // ADR-0114 S5b — the one M14 IDG action item an idg_followup visit follows up (PHI satellite)
      "hearthnote_signed_section", // ADR-0114 — sealed per-section rows written at sign (append-only PHI satellite)
      "encounter_amendment", // ADR-0114 VN-D30 — the sections an addendum amends and the author's resolution of each (PHI satellite)
      "addendum_cosignature_request", // ADR-0114 VN-D30 — the cosignature request an amending addendum opens (sibling of cosignature_request)
      "visit_note_draft_policy", // ADR-0114 — per-tenant draft switch, default off (org-level, no patient)
      "encounter_in_home_respite_evidence", // M24-1075 L8A.2C4 — signed-encounter-derived clinical service evidence; no billing facts
    ],
  },
  {
    id: 9,
    name: "Clinical Assessments Suite",
    codePaths: [
      "packages/assessments",
      "apps/backend/src/modules/09-assessments",
      "apps/web/src/modules/09-assessments",
    ],
    dependsOn: [1, 38], // +1: M9 registers its §4.7/D7 LatestAssessmentProvider + ScaleSeriesProvider seams via the M1-owned bootstrap registry (M9-T04); +web: Track B in-task screens (ADR-0030), land in M9-T07
    ownedTables: [
      "clinical_assessment",
      "assessment_cosignature",
      "significant_change_event",
      "assessment_reassessment_due",
      "wound", // WF09 — longitudinal wound record
      "wound_observation", // WF09 — dated, append-only wound observation
      "scale_license",
      "scale_policy",
    ],
  },
  {
    id: 10,
    name: "HOPE Engine",
    codePaths: [
      "packages/hope",
      "packages/iqies-client",
      "apps/backend/src/modules/10-hope",
      "apps/web/src/modules/10-hope",
    ],
    dependsOn: [1, 9, 36, 38], // +M1: registers HOPE seams into the M1-owned bootstrap registry (M10-T05); +iqies-client ADR-0028; +web: Track B in-task screens (ADR-0030), land in M10-T08
    ownedTables: [
      "hope_timepoint_schedule",
      "hope_spec_version",
      "hope_spec_item",
      "hope_spec_item_isc",
      "hope_spec_item_option",
      "hope_assessment",
      "hope_assessment_answer",
      "symptom_follow_up_visit",
      "hope_validation_finding",
      "hope_submission",
      "hope_submission_item",
      "hope_submission_result_event",
      "hope_retention_review",
      "hope_signer_licence_policy",
    ],
  },
  {
    id: 11,
    name: "Orders",
    codePaths: [
      "packages/orders",
      "apps/backend/src/modules/11-orders",
      "apps/web/src/modules/11-orders",
    ],
    dependsOn: [1, 6, 36, 38, 40], // +M1: the bootstrap seam registry (registerSeam/getSeam) M11's backend module wires its §2.8/§4.3 owned seams into (M11-T05; M6..M10 seam-task precedent); +packages/orders: §3.1 M11-owned feature pkg (kinds/catalog/seams/alerts), leaf-import only; +web: Track B in-task screens (ADR-0030), land in M11-T08
    ownedTables: [
      "order_record",
      "order_signature",
      "verbal_order",
      "standing_order",
      "standing_order_instance",
      "order_discontinuation",
      "order_verbal_policy",
      "order_idg_decision_application",
      "order_transmission_attestation",
      "order_recovery_request",
      "order_result_review",
      "critical_lab_result",
      "critical_lab_result_resolution",
    ],
  },
  {
    id: 12,
    name: "DoseSpot Integration",
    codePaths: [
      "packages/dosespot",
      "apps/backend/src/modules/12-dosespot",
      "apps/web/src/modules/12-dosespot",
    ], // +web: Track B in-task screens (ADR-0030), land in M12-T09
    dependsOn: [1, 5, 11, 38, 40], // +M1: the bootstrap seam registry (registerSeam/getSeam) M12's backend module wires its §2.10 D17 owned seams (MedicationOrderProvider/RefillInboxProvider) into (M12-T07; M6..M11 seam-task precedent)
    ownedTables: [
      "dosespot_prescriber",
      // Tenant onboarding slice 4 (ADR-0111, migration 1426): the DoseSpot clinic each tenant registered, with its sealed credential.
      "dosespot_clinic_registration",
      "dosespot_webhook_event",
      "epcs_signing_attempt",
      "medication_order",
      "medication_order_transmission",
      "medication_order_idg_decision_application",
      "medication_order_reconciliation_decision_application",
      "refill_request",
      "dosespot_sync_queue",
      "dosespot_patient_sync",
      "medication_history_pull",
      "medication_history_record",
      "medication_order_dispense",
      "rx_benefit_cache",
    ],
  },
  {
    id: 13,
    name: "eMAR & Med Administration",
    codePaths: [
      "packages/emar",
      "apps/backend/src/modules/13-emar",
      "apps/web/src/modules/13-emar",
    ], // +packages/emar: §3.1 M13-owned feature pkg (mode catalog → lifecycle/schedule-parser/five-rights), leaf-import only; +web: Track B in-task screens (ADR-0030), land in M13-T10
    dependsOn: [1, 12, 36, 38], // +M1: the bootstrap seam registry (registerSeam/getSeam) M13's backend module wires its §2.12 D16 owned seams (MedicationAdministrationProvider/ReconciliationProvider) into (M13-T07; M6..M12 seam-task precedent)
    ownedTables: [
      "administration_offline_queue",
      "administration_policy",
      "administration_record",
      "administration_witness",
      "barcode_scan_event",
      "comfort_kit_deployment",
      "comfort_kit_drawdown",
      "medication_reconciliation_decision",
      "medication_reconciliation_worksheet",
      "missed_dose",
      "prn_administration",
      "scheduled_dose",
    ],
  },
  {
    id: 14,
    name: "IDG",
    codePaths: ["packages/idg", "apps/backend/src/modules/14-idg", "apps/web/src/modules/14-idg"], // +packages/idg: §3.1 M14-owned feature pkg (quorum/schedule/discipline-view policy → lifecycle/packet-builder), leaf-import only; +web: Track B in-task screens (ADR-0030), land in M14-T07
    dependsOn: [1, 7, 8, 36], // +M1: the bootstrap seam registry (registerSeam/getSeam) M14's backend module wires its §4.8 owned seams (IdgPacketProvider/IdgDecisionProvider/IdgScheduleProvider) into (M14-T05; M6..M13 seam-task precedent)
    ownedTables: [
      "idg_meeting",
      "idg_recurring_policy",
      "idg_attendance",
      "idg_agenda_item",
      "idg_discipline_note",
      "idg_decision",
      "idg_decision_application_ack",
      "idg_action_item",
      "idg_minutes",
      "idg_minutes_amendment",
      "idg_patient_packet",
    ],
  }, // ADR-0024: notification_template + tenant_notification_template_overlay moved to M36 (notification composition is M36-owned per SD-017)
  {
    id: 15,
    name: "Discipline Care Plans",
    codePaths: [
      "packages/discipline-plans",
      "apps/backend/src/modules/15-discipline-care-plans",
      "apps/web/src/modules/15-discipline-care-plans",
    ], // +packages/discipline-plans: §3.1 M15-owned feature pkg (cadence/signer/volunteer-ratio policy → per-kind TypeBox + lifecycle), leaf-import only; +web: Track B in-task screens (ADR-0030), land in M15-T07
    dependsOn: [1, 7, 8], // +M1: the bootstrap seam registry (getSeam) M15 resolves the §4.3 CONSUMED seams through — M7 CarePlanReader + M8 SignedEncountersReader (M15-T03); M15's own published seams register there in M15-T05 (M6..M14 seam-task precedent)
    ownedTables: [
      "aide_supervisory_visit",
      "discipline_assessment",
      "discipline_care_plan",
      "discipline_care_plan_signature",
      "discipline_care_plan_version",
      "discipline_plan_idg_decision_application",
      "discipline_goal",
      "discipline_intervention",
      "volunteer_assignment",
      "volunteer_compliance_gate",
      "volunteer_hour_entry",
      "volunteer_hour_ledger",
    ],
  },
  {
    id: 16,
    name: "Bereavement",
    codePaths: [
      "packages/bereavement",
      "apps/backend/src/modules/16-bereavement",
      "apps/web/src/modules/16-bereavement",
    ], // +packages/bereavement: §3.1 M16-owned feature pkg (D4 cadence floor / D3+D17 risk rubric / D15 outreach-kind + D18 external-source gate policy → lifecycle), leaf-import only; +web: Track B in-task screens (ADR-0030), land in M16-T07
    // +M1: M16-T03's §4.3.1 intake CONSUMES M6's DeathDischargeReader/AdmissionStatusReader + M5's
    // PatientReader through the M1 boot seam registry (`apps/backend/src/bootstrap`), which is M1 code.
    dependsOn: [1, 5, 6, 36],
    ownedTables: [
      "bereaved_contact",
      "bereavement_anniversary_reminder",
      "bereavement_contact_log",
      "bereavement_cop_opt_out_credit",
      "bereavement_opt_out",
      "bereavement_outreach",
      "bereavement_plan",
      "bereavement_plan_closure",
      "bereavement_risk_score",
      "bereavement_idg_risk_flag",
      "bereavement_assessment_task",
      "bereavement_risk_assessment_draft",
      "bereavement_physician_letter",
      "bereavement_mailing_config",
      "bereavement_mailing_run",
      "bereavement_mailing_item",
      "bereavement_support_group",
      "bereavement_support_group_session",
      "bereavement_support_group_enrollment",
      "bereavement_support_group_attendance",
      "bereavement_memorial_service",
      "bereavement_memorial_invitation",
      "bereavement_library_item",
      "bereavement_mailing_file_purge_request",
      "tenant_bereavement_external_source_gate_override",
    ],
  },
  {
    id: 17,
    name: "Scheduling & Route Optimization",
    codePaths: [
      "packages/routing-client",
      "packages/scheduling",
      "apps/backend/src/modules/17-scheduling",
      "apps/web/src/modules/17-scheduling",
    ], // +packages/scheduling: §3.1 M17-owned feature pkg (cancellation value-set/RRULE-subset/visit-purpose→discipline policy → state machine/proposers), leaf-import only; +web: Track B in-task screens (ADR-0030), land in M17-T08
    dependsOn: [1, 5, 8, 36, 40], // +M36: cron workers emit typed alerts; +M1: the bootstrap seam registry
    ownedTables: [
      "clinician_availability",
      "membership_credential", // GAP-093 — the clinical-license/certification roster (§1.1 D8)
      "oncall_rotation_entry", // GAP-029 — the on-call rotation source behind tonightsOnCallRoster (§4.3)
      "recurring_visit",
      "route_segment",
      "time_off",
      "visit",
      "visit_proposal",
      "visit_state_history",
    ],
  },
  {
    id: 18,
    name: "EVV",
    codePaths: [
      "packages/evv-aggregators",
      "apps/backend/src/modules/18-evv",
      "apps/web/src/modules/18-evv",
    ],
    dependsOn: [1, 17], // +M1: the bootstrap seam registry (registerSeam/getSeam) M18's backend module wires its six §4.3 owned seams (EvvBracketResolver/EvvComplianceReader/EvvAggregatorReferenceReader/EvvLocationProvider/EvvMetricsProvider/EvvVerificationProvider) into (M18-T05; M6..M17 seam-task precedent)
    ownedTables: [
      "evv_aggregator_submission",
      "evv_device",
      "evv_event",
      "evv_offline_capture_receipt",
      "evv_geofence_evaluation",
      "evv_geofence_policy",
      "evv_missing_resolution",
      "evv_visit_registration",
    ],
  },
  {
    id: 19,
    name: "On-Call Triage",
    codePaths: [
      "packages/triage-vendors",
      "apps/backend/src/modules/19-oncall",
      "apps/web/src/modules/19-oncall",
    ], // +web: Track B in-task screens (ADR-0030), land in M19-T08. NOTE: the spec's §3.1 layout also
    // proposes a `packages/oncall` feature package — NOT adopted. Wave P2-2 acceptance #1 limits this
    // wave's manifest changes to the triage-vendors codePath (already applied, ADR-0028) and the two
    // Track B web codePaths, so M19's leaf CONTRACTS live in `packages/types/src/oncall.ts` (ADR-0005
    // D1/D2) and its domain services under `apps/backend/src/modules/19-oncall` (the M6 precedent).
    dependsOn: [1, 5, 17, 36], // +M1 (M19-T02): the M1 FOUNDATION edge every implemented module carries — `@chartwarden/db`
    // (the ten owned tables), `@chartwarden/tenancy`'s withOrgContext, and the bootstrap eraser registry the
    // §3.7 `triage_record` eraser registers into. Not a widening of the module graph: it is the same edge
    // M15/M16/M18/M21 each added at their first backend task, and Wave P2-2 acceptance #1 governs
    // codePaths (no `packages/oncall`), which is unchanged.
    ownedTables: [
      "external_triage_vendor",
      "on_call_roster_sync_queue", // §4.8 m19.shift-sync.debounced debounce table (F-155, #248)
      "triage_afterhours_decision", // ADR-0082 S2: durable per-request decision record (redelivery guard)
      "on_call_shift",
      "tenant_oncall_policy",
      "triage_call",
      "triage_call_answer",
      "triage_call_state_history",
      "triage_escalation",
      "triage_paper_reentry_worklist",
      "triage_protocol",
      "triage_protocol_question",
    ],
  },
  {
    id: 20,
    name: "Field Safety",
    codePaths: ["apps/backend/src/modules/20-field-safety", "apps/web/src/modules/20-field-safety"], // +web: Track B in-task screens (ADR-0030), land in M20-T07. NOTE: the spec's §3.1 layout also
    // proposes a `packages/safety-client` leaf package (seams / events / alert payloads / policy floor)
    // — NOT adopted. Wave P2-2 acceptance #1 limits this wave's manifest changes to the triage-vendors
    // codePath (ADR-0028, already applied) and the two Track B web codePaths, so M20's leaf CONTRACTS
    // live in `packages/types/src/safety.ts` (ADR-0005 D1/D2) — including the §3.2 Phase-E
    // `SAFETY_POLICY_FLOOR` constant §3.1 puts in that package — and its domain services under
    // `apps/backend/src/modules/20-field-safety` (the M6 / M19 precedent for a module with no feature
    // package).
    dependsOn: [1, 17, 36], // +M1 (M20-T02): the M1 FOUNDATION edge every implemented module carries —
    // `@chartwarden/db` (the thirteen owned tables), `@chartwarden/tenancy`'s withOrgContext, and the bootstrap
    // eraser registry the §3.7 `safety_record` eraser registers into. Not a widening of the module graph:
    // it is the same edge M15/M16/M18/M19/M21 each added at their first backend task, and Wave P2-2
    // acceptance #1 governs codePaths (no `packages/safety-client`), which is unchanged.
    ownedTables: [
      "safety_acknowledgment",
      "safety_check_in",
      "safety_check_in_schedule",
      "safety_emergency_contact_consent",
      "safety_high_risk_area",
      "safety_incident",
      "safety_incident_state_history",
      "safety_policy",
      "safety_policy_version",
      "safety_sos_alert",
      "safety_sos_alert_state_history",
      "safety_sos_location_stream",
      "safety_sos_terminus_action",
      "safety_supervisor_subscription",
    ],
  },
  {
    id: 21,
    name: "Supplies, DME & Comfort Kits",
    codePaths: [
      "packages/supplies",
      "apps/backend/src/modules/21-supplies",
      "apps/web/src/modules/21-supplies",
    ], // +packages/supplies: §2 M21-owned feature pkg (D1 per-kind TypeBox / D2 lifecycle graph / D3 kit floor / D4 routing ladder / D8 reconciliation math), leaf-import only; +web: Track B in-task screens (ADR-0030), land in M21-T06
    // +M1: M21-T04's §4.5.1 inbound consumers resolve M11's `OrderProvider` and M6's
    // `AdmissionStatusReader`/`DeathDischargeReader` through the M1 boot seam registry
    // (`apps/backend/src/bootstrap`), which is M1 code; M21's own §4.8 seams register there in M21-T05.
    dependsOn: [1, 11, 40],
    ownedTables: [
      "supply_item",
      "tenant_supply_item_extension",
      "comfort_kit_template",
      "comfort_kit_template_medication",
      "vendor_routing_rule",
      "par_stock",
      "supply_request",
      "comfort_kit_dispatch",
      "comfort_kit_dispatched_content",
      "comfort_kit_return",
      "comfort_kit_returned_content",
      "supply_request_pharmacy_dispense",
    ],
  }, // M21-F06
  {
    id: 22,
    name: "Document Management",
    codePaths: [
      "packages/forms",
      "packages/intake-extraction",
      "apps/backend/src/modules/22-documents",
      "apps/web/src/modules/22-documents",
    ], // +web: Track B in-task screens (ADR-0030); empty slice scaffolded at M22-T01, real screens land in a later M22 task

    dependsOn: [1, 5, 6],
    ownedTables: [
      "classified_page",
      "document",
      "document_access_log",
      "document_legal_hold",
      "document_tag",
      "document_upload",
      "document_version",
      "extraction_candidate",
      "extraction_decision",
      "extraction_discrepancy",
      "extraction_job",
      "extraction_provenance",
      "extraction_review",
      "form_fill",
      "form_template",
      "form_template_version",
      "intake_batch_relink",
      "intake_records_request",
      "intake_records_request_fax",
      "intake_upload_batch",
      "object_destruction_tombstone",
      "tenant_template_overlay",
    ],
  },
  {
    id: 23,
    name: "Billing — Medicare",
    codePaths: [
      "packages/billing",
      "packages/x12-837-client",
      "apps/backend/src/modules/23-billing-medicare",
      "apps/web/src/modules/23-billing-medicare",
      // §4.1 #42 platform-admin slice (the CMS wage-index load); M34 owns the apps/admin shell (ADR-0030)
      "apps/admin/src/modules/23-billing-medicare",
    ],
    // +M1: the cap-projection adapter imports getSeam from apps/backend/src/bootstrap (the M1 SeamRegistry)
    // to resolve M26's CapProjectionProvider for the §11.A cap rules — a real compile edge (the M27 [1,…]
    // precedent). The §4.4 seam/outbox consumers otherwise stay no-edge per ADR-0005.
    dependsOn: [1, 6, 8, 22, 34, 38, 40],
    ownedTables: [
      "billing_edi_profile",
      "claimmd_webhook_event",
      // ADR-0053 amendment precondition 2 (migration 1326): platform-verified NPI ownership the Claim.MD sweep routes on.
      "provider_npi_verification",
      // ADR-0053 amendment 2026-11-06 (migration 1417): the clearinghouse each tenant chose, with its sealed credential.
      "tenant_clearinghouse_config",
      // Migration 1435: every credential a tenant sealed, held to it until a platform operator releases it.
      "tenant_clearinghouse_credential_reservation",
      "claim",
      "claim_acknowledgment",
      "claim_line",
      "claim_state_history",
      "claim_submission",
      "synthetic_claim_transport_authorization",
      "stedi_test_submission_artifact",
      "stedi_test_submission_response",
      "m23_staging_synthetic_provenance",
      "m23_staging_synthetic_validation_binding",
      "m23_staging_preparation_reservation",
      "clearinghouse_ack_cursor",
      "claimmd_response_stream",
      "claimmd_response_batch",
      "claimmd_response_event",
      "claimmd_tenant_response_account",
      "claimmd_tenant_response_account_credential",
      "claimmd_tenant_response_batch",
      "claimmd_tenant_response_item",
      "claimmd_tenant_response_item_outcome",
      "claimmd_response_resolution",
      "claimmd_response_resolution_history",
      "claimmd_ack_application",
      "claimmd_ack_delivery",
      "claimmd_submission_evidence",
      "claimmd_submission_line_evidence",
      "claimmd_notice_submission_evidence",
      "medicare_notice_render_identity",
      "medicare_notice_render_artifact",
      "noe_exception_review",
      "medicare_notice_operational_issue",
      "medicare_notice_operational_issue_event",
      "medicare_notice_operational_issue_notification",
      "noe_exception_review_event",
      "claimmd_notice_receipt_observation",
      "claimmd_submission_receipt_observation",
      "clearinghouse_interchange_number",
      "clearinghouse_submission_attempt",
      "dde_change_cursor",
      "dde_change_exception",
      "dde_work_event",
      "dde_work_item",
      "eligibility_check",
      "per_diem_rate_calculation",
      "hospice_rate_table",
      "hospice_visit_charge_schedule",
      "mac_submitter_credential",
      "medicare_provider_routing",
      "medicare_provider_routing_backfill_issue",
      "claimmd_medicare_payer_route",
      "claimmd_medicare_payer_enrollment",
      "m23_stedi_test_payer_route",
      "noe_record",
      "notr_record",
      "sequestration_policy",
      "sia_calculation",
      "tenant_wage_index",
      "transfer_notice_record",
      "unmapped_taxonomy_occurrence",
      "validation_override",
      "validation_result",
      "validation_rule_config",
      "validation_run",
      "wage_index_factor",
      "hospice_zip_county",
      "hospice_zip3_area",
      "hospice_cbsa_county",
      "hospice_cbsa_wage_index",
    ],
  },
  {
    id: 24,
    name: "Billing — Medicaid",
    codePaths: [
      "packages/medicaid-adapters",
      "apps/backend/src/modules/24-billing-medicaid",
      "apps/web/src/modules/24-billing-medicaid",
    ],
    dependsOn: [1, 6, 23, 40],
    ownedTables: [
      "medicaid_claim",
      "medicaid_claim_line",
      "medicaid_claim_line_encounter",
      "medicaid_claim_state_history",
      "medicaid_submission",
      "medicaid_acknowledgment",
      "medicaid_validation_run",
      "medicaid_validation_result",
      "medicaid_validation_override",
      "medicaid_validation_rule_config",
      "medicaid_eligibility_check",
      "rb_arrangement",
      "rb_day",
      "state_medicaid_trading_partner_credential",
      "medicaid_state_plan_code",
      "medicaid_state_rate_schedule",
      "medicaid_program_assignment",
      "medicaid_enrollment_evidence",
      "medicaid_payer_authorization_event",
      "medicaid_payer_rate_policy",
      "medicaid_hospice_billing_evidence",
      "medicaid_claim_line_pricing_snapshot",
      "medicaid_chc_pricing_preparation",
    ],
  },
  {
    id: 25,
    name: "Remittance & Denials",
    codePaths: [
      "packages/x12-835-client",
      "apps/backend/src/modules/25-remittance",
      "apps/web/src/modules/25-remittance",
    ],
    dependsOn: [1, 23, 36],
    ownedTables: [
      "appeal_case",
      "appeal_case_event",
      "adr_case",
      "adr_case_event",
      "adr_case_document",
      "mac_rule",
      "denial_route_rule",
      "reopening_case",
      "reopening_case_event",
      "tpe_mac_rule",
      "tpe_program",
      "tpe_round",
      "tpe_round_claim",
      "submission_attempt",
      "audit_request",
      "audit_request_claim",
      "audit_request_document",
      "audit_request_event",
      "adr_readiness_review",
      "adr_readiness_finding",
      "denial_playbook",
      "denial_playbook_version",
      "denial_playbook_case_step",
      "remittance_pull_cursor",
      "remittance_pull_refusal",
      "claimmd_era_stream",
      "claimmd_era_inbox",
      "claimmd_era_m25_stage",
      "claimmd_era_delivery",
      "claimmd_era_delivery_history",
      "claimmd_era_recovery_action",
      "claimmd_era_resolution",
      "claimmd_era_resolution_history",
      "claimmd_era_match_decision",
      "claimmd_era_financial_review_decision",
      "medicaid_era_review",
      "medicaid_era_review_history",
      "medicaid_era_review_idempotency",
      "claimmd_era_posting_plan",
      "claimmd_era_posting_event",
      "billing_operations_investigation",
      "billing_operations_investigation_event",
      "billing_operations_investigation_note",
      "appeal_tier_detail",
      "recorded_deadline",
      "payer_appeal_path",
      "payer_appeal_path_level",
      "payer_appeal_case",
      "payer_appeal_case_event",
      "payer_appeal_vendor_report", // ADR-0053 D7 - clearinghouse-reported appeal events and the case each bound
      "representative_form_version",
      "representative_appointment",
      "beneficiary_appeal",
      "beneficiary_appeal_document",
      "beneficiary_appeal_event",
      "denial_case",
      "denial_case_assignment",
      "denial_taxonomy_overlay",
      "patient_responsibility_ledger",
      "remittance_adjustment",
      "remittance_advice",
      "remittance_line",
      "remittance_remark",
      "remittance_service_line",
    ],
  },
  {
    id: 26,
    name: "Cap Management",
    codePaths: [
      "packages/cap-management",
      "apps/backend/src/modules/26-cap",
      "apps/web/src/modules/26-cap",
    ],
    // ADR-0005: genuine compile-time edges only. +M1: the backend repos/services/abac resolver/seam impls
    // import the @chartwarden/db barrel (packages/db/src/index.ts) — a real compile edge, so M1 is declared (the
    // M25 [1,23,36] / M27 [1,23,26,38] precedent). The broader read-direction inventory (M2-6/M25/M38/M40
    // foundation + seam/outbox consumers) stays no-edge per D1/D4 — do not bulk-apply the §13 relationship list.
    dependsOn: [1, 23, 36],
    ownedTables: [
      "cap_beneficiary_accrual",
      "cap_beneficiary_accrual_line",
      "cap_inpatient_accrual",
      "cap_inpatient_day_line",
      "cap_period",
      "cap_period_methodology_lock",
      "cap_period_platform_constant",
      "cap_projection_snapshot",
      "cap_psr_import",
      "cap_psr_reconciliation",
      "cap_settlement",
      "cap_threshold_event",
    ],
  },
  {
    id: 27,
    name: "Cost Report",
    codePaths: [
      "packages/cost-report",
      "packages/xero-client",
      "packages/gusto-client",
      "apps/backend/src/modules/27-cost-report",
      "apps/web/src/modules/27-cost-report",
    ],
    // ADR-0005: genuine compile-time edges only. +M1: the backend repos/services/workers/eraser import
    // the @chartwarden/db barrel + the M1-owned bootstrap registry (registerEraser) — a real compile edge, so
    // M1 is declared (the M5..M18 "+M1: the bootstrap seam registry" precedent). The broader relationship
    // inventory (M2/M3/M4 foundation helpers reached via the always-importable packages/auth/tenancy/audit;
    // M6/M8/M12/M13/M22/M36/M40 seam+outbox consumers; M23/M26 forward-seam deny-stubs) stays no-edge per
    // D1/D4. M23/M26 are not yet locked → consumed as deny-stubs (D12/D13).
    dependsOn: [1, 23, 26, 38],
    ownedTables: [
      "bad_debt_record",
      "cost_center_mapping",
      "cost_report",
      "cost_report_compliance_window",
      "cost_report_snapshot",
      "cost_report_validation",
      "cost_report_validation_override",
      "cost_report_validation_result",
      "cost_report_validation_rule",
      "cost_report_worksheet",
      "ecr_submission",
      "statistic_data",
      "trial_balance_import",
      "vendor_invoice_line",
      "wage_data_import",
    ],
  },
  {
    id: 28,
    name: "FHIR Gateway",
    codePaths: ["packages/fhir", "apps/backend/src/modules/28-fhir"],
    // +M1: the bootstrap seam registry (registerSeam/getSeam) M28's backend module wires its §4.3 published
    // seams into + resolves its §4.4 consumed seams through (M28-T06; the M6..M20/M32 seam-task precedent).
    dependsOn: [1, 5, 6, 7, 8, 11, 12, 13, 38, 40],
    ownedTables: [
      "fhir_bulk_export_artifact",
      "fhir_bulk_export_job",
      "fhir_capability_snapshot",
      "fhir_client",
      "fhir_client_credential",
      "fhir_client_session",
      "fhir_inbound_resource",
      "fhir_read_disclosure",
      "tenant_fhir_config",
    ],
  },
  {
    id: 29,
    name: "External Interfaces",
    codePaths: ["apps/backend/src/modules/29-external-interfaces"],
    // +M1 (M29-T08): the backend module now imports the @chartwarden/db barrel (the T08 Drizzle route +
    // published-seam + ABAC-resolver stores) and the M1-owned bootstrap seam registry
    // (`apps/backend/src/bootstrap` — registerSeam/getSeam) to publish its five §4.4 read seams and resolve
    // the M5 CaseloadProvider — real compile edges, so M1 is declared (the M5..M28 "+M1: the bootstrap seam
    // registry" seam-task precedent). No codePath / ownedTable / package change (Wave-H acceptance item 1).
    dependsOn: [1, 5, 11, 40],
    ownedTables: [
      "external_feed",
      "external_feed_credential",
      "external_feed_health",
      "external_feed_listener_state",
      "hl7_inbound_proposal",
      "hl7_message_inbound",
      "hl7_message_outbound",
      "lab_observation",
      "lab_observation_inbound_link",
      "lab_observation_value",
      "nppes_provider",
      "nppes_sync_run",
    ],
  },
  {
    id: 30,
    name: "HQRP & Quality",
    codePaths: [
      "apps/backend/src/modules/30-quality",
      "apps/web/src/modules/30-quality",
      "packages/quality",
      "packages/cahps-vendors",
    ],
    dependsOn: [1, 2, 3, 4, 10, 23, 27, 36, 38],
    ownedTables: [
      "cahps_decedent_sample",
      "cahps_export_job",
      "cahps_result_summary",
      "cahps_vendor_binding",
      "cop_compliance_status",
      "incident_report",
      "infection_outbreak_case",
      "infection_surveillance_event",
      "measure_recompute_queue",
      "mortality_review",
      "qapi_governance_minutes",
      "qapi_indicator",
      "qapi_pip",
      "qapi_program",
      "qapi_project",
      "quality_measure_value",
      "sra_cycle",
      "sra_finding",
      "sra_remediation",
    ],
  },
  {
    id: 31,
    name: "Patient/Family Portal & Telehealth",
    codePaths: [
      "packages/telehealth-client",
      "apps/portal",
      "apps/backend/src/modules/31-portal",
      "apps/web/src/modules/31-portal", // GAP-054: staff portal-admin + clinician telehealth panes (ADR-0030)
    ],
    dependsOn: [1, 5, 7, 8, 22, 36, 39], // +1: M31-T03 consumes the M39 ConsentEvaluator + M16 BereavedPortalScopeProvider seams OPAQUELY via the M1-owned bootstrap registry (getSeam); the seam-task precedent every consuming module carries
    ownedTables: [
      "portal_access_grant",
      "portal_account",
      "portal_document_upload",
      "portal_invitation",
      "portal_notification_preference",
      "portal_signature_request",
      "telehealth_visit",
    ],
  },
  {
    id: 32,
    name: "AI Platform",
    codePaths: [
      "packages/ai-platform",
      "apps/backend/src/modules/32-ai-platform",
      // §5.1 AI Safety Owner console — platform-ops, so it lands in the apps/admin shell M34 owns
      // (ADR-0030: each module owns its own slice and registers into the shell at composition).
      "apps/admin/src/modules/32-ai-platform",
      // §5.2-§5.5 — Compliance Officer, Tenant Admin and clinician surfaces are TENANT-scoped, so they
      // live in the tenant app beside the other per-module slices, not in the platform-ops console.
      "apps/web/src/modules/32-ai-platform",
    ],
    // "parallel from Module 5 onward" — AI Platform provides capabilities; it depends on foundation only.
    dependsOn: [1, 2, 3, 4],
    ownedTables: [
      "ai_capability",
      "ai_capability_calibration",
      "ai_capability_lifecycle_event",
      "ai_clinician_opt_out",
      "ai_evaluation_run",
      "ai_hallucination_report",
      "ai_invocation",
      "ai_kill_switch_state",
      "ai_model_backend",
      "ai_prompt_template",
      "ai_routing_override",
      "ai_tenant_opt_in_record",
      "ai_token_ledger",
    ],
  },
  {
    id: 33,
    name: "Reporting & Dashboards",
    codePaths: [
      "packages/reporting",
      "apps/backend/src/modules/33-reporting",
      "apps/web/src/modules/33-reporting",
    ],
    // M33 consumes every clinical/billing module THROUGH SEAMS (the runtime M1 SeamRegistry getSeam +
    // the outbox) — never an import edge — so the broad "all clinical + billing" relationship inventory
    // drops out of dependsOn (per ADR-0005 that list is NOT the compile-edge set). The real compile edges:
    // M1 (@chartwarden/db client + apps/backend/src/bootstrap getSeam + envelope/idempotency helpers), M2/M3/
    // M4 (auth/audit/tenancy), M36 (@chartwarden/messaging alert types). Mirrors the M34 [1,2,3,4,36] posture.
    dependsOn: [1, 2, 3, 4, 36],
    ownedTables: [
      "dashboard_tile_cache",
      "materialized_view_metadata",
      "report_base_catalog",
      "report_definition",
      "report_definition_version",
      "report_drilldown_audit",
      "report_metric_catalog",
      "report_run",
      "report_schedule",
      "report_schedule_run",
      "report_share",
      "report_view",
    ],
  },
  {
    id: 34,
    name: "SaaS Tenant Platform",
    codePaths: [
      "packages/saas-tenant-platform",
      "apps/admin/src/shell",
      "apps/backend/src/modules/34-saas-tenant-platform",
      "apps/web/src/modules/34-saas",
    ],
    // M1 (Foundation) is a genuine compile-time edge: M34's repositories import the @chartwarden/db client
    // + schema barrel and the backend module imports the apps/backend/src/bootstrap seam registry
    // (getSeam) — both M1-owned codePaths — plus the M1 envelope/MinIO/idempotency helpers. Same posture
    // as every peer DB-consuming module (M4 [1,2,3], M40 [1,2,3,4], M22 [1,5]). The spec §13/D23 listed
    // [2,3,4,36] treating M1 as a no-edge foundation, but the implementation consumes the M1 client/
    // bootstrap directly, so the edge is real (NOT the broader [1,2,3,4,22,36] relationship inventory —
    // M22 stays out until the DSAR worker actually imports it).
    dependsOn: [1, 2, 3, 4, 36],
    ownedTables: [
      "dsar_export_job",
      "dsar_export_job_event",
      "onboarding_task",
      "onboarding_task_template",
      "platform_tenant_baa_record",
      "support_consent_grant",
      "support_session",
      "support_session_event",
      "tenant_account",
      "tenant_account_status_event",
      "tenant_invitation",
      "tenant_export_job",
      "tenant_export_job_event",
      "tenant_go_live_attestation",
      "tenant_help_request",
      "tenant_key_destruction_log",
      "tenant_key_ring",
      "tenant_signup_intent",
      "tenant_signup_token",
    ],
  },
  {
    id: 35,
    name: "Subscription Billing",
    codePaths: [
      "apps/backend/src/modules/35-subscription",
      "apps/web/src/modules/35-subscription", // Track B web slice (ADR-0030, M35-T01) — scaffolded 1:1
      "apps/admin/src/modules/35-subscription-billing", // §5.2 platform-ops admin slice (M35A-T04); M34 owns the apps/admin shell (ADR-0030)
      "packages/subscription-billing",
    ],
    // M1 foundation edge (withOrgContext + @chartwarden/db + outbox + bootstrap seam/route wiring) — the
    // standard backend-owning-module dependency (M27/M28 precedent). M34↔M35 stays seam-both-ways NO
    // edge either direction (ADR-0025); no feature-module edge is added.
    dependsOn: [1],
    /* ADR-0025: M34<->M35 seam-based both ways (no edge); minimal edge set finalized in M35's ADR-0005 D5 pass */ ownedTables:
      [
        "addon", // ADR-0110 claims-billing add-on catalog (platform-shared)
        "dunning_state",
        "invoice",
        "invoice_line",
        "patient_active_period",
        "patient_census_daily", // slice 2 tenant pricing: the daily active-patient count behind the average daily census
        "patient_pseudonym_key",
        "payment_method",
        "plan",
        "plan_census_band", // slice 2 tenant pricing: the census bands of a plan (platform-shared)
        "plan_meter",
        "platform_retained_invoice",
        "platform_retained_invoice_line",
        "promo_code",
        "promo_code_application",
        "refund",
        "revenue_recognition_snapshot",
        "stripe_api_call_audit",
        "stripe_webhook_event",
        "subscription",
        "subscription_addon", // ADR-0110 (tenant read-only; platform-runner writes)
        "subscription_contract", // slice 2 tenant pricing: the signed terms (tenant read-only; platform-runner writes)
        "subscription_contract_mode", // slice 2 tenant pricing: the billing service mode history (tenant read-only; append-only)
        "subscription_state_history",
        "subscription_statement", // slice 2 tenant pricing: the monthly statement (tenant read-only; platform-runner writes)
        "subscription_statement_review", // slice 2 tenant pricing: a month the run could not bill, once per subscription-month (platform-only)
        "usage_event",
        "usage_period_aggregate",
        "user_active_period",
      ] /* M35-F06: platform-retention tables replace in-place org_id rewrite (ARCH-186/085/251) */,
  },
  {
    id: 37,
    name: "Inpatient Unit (IPU) Management",
    codePaths: [
      "apps/backend/src/modules/37-ipu",
      "packages/inpatient",
      "apps/web/src/modules/37-ipu",
    ],
    dependsOn: [1, 2, 3, 4, 5, 6, 8, 9, 11, 12, 13, 14, 15, 17, 18, 21, 22, 23, 26, 27, 36, 38, 40],
    ownedTables: [
      "gip_admission_criteria",
      "gip_criteria_reassessment",
      "inpatient_unit",
      "ipu_admission",
      "ipu_admission_state_history",
      "ipu_admission_transition",
      "ipu_bed",
      "ipu_bed_assignment",
      "ipu_bed_cleaning_event",
      "ipu_body_release",
      "ipu_census_snapshot",
      "ipu_equipment",
      "ipu_equipment_inspection",
      "ipu_equipment_maintenance",
      "ipu_iv_safety_overlay",
      "ipu_meal_service",
      "ipu_remote_inpatient_episode",
      "ipu_restraint_event",
      "ipu_restraint_reassessment",
      "ipu_rn_break_glass",
      "ipu_rn_coverage_episode",
      "ipu_rn_coverage_watchdog_state",
      "ipu_rn_coverage_window",
      "ipu_room",
      "ipu_shift",
      "ipu_staff_assignment",
      "ipu_visitor",
      "ipu_visitor_restriction",
      "irc_episode",
    ],
  },
];

/** Convenience maps */
export const MODULE_BY_ID = new Map(MODULES.map((m) => [m.id, m]));

/** Every code path that belongs to some module, for orphan detection. */
export const ALL_OWNED_PATHS = MODULES.flatMap((m) => m.codePaths);

/** Resolve the set of paths a module is allowed to import from.
 *  = own codePaths + dependsOn codePaths + LEAVES + FOUNDATION HELPERS (ADR-0005 D4).
 *  Seam/outbox consumption needs no dependsOn edge (ADR-0005 D1): seam interface
 *  types live in packages/types (a leaf) and are universally importable already. */
export function allowedImportPaths(id: ModuleId): string[] {
  const m = MODULE_BY_ID.get(id);
  if (!m) throw new Error(`Unknown module ${id}`);
  const deps = m.dependsOn.flatMap((d) => MODULE_BY_ID.get(d)?.codePaths ?? []);
  return [...m.codePaths, ...deps, ...LEAF_PACKAGES, ...FOUNDATION_HELPER_PACKAGES];
}

/** Resolve the set of tables a module may touch directly (owned only; helpers excepted). */
export function allowedTables(id: ModuleId): string[] {
  return MODULE_BY_ID.get(id)?.ownedTables ?? [];
}
