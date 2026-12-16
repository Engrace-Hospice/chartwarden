# Preliminary Proposed Behavior Matrix

This is a discussion proposal, not an implementation spec. Full per-entry fields are in the CSV. `UNKNOWN` means do not infer policy from alert severity, rule, read receipt or text. Grouping must preserve source identity and history.

Rows: **256** (one per canonical catalog record). The 20 mechanism rows describe source-owned workflows; 236 event/schema identifiers are listed individually.

| Catalog ID | Type | Provisional classification | Group / lifecycle constraint |
|---|---|---|---|
| NTF-E-ADMISSION-F2F-DUE | `admission.f2f_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-ADMISSION-RECERT-WINDOW-OPENING | `admission.recert_window_opening` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-ADR-DEADLINE-APPROACHING | `adr.deadline_approaching` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-ALARM-INGEST-EQUIPMENT | `alarm_ingest.equipment` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-ALARM-INGEST-NURSE-CALL | `alarm_ingest.nurse_call` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-ALARM-INGEST-PATIENT-SENSOR | `alarm_ingest.patient_sensor` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-APPEAL-DEADLINE-APPROACHING | `appeal.deadline_approaching` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-APPEAL-QIC-DECISION-OVERDUE | `appeal.qic_decision_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-AUDIT-NO-DEADLINE-RECORDED | `audit.no_deadline_recorded` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-CAP-APPROACHING | `cap.approaching` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-CLAIM-DENIED | `claim.denied` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-CLEARINGHOUSE-APPEAL-REPORTED | `clearinghouse.appeal_reported` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-CLEARINGHOUSE-ENROLLMENT-REPORTED | `clearinghouse.enrollment_reported` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-DEADLINE-RECORDED-APPROACHING | `deadline.recorded_approaching` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-DENIAL-AGING-THRESHOLD-BREACHED | `denial.aging_threshold_breached` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-DENIAL-HIGH-VALUE | `denial.high_value` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-EMAR-DOSE-MISSED | `emar.dose_missed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-EVV-GEOFENCE-VIOLATION | `evv.geofence_violation` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-EXTERNAL-FEED-BAA-EXPIRED | `external_feed.baa_expired` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-EXTERNAL-FEED-BAA-MISSING | `external_feed.baa_missing` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-EXTERNAL-FEED-LISTENER-BLOCKED | `external_feed.listener_blocked` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-EXTERNAL-FEED-LISTENER-DOWN | `external_feed.listener_down` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-EXTERNAL-FEED-LISTENER-RECOVERED | `external_feed.listener_recovered` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-FHIR-INBOUND-PROPOSAL-OVERDUE | `fhir.inbound.proposal_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-FIELD-SAFETY-SOS | `field_safety.sos` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-HL7-OUTBOUND-TRANSMISSION-FAILED | `hl7_outbound.transmission_failed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-HL7-OUTBOUND-TRANSMISSION-STORM | `hl7_outbound.transmission_storm` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M10-HOPE-SFV-CREATED | `m10.hope.sfv_created` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M10-HOPE-SFV-MISSED | `m10.hope.sfv_missed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M10-HOPE-SFV-OVERDUE | `m10.hope.sfv_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M10-HOPE-TIMEPOINT-EXPIRED | `m10.hope.timepoint_expired` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-CRITICAL-LAB-RESULT | `m11.order.critical_lab_result` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-LAB-CANCELLATION-REQUIRED | `m11.order.lab_cancellation_required` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-RECOVERY-ANOMALY | `m11.order.recovery_anomaly` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-RECOVERY-CANCELLED | `m11.order.recovery_cancelled` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-RECOVERY-EXECUTED | `m11.order.recovery_executed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-RECOVERY-EXPIRED | `m11.order.recovery_expired` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-RESULTS-OVERDUE | `m11.order.results_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-RESULTS-UNREVIEWED | `m11.order.results_unreviewed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-TRANSMISSION-AUTO-RETRY-EXHAUSTED | `m11.order.transmission_auto_retry_exhausted` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-TRANSMISSION-HELD-AGING | `m11.order.transmission_held_aging` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M11-ORDER-VERBAL-EXPIRING-SOON | `m11.order.verbal_expiring_soon` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M12-DOSESPOT-CONFIG-DEACTIVATED | `m12.dosespot_config.deactivated` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M12-DOSESPOT-DEGRADED | `m12.dosespot_degraded` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M12-DOSESPOT-RECOVERED | `m12.dosespot_recovered` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M12-MEDICATION-ORDER-TRANSMISSION-FAILED | `m12.medication_order.transmission_failed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M12-MEDICATION-ORDER-TRANSMISSION-UNCONFIRMED | `m12.medication_order.transmission_unconfirmed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M13-COMFORT-KIT-RETURN-OVERDUE | `m13.comfort_kit.return_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M13-PRN-REASSESSMENT-OVERDUE | `m13.prn_reassessment.overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M13-RECONCILIATION-DUE-AT-WARNING | `m13.reconciliation.due_at_warning` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M13-RECONCILIATION-OVERDUE | `m13.reconciliation.overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M14-ACTION-ITEM-CARRY-FORWARD-COMPLIANCE | `m14.action_item.carry_forward.compliance` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M14-ACTION-ITEM-CREATED | `m14.action_item.created` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M14-DECISION-NON-QUORATE | `m14.decision.non_quorate` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M14-PACKETS-READY | `m14.packets.ready` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M14-REVIEW-CLOCK-ESCALATED | `m14.review_clock.escalated` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M14-REVIEW-FLOOR-OVERRIDE-RECORDED | `m14.review_floor.override_recorded` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M16-BEREAVEMENT-DEATH-INTAKE | `m16.bereavement.death_intake` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M16-BEREAVEMENT-PHYSICIAN-LETTER-PENDING-REVIEW | `m16.bereavement.physician_letter_pending_review` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M16-BEREAVEMENT-RISK-ASSESSMENT-OVERDUE | `m16.bereavement.risk_assessment_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M17-CAREGIVER-VISIT-REMINDER | `m17.caregiver_visit_reminder` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-REASSIGNMENT-NEEDED | `m17.reassignment_needed` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-RECURRING-POLICY-UNSCHEDULABLE | `m17.recurring_policy_unschedulable` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M17-ROUTE-OPTIMIZED | `m17.route_optimized` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-ROUTE-UNOPTIMIZED | `m17.route_unoptimized` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-STALE-VISIT-DETECTED | `m17.stale_visit_detected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M17-TIME-OFF-APPROVED | `m17.time_off.approved` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-TIME-OFF-DENIED | `m17.time_off.denied` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-TIME-OFF-REQUESTED | `m17.time_off.requested` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-VISIT-ASSIGNED | `m17.visit.assigned` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-VISIT-CANCELLED | `m17.visit.cancelled` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M17-VISIT-NO-SHOW | `m17.visit.no_show` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M17-VISIT-NO-SHOW-DETECTED | `m17.visit.no_show_detected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M17-VISIT-RESCHEDULED | `m17.visit.rescheduled` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M18-EVV-AGGREGATOR-REJECTED | `m18.evv.aggregator_rejected` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M18-EVV-AGGREGATOR-TIMEOUT | `m18.evv.aggregator_timeout` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M18-EVV-DEVICE-PENDING-APPROVAL | `m18.evv.device_pending_approval` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M18-EVV-DEVICE-SUSPENDED | `m18.evv.device_suspended` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M18-EVV-GEOFENCE-BREACH-RECORDED | `m18.evv.geofence_breach_recorded` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M18-EVV-GPS-SPOOF-SUSPECTED | `m18.evv.gps_spoof_suspected` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M18-EVV-LATE-CHECK-OUT-DETECTED | `m18.evv.late_check_out_detected` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M19-ONCALL-COVERAGE-GAP-DETECTED | `m19.oncall.coverage_gap_detected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M19-TRIAGE-CALLBACK-SLA-BREACHED | `m19.triage.callback_sla_breached` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M19-TRIAGE-ESCALATION-SLA-BREACHED | `m19.triage.escalation_sla_breached` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M20-SAFETY-CHECK-IN-ESCALATED | `m20.safety.check_in_escalated` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M20-SAFETY-CHECK-IN-ESCALATED-ONCALL | `m20.safety.check_in_escalated_oncall` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M20-SAFETY-CHECK-IN-OVERDUE | `m20.safety.check_in_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M20-SAFETY-COVERAGE-GAP-DETECTED | `m20.safety.coverage_gap_detected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-CLAIM-SUBMISSION-STALLED | `m23.claim.submission_stalled` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-CLEARINGHOUSE-CREDENTIAL-REJECTED | `m23.clearinghouse.credential_rejected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-CLEARINGHOUSE-REVOKED-RESPONSES-PENDING | `m23.clearinghouse.revoked_responses_pending` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-CLEARINGHOUSE-UNBOUND-HOLD | `m23.clearinghouse.unbound_hold` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-DDE-QUEUE-AGING | `m23.dde.queue_aging` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-ELIGIBILITY-EXPIRED | `m23.eligibility.expired` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-MAC-PORTAL-RECOVERED | `m23.mac_portal.recovered` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-MAC-PORTAL-UNAVAILABLE | `m23.mac_portal.unavailable` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOE-FILED-EXTERNALLY-LATE | `m23.noe.filed_externally_late` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOE-REJECTED | `m23.noe.rejected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOE-WINDOW-BREACHED | `m23.noe.window_breached` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOE-WINDOW-WARNING | `m23.noe.window_warning` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOTICE-OPERATIONAL-ISSUE-CRITICAL | `m23.notice.operational_issue.critical` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOTICE-OPERATIONAL-ISSUE-WARNING | `m23.notice.operational_issue.warning` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOTR-FILED-EXTERNALLY-LATE | `m23.notr.filed_externally_late` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOTR-REJECTED | `m23.notr.rejected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOTR-WINDOW-BREACHED | `m23.notr.window_breached` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-NOTR-WINDOW-WARNING | `m23.notr.window_warning` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-TAXONOMY-UNMAPPED-TAXONOMY-ALERT | `m23.taxonomy.unmapped_taxonomy_alert` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-TENANT-CLEARINGHOUSE-BAA-EXPIRED | `m23.tenant_clearinghouse.baa_expired` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-TENANT-CLEARINGHOUSE-BAA-EXPIRING | `m23.tenant_clearinghouse.baa_expiring` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M23-TENANT-CLEARINGHOUSE-BAA-REVOKED | `m23.tenant_clearinghouse.baa_revoked` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-AGENCY-BREACH-100 | `m26.cap.agency_breach_100` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-AGENCY-WARN-95 | `m26.cap.agency_warn_95` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-AGENCY-WATCH-90 | `m26.cap.agency_watch_90` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-INPATIENT-BREACH | `m26.cap.inpatient_breach` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-INPATIENT-WATCH-18 | `m26.cap.inpatient_watch_18` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-PATIENT-BREACH-100 | `m26.cap.patient_breach_100` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-PATIENT-WARN-95 | `m26.cap.patient_warn_95` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-PATIENT-WATCH-90 | `m26.cap.patient_watch_90` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-PSR-VARIANCE-DETECTED | `m26.cap.psr_variance_detected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M26-CAP-YEAR-CLOSE-REMINDER | `m26.cap.year_close_reminder` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M27-FILING-DEADLINE-PAST-DEADLINE | `m27.filing_deadline.past_deadline` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M27-FILING-DEADLINE-T4-5-MONTHS-DUE | `m27.filing_deadline.t4_5_months_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M27-FILING-DEADLINE-T4-75-MONTHS-DUE | `m27.filing_deadline.t4_75_months_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M27-FILING-DEADLINE-T4-MONTHS-DUE | `m27.filing_deadline.t4_months_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M3-BREAKGLASS-INVOKED | `m3.breakglass.invoked` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-CAHPS-SAMPLE-READY | `m30.alerts.cahps_sample_ready` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-CAP-OVERDUE | `m30.alerts.cap_overdue` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-COP-REVIEW-OVERDUE | `m30.alerts.cop_review_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-INCIDENT-ABUSE-ALLEGATION | `m30.alerts.incident_abuse_allegation` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-INCIDENT-SENTINEL | `m30.alerts.incident_sentinel` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-MEASURE-THRESHOLD-BREACHED | `m30.alerts.measure_threshold_breached` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-MORTALITY-REVIEW-DUE | `m30.alerts.mortality_review_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-OUTBREAK-DETECTED | `m30.alerts.outbreak_detected` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-RECIPIENT-FALLBACK | `m30.alerts.recipient_fallback` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-SRA-DUE-30 | `m30.alerts.sra_due_30` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-SRA-DUE-60 | `m30.alerts.sra_due_60` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-SRA-DUE-90 | `m30.alerts.sra_due_90` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-ALERTS-SRA-OVERDUE | `m30.alerts.sra_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M30-INCIDENT-CAP-OVERDUE | `m30.incident.cap_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-ESCALATED | `m36.ack.escalated` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-FAILED-UNREACHABLE | `m36.ack.failed_unreachable` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-LADDER-EXHAUSTED | `m36.ack.ladder_exhausted` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-REASSIGNED | `m36.ack.reassigned` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-REQUESTED | `m36.ack.requested` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-ROUTE-UNAVAILABLE | `m36.ack.route_unavailable` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-SUPERVISOR-ATTENTION | `m36.ack.supervisor_attention` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-ACK-SUPERVISOR-REASSIGNED | `m36.ack.supervisor_reassigned` | ACKNOWLEDGMENT_REQUIRED (verify transition) | UNKNOWN — source owner must define |
| NTF-E-M36-BREAK-GLASS-GRANTED | `m36.break_glass.granted` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-BREAK-GLASS-REVIEW-OVERDUE | `m36.break_glass.review_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-BOARD-ASSIGNED | `m36.death_board.assigned` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-BOARD-NEEDS-OWNER | `m36.death_board.needs_owner` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-NOTIFICATION-ATTENDING | `m36.death_notification.attending` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-NOTIFICATION-BEREAVEMENT-COORDINATOR | `m36.death_notification.bereavement_coordinator` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-NOTIFICATION-BILLING-LEAD | `m36.death_notification.billing_lead` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-NOTIFICATION-BLOCKED-NO-BAA | `m36.death_notification.blocked_no_baa` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-NOTIFICATION-MEDICAL-DIRECTOR | `m36.death_notification.medical_director` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-NOTIFICATION-SEND-STRANDED | `m36.death_notification.send_stranded` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-DEATH-NOTIFICATION-UNACKED | `m36.death_notification.unacked` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-EMERGENCY-ESCALATED | `m36.emergency.escalated` | EMERGENCY / ACKNOWLEDGMENT_REQUIRED (verify row) | UNKNOWN — source owner must define |
| NTF-E-M36-EMERGENCY-SENT | `m36.emergency.sent` | EMERGENCY / ACKNOWLEDGMENT_REQUIRED (verify row) | UNKNOWN — source owner must define |
| NTF-E-M36-EXPORT-REQUESTED | `m36.export.requested` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-HANDOFF-ACCEPTED | `m36.handoff.accepted` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-HANDOFF-NO-SUPERVISOR | `m36.handoff.no_supervisor` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-HANDOFF-OFFERED | `m36.handoff.offered` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-HANDOFF-SUPERVISOR-REVIEW | `m36.handoff.supervisor_review` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-HANDOFF-UNACCEPTED | `m36.handoff.unaccepted` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-MEDICATION-QUESTION-UNROUTED | `m36.medication_question.unrouted` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-MESSAGE-MENTIONED | `m36.message.mentioned` | MENTION | UNKNOWN — source owner must define |
| NTF-E-M36-MESSAGE-SCHEDULE-BLOCKED | `m36.message.schedule_blocked` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-MESSAGE-URGENT-SENT | `m36.message.urgent_sent` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-PORTAL-SIGNATURE-PENDING | `m36.portal_signature.pending` | ACTION_REQUIRED (portal signature) | UNKNOWN — source owner must define |
| NTF-E-M36-PROMOTION-DECIDED | `m36.promotion.decided` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-PROMOTION-IDG-REVIEW-REQUESTED | `m36.promotion.idg_review_requested` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-PROMOTION-NO-REVIEWER | `m36.promotion.no_reviewer` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-PROMOTION-REVIEW-REQUESTED | `m36.promotion.review_requested` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-REMINDER-DUE | `m36.reminder.due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-REVIEW-QUEUED | `m36.review.queued` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-REVIEW-TASK-NEEDS-DECISION | `m36.review.task_needs_decision` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M36-TASK-CREATED | `m36.task.created` | ASSIGNED_TASK / ACTION_REQUIRED (verify state) | UNKNOWN — source owner must define |
| NTF-E-M36-TASK-NEEDS-OWNER | `m36.task.needs_owner` | ASSIGNED_TASK / ACTION_REQUIRED (verify state) | UNKNOWN — source owner must define |
| NTF-E-M36-TASK-REASSIGNED | `m36.task.reassigned` | ASSIGNED_TASK / ACTION_REQUIRED (verify state) | UNKNOWN — source owner must define |
| NTF-E-M37-BED-CLEANING-OVERDUE | `m37.bed.cleaning_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-BED-RESERVATION-EXPIRED | `m37.bed.reservation_expired` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-EQUIPMENT-INSPECTION-DUE | `m37.equipment.inspection_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-EQUIPMENT-INSPECTION-OVERDUE | `m37.equipment.inspection_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-GIP-CRITERIA-REASSESSMENT-DUE | `m37.gip_criteria.reassessment_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-IPU-ADMISSION-TRANSFER-UNCONFIRMED | `m37.ipu_admission.transfer_unconfirmed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-IRC-EPISODE-CAP-APPROACHING | `m37.irc_episode.cap_approaching` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-IRC-EPISODE-CAP-BREACHED | `m37.irc_episode.cap_breached` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-IV-SAFETY-OVERLAY-BEDSIDE-CHECK-OVERDUE | `m37.iv_safety_overlay.bedside_check_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-NURSING-NOTE-SHIFT-OVERDUE | `m37.nursing_note.shift_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-RESTRAINT-REASSESSMENT-DUE | `m37.restraint.reassessment_due` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M37-SHIFT-COVERAGE-GAP-PROJECTED | `m37.shift.coverage_gap_projected` | DERIVED_ATTENTION_INDICATOR (provisional) | UNKNOWN — source owner must define |
| NTF-E-M37-SHIFT-RN-UNCOVERED | `m37.shift.rn_uncovered` | PERSISTENT_CONDITION (provisional) | unit + business episode; episode key missing |
| NTF-E-M38-TENANT-DEPRECATION-SCAN-COMPLETED | `m38.tenant_deprecation_scan.completed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M39-CONSENT-DPOA-AGENT-APPOINTED | `m39.consent.dpoa_agent_appointed` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M39-CONSENT-EXPIRATION-IMMINENT | `m39.consent.expiration_imminent` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M39-CONSENT-RECIPIENT-DISCLOSURE-ATTEMPTED-WITHOUT-CONSENT | `m39.consent.recipient_disclosure_attempted_without_consent` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M39-CONSENT-RENEWAL-OVERDUE | `m39.consent.renewal_overdue` | OTHER — payload schema alone does not prove attention | UNKNOWN — source owner must define |
| NTF-E-M39-CONSENT-REVOKED-CASCADE-FAILED | `m39.consent.revoked_cascade_failed` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M4-AUDIT-INTEGRITY-MISMATCH | `m4.audit.integrity_mismatch` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M41-CLEARINGHOUSE-UNBOUND-WITH-WORK | `m41.clearinghouse.unbound_with_work` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M5-PATIENT-AMENDMENT-SLA-DUE-SOON | `m5.patient.amendment_sla_due_soon` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M5-PATIENT-AMENDMENT-SLA-OVERDUE | `m5.patient.amendment_sla_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-ADMISSION-DISCHARGED | `m6.admission.discharged` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-COMPLIANCE-WINDOW-OVERDUE | `m6.compliance.window.overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-COMPLIANCE-WINDOW-OVERDUE-COMPLIANCE | `m6.compliance.window.overdue_compliance` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-ELECTION-ADDENDUM-OVERDUE | `m6.election_addendum.overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-ELECTION-ADDENDUM-OVERDUE-COMPLIANCE | `m6.election_addendum.overdue_compliance` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-EXPEDITED-DEADLINE-APPROACHING | `m6.expedited_deadline.approaching` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-EXPEDITED-DEADLINE-APPROACHING-COMPLIANCE | `m6.expedited_deadline.approaching_compliance` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-EXPEDITED-DEADLINE-OVERDUE | `m6.expedited_deadline.overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-EXPEDITED-DEADLINE-OVERDUE-COMPLIANCE | `m6.expedited_deadline.overdue_compliance` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-EXPEDITED-REVIEW-OPENED | `m6.expedited_review.opened` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M6-EXPEDITED-REVIEW-OPENED-COMPLIANCE | `m6.expedited_review.opened_compliance` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M8-ENCOUNTER-CLOSURE-AT-RISK | `m8.encounter.closure_at_risk` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M8-ENCOUNTER-CLOSURE-ESCALATED | `m8.encounter.closure_escalated` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M8-ENCOUNTER-CLOSURE-OVERDUE | `m8.encounter.closure_overdue` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-M8-ENCOUNTER-COSIGNATURE-ESCALATED | `m8.encounter.cosignature_escalated` | ACTION_REQUIRED (portal signature) | UNKNOWN — source owner must define |
| NTF-E-M8-ENCOUNTER-COSIGNATURE-HARD-CAP-REACHED | `m8.encounter.cosignature_hard_cap_reached` | ACTION_REQUIRED (portal signature) | UNKNOWN — source owner must define |
| NTF-E-M8-ENCOUNTER-COSIGNATURE-OVERDUE | `m8.encounter.cosignature_overdue` | ACTION_REQUIRED (portal signature) | UNKNOWN — source owner must define |
| NTF-E-M8-ENCOUNTER-COSIGNATURE-ROUTED | `m8.encounter.cosignature_routed` | ACTION_REQUIRED (portal signature) | UNKNOWN — source owner must define |
| NTF-E-MDM-BAA-EXPIRING | `mdm.baa_expiring` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-MDM-LICENSE-EXPIRING | `mdm.license_expiring` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-MDM-PHYSICIAN-DEACTIVATED | `mdm.physician_deactivated` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-MEDICAID-ELIGIBILITY-STALE-AT-ASSEMBLY | `medicaid.eligibility.stale_at_assembly` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-NOE-LATE-RISK | `noe.late_risk` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-PATIENT-HOSPITALIZATION-RISK-HIGH | `patient.hospitalization_risk_high` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-PATIENT-PPS-DROP-20 | `patient.pps_drop_20` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-PAYER-APPEAL-DEADLINE-APPROACHING | `payer_appeal.deadline_approaching` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-PAYER-APPEAL-NO-DEADLINE | `payer_appeal.no_deadline` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-SUBMISSION-PROOF-MISSING | `submission.proof_missing` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-SYSTEM-AI-COST-THRESHOLD | `system.ai_cost_threshold` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-SYSTEM-BACKUP-FAILURE | `system.backup_failure` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-SYSTEM-INTEGRATION-FAILURE | `system.integration_failure` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-E-VISIT-LATE | `visit.late` | OTHER — row-level semantics unknown | UNKNOWN — source owner must define |
| NTF-M-M36-ALERT-INBOX | `NOT_APPLICABLE` | M36 Alert Inbox (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-SMART-WORK-INBOX | `NOT_APPLICABLE` | M36 Smart Work Inbox (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-ACK-REQUEST | `NOT_APPLICABLE` | M36 Ack Request (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-COMMUNICATION-TASK | `NOT_APPLICABLE` | M36 Communication Task (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-CLINICAL-HANDOFF | `NOT_APPLICABLE` | M36 Clinical Handoff (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-EMERGENCY-ACK | `NOT_APPLICABLE` | M36 Emergency Ack (mechanism; source-owned semantics) | recipient + alarm tick; never suppress |
| NTF-M-M36-CONVERSATION-UNREAD | `NOT_APPLICABLE` | M36 Conversation Unread (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-MENTIONS | `NOT_APPLICABLE` | M36 Mentions (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-PERSONAL-REMINDER | `NOT_APPLICABLE` | M36 Personal Reminder (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-ANNOUNCEMENT-ACK | `NOT_APPLICABLE` | M36 Announcement Ack (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-CONVERSATION-SNOOZE | `NOT_APPLICABLE` | M36 Conversation Snooze (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-DELIVERY-LEDGER | `NOT_APPLICABLE` | M36 Delivery Ledger (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-ALERT-RULES | `NOT_APPLICABLE` | M36 Alert Rules (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-DEATH-BOARD | `NOT_APPLICABLE` | M36 Death Board (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-BREAKGLASS-REVIEW | `NOT_APPLICABLE` | M36 Breakglass Review (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-ALARM-INGEST | `NOT_APPLICABLE` | M36 Alarm Ingest (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M31-PORTAL-SIGNATURE | `NOT_APPLICABLE` | M31 Portal Signature (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M37-COVERAGE-GATE | `NOT_APPLICABLE` | M37 Coverage Gate (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-M36-USER-CHANNEL-PREFERENCES | `NOT_APPLICABLE` | M36 User Channel Preferences (mechanism; source-owned semantics) | UNKNOWN — source owner must define |
| NTF-M-WEB-ALERT-POLL | `NOT_APPLICABLE` | Web Alert Poll (mechanism; source-owned semantics) | UNKNOWN — source owner must define |

## Candidate scenario compatibility

- Persistent RN gap: presentation grouping may be possible while retaining hourly event history and current delivery cadence, but only after episode identity, recipient refresh and source resolution are agreed.
- Independent lab results and missed medication doses: preserve separate source-event identities; text-based grouping is unsafe.
- Mentions: conversation-level summary may coexist with individually accessible mention rows.
- Task reassignment: one current assignee with immutable assignment history belongs to task lifecycle.
- Emergency: per-recipient acknowledgment, minute re-alarm and escalation must remain independent.
- Severity progression: group only if owner confirms one evolving obligation and escalation state is preserved.
- Integration outage: operational condition may be grouped; held billing obligations remain individually traceable.
- Resolved then reintroduced: requires a new episode identity.
- Bulk read: receipt change only; never completes work or changes source restrictions.
