# Module Coverage Matrix

Manifest is the denominator (`architecture/module-manifest.ts`, 41 modules). This first pass checks module-prefixed alert-rule entries and selected shared attention mechanisms. **Zero seeded rule count is not evidence that a module has no attention behavior.** Those modules are marked incomplete until their worklists, direct indicators, scheduled jobs, event producers, counters and UI are individually traced.

- Registered modules: **41**
- Modules with one or more module-prefixed platform alert rules: **23**
- Modules with no such rule found: **18** (incomplete, not a negative finding)

| Module | Alert-rule event types | Disposition | Evidence / scope |
|---|---:|---|---|
| M01 Foundation | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M02 Identity & Org | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M03 Authorization | 1 | ATTENTION FOUND — partial | Seeded alert rules (M03 event prefix). Other module-owned attention paths are not fully reconciled. |
| M04 Audit & Compliance Log | 1 | ATTENTION FOUND — partial | Seeded alert rules (M04 event prefix). Other module-owned attention paths are not fully reconciled. |
| M05 Patient & Demographics | 2 | ATTENTION FOUND — partial | Seeded alert rules (M05 event prefix). Other module-owned attention paths are not fully reconciled. |
| M06 Admission, Election & Certification | 11 | ATTENTION FOUND — partial | Seeded alert rules (M06 event prefix). Other module-owned attention paths are not fully reconciled. |
| M07 Care Plan (IPOC) | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M08 Encounters & Visit Notes | 7 | ATTENTION FOUND — partial | Seeded alert rules (M08 event prefix). Other module-owned attention paths are not fully reconciled. |
| M09 Clinical Assessments Suite | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M10 HOPE Engine | 4 | ATTENTION FOUND — partial | Seeded alert rules (M10 event prefix). Other module-owned attention paths are not fully reconciled. |
| M11 Orders | 11 | ATTENTION FOUND — partial | Seeded alert rules (M11 event prefix). Other module-owned attention paths are not fully reconciled. |
| M12 DoseSpot Integration | 5 | ATTENTION FOUND — partial | Seeded alert rules (M12 event prefix). Other module-owned attention paths are not fully reconciled. |
| M13 eMAR & Med Administration | 4 | ATTENTION FOUND — partial | Seeded alert rules (M13 event prefix). Other module-owned attention paths are not fully reconciled. |
| M14 IDG | 6 | ATTENTION FOUND — partial | Seeded alert rules (M14 event prefix). Other module-owned attention paths are not fully reconciled. |
| M15 Discipline Care Plans | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M16 Bereavement | 3 | ATTENTION FOUND — partial | Seeded alert rules (M16 event prefix). Other module-owned attention paths are not fully reconciled. |
| M17 Scheduling & Route Optimization | 5 | ATTENTION FOUND — partial | Seeded alert rules (M17 event prefix). Other module-owned attention paths are not fully reconciled. |
| M18 EVV | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M19 On-Call Triage | 3 | ATTENTION FOUND — partial | Seeded alert rules (M19 event prefix). Other module-owned attention paths are not fully reconciled. |
| M20 Field Safety | 4 | ATTENTION FOUND — partial | Seeded alert rules (M20 event prefix). Other module-owned attention paths are not fully reconciled. |
| M21 Supplies, DME & Comfort Kits | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M22 Document Management | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M23 Billing — Medicare | 22 | ATTENTION FOUND — partial | Seeded alert rules (M23 event prefix). Other module-owned attention paths are not fully reconciled. |
| M24 Billing — Medicaid | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M25 Remittance & Denials | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M26 Cap Management | 10 | ATTENTION FOUND — partial | Seeded alert rules (M26 event prefix). Other module-owned attention paths are not fully reconciled. |
| M27 Cost Report | 4 | ATTENTION FOUND — partial | Seeded alert rules (M27 event prefix). Other module-owned attention paths are not fully reconciled. |
| M28 FHIR Gateway | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M29 External Interfaces | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M30 HQRP & Quality | 13 | ATTENTION FOUND — partial | Seeded alert rules (M30 event prefix). Other module-owned attention paths are not fully reconciled. |
| M31 Patient/Family Portal & Telehealth | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M32 AI Platform | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M33 Reporting & Dashboards | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M34 SaaS Tenant Platform | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M35 Subscription Billing | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M36 Secure Messaging & Alerts | 42 | ATTENTION FOUND — partial | Seeded alert rules (M36 event prefix). Other module-owned attention paths are not fully reconciled. |
| M37 Inpatient Unit (IPU) Management | 13 | ATTENTION FOUND — partial | Seeded alert rules (M37 event prefix). Other module-owned attention paths are not fully reconciled. |
| M38 Clinical Terminology Service | 1 | ATTENTION FOUND — partial | Seeded alert rules (M38 event prefix). Other module-owned attention paths are not fully reconciled. |
| M39 Consent & Authorization Management | 1 | ATTENTION FOUND — partial | Seeded alert rules (M39 event prefix). Other module-owned attention paths are not fully reconciled. |
| M40 Master Data Management | 0 | INCOMPLETE — no prefixed seed entry | No same-module alert-rule prefix in the seed; direct worklists, counters, reminders and UI not fully inspected. |
| M41 Billing — Commercial | 1 | ATTENTION FOUND — partial | Seeded alert rules (M41 event prefix). Other module-owned attention paths are not fully reconciled. |

## Scope note

M36 rules can route cross-module events whose producers belong elsewhere; event prefix is an index, not module ownership proof. The manifest’s `codePaths` provide the repository denominator. The 20 mechanism records are shared examples, not a substitute for per-module review. The 18 zero-prefix modules remain explicitly incomplete. No module is labeled “no attention mechanisms found after full inspection” in this partial audit.
