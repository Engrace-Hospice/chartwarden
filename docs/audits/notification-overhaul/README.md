# NTF-R0 Notification and Attention Audit

**Status: PARTIAL — static repository audit at `ac1aed2232c86e96fa6eb87689a46bdab17cb811`.** This is an audit-only snapshot. Its catalog reconciles the platform alert-rule seed with the alert payload-schema catalog and adds explicitly identified non-alert attention mechanisms. It does not claim that static searches exhaust every module-owned work queue, dashboard indicator, direct dispatch, or dynamic producer.

## Navigation

- [Executive summary](./00_EXECUTIVE_SUMMARY.md)
- [Global inventory](./01_GLOBAL_EVENT_INVENTORY.md)
- [Canonical event catalog](./02_EVENT_CATALOG.json) · [schema](./02_EVENT_CATALOG.schema.json) · [CSV](./02_EVENT_CATALOG.csv)
- [Producer/consumer reconciliation](./03_PRODUCER_CONSUMER_RECONCILIATION.md)
- [Module coverage](./04_MODULE_COVERAGE_MATRIX.md)
- [Lifecycle and correlation](./05_LIFECYCLE_AND_CORRELATION.md)
- [Reminder and escalation matrix](./06_REMINDER_AND_ESCALATION_MATRIX.md)
- [Recipient routing and delivery](./07_RECIPIENT_ROUTING_AND_DELIVERY.md)
- [Safety, security and privacy](./08_SAFETY_SECURITY_AND_PRIVACY.md)
- [Resolution and recurrence](./09_RESOLUTION_AND_RECURRENCE_MATRIX.md)
- [RN coverage case study](./10_RN_COVERAGE_CASE_STUDY.md)
- [Scenario analysis](./11_SCENARIO_ANALYSIS.md)
- [Web UX](./12_WEB_UX_AUDIT.md) · [staff mobile](./13_STAFF_MOBILE_UX_AUDIT.md) · [patient portal](./14_PATIENT_PORTAL_UX_AUDIT.md)
- [Admin/platform UX](./15_ADMIN_AND_PLATFORM_UX_AUDIT.md) · [role matrix](./16_ROLE_BASED_ATTENTION_MATRIX.md) · [cross-surface matrix](./17_CROSS_SURFACE_VISIBILITY_MATRIX.md)
- [Counters and state semantics](./18_COUNTER_AND_STATE_SEMANTICS.md) · [Smart Work Inbox](./19_SMART_WORK_INBOX_AUDIT.md) · [UX findings](./20_UX_FINDINGS_AND_OPPORTUNITIES.md)
- [Proposed behavior matrix](./21_PROPOSED_BEHAVIOR_MATRIX.md) · [CSV](./21_PROPOSED_BEHAVIOR_MATRIX.csv)
- [Architecture options](./22_ARCHITECTURE_OPTIONS.md) · [risk register](./23_CONSOLIDATED_RISK_REGISTER.md) · [product decisions](./24_PRODUCT_DECISION_REGISTER.md)
- [Coverage and verification](./25_COVERAGE_AND_VERIFICATION.md) · [unresolved questions](./26_UNRESOLVED_QUESTIONS.md) · [final report](./27_FINAL_AUDIT_REPORT.md)

## Evidence and scope

Source paths and line references refer to the audited commit above. `CODE_VERIFIED` means the stated source construct is present; it does not prove a production deployment or provider delivery. `TEST_VERIFIED` is used only when a suite was run (none were run for this audit). Runtime delivery, live database state, tenant configuration, actual role membership, external provider acceptance, and rendered mobile UX were not accessed.

The source catalogs have different meanings: 215 unique seeded alert-rule event types and 45 unique `payloadType` schema identifiers overlap on 24 names, giving 236 distinct identifiers in their union. The additional 20 `attention_mechanism` records describe durable UX/workflow surfaces, not event types. Thus the canonical file has 256 records, 236 of which are event/schema identifiers. A separate module registry contains 886 literal `eventName` fields; it is broader than attention and is not presented as an attention-event count.

This audit is deliberately **not a product decision or implementation specification**. Candidate behaviors are marked provisional; clinical, product, operations, security, and compliance owners must decide policy.
