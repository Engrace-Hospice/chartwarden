# Role-Based Attention Matrix

Actual role keys do not always match job titles. This matrix records only clear source evidence; it does not infer that a title has a role key or access.

| Representative role | Evidence-backed attention | What remains unknown |
|---|---|---|
| Organization administrator | Included in M37 RN gap rule; may administer org alert settings subject to permissions. | Whether org admin is accountable/authorized for each unit action. |
| Director of Nursing | Seed uses legacy `don`; role comments identify canonical `director_of_nursing` and legacy aliases elsewhere. | Whether resolver normalizes aliases in every deployment. |
| Clinical supervisor / clinical lead | Several alert rules use supervisor/clinical lead role sets; M37 includes `clinical_lead`. | On-duty and unit ownership are not encoded in RN rule. |
| RN case manager / RN | Clinical alerts and care-team mechanisms depend on producer-specific rules. | Full per-event routing and explicit role keys require role-by-role reconciliation. |
| Physician / medical director / NP | Medical director key is explicitly unavailable to M37 nearest-role mapping. | Exact rule coverage, after-hours policy and action permission. |
| CHHA/aide, social worker, chaplain, bereavement coordinator | Some module alert families exist, including bereavement. | Full role event matrix and action ownership not completed. |
| Scheduler / on-call clinician | On-call and scheduling event families exist; resolver may use actual on-call route. | Current roster, shift availability and all worklists not runtime-read. |
| Billing staff / billing manager | Multiple M23/M26/M27/M41 alert rules exist. | Assignment-specific ownership and UI surfacing by role. |
| Compliance officer / platform operator | Security, audit, break-glass and platform events exist. | Global platform dashboards and role-authorized recipients not exhaustively traced. |
| Patient / caregiver | M31 portal signature push and portal messages. | General notification center, caregiver-specific routing and mobile surface. |

The `role_set` audience is who may be informed, not necessarily who owns the task, may perform it, must acknowledge it, or escalates it. A complete role mapping must join `packages/auth` role templates, permissions, per-event resolver arguments, route guards and source-action authorization.
