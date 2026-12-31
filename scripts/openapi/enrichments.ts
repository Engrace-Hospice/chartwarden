// M23 Billing — the package-contract request/response schemas the route handlers `parse(...)` / return
// (claim assemble/replace/void bodies, the empty manual-validate body, and the internal service-to-service
// seam queries + responses). Re-exported from @chartwarden/billing via route-contracts → schemas.
import {
  AcceptedSubmissionsQuery,
  AcceptedSubmissionsResponse,
  ClaimAssembleRequest,
  ClaimAssembleResponse,
  ClaimDayProjectionQuery,
  ClaimDayProjectionResponse,
  ClaimReplaceRequest,
  ClaimVoidRequest,
  ManualValidateRequest,
  SiaView,
} from "@chartwarden/billing";
import { type TSchema, Type } from "@sinclair/typebox";
import {
  HealthResponseSchema as M1HealthResponseSchema,
  ReadyResponseSchema as M1ReadyResponseSchema,
  VersionResponseSchema as M1VersionResponseSchema,
} from "../../apps/backend/src/bootstrap/routes/health";
import { ClaimMdOperationalObservabilityResponseSchema as OpsClaimMdObservabilityResponseSchema } from "../../apps/backend/src/bootstrap/routes/ops-claimmd-observability";
import {
  ClaimMdRecoveryReadinessQuerySchema as OpsClaimMdRecoveryReadinessQuerySchema,
  ClaimMdRecoveryReadinessResponseSchema as OpsClaimMdRecoveryReadinessResponseSchema,
} from "../../apps/backend/src/bootstrap/routes/ops-claimmd-recovery-readiness";
import {
  FeatureFlagsResponseSchema as M1FeatureFlagsResponseSchema,
  SystemStatusComponentBodySchema as M1SystemStatusComponentBodySchema,
  SystemStatusResponseSchema as M1SystemStatusResponseSchema,
} from "../../apps/backend/src/bootstrap/routes/system";
import {
  AcceptTermsRequestSchema as M2AuditorAcceptTermsRequestSchema,
  BeginTotpResponseSchema as M2AuditorBeginTotpResponseSchema,
  ConfirmTotpRequestSchema as M2AuditorConfirmTotpRequestSchema,
  ConfirmTotpResponseSchema as M2AuditorConfirmTotpResponseSchema,
  EnrolmentStateSchema as M2AuditorEnrolmentStateSchema,
  VerifyFactorRequestSchema as M2AuditorVerifyFactorRequestSchema,
} from "../../apps/backend/src/modules/02-identity/routes/auditor-enrolment";
import {
  AuditorRedeemRequestSchema as M2AuditorRedeemRequestSchema,
  AuditorRedeemResponseSchema as M2AuditorRedeemResponseSchema,
} from "../../apps/backend/src/modules/02-identity/routes/auditor-redeem";
import {
  AdminPasswordResetRequestSchema as M2AdminPasswordResetRequestSchema,
  AdminPasswordResetResponseSchema as M2AdminPasswordResetResponseSchema,
  AuthContextResponseSchema as M2AuthContextResponseSchema,
  CollaboratorConsumeRequestSchema as M2CollaboratorConsumeRequestSchema,
  CollaboratorConsumeResponseSchema as M2CollaboratorConsumeResponseSchema,
  CollaboratorInviteRequestSchema as M2CollaboratorInviteRequestSchema,
  CollaboratorInviteResponseSchema as M2CollaboratorInviteResponseSchema,
  CredentialStatusResponseSchema as M2CredentialStatusResponseSchema,
  CsrfBootstrapResponseSchema as M2CsrfBootstrapResponseSchema,
  ElevatedApprovalGrantRequestSchema as M2ElevatedApprovalGrantRequestSchema,
  ElevatedApprovalGrantSchema as M2ElevatedApprovalGrantSchema,
  ElevatedApprovalRevokeRequestSchema as M2ElevatedApprovalRevokeRequestSchema,
  InvitationAcceptRequestSchema as M2InvitationAcceptRequestSchema,
  InvitationAcceptedResponseSchema as M2InvitationAcceptedResponseSchema,
  InvitationCreatedResponseSchema as M2InvitationCreatedResponseSchema,
  InvitationListResponseSchema as M2InvitationListResponseSchema,
  InvitationPeekResponseSchema as M2InvitationPeekResponseSchema,
  InvitationRescindedResponseSchema as M2InvitationRescindedResponseSchema,
  InvitationResendResponseSchema as M2InvitationResendResponseSchema,
  MemberPatchRequestSchema as M2MemberPatchRequestSchema,
  MemberRevokedResponseSchema as M2MemberRevokedResponseSchema,
  MembersListQuerySchema as M2MembersListQuerySchema,
  MembersListResponseSchema as M2MembersListResponseSchema,
  MembershipListResponseSchema as M2MembershipListResponseSchema,
  MembershipViewSchema as M2MembershipViewSchema,
  OrgBindingResponseSchema as M2OrgBindingResponseSchema,
  OrgInvitationCreateRequestSchema as M2OrgInvitationCreateRequestSchema,
  OrganizationTransitionRequestSchema as M2OrganizationTransitionRequestSchema,
  OrganizationTransitionResponseSchema as M2OrganizationTransitionResponseSchema,
  PlatformUserDeactivateRequestSchema as M2PlatformUserDeactivateRequestSchema,
  PlatformUserDeactivatedResponseSchema as M2PlatformUserDeactivatedResponseSchema,
  RequiredPasswordChangeRequestSchema as M2RequiredPasswordChangeRequestSchema,
  RequiredPasswordChangeResponseSchema as M2RequiredPasswordChangeResponseSchema,
  ScreenUnlockRequestSchema as M2ScreenUnlockRequestSchema,
  ScreenUnlockResponseSchema as M2ScreenUnlockResponseSchema,
  SelectOrganizationRequestSchema as M2SelectOrganizationRequestSchema,
  StepUpInitiateRequestSchema as M2StepUpInitiateRequestSchema,
  StepUpInitiateResponseSchema as M2StepUpInitiateResponseSchema,
  StepUpVerifyRequestSchema as M2StepUpVerifyRequestSchema,
  StepUpVerifyResponseSchema as M2StepUpVerifyResponseSchema,
  UserDeactivateRequestSchema as M2UserDeactivateRequestSchema,
  UserDeactivatedResponseSchema as M2UserDeactivatedResponseSchema,
  UserProvisionRequestSchema as M2UserProvisionRequestSchema,
  UserProvisionedResponseSchema as M2UserProvisionedResponseSchema,
} from "../../apps/backend/src/modules/02-identity/routes/identity-typebox";
import {
  FuneralCaseResponseSchema as M2FuneralCaseResponseSchema,
  FuneralInviteRequestSchema as M2FuneralInviteRequestSchema,
  FuneralInviteResponseSchema as M2FuneralInviteResponseSchema,
  LocationCreateRequestSchema as M2LocationCreateRequestSchema,
  LocationDetailSchema as M2LocationDetailSchema,
  LocationPatchRequestSchema as M2LocationPatchRequestSchema,
  MeSessionResponseSchema as M2MeSessionResponseSchema,
  OrganizationCreateRequestSchema as M2OrganizationCreateRequestSchema,
  OrganizationListResponseSchema as M2OrganizationListResponseSchema,
  OrganizationPatchRequestSchema as M2OrganizationPatchRequestSchema,
  OrganizationViewSchema as M2OrganizationViewSchema,
  ProviderEntityCreateRequestSchema as M2ProviderEntityCreateRequestSchema,
  ProviderEntityDetailSchema as M2ProviderEntityDetailSchema,
  ProviderEntityPatchRequestSchema as M2ProviderEntityPatchRequestSchema,
  StepUpOverrideListResponseSchema as M2StepUpOverrideListResponseSchema,
  StepUpOverrideRemovedResponseSchema as M2StepUpOverrideRemovedResponseSchema,
  StepUpOverrideRequestSchema as M2StepUpOverrideRequestSchema,
  StepUpOverrideSchema as M2StepUpOverrideSchema,
} from "../../apps/backend/src/modules/02-identity/routes/org-admin-typebox";
import {
  FindMyOrganizationRequestSchema as M2FindMyOrganizationRequestSchema,
  FindMyOrganizationResponseSchema as M2FindMyOrganizationResponseSchema,
  PublicTenantResponseSchema as M2PublicTenantResponseSchema,
} from "../../apps/backend/src/modules/02-identity/routes/public-tenant-routes";
// M3 Authorization (§4.3–4.4) — request bodies + response DTOs the route handlers parse/return.
// Every symbol M3-aliased. Response DTOs mirror ../authz-ports views (RoleView, MembershipRoleView,
// BreakGlassView, EngagementView, EngagementSummary) + the @chartwarden/auth permission mirror, each pinned
// by a compile-time `Conforms` alias in the source file.
import {
  // request bodies
  AssignRoleBody as M3AssignRoleBody,
  // response DTOs
  AuditorEnrolledResponseSchema as M3AuditorEnrolledResponseSchema,
  BreakGlassInvokedResponseSchema as M3BreakGlassInvokedResponseSchema,
  BreakGlassListResponseSchema as M3BreakGlassListResponseSchema,
  BreakGlassPolicyResponseSchema as M3BreakGlassPolicyResponseSchema,
  BreakGlassStatusResponseSchema as M3BreakGlassStatusResponseSchema,
  CreateEngagementBody as M3CreateEngagementBody,
  CreateRoleBody as M3CreateRoleBody,
  EngagementResponseSchema as M3EngagementResponseSchema,
  EngagementSummaryResponseSchema as M3EngagementSummaryResponseSchema,
  EnrollAuditorBody as M3EnrollAuditorBody,
  InvokeBreakGlassBody as M3InvokeBreakGlassBody,
  MePermissionsResponseSchema as M3MePermissionsResponseSchema,
  MembershipRoleListResponseSchema as M3MembershipRoleListResponseSchema,
  MembershipRoleResponseSchema as M3MembershipRoleResponseSchema,
  PermissionsResponseSchema as M3PermissionsResponseSchema,
  PutBreakGlassPolicyBody as M3PutBreakGlassPolicyBody,
  RoleDeletedResponseSchema as M3RoleDeletedResponseSchema,
  RoleGrantRevokedResponseSchema as M3RoleGrantRevokedResponseSchema,
  RoleListResponseSchema as M3RoleListResponseSchema,
  RoleResponseSchema as M3RoleResponseSchema,
  UpdateEngagementBody as M3UpdateEngagementBody,
  UpdateRoleBody as M3UpdateRoleBody,
} from "../../apps/backend/src/modules/03-authorization/routes/authz-typebox";
import {
  AccountingQuerySchema as M4EAccountingQuerySchema,
  AccountingResponseSchema as M4EAccountingResponseSchema,
  ApproveDestructionCertificateResponseSchema as M4EApproveDestructionCertificateResponseSchema,
  AuditEventSchema as M4EAuditEventSchema,
  AuditEventsQuerySchema as M4EAuditEventsQuerySchema,
  AuditEventsResponseSchema as M4EAuditEventsResponseSchema,
  AuditExportResponseSchema as M4EAuditExportResponseSchema,
  CreateAuditExportBodySchema as M4ECreateAuditExportBodySchema,
  CreateAuditExportResponseSchema as M4ECreateAuditExportResponseSchema,
  CreateLegalHoldBodySchema as M4ECreateLegalHoldBodySchema,
  CreateLegalHoldResponseSchema as M4ECreateLegalHoldResponseSchema,
  DestructionCertificateListQuerySchema as M4EDestructionCertificateListQuerySchema,
  DestructionCertificateListResponseSchema as M4EDestructionCertificateListResponseSchema,
  HoldDestructionCertificateBodySchema as M4EHoldDestructionCertificateBodySchema,
  HoldDestructionCertificateResponseSchema as M4EHoldDestructionCertificateResponseSchema,
  IntegrityReportResponseSchema as M4EIntegrityReportResponseSchema,
  LegalHoldListQuerySchema as M4ELegalHoldListQuerySchema,
  LegalHoldListResponseSchema as M4ELegalHoldListResponseSchema,
  PatientAccessQuerySchema as M4EPatientAccessQuerySchema,
  PatientAccessResponseSchema as M4EPatientAccessResponseSchema,
  ReleaseLegalHoldBodySchema as M4EReleaseLegalHoldBodySchema,
  ReleaseLegalHoldResponseSchema as M4EReleaseLegalHoldResponseSchema,
} from "../../apps/backend/src/modules/04-audit/routes/audit-typebox";
import {
  EnteredInErrorAllergyBodySchema as M5EEnteredInErrorAllergyBodySchema,
  PatientAllergyListResponseSchema as M5EPatientAllergyListResponseSchema,
  PatientAllergyViewSchema as M5EPatientAllergyViewSchema,
  VerifyAllergyBodySchema as M5EVerifyAllergyBodySchema,
} from "../../apps/backend/src/modules/05-patient/routes/allergy-typebox";
import {
  AssignClinicianBodySchema as M5EAssignClinicianBodySchema,
  EndAssignmentBodySchema as M5EEndAssignmentBodySchema,
  PatientAssignmentListResponseSchema as M5EPatientAssignmentListResponseSchema,
  PatientAssignmentViewSchema as M5EPatientAssignmentViewSchema,
} from "../../apps/backend/src/modules/05-patient/routes/assignment-typebox";
import {
  CareTeamStaffListResponseSchema as M5ECareTeamStaffListResponseSchema,
  CareTeamStaffQuerySchema as M5ECareTeamStaffQuerySchema,
} from "../../apps/backend/src/modules/05-patient/routes/care-team-staff-typebox";
import {
  CodeStatusListResponseSchema as M5ECodeStatusListResponseSchema,
  CodeStatusViewSchema as M5ECodeStatusViewSchema,
  EnteredInErrorCodeStatusBodySchema as M5EEnteredInErrorCodeStatusBodySchema,
  SetCodeStatusBodySchema as M5ESetCodeStatusBodySchema,
} from "../../apps/backend/src/modules/05-patient/routes/code-status-typebox";
import {
  CaregiverBodySchema as M5EWCaregiverBodySchema,
  DeceasedBodySchema as M5EWDeceasedBodySchema,
  IdentifierBodySchema as M5EWIdentifierBodySchema,
  MatchMergeBodySchema as M5EWMatchMergeBodySchema,
  NotAMatchBodySchema as M5EWNotAMatchBodySchema,
  PatchPatientBodySchema as M5EWPatchPatientBodySchema,
  StatementBodySchema as M5EWStatementBodySchema,
  StatusBodySchema as M5EWStatusBodySchema,
  UnmergeBodySchema as M5EWUnmergeBodySchema,
} from "../../apps/backend/src/modules/05-patient/routes/lifecycle-typebox";
// M05 Patient & Demographics — OpenAPI enrichment imports. EVERY symbol is M5E-aliased because the
// M5 patient schemas are ALREADY imported un-aliased in scripts/openapi/enrichments.ts; the M5E prefix
// avoids a redeclaration collision when this block is merged in via a later Object.assign.
import {
  AddAddressResponseSchema as M5EAddAddressResponseSchema,
  AddPatientPayerBodySchema as M5EAddPatientPayerBodySchema,
  AddPatientPayerResponseSchema as M5EAddPatientPayerResponseSchema,
  AddressBodySchema as M5EAddressBodySchema,
  AdmitBodySchema as M5EAdmitBodySchema,
  AdmitResultResponseSchema as M5EAdmitResultResponseSchema,
  AmendmentBodySchema as M5EAmendmentBodySchema,
  AmendmentResponseSchema as M5EAmendmentResponseSchema,
  CensusMetricsResponseSchema as M5ECensusMetricsResponseSchema,
  DenyBodySchema as M5EDenyBodySchema,
  MergeBodySchema as M5EMergeBodySchema,
  MergeResponseSchema as M5EMergeResponseSchema,
  MessagingPatientSearchQuerySchema as M5EMessagingPatientSearchQuerySchema,
  MessagingPatientSearchResponseSchema as M5EMessagingPatientSearchResponseSchema,
  PatientAddressesResponseSchema as M5EPatientAddressesResponseSchema,
  PatientCareTeamResponseSchema as M5EPatientCareTeamResponseSchema,
  PatientDemographicsSchema as M5EPatientDemographicsSchema,
  PatientIdentifiersResponseSchema as M5EPatientIdentifiersResponseSchema,
  PatientListQuerySchema as M5EPatientListQuerySchema,
  PatientListResponseSchema as M5EPatientListResponseSchema,
  PatientPayersResponseSchema as M5EPatientPayersResponseSchema,
  PatientPrivacyFlagsResponseSchema as M5EPatientPrivacyFlagsResponseSchema,
  PatientSummarySchema as M5EPatientSummarySchema,
  VoidPatientPayerBodySchema as M5EVoidPatientPayerBodySchema,
  VoidPatientPayerResponseSchema as M5EVoidPatientPayerResponseSchema,
} from "../../apps/backend/src/modules/05-patient/routes/patient-typebox";
import {
  PatientPrivacyViewSchema as M5EPatientPrivacyViewSchema,
  PrivacyResyncResponseSchema as M5EPrivacyResyncResponseSchema,
  PrivacySnapshotRebuildResponseSchema as M5EPrivacySnapshotRebuildResponseSchema,
  RestrictedPatientsQuerySchema as M5ERestrictedPatientsQuerySchema,
  RestrictedPatientsResponseSchema as M5ERestrictedPatientsResponseSchema,
} from "../../apps/backend/src/modules/05-patient/routes/privacy-typebox";
import {
  IssueWristbandBodySchema as M5IssueWristbandBodySchema,
  IssuedWristbandSchema as M5IssuedWristbandSchema,
  VoidWristbandBodySchema as M5VoidWristbandBodySchema,
  WristbandStatusSchema as M5WristbandStatusSchema,
} from "../../apps/backend/src/modules/05-patient/routes/wristband-typebox";
// M6 Admission — the §4.2 request bodies/queries the handlers `parse(...)` + the §4.2 response DTOs
// (pinned to the service read views by compile-time `Conforms` aliases in admission-typebox.ts).
import {
  AdmissionActivateSchema,
  AdmissionCreateSchema,
  AdmissionDetailResponseSchema,
  AdmissionHoldSchema,
  AdmissionListQuerySchema,
  AdmissionReadinessResponseSchema,
  AdmissionRecommendationSchema,
  AdmissionResumeSchema,
  AdmissionUpdateSchema,
  CtiDetailResponseSchema,
  CtiDraftSchema,
  CtiHospiceMdSignSchema,
  CtiMarkLateSchema,
  CtiSignSchema,
  CtiVoidSchema,
  DischargeCosignContextResponseSchema,
  DischargeCosignSchema,
  DischargeCreateResponseSchema,
  DischargeCreateSchema,
  DischargeDeclineSchema,
  DischargeOrderResponseSchema,
  ElectionPeriodCreateSchema,
  ElectionPeriodListResponseSchema,
  ElectionPeriodPatchSchema,
  ElectionSignSchema,
  ElectionStatementDetailResponseSchema,
  ElectionStatementDraftSchema,
  ElectionVoidSchema,
  F2fAttestSchema,
  F2fCompleteSchema,
  F2fCorrectionApproveSchema,
  F2fCorrectionSchema,
  F2fDetailResponseSchema,
  F2fOverrideWindowSchema,
  F2fScheduleSchema,
  LocChangeSchema,
  LocConfirmBedSchema,
  LocPatchSchema,
  AdmissionSummaryPageResponseSchema as M6AdmissionSummaryPageResponseSchema,
  ComplianceCloseSchema as M6ComplianceCloseSchema,
  ComplianceListQuerySchema as M6ComplianceListQuerySchema,
  ComplianceOverrideSchema as M6ComplianceOverrideSchema,
  ComplianceWindowItemsResponseSchema as M6ComplianceWindowItemsResponseSchema,
  ComplianceWindowPageResponseSchema as M6ComplianceWindowPageResponseSchema,
  PatientAdmissionsResponseSchema as M6PatientAdmissionsResponseSchema,
  ReferralListResponseSchema as M6ReferralListResponseSchema,
  SummaryItemsResponseSchema as M6SummaryItemsResponseSchema,
  SummaryRowResponseSchema as M6SummaryRowResponseSchema,
  NorAcknowledgeSchema,
  NorDetailResponseSchema,
  PatientElectionCertificationResponseSchema,
  PhysicianSignerListResponseSchema,
  ReferralAcceptResponseSchema,
  ReferralAcceptSchema,
  ReferralActivityListResponseSchema,
  ReferralAssignSchema,
  ReferralConvertSchema,
  ReferralCreateSchema,
  ReferralDeclineSchema,
  ReferralListQuerySchema,
  ReferralNoteCreateSchema,
  ReferralNoteListResponseSchema,
  ReferralNoteResponseSchema,
  ReferralPatientConfirmSchema,
  ReferralPatientCreateSchema,
  ReferralPatientMatchSchema,
  ReferralPendingInformationSchema,
  ReferralPrioritySchema,
  ReferralQualifySchema,
  ReferralReviewSchema,
  ReferralTerminalSchema,
  ReferralTriageSchema,
  ReferralUpdateSchema,
  RevocationCreateSchema,
  TransferInResponseSchema,
  TransferInSchema,
  TransferOutSchema,
  UploadedCtiEvidenceSchema,
  UploadedElectionEvidenceSchema,
  UploadedNoticeOfRightsSchema,
} from "../../apps/backend/src/modules/06-admission/routes/admission-typebox";
import {
  DischargeDetailRecordResultSchema,
  DischargeDetailsViewSchema,
  PlaceOfDeathRecordSchema,
  ReceivingCareSettingRecordSchema,
} from "../../apps/backend/src/modules/06-admission/routes/discharge-details-typebox";
import {
  DischargeWorklistQuerySchema,
  DischargeWorklistResponseSchema,
} from "../../apps/backend/src/modules/06-admission/routes/discharge-worklist-typebox";
import {
  ElectionAddendumDraftSchema as M6ElectionAddendumDraftSchema,
  ElectionAddendumFurnishSchema as M6ElectionAddendumFurnishSchema,
  ElectionAddendumOverviewSchema as M6ElectionAddendumOverviewSchema,
  ElectionAddendumPatchSchema as M6ElectionAddendumPatchSchema,
  ElectionAddendumRefusalSchema as M6ElectionAddendumRefusalSchema,
  ElectionAddendumSignatureNotRequiredSchema as M6ElectionAddendumSignatureNotRequiredSchema,
  ElectionAddendumSignatureSchema as M6ElectionAddendumSignatureSchema,
  ElectionAddendumUploadedRefusalSchema as M6ElectionAddendumUploadedRefusalSchema,
  ElectionAddendumUploadedSignatureSchema as M6ElectionAddendumUploadedSignatureSchema,
  ElectionAddendumViewSchema as M6ElectionAddendumViewSchema,
} from "../../apps/backend/src/modules/06-admission/routes/election-addendum-typebox";
import {
  AddDeadlineSchema as M6NomncAddDeadlineSchema,
  DeadlineViewSchema as M6NomncDeadlineViewSchema,
  NoticeViewSchema as M6NomncNoticeViewSchema,
  OpenReviewSchema as M6NomncOpenReviewSchema,
  NomncOverviewQuerySchema as M6NomncOverviewQuerySchema,
  NomncOverviewSchema as M6NomncOverviewSchema,
  PatchDeadlineSchema as M6NomncPatchDeadlineSchema,
  PatchNoticeSchema as M6NomncPatchNoticeSchema,
  PatchReviewSchema as M6NomncPatchReviewSchema,
  RecordNoticeSchema as M6NomncRecordNoticeSchema,
  ReviewViewSchema as M6NomncReviewViewSchema,
  WithdrawNoticeSchema as M6NomncWithdrawNoticeSchema,
  WithdrawReviewSchema as M6NomncWithdrawReviewSchema,
} from "../../apps/backend/src/modules/06-admission/routes/nomnc-typebox";
import {
  BenefitPeriodPlanQuerySchema,
  BenefitPeriodPlanSchema,
} from "../../apps/backend/src/modules/06-admission/routes/readmission-typebox";
import { PatientIdgHistoryResponseSchema as IdgPatientHistoryResponseSchema } from "../../apps/backend/src/modules/14-idg/routes/idg-typebox";
// M15 Discipline Care Plans — the §4.2 request bodies + list queries the route handlers `parse(...)` /
// `parseQuery(...)`. Same exported schemas, so the contract cannot drift from the validator; the M15-T07
// web screens call the surface these type.
// M15 Discipline Care Plans — request schemas (§4.2) + response DTOs (§4.1 views, pinned by `Conforms`
// in m15-typebox.ts). Every symbol M15-aliased. Merge into the existing top-of-file import in
// scripts/openapi/enrichments.ts (this REPLACES the current M15 import block — it now also pulls the
// response DTOs). The later `Object.assign` (m15-block.ts) wins over the earlier M15 entries.
import {
  // response DTOs (§4.2)
  AideAssignmentResponseSchema as M15AideAssignmentResponseSchema,
  AideSupervisionRosterResponseSchema as M15AideSupervisionRosterResponseSchema,
  AideSupervisoryVisitViewResponseSchema as M15AideSupervisoryVisitViewResponseSchema,
  AmendAssessmentBody as M15AmendAssessmentBody,
  // request bodies / list queries
  AssignAideTeamBody as M15AssignAideTeamBody,
  CreateAssessmentBody as M15CreateAssessmentBody,
  CreateGoalBody as M15CreateGoalBody,
  CreateHourEntryBody as M15CreateHourEntryBody,
  CreateInterventionBody as M15CreateInterventionBody,
  CreateSupervisoryVisitBody as M15CreateSupervisoryVisitBody,
  CreateVolunteerAssignmentBody as M15CreateVolunteerAssignmentBody,
  CreateVolunteerGateBody as M15CreateVolunteerGateBody,
  DisciplineAssessmentViewResponseSchema as M15DisciplineAssessmentViewResponseSchema,
  DisciplineGoalViewResponseSchema as M15DisciplineGoalViewResponseSchema,
  DisciplineInterventionViewResponseSchema as M15DisciplineInterventionViewResponseSchema,
  DisciplinePlanDetailResponseSchema as M15DisciplinePlanDetailResponseSchema,
  DisciplinePlanListPageResponseSchema as M15DisciplinePlanListPageResponseSchema,
  DisciplinePlanSummaryResponseSchema as M15DisciplinePlanSummaryResponseSchema,
  DisciplinePlanVersionDetailResponseSchema as M15DisciplinePlanVersionDetailResponseSchema,
  DisciplinePlanVersionListPageResponseSchema as M15DisciplinePlanVersionListPageResponseSchema,
  FinalizeVersionBody as M15FinalizeVersionBody,
  GateListQuerySchema as M15GateListQuerySchema,
  HourRatioQuerySchema as M15HourRatioQuerySchema,
  MswRiskFactorPageResponseSchema as M15MswRiskFactorPageResponseSchema,
  OpenDisciplinePlanVersionResponseSchema as M15OpenDisciplinePlanVersionResponseSchema,
  OpenVersionBody as M15OpenVersionBody,
  PlanListQuerySchema as M15PlanListQuerySchema,
  RelevantElementsPageResponseSchema as M15RelevantElementsPageResponseSchema,
  RelevantElementsQuerySchema as M15RelevantElementsQuerySchema,
  RevokeVolunteerGateBody as M15RevokeVolunteerGateBody,
  RiskFactorQuerySchema as M15RiskFactorQuerySchema,
  SignVersionBody as M15SignVersionBody,
  SupervisoryCadencePageResponseSchema as M15SupervisoryCadencePageResponseSchema,
  SupervisoryCadenceQuerySchema as M15SupervisoryCadenceQuerySchema,
  UpdateGoalBody as M15UpdateGoalBody,
  UpdateInterventionBody as M15UpdateInterventionBody,
  UpdateVolunteerAssignmentBody as M15UpdateVolunteerAssignmentBody,
  UpdateVolunteerGateBody as M15UpdateVolunteerGateBody,
  VersionListQuerySchema as M15VersionListQuerySchema,
  VolunteerAssignmentViewResponseSchema as M15VolunteerAssignmentViewResponseSchema,
  VolunteerComplianceGateListPageResponseSchema as M15VolunteerComplianceGateListPageResponseSchema,
  VolunteerComplianceGateViewResponseSchema as M15VolunteerComplianceGateViewResponseSchema,
  VolunteerEffectiveStatusViewResponseSchema as M15VolunteerEffectiveStatusViewResponseSchema,
  VolunteerHourEntryViewResponseSchema as M15VolunteerHourEntryViewResponseSchema,
  VolunteerHourRatioViewResponseSchema as M15VolunteerHourRatioViewResponseSchema,
  VolunteerStatusQuerySchema as M15VolunteerStatusQuerySchema,
} from "../../apps/backend/src/modules/15-discipline-care-plans/routes/m15-typebox";
// ADR-0109 D10 (PR 3) — the M16 support groups (routes 53-66).
import {
  AddGroupSessionBody as M16AddGroupSessionBody,
  AttendanceResultResponseSchema as M16AttendanceResultResponse,
  CloseGroupBody as M16CloseGroupBody,
  CreateGroupBody as M16CreateGroupBody,
  EnrollContactBody as M16EnrollContactBody,
  GroupDetailResponseSchema as M16GroupDetailResponse,
  GroupEnrollmentListResponseSchema as M16GroupEnrollmentListResponse,
  GroupEnrollmentResponseSchema as M16GroupEnrollmentResponse,
  GroupListQuerySchema as M16GroupListQuerySchema,
  GroupPageResponseSchema as M16GroupPageResponse,
  GroupRosterResponseSchema as M16GroupRosterResponse,
  GroupSessionListResponseSchema as M16GroupSessionListResponse,
  GroupSessionResponseSchema as M16GroupSessionResponse,
  RecordAttendanceBody as M16RecordAttendanceBody,
  UpdateGroupBody as M16UpdateGroupBody,
  WithdrawEnrollmentBody as M16WithdrawEnrollmentBody,
} from "../../apps/backend/src/modules/16-bereavement/routes/group-typebox";
// ADR-0109 D10 (PR 3) — the M16 grief library (routes 77-81).
import {
  CreateLibraryItemBody as M16CreateLibraryItemBody,
  LibraryItemListResponseSchema as M16LibraryItemListResponse,
  LibraryItemResponseSchema as M16LibraryItemResponse,
  LibraryItemUrlResponseSchema as M16LibraryItemUrlResponse,
  LibraryListQuerySchema as M16LibraryListQuerySchema,
  LibraryUrlQuerySchema as M16LibraryUrlQuerySchema,
  SetLibraryStatusBody as M16SetLibraryStatusBody,
  UpdateLibraryItemBody as M16UpdateLibraryItemBody,
} from "../../apps/backend/src/modules/16-bereavement/routes/library-typebox";
// M16 Bereavement — the §4.2 request bodies + list queries the §4.1 route handlers `parse(...)` /
// `parseQuery(...)`. Same exported schemas, so the contract cannot drift from the validator; the M16-T07
// web screens call the surface these type.
// M16 Bereavement — enrichment imports. Request schemas (already imported in enrichments.ts under these
// same M16* aliases — dedupe on merge) + the new §4.1 RESPONSE DTOs. Every symbol M16-aliased.
import {
  ApproveLetterBody as M16ApproveLetterBody,
  // ── request bodies + list queries (§4.2) ──
  BereavementAssessmentTaskListResponseSchema as M16AssessmentTaskListResponse,
  AssignCounselorBody as M16AssignCounselorBody,
  AssignVolunteerBody as M16AssignVolunteerBody,
  CancelOutreachBody as M16CancelOutreachBody,
  CareGoalsBody as M16CareGoalsBody,
  CloseEarlyBody as M16CloseEarlyBody,
  BereavementClosureViewResponseSchema as M16ClosureResponse,
  CompleteOutreachBody as M16CompleteOutreachBody,
  ConfirmContactBody as M16ConfirmContactBody,
  BereavementContactLogViewResponseSchema as M16ContactLogResponse,
  // ── §4.1 response DTOs (F0 enrichment; pinned to the read/write service views by Conforms) ──
  BereavedContactRowViewResponseSchema as M16ContactRowResponse,
  CosignCloseBody as M16CosignCloseBody,
  CounselorDashboardQuerySchema as M16CounselorDashboardQuerySchema,
  CounselorDashboardViewResponseSchema as M16CounselorDashboardResponse,
  CreateContactBody as M16CreateContactBody,
  DeclineLetterBody as M16DeclineLetterBody,
  DismissUnreachableProposalBody as M16DismissUnreachableProposalBody,
  FlagComplicatedGriefBody as M16FlagComplicatedGriefBody,
  InitiateContactBody as M16InitiateContactBody,
  LateAttemptBody as M16LateAttemptBody,
  LogDirectContactBody as M16LogDirectContactBody,
  MarkDeceasedBody as M16MarkDeceasedBody,
  MarkUnreachableBody as M16MarkUnreachableBody,
  OptOutBody as M16OptOutBody,
  OutreachListQuerySchema as M16OutreachListQuerySchema,
  OutreachOutcomeBody as M16OutreachOutcomeBody,
  BereavementOutreachPageResponseSchema as M16OutreachPageResponse,
  BereavementOutreachRowViewResponseSchema as M16OutreachRowResponse,
  PausePlanBody as M16PausePlanBody,
  PhysicianLetterListQuerySchema as M16PhysicianLetterListQuerySchema,
  PhysicianLetterPageResponseSchema as M16PhysicianLetterPageResponse,
  PhysicianLetterViewResponseSchema as M16PhysicianLetterResponse,
  PlanActivationViewResponseSchema as M16PlanActivationResponse,
  BereavementPlanDetailResponseSchema as M16PlanDetailResponse,
  PlanListQuerySchema as M16PlanListQuerySchema,
  BereavementPlanPageResponseSchema as M16PlanPageResponse,
  PreDeathDraftBody as M16PreDeathDraftBody,
  PreDeathDraftViewResponseSchema as M16PreDeathDraftResponse,
  RecomputeRiskBody as M16RecomputeRiskBody,
  ReferExternalBody as M16ReferExternalBody,
  RegenerateScheduleBody as M16RegenerateScheduleBody,
  RescindOptOutBody as M16RescindOptOutBody,
  ResumePlanBody as M16ResumePlanBody,
  RiskScoreListQuerySchema as M16RiskScoreListQuerySchema,
  BereavementRiskScorePageResponseSchema as M16RiskScorePageResponse,
  BereavementRiskScoreViewResponseSchema as M16RiskScoreResponse,
  ScheduleRegenerationViewResponseSchema as M16ScheduleRegenResponse,
  SeedRosterAndScheduleBody as M16SeedRosterAndScheduleBody,
  StartOutreachBody as M16StartOutreachBody,
  SupervisorDashboardQuerySchema as M16SupervisorDashboardQuerySchema,
  SupervisorDashboardViewResponseSchema as M16SupervisorDashboardResponse,
  UpdateContactBody as M16UpdateContactBody,
} from "../../apps/backend/src/modules/16-bereavement/routes/m16-typebox";
// ADR-0109 D10 — the M16 mailing program (routes 42-51) and the contact timeline (route 52).
import {
  ContactTimelinePageResponseSchema as M16ContactTimelinePageResponse,
  ContactTimelineQuerySchema as M16ContactTimelineQuerySchema,
  MailingConfigListResponseSchema as M16MailingConfigListResponse,
  MailingConfigViewResponseSchema as M16MailingConfigResponse,
  MailingDownloadViewResponseSchema as M16MailingDownloadResponse,
  MailingItemListQuerySchema as M16MailingItemListQuerySchema,
  MailingItemPageResponseSchema as M16MailingItemPageResponse,
  MailingRunListQuerySchema as M16MailingRunListQuerySchema,
  MailingRunPageResponseSchema as M16MailingRunPageResponse,
  MailingRunViewResponseSchema as M16MailingRunResponse,
  PutMailingConfigBody as M16PutMailingConfigBody,
  UpdateMailingRunContentBody as M16UpdateMailingRunContentBody,
} from "../../apps/backend/src/modules/16-bereavement/routes/mailing-typebox";
// ADR-0109 D10 (PR 3) — the M16 memorial services (routes 67-76).
import {
  CloseMemorialBody as M16CloseMemorialBody,
  ContactMemorialInvitationListResponseSchema as M16ContactMemorialInvitationListResponse,
  ContactMemorialInvitationResponseSchema as M16ContactMemorialInvitationResponse,
  MemorialAttendanceBody as M16MemorialAttendanceBody,
  MemorialDetailResponseSchema as M16MemorialDetailResponse,
  MemorialFieldsBody as M16MemorialFieldsBody,
  MemorialInvitationListResponseSchema as M16MemorialInvitationListResponse,
  MemorialInvitationResponseSchema as M16MemorialInvitationResponse,
  MemorialListQuerySchema as M16MemorialListQuerySchema,
  MemorialPageResponseSchema as M16MemorialPageResponse,
  MemorialRsvpBody as M16MemorialRsvpBody,
} from "../../apps/backend/src/modules/16-bereavement/routes/memorial-typebox";
// M19 On-Call Triage — the §4.2 request bodies + list queries the §4.1 route handlers `parse(...)` /
// `parseQuery(...)`. Same exported schemas, so the contract cannot drift from the validator; the M19-T08
// web screens call the surface these type. Note what is deliberately ABSENT from every body and therefore
// from the published contract: no organization, no acting membership, no vendor identity, no
// `red_flag_hit`, no `onCallShiftId` and no `policySnapshot` — each is server-derived, and their absence
// from the schema is the structural half of §8.3's spoofing controls.
// M19 On-Call Triage — enrichment imports. Replaces the existing M19 import block in
// scripts/openapi/enrichments.ts: it re-exports every §4.2 request schema PLUS the new §4.2 response DTOs
// (pinned to the read/write-service views by `Conforms` in m19-typebox), every symbol M19-aliased.
import {
  AbandonCallBody as M19AbandonCallBody,
  AcknowledgeEscalationBody as M19AcknowledgeEscalationBody,
  // request bodies / queries (unchanged — same exported schemas the route handlers parse())
  AnswerWriteResultResponse as M19AnswerWriteResultResponse,
  ApplyProtocolBody as M19ApplyProtocolBody,
  AwaitingCallbackBody as M19AwaitingCallbackBody,
  CancelShiftBody as M19CancelShiftBody,
  CorrectAnswerBody as M19CorrectAnswerBody,
  CreateProtocolBody as M19CreateProtocolBody,
  CreateShiftBody as M19CreateShiftBody,
  CreateVendorBindingBody as M19CreateVendorBindingBody,
  CurrentOnCallQuery as M19CurrentOnCallQuery,
  CurrentOnCallResponse as M19CurrentOnCallResponse,
  DocumentCallBody as M19DocumentCallBody,
  EscalateBody as M19EscalateBody,
  EscalationInboxItemResponse as M19EscalationInboxItemResponse,
  EscalationInboxPageResponse as M19EscalationInboxPageResponse,
  IdentifyPatientBody as M19IdentifyPatientBody,
  ListEscalationsQuery as M19ListEscalationsQuery,
  ListProtocolsQuery as M19ListProtocolsQuery,
  ListShiftsQuery as M19ListShiftsQuery,
  ListTriageCallsQuery as M19ListTriageCallsQuery,
  OnCallShiftPageResponse as M19OnCallShiftPageResponse,
  OnCallShiftViewResponse as M19OnCallShiftViewResponse,
  OncallPolicyResponse as M19OncallPolicyResponse,
  OpenTriageCallBody as M19OpenTriageCallBody,
  OpenTriageCallResultResponse as M19OpenTriageCallResultResponse,
  PaperReentryBody as M19PaperReentryBody,
  PaperReentryWorklistResponse as M19PaperReentryWorklistResponse,
  PatchOncallPolicyBody as M19PatchOncallPolicyBody,
  PatchProtocolBody as M19PatchProtocolBody,
  PatchProtocolQuestionBody as M19PatchProtocolQuestionBody,
  PatchVendorBindingBody as M19PatchVendorBindingBody,
  PolicyQuery as M19PolicyQuery,
  PortalRecentPageResponse as M19PortalRecentPageResponse,
  PortalRecentQuery as M19PortalRecentQuery,
  ProtocolQuestionBody as M19ProtocolQuestionBody,
  RecordAnswerBody as M19RecordAnswerBody,
  RequestSummaryBody as M19RequestSummaryBody,
  RequestSummaryResponse as M19RequestSummaryResponse,
  ResolveEscalationBody as M19ResolveEscalationBody,
  SelectDispositionBody as M19SelectDispositionBody,
  ShiftTransitionBody as M19ShiftTransitionBody,
  TriageCallListPageResponse as M19TriageCallListPageResponse,
  TriageCallResponse as M19TriageCallResponse,
  TriageProtocolPageResponse as M19TriageProtocolPageResponse,
  TriageProtocolViewResponse as M19TriageProtocolViewResponse,
  TriageTranscriptResponse as M19TriageTranscriptResponse,
  VendorBindingListResponse as M19VendorBindingListResponse,
  VendorBindingViewResponse as M19VendorBindingViewResponse,
} from "../../apps/backend/src/modules/19-oncall/routes/m19-typebox";
// M20 Field Safety — the §4.2 request bodies + list queries the §4.1 handlers `parse(...)` /
// `parseQuery(...)`. Same exported schemas as the validator, so the published contract cannot drift
// from what the boundary actually enforces. Only the 25 routes that take a body or a query appear
// below; the five that carry neither (the by-id reads and `/sos/active`) are path-params only and
// the emitter derives those from the path.
// M20 Field Safety — the §4.1 request bodies/queries the route handlers `parse(...)`/`parseQuery(...)`
// plus the §4.2 response DTOs (pinned to the read/write service views by `Conforms`). All symbols
// M20-aliased. Path is relative to scripts/openapi/enrichments.ts.
import {
  AcknowledgeSosBody as M20AcknowledgeSosBody,
  // request bodies
  // response DTOs
  ActiveSosResponse as M20ActiveSosResponse,
  AmendCheckInBody as M20AmendCheckInBody,
  CancelSosBody as M20CancelSosBody,
  CancelSosResponse as M20CancelSosResponse,
  CheckInListQuery as M20CheckInListQuery,
  ConsentQuery as M20ConsentQuery,
  CreateHighRiskAreaBody as M20CreateHighRiskAreaBody,
  CreateIncidentBody as M20CreateIncidentBody,
  CreateSubscriptionBody as M20CreateSubscriptionBody,
  DashboardQuery as M20DashboardQuery,
  // list queries
  DeleteSubscriptionResponse as M20DeleteSubscriptionResponse,
  GrantConsentBody as M20GrantConsentBody,
  HighRiskAreaListQuery as M20HighRiskAreaListQuery,
  IncidentListQuery as M20IncidentListQuery,
  LocationStreamQuery as M20LocationStreamQuery,
  OshaSignoffBody as M20OshaSignoffBody,
  PatchHighRiskAreaBody as M20PatchHighRiskAreaBody,
  PatchIncidentBody as M20PatchIncidentBody,
  PatchPolicyBody as M20PatchPolicyBody,
  PolicyQuery as M20PolicyQuery,
  RaiseSosBody as M20RaiseSosBody,
  RaiseSosResponse as M20RaiseSosResponse,
  RecordCheckInBody as M20RecordCheckInBody,
  RecordCheckInResponse as M20RecordCheckInResponse,
  ResolveSosBody as M20ResolveSosBody,
  RevokeConsentBody as M20RevokeConsentBody,
  SafetyCheckInResponse as M20SafetyCheckInResponse,
  SafetyConsentResponse as M20SafetyConsentResponse,
  SafetyConsentSurfaceResponse as M20SafetyConsentSurfaceResponse,
  SafetyDashboardResponse as M20SafetyDashboardResponse,
  SafetyHighRiskAreaPageResponse as M20SafetyHighRiskAreaPageResponse,
  SafetyHighRiskAreaResponse as M20SafetyHighRiskAreaResponse,
  SafetyIncidentPageResponse as M20SafetyIncidentPageResponse,
  SafetyIncidentResponse as M20SafetyIncidentResponse,
  SafetyMyDayResponse as M20SafetyMyDayResponse,
  SafetyPolicyEffectiveResponse as M20SafetyPolicyEffectiveResponse,
  SafetySosAlertResponse as M20SafetySosAlertResponse,
  SafetySubscriptionPageResponse as M20SafetySubscriptionPageResponse,
  SafetySubscriptionResponse as M20SafetySubscriptionResponse,
  SosLocationStreamResponse as M20SosLocationStreamResponse,
  SubmitIncidentBody as M20SubmitIncidentBody,
  SubscriptionListQuery as M20SubscriptionListQuery,
  TransitionIncidentBody as M20TransitionIncidentBody,
} from "../../apps/backend/src/modules/20-field-safety/routes/m20-typebox";
// M21 Supplies / DME / Comfort Kits — the §4.2 request bodies + list queries the §4.1 route handlers
// `parse(...)` / `parseQuery(...)`. Same exported schemas, so the contract cannot drift from the validator;
// the M21-T06 web screens call the surface these type. Note the decimal-STRING quantities: §4.2.2's sketch
// types them as numbers, the `numeric` columns win, and the enrichment publishes what the validator
// enforces rather than what the prose proposed.
// M21 Supplies, DME & Comfort Kits — OpenAPI enrichment imports (paste into scripts/openapi/enrichments.ts).
// All request schemas + the §4.2 response DTOs live in the module's TypeBox file; every symbol is M21-aliased.
import {
  AssignRetrieverBody as M21AssignRetrieverBody,
  AssignVendorBody as M21AssignVendorBody,
  CancelRequestBody as M21CancelRequestBody,
  CaptureCaregiverSignatureBody as M21CaptureCaregiverSignatureBody,
  // request bodies (§4.2)
  ComfortKitReturnDetailSchema as M21ComfortKitReturnDetailSchema,
  ComfortKitReturnListResponseSchema as M21ComfortKitReturnListResponseSchema,
  ComfortKitTemplateListResponseSchema as M21ComfortKitTemplateListResponseSchema,
  ComfortKitTemplateViewSchema as M21ComfortKitTemplateViewSchema,
  ConfirmReceivedBody as M21ConfirmReceivedBody,
  CreateDispatchBody as M21CreateDispatchBody,
  CreateReturnBody as M21CreateReturnBody,
  CreateSupplyItemBody as M21CreateSupplyItemBody,
  CreateSupplyRequestBody as M21CreateSupplyRequestBody,
  CreateSupplyRequestResultSchema as M21CreateSupplyRequestResultSchema,
  CreateTemplateBody as M21CreateTemplateBody,
  DeclareUnreturnableBody as M21DeclareUnreturnableBody,
  DeployAtPatientBody as M21DeployAtPatientBody,
  DispatchDetailSchema as M21DispatchDetailSchema,
  DispatchListResponseSchema as M21DispatchListResponseSchema,
  ListDispatchesQuery as M21ListDispatchesQuery,
  ListParStockQuery as M21ListParStockQuery,
  ListReturnsQuery as M21ListReturnsQuery,
  ListRoutingRulesQuery as M21ListRoutingRulesQuery,
  ListSupplyItemsQuery as M21ListSupplyItemsQuery,
  ListSupplyRequestsQuery as M21ListSupplyRequestsQuery,
  ListTemplatesQuery as M21ListTemplatesQuery,
  MarkDeliveredBody as M21MarkDeliveredBody,
  MarkInTransitBody as M21MarkInTransitBody,
  MarkOrderedBody as M21MarkOrderedBody,
  ObserveParStockBody as M21ObserveParStockBody,
  ParStockListResponseSchema as M21ParStockListResponseSchema,
  ParStockViewSchema as M21ParStockViewSchema,
  PerpetualLogViewSchema as M21PerpetualLogViewSchema,
  ReconcileReturnBody as M21ReconcileReturnBody,
  ReconcileReturnResultSchema as M21ReconcileReturnResultSchema,
  RecordVendorInvoiceBody as M21RecordVendorInvoiceBody,
  RetireSupplyItemBody as M21RetireSupplyItemBody,
  ReturnRequestBody as M21ReturnRequestBody,
  SetCoverageDeterminationBody as M21SetCoverageDeterminationBody,
  SupersedeTemplateBody as M21SupersedeTemplateBody,
  SupplyItemListResponseSchema as M21SupplyItemListResponseSchema,
  SupplyItemViewSchema as M21SupplyItemViewSchema,
  SupplyRequestDetailSchema as M21SupplyRequestDetailSchema,
  SupplyRequestListResponseSchema as M21SupplyRequestListResponseSchema,
  UpdateParStockBody as M21UpdateParStockBody,
  UpsertRoutingRuleBody as M21UpsertRoutingRuleBody,
  UpsertTenantSupplyItemBody as M21UpsertTenantSupplyItemBody,
  VendorRoutingRuleListResponseSchema as M21VendorRoutingRuleListResponseSchema,
  VendorRoutingRuleViewSchema as M21VendorRoutingRuleViewSchema,
} from "../../apps/backend/src/modules/21-supplies/routes/m21-typebox";
import {
  CompleteReviewResponseSchema as M22CompleteReviewResponseSchema,
  DocumentListQuerySchema as M22DocumentListQuerySchema,
  DocumentListResponseSchema as M22DocumentListResponseSchema,
  DocumentViewSchema as M22DocumentViewSchema,
  FormTemplateListResponseSchema as M22FormTemplateListResponseSchema,
  IntakeBatchViewSchema as M22IntakeBatchViewSchema,
  IntakeJobListResponseSchema as M22IntakeJobListResponseSchema,
  OpenReviewResponseSchema as M22OpenReviewResponseSchema,
  ReferralIntakeBatchListResponseSchema as M22ReferralIntakeBatchListResponseSchema,
  ReferralIntakeBatchesQuerySchema as M22ReferralIntakeBatchesQuerySchema,
  TemplateListQuerySchema as M22TemplateListQuerySchema,
  VersionListQuerySchema as M22VersionListQuerySchema,
  VersionListResponseSchema as M22VersionListResponseSchema,
} from "../../apps/backend/src/modules/22-documents/routes/documents-typebox";
// M23 Billing — Medicare. The route-level TypeBox query/body schemas the handlers `parse(...)` against
// (the same validators, so the contract cannot drift). REQUIRED import path for the status-matrix
// enrichment detection (`modules/23-billing-medicare/routes`).
import {
  MetricsQuerySchema as BillingMetricsQuerySchema,
  PatientQuerySchema as BillingPatientQuerySchema,
  CancelNoeBodySchema,
  CancelNotrBodySchema,
  CheckEligibilityBodySchema,
  ClaimListQuerySchema,
  ClaimPatchDraftBodySchema,
  CorrectNoticeBodySchema,
  CreateRuleConfigBodySchema,
  HospicePeriodsQuerySchema as M23HospicePeriodsQuerySchema,
  HospicePeriodsResponseSchema as M23HospicePeriodsResponseSchema,
  InDoubtSubmissionListQuerySchema as M23InDoubtSubmissionListQuerySchema,
  InDoubtSubmissionListResponseSchema as M23InDoubtSubmissionListResponseSchema,
  RhcCarryOverSchema as M23RhcCarryOverSchema,
  MacCredentialListQuerySchema,
  NoeListQuerySchema,
  NotrListQuerySchema,
  OverrideValidationResultBodySchema,
  RecordExternalFilingBodySchema,
  RuleConfigListQuerySchema,
  UpdateRuleConfigBodySchema,
  UpsertMacCredentialBodySchema,
  ValidationOverrideListQuerySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/billing-typebox";
import {
  ClaimMdMedicareCloseRouteResponse,
  ClaimMdMedicareEnrollmentBodySchema,
  ClaimMdMedicareIdResponse,
  ClaimMdMedicareRouteBodySchema,
  ClaimMdMedicareRoutingResponseSchema,
  CloseClaimMdMedicareRouteBodySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/claimmd-medicare-routing.routes";
import {
  ResolveStaleAttemptBodySchema,
  ResolvedAttemptSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/clearinghouse-attempt-typebox";
import {
  AssignDdeItemBodySchema,
  CreateDdeItemBodySchema,
  DdeItemDetailViewSchema,
  DdeItemListQuerySchema,
  DdeItemListViewSchema,
  DdeItemViewSchema,
  DdeProviderSyncViewSchema,
  DdeVersionBodySchema,
  RecordDdeAcceptanceBodySchema,
  RecordDdeOutcomeBodySchema,
  RecordDdeSubmissionBodySchema,
  SubmitDdeViaProviderBodySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/dde-queue-typebox";
import {
  EdiProfileListResponseSchema,
  EdiProfileViewSchema,
  UpsertEdiProfileBodySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/edi-profile-typebox";
import {
  MedicareNoticeIssueAssignBody as M23MedicareNoticeIssueAssignBody,
  MedicareNoticeIssueHistoryResponse as M23MedicareNoticeIssueHistoryResponse,
  MedicareNoticeIssueListQuery as M23MedicareNoticeIssueListQuery,
  MedicareNoticeIssueResponse as M23MedicareNoticeIssueResponse,
  MedicareNoticeIssueVersionBody as M23MedicareNoticeIssueVersionBody,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/medicare-notice-issues-typebox";
import {
  MedicareNoticeWorklistQuerySchema as M23MedicareNoticeWorklistQuerySchema,
  MedicareNoticeWorklistResponseSchema as M23MedicareNoticeWorklistResponseSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/medicare-notice-worklist-typebox";
import {
  MedicareProviderRoutingBodySchema,
  MedicareProviderRoutingConfigureResponse,
  MedicareProviderRoutingResponseSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/medicare-provider-routing.routes";
import {
  AddNoeExceptionEvidenceSchema as M23AddNoeExceptionEvidenceSchema,
  CreateNoeExceptionReviewSchema as M23CreateNoeExceptionReviewSchema,
  NoeExceptionListQuerySchema as M23NoeExceptionListQuerySchema,
  NoeExceptionReviewHistoryResponseSchema as M23NoeExceptionReviewHistoryResponseSchema,
  NoeExceptionReviewListResponseSchema as M23NoeExceptionReviewListResponseSchema,
  NoeExceptionReviewViewSchema as M23NoeExceptionReviewViewSchema,
  RecordNoeExceptionDecisionSchema as M23RecordNoeExceptionDecisionSchema,
  RecordNoeExceptionRequestSchema as M23RecordNoeExceptionRequestSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/noe-exception-review-typebox";
import {
  NpiVerificationListSchema,
  NpiVerificationViewSchema,
  VerifyNpiBodySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/npi-verification-typebox";
import {
  LoadWageIndexesBodySchema,
  LoadWageIndexesResultSchema,
  RegisterPlatformRuleBodySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/platform-admin-typebox";
import {
  CreateRateTableBodySchema,
  RateTableEffectiveQuerySchema,
  RateTableEffectiveResponseSchema,
  RateTableGetQuerySchema,
  RateTableListQuerySchema,
  RateTableListResponseSchema,
  RateTableNationalReferenceQuerySchema,
  RateTableNationalReferenceResponseSchema,
  RateTableViewSchema,
  SupersedeRateTableBodySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/rate-table-typebox";
import {
  CreateSequestrationPolicyBodySchema,
  SequestrationPolicyEffectiveQuerySchema,
  SequestrationPolicyGetQuerySchema,
  SequestrationPolicyListQuerySchema,
  SequestrationPolicyListResponseSchema,
  SequestrationPolicyNullableResponseSchema,
  SequestrationPolicyViewSchema,
  SupersedeSequestrationPolicyBodySchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/sequestration-policy-typebox";
import {
  CancelTransferNoticeBodySchema,
  ConfirmPriorBillingBodySchema,
  CorrectTransferDateBodySchema,
  SubmitTransferNoticeBodySchema,
  TransferNoticeListQuerySchema,
  TransferNoticeListResponseSchema,
  TransferNoticeSubmissionResponseSchema,
  TransferNoticeViewSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/transfer-notice-typebox";
import {
  CreateVisitChargeBodySchema,
  SupersedeVisitChargeBodySchema,
  VisitChargeEffectiveQuerySchema,
  VisitChargeEffectiveResponseSchema,
  VisitChargeGetQuerySchema,
  VisitChargeListQuerySchema,
  VisitChargeListResponseSchema,
  VisitChargeViewSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/visit-charge-typebox";
import {
  CreateWageIndexBodySchema,
  SupersedeWageIndexBodySchema,
  WageIndexEffectiveQuerySchema,
  WageIndexEffectiveResponseSchema,
  WageIndexListQuerySchema,
  WageIndexListResponseSchema,
  WageIndexViewSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/routes/wage-index-typebox";
// M24 Billing — Medicaid — the §4.2 request bodies / list queries / response DTOs for the state-Medicaid
// claim, R&B, rule-overlay, eligibility, and trading-partner surfaces (modules/24-billing-medicaid/routes).
import {
  AcknowledgmentListResponse as M24AcknowledgmentListResponse,
  ApplyOverrideBody as M24ApplyOverrideBody,
  ApplyOverrideResponse as M24ApplyOverrideResponse,
  ArDashboardDto as M24ArDashboardDto,
  ArMetricsDto as M24ArMetricsDto,
  AssembleClaimBody as M24AssembleClaimBody,
  AssemblyPreviewBody as M24AssemblyPreviewBody,
  AssemblyPreviewResponse as M24AssemblyPreviewResponse,
  ChcPricingPreparationBody as M24ChcPricingPreparationBody,
  ChcPricingPreparationResponse as M24ChcPricingPreparationResponse,
  ClaimDto as M24ClaimDto,
  ClaimLineListResponse as M24ClaimLineListResponse,
  ClaimListQuery as M24ClaimListQuery,
  ClaimListResponse as M24ClaimListResponse,
  CreateCustomRuleBody as M24CreateCustomRuleBody,
  CreateCustomRuleResponse as M24CreateCustomRuleResponse,
  CreateRbArrangementBody as M24CreateRbArrangementBody,
  EditRbArrangementBody as M24EditRbArrangementBody,
  EditRuleConfigBody as M24EditRuleConfigBody,
  EligibilityCheckListResponse as M24EligibilityCheckListResponse,
  EligibilityListQuery as M24EligibilityListQuery,
  LoadRateScheduleBody as M24LoadRateScheduleBody,
  LoadRateScheduleResponse as M24LoadRateScheduleResponse,
  OverrideRbDayBody as M24OverrideRbDayBody,
  ProviderEntityQuery as M24ProviderEntityQuery,
  RbArrangementDto as M24RbArrangementDto,
  RbArrangementListQuery as M24RbArrangementListQuery,
  RbArrangementListResponse as M24RbArrangementListResponse,
  RbDayListQuery as M24RbDayListQuery,
  RbDayListResponse as M24RbDayListResponse,
  RecordEnrollmentEvidenceBody as M24RecordEnrollmentEvidenceBody,
  RecordPayerReadinessResponse as M24RecordPayerReadinessResponse,
  RecordProgramAssignmentBody as M24RecordProgramAssignmentBody,
  RefreshEligibilityBody as M24RefreshEligibilityBody,
  RefreshEligibilityResponse as M24RefreshEligibilityResponse,
  RegisterPlatformRuleBody as M24RegisterPlatformRuleBody,
  ReplaceClaimBody as M24ReplaceClaimBody,
  RevokeEnrollmentEvidenceBody as M24RevokeEnrollmentEvidenceBody,
  RevokePayerReadinessResponse as M24RevokePayerReadinessResponse,
  RevokeProgramAssignmentBody as M24RevokeProgramAssignmentBody,
  RuleConfigListResponse as M24RuleConfigListResponse,
  SubmissionListResponse as M24SubmissionListResponse,
  SubmitClaimBody as M24SubmitClaimBody,
  TerminateRbArrangementBody as M24TerminateRbArrangementBody,
  TestCredentialResponse as M24TestCredentialResponse,
  TradingPartnerCredentialListResponse as M24TradingPartnerCredentialListResponse,
  UpdateDraftClaimBody as M24UpdateDraftClaimBody,
  UpsertCredentialBody as M24UpsertCredentialBody,
  UpsertCredentialResponse as M24UpsertCredentialResponse,
  ValidateClaimResponse as M24ValidateClaimResponse,
  ValidationOverrideListResponse as M24ValidationOverrideListResponse,
  ValidationRunDto as M24ValidationRunDto,
  ValidationRunListResponse as M24ValidationRunListResponse,
  ValidationWorklistDto as M24ValidationWorklistDto,
  ValidationWorklistQuery as M24ValidationWorklistQuery,
  VerifyEnrollmentEvidenceBody as M24VerifyEnrollmentEvidenceBody,
  VerifyPayerReadinessResponse as M24VerifyPayerReadinessResponse,
  VerifyProgramAssignmentBody as M24VerifyProgramAssignmentBody,
  VoidClaimBody as M24VoidClaimBody,
} from "../../apps/backend/src/modules/24-billing-medicaid/routes/m24-typebox";
import {
  AdrAttachDocumentRequestSchema as M25AdrAttachDocumentRequestSchema,
  AdrChecklistRequestSchema as M25AdrChecklistRequestSchema,
  AdrCreateRequestSchema as M25AdrCreateRequestSchema,
  AdrDetailSchema as M25AdrDetailSchema,
  AdrPageSchema as M25AdrPageSchema,
  AdrSubmitRequestSchema as M25AdrSubmitRequestSchema,
  AdrTransitionRequestSchema as M25AdrTransitionRequestSchema,
  AdrVersionedResultSchema as M25AdrVersionedResultSchema,
  MacRulePageSchema as M25MacRulePageSchema,
  MacRuleRequestSchema as M25MacRuleRequestSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/adr.routes";
import {
  AdrReadinessDispositionRequestSchema as M25AdrReadinessDispositionRequestSchema,
  AdrReadinessDispositionResultSchema as M25AdrReadinessDispositionResultSchema,
  AdrReadinessRequestResultSchema as M25AdrReadinessRequestResultSchema,
  AdrReadinessViewSchema as M25AdrReadinessViewSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/adr-readiness.routes";
import {
  AuditClaimRequestSchema as M25AuditClaimRequestSchema,
  AuditCreateRequestSchema as M25AuditCreateRequestSchema,
  AuditDetailSchema as M25AuditDetailSchema,
  AuditListQuerySchema as M25AuditListQuerySchema,
  AuditMoveRequestSchema as M25AuditMoveRequestSchema,
  AuditPageSchema as M25AuditPageSchema,
  AuditPatchRequestSchema as M25AuditPatchRequestSchema,
  AuditVersionedResultSchema as M25AuditVersionedResultSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/audit-request.routes";
import {
  AuditAttachDocumentRequestSchema as M25AuditAttachDocumentRequestSchema,
  AuditResponseItemsRequestSchema as M25AuditResponseItemsRequestSchema,
  AuditResponseVersionedResultSchema as M25AuditResponseVersionedResultSchema,
  AuditSubmitRequestSchema as M25AuditSubmitRequestSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/audit-response.routes";
import {
  BeneficiaryAppealDocumentRequestSchema as M25BeneficiaryAppealDocumentRequestSchema,
  BeneficiaryAppealIntakeRequestSchema as M25BeneficiaryAppealIntakeRequestSchema,
  BeneficiaryAppealMoveRequestSchema as M25BeneficiaryAppealMoveRequestSchema,
  BeneficiaryAppealPatchRequestSchema as M25BeneficiaryAppealPatchRequestSchema,
  BeneficiaryAppealVersionedSchema as M25BeneficiaryAppealVersionedSchema,
  BeneficiaryAppealViewSchema as M25BeneficiaryAppealViewSchema,
  ClaimBeneficiaryAppealsSchema as M25ClaimBeneficiaryAppealsSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/beneficiary-appeal.routes";
import {
  BillingOperationsInvestigationAssignmentSchema as M25BillingOperationsInvestigationAssignmentSchema,
  BillingOperationsInvestigationDetailSchema as M25BillingOperationsInvestigationDetailSchema,
  BillingOperationsInvestigationListQuerySchema as M25BillingOperationsInvestigationListQuerySchema,
  BillingOperationsInvestigationListSchema as M25BillingOperationsInvestigationListSchema,
  BillingOperationsInvestigationNoteResultSchema as M25BillingOperationsInvestigationNoteResultSchema,
  BillingOperationsInvestigationNoteSchema as M25BillingOperationsInvestigationNoteSchema,
  BillingOperationsInvestigationSchema as M25BillingOperationsInvestigationSchema,
  BillingOperationsInvestigationSourceSchema as M25BillingOperationsInvestigationSourceSchema,
  BillingOperationsInvestigationTransitionSchema as M25BillingOperationsInvestigationTransitionSchema,
  BillingOperationsInvestigatorQuerySchema as M25BillingOperationsInvestigatorQuerySchema,
  BillingOperationsInvestigatorsSchema as M25BillingOperationsInvestigatorsSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/billing-operations-investigations";
import {
  CaseViewSchema as M25CaseViewSchema,
  DenialCaseViewSchema as M25DenialCaseViewSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/case-view.routes";
import {
  ClaimMdEraFinancialReviewDecisionRequestSchema as M25ClaimMdEraFinancialReviewDecisionRequestSchema,
  ClaimMdEraFinancialReviewDecisionResultSchema as M25ClaimMdEraFinancialReviewDecisionResultSchema,
  ClaimMdEraHistoricalCandidatesSchema as M25ClaimMdEraHistoricalCandidatesSchema,
  ClaimMdEraMatchDecisionRequestSchema as M25ClaimMdEraMatchDecisionRequestSchema,
  ClaimMdEraMatchDecisionResultSchema as M25ClaimMdEraMatchDecisionResultSchema,
  ClaimMdEraMatchReviewSchema as M25ClaimMdEraMatchReviewSchema,
  ClaimMdEraPostingActionRequestSchema as M25ClaimMdEraPostingActionRequestSchema,
  ClaimMdEraPostingActionResultSchema as M25ClaimMdEraPostingActionResultSchema,
  ClaimMdEraPostingApprovalResultSchema as M25ClaimMdEraPostingApprovalResultSchema,
  ClaimMdEraPostingHistorySchema as M25ClaimMdEraPostingHistorySchema,
  ClaimMdEraPostingPlanSchema as M25ClaimMdEraPostingPlanSchema,
  ClaimMdEraReviewDetailSchema as M25ClaimMdEraReviewDetailSchema,
  ClaimMdEraReviewPageSchema as M25ClaimMdEraReviewPageSchema,
  ClaimMdEraReviewQuerySchema as M25ClaimMdEraReviewQuerySchema,
} from "../../apps/backend/src/modules/25-remittance/routes/claimmd-era-review.schemas";
import {
  ClaimMdTenantOperationalHealthQuerySchema as M25ClaimMdOperationalHealthQuerySchema,
  ClaimMdTenantOperationalHealthResponseSchema as M25ClaimMdOperationalHealthResponseSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/claimmd-operational-health.schemas";
import {
  LaterTierViewSchema as M25LaterTierViewSchema,
  RecordedDeadlinePageSchema as M25RecordedDeadlinePageSchema,
  RecordedDeadlinePatchSchema as M25RecordedDeadlinePatchSchema,
  RecordedDeadlineRequestSchema as M25RecordedDeadlineRequestSchema,
  RecordedDeadlineResultSchema as M25RecordedDeadlineResultSchema,
  RecordedDeadlineSatisfyRequestSchema as M25RecordedDeadlineSatisfyRequestSchema,
  TierDetailRequestSchema as M25TierDetailRequestSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/later-tier.routes";
// M25 Remittance & Denials — OpenAPI enrichment imports (every symbol M25-aliased).
// Append to scripts/openapi/enrichments.ts's import section.
import {
  // request bodies
  AdjustmentOverrideRequestSchema as M25AdjustmentOverrideRequestSchema,
  // mutation / seam / ad-hoc responses
  AdjustmentOverrideResponseSchema as M25AdjustmentOverrideResponseSchema,
  AppealAttachRequestSchema as M25AppealAttachRequestSchema,
  AppealCreateRequestSchema as M25AppealCreateRequestSchema,
  AppealDecideRequestSchema as M25AppealDecideRequestSchema,
  // detail responses
  AppealDetailSchema as M25AppealDetailSchema,
  AppealOverrideRequestSchema as M25AppealOverrideRequestSchema,
  AppealSubmitLateGoodCauseRequestSchema as M25AppealSubmitLateGoodCauseRequestSchema,
  AppealSubmitRequestSchema as M25AppealSubmitRequestSchema,
  // list/page responses
  AppealSummaryPageSchema as M25AppealSummaryPageSchema,
  AppealWithdrawRequestSchema as M25AppealWithdrawRequestSchema,
  DenialAssignRequestSchema as M25DenialAssignRequestSchema,
  DenialCloseWriteOffRequestSchema as M25DenialCloseWriteOffRequestSchema,
  DenialEscalateRequestSchema as M25DenialEscalateRequestSchema,
  DenialMetricsViewSchema as M25DenialMetricsViewSchema,
  DenialReopenRequestSchema as M25DenialReopenRequestSchema,
  DenialResolveRequestSchema as M25DenialResolveRequestSchema,
  DenialWorklistItemSchema as M25DenialWorklistItemSchema,
  DenialWorklistPageSchema as M25DenialWorklistPageSchema,
  M25ListQuerySchema,
  // list query
  ManualMatchRequestSchema as M25ManualMatchRequestSchema,
  ManualMatchResponseSchema as M25ManualMatchResponseSchema,
  PrLedgerItemsResponseSchema as M25PrLedgerItemsResponseSchema,
  ReceiveAdviceRequestSchema as M25ReceiveAdviceRequestSchema,
  ReceiveAdviceResponseSchema as M25ReceiveAdviceResponseSchema,
  RemittanceAdviceReaderResponseSchema as M25RemittanceAdviceReaderResponseSchema,
  RemittanceAdviceSummaryPageSchema as M25RemittanceAdviceSummaryPageSchema,
  RemittanceAdviceSummarySchema as M25RemittanceAdviceSummarySchema,
  RemittanceLineSummaryPageSchema as M25RemittanceLineSummaryPageSchema,
  RemittanceLineSummarySchema as M25RemittanceLineSummarySchema,
  ReplayQueuedResponseSchema as M25ReplayQueuedResponseSchema,
  TaxonomyMergedViewSchema as M25TaxonomyMergedViewSchema,
  TaxonomyOverlayPatchSchema as M25TaxonomyOverlayPatchSchema,
  VersionedResultSchema as M25VersionedResultSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/m25-typebox";
import {
  MedicaidEraDispositionResultSchema as M25MedicaidEraDispositionResultSchema,
  MedicaidEraDispositionSchema as M25MedicaidEraDispositionSchema,
  MedicaidEraEvaluateResultSchema as M25MedicaidEraEvaluateResultSchema,
  MedicaidEraNoteSchema as M25MedicaidEraNoteSchema,
  MedicaidEraReviewDetailSchema as M25MedicaidEraReviewDetailSchema,
  MedicaidEraReviewHistorySchema as M25MedicaidEraReviewHistorySchema,
  MedicaidEraReviewPageSchema as M25MedicaidEraReviewPageSchema,
  MedicaidEraReviewQuerySchema as M25MedicaidEraReviewQuerySchema,
} from "../../apps/backend/src/modules/25-remittance/routes/medicaid-era-review.schemas";
import {
  MedicalReviewReportQuerySchema as M25MedicalReviewReportQuerySchema,
  MedicalReviewReportSchema as M25MedicalReviewReportSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/medical-review-report.routes";
import {
  PayerAppealCaseViewSchema as M25PayerAppealCaseViewSchema,
  PayerAppealDenialViewSchema as M25PayerAppealDenialViewSchema,
  PayerAppealMoveRequestSchema as M25PayerAppealMoveRequestSchema,
  PayerAppealNoticeRequestSchema as M25PayerAppealNoticeRequestSchema,
  PayerAppealOpenRequestSchema as M25PayerAppealOpenRequestSchema,
  PayerAppealOpenedSchema as M25PayerAppealOpenedSchema,
  PayerAppealVersionedSchema as M25PayerAppealVersionedSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/payer-appeal.routes";
import {
  PayerAppealPathListQuerySchema as M25PayerAppealPathListQuerySchema,
  PayerAppealPathPageSchema as M25PayerAppealPathPageSchema,
  PayerAppealPathRequestSchema as M25PayerAppealPathRequestSchema,
  PayerAppealVersionedResultSchema as M25PayerAppealPathVersionedResultSchema,
  PayerAppealPathViewSchema as M25PayerAppealPathViewSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/payer-appeal-path.routes";
import {
  DenialPlaybookViewSchema as M25DenialPlaybookViewSchema,
  PlaybookContentRequestSchema as M25PlaybookContentRequestSchema,
  PlaybookCreateRequestSchema as M25PlaybookCreateRequestSchema,
  PlaybookCreatedSchema as M25PlaybookCreatedSchema,
  PlaybookDetailSchema as M25PlaybookDetailSchema,
  PlaybookDraftCreatedSchema as M25PlaybookDraftCreatedSchema,
  PlaybookListSchema as M25PlaybookListSchema,
  PlaybookPublishResultSchema as M25PlaybookPublishResultSchema,
  PlaybookStepRequestSchema as M25PlaybookStepRequestSchema,
  PlaybookStepResultSchema as M25PlaybookStepResultSchema,
  PlaybookVersionResultSchema as M25PlaybookVersionResultSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/playbook.routes";
import {
  CitedEvidenceRequestSchema as M25CitedEvidenceRequestSchema,
  EscalationConfirmRequestSchema as M25EscalationConfirmRequestSchema,
  EscalationRequestSchema as M25EscalationRequestSchema,
  QicClockRequestSchema as M25QicClockRequestSchema,
  QicEscalationConfirmedSchema as M25QicEscalationConfirmedSchema,
  QicVersionedResultSchema as M25QicVersionedResultSchema,
  QicViewSchema as M25QicViewSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/qic.routes";
import {
  DenialRouteSchema as M25DenialRouteSchema,
  MacReasonCodeRequestSchema as M25MacReasonCodeRequestSchema,
  ReopeningCreateRequestSchema as M25ReopeningCreateRequestSchema,
  ReopeningDecideRequestSchema as M25ReopeningDecideRequestSchema,
  ReopeningDetailSchema as M25ReopeningDetailSchema,
  ReopeningDueRequestSchema as M25ReopeningDueRequestSchema,
  ReopeningListQuerySchema as M25ReopeningListQuerySchema,
  ReopeningPageSchema as M25ReopeningPageSchema,
  ReopeningSubmitRequestSchema as M25ReopeningSubmitRequestSchema,
  ReopeningVersionedResultSchema as M25ReopeningVersionedResultSchema,
  RouteRulePageSchema as M25RouteRulePageSchema,
  RouteRuleRequestSchema as M25RouteRuleRequestSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/reopening.routes";
import {
  AppointmentActivatedSchema as M25AppointmentActivatedSchema,
  AppointmentDocumentRequestSchema as M25AppointmentDocumentRequestSchema,
  AppointmentDraftRequestSchema as M25AppointmentDraftRequestSchema,
  AppointmentElementsRequestSchema as M25AppointmentElementsRequestSchema,
  AppointmentPatchRequestSchema as M25AppointmentPatchRequestSchema,
  AppointmentRevokeRequestSchema as M25AppointmentRevokeRequestSchema,
  AppointmentViewSchema as M25AppointmentViewSchema,
  ClaimAppointmentsSchema as M25ClaimAppointmentsSchema,
  RepresentativeFormVersionPageSchema as M25RepresentativeFormVersionPageSchema,
  RepresentativeFormVersionRequestSchema as M25RepresentativeFormVersionRequestSchema,
  RepresentativeVersionedResultSchema as M25RepresentativeVersionedResultSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/representative.routes";
import {
  RevenueCycleSummaryQuerySchema as M25RevenueCycleSummaryQuerySchema,
  RevenueCycleSummaryResponseSchema as M25RevenueCycleSummaryResponseSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/revenue-cycle-reporting.schemas";
import {
  SubmissionCancelRequestSchema as M25SubmissionCancelRequestSchema,
  SubmissionReceiptRequestSchema as M25SubmissionReceiptRequestSchema,
  SubmissionReceiptResultSchema as M25SubmissionReceiptResultSchema,
  SubmissionVersionedResultSchema as M25SubmissionVersionedResultSchema,
  SubmissionViewSchema as M25SubmissionViewSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/submission.routes";
import {
  TpeClaimRequestSchema as M25TpeClaimRequestSchema,
  TpeEducationRequestSchema as M25TpeEducationRequestSchema,
  TpeOutcomeRequestSchema as M25TpeOutcomeRequestSchema,
  TpeProgramCreateRequestSchema as M25TpeProgramCreateRequestSchema,
  TpeProgramDetailSchema as M25TpeProgramDetailSchema,
  TpeProgramListQuerySchema as M25TpeProgramListQuerySchema,
  TpeProgramPageSchema as M25TpeProgramPageSchema,
  TpeResultsRequestSchema as M25TpeResultsRequestSchema,
  TpeRoundCreateRequestSchema as M25TpeRoundCreateRequestSchema,
  TpeRoundCreatedSchema as M25TpeRoundCreatedSchema,
  TpeRulePageSchema as M25TpeRulePageSchema,
  TpeRuleRequestSchema as M25TpeRuleRequestSchema,
  TpeVersionedResultSchema as M25TpeVersionedResultSchema,
} from "../../apps/backend/src/modules/25-remittance/routes/tpe.routes";
// M26 Cap Management — §4.2 request/response schemas. Bodies are the @chartwarden/cap-management contracts;
// responses mirror the read/write-service VIEW interfaces (the shapes the handlers actually return),
// pinned by Conforms in m26-typebox.ts. Every symbol is M26-aliased.
import {
  // response DTOs (service views)
  CapAccrualLinePageResponse as M26AccrualLinePageResponse,
  AccrualLinesQuery as M26AccrualLinesQuery,
  // request bodies
  AcknowledgeEventRequest as M26AcknowledgeEventRequest,
  AmendConstantRequest as M26AmendConstantRequest,
  CapDashboardViewDto as M26DashboardViewDto,
  FinalizeSettlementRequest as M26FinalizeSettlementRequest,
  CapInpatientAccrualViewDto as M26InpatientAccrualViewDto,
  LockMethodologyRequest as M26LockMethodologyRequest,
  OpenCapPeriodRequest as M26OpenCapPeriodRequest,
  CapPatientAccrualViewDto as M26PatientAccrualViewDto,
  CapPeriodViewDto as M26PeriodViewDto,
  CapPeriodViewListResponse as M26PeriodViewListResponse,
  CapPlatformConstantViewListResponse as M26PlatformConstantViewListResponse,
  CapProjectionViewDto as M26ProjectionViewDto,
  CapProjectionViewListResponse as M26ProjectionViewListResponse,
  CapPsrImportQueuedResponse as M26PsrImportQueuedResponse,
  PsrImportRequest as M26PsrImportRequest,
  CapPsrImportViewDto as M26PsrImportViewDto,
  CapPsrVarianceViewListResponse as M26PsrVarianceViewListResponse,
  CapPublishConstantAckResponse as M26PublishConstantAckResponse,
  PublishConstantRequest as M26PublishConstantRequest,
  ReopenCapPeriodRequest as M26ReopenCapPeriodRequest,
  ResolveVarianceRequest as M26ResolveVarianceRequest,
  CapSettlementViewDto as M26SettlementViewDto,
  CapThresholdEventViewListResponse as M26ThresholdEventViewListResponse,
} from "../../apps/backend/src/modules/26-cap/routes/m26-typebox";
// M27 Cost Report (Form CMS-1984-14; §4.1) — request bodies/queries + §4.2 response DTOs.
// Paste into scripts/openapi/enrichments.ts (replaces/extends the existing partial M27 import block).
import {
  AddBadDebtBodySchema as M27AddBadDebtBodySchema,
  AllocationAcceptedResponseSchema as M27AllocationAcceptedResponseSchema,
  ApplyMappingBodySchema as M27ApplyMappingBodySchema,
  ApproveForSubmitBodySchema as M27ApproveForSubmitBodySchema,
  BadDebtRecordListResponseSchema as M27BadDebtRecordListResponseSchema,
  BadDebtRecordResponseSchema as M27BadDebtRecordResponseSchema,
  ComplianceWindowOrNullResponseSchema as M27ComplianceWindowOrNullResponseSchema,
  ComplianceWindowResponseSchema as M27ComplianceWindowResponseSchema,
  CostCenterMappingListResponseSchema as M27CostCenterMappingListResponseSchema,
  CostReportDetailResponseSchema as M27CostReportDetailResponseSchema,
  CostReportListQuerySchema as M27CostReportListQuerySchema,
  CostReportPageResponseSchema as M27CostReportPageResponseSchema,
  CreateCostReportBodySchema as M27CreateCostReportBodySchema,
  CreateValidationRuleBodySchema as M27CreateValidationRuleBodySchema,
  DeadlineExtensionBodySchema as M27DeadlineExtensionBodySchema,
  EcrSubmissionListResponseSchema as M27EcrSubmissionListResponseSchema,
  EcrSubmissionResponseSchema as M27EcrSubmissionResponseSchema,
  ImportJobAcceptedResponseSchema as M27ImportJobAcceptedResponseSchema,
  ManualTrialBalanceBodySchema as M27ManualTrialBalanceBodySchema,
  ManualWageDataBodySchema as M27ManualWageDataBodySchema,
  MappingPreviewResponseSchema as M27MappingPreviewResponseSchema,
  OverrideValidationResultBodySchema as M27OverrideValidationResultBodySchema,
  PatchCostReportBodySchema as M27PatchCostReportBodySchema,
  PreviewMappingBodySchema as M27PreviewMappingBodySchema,
  PutWorksheetBodySchema as M27PutWorksheetBodySchema,
  RecordAcknowledgmentBodySchema as M27RecordAcknowledgmentBodySchema,
  RefreshInputsAcceptedResponseSchema as M27RefreshInputsAcceptedResponseSchema,
  ReopenBodySchema as M27ReopenBodySchema,
  ResetMappingBodySchema as M27ResetMappingBodySchema,
  SnapshotDetailResponseSchema as M27SnapshotDetailResponseSchema,
  SnapshotSummaryListResponseSchema as M27SnapshotSummaryListResponseSchema,
  StatisticDataOrNullResponseSchema as M27StatisticDataOrNullResponseSchema,
  StatisticsRefreshAcceptedResponseSchema as M27StatisticsRefreshAcceptedResponseSchema,
  SubmitBodySchema as M27SubmitBodySchema,
  SubmitPastDeadlineBodySchema as M27SubmitPastDeadlineBodySchema,
  TrialBalanceImportListResponseSchema as M27TrialBalanceImportListResponseSchema,
  TrialBalanceImportResponseSchema as M27TrialBalanceImportResponseSchema,
  UpdateBadDebtBodySchema as M27UpdateBadDebtBodySchema,
  UpdateValidationRuleBodySchema as M27UpdateValidationRuleBodySchema,
  ValidationJobAcceptedResponseSchema as M27ValidationJobAcceptedResponseSchema,
  ValidationOverrideResponseSchema as M27ValidationOverrideResponseSchema,
  ValidationRuleListResponseSchema as M27ValidationRuleListResponseSchema,
  ValidationRuleResponseSchema as M27ValidationRuleResponseSchema,
  ValidationRunDetailResponseSchema as M27ValidationRunDetailResponseSchema,
  ValidationRunSummaryListResponseSchema as M27ValidationRunSummaryListResponseSchema,
  WageDataImportListResponseSchema as M27WageDataImportListResponseSchema,
  WageDataImportResponseSchema as M27WageDataImportResponseSchema,
  WorksheetResponseSchema as M27WorksheetResponseSchema,
} from "../../apps/backend/src/modules/27-cost-report/routes/cost-report-typebox";
// M28 FHIR Gateway — the §4.2 request bodies + list queries the §4.1 route handlers validate against.
import {
  AcceptProposalBody as M28AcceptProposalBody,
  ApproveClientBody as M28ApproveClientBody,
  BulkExportListQuery as M28BulkExportListQuery,
  ClientListQuery as M28ClientListQuery,
  CreateClientBody as M28CreateClientBody,
  ExportQuery as M28ExportQuery,
  InboundListQuery as M28InboundListQuery,
  InitiateBulkExportBody as M28InitiateBulkExportBody,
  PutConfigBody as M28PutConfigBody,
  RejectProposalBody as M28RejectProposalBody,
  ResourceSearchQuery as M28ResourceSearchQuery,
  RevokeClientBody as M28RevokeClientBody,
  SuspendClientBody as M28SuspendClientBody,
  TokenFormBody as M28TokenFormBody,
  ValidateCodeBody as M28ValidateCodeBody,
} from "../../apps/backend/src/modules/28-fhir/routes/m28-typebox";
// M29 External Interfaces — the §4.1 operator + §4.2 clinician request bodies + list queries the route
// handlers `parse(...)` / `parseQuery(...)`. Same exported schemas, so the contract cannot drift from the
// validator. NOTE the feed-type vocabulary: the §4.3 sketch used `hl7v2_inbound_adt` …; the T02 pgEnum
// (`adt_inbound` | `lab_inbound` | `orm_outbound`) wins, and the enrichment publishes what the validator
// enforces rather than the prose.
import {
  AcceptProposalBody as M29AcceptProposalBody,
  AttachPatientBody as M29AttachPatientBody,
  CreateFeedBody as M29CreateFeedBody,
  DeferProposalBody as M29DeferProposalBody,
  DiscardObservationBody as M29DiscardObservationBody,
  FeedListQuery as M29FeedListQuery,
  InboundMessageListQuery as M29InboundMessageListQuery,
  MintCredentialBody as M29MintCredentialBody,
  NppesSyncRunListQuery as M29NppesSyncRunListQuery,
  NppesSyncTriggerBody as M29NppesSyncTriggerBody,
  ObservationListQuery as M29ObservationListQuery,
  OutboundMessageListQuery as M29OutboundMessageListQuery,
  ProposalListQuery as M29ProposalListQuery,
  RejectProposalBody as M29RejectProposalBody,
  RevokeFeedBody as M29RevokeFeedBody,
  SuspendFeedBody as M29SuspendFeedBody,
  UpdateFeedBody as M29UpdateFeedBody,
} from "../../apps/backend/src/modules/29-external-interfaces/routes/m29-typebox";
import {
  AbuseAllegationListQuerySchema,
  AddInvestigationNoteBodySchema,
  AddQapiPipBodySchema,
  AddSraFindingBodySchema,
  AdoptQapiProgramBodySchema,
  BindCahpsVendorBodySchema,
  CahpsDecedentListQuerySchema,
  CahpsDecedentListResponseSchema,
  CahpsExportJobResponseSchema,
  CahpsResultListQuerySchema,
  CahpsResultListResponseSchema,
  CahpsVendorResponseSchema,
  CharterQapiProjectBodySchema,
  CloseQapiPipBodySchema,
  CloseSraCycleBodySchema,
  CompleteMortalityReviewBodySchema,
  CopCitationListQuerySchema,
  CopCitationListResponseSchema,
  CreateCahpsExportBodySchema,
  CreateIncidentBodySchema,
  CreateQapiIndicatorBodySchema,
  EnqueueRecomputeBodySchema,
  ExcludeCahpsDecedentBodySchema,
  IncidentDetailResponseSchema,
  IncidentListQuerySchema,
  IncidentListResponseSchema,
  InfectionEventListQuerySchema,
  InfectionEventListResponseSchema,
  InfectionOutbreakListQuerySchema,
  InfectionOutbreakListResponseSchema,
  IngestCahpsResultsBodySchema,
  MeasureListQuerySchema,
  MeasureListResponseSchema,
  MeasureValueSeriesResponseSchema,
  MeasureValueSnapshotResponseSchema,
  MeasureValuesQuerySchema,
  MortalityListQuerySchema,
  MortalityListResponseSchema,
  MortalityReviewDetailResponseSchema,
  OpenInvestigationBodySchema,
  OpenSraCycleBodySchema,
  PlanSraRemediationBodySchema,
  QapiGovernanceListQuerySchema,
  QapiGovernanceListResponseSchema,
  QapiIndicatorListQuerySchema,
  QapiIndicatorListResponseSchema,
  QapiPipListQuerySchema,
  QapiPipListResponseSchema,
  QapiProgramListQuerySchema,
  QapiProgramListResponseSchema,
  QapiProjectListQuerySchema,
  QapiProjectListResponseSchema,
  RecomputeQueueResponseSchema,
  RecordInfectionEventBodySchema,
  RecordQapiGovernanceBodySchema,
  ReopenIncidentBodySchema,
  ResolveIncidentBodySchema,
  ReviewCopCitationBodySchema,
  RiskRegisterListQuerySchema,
  RiskRegisterListResponseSchema,
  SraCycleDetailResponseSchema,
  SraCycleListQuerySchema,
  SraCycleListResponseSchema,
  TriageIncidentBodySchema,
  UpdateCopCitationBodySchema,
  UpdateIncidentBodySchema,
  UpdateInfectionOutbreakBodySchema,
  UpdateMortalityReviewBodySchema,
  UpdateQapiGovernanceBodySchema,
  UpdateQapiIndicatorBodySchema,
  UpdateQapiProjectBodySchema,
  UpdateSraFindingBodySchema,
  UpdateSraRemediationBodySchema,
} from "../../apps/backend/src/modules/30-quality/routes/quality-typebox";
// M32 AI Platform — the §4.1 request bodies + list queries the route handlers `parse(...)` /
// `parseQuery(...)`. Same exported schemas, so the contract cannot drift from the validator. Note the
// CLOSED string-literal unions: every wire enum mirrors a `@chartwarden/db` pgEnum, because a wire enum
// published as `Type.String()` is a silent lie (the M30 lesson) — and note what has no schema at all,
// which is every prompt / response / chart-context payload (§4.1 keeps `aiSdk.invoke` off REST).
import {
  ActivateKillSwitchBody as M32ActivateKillSwitchBody,
  ActivatePromptTemplateBody as M32ActivatePromptTemplateBody,
  CapabilityListQuery as M32CapabilityListQuery,
  DeactivateKillSwitchBody as M32DeactivateKillSwitchBody,
  DriftQuery as M32DriftQuery,
  EvaluationRunQuery as M32EvaluationRunQuery,
  FileHallucinationReportBody as M32FileHallucinationReportBody,
  HallucinationQueueQuery as M32HallucinationQueueQuery,
  InvocationSearchQuery as M32InvocationSearchQuery,
  PublishCalibrationBody as M32PublishCalibrationBody,
  QueueEvaluationRunBody as M32QueueEvaluationRunBody,
  RecordClinicianOptOutBody as M32RecordClinicianOptOutBody,
  RecordTenantOptInBody as M32RecordTenantOptInBody,
  RegisterCapabilityBody as M32RegisterCapabilityBody,
  RevokeTenantOptInBody as M32RevokeTenantOptInBody,
  SetRoutingOverrideBody as M32SetRoutingOverrideBody,
  TokenForecastQuery as M32TokenForecastQuery,
  TokenLedgerQuery as M32TokenLedgerQuery,
  TransitionCapabilityBody as M32TransitionCapabilityBody,
  TriageHallucinationReportBody as M32TriageHallucinationReportBody,
} from "../../apps/backend/src/modules/32-ai-platform/routes/m32-typebox";
/**
 * ChartWarden — OpenAPI enrichment registry (F0-T01, ADR-0032)
 * --------------------------------------------------------
 * Layers request/response schema detail onto the auto-discovered routes
 * (scan-routes.ts). Keyed by `METHOD /path` (exactly as written in source).
 *
 * Routes are discovered automatically, so COVERAGE never depends on this file —
 * an unlisted route still appears in the contract (params auto-derived from the
 * path). This registry only ADDS the request body / typed response, reusing the
 * SAME exported TypeBox schemas the route handlers validate against, so the
 * contract cannot drift from the validator.
 *
 * As of F0-T01 only the M5 Patient routes are enriched (proves the schema-embed
 * path end-to-end). Wiring the remaining modules' bodies/responses is the
 * deferred backend follow-up in docs/plans/FRONTEND_INTEGRATION_PLAN.md.
 */
import {
  ResponseAnalyticsQuerySchema as M36ResponseAnalyticsQuerySchema,
  ResponseAnalyticsResponseSchema as M36ResponseAnalyticsResponseSchema,
} from "../../apps/backend/src/modules/33-reporting/routes/messaging-response-analytics-typebox";
import {
  DeathNotificationListResponseSchema as M36DeathNotificationListResponseSchema,
  DeathNotificationResponseSchema as M36DeathNotificationResponseSchema,
  FuneralHomeSendResponseSchema as M36FuneralHomeSendResponseSchema,
  SendFuneralHomeBodySchema as M36SendFuneralHomeBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/death-notification-typebox";
import {
  PresenceHeartbeatBodySchema as M36PresenceHeartbeatBodySchema,
  PresenceResponseSchema as M36PresenceResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/presence-typebox";
import { SearchQuerySchema as TerminologySearchQuerySchema } from "../../apps/backend/src/modules/38-terminology/routes/terminology-typebox";
import {
  GriefResourceBodySchema as M40GriefResourceBody,
  GriefResourceListQuery as M40GriefResourceListQuery,
  GriefResourcePatchSchema as M40GriefResourcePatch,
} from "../../apps/backend/src/modules/40-mdm/grief-resources";
import {
  PsapJurisdictionBodySchema as M40PsapJurisdictionBody,
  PsapJurisdictionListQuery as M40PsapJurisdictionListQuery,
  PsapJurisdictionPatchSchema as M40PsapJurisdictionPatch,
} from "../../apps/backend/src/modules/40-mdm/psap-jurisdictions";
import { SearchQuerySchema as MdmSearchQuerySchema } from "../../apps/backend/src/modules/40-mdm/routes/mdm-typebox";
// M41 Billing - Commercial (#722): the claim / authorization route contracts.
import {
  AckQuarantineAbandonForeignBodySchema as M41AckAbandonForeignBodySchema,
  AckQuarantineAbandonForeignResponseSchema as M41AckAbandonForeignResponseSchema,
  AckQuarantineListQuerySchema as M41AckQuarantineListQuerySchema,
  AckQuarantineListResponseSchema as M41AckQuarantineListResponseSchema,
  AckQuarantineReplayBodySchema as M41AckReplayBodySchema,
  AckQuarantineReplayResponseSchema as M41AckReplayResponseSchema,
  AckQuarantineResolveBodySchema as M41AckResolveBodySchema,
  AckQuarantineResolveParamsSchema as M41AckResolveParamsSchema,
  AckQuarantineResolveResponseSchema as M41AckResolveResponseSchema,
  AssembleCommercialClaimBodySchema as M41AssembleBodySchema,
  AssembleCommercialClaimResponseSchema as M41AssembleResponseSchema,
  AuthorizationListQuerySchema as M41AuthorizationListQuerySchema,
  AuthorizationListResponseSchema as M41AuthorizationListResponseSchema,
  AuthorizationViewSchema as M41AuthorizationViewSchema,
  ClaimListQuerySchema as M41ClaimListQuerySchema,
  ClaimListResponseSchema as M41ClaimListResponseSchema,
  CommercialClaimStatusRequestBodySchema as M41ClaimStatusBodySchema,
  CommercialClaimStatusCapabilityResponseSchema as M41ClaimStatusCapabilitySchema,
  CommercialClaimStatusParamsSchema as M41ClaimStatusParamsSchema,
  CommercialClaimStatusResponseSchema as M41ClaimStatusResponseSchema,
  CommercialClaimViewSchema as M41ClaimViewSchema,
  InDoubtSubmissionListQuerySchema as M41InDoubtSubmissionListQuerySchema,
  InDoubtSubmissionListResponseSchema as M41InDoubtSubmissionListResponseSchema,
  OverrideBodySchema as M41OverrideBodySchema,
  OverrideResponseSchema as M41OverrideResponseSchema,
  PayerPlanListResponseSchema as M41PayerPlanListResponseSchema,
  CommercialPaymentReconciliationResponseSchema as M41PaymentReconciliationResponseSchema,
  PlanListQuerySchema as M41PlanListQuerySchema,
  ReadyResponseSchema as M41ReadyResponseSchema,
  ReconcileBodySchema as M41ReconcileBodySchema,
  RecordAuthorizationBodySchema as M41RecordAuthorizationBodySchema,
  RejectedCorrectionBodySchema as M41RejectedCorrectionBodySchema,
  RejectedCorrectionResponseSchema as M41RejectedCorrectionResponseSchema,
  SendGateViewSchema as M41SendGateViewSchema,
  SetAuthorizationStatusBodySchema as M41SetAuthorizationStatusBodySchema,
  SubmissionViewSchema as M41SubmissionViewSchema,
  TimelineViewSchema as M41TimelineViewSchema,
  ValidationRunViewSchema as M41ValidationRunViewSchema,
  VoidResponseSchema as M41VoidResponseSchema,
} from "../../apps/backend/src/modules/41-billing-commercial/routes/commercial-typebox";

// M33 Reporting & Dashboards — OpenAPI enrichment imports (paste into scripts/openapi/enrichments.ts).
// NOTE: existing M33 imports already pull DashboardListQuerySchema/MvListQuerySchema (reporting-typebox)
// and DrilldownEmitRequest/ScheduleListQuery (write-typebox). Extend those two import blocks with the
// symbols below (kept M33-aliased here; the file's existing imports are un-aliased, so on paste either
// alias-import a fresh block or merge names, avoiding duplicate identifiers).

// ── from reporting-typebox.ts (READ + admin + metric-seam responses; request queries) ──────────────
import {
  BaseListQuerySchema as M33BaseListQuerySchema,
  DashboardDetailViewSchema as M33DashboardDetailViewSchema,
  DashboardListQuerySchema as M33DashboardListQuerySchema,
  DashboardListResponseSchema as M33DashboardListResponseSchema,
  DrilldownAuditListQuerySchema as M33DrilldownAuditListQuerySchema,
  DrilldownAuditListResponseSchema as M33DrilldownAuditListResponseSchema,
  MetricListQuerySchema as M33MetricListQuerySchema,
  MetricSeamQuerySchema as M33MetricSeamQuerySchema,
  MetricSeamViewSchema as M33MetricSeamViewSchema,
  MvCommandAcceptedSchema as M33MvCommandAcceptedSchema,
  MvListQuerySchema as M33MvListQuerySchema,
  MvMetadataListResponseSchema as M33MvMetadataListResponseSchema,
  ReplicaLagViewSchema as M33ReplicaLagViewSchema,
  ReportBaseDetailViewSchema as M33ReportBaseDetailViewSchema,
  ReportBaseListResponseSchema as M33ReportBaseListResponseSchema,
  ReportMetricListResponseSchema as M33ReportMetricListResponseSchema,
  TileFreshnessViewSchema as M33TileFreshnessViewSchema,
  TileReadQuery as M33TileReadQuery,
  TileReadResponse as M33TileReadResponse,
} from "../../apps/backend/src/modules/33-reporting/routes/reporting-typebox";

// ── from write-typebox.ts (MUTATING + export/drilldown request bodies + response DTOs) ─────────────
import {
  CreateDefinitionRequest as M33CreateDefinitionRequest,
  CreateVersionRequest as M33CreateVersionRequest,
  CreateViewRequest as M33CreateViewRequest,
  DefinitionListQuery as M33DefinitionListQuery,
  DefinitionListResponseSchema as M33DefinitionListResponseSchema,
  DefinitionVersionListResponseSchema as M33DefinitionVersionListResponseSchema,
  DefinitionVersionViewSchema as M33DefinitionVersionViewSchema,
  DefinitionViewSchema as M33DefinitionViewSchema,
  DeleteAllRunsResponseSchema as M33DeleteAllRunsResponseSchema,
  DrilldownBulkExportRequest as M33DrilldownBulkExportRequest,
  DrilldownEmitRequest as M33DrilldownEmitRequest,
  DrilldownEmitResponseSchema as M33DrilldownEmitResponseSchema,
  ExportAcceptedResponseSchema as M33ExportAcceptedResponseSchema,
  ExportRequest as M33ExportRequest,
  PublishVersionResponseSchema as M33PublishVersionResponseSchema,
  ScheduleListQuery as M33ScheduleListQuery,
  ScheduleListResponseSchema as M33ScheduleListResponseSchema,
  ScheduleRunListQuery as M33ScheduleRunListQuery,
  ScheduleRunListResponseSchema as M33ScheduleRunListResponseSchema,
  ScheduleRunViewSchema as M33ScheduleRunViewSchema,
  ScheduleViewSchema as M33ScheduleViewSchema,
  ScheduledReportCreate as M33ScheduledReportCreate,
  ShareViewRequest as M33ShareViewRequest,
  ShareViewResponseSchema as M33ShareViewResponseSchema,
  UpdateScheduleRequest as M33UpdateScheduleRequest,
  UpdateViewRequest as M33UpdateViewRequest,
  ViewListQuery as M33ViewListQuery,
  ViewListResponseSchema as M33ViewListResponseSchema,
  ViewViewSchema as M33ViewViewSchema,
} from "../../apps/backend/src/modules/33-reporting/routes/write-typebox";

// M34 SaaS Tenant Platform — OpenAPI enrichment imports (deficit → 0; all 48 routes across
// routes/platform/*, routes/tenant/*, routes/public/*). Every symbol is M34-aliased to avoid
// colliding with the pre-existing partial M34 import block (which this block supersedes — later
// Object.assign wins). Response DTOs mirror the service views and are Conforms-pinned in the
// respective *-typebox.ts files.

import {
  BootstrapCarePlanSchema as M7BootstrapCarePlanSchema,
  CarePlanForPatientResponseSchema as M7CarePlanForPatientResponseSchema,
  CarePlanProposedChangesResponseSchema as M7CarePlanProposedChangesResponseSchema,
  CarePlanReadinessResponseSchema as M7CarePlanReadinessResponseSchema,
  CarePlanReviewStatusResponseSchema as M7CarePlanReviewStatusResponseSchema,
  CarePlanSummaryResponseSchema as M7CarePlanSummaryResponseSchema,
  CarePlanVersionPageResponseSchema as M7CarePlanVersionPageResponseSchema,
  CarePlanVersionResponseSchema as M7CarePlanVersionResponseSchema,
  CreateGoalSchema as M7CreateGoalSchema,
  CreateInterventionSchema as M7CreateInterventionSchema,
  CreateProblemSchema as M7CreateProblemSchema,
  CreateVersionSchema as M7CreateVersionSchema,
  DiscontinueInterventionSchema as M7DiscontinueInterventionSchema,
  FinalizeVersionSchema as M7FinalizeVersionSchema,
  OverdueStatusResponseSchema as M7OverdueStatusResponseSchema,
  PatchGoalSchema as M7PatchGoalSchema,
  PatchInterventionSchema as M7PatchInterventionSchema,
  PatchProblemSchema as M7PatchProblemSchema,
  RelevantElementsQuerySchema as M7RelevantElementsQuerySchema,
  RelevantElementsResponseSchema as M7RelevantElementsResponseSchema,
  ResolveProblemSchema as M7ResolveProblemSchema,
  ReturnToDraftSchema as M7ReturnToDraftSchema,
  SignVersionSchema as M7SignVersionSchema,
} from "../../apps/backend/src/modules/07-care-plan/routes/care-plan-typebox";
// WF09 — plan changes a visit proposes (M7): record, replace, withdraw, list, accept, dismiss.
import {
  AcceptChangeProposalResponseSchema as M7AcceptChangeProposalResponseSchema,
  CarePlanChangeProposalListResponseSchema as M7CarePlanChangeProposalListResponseSchema,
  CarePlanChangeProposalViewSchema as M7CarePlanChangeProposalViewSchema,
  ChangeProposalPatientListQuerySchema as M7ChangeProposalPatientListQuerySchema,
  ChangeProposalPlanListQuerySchema as M7ChangeProposalPlanListQuerySchema,
  CreateChangeProposalSchema as M7CreateChangeProposalSchema,
  DismissChangeProposalResponseSchema as M7DismissChangeProposalResponseSchema,
  DismissChangeProposalSchema as M7DismissChangeProposalSchema,
  ReplaceChangeProposalSchema as M7ReplaceChangeProposalSchema,
  WithdrawChangeProposalResponseSchema as M7WithdrawChangeProposalResponseSchema,
} from "../../apps/backend/src/modules/07-care-plan/routes/change-proposal-typebox";
// F-238 dx-writeback — the DocLens problem-proposal accept / dismiss surface.
import {
  AcceptProblemProposalResponseSchema as M7AcceptProblemProposalResponseSchema,
  AcceptProblemProposalSchema as M7AcceptProblemProposalSchema,
  DismissProblemProposalResponseSchema as M7DismissProblemProposalResponseSchema,
  DismissProblemProposalSchema as M7DismissProblemProposalSchema,
  ProblemProposalListQuerySchema as M7ProblemProposalListQuerySchema,
  ProblemProposalListResponseSchema as M7ProblemProposalListResponseSchema,
} from "../../apps/backend/src/modules/07-care-plan/routes/problem-proposal-typebox";
// WF09 — per-visit ADL, nutrition and weight history (M8).
import {
  FindingsAdlInputSchema as M8FindingsAdlInputSchema,
  FindingsAdlResponseSchema as M8FindingsAdlResponseSchema,
  FindingsAdlViewSchema as M8FindingsAdlViewSchema,
  FindingsNutritionInputSchema as M8FindingsNutritionInputSchema,
  FindingsNutritionResponseSchema as M8FindingsNutritionResponseSchema,
  FindingsNutritionViewSchema as M8FindingsNutritionViewSchema,
  FindingsWeightHistoryResponseSchema as M8FindingsWeightHistoryResponseSchema,
} from "../../apps/backend/src/modules/08-encounters/findings/findings-typebox";
// ADR-0113 visit-note closure clock (M8).
import {
  ClosureOverrideResponseSchema as M8ClosureOverrideResponseSchema,
  ClosureOverrideRevokedResponseSchema as M8ClosureOverrideRevokedResponseSchema,
  ClosurePolicyResponseSchema as M8ClosurePolicyResponseSchema,
  ClosureStatusResponseSchema as M8ClosureStatusResponseSchema,
  GrantClosureOverrideSchema as M8GrantClosureOverrideSchema,
  OverdueNotesQuerySchema as M8OverdueNotesQuerySchema,
  OverdueNotesResponseSchema as M8OverdueNotesResponseSchema,
  PutClosurePolicySchema as M8PutClosurePolicySchema,
} from "../../apps/backend/src/modules/08-encounters/routes/closure-typebox";
// ADR-0114 visit-note draft (M8): the per-tenant switch, then the draft and its section resolution.
import {
  AmendmentDraftResponseSchema as M8AmendmentDraftResponseSchema,
  DisciplinePlanElementsResponseSchema as M8DisciplinePlanElementsResponseSchema,
  DraftResponseSchema as M8DraftResponseSchema,
  DraftSectionResponseSchema as M8DraftSectionResponseSchema,
  IdgActionItemsResponseSchema as M8IdgActionItemsResponseSchema,
  ResolveSectionSchema as M8ResolveSectionSchema,
  SetDisciplinePlanElementSchema as M8SetDisciplinePlanElementSchema,
  SetIdgActionItemSchema as M8SetIdgActionItemSchema,
} from "../../apps/backend/src/modules/08-encounters/routes/draft-section-typebox";
import {
  DraftPolicyResponseSchema as M8DraftPolicyResponseSchema,
  PutDraftPolicySchema as M8PutDraftPolicySchema,
} from "../../apps/backend/src/modules/08-encounters/routes/drafting-typebox";
// WP 3.7 chart promotion, owner side (M8 + M14) - S3.
import {
  AddendumFinalizeResponseSchema as M8AddendumFinalizeResponseSchema,
  AddendumSelectionsResponseSchema as M8AddendumSelectionsResponseSchema,
  AddendumSignResponseSchema as M8AddendumSignResponseSchema,
  AdministrativeOverrideSchema as M8AdministrativeOverrideSchema,
  AttestationSchema as M8AttestationSchema,
  BillableQuerySchema as M8BillableQuerySchema,
  BillableResponseSchema as M8BillableResponseSchema,
  CaptureMileageSchema as M8CaptureMileageSchema,
  CaptureVitalsSchema as M8CaptureVitalsSchema,
  CarePlanLinkListResponseSchema as M8CarePlanLinkListResponseSchema,
  CarePlanLinkResponseSchema as M8CarePlanLinkResponseSchema,
  CarePlanLinkSchema as M8CarePlanLinkSchema,
  ChartPromotionListResponseSchema as M8ChartPromotionListResponseSchema,
  ConfirmVisitModalityResponseSchema as M8ConfirmVisitModalityResponseSchema,
  ConfirmVisitModalitySchema as M8ConfirmVisitModalitySchema,
  CosignSignResponseSchema as M8CosignSignResponseSchema,
  CosignatureQueueResponseSchema as M8CosignatureQueueResponseSchema,
  CosignatureReadResponseSchema as M8CosignatureReadResponseSchema,
  CosignatureStatusResponseSchema as M8CosignatureStatusResponseSchema,
  CreateAddendumResponseSchema as M8CreateAddendumResponseSchema,
  CreateAddendumSchema as M8CreateAddendumSchema,
  CreateEncounterSchema as M8CreateEncounterSchema,
  CreatedEncounterResponseSchema as M8CreatedEncounterResponseSchema,
  EncounterListQuerySchema as M8EncounterListQuerySchema,
  EncounterListResponseSchema as M8EncounterListResponseSchema,
  EncounterStatusResponseSchema as M8EncounterStatusResponseSchema,
  EncounterTemplateResponseSchema as M8EncounterTemplateResponseSchema,
  EncounterViewResponseSchema as M8EncounterViewResponseSchema,
  EvvReconcileResponseSchema as M8EvvReconcileResponseSchema,
  EvvReconcileSchema as M8EvvReconcileSchema,
  FallIncidentsResponseSchema as M8FallIncidentsResponseSchema,
  FinalizeEncounterSchema as M8FinalizeEncounterSchema,
  FinalizeResponseSchema as M8FinalizeResponseSchema,
  HearthnoteEnhanceResponseSchema as M8HearthnoteEnhanceResponseSchema,
  HearthnoteEnhanceSchema as M8HearthnoteEnhanceSchema,
  LateEntryOverrideSchema as M8LateEntryOverrideSchema,
  LinkFaceToFaceResponseSchema as M8LinkFaceToFaceResponseSchema,
  LinkFaceToFaceSchema as M8LinkFaceToFaceSchema,
  MileageResultResponseSchema as M8MileageResultResponseSchema,
  MileageViewResponseSchema as M8MileageViewResponseSchema,
  ModificationDecisionSchema as M8ModificationDecisionSchema,
  ModificationResponseSchema as M8ModificationResponseSchema,
  MyNotesResponseSchema as M8MyNotesResponseSchema,
  RejectChartPromotionResponseSchema as M8RejectChartPromotionResponseSchema,
  RejectChartPromotionSchema as M8RejectChartPromotionSchema,
  RenderPayloadResponseSchema as M8RenderPayloadResponseSchema,
  SelectionsUpdateResponseSchema as M8SelectionsUpdateResponseSchema,
  SelectionsViewResponseSchema as M8SelectionsViewResponseSchema,
  SignEncounterSchema as M8SignEncounterSchema,
  SignResponseSchema as M8SignResponseSchema,
  SignedSinceQuerySchema as M8SignedSinceQuerySchema,
  SupervisorReleaseSchema as M8SupervisorReleaseSchema,
  UpdateSelectionsSchema as M8UpdateSelectionsSchema,
  VisitReasonsQuerySchema as M8VisitReasonsQuerySchema,
  VisitReasonsResponseSchema as M8VisitReasonsResponseSchema,
  VitalsListResponseSchema as M8VitalsListResponseSchema,
  VitalsResultResponseSchema as M8VitalsResultResponseSchema,
  VoidEncounterSchema as M8VoidEncounterSchema,
  VoidResponseSchema as M8VoidResponseSchema,
} from "../../apps/backend/src/modules/08-encounters/routes/encounters-typebox";
import {
  InHomeRespiteCorrectionBodySchema as M8InHomeRespiteCorrectionBodySchema,
  InHomeRespiteEvidenceListSchema as M8InHomeRespiteEvidenceListSchema,
  InHomeRespiteEvidenceViewSchema as M8InHomeRespiteEvidenceViewSchema,
} from "../../apps/backend/src/modules/08-encounters/routes/in-home-respite-routes";
import {
  AcknowledgeChangeSchema as M9AcknowledgeChangeSchema,
  AssessmentDetailResponseSchema as M9AssessmentDetailResponseSchema,
  AssessmentListQuerySchema as M9AssessmentListQuerySchema,
  AssessmentListResponseSchema as M9AssessmentListResponseSchema,
  AssessmentSummaryResponseSchema as M9AssessmentSummaryResponseSchema,
  AssessmentViewResponseSchema as M9AssessmentViewResponseSchema,
  CorrectAssessmentSchema as M9CorrectAssessmentSchema,
  CosignatureSchema as M9CosignatureSchema,
  CreateLicenseSchema as M9CreateLicenseSchema,
  DeltaQuerySchema as M9DeltaQuerySchema,
  LatestBatchQuerySchema as M9LatestBatchQuerySchema,
  LatestBatchResponseSchema as M9LatestBatchResponseSchema,
  RecordAssessmentSchema as M9RecordAssessmentSchema,
  RequestSummaryDocumentResponseSchema as M9RequestSummaryDocumentResponseSchema,
  ScaleCatalogResponseSchema as M9ScaleCatalogResponseSchema,
  ScaleDeltaResponseSchema as M9ScaleDeltaResponseSchema,
  ScaleLicenseListResponseSchema as M9ScaleLicenseListResponseSchema,
  ScalePolicyListResponseSchema as M9ScalePolicyListResponseSchema,
  ScaleSeriesResponseSchema as M9ScaleSeriesResponseSchema,
  SeriesBatchQuerySchema as M9SeriesBatchQuerySchema,
  SeriesQuerySchema as M9SeriesQuerySchema,
  SignificantChangeListResponseSchema as M9SignificantChangeListResponseSchema,
  UpdateLicenseSchema as M9UpdateLicenseSchema,
  UpdateScalePolicySchema as M9UpdateScalePolicySchema,
} from "../../apps/backend/src/modules/09-assessments/routes/assessments-typebox";
// WF09 — longitudinal wounds (M9).
import {
  CorrectWoundObservationSchema as M9CorrectWoundObservationSchema,
  CreateWoundSchema as M9CreateWoundSchema,
  RecordWoundObservationSchema as M9RecordWoundObservationSchema,
  ResolveWoundSchema as M9ResolveWoundSchema,
  WoundDetailQuerySchema as M9WoundDetailQuerySchema,
  WoundDetailResponseSchema as M9WoundDetailResponseSchema,
  WoundListQuerySchema as M9WoundListQuerySchema,
  WoundListResponseSchema as M9WoundListResponseSchema,
  WoundObservationResponseSchema as M9WoundObservationResponseSchema,
  WoundViewResponseSchema as M9WoundViewResponseSchema,
} from "../../apps/backend/src/modules/09-assessments/wounds/wounds-typebox";
import {
  AssembleSubmissionSchema as M10AssembleSubmissionSchema,
  CancelSubmissionSchema as M10CancelSubmissionSchema,
  CorrectTimepointSchema as M10CorrectTimepointSchema,
  DashboardQuerySchema as M10DashboardQuerySchema,
  HopeAnswerPatchResponseSchema as M10HopeAnswerPatchResponseSchema,
  HopeAssessmentListResponseSchema as M10HopeAssessmentListResponseSchema,
  HopeAssessmentResponseSchema as M10HopeAssessmentResponseSchema,
  HopeAssessmentReviewResponseSchema as M10HopeAssessmentReviewResponseSchema,
  HopeAssessmentSubmissionsResponseSchema as M10HopeAssessmentSubmissionsResponseSchema,
  HopeAssessmentWorkspaceResponseSchema as M10HopeAssessmentWorkspaceResponseSchema,
  HopeComplianceResponseSchema as M10HopeComplianceResponseSchema,
  HopeRegenerateResponseSchema as M10HopeRegenerateResponseSchema,
  HopeScheduleListResponseSchema as M10HopeScheduleListResponseSchema,
  HopeScheduleResponseSchema as M10HopeScheduleResponseSchema,
  HopeSfvListResponseSchema as M10HopeSfvListResponseSchema,
  HopeSfvResponseSchema as M10HopeSfvResponseSchema,
  HopeSignResponseSchema as M10HopeSignResponseSchema,
  HopeSignerLicencePolicyResponseSchema as M10HopeSignerLicencePolicyResponseSchema,
  HopeSubmissionDetailResponseSchema as M10HopeSubmissionDetailResponseSchema,
  HopeSubmissionListResponseSchema as M10HopeSubmissionListResponseSchema,
  HopeSubmissionResponseSchema as M10HopeSubmissionResponseSchema,
  HopeSummaryRequestedResponseSchema as M10HopeSummaryRequestedResponseSchema,
  HopeValidationResponseSchema as M10HopeValidationResponseSchema,
  HopeWorkflowStateResponseSchema as M10HopeWorkflowStateResponseSchema,
  ImportSubmissionResultSchema as M10ImportSubmissionResultSchema,
  InactivateTimepointSchema as M10InactivateTimepointSchema,
  MarkSubmissionUploadedSchema as M10MarkSubmissionUploadedSchema,
  PatchAnswersSchema as M10PatchAnswersSchema,
  PutSignerLicencePolicySchema as M10PutSignerLicencePolicySchema,
  RecordSfvSchema as M10RecordSfvSchema,
  RecordTimepointSchema as M10RecordTimepointSchema,
  RegenerateSchedulesSchema as M10RegenerateSchedulesSchema,
  RetrySubmissionSchema as M10RetrySubmissionSchema,
  ScheduleListQuerySchema as M10ScheduleListQuerySchema,
  SetHuvCompletionDateSchema as M10SetHuvCompletionDateSchema,
  SfvWorklistQuerySchema as M10SfvWorklistQuerySchema,
  SignTimepointSchema as M10SignTimepointSchema,
  SkipScheduleSchema as M10SkipScheduleSchema,
  SubmissionListQuerySchema as M10SubmissionListQuerySchema,
  SummaryPdfSchema as M10SummaryPdfSchema,
  UpdateDraftSchema as M10UpdateDraftSchema,
  ValidationQuerySchema as M10ValidationQuerySchema,
} from "../../apps/backend/src/modules/10-hope/routes/hope-typebox";
import {
  CriticalLabQueueQuerySchema as M11CriticalLabQueueQuerySchema,
  CriticalLabQueueResponseSchema as M11CriticalLabQueueResponseSchema,
  CriticalLabResolutionResponseSchema as M11CriticalLabResolutionResponseSchema,
  CriticalLabResultDetailResponseSchema as M11CriticalLabResultDetailResponseSchema,
  ResolveCriticalLabRequest as M11ResolveCriticalLabRequest,
} from "../../apps/backend/src/modules/11-orders/routes/critical-lab-typebox";
import {
  HeldTransmissionsQuerySchema as M11HeldTransmissionsQuerySchema,
  HeldTransmissionsResponseSchema as M11HeldTransmissionsResponseSchema,
} from "../../apps/backend/src/modules/11-orders/routes/held-transmissions-typebox";
import {
  CancelLabTransmissionRecoveryResponseSchema as M11CancelLabTransmissionRecoveryResponseSchema,
  CompleteOrderRequest as M11CompleteOrderRequest,
  CorrectOrderRequest as M11CorrectOrderRequest,
  CosignRequest as M11CosignRequest,
  CreateOrderRequest as M11CreateOrderRequest,
  CreateStandingOrderRequest as M11CreateStandingOrderRequest,
  CreateVerbalOrderRequest as M11CreateVerbalOrderRequest,
  DiscontinueRequest as M11DiscontinueRequest,
  DiscontinueStandingOrderRequest as M11DiscontinueStandingOrderRequest,
  OrderDetailResponseSchema as M11OrderDetailResponseSchema,
  OrderListQuerySchema as M11OrderListQuerySchema,
  OrderListResponseSchema as M11OrderListResponseSchema,
  OrderViewResponseSchema as M11OrderViewResponseSchema,
  RecordVerbalRequest as M11RecordVerbalRequest,
  RecoverLabTransmissionRequest as M11RecoverLabTransmissionRequest,
  RecoverLabTransmissionResponseSchema as M11RecoverLabTransmissionResponseSchema,
  RegenerateVerbalTimerRequest as M11RegenerateVerbalTimerRequest,
  RequestSignatureRequest as M11RequestSignatureRequest,
  ResendLabTransmissionResponseSchema as M11ResendLabTransmissionResponseSchema,
  ResultReviewResponseSchema as M11ResultReviewResponseSchema,
  ReviewResultsRequest as M11ReviewResultsRequest,
  SignOnBehalfRequest as M11SignOnBehalfRequest,
  SignOrderRequest as M11SignOrderRequest,
  SpawnResponseSchema as M11SpawnResponseSchema,
  SpawnStandingOrderRequest as M11SpawnStandingOrderRequest,
  StandingOrderListResponseSchema as M11StandingOrderListResponseSchema,
  StandingOrderViewResponseSchema as M11StandingOrderViewResponseSchema,
  SuggestionsResponseSchema as M11SuggestionsResponseSchema,
  UpdateOrderRequest as M11UpdateOrderRequest,
  UpdateStandingOrderRequest as M11UpdateStandingOrderRequest,
  VerbalPolicyRequest as M11VerbalPolicyRequest,
  VerbalPolicyViewResponseSchema as M11VerbalPolicyViewResponseSchema,
} from "../../apps/backend/src/modules/11-orders/routes/orders-typebox";
import {
  ApproveRefillRequest as M12ApproveRefillRequest,
  CompleteRequest as M12CompleteRequest,
  ControlledSubstancePolicyRequest as M12ControlledSubstancePolicyRequest,
  ControlledSubstancePolicyResponseSchema as M12ControlledSubstancePolicyResponseSchema,
  CorrectMedicationOrderRequest as M12CorrectMedicationOrderRequest,
  CosignRequest as M12CosignRequest,
  CreateMedicationOrderRequest as M12CreateMedicationOrderRequest,
  DenyRefillRequest as M12DenyRefillRequest,
  DiscontinueRequest as M12DiscontinueRequest,
  EnrollPrescriberRequest as M12EnrollPrescriberRequest,
  HistoryRefreshResponseSchema as M12HistoryRefreshResponseSchema,
  MedicationErrorReportResponseSchema as M12MedicationErrorReportResponseSchema,
  MedicationHistoryResponseSchema as M12MedicationHistoryResponseSchema,
  MedicationOrderDetailResponseSchema as M12MedicationOrderDetailResponseSchema,
  MedicationOrderListQuerySchema as M12MedicationOrderListQuerySchema,
  MedicationOrderListResponseSchema as M12MedicationOrderListResponseSchema,
  MedicationOrderResponseSchema as M12MedicationOrderResponseSchema,
  NamedPrescriberListResponseSchema as M12NamedPrescriberListResponseSchema,
  NewOrderIdResponseSchema as M12NewOrderIdResponseSchema,
  PrescriberRosterListResponseSchema as M12PrescriberRosterListResponseSchema,
  ReconcileRequest as M12ReconcileRequest,
  ReconcileResponseSchema as M12ReconcileResponseSchema,
  RecordVerbalRequest as M12RecordVerbalRequest,
  RefillInboxPolicyRequest as M12RefillInboxPolicyRequest,
  RefillInboxPolicyResponseSchema as M12RefillInboxPolicyResponseSchema,
  RefillListResponseSchema as M12RefillListResponseSchema,
  RefillRequestResponseSchema as M12RefillRequestResponseSchema,
  ReportMedicationErrorRequest as M12ReportMedicationErrorRequest,
  RequestSignatureRequest as M12RequestSignatureRequest,
  RevokePrescriberRequest as M12RevokePrescriberRequest,
  RxBenefitLookupRequest as M12RxBenefitLookupRequest,
  SetCoverageDeterminationRequest as M12SetCoverageDeterminationRequest,
  SignControlledCompleteRequest as M12SignControlledCompleteRequest,
  SignControlledInitiateRequest as M12SignControlledInitiateRequest,
  SignMedicationOrderRequest as M12SignMedicationOrderRequest,
  TransmissionResponseSchema as M12TransmissionResponseSchema,
  UpdateMedicationOrderRequest as M12UpdateMedicationOrderRequest,
} from "../../apps/backend/src/modules/12-dosespot/routes/dosespot-typebox";
import {
  AcknowledgeCaregiverRequest as M13AcknowledgeCaregiverRequest,
  AcknowledgeReturnRequest as M13AcknowledgeReturnRequest,
  AddCaregiverReportedLineRequest as M13AddCaregiverReportedLineRequest,
  AdministrationListQuerySchema as M13AdministrationListQuerySchema,
  AdministrationListResponseSchema as M13AdministrationListResponseSchema,
  AdministrationPolicyRequest as M13AdministrationPolicyRequest,
  AdministrationPolicyViewSchema as M13AdministrationPolicyViewSchema,
  AdministrationViewSchema as M13AdministrationViewSchema,
  CorrectAdministrationRequest as M13CorrectAdministrationRequest,
  DeploymentListResponseSchema as M13DeploymentListResponseSchema,
  DeploymentQuerySchema as M13DeploymentQuerySchema,
  DeploymentViewSchema as M13DeploymentViewSchema,
  DisputeCaregiverRequest as M13DisputeCaregiverRequest,
  FinalizeReconciliationRequest as M13FinalizeReconciliationRequest,
  IntentionalHoldRequest as M13IntentionalHoldRequest,
  IvSessionViewSchema as M13IvSessionViewSchema,
  MissedDoseListResponseSchema as M13MissedDoseListResponseSchema,
  MissedDoseQuerySchema as M13MissedDoseQuerySchema,
  MissedDoseViewSchema as M13MissedDoseViewSchema,
  OfflineSyncRequest as M13OfflineSyncRequest,
  OfflineSyncResponseSchema as M13OfflineSyncResponseSchema,
  RecordAdministrationRequest as M13RecordAdministrationRequest,
  RecordCaregiverAttestedRequest as M13RecordCaregiverAttestedRequest,
  RecordDecisionRequest as M13RecordDecisionRequest,
  RecordRefusalRequest as M13RecordRefusalRequest,
  ScheduledDoseListResponseSchema as M13ScheduledDoseListResponseSchema,
  ScheduledDoseQuerySchema as M13ScheduledDoseQuerySchema,
  ScheduledDoseViewSchema as M13ScheduledDoseViewSchema,
  UpdateDecisionRequest as M13UpdateDecisionRequest,
  VoidAdministrationRequest as M13VoidAdministrationRequest,
  VoidReconciliationRequest as M13VoidReconciliationRequest,
  WitnessAttestRequest as M13WitnessAttestRequest,
  WitnessTokenResponseSchema as M13WitnessTokenResponseSchema,
  WorksheetListResponseSchema as M13WorksheetListResponseSchema,
  WorksheetQuerySchema as M13WorksheetQuerySchema,
  WorksheetViewSchema as M13WorksheetViewSchema,
} from "../../apps/backend/src/modules/13-emar/routes/emar-typebox";
import {
  ActionItemListQuerySchema as M14ActionItemListQuerySchema,
  ActionItemListResponseSchema as M14ActionItemListResponseSchema,
  ActionItemViewSchema as M14ActionItemViewSchema,
  AddAgendaItemFromPromotionRequest as M14AddAgendaItemFromPromotionRequest,
  AddAgendaItemRequest as M14AddAgendaItemRequest,
  AdjournMeetingRequest as M14AdjournMeetingRequest,
  AgendaItemViewSchema as M14AgendaItemViewSchema,
  AgendaListResponseSchema as M14AgendaListResponseSchema,
  AmendmentResponseSchema as M14AmendmentResponseSchema,
  AttendanceEligibilityQuerySchema as M14AttendanceEligibilityQuerySchema,
  AttendanceEligibilitySchema as M14AttendanceEligibilitySchema,
  AttendanceListResponseSchema as M14AttendanceListResponseSchema,
  AttendanceViewSchema as M14AttendanceViewSchema,
  CancelMeetingRequest as M14CancelMeetingRequest,
  ChartPromotionListResponseSchema as M14ChartPromotionListResponseSchema,
  CreateActionItemRequest as M14CreateActionItemRequest,
  CreateDisciplineNoteRequest as M14CreateDisciplineNoteRequest,
  DecisionListResponseSchema as M14DecisionListResponseSchema,
  DecisionViewSchema as M14DecisionViewSchema,
  DisciplineNoteListQuerySchema as M14DisciplineNoteListQuerySchema,
  DisciplineNoteListResponseSchema as M14DisciplineNoteListResponseSchema,
  DisciplineNoteViewSchema as M14DisciplineNoteViewSchema,
  MeetingViewSchema as M14MeetingViewSchema,
  MinutesViewSchema as M14MinutesViewSchema,
  PacketDetailViewSchema as M14PacketDetailViewSchema,
  PacketListResponseSchema as M14PacketListResponseSchema,
  RecertWindowsResponseSchema as M14RecertWindowsResponseSchema,
  RecordAttendanceRequest as M14RecordAttendanceRequest,
  RecordDecisionRequest as M14RecordDecisionRequest,
  RecurringPolicyRequest as M14RecurringPolicyRequest,
  RecurringPolicyViewSchema as M14RecurringPolicyViewSchema,
  RejectChartPromotionRequest as M14RejectChartPromotionRequest,
  RejectChartPromotionResponseSchema as M14RejectChartPromotionResponseSchema,
  RemovedResponseSchema as M14RemovedResponseSchema,
  RescheduleMeetingRequest as M14RescheduleMeetingRequest,
  ScheduleListResponseSchema as M14ScheduleListResponseSchema,
  ScheduleMeetingRequest as M14ScheduleMeetingRequest,
  ScheduleQuerySchema as M14ScheduleQuerySchema,
  SubmitAmendmentRequest as M14SubmitAmendmentRequest,
  SupersedeDecisionRequest as M14SupersedeDecisionRequest,
  UpdateActionItemRequest as M14UpdateActionItemRequest,
  UpdateAgendaItemRequest as M14UpdateAgendaItemRequest,
  UpdateAttendanceRequest as M14UpdateAttendanceRequest,
  UpdateDecisionRequest as M14UpdateDecisionRequest,
  UpdateDisciplineNoteRequest as M14UpdateDisciplineNoteRequest,
} from "../../apps/backend/src/modules/14-idg/routes/idg-typebox";
import {
  ApproveTimeOffRequest as M17ApproveTimeOffRequest,
  AvailabilityQuerySchema as M17AvailabilityQuerySchema,
  AvailabilityViewSchema as M17AvailabilityViewSchema,
  CancelTimeOffRequest as M17CancelTimeOffRequest,
  CancelVisitRequest as M17CancelVisitRequest,
  CreateOnCallRotationRequest as M17CreateOnCallRotationRequest,
  CreateRecurringVisitRequest as M17CreateRecurringVisitRequest,
  CreateVisitRequest as M17CreateVisitRequest,
  CredentialListResponseSchema as M17CredentialListResponseSchema,
  CredentialViewSchema as M17CredentialViewSchema,
  DayViewQuerySchema as M17DayViewQuerySchema,
  DayViewResponseSchema as M17DayViewResponseSchema,
  DenyTimeOffRequest as M17DenyTimeOffRequest,
  DiscontinueRecurringVisitRequest as M17DiscontinueRecurringVisitRequest,
  DismissProposalRequest as M17DismissProposalRequest,
  EditVisitRequest as M17EditVisitRequest,
  EligibleCliniciansQuerySchema as M17EligibleCliniciansQuerySchema,
  EligibleCliniciansResponseSchema as M17EligibleCliniciansResponseSchema,
  GrantCredentialRequest as M17GrantCredentialRequest,
  MapViewQuerySchema as M17MapViewQuerySchema,
  MapViewResponseSchema as M17MapViewResponseSchema,
  MetricsQuerySchema as M17MetricsQuerySchema,
  NoShowVisitRequest as M17NoShowVisitRequest,
  OnCallRotationListResponseSchema as M17OnCallRotationListResponseSchema,
  OnCallRotationQuerySchema as M17OnCallRotationQuerySchema,
  OnCallRotationViewSchema as M17OnCallRotationViewSchema,
  OptimizeDayRequest as M17OptimizeDayRequest,
  OptimizeDayResponseSchema as M17OptimizeDayResponseSchema,
  PortalUpcomingQuerySchema as M17PortalUpcomingQuerySchema,
  PortalUpcomingResponseSchema as M17PortalUpcomingResponseSchema,
  ProposalListQuerySchema as M17ProposalListQuerySchema,
  ProposalListResponseSchema as M17ProposalListResponseSchema,
  ProposalViewSchema as M17ProposalViewSchema,
  ReassignVisitRequest as M17ReassignVisitRequest,
  RecurringListQuerySchema as M17RecurringListQuerySchema,
  RecurringListResponseSchema as M17RecurringListResponseSchema,
  RecurringViewSchema as M17RecurringViewSchema,
  RequestTimeOffRequest as M17RequestTimeOffRequest,
  RescheduleResponseSchema as M17RescheduleResponseSchema,
  RescheduleVisitRequest as M17RescheduleVisitRequest,
  RevokeCredentialRequest as M17RevokeCredentialRequest,
  RouteEfficiencyQuerySchema as M17RouteEfficiencyQuerySchema,
  RouteEfficiencyResponseSchema as M17RouteEfficiencyResponseSchema,
  SchedulingContextResponseSchema as M17SchedulingContextResponseSchema,
  SchedulingStaffResponseSchema as M17SchedulingStaffResponseSchema,
  StartVisitRequest as M17StartVisitRequest,
  TimeOffListQuerySchema as M17TimeOffListQuerySchema,
  TimeOffListResponseSchema as M17TimeOffListResponseSchema,
  TimeOffViewSchema as M17TimeOffViewSchema,
  UpsertAvailabilityRequest as M17UpsertAvailabilityRequest,
  VisitListQuerySchema as M17VisitListQuerySchema,
  VisitListResponseSchema as M17VisitListResponseSchema,
  VisitMetricsResponseSchema as M17VisitMetricsResponseSchema,
  VisitViewSchema as M17VisitViewSchema,
  WeekViewQuerySchema as M17WeekViewQuerySchema,
  WeekViewResponseSchema as M17WeekViewResponseSchema,
} from "../../apps/backend/src/modules/17-scheduling/routes/scheduling-typebox";
import {
  AggregatorListQuery as M18AggregatorListQuery,
  CancelSubmissionRequest as M18CancelSubmissionRequest,
  CheckInRequest as M18CheckInRequest,
  CheckOutRequest as M18CheckOutRequest,
  ClinicianAttestResolutionRequest as M18ClinicianAttestResolutionRequest,
  CorrectEventRequest as M18CorrectEventRequest,
  CreatePerAddressOverrideRequest as M18CreatePerAddressOverrideRequest,
  EditTenantPolicyRequest as M18EditTenantPolicyRequest,
  EventGetQuery as M18EventGetQuery,
  EventListQuery as M18EventListQuery,
  EvvAggregatorSubmissionListResponse as M18EvvAggregatorSubmissionListResponse,
  EvvAggregatorSubmissionView as M18EvvAggregatorSubmissionView,
  EvvArrivalView as M18EvvArrivalView,
  EvvBracketView as M18EvvBracketView,
  EvvCheckResultListResponse as M18EvvCheckResultListResponse,
  EvvCheckResultView as M18EvvCheckResultView,
  EvvDeviceListResponse as M18EvvDeviceListResponse,
  EvvDeviceView as M18EvvDeviceView,
  EvvEventListResponse as M18EvvEventListResponse,
  EvvEventView as M18EvvEventView,
  EvvGeofencePolicyView as M18EvvGeofencePolicyView,
  EvvLocationListResponse as M18EvvLocationListResponse,
  EvvMetricsView as M18EvvMetricsView,
  EvvMissingResolutionListResponse as M18EvvMissingResolutionListResponse,
  EvvMissingResolutionView as M18EvvMissingResolutionView,
  EvvOfflineSyncV2Response as M18EvvOfflineSyncV2Response,
  MembershipIdQuery as M18MembershipIdQuery,
  MetricsQuery as M18MetricsQuery,
  MissingResolutionListQuery as M18MissingResolutionListQuery,
  OfflineSyncRequest as M18OfflineSyncRequest,
  OfflineSyncV2Request as M18OfflineSyncV2Request,
  RejectDeviceRequest as M18RejectDeviceRequest,
  ResubmitSubmissionRequest as M18ResubmitSubmissionRequest,
  RetireDeviceRequest as M18RetireDeviceRequest,
  SelfRegisterDeviceRequest as M18SelfRegisterDeviceRequest,
  SupervisorOverrideResolutionRequest as M18SupervisorOverrideResolutionRequest,
  SuspendDeviceRequest as M18SuspendDeviceRequest,
} from "../../apps/backend/src/modules/18-evv/routes/evv-typebox";
import {
  AbandonReviewRequest as M22AbandonReviewRequest,
  AbortVerifiedUploadResponse as M22AbortVerifiedUploadResponse,
  AddTagRequest as M22AddTagRequest,
  BulkApproveRequest as M22BulkApproveRequest,
  ClassificationListResponseSchema as M22ClassificationListResponseSchema,
  ClassificationQuerySchema as M22ClassificationQuerySchema,
  CompleteReviewRequest as M22CompleteReviewRequest,
  CompleteVerifiedUploadRequest as M22CompleteVerifiedUploadRequest,
  CompleteVerifiedUploadResponse as M22CompleteVerifiedUploadResponse,
  ConfirmClassificationRequest as M22ConfirmClassificationRequest,
  DiscardBatchRequest as M22DiscardBatchRequest,
  ExportPhiBundleRequest as M22ExportPhiBundleRequest,
  FormFillResponseSchema as M22FormFillResponseSchema,
  FormTemplateResponseSchema as M22FormTemplateResponseSchema,
  FormTemplateVersionResponseSchema as M22FormTemplateVersionResponseSchema,
  InitiateVerifiedUploadRequest as M22InitiateVerifiedUploadRequest,
  InitiateVerifiedUploadResponse as M22InitiateVerifiedUploadResponse,
  IntakeUploadRequest as M22IntakeUploadRequest,
  JobDetailResponseSchema as M22JobDetailResponseSchema,
  JobQuerySchema as M22JobQuerySchema,
  JobsListQuerySchema as M22JobsListQuerySchema,
  LinkDocumentRequest as M22LinkDocumentRequest,
  OpenReviewRequest as M22OpenReviewRequest,
  PatchDocumentRequest as M22PatchDocumentRequest,
  PublishOverlayRequest as M22PublishOverlayRequest,
  PublishTemplateRequest as M22PublishTemplateRequest,
  RecordDecisionRequest as M22RecordDecisionRequest,
  ResolveDiscrepancyRequest as M22ResolveDiscrepancyRequest,
  RetryRenderRequest as M22RetryRenderRequest,
  ReviewDetailResponseSchema as M22ReviewDetailResponseSchema,
  ReviewQuerySchema as M22ReviewQuerySchema,
  SignedUrlRequest as M22SignedUrlRequest,
  SignedUrlResponseSchema as M22SignedUrlResponseSchema,
  TagListQuerySchema as M22TagListQuerySchema,
  TagListResponseSchema as M22TagListResponseSchema,
  TagViewSchema as M22TagViewSchema,
  TenantOverlayListResponseSchema as M22TenantOverlayListResponseSchema,
  UploadDocumentRequest as M22UploadDocumentRequest,
  UploadVersionRequest as M22UploadVersionRequest,
  VersionViewSchema as M22VersionViewSchema,
} from "../../apps/backend/src/modules/22-documents/routes/documents-typebox";
// M31 Portal/Telehealth (§4.2) — the request/response contracts the §4.1 route handlers parse/return.
import {
  AccountSuspendRequest as M31AccountSuspendRequest,
  AckResponse as M31AckResponse,
  AmendmentSubmitRequest as M31AmendmentSubmitRequest,
  AmendmentSubmitResponse as M31AmendmentSubmitResponse,
  BereavementMailingPreferenceRequest as M31BereavementMailingPreferenceRequest,
  CarePlanSummaryResponse as M31CarePlanSummaryResponse,
  CareSummaryResponse as M31CareSummaryResponse,
  CaregiverAttestedAdministrationRequest as M31CaregiverAttestRequest,
  CaregiverAttestedAdministrationResponse as M31CaregiverAttestResponse,
  DocumentDownloadUrlResponse as M31DocumentDownloadUrlResponse,
  InviteBereavedRequest as M31InviteBereavedRequest,
  LayListResponse as M31LayListResponse,
  MessageSendRequest as M31MessageSendRequest,
  MessageSendResponse as M31MessageSendResponse,
  MessagesChannelResponse as M31MessagesChannelResponse,
  NotificationPreferenceUpdateRequest as M31NotificationPreferenceUpdateRequest,
  NotificationPreferencesResponse as M31NotificationPreferencesResponse,
  PortalAccountGrantListResponse as M31PortalAccountGrantListResponse,
  PortalAccountListResponse as M31PortalAccountListResponse,
  PortalAuditViewResponse as M31PortalAuditViewResponse,
  PortalDocumentUploadInitRequest as M31PortalDocumentUploadInitRequest,
  PortalDocumentUploadInitResponse as M31PortalDocumentUploadInitResponse,
  PortalEngagementResponse as M31PortalEngagementResponse,
  PortalInvitationAcceptRequest as M31PortalInvitationAcceptRequest,
  PortalInvitationAcceptResponse as M31PortalInvitationAcceptResponse,
  PortalInvitationIssueRequest as M31PortalInvitationIssueRequest,
  PortalInvitationIssueResponse as M31PortalInvitationIssueResponse,
  PortalInvitationListResponse as M31PortalInvitationListResponse,
  PortalLibraryListResponse as M31PortalLibraryListResponse,
  PortalLibraryUrlQuery as M31PortalLibraryUrlQuery,
  PortalLibraryUrlResponse as M31PortalLibraryUrlResponse,
  PortalMemorialInvitationListResponse as M31PortalMemorialInvitationListResponse,
  PortalMemorialInvitationResponse as M31PortalMemorialInvitationResponse,
  PortalMemorialRsvpRequest as M31PortalMemorialRsvpRequest,
  PortalMessageHistoryQuery as M31PortalMessageHistoryQuery,
  PortalMessageHistoryResponse as M31PortalMessageHistoryResponse,
  PortalSessionCurrentResponse as M31PortalSessionCurrentResponse,
  PortalSessionPatientsResponse as M31PortalSessionPatientsResponse,
  PortalSignInAccountsResponse as M31PortalSignInAccountsResponse,
  PortalSignInEstablishRequest as M31PortalSignInEstablishRequest,
  PortalSignInEstablishResponse as M31PortalSignInEstablishResponse,
  PortalSignatureAttachResponse as M31PortalSignatureAttachResponse,
  PortalSignatureAttachUpload as M31PortalSignatureAttachUpload,
  PortalSignatureRequestDetailResponse as M31PortalSignatureRequestDetailResponse,
  PortalSignatureRequestListResponse as M31PortalSignatureRequestListResponse,
  PortalSignatureSignRequest as M31PortalSignatureSignRequest,
  PortalSignatureSignResponse as M31PortalSignatureSignResponse,
  SelectPatientRequest as M31SelectPatientRequest,
  SelectPatientResponse as M31SelectPatientResponse,
  StaffSignatureRequestCreate as M31StaffSignatureRequestCreate,
  StaffSignatureRequestListResponse as M31StaffSignatureRequestListResponse,
  StaffSignatureRequestQuery as M31StaffSignatureRequestQuery,
  StaffSignatureRequestReview as M31StaffSignatureRequestReview,
  StaffSignatureRequestView as M31StaffSignatureRequestView,
  StaffSignatureRequestVoid as M31StaffSignatureRequestVoid,
  StartRecordingRequest as M31StartRecordingRequest,
  StepUpRequest as M31StepUpRequest,
  TelehealthJoinResponse as M31TelehealthJoinResponse,
  TelehealthVisitDetailResponse as M31TelehealthVisitDetailResponse,
  TelehealthVisitListResponse as M31TelehealthVisitListResponse,
  UploadCompleteResponse as M31UploadCompleteResponse,
  UploadContentBody as M31UploadContentBody,
  UploadStageResponse as M31UploadStageResponse,
  WebhookAckResponse as M31WebhookAckResponse,
  WithinQuery as M31WithinQuery,
} from "../../apps/backend/src/modules/31-portal/routes/portal-typebox";
import {
  ApproveHelpRequestRequest as M34ApproveHelpRequestRequest,
  CloseHelpRequestRequest as M34CloseHelpRequestRequest,
  FileHelpRequestRequest as M34FileHelpRequestRequest,
  HelpRequestViewSchema as M34HelpRequestViewSchema,
  PlatformHelpRequestListQuerySchema as M34PlatformHelpRequestListQuerySchema,
  PlatformHelpRequestListResponseSchema as M34PlatformHelpRequestListResponseSchema,
  PlatformHelpRequestViewSchema as M34PlatformHelpRequestViewSchema,
  ResolveHelpRequestRequest as M34ResolveHelpRequestRequest,
  TenantHelpRequestListQuerySchema as M34TenantHelpRequestListQuerySchema,
  TenantHelpRequestListResponseSchema as M34TenantHelpRequestListResponseSchema,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/help-request-typebox";
import {
  ComplianceOfficerResponseSchema as M34ComplianceOfficerResponseSchema,
  GoLiveAttestRequest as M34GoLiveAttestRequest,
  GoLiveResponseSchema as M34GoLiveResponseSchema,
  OrgProfileRequest as M34OrgProfileRequest,
  OrgProfileViewSchema as M34OrgProfileViewSchema,
  PlatformAttestStepRequest as M34PlatformAttestStepRequest,
  PlatformReasonRequest as M34PlatformReasonRequest,
  PlatformWizardResponseSchema as M34PlatformWizardResponseSchema,
  SetComplianceOfficerPlatformRequest as M34SetComplianceOfficerPlatformRequest,
  SetComplianceOfficerRequest as M34SetComplianceOfficerRequest,
  TenantAttestStepRequest as M34TenantAttestStepRequest,
  TenantCompleteStepRequest as M34TenantCompleteStepRequest,
  TenantReopenStepRequest as M34TenantReopenStepRequest,
  TenantWizardResponseSchema as M34TenantWizardResponseSchema,
  WizardStepViewSchema as M34WizardStepViewSchema,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/onboarding-wizard-typebox";
// ── platform-ops surface (routes/platform/platform-typebox.ts) ──────────────────────────────────────
import {
  // queries
  ApproveOversizedExportAckSchema as M34ApproveOversizedExportAckSchema,
  ApproveOversizedExportRequest as M34ApproveOversizedExportRequest,
  BaaRegisterListQuerySchema as M34BaaRegisterListQuerySchema,
  BaaRegisterListResponseSchema as M34BaaRegisterListResponseSchema,
  CloseSessionAckSchema as M34CloseSessionAckSchema,
  CloseSessionRequest as M34CloseSessionRequest,
  // bodies
  CreateBaaRequest as M34CreateBaaRequest,
  DekRotateRequest as M34DekRotateRequest,
  ElevateSessionAckSchema as M34ElevateSessionAckSchema,
  FeatureFlagListQuerySchema as M34FeatureFlagListQuerySchema,
  FeatureFlagListResponseSchema as M34FeatureFlagListResponseSchema,
  FeatureFlagViewSchema as M34FeatureFlagViewSchema,
  InvitationListQuerySchema as M34InvitationListQuerySchema,
  InvitationListResponseSchema as M34InvitationListResponseSchema,
  IssueInvitationRequest as M34IssueInvitationRequest,
  KeyRingMetadataViewSchema as M34KeyRingMetadataViewSchema,
  KillSwitchRequest as M34KillSwitchRequest,
  OffboardTenantRequest as M34OffboardTenantRequest,
  OnboardingTemplateListQuerySchema as M34OnboardingTemplateListQuerySchema,
  OnboardingTemplateListResponseSchema as M34OnboardingTemplateListResponseSchema,
  OnboardingTemplateViewSchema as M34OnboardingTemplateViewSchema,
  // responses
  BaaRecordViewSchema as M34PlatformBaaRecordViewSchema,
  PlatformSupportConsentGrantListQuerySchema as M34PlatformSupportConsentGrantListQuerySchema,
  PlatformSupportConsentGrantListResponseSchema as M34PlatformSupportConsentGrantListResponseSchema,
  TenantExportJobListResponseSchema as M34PlatformTenantExportJobListResponseSchema,
  ProvisionRetryAckSchema as M34ProvisionRetryAckSchema,
  ProvisionStatusViewSchema as M34ProvisionStatusViewSchema,
  ProvisionTenantRequest as M34ProvisionTenantRequest,
  QualifyIntentAckSchema as M34QualifyIntentAckSchema,
  QualifyIntentRequest as M34QualifyIntentRequest,
  RejectIntentAckSchema as M34RejectIntentAckSchema,
  RejectIntentRequest as M34RejectIntentRequest,
  RevokeInvitationAckSchema as M34RevokeInvitationAckSchema,
  SessionEventListQuerySchema as M34SessionEventListQuerySchema,
  ShredTenantRequest as M34ShredTenantRequest,
  SignupIntentListQuerySchema as M34SignupIntentListQuerySchema,
  SignupIntentListResponseSchema as M34SignupIntentListResponseSchema,
  StartSessionAckSchema as M34StartSessionAckSchema,
  StartSessionRequest as M34StartSessionRequest,
  StatusTransitionRequest as M34StatusTransitionRequest,
  SupportSessionEventListResponseSchema as M34SupportSessionEventListResponseSchema,
  SupportSessionListQuerySchema as M34SupportSessionListQuerySchema,
  SupportSessionListResponseSchema as M34SupportSessionListResponseSchema,
  TenantExportJobListQuerySchema as M34TenantExportJobListQuerySchema,
  TenantInvitationViewSchema as M34TenantInvitationViewSchema,
  TenantJobAckSchema as M34TenantJobAckSchema,
  TenantListQuerySchema as M34TenantListQuerySchema,
  TenantListResponseSchema as M34TenantListResponseSchema,
  TenantOverviewViewSchema as M34TenantOverviewViewSchema,
  TenantSlugAvailabilitySchema as M34TenantSlugAvailabilitySchema,
  TenantStatusAckSchema as M34TenantStatusAckSchema,
  UpdateBaaRequest as M34UpdateBaaRequest,
  UpsertFeatureFlagRequest as M34UpsertFeatureFlagRequest,
  UpsertOnboardingTemplateRequest as M34UpsertOnboardingTemplateRequest,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/platform/platform-typebox";
// ── tenant-scoped surface (routes/tenant/tenant-typebox.ts) ─────────────────────────────────────────
import {
  // bodies
  BaaAttestRequest as M34BaaAttestRequest,
  // queries
  BaaListQuerySchema as M34BaaListQuerySchema,
  // responses
  BaaRecordListResponseSchema as M34BaaRecordListResponseSchema,
  DownloadUrlViewSchema as M34DownloadUrlViewSchema,
  DsarDenyRequest as M34DsarDenyRequest,
  DsarExportJobListResponseSchema as M34DsarExportJobListResponseSchema,
  DsarExportJobViewSchema as M34DsarExportJobViewSchema,
  DsarExportRequest as M34DsarExportRequest,
  DsarExtendRequest as M34DsarExtendRequest,
  DsarListQuerySchema as M34DsarListQuerySchema,
  GrantListQuerySchema as M34GrantListQuerySchema,
  OnboardingBlockRequest as M34OnboardingBlockRequest,
  OnboardingListQuerySchema as M34OnboardingListQuerySchema,
  RevokeConsentGrantRequest as M34RevokeConsentGrantRequest,
  TenantExportJobListResponseSchema as M34ScopedTenantExportJobListResponseSchema,
  SupportConsentGrantListResponseSchema as M34SupportConsentGrantListResponseSchema,
  SupportConsentGrantViewSchema as M34SupportConsentGrantViewSchema,
  BaaRecordViewSchema as M34TenantBaaRecordViewSchema,
  TenantExportJobViewSchema as M34TenantExportJobViewSchema,
  TenantExportListQuerySchema as M34TenantExportListQuerySchema,
  TenantExportRequest as M34TenantExportRequest,
  SupportConsentGrantRequest as M34TenantSupportConsentGrantRequest,
  TenantSupportSessionEventListResponseSchema as M34TenantSupportSessionEventListResponseSchema,
  TenantSupportSessionListQuerySchema as M34TenantSupportSessionListQuerySchema,
  TenantSupportSessionListResponseSchema as M34TenantSupportSessionListResponseSchema,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/tenant/tenant-typebox";
// ── public self-serve surface (routes/typebox.ts) ───────────────────────────────────────────────────
import {
  AcceptInvitationAckSchema as M34AcceptInvitationAckSchema,
  AcceptInvitationRequest as M34AcceptInvitationRequest,
  PublicSignupIntentAckSchema as M34PublicSignupIntentAckSchema,
  PublicSignupIntentRequest as M34PublicSignupIntentRequest,
  VerifyEmailAckSchema as M34VerifyEmailAckSchema,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/typebox";
// Slice 2 (tenant pricing) — the plan editor, the onboarding contract and the tenant's own pricing read (pricing-typebox.ts).
import {
  CreatePricingPlanBody as M35CreatePricingPlanBody,
  CreateTenantContractBody as M35CreateTenantContractBody,
  CreateTenantContractResponseDto as M35CreateTenantContractResponseDto,
  PlatformContractDto as M35PlatformContractDto,
  PlatformPricingDto as M35PlatformPricingDto,
  PricePreviewBody as M35PricePreviewBody,
  PricePreviewDto as M35PricePreviewDto,
  PricingDefaultsDto as M35PricingDefaultsDto,
  PricingPlanDto as M35PricingPlanDto,
  PricingPlanListDto as M35PricingPlanListDto,
  PricingReasonBody as M35PricingReasonBody,
  ReplacePricingDraftBody as M35ReplacePricingDraftBody,
  SetBillingServiceModeBody as M35SetBillingServiceModeBody,
  TenantPricingDto as M35TenantPricingDto,
} from "../../apps/backend/src/modules/35-subscription/pricing/pricing-typebox";
// M35 Subscription Billing — the §4.4 request/response wire contracts the §4.1–4.3 handlers `parse(...)` /
// return (subscription-typebox.ts). Reused verbatim so the published contract cannot drift from the
// validator (the M30/M31 precedent).
import {
  AckResponseDto as M35AckResponseDto,
  AddMeterBodySchema as M35AddMeterBody,
  AddonListResponseDto as M35AddonListResponseDto,
  AdminSubscriptionListQuerySchema as M35AdminSubscriptionListQuery,
  AdminUsageCurrentResponseDto as M35AdminUsageCurrentResponseDto,
  ApplyPromoBodySchema as M35ApplyPromoBody,
  AttachPaymentMethodBodySchema as M35AttachPaymentMethodBody,
  BillingStatusDto as M35BillingStatusDto,
  ChangePlanBodySchema as M35ChangePlanBody,
  CreatePlanBodySchema as M35CreatePlanBody,
  CreatePromoBodySchema as M35CreatePromoBody,
  CreateSubscriptionBodySchema as M35CreateSubscriptionBody,
  CurrentRevenueResponseDto as M35CurrentRevenueResponseDto,
  DenyRefundBodySchema as M35DenyRefundBody,
  DunningDto as M35DunningDto,
  DunningListQuerySchema as M35DunningListQuery,
  DunningListResponseDto as M35DunningListResponseDto,
  GrantAddonBodySchema as M35GrantAddonBody,
  InvoiceDetailDto as M35InvoiceDetailDto,
  InvoiceListResponseDto as M35InvoiceListResponseDto,
  ListQuerySchema as M35ListQuery,
  MeterAdminDto as M35MeterAdminDto,
  PauseSubscriptionBodySchema as M35PauseSubscriptionBody,
  PaymentMethodDto as M35PaymentMethodDto,
  PaymentMethodListResponseDto as M35PaymentMethodListResponseDto,
  PlanAdminDto as M35PlanAdminDto,
  PlanAdminListResponseDto as M35PlanAdminListResponseDto,
  PlanCatalogListResponseDto as M35PlanCatalogListResponseDto,
  PromoApplicationDto as M35PromoApplicationDto,
  PromoDto as M35PromoDto,
  PromoListResponseDto as M35PromoListResponseDto,
  RedirectUrlDto as M35RedirectUrlDto,
  RefundDto as M35RefundDto,
  RefundListResponseDto as M35RefundListResponseDto,
  RequestRefundBodySchema as M35RequestRefundBody,
  RevenueSnapshotDto as M35RevenueSnapshotDto,
  RevenueSnapshotListResponseDto as M35RevenueSnapshotListResponseDto,
  RevokePromoBodySchema as M35RevokePromoBody,
  SetupIntentResponseDto as M35SetupIntentResponseDto,
  SubscriptionAddonDto as M35SubscriptionAddonDto,
  SubscriptionAddonListResponseDto as M35SubscriptionAddonListResponseDto,
  SubscriptionAdminListResponseDto as M35SubscriptionAdminListResponseDto,
  SubscriptionAdminResponseDto as M35SubscriptionAdminResponseDto,
  SubscriptionResponseDto as M35SubscriptionResponseDto,
  UpdateMeterBodySchema as M35UpdateMeterBody,
  UpdatePlanBodySchema as M35UpdatePlanBody,
  UpdatePromoBodySchema as M35UpdatePromoBody,
  UsageCurrentResponseDto as M35UsageCurrentResponseDto,
  UsageHistoryResponseDto as M35UsageHistoryResponseDto,
  WebhookReceiptListResponseDto as M35WebhookReceiptListResponseDto,
} from "../../apps/backend/src/modules/35-subscription/routes/subscription-typebox";
import {
  AckBroadcastAcknowledgedSchema as M36AckBroadcastAcknowledgedSchema,
  AckBroadcastCreateBodySchema as M36AckBroadcastCreateBodySchema,
  AckBroadcastCreatedSchema as M36AckBroadcastCreatedSchema,
  AckBroadcastDetailQuerySchema as M36AckBroadcastDetailQuerySchema,
  AckBroadcastDetailSchema as M36AckBroadcastDetailSchema,
  AckBroadcastListSchema as M36AckBroadcastListSchema,
  AckBroadcastMineSchema as M36AckBroadcastMineSchema,
  AckBroadcastWithdrawnSchema as M36AckBroadcastWithdrawnSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/ack-broadcast-typebox";
// M36 WP 4.2 acknowledgment requests.
import {
  AckChannelListResponseSchema as M36AckChannelListResponseSchema,
  AckCreateResponseSchema as M36AckCreateResponseSchema,
  AckDetailResponseSchema as M36AckDetailResponseSchema,
  AckReassignCandidatesResponseSchema as M36AckReassignCandidatesResponseSchema,
  AckRequestResponseSchema as M36AckRequestResponseSchema,
  AckSupervisorReassignResponseSchema as M36AckSupervisorReassignResponseSchema,
  CreateAckBodySchema as M36CreateAckBodySchema,
  EmptyAckBodySchema as M36EmptyAckBodySchema,
  ReassignAckBodySchema as M36ReassignAckBodySchema,
  SupervisorReassignBodySchema as M36SupervisorReassignBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/ack-typebox";
import {
  AlertDeliveriesQuerySchema as M36AlertDeliveriesQuerySchema,
  AlertDeliveriesResponseSchema as M36AlertDeliveriesResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/admin-alert-deliveries-routes";
// M36 WP 6.5 AI summaries and reply drafts (ADR-0095, PROPOSED).
import {
  AiDraftResponseSchema as M36AiDraftResponseSchema,
  AiOutcomeBodySchema as M36AiOutcomeBodySchema,
  AiRequestBodySchema as M36AiRequestBodySchema,
  AiStatusResponseSchema as M36AiStatusResponseSchema,
  AiSummaryResponseSchema as M36AiSummaryResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/ai-typebox";
// M36 WP 6.10 alarm ingest, watch only (ADR-0102, PROPOSED).
import {
  AlarmIngestAcceptedResponseSchema as M36AlarmAcceptedResponseSchema,
  CreateAlarmSourceBodySchema as M36AlarmCreateBodySchema,
  AlarmSourceCredentialResponseSchema as M36AlarmCredentialResponseSchema,
  AlarmEventBodySchema as M36AlarmEventBodySchema,
  AlarmSourceListResponseSchema as M36AlarmSourceListResponseSchema,
  AlarmSourceResponseSchema as M36AlarmSourceResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/alarm-ingest-typebox";
// M36 WP 2.9 — announcement receipts + department channels.
import {
  AnnouncementReceiptsResponseSchema as M36AnnouncementReceiptsResponseSchema,
  CreateDepartmentChannelBodySchema as M36CreateDepartmentChannelBodySchema,
  CreateDepartmentChannelResponseSchema as M36CreateDepartmentChannelResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/announcement-typebox";
// M36 WP 5.8 break-glass (ADR-0087, PROPOSED).
import {
  CompleteReviewBodySchema as M36BreakGlassCompleteBodySchema,
  CreateBreakGlassBodySchema as M36BreakGlassCreateBodySchema,
  GrantListResponseSchema as M36BreakGlassGrantListResponseSchema,
  GrantResponseSchema as M36BreakGlassGrantResponseSchema,
  ReviewDetailResponseSchema as M36BreakGlassReviewDetailResponseSchema,
  ReviewListResponseSchema as M36BreakGlassReviewListResponseSchema,
  ListReviewsQuerySchema as M36BreakGlassReviewsQuerySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/break-glass-typebox";
import { ClinicalLinkResolveResponseSchema as M36ClinicalLinkResolveResponseSchema } from "../../apps/backend/src/modules/36-messaging/routes/clinical-link-typebox";
// M36 WP 6.9 death-event coordination board (ADR-0098, PROPOSED).
import {
  DeathBoardHistoryResponseSchema as M36DeathBoardHistoryResponseSchema,
  DeathBoardItemResponseSchema as M36DeathBoardItemResponseSchema,
  DeathBoardListResponseSchema as M36DeathBoardListResponseSchema,
  DeathBoardResponseSchema as M36DeathBoardResponseSchema,
  ListDeathBoardsQuerySchema as M36ListDeathBoardsQuerySchema,
  ReassignDeathBoardItemBodySchema as M36ReassignDeathBoardItemBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/death-board-typebox";
// M36 WP 4.8 deep-link resolver.
import { DeliveryTargetResponseSchema as M36DeliveryTargetResponseSchema } from "../../apps/backend/src/modules/36-messaging/routes/delivery-target-typebox";
import {
  DraftQuerySchema as M36DraftQuerySchema,
  DraftResponseSchema as M36DraftResponseSchema,
  SaveDraftBodySchema as M36SaveDraftBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/draft-typebox";
import {
  EmergencyAcknowledgedSchema as M36EmergencyAcknowledgedSchema,
  EmergencyCreatedSchema as M36EmergencyCreatedSchema,
  EmergencyDetailSchema as M36EmergencyDetailSchema,
  EmergencyListSchema as M36EmergencyListSchema,
  EmergencyMineSchema as M36EmergencyMineSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/emergency-typebox";
// M36 WP 5.7 restricted messaging export (ADR-0089, PROPOSED).
import {
  CreateExportBodySchema as M36ExportCreateBodySchema,
  DecideExportBodySchema as M36ExportDecideBodySchema,
  ExportDetailResponseSchema as M36ExportDetailResponseSchema,
  ExportListResponseSchema as M36ExportListResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/export-typebox";
// M36 WP 6.6 external partner share (ADR-0096, PROPOSED).
import {
  CreateExternalShareBodySchema as M36ExtShareCreateBodySchema,
  CreatedExternalShareResponseSchema as M36ExtShareCreatedResponseSchema,
  ExternalShareListResponseSchema as M36ExtShareListResponseSchema,
  ExternalShareResponseSchema as M36ExtShareResponseSchema,
  PartnerMessagesResponseSchema as M36PartnerMessagesResponseSchema,
  PartnerRedeemBodySchema as M36PartnerRedeemBodySchema,
  PartnerRedeemResponseSchema as M36PartnerRedeemResponseSchema,
  PartnerStateResponseSchema as M36PartnerStateResponseSchema,
  PartnerVerifiedResponseSchema as M36PartnerVerifiedResponseSchema,
  PartnerVerifyBodySchema as M36PartnerVerifyBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/external-share-typebox";
// M36 WP 6.7 family / caregiver messaging (ADR-0099, PROPOSED).
import {
  FamilyCaregiversResponseSchema as M36FamilyCaregiversResponseSchema,
  FamilyContactListResponseSchema as M36FamilyContactListResponseSchema,
  FamilyContactMessagesResponseSchema as M36FamilyContactMessagesResponseSchema,
  FamilyContactStateResponseSchema as M36FamilyContactStateResponseSchema,
  FamilyContactSummarySchema as M36FamilyContactSummarySchema,
  FamilyContactVerifiedResponseSchema as M36FamilyContactVerifiedResponseSchema,
  CreateFamilyInvitationBodySchema as M36FamilyInviteBodySchema,
  CreatedFamilyInvitationResponseSchema as M36FamilyInviteResponseSchema,
  FamilyRedeemBodySchema as M36FamilyRedeemBodySchema,
  FamilyRedeemResponseSchema as M36FamilyRedeemResponseSchema,
  FamilyReplyBodySchema as M36FamilyReplyBodySchema,
  FamilyReplyResponseSchema as M36FamilyReplyResponseSchema,
  FamilySendBodySchema as M36FamilySendBodySchema,
  FamilySendResponseSchema as M36FamilySendResponseSchema,
  FamilySettingsBodySchema as M36FamilySettingsBodySchema,
  FamilySettingsResponseSchema as M36FamilySettingsResponseSchema,
  FamilyThreadResponseSchema as M36FamilyThreadResponseSchema,
  FamilyVerifyBodySchema as M36FamilyVerifyBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/family-typebox";
// M36 WP 2.7b C4 tenant global search switch.
import {
  GlobalSearchSettingsViewSchema as M36GlobalSearchSettingsViewSchema,
  PutGlobalSearchSettingsBodySchema as M36PutGlobalSearchSettingsBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/global-search-settings-typebox";
import {
  GlobalSearchQuerySchema as M36GlobalSearchQuerySchema,
  GlobalSearchResponseSchema as M36GlobalSearchResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/global-search-typebox";
// M36 WP 3.5 clinical handoffs.
import {
  AcceptHandoffBodySchema as M36AcceptHandoffBodySchema,
  DeclineHandoffBodySchema as M36DeclineHandoffBodySchema,
  CaseloadResponseSchema as M36HandoffCaseloadResponseSchema,
  HandoffListResponseSchema as M36HandoffListResponseSchema,
  HandoffPolicyViewSchema as M36HandoffPolicyViewSchema,
  PrefillBodySchema as M36HandoffPrefillBodySchema,
  PrefillResponseSchema as M36HandoffPrefillResponseSchema,
  HandoffResponseSchema as M36HandoffResponseSchema,
  ListHandoffsQuerySchema as M36ListHandoffsQuerySchema,
  OfferHandoffBodySchema as M36OfferHandoffBodySchema,
  OfferHandoffResponseSchema as M36OfferHandoffResponseSchema,
  PutHandoffPolicyBodySchema as M36PutHandoffPolicyBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/handoff-typebox";
// M36 WP 3.6 IDG discussions.
import {
  IdgDiscussionListResponseSchema as M36IdgDiscussionListResponseSchema,
  IdgDiscussionQuerySchema as M36IdgDiscussionQuerySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/idg-discussion-typebox";
// M36 WP 6.1 smart work inbox.
import {
  InboxQuerySchema as M36InboxQuerySchema,
  InboxResponseSchema as M36InboxResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/inbox-typebox";
// M36 WP 3.10 medication questions.
import {
  AskMedicationQuestionBodySchema as M36AskMedicationQuestionBodySchema,
  MedicationQuestionOptionsResponseSchema as M36MedicationQuestionOptionsResponseSchema,
  MedicationQuestionResponseSchema as M36MedicationQuestionResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/medication-question-typebox";
// ── M36 Secure Messaging & Alerts — request + response schema imports (all M36-aliased) ──
import {
  // request schemas (query / body) — reused as-is
  AddMemberBodySchema as M36AddMemberBodySchema,
  // §4.2 response DTOs (added this task, pinned by Conforms to the route-service views)
  AlertInboxResponseSchema as M36AlertInboxResponseSchema,
  AlertRuleListResponseSchema as M36AlertRuleListResponseSchema,
  AlertRulePatchSchema as M36AlertRulePatchSchema,
  AlertRuleResponseSchema as M36AlertRuleResponseSchema,
  AnnounceBodySchema as M36AnnounceBodySchema,
  AttachmentAccessResponseSchema as M36AttachmentAccessResponseSchema,
  AttachmentStatusResponseSchema as M36AttachmentStatusResponseSchema,
  AttentionCountersResponseSchema as M36AttentionCountersResponseSchema,
  AttentionDetailResponseSchema as M36AttentionDetailResponseSchema,
  AttentionHistoryQuerySchema as M36AttentionHistoryQuerySchema,
  AttentionHistoryResponseSchema as M36AttentionHistoryResponseSchema,
  AttentionInboxQuerySchema as M36AttentionInboxQuerySchema,
  AttentionInboxResponseSchema as M36AttentionInboxResponseSchema,
  AttentionParamsSchema as M36AttentionParamsSchema,
  AuthorizeAttachmentBodySchema as M36AuthorizeAttachmentBodySchema,
  AuthorizeAttachmentResponseSchema as M36AuthorizeAttachmentResponseSchema,
  ChannelDetailResponseSchema as M36ChannelDetailResponseSchema,
  ChannelListResponseSchema as M36ChannelListResponseSchema,
  ChannelMembersResponseSchema as M36ChannelMembersResponseSchema,
  CreateGroupBodySchema as M36CreateGroupBodySchema,
  DeliveryEndpointResponseSchema as M36DeliveryEndpointResponseSchema,
  DmStaffSearchQuerySchema as M36DmStaffSearchQuerySchema,
  DmStaffSearchResponseSchema as M36DmStaffSearchResponseSchema,
  EditMessageBodySchema as M36EditMessageBodySchema,
  EditMessageResponseSchema as M36EditMessageResponseSchema,
  EndpointListResponseSchema as M36EndpointListResponseSchema,
  ListMessagesQuerySchema as M36ListMessagesQuerySchema,
  ListThreadQuerySchema as M36ListThreadQuerySchema,
  MentionCandidateQuerySchema as M36MentionCandidateQuerySchema,
  MentionCandidateResponseSchema as M36MentionCandidateResponseSchema,
  MentionNonMemberQuerySchema as M36MentionNonMemberQuerySchema,
  MentionNonMemberResponseSchema as M36MentionNonMemberResponseSchema,
  MessageListResponseSchema as M36MessageListResponseSchema,
  NotificationPreferencesResponseSchema as M36NotificationPreferencesResponseSchema,
  OpenCareTeamConversationResponseSchema as M36OpenCareTeamConversationResponseSchema,
  OpenDmBodySchema as M36OpenDmBodySchema,
  OpenDmResponseSchema as M36OpenDmResponseSchema,
  PreferencesBodySchema as M36PreferencesBodySchema,
  PutPreferencesResponseSchema as M36PutPreferencesResponseSchema,
  ReadBodySchema as M36ReadBodySchema,
  RegisterEndpointBodySchema as M36RegisterEndpointBodySchema,
  SendMessageBodySchema as M36SendMessageBodySchema,
  SendMessageResponseSchema as M36SendMessageResponseSchema,
  ThreadResponseSchema as M36ThreadResponseSchema,
  VerifyEndpointBodySchema as M36VerifyEndpointBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/messaging-typebox";
// M36 WP 5.9 workforce offboarding (ADR-0084, PROPOSED).
import { OffboardingResponseSchema as M36OffboardingResponseSchema } from "../../apps/backend/src/modules/36-messaging/routes/offboarding-typebox";
// M36 WP 4.12 on-call directory.
import {
  OnCallCoverageQuerySchema as M36OnCallCoverageQuerySchema,
  OnCallCoverageResponseSchema as M36OnCallCoverageResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/oncall-typebox";
import { PatientContextResponseSchema as M36PatientContextResponseSchema } from "../../apps/backend/src/modules/36-messaging/routes/patient-context-typebox";
import {
  CreatePollBodySchema as M36CreatePollBodySchema,
  CreatePollResponseSchema as M36CreatePollResponseSchema,
  PollDetailViewSchema as M36PollDetailViewSchema,
  PollResultResponseSchema as M36PollResultResponseSchema,
  VotePollBodySchema as M36VotePollBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/poll-typebox";
// M36 WP 3.7 chart promotion.
import {
  ListPromotionsQuerySchema as M36ListPromotionsQuerySchema,
  MessagePromotionsResponseSchema as M36MessagePromotionsResponseSchema,
  PromotionListResponseSchema as M36PromotionListResponseSchema,
  PromotionResponseSchema as M36PromotionResponseSchema,
  RequestPromotionBodySchema as M36RequestPromotionBodySchema,
  RequestPromotionResponseSchema as M36RequestPromotionResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/promotion-typebox";
import {
  PinListResponseSchema as M36PinListResponseSchema,
  PinResponseSchema as M36PinResponseSchema,
  SetReactionResponseSchema as M36SetReactionResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/reaction-pin-typebox";
// M36 WP 5.6 retention and legal-hold governance (ADR-0086, PROPOSED).
import {
  ApplyHoldBodySchema as M36ApplyHoldBodySchema,
  HoldListResponseSchema as M36HoldListResponseSchema,
  HoldResponseSchema as M36HoldResponseSchema,
  RedactionListResponseSchema as M36RedactionListResponseSchema,
  RedactionResponseSchema as M36RedactionResponseSchema,
  ReleaseHoldBodySchema as M36ReleaseHoldBodySchema,
  ReleasePreviewResponseSchema as M36ReleasePreviewResponseSchema,
  RequestRedactionBodySchema as M36RequestRedactionBodySchema,
  RetentionOverviewResponseSchema as M36RetentionOverviewResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/retention-governance-typebox";
// M36 WP 3.8 lifecycle review queue.
import {
  CloseReviewBodySchema as M36CloseReviewBodySchema,
  ListReviewItemsQuerySchema as M36ListReviewItemsQuerySchema,
  ReassignReviewBodySchema as M36ReassignReviewBodySchema,
  ReviewItemResponseSchema as M36ReviewItemResponseSchema,
  ReviewListResponseSchema as M36ReviewListResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/review-typebox";
// M36 role-based send (ADR-0081, PROPOSED).
import {
  AfterHoursLinesQuerySchema as M36AfterHoursLinesQuerySchema,
  AfterHoursLinesResponseSchema as M36AfterHoursLinesResponseSchema,
  RoleSendResolutionQuerySchema as M36RoleSendResolutionQuerySchema,
  RoleSendResolutionResponseSchema as M36RoleSendResolutionResponseSchema,
  RoleSendResponseSchema as M36RoleSendResponseSchema,
  SendRoleMessageBodySchema as M36SendRoleMessageBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/role-send-typebox";
// M36 WP 3.3 SBAR policy.
import {
  PutSbarPolicyBodySchema as M36PutSbarPolicyBodySchema,
  SbarPolicyResponseSchema as M36SbarPolicyResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/sbar-typebox";
import {
  CancelScheduledResponseSchema as M36CancelScheduledResponseSchema,
  CreateScheduledBodySchema as M36CreateScheduledBodySchema,
  RescheduleBodySchema as M36RescheduleBodySchema,
  ScheduledListQuerySchema as M36ScheduledListQuerySchema,
  ScheduledListResponseSchema as M36ScheduledListResponseSchema,
  ScheduledMessageViewSchema as M36ScheduledMessageViewSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/scheduled-send-typebox";
import {
  SearchMessagesQuerySchema as M36SearchMessagesQuerySchema,
  SearchMessagesResponseSchema as M36SearchMessagesResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/search-typebox";
// M36 WP 5.5 device and session manager (ADR-0083, PROPOSED).
import {
  DeviceListResponseSchema as M36DeviceListResponseSchema,
  DeviceRevokeResponseSchema as M36DeviceRevokeResponseSchema,
  SessionAdminListQuerySchema as M36SessionAdminListQuerySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/session-device-typebox";
// M36 WP 4.10 snooze and reminders.
import {
  ClearedResponseSchema as M36ClearedResponseSchema,
  ReminderBodySchema as M36ReminderBodySchema,
  ReminderListResponseSchema as M36ReminderListResponseSchema,
  ReminderResponseSchema as M36ReminderResponseSchema,
  SnoozeBodySchema as M36SnoozeBodySchema,
  SnoozeResponseSchema as M36SnoozeResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/snooze-reminder-typebox";
// M36 WP 3.4 communication tasks.
import {
  CloseTaskBodySchema as M36CloseTaskBodySchema,
  ConvertTaskBodySchema as M36ConvertTaskBodySchema,
  ConvertTaskResponseSchema as M36ConvertTaskResponseSchema,
  ListTasksQuerySchema as M36ListTasksQuerySchema,
  ReassignTaskBodySchema as M36ReassignTaskBodySchema,
  TaskDetailResponseSchema as M36TaskDetailResponseSchema,
  TaskListResponseSchema as M36TaskListResponseSchema,
  TaskResponseSchema as M36TaskResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/task-typebox";
// M36 WP 2.8 message templates & saved replies.
import {
  CreateTemplateBodySchema as M36CreateTemplateBodySchema,
  PutOverlayBodySchema as M36PutOverlayBodySchema,
  TemplateAdminResponseSchema as M36TemplateAdminResponseSchema,
  TemplateListResponseSchema as M36TemplateListResponseSchema,
  TemplateViewSchema as M36TemplateViewSchema,
  UpdateTemplateBodySchema as M36UpdateTemplateBodySchema,
} from "../../apps/backend/src/modules/36-messaging/routes/template-typebox";
// M36 WP 4.9 supervisor unacknowledged queue.
import {
  UnacknowledgedQuerySchema as M36UnacknowledgedQuerySchema,
  UnacknowledgedResponseSchema as M36UnacknowledgedResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/unacknowledged-typebox";
// M36 WP 4.1 urgent clinical message.
import {
  SendUrgentMessageBodySchema as M36SendUrgentMessageBodySchema,
  UrgentMessageOptionsResponseSchema as M36UrgentMessageOptionsResponseSchema,
  UrgentMessageResponseSchema as M36UrgentMessageResponseSchema,
} from "../../apps/backend/src/modules/36-messaging/routes/urgent-typebox";
// M38 Clinical Terminology Service — response DTOs (all M38-aliased).
// Merge these named imports into scripts/openapi/enrichments.ts. NOTE: an existing import already
// brings in `SearchQuerySchema as TerminologySearchQuerySchema` (line ~585) — keep that one; these
// are the added response/echo schemas. Request query/param schemas are reused from source.
import {
  AdminAttestationBodySchema as M38AdminAttestationBodySchema,
  AdminAttestationCreatedResponseSchema as M38AdminAttestationCreatedResponseSchema,
  AdminAttestationRevokedResponseSchema as M38AdminAttestationRevokedResponseSchema,
  AdminAttestationsQuerySchema as M38AdminAttestationsQuerySchema,
  AdminAttestationsResponseSchema as M38AdminAttestationsResponseSchema,
  AdminExtensionsQuerySchema as M38AdminExtensionsQuerySchema,
  AdminExtensionsResponseSchema as M38AdminExtensionsResponseSchema,
  AdminLoadBodySchema as M38AdminLoadBodySchema,
  AdminLoadResponseSchema as M38AdminLoadResponseSchema,
  AdminRefreshEmbeddingsResponseSchema as M38AdminRefreshEmbeddingsResponseSchema,
  AdminUploadBodySchema as M38AdminUploadBodySchema,
  AdminUploadResponseSchema as M38AdminUploadResponseSchema,
  AdminVersionsQuerySchema as M38AdminVersionsQuerySchema,
  AdminVersionsResponseSchema as M38AdminVersionsResponseSchema,
  AttributionsResponseSchema as M38AttributionsResponseSchema,
  ConceptResponseSchema as M38ConceptResponseSchema,
  DeprecationLookupResponseSchema as M38DeprecationLookupResponseSchema,
  ExpandQuerySchema as M38ExpandQuerySchema,
  ExpandResponseSchema as M38ExpandResponseSchema,
  ExtensionBodySchema as M38ExtensionBodySchema,
  ExtensionCreatedResponseSchema as M38ExtensionCreatedResponseSchema,
  IsMemberQuerySchema as M38IsMemberQuerySchema,
  LookupQuerySchema as M38LookupQuerySchema,
  MembershipResponseSchema as M38MembershipResponseSchema,
  RemediationQuerySchema as M38RemediationQuerySchema,
  RemediationResponseSchema as M38RemediationResponseSchema,
  ValidateQuerySchema as M38ValidateQuerySchema,
  ValidateResponseSchema as M38ValidateResponseSchema,
  ValueSetCatalogQuerySchema as M38ValueSetCatalogQuerySchema,
  ValueSetCatalogResponseSchema as M38ValueSetCatalogResponseSchema,
} from "../../apps/backend/src/modules/38-terminology/routes/terminology-typebox";
// M39 Consent & Authorization Management — OpenAPI enrichment import.
// Paste into scripts/openapi/enrichments.ts. Every symbol is M39-aliased. A LATER Object.assign block
// (m39-block.ts) re-covers ALL 27 M39 routes, so it wins over the existing partial M39 entries.
import {
  // ── response DTOs (mirror service.ts views, pinned by Conforms) ──
  ActivePrimaryDpoaResponseSchema as M39ActivePrimaryDpoaResponse,
  // ── request bodies + queries (the module's own validators) ──
  AddDpoaAgentBodySchema as M39AddDpoaAgentBody,
  AddRecipientBodySchema as M39AddRecipientBody,
  BereavementOutreachBodySchema as M39BereavementOutreachBody,
  CascadeRetryResponseSchema as M39CascadeRetryResponse,
  ConsentCatalogListResponseSchema as M39ConsentCatalogListResponse,
  ConsentDpoaAgentListResponseSchema as M39ConsentDpoaAgentListResponse,
  ConsentDpoaAgentResponseSchema as M39ConsentDpoaAgentResponse,
  ConsentEvalAuditQuerySchema as M39ConsentEvalAuditQuery,
  ConsentListResponseSchema as M39ConsentListResponse,
  ConsentRecipientListResponseSchema as M39ConsentRecipientListResponse,
  ConsentRecipientResponseSchema as M39ConsentRecipientResponse,
  ConsentRecordResponseSchema as M39ConsentRecordResponse,
  ConsentRenewalCycleListResponseSchema as M39ConsentRenewalCycleListResponse,
  ConsentTypeOverlayResponseSchema as M39ConsentTypeOverlayResponse,
  ConsentVersionChainResponseSchema as M39ConsentVersionChainResponse,
  CreateDraftBodySchema as M39CreateDraftBody,
  DelegatedAccessListResponseSchema as M39DelegatedAccessListResponse,
  EvalAuditQuerySchema as M39EvalAuditByPatientQuery,
  EvalAuditPageResponseSchema as M39EvalAuditPageResponse,
  ExpiringConsentsQuerySchema as M39ExpiringConsentsQuery,
  ExpiringConsentsResponseSchema as M39ExpiringConsentsResponse,
  PostMortemEligibilityListResponseSchema as M39PostMortemEligibilityListResponse,
  ReRenderReceiptResponseSchema as M39ReRenderReceiptResponse,
  RemoveRecipientBodySchema as M39RemoveRecipientBody,
  RenewBodySchema as M39RenewBody,
  RevokeBodySchema as M39RevokeBody,
  SignConsentBodySchema as M39SignConsentBody,
  SupersedeBodySchema as M39SupersedeBody,
  UpdateDpoaAgentBodySchema as M39UpdateDpoaAgentBody,
  UpdateDraftBodySchema as M39UpdateDraftBody,
  UpsertOverlayBodySchema as M39UpsertOverlayBody,
} from "../../apps/backend/src/modules/39-consent/routes/consent-typebox";
// M40 MDM response/request enrichment imports — every symbol M40-aliased to avoid colliding with
// the existing local `MdmSearchResponseSchema` / `MdmResolvedSummarySchema` consts in enrichments.ts.
// NOTE: `SearchQuerySchema as MdmSearchQuerySchema` is ALREADY imported near line 586 — reuse it,
// do not re-import.
import {
  BaaBodySchema as M40BaaBodySchema,
  MdmBaaCreatedResponseSchema as M40BaaCreatedResponseSchema,
  MdmBaaListResponseSchema as M40BaaListResponseSchema,
  GetOrCreateBodySchema as M40GetOrCreateBodySchema,
  MdmGetOrCreateResponseSchema as M40GetOrCreateResponseSchema,
  LicenseBodySchema as M40LicenseBodySchema,
  MdmLicenseRecordedResponseSchema as M40LicenseRecordedResponseSchema,
  MdmMergeApprovedResponseSchema as M40MergeApprovedResponseSchema,
  MdmMergeRequestsResponseSchema as M40MergeRequestsResponseSchema,
  NppesLookupBodySchema as M40NppesLookupBodySchema,
  MdmNppesLookupResponseSchema as M40NppesLookupResponseSchema,
  MdmNppesSyncLogResponseSchema as M40NppesSyncLogResponseSchema,
  MdmOverlayAppliedResponseSchema as M40OverlayAppliedResponseSchema,
  OverlayBodySchema as M40OverlayBodySchema,
  MdmPhysicianLicenseEvidenceCreatedResponseSchema as M40PhysicianLicenseEvidenceCreatedResponseSchema,
  PhysicianLicenseRevocationBodySchema as M40PhysicianLicenseRevocationBodySchema,
  PhysicianLicenseVerificationBodySchema as M40PhysicianLicenseVerificationBodySchema,
  MdmProvisionalPromotedResponseSchema as M40ProvisionalPromotedResponseSchema,
  RejectBodySchema as M40RejectBodySchema,
  MdmRelationshipsResponseSchema as M40RelationshipsResponseSchema,
  MdmResolvedResponseSchema as M40ResolvedResponseSchema,
  MdmSearchResponseSchema as M40SearchResponseSchema,
} from "../../apps/backend/src/modules/40-mdm/routes/mdm-typebox";

// Claim.MD's webhook delivery (https://api.claim.md/, Webhook Events, read 2026-11-05). Documentation of the VENDOR's
// shape only: the route HMACs the raw bytes and stores every signed body, valid or not (M23 claimmd-webhook/routes.ts).
const ClaimMdWebhookDeliveryDoc = Type.Object(
  {
    UTCTime: Type.Optional(Type.String()),
    acct_number: Type.Union([Type.String(), Type.Integer()]),
    remote_acct_number: Type.Optional(Type.String()),
    events: Type.Array(
      Type.Object(
        {
          eventid: Type.Union([Type.String(), Type.Integer()]),
          event_type: Type.String({
            description: "enroll | appeal | test (the list is not documented)",
          }),
          event_time: Type.Optional(Type.String()),
          event_data: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
        },
        { additionalProperties: true },
      ),
      { maxItems: 100 },
    ),
  },
  { additionalProperties: true },
);
const ClaimMdWebhookReceivedDoc = Type.Object({ received: Type.Integer({ minimum: 0 }) });

// M36 service view shapes (packages/messaging/src/interfaces/route-service.ts + provider.ts). The
// routes return TS service results (not TypeBox), so the response shapes are declared here for the client.
const _ChannelSummarySchema = Type.Object({
  channelId: Type.String(),
  kind: Type.String(),
  title: Type.Union([Type.String(), Type.Null()]),
  subjectId: Type.Union([Type.String(), Type.Null()]),
  archivedAt: Type.Union([Type.String(), Type.Null()]),
  unreadCount: Type.Integer(),
});
const _ResolvedMessageSchema = Type.Object({
  messageId: Type.String(),
  channelId: Type.String(),
  authorUserId: Type.Union([Type.String(), Type.Null()]),
  body: Type.String(),
  bodyKind: Type.String(),
  createdAt: Type.String(),
  parentMessageId: Type.Union([Type.String(), Type.Null()]),
});
const _AlertInboxItemSchema = Type.Object({
  alertId: Type.String(),
  eventType: Type.String(),
  category: Type.String(),
  severity: Type.String(),
  summary: Type.String(),
  deepLink: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  deliveryStatus: Type.Union([
    Type.Literal("delivered"),
    Type.Literal("partial"),
    Type.Literal("failed"),
    Type.Literal("pending"),
  ]),
});

// M38 search returns { results: ResolvedConcept[], mode, asOf }. The concept summary (the fields the
// admin table needs) is declared here; `properties` (a per-system union) is omitted from the client type.
const ConceptSummarySchema = Type.Object({
  systemId: Type.String(),
  code: Type.String(),
  display: Type.String(),
  status: Type.Union([Type.Literal("active"), Type.Literal("deprecated"), Type.Literal("retired")]),
  effectiveDate: Type.String(),
  endDate: Type.Union([Type.String(), Type.Null()]),
});
const TerminologySearchResponseSchema = Type.Object({
  results: Type.Array(ConceptSummarySchema),
  mode: Type.String(),
  asOf: Type.Union([Type.String(), Type.Null()]),
});

// M40 search returns MdmResolved<K>[] (canonical base + status). The route returns `{ results }`
// untyped, so the common resolved-summary shape is declared here for the client (UI reads the base
// fields; the server may send richer per-kind canonical fields).
const MdmResolvedSummarySchema = Type.Object({
  id: Type.String(),
  status: Type.Union([
    Type.Literal("active"),
    Type.Literal("deactivated"),
    Type.Literal("provisional"),
  ]),
  canonical: Type.Object({
    id: Type.String(),
    identifierType: Type.String(),
    identifierValue: Type.Union([Type.String(), Type.Null()]),
    displayName: Type.String(),
  }),
});
const _MdmSearchResponseSchema = Type.Object({ results: Type.Array(MdmResolvedSummarySchema) });

// M2 Identity routes validate via a manual parse() (no route-level TypeBox file), so their request/
// response schemas are declared here to type the client. Mirrors the wire shapes in
// apps/backend/src/modules/02-identity/routes/identity-routes.ts (toView / readString).
const _MembershipViewSchema = Type.Object({
  membershipId: Type.String(),
  userId: Type.String(),
  organizationId: Type.String(),
  organizationName: Type.String(),
  status: Type.Union([
    Type.Literal("pending"),
    Type.Literal("active"),
    Type.Literal("suspended"),
    Type.Literal("revoked"),
  ]),
  isAdmin: Type.Boolean(),
  defaultLocationIds: Type.Array(Type.String()),
  // Wrapped-user identity joined in by the live repo (FB-T12). Account status drives the "locked" KPI.
  displayName: Type.Union([Type.String(), Type.Null()]),
  email: Type.Union([Type.String(), Type.Null()]),
  lastLoginAt: Type.Union([Type.String(), Type.Null()]),
  accountStatus: Type.Union([
    Type.Literal("created"),
    Type.Literal("active"),
    Type.Literal("suspended"),
    Type.Literal("deactivated"),
    Type.Null(),
  ]),
});

// The authenticated actor's role/membership context (FB-T15, M2↔M3 enrichment). Mirrors the
// `GET /api/v1/auth/context` wire shape in identity-routes.ts — the shell reflects these
// server-resolved roles/permissions for Role-Home + nav gating (the server stays the enforcer).
const _ActorContextSchema = Type.Object({
  userId: Type.String(),
  organizationId: Type.Union([Type.String(), Type.Null()]),
  organizationName: Type.Union([Type.String(), Type.Null()]),
  membershipId: Type.Union([Type.String(), Type.Null()]),
  displayName: Type.Union([Type.String(), Type.Null()]),
  roles: Type.Array(Type.String()),
  isAdmin: Type.Boolean(),
  permissions: Type.Array(Type.String()),
});

// Step-up qualifying factors (W-M2-11 / D9): only webauthn + totp; SMS is excluded by design.
const _StepUpFactorSchema = Type.Union([Type.Literal("webauthn"), Type.Literal("totp")]);

// M6 Admission routes validate via a manual parse() (the route-level TypeBox covers request bodies,
// not the wire response shapes), so the read responses are declared here to type the Track B screens
// (M6-T12). Mirrors AdmissionRouteService's SummaryRow / AdmissionDetail / Page<T>
// (apps/backend/src/modules/06-admission/routes/service.ts).
const AdmissionSummaryRowSchema = Type.Object({
  id: Type.String(),
  state: Type.String(),
  version: Type.Integer(),
});
const _ComplianceListQuerySchema = Type.Object({
  state: Type.Optional(Type.String()),
  cursor: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer()),
});
const _AdmissionPageResponseSchema = Type.Object({
  items: Type.Array(AdmissionSummaryRowSchema),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
});
const _AdmissionListResponseSchema = Type.Object({ items: Type.Array(AdmissionSummaryRowSchema) });

// M7 Care Plan (IPOC) read responses are declared by the M07 block below, which imports the ROUTE-LEVEL
// TypeBox (`CarePlanDetailResponseSchema` et al.) rather than restating it. A hand-written mirror of the
// same three responses used to sit here and was superseded by that block — a later `Object.assign` wins —
// so it published nothing and nobody noticed it had drifted. It declared
// `requiredSignerSet: Type.Array(Type.String())` while the wire has always sent `{ role, count }`, which
// is the shape both M7 SCREENS then copied: the IDG signature checklist compared an object to a role
// string and passed the object to `cap()` (→ `s.replace`, a throw) the moment a version carried a
// non-empty signer set (#91). A superseded schema is worse than a wrong one, because it is wrong
// somewhere a reader will still find it and right nowhere anything checks.

// M8 Encounters & Visit Notes (Track B — Encounter Read / Cosignature Queue / My Drafts, M8-T12). M8's
// routes are not auto-mounted into the contract yet (the write routes keep route-level TypeBox bodies),
// so the read responses are declared here to type the Track B screens. Mirrors EncounterView /
// listEncounters / cosignatureQueue / myDrafts / getCosignature projections
// (apps/backend/src/modules/08-encounters/routes/service.ts). The UI reads only the fields it renders.
const EncounterViewDtoSchema = Type.Object({
  id: Type.String(),
  organizationId: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  visitId: Type.Union([Type.String(), Type.Null()]),
  encounterType: Type.String(),
  discipline: Type.String(),
  serviceDate: Type.String(),
  status: Type.String(),
  lateEntryTier: Type.String(),
  version: Type.Integer(),
  authoredByUserId: Type.String(),
  isF2f: Type.Boolean(),
  signedAt: Type.Union([Type.String(), Type.Null()]),
  cosignedAt: Type.Union([Type.String(), Type.Null()]),
});
const _EncounterListResponseSchema = Type.Object({
  encounters: Type.Array(EncounterViewDtoSchema),
});
const _CosignatureReadResponseSchema = Type.Object({
  status: Type.Union([Type.String(), Type.Null()]),
});

// M9 Clinical Assessments Suite (Track B — Assessment Timeline / Per-scale Trend / Significant-change
// Inbox / Assessment Summary / Scale-license Registry / Scale-policy Editor, M9-T07). Read responses
// only; the write routes keep their route-level TypeBox request bodies (already in the contract). The
// UI reads only the fields it renders; the server may send richer rows. SUD-flagged rows are redacted
// SERVER-side (§7.6) — `redacted: true` is the only signal the client sees. Mirrors AssessmentRouteService's
// AssessmentView / SignificantChangeView / ScaleLicenseView / ScalePolicyView + ScaleSeries projections
// (apps/backend/src/modules/09-assessments/routes/service.ts).
const AssessmentViewDtoSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  scaleType: Type.String(),
  score: Type.Union([Type.Number(), Type.Null()]),
  scoreInterpretation: Type.Union([Type.String(), Type.Null()]),
  capturedAt: Type.String(),
  capturedByDiscipline: Type.String(),
  cosignRequired: Type.Boolean(),
  cosignedAt: Type.Union([Type.String(), Type.Null()]),
  sudContext: Type.Boolean(),
  status: Type.String(),
  redacted: Type.Boolean(),
  version: Type.Integer(),
});
const _AssessmentListResponseSchema = Type.Object({
  assessments: Type.Array(AssessmentViewDtoSchema),
});
const _AssessmentSummaryResponseSchema = Type.Object({
  patientId: Type.String(),
  latest: Type.Array(AssessmentViewDtoSchema),
});
const _ScaleSeriesResponseSchema = Type.Object({
  scaleType: Type.String(),
  patientId: Type.String(),
  from: Type.String(),
  to: Type.String(),
  points: Type.Array(
    Type.Object({
      assessmentId: Type.String(),
      capturedAt: Type.String(),
      score: Type.Union([Type.Number(), Type.Null()]),
      scoreInterpretation: Type.Union([Type.String(), Type.Null()]),
      significantChange: Type.Boolean(),
    }),
  ),
});
const _SignificantChangeListResponseSchema = Type.Object({
  events: Type.Array(
    Type.Object({
      id: Type.String(),
      assessmentId: Type.String(),
      priorAssessmentId: Type.Union([Type.String(), Type.Null()]),
      ruleId: Type.String(),
      status: Type.String(),
      severity: Type.String(),
    }),
  ),
});
const _ScaleLicenseListResponseSchema = Type.Object({
  licenses: Type.Array(
    Type.Object({
      id: Type.String(),
      scaleType: Type.String(),
      vendor: Type.String(),
      effectiveDate: Type.String(),
      expiresAt: Type.String(),
      seats: Type.Union([Type.Integer(), Type.Null()]),
      status: Type.String(),
    }),
  ),
});
const _ScalePolicyListResponseSchema = Type.Object({
  policies: Type.Array(Type.Object({ scaleType: Type.String(), enabled: Type.Boolean() })),
});
// The per-scale series window (§4.1 `/scales/:scaleType/series` — from/to ISO instants, the trend window).
const _ScaleSeriesQuerySchema = Type.Object({ from: Type.String(), to: Type.String() });

// ── M10 HOPE Engine read DTOs (Track B, M10-T08) ───────────────────────────────────────────────────
// Mirror HopeRouteService's view projections (apps/backend/src/modules/10-hope/routes/service.ts). The UI
// reads only the fields it renders; the server is authoritative for J2051/late/snapshot. The §4.10 iQIES
// submission lifecycle surfaces as read-only status here; the recording modal (writes) keeps its route-level
// TypeBox request bodies (already in the contract).
const HopeScheduleViewSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  rfaKind: Type.String(),
  status: Type.String(),
  windowOpensAt: Type.String(),
  windowClosesAt: Type.String(),
  lateDeadlineAt: Type.String(),
  generatedBy: Type.String(),
  completedByAssessmentId: Type.Union([Type.String(), Type.Null()]),
});
const HopeAssessmentViewSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  rfaKind: Type.String(),
  status: Type.String(),
  targetDate: Type.String(),
  authorDiscipline: Type.String(),
  j2051MaxSeverity: Type.Union([Type.String(), Type.Null()]),
  j2051TriggerFired: Type.Boolean(),
  wasLate: Type.Boolean(),
  signedAt: Type.Union([Type.String(), Type.Null()]),
  signedBy: Type.Union([Type.String(), Type.Null()]),
  correctsAssessmentId: Type.Union([Type.String(), Type.Null()]),
  supersededByAssessmentId: Type.Union([Type.String(), Type.Null()]),
  snapshot: Type.Union([
    Type.Record(Type.String(), Type.Union([Type.Number(), Type.Null()])),
    Type.Null(),
  ]),
  version: Type.Integer(),
});
const HopeSfvViewSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  triggeringAssessmentId: Type.String(),
  status: Type.String(),
  triggeredAt: Type.String(),
  dueAt: Type.String(),
  completingAssessmentId: Type.Union([Type.String(), Type.Null()]),
});
const HopeSubmissionViewSchema = Type.Object({
  id: Type.String(),
  providerEntityId: Type.String(),
  submissionPeriod: Type.String(),
  status: Type.String(),
  itemCount: Type.Integer(),
  acceptedCount: Type.Integer(),
  rejectedCount: Type.Integer(),
  transmittedAt: Type.Union([Type.String(), Type.Null()]),
  acceptedAt: Type.Union([Type.String(), Type.Null()]),
});
const _HopeComplianceViewSchema = Type.Object({
  providerEntityId: Type.Union([Type.String(), Type.Null()]),
  hopeOnTimeRate: Type.Number(),
  sfvOnTimeRate: Type.Number(),
  submissionAcceptanceRate: Type.Number(),
});
const _HopeValidationResponseSchema = Type.Object({
  assessmentId: Type.String(),
  findings: Type.Array(
    Type.Object({ ruleId: Type.String(), severity: Type.String(), message: Type.String() }),
  ),
});
const _HopeScheduleListResponseSchema = Type.Object({
  schedules: Type.Array(HopeScheduleViewSchema),
});
const _HopeAssessmentListResponseSchema = Type.Object({
  assessments: Type.Array(HopeAssessmentViewSchema),
});
const _HopeSfvListResponseSchema = Type.Object({ sfvs: Type.Array(HopeSfvViewSchema) });
const _HopeSubmissionListResponseSchema = Type.Object({
  submissions: Type.Array(HopeSubmissionViewSchema),
});
const _HopeScheduleListQuerySchema = Type.Object({
  patientId: Type.Optional(Type.String()),
  status: Type.Optional(Type.String()),
  rfaKind: Type.Optional(Type.String()),
});
const _HopeSfvWorklistQuerySchema = Type.Object({ state: Type.Optional(Type.String()) });
const _HopeSubmissionListQuerySchema = Type.Object({
  providerEntityId: Type.Optional(Type.String()),
});
const _HopeDashboardQuerySchema = Type.Object({ providerEntityId: Type.Optional(Type.String()) });

// ── M11 Orders read DTOs (Track B, M11-T08) ────────────────────────────────────────────────────────
// Mirror OrderRouteService's view projections (apps/backend/src/modules/11-orders/routes/service.ts —
// OrderView / StandingOrderView / VerbalPolicyView). The UI reads only the fields it renders; the server is
// authoritative for the §2.2 D2 lifecycle status, the §2.3 verbal deadline, and the transmission/results
// state. The write surfaces (draft modal, sign step-up, cosign, discontinue, standing-order admin) keep
// their route-level TypeBox request bodies (already in the contract); only the read responses are enriched.
const OrderViewSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  kind: Type.String(),
  status: Type.String(),
  priority: Type.String(),
  version: Type.Integer(),
  drafterMembershipId: Type.String(),
  drafterDiscipline: Type.String(),
  orderingPhysicianMdmId: Type.String(),
  cosignRequired: Type.Boolean(),
  cosignStatus: Type.Union([Type.Literal("pending"), Type.Literal("attached"), Type.Null()]),
  transmissionStatus: Type.String(),
  resultsStatus: Type.String(),
  verbalDeadlineAt: Type.Union([Type.String(), Type.Null()]),
  discontinuationReason: Type.Union([Type.String(), Type.Null()]),
  replacesOrderId: Type.Union([Type.String(), Type.Null()]),
  triggeringAssessmentId: Type.Union([Type.String(), Type.Null()]),
  triggeringHopeAssessmentId: Type.Union([Type.String(), Type.Null()]),
  signedAt: Type.Union([Type.String(), Type.Null()]),
  signedBy: Type.Union([Type.String(), Type.Null()]),
  completedAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});
const StandingOrderViewSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  kind: Type.String(),
  cadence: Type.String(),
  status: Type.String(),
  nextSpawnAt: Type.Union([Type.String(), Type.Null()]),
  spawnCount: Type.Integer(),
  maxSpawns: Type.Union([Type.Integer(), Type.Null()]),
});
const _VerbalPolicyViewSchema = Type.Object({
  windowHours: Type.Integer(),
  businessHoursOnly: Type.Boolean(),
  lpnCosignRequiredKinds: Type.Array(Type.String()),
  npCosignRequiredKinds: Type.Array(Type.String()),
  platformFloorWindowHours: Type.Integer(),
  policyVersion: Type.String(),
});
const _OrderListResponseSchema = Type.Object({ orders: Type.Array(OrderViewSchema) });
const _StandingOrderListResponseSchema = Type.Object({
  standingOrders: Type.Array(StandingOrderViewSchema),
});

// ── M12 DoseSpot prescribing read DTOs (Track B, M12-T09) ──────────────────────────────────────────
// Mirror MedicationOrderRouteService's view projections (apps/backend/src/modules/12-dosespot/routes/
// service.ts — MedicationOrderView / RefillRequestView / PrescriberRosterView / RefillInboxPolicyView /
// ControlledSubstancePolicyView). The UI reads only the fields it renders; the SERVER is authoritative for
// the §2.2 D2 medication-order lifecycle status, the §2.7 D9 refill state, the controlled-substance / EPCS
// posture, and every scope (RLS + ABAC). The write surfaces (the prescribe modal, the sign / sign-controlled
// step-up, verbal / cosign / discontinue / correct / refill-decide / roster / policy mutations) keep their
// route-level TypeBox request bodies (already in the contract); only the read responses are enriched.
const MedicationOrderViewSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  medClass: Type.String(),
  status: Type.String(),
  drugName: Type.String(),
  strength: Type.String(),
  doseForm: Type.String(),
  route: Type.String(),
  rxnormRxcui: Type.Union([Type.String(), Type.Null()]),
  ndc: Type.Union([Type.String(), Type.Null()]),
  version: Type.Integer(),
  prescriberMembershipId: Type.String(),
  prescriberDiscipline: Type.String(),
  prescribingPhysicianMdmId: Type.String(),
  dispensingPharmacyMdmId: Type.Union([Type.String(), Type.Null()]),
  isControlledSubstance: Type.Boolean(),
  deaSchedule: Type.Union([Type.String(), Type.Null()]),
  cosignRequired: Type.Boolean(),
  cosignStatus: Type.Union([Type.Literal("pending"), Type.Literal("attached"), Type.Null()]),
  refillsRemaining: Type.Integer(),
  derivedFromRefillId: Type.Union([Type.String(), Type.Null()]),
  replacesMedicationOrderId: Type.Union([Type.String(), Type.Null()]),
  signedAt: Type.Union([Type.String(), Type.Null()]),
  signedBy: Type.Union([Type.String(), Type.Null()]),
  transmittedAt: Type.Union([Type.String(), Type.Null()]),
  discontinuedAt: Type.Union([Type.String(), Type.Null()]),
  discontinuationReason: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});
const RefillRequestViewSchema = Type.Object({
  id: Type.String(),
  patientId: Type.String(),
  sourceMedicationOrderId: Type.String(),
  status: Type.String(),
  requestedAt: Type.String(),
  prescriberMembershipId: Type.Union([Type.String(), Type.Null()]),
  resultingMedicationOrderId: Type.Union([Type.String(), Type.Null()]),
});
const PrescriberRosterViewSchema = Type.Object({
  membershipId: Type.String(),
  enrolled: Type.Boolean(),
  deaAuthorizedSchedules: Type.Array(Type.String()),
  ial2Status: Type.String(),
});
const _RefillInboxPolicyViewSchema = Type.Object({
  slaWarnHours: Type.Integer(),
  slaCriticalHours: Type.Integer(),
  platformFloorWarnHours: Type.Integer(),
  platformFloorCriticalHours: Type.Integer(),
});
const _ControlledSubstancePolicyViewSchema = Type.Object({
  scheduleIiMaxRefills: Type.Integer(),
  scheduleIiiToVMaxRefills: Type.Integer(),
  epcsCertificationStatus: Type.String(),
});
const _MedicationOrderListResponseSchema = Type.Object({
  orders: Type.Array(MedicationOrderViewSchema),
});
const _MedicationOrderListQuerySchema = Type.Object({
  patientId: Type.Optional(Type.String()),
  prescriberId: Type.Optional(Type.String()),
  medClass: Type.Optional(Type.String()),
  status: Type.Optional(Type.String()),
});
const _MedicationHistoryListResponseSchema = Type.Object({
  records: Type.Array(
    Type.Object({ id: Type.String(), drugName: Type.String(), source: Type.String() }),
  ),
});
const _RefillListResponseSchema = Type.Object({ refills: Type.Array(RefillRequestViewSchema) });
const _PrescriberRosterListResponseSchema = Type.Object({
  prescribers: Type.Array(PrescriberRosterViewSchema),
});
const _TransmissionStatusResponseSchema = Type.Object({
  orderId: Type.String(),
  status: Type.String(),
  retryHistory: Type.Array(
    Type.Object({
      attempt: Type.Integer(),
      at: Type.String(),
      errorClass: Type.Union([Type.String(), Type.Null()]),
    }),
  ),
});

export interface RouteEnrichment {
  /** JSON request body schema (a TypeBox schema reused from the route's validator). */
  body?: TSchema;
  /** Query-string schema (a TypeBox object; each property → one `in: query` parameter). */
  query?: TSchema;
  /** Typed 2xx response body schema, when known. */
  response?: TSchema;
  /** Actual success response media type; defaults to application/json. */
  responseContentType?: string;
  /**
   * Request headers the route's pre-handlers require or read (e.g. `Idempotency-Key`,
   * `If-Match`) — each becomes an `in: header` OpenAPI parameter. Reused literally by
   * `emit.ts`; keep the header name in its canonical casing (matched case-insensitively
   * by clients/servers, but kept stable here for doc readability).
   */
  headers?: Record<string, { required?: boolean; description?: string }>;
  /** The route's actual success status code (`reply.code(...)`). Default 200 when omitted. */
  status?: 200 | 201 | 202 | 204;
  /** Other success codes returning the same response schema (for routes whose create/update paths differ). */
  additionalSuccessStatuses?: readonly (200 | 201 | 202 | 204)[];
  /** Human summary for the operation. */
  summary?: string;
}

// Shared header specs for the two concurrency pre-handlers (`requireIdempotencyKey`/`requireIfMatch`,
// TASK-020) — reused literally on every route that mounts them so the contract and the guard never drift.
const IDEMPOTENCY_KEY_HEADER: RouteEnrichment["headers"] = {
  "Idempotency-Key": {
    required: true,
    description:
      "Client-generated key (1-128 chars). A retried request with the same key + body returns the cached result instead of re-executing (§4.1.1). The same key with a different body is 409 IDEMPOTENCY_CONFLICT. A duplicate that arrives while the first request is still running is 409 IDEMPOTENCY_IN_FLIGHT: keep the key and retry with the SAME key for at most 15 minutes (renewing it would start a second write). A claim still pending after 15 minutes answers 409 IDEMPOTENCY_KEY_STUCK: the first request's outcome is unknown, so do not retry with this key and do not assume it failed; read the resource to see whether the change was applied, and use a new key only if it was not.",
  },
};
const IF_MATCH_HEADER: RouteEnrichment["headers"] = {
  "If-Match": {
    required: true,
    description:
      "The row version the caller last read. Missing fails with 428 IF_MATCH_REQUIRED; a stale value with 409 STALE_VERSION (System Design §6.2).",
  },
};
/** M8 findings (ADLs, nutrition): `If-Match` is OPTIONAL there — the `version` last read (0 = no record yet), checked against the stored record. */
const FINDINGS_IF_MATCH_HEADER: RouteEnrichment["headers"] = {
  "If-Match": {
    required: false,
    description:
      "Optional precondition: the `version` last read from this record (also the `ETag` of every GET and PUT response; 0 when no record exists yet). A PUT replaces the whole record, so a stale value is refused with 409 STALE_VERSION and nothing is written; absent, the PUT is unconditioned. A value that is not an integer (quotes and a weak prefix are tolerated) is 400.",
  },
};
const IDEMPOTENCY_AND_IF_MATCH_HEADERS: RouteEnrichment["headers"] = {
  ...IDEMPOTENCY_KEY_HEADER,
  ...IF_MATCH_HEADER,
};
/** M35 plan editor: a write on an existing plan version pins the `updatedAt` the operator read. */
const PRICING_PLAN_PIN_HEADERS: RouteEnrichment["headers"] = {
  ...IDEMPOTENCY_KEY_HEADER,
  "If-Match": {
    required: true,
    description:
      'The plan\'s `updatedAt` (UTC ISO timestamp) as the operator read it; 428 IF_MATCH_REQUIRED without one, and a plan changed since is refused with 409 PRICING_PLAN_CHANGED carrying its current value in the error details as {field: "currentUpdatedAt", message: <timestamp>}.',
  },
};

/** `METHOD /path` → enrichment. Keys MUST match a scanned route (openapi:check enforces). */
export const ROUTE_ENRICHMENTS: Record<string, RouteEnrichment> = {
  // ── M35 Subscription Billing (§4.1 tenant + §4.2 platform-ops + §4.3 webhook). 55 routes; every one
  // ships its request/response contract (subscription-typebox.ts) so the generated client is fully typed
  // and the new-module deficit floor stays 0. Money is INTEGER CENTS; no PHI (§8.5).
  "GET /api/v1/plans": { response: M35PlanCatalogListResponseDto, summary: "List active plans" },
  "GET /api/v1/subscription": {
    response: M35SubscriptionResponseDto,
    summary: "Read current subscription",
  },
  "POST /api/v1/subscription": {
    body: M35CreateSubscriptionBody,
    response: M35SubscriptionResponseDto,
    summary: "Create subscription",
  },
  "PATCH /api/v1/subscription": {
    body: M35ChangePlanBody,
    response: M35SubscriptionResponseDto,
    summary: "Change plan",
  },
  "POST /api/v1/subscription/apply_promo": {
    body: M35ApplyPromoBody,
    response: M35PromoApplicationDto,
    summary: "Apply promo code",
  },
  "GET /api/v1/payment_methods": {
    response: M35PaymentMethodListResponseDto,
    summary: "List payment methods",
  },
  "POST /api/v1/payment_methods/attach": {
    body: M35AttachPaymentMethodBody,
    response: M35PaymentMethodDto,
    summary: "Attach payment method",
  },
  "PATCH /api/v1/payment_methods/:id/set_default": {
    response: M35PaymentMethodDto,
    summary: "Set default payment method",
  },
  "DELETE /api/v1/payment_methods/:id": {
    response: M35AckResponseDto,
    summary: "Detach payment method",
  },
  "GET /api/v1/invoices": {
    query: M35ListQuery,
    response: M35InvoiceListResponseDto,
    summary: "List invoices",
  },
  "GET /api/v1/invoices/:id": { response: M35InvoiceDetailDto, summary: "Read invoice detail" },
  "GET /api/v1/invoices/:id/hosted_url": {
    response: M35RedirectUrlDto,
    summary: "Stripe-hosted invoice url",
  },
  "GET /api/v1/invoices/:id/pdf": { response: M35RedirectUrlDto, summary: "Invoice PDF url" },
  "GET /api/v1/usage/current": {
    response: M35UsageCurrentResponseDto,
    summary: "Current-period usage",
  },
  "GET /api/v1/usage/history": {
    query: M35ListQuery,
    response: M35UsageHistoryResponseDto,
    summary: "Historical usage",
  },
  "GET /api/v1/billing/status": {
    response: M35BillingStatusDto,
    summary: "Lightweight billing status",
  },
  "GET /api/admin/plans": {
    response: M35PlanAdminListResponseDto,
    summary: "List all plans (admin)",
  },
  "GET /api/admin/plans/:id": { response: M35PlanAdminDto, summary: "Read a plan (admin)" },
  "POST /api/admin/plans": {
    body: M35CreatePlanBody,
    response: M35PlanAdminDto,
    summary: "Create draft plan",
  },
  "PATCH /api/admin/plans/:id": {
    body: M35UpdatePlanBody,
    response: M35PlanAdminDto,
    summary: "Update draft plan",
  },
  "POST /api/admin/plans/:id/meters": {
    body: M35AddMeterBody,
    response: M35MeterAdminDto,
    summary: "Add meter",
  },
  "PATCH /api/admin/plans/:id/meters/:meterId": {
    body: M35UpdateMeterBody,
    response: M35MeterAdminDto,
    summary: "Update meter",
  },
  "GET /api/admin/subscriptions": {
    query: M35AdminSubscriptionListQuery,
    response: M35SubscriptionAdminListResponseDto,
    summary: "List subscriptions (admin)",
  },
  "GET /api/admin/subscriptions/:id": {
    response: M35SubscriptionAdminResponseDto,
    summary: "Read any subscription",
  },
  "POST /api/admin/subscriptions/:id/pause": {
    body: M35PauseSubscriptionBody,
    response: M35SubscriptionAdminResponseDto,
    summary: "Pause subscription",
  },
  // ADR-0110 — the claims-billing add-on (platform-ops).
  "GET /api/admin/addons": {
    response: M35AddonListResponseDto,
    summary: "List the add-on catalog (admin)",
  },
  "GET /api/admin/subscriptions/:id/addons": {
    response: M35SubscriptionAddonListResponseDto,
    summary: "List a subscription's add-ons (admin)",
  },
  "POST /api/admin/subscriptions/:id/addons": {
    body: M35GrantAddonBody,
    response: M35SubscriptionAddonDto,
    summary: "Grant or start a trial of an add-on",
  },
  "POST /api/admin/subscriptions/:id/addons/:addonId/cancel": {
    response: M35SubscriptionAddonDto,
    summary: "Cancel an add-on",
  },
  // Slice 2 (tenant pricing) — the census_banded plan editor (platform billing roles).
  "GET /api/admin/pricing/defaults": {
    response: M35PricingDefaultsDto,
    summary:
      "Default census band thresholds: the five bands 0, 10, 17, 26 and 30 (a form's starting point, never a price)",
  },
  "GET /api/admin/pricing/plans": {
    response: M35PricingPlanListDto,
    summary: "List every census-banded plan version (drafts and archived included)",
  },
  "GET /api/admin/pricing/plans/:id": {
    response: M35PricingPlanDto,
    summary: "Read one census-banded plan version",
  },
  "POST /api/admin/pricing/plans": {
    body: M35CreatePricingPlanBody,
    response: M35PricingPlanDto,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    summary: "Create a draft plan (version 1 of a new family)",
  },
  "PUT /api/admin/pricing/plans/:id": {
    body: M35ReplacePricingDraftBody,
    response: M35PricingPlanDto,
    headers: PRICING_PLAN_PIN_HEADERS,
    summary: "Replace a draft plan's prices and bands",
  },
  "POST /api/admin/pricing/plans/:id/publish": {
    body: M35PricingReasonBody,
    response: M35PricingPlanDto,
    headers: PRICING_PLAN_PIN_HEADERS,
    summary: "Publish a draft plan; its prices are frozen from then on",
  },
  "POST /api/admin/pricing/plans/:id/new-version": {
    body: M35PricingReasonBody,
    response: M35PricingPlanDto,
    headers: PRICING_PLAN_PIN_HEADERS,
    status: 201,
    summary: "Copy a published or archived plan into a new draft version",
  },
  "POST /api/admin/pricing/plans/:id/archive": {
    body: M35PricingReasonBody,
    response: M35PricingPlanDto,
    headers: PRICING_PLAN_PIN_HEADERS,
    summary: "Archive a published plan; subscriptions on it keep their price",
  },
  // Slice 2 — onboarding step 2 (platform operations).
  "GET /api/v1/platform/pricing/plans": {
    response: M35PricingPlanListDto,
    summary: "The published, current plan versions an operator may sign",
  },
  "POST /api/v1/platform/pricing/preview": {
    body: M35PricePreviewBody,
    response: M35PricePreviewDto,
    summary:
      "Price a plan for entered staff, census, collections and billing service mode (no write); a planned go-live date prices the first month by the days live",
  },
  "GET /api/v1/platform/tenants/:orgSlug/subscription": {
    response: M35PlatformPricingDto,
    summary:
      "A tenant's signed contract and statements (platform; writes a read-audit row naming the operator)",
  },
  "POST /api/v1/platform/tenants/:orgSlug/subscription": {
    body: M35CreateTenantContractBody,
    response: M35CreateTenantContractResponseDto,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    summary:
      "Onboarding step 2: sign the tenant onto a plan version and settle the plan_contract step",
  },
  "PUT /api/v1/platform/tenants/:orgSlug/subscription/billing-service-mode": {
    body: M35SetBillingServiceModeBody,
    response: M35PlatformContractDto,
    headers: IDEMPOTENCY_KEY_HEADER,
    summary:
      "Change a tenant's billing service mode (none, billing_software, managed_billing); it takes effect from the 1st of the next month, immediately only while onboarding with no statement yet. A tenant that bills outside ChartWarden stays on none: any other mode for it is a 409 BILLING_MODE_REQUIRES_NONE_WHILE_OUTSIDE (the operator names the mode when switching it to a clearinghouse instead)",
  },
  "GET /api/v1/subscription/pricing": {
    response: M35TenantPricingDto,
    summary: "The tenant's own plan terms and latest statement (read-only)",
  },
  "POST /api/admin/subscriptions/:id/apply_promo": {
    body: M35ApplyPromoBody,
    response: M35PromoApplicationDto,
    summary: "Apply promo (admin)",
  },
  "POST /api/admin/subscriptions/:id/revoke_promo": {
    body: M35RevokePromoBody,
    response: M35AckResponseDto,
    summary: "Revoke applied promo",
  },
  "GET /api/admin/dunning": {
    query: M35DunningListQuery,
    response: M35DunningListResponseDto,
    summary: "List subscriptions in dunning (admin)",
  },
  "POST /api/admin/refunds": {
    body: M35RequestRefundBody,
    response: M35RefundDto,
    summary: "Request refund",
  },
  "POST /api/admin/refunds/:id/deny": {
    body: M35DenyRefundBody,
    response: M35RefundDto,
    summary: "Deny refund",
  },
  "GET /api/admin/refunds": {
    query: M35ListQuery,
    response: M35RefundListResponseDto,
    summary: "List refunds",
  },
  "GET /api/admin/refunds/:id": { response: M35RefundDto, summary: "Read a refund (admin)" },
  "GET /api/admin/promos": { response: M35PromoListResponseDto, summary: "List promos" },
  "GET /api/admin/promos/:id": { response: M35PromoDto, summary: "Read a promo (admin)" },
  "POST /api/admin/promos": {
    body: M35CreatePromoBody,
    response: M35PromoDto,
    summary: "Create promo",
  },
  "PATCH /api/admin/promos/:id": {
    body: M35UpdatePromoBody,
    response: M35PromoDto,
    summary: "Update promo",
  },
  "POST /api/admin/promos/:id/deactivate": { response: M35PromoDto, summary: "Deactivate promo" },
  "GET /api/admin/revenue/snapshots": {
    query: M35ListQuery,
    response: M35RevenueSnapshotListResponseDto,
    summary: "List MRR/ARR snapshots",
  },
  "GET /api/admin/revenue/current": {
    response: M35CurrentRevenueResponseDto,
    summary: "Live MRR estimate",
  },
  "POST /api/admin/revenue/snapshots/compute": {
    response: M35RevenueSnapshotDto,
    summary: "Recompute MRR/ARR",
  },
  "GET /api/admin/usage/:organizationId/current": {
    response: M35AdminUsageCurrentResponseDto,
    summary: "Tenant usage drill-down",
  },
  "GET /api/admin/webhooks/stripe/recent": {
    query: M35ListQuery,
    response: M35WebhookReceiptListResponseDto,
    summary: "Recent webhook receipts",
  },
  "POST /api/admin/webhooks/stripe/replay/:eventId": {
    response: M35AckResponseDto,
    summary: "Replay a webhook",
  },
  "POST /api/v1/webhooks/stripe": { summary: "Inbound Stripe webhook (HMAC-verified)" },
  "POST /api/v1/webhooks/claimmd/test": {
    summary: "Inbound Claim.MD webhook, test account (Auth-Signature-Base64 HMAC-verified)",
    body: ClaimMdWebhookDeliveryDoc,
    response: ClaimMdWebhookReceivedDoc,
  },
  "POST /api/v1/webhooks/claimmd/production": {
    summary: "Inbound Claim.MD webhook, production account (Auth-Signature-Base64 HMAC-verified)",
    body: ClaimMdWebhookDeliveryDoc,
    response: ClaimMdWebhookReceivedDoc,
  },

  // ── M30 HQRP & Quality (§4.1–4.2). 47 routes across seven sub-surfaces (CAHPS / CoP / incidents /
  // infection / measures / mortality / QAPI / SRA / risk register) published with NO request contract:
  // the generated client typed every body and query as `never`, so nothing could call M30 in a typed way.
  // Each entry reuses the SAME TypeBox schema the handler already `parse`s (quality-typebox.ts exports 65),
  // so the published contract cannot drift from the validator.
  //
  // Responses too, as of the DTO pass: all 24 M30 GETs now publish a typed 2xx body. The response
  // schemas mirror `read-service.ts`'s view interfaces (that file is the contract, quality-typebox's
  // §4.1 RESPONSE DTOs are its wire projection) and a compile-time conformance test pins the two
  // together, so a view field added or renamed breaks the build rather than the client.
  // The seven detail/singleton reads had NO entry at all — not even a summary — so each published a
  // bare 200 with `content?: never`. They are reads, so response-only.
  "GET /api/v1/quality/cahps/vendor": {
    summary: "The org's active CAHPS vendor binding (null before the first binding)",
    response: CahpsVendorResponseSchema,
  },
  "GET /api/v1/quality/cahps/export/:exportId/file": {
    summary: "Download the completed CAHPS export file (decrypted from its tenant-DEK envelope)",
    response: Type.String({ format: "binary", description: "the vendor export file's raw bytes" }),
  },
  "GET /api/v1/quality/cahps/export/:exportId": {
    summary: "A CAHPS export job + its signed download URL once complete",
    response: CahpsExportJobResponseSchema,
  },
  "GET /api/v1/quality/incidents/:incidentId": {
    summary: "Incident detail — state history, investigation notes, CAP plan",
    response: IncidentDetailResponseSchema,
  },
  "GET /api/v1/quality/measures/recompute/queue": {
    summary: "Pending measure-recompute jobs (bare array — bounded by the queue)",
    response: RecomputeQueueResponseSchema,
  },
  "GET /api/v1/quality/measures/:measureId/values/:valueId/snapshot": {
    summary: "The reproducibility snapshot behind one emitted measure value (D1)",
    response: MeasureValueSnapshotResponseSchema,
  },
  "GET /api/v1/quality/mortality/:reviewId": {
    summary: "Mortality-review detail — the three review dimensions",
    response: MortalityReviewDetailResponseSchema,
  },
  "GET /api/v1/quality/sra/cycles/:cycleId": {
    summary: "SRA cycle detail — progress, findings, remediations",
    response: SraCycleDetailResponseSchema,
  },
  "POST /api/v1/quality/cahps/vendor": {
    summary: "Bind the org's CAHPS survey vendor (§4.1)",
    body: BindCahpsVendorBodySchema,
  },
  "GET /api/v1/quality/cahps/decedents": {
    summary: "Monthly CAHPS decedent sample (CMS exclusions applied)",
    query: CahpsDecedentListQuerySchema,
    response: CahpsDecedentListResponseSchema,
  },
  "POST /api/v1/quality/cahps/decedents/:sampleId/exclude": {
    summary: "Exclude a decedent from the CAHPS sample (CMS criteria)",
    body: ExcludeCahpsDecedentBodySchema,
  },
  "POST /api/v1/quality/cahps/export": {
    summary: "Open a CAHPS vendor export (encrypted caregiver PHI, §3.6)",
    body: CreateCahpsExportBodySchema,
  },
  "POST /api/v1/quality/cahps/results/ingest": {
    summary: "Ingest vendor-returned CAHPS result aggregates",
    body: IngestCahpsResultsBodySchema,
  },
  "GET /api/v1/quality/cahps/results": {
    summary: "Ingested CAHPS results by reporting period",
    query: CahpsResultListQuerySchema,
    response: CahpsResultListResponseSchema,
  },
  "GET /api/v1/quality/cop/citations": {
    summary: "CoP survey citations (§1.2 compliance posture)",
    query: CopCitationListQuerySchema,
    response: CopCitationListResponseSchema,
  },
  "PATCH /api/v1/quality/cop/citations/:citationId": {
    summary: "Update a CoP citation's remediation state",
    body: UpdateCopCitationBodySchema,
  },
  "POST /api/v1/quality/cop/citations/:citationId/review": {
    summary: "Record a compliance review of a CoP citation",
    body: ReviewCopCitationBodySchema,
  },
  "GET /api/v1/quality/incidents": {
    summary: "Incident register (kind / severity / state filters)",
    query: IncidentListQuerySchema,
    response: IncidentListResponseSchema,
  },
  "GET /api/v1/quality/incidents/abuse-allegations": {
    summary: "Abuse-allegation incidents (mandatory-reporter surface)",
    query: AbuseAllegationListQuerySchema,
    response: IncidentListResponseSchema,
  },
  "POST /api/v1/quality/incidents": {
    summary: "Report an incident",
    body: CreateIncidentBodySchema,
  },
  "PATCH /api/v1/quality/incidents/:incidentId": {
    summary: "Update an incident",
    body: UpdateIncidentBodySchema,
  },
  "POST /api/v1/quality/incidents/:incidentId/triage": {
    summary: "Triage an incident (severity + routing)",
    body: TriageIncidentBodySchema,
  },
  "POST /api/v1/quality/incidents/:incidentId/investigation": {
    summary: "Append an investigation note",
    body: AddInvestigationNoteBodySchema,
  },
  "POST /api/v1/quality/incidents/:incidentId/investigate": {
    summary: "Open the investigation on an incident",
    body: OpenInvestigationBodySchema,
  },
  "POST /api/v1/quality/incidents/:incidentId/resolve": {
    summary: "Resolve an incident",
    body: ResolveIncidentBodySchema,
  },
  "POST /api/v1/quality/incidents/:incidentId/reopen": {
    summary: "Reopen a closed incident",
    body: ReopenIncidentBodySchema,
  },
  "GET /api/v1/quality/infection/events": {
    summary: "Infection surveillance events",
    query: InfectionEventListQuerySchema,
    response: InfectionEventListResponseSchema,
  },
  "POST /api/v1/quality/infection/events": {
    summary: "Record an infection surveillance event",
    body: RecordInfectionEventBodySchema,
  },
  "GET /api/v1/quality/infection/outbreaks": {
    summary: "Infection outbreak cases",
    query: InfectionOutbreakListQuerySchema,
    response: InfectionOutbreakListResponseSchema,
  },
  "PATCH /api/v1/quality/infection/outbreaks/:caseId": {
    summary: "Update an outbreak case",
    body: UpdateInfectionOutbreakBodySchema,
  },
  "GET /api/v1/quality/measures": {
    summary: "The FY measure catalog + latest values (aggregate-only)",
    query: MeasureListQuerySchema,
    response: MeasureListResponseSchema,
  },
  "GET /api/v1/quality/measures/:measureId/values": {
    summary: "Measure value series across a window",
    query: MeasureValuesQuerySchema,
    response: MeasureValueSeriesResponseSchema,
  },
  "POST /api/v1/quality/measures/recompute": {
    summary: "Enqueue a measure recompute (§4.8)",
    body: EnqueueRecomputeBodySchema,
  },
  "GET /api/v1/quality/mortality": {
    summary: "Mortality reviews (30-day target)",
    query: MortalityListQuerySchema,
    response: MortalityListResponseSchema,
  },
  "PATCH /api/v1/quality/mortality/:reviewId": {
    summary: "Update a mortality review",
    body: UpdateMortalityReviewBodySchema,
  },
  "POST /api/v1/quality/mortality/:reviewId/complete": {
    summary: "Complete a mortality review",
    body: CompleteMortalityReviewBodySchema,
  },
  "GET /api/v1/quality/qapi/programs": {
    summary: "QAPI programs",
    query: QapiProgramListQuerySchema,
    response: QapiProgramListResponseSchema,
  },
  "POST /api/v1/quality/qapi/programs": {
    summary: "Adopt a QAPI program",
    body: AdoptQapiProgramBodySchema,
  },
  "PATCH /api/v1/quality/qapi/programs/:programId/governance": {
    summary: "Update a QAPI program's governance cadence",
    body: UpdateQapiGovernanceBodySchema,
  },
  "GET /api/v1/quality/qapi/indicators": {
    summary: "QAPI indicators (tenant may TIGHTEN a platform target)",
    query: QapiIndicatorListQuerySchema,
    response: QapiIndicatorListResponseSchema,
  },
  "POST /api/v1/quality/qapi/indicators": {
    summary: "Create a QAPI indicator",
    body: CreateQapiIndicatorBodySchema,
  },
  "PATCH /api/v1/quality/qapi/indicators/:indicatorId": {
    summary: "Update a QAPI indicator",
    body: UpdateQapiIndicatorBodySchema,
  },
  "GET /api/v1/quality/qapi/projects": {
    summary: "QAPI projects by phase",
    query: QapiProjectListQuerySchema,
    response: QapiProjectListResponseSchema,
  },
  "POST /api/v1/quality/qapi/projects": {
    summary: "Charter a QAPI project",
    body: CharterQapiProjectBodySchema,
  },
  "PATCH /api/v1/quality/qapi/projects/:projectId": {
    summary: "Update a QAPI project",
    body: UpdateQapiProjectBodySchema,
  },
  "GET /api/v1/quality/qapi/projects/:projectId/pips": {
    summary: "PIPs under a QAPI project",
    query: QapiPipListQuerySchema,
    response: QapiPipListResponseSchema,
  },
  "POST /api/v1/quality/qapi/projects/:projectId/pips": {
    summary: "Add a PIP to a QAPI project",
    body: AddQapiPipBodySchema,
  },
  "POST /api/v1/quality/qapi/pips/:pipId/close": {
    summary: "Initiate a PIP close (first of two steps; the nominee confirms)",
    body: CloseQapiPipBodySchema,
  },
  "POST /api/v1/quality/qapi/pips/:pipId/close/confirm": {
    summary: "Confirm a pending PIP close as the nominated co-signer",
  },
  "POST /api/v1/quality/qapi/governance": {
    summary: "Record QAPI governance minutes",
    body: RecordQapiGovernanceBodySchema,
  },
  "GET /api/v1/quality/qapi/governance": {
    summary: "QAPI governance minutes",
    query: QapiGovernanceListQuerySchema,
    response: QapiGovernanceListResponseSchema,
  },
  "GET /api/v1/quality/risk-register": {
    summary: "Risk register — open SRA findings, incidents, CAPs, CoP status",
    query: RiskRegisterListQuerySchema,
    response: RiskRegisterListResponseSchema,
  },
  "GET /api/v1/quality/sra/cycles": {
    summary: "Security risk assessment cycles (§164.308)",
    query: SraCycleListQuerySchema,
    response: SraCycleListResponseSchema,
  },
  "POST /api/v1/quality/sra/cycles": {
    summary: "Open an SRA cycle",
    body: OpenSraCycleBodySchema,
  },
  "POST /api/v1/quality/sra/cycles/:cycleId/findings": {
    summary: "Add a finding to an SRA cycle",
    body: AddSraFindingBodySchema,
  },
  "PATCH /api/v1/quality/sra/findings/:findingId": {
    summary: "Update an SRA finding",
    body: UpdateSraFindingBodySchema,
  },
  "POST /api/v1/quality/sra/findings/:findingId/remediation": {
    summary: "Plan remediation for an SRA finding",
    body: PlanSraRemediationBodySchema,
  },
  "PATCH /api/v1/quality/sra/remediation/:remediationId": {
    summary: "Update an SRA remediation",
    body: UpdateSraRemediationBodySchema,
  },
  "POST /api/v1/quality/sra/cycles/:cycleId/close": {
    summary: "Initiate an SRA cycle close (first of two steps; the nominee confirms)",
    body: CloseSraCycleBodySchema,
  },
  "POST /api/v1/quality/sra/cycles/:cycleId/close/confirm": {
    summary: "Confirm a pending SRA cycle close as the nominated co-signer",
  },

  // ── M23 Billing — Medicare (§4.1 route surface) ──────────────────────────────────────────────────────
  // Request bodies (POST/PATCH) + filter queries (list/read GETs) reuse the SAME TypeBox validators the
  // handlers `parse(...)` against (billing-typebox + the @chartwarden/billing route-contract schemas). Responses
  // are attached ONLY where a real exported TypeBox response schema matches the handler return — the assemble
  // route (ClaimAssembleResponse) and the two internal seam reads (Claim-day projection / accepted
  // submissions). The other handlers return TS view interfaces (ClaimDetailView / *AcceptedView / *View), not
  // TypeBox, so their responses are omitted (no fabrication). Org/actor/membership binding is server-side, so
  // no body/query carries an org or membership id.
  //
  // ── claims core (claims.routes.ts, §4.1 #1–#13) ──
  "POST /api/v1/billing/claims/assemble": {
    summary:
      "Assemble a server-authoritative DRAFT claim (lines + per-diem class + SIA + initial validation run, §4.1 #1)",
    body: ClaimAssembleRequest,
    response: ClaimAssembleResponse,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "PATCH /api/v1/billing/claims/:id": {
    summary:
      "DRAFT re-assembly edit — replace line set + totals; If-Match version; coder ICD-only scope (§4.1 #4)",
    body: ClaimPatchDraftBodySchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "DELETE /api/v1/billing/claims/:id": {
    summary: "Delete a DRAFT claim (DRAFT-only; AI-block + idempotency, §4.1 #5)",
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 204,
  },
  "POST /api/v1/billing/claims/:id/validate": {
    summary:
      "Trigger a validation_run for a claim (the manual re-run / initial trigger; 202, §4.1 #6)",
    body: ManualValidateRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 202,
  },
  "POST /api/v1/billing/claims/:id/submit": {
    summary:
      "Submit an M23 claim only with the current short-lived reviewed-preview confirmation (PE scope + step-up + If-Match; 202, §4.1 #7)",
    body: Type.Object({
      ifVersion: Type.Integer({ minimum: 0 }),
      acknowledgeAllOverrides: Type.Optional(Type.Boolean()),
      previewConfirmationToken: Type.String({ minLength: 20, maxLength: 4096 }),
    }),
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
    status: 202,
  },
  "POST /api/v1/billing/claims/:id/replace": {
    summary:
      "Build a TOB-817 replacement DRAFT (copies the original's lines; step-up + If-Match; 201, §4.1 #8)",
    body: ClaimReplaceRequest,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
    status: 201,
  },
  "POST /api/v1/billing/claims/:id/void": {
    summary: "Build a TOB-818 void DRAFT (no service lines; step-up + If-Match; 201, §4.1 #9)",
    body: ClaimVoidRequest,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
    status: 201,
  },
  // ── validation + override (validation.routes.ts) — paths are /api/v1/claims/... (no /billing prefix) ──
  "POST /api/v1/claims/:id/validate": {
    summary: "Trigger a manual_re_run validation; state → validating (202, §4.1 #6)",
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 202,
  },
  "POST /api/v1/claims/:id/validation-runs/:runId/results/:resultId/override": {
    summary: "Override a failed validation result — approver-role ABAC + step-up (201, §4.1 #16)",
    body: OverrideValidationResultBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  // ── rule-config overlay (rule-config.routes.ts) ──
  "POST /api/v1/billing/rule-configs/custom": {
    summary:
      "Create a tenant CUSTOM validation rule (regulatory-required forbidden; 201, §4.1 #20)",
    body: CreateRuleConfigBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "PATCH /api/v1/billing/rule-configs/:id": {
    summary: "Overlay edit — disable / re-severity / re-parameterize a rule (If-Match, §4.1 #19)",
    body: UpdateRuleConfigBodySchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "DELETE /api/v1/billing/rule-configs/:id": {
    summary: "Revert a rule overlay to the platform default (If-Match, §4.1 #21)",
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
    status: 204,
  },
  // ── NOE fast path (noe.routes.ts) ──
  "POST /api/v1/noe-records/:id/submit": {
    summary: "READY → SUBMITTED — emits m23.noe.submit_requested (step-up; 202, §4.1 #26)",
  },
  "POST /api/v1/noe-records/:id/cancel": {
    summary: "Cancel a DRAFT/READY NOE — election-reversed guard fact (§4.1 #27)",
    body: CancelNoeBodySchema,
  },
  // ── Medicare transfer notice, TOB 8xC / corrected 8xC / 8xD (transfer-notice.routes.ts) ──
  "GET /api/v1/billing/medicare-notice-worklist": {
    summary:
      "Organization-scoped unified Medicare notice worklist; counts are scoped to the returned page",
    query: M23MedicareNoticeWorklistQuerySchema,
    response: M23MedicareNoticeWorklistResponseSchema,
  },
  "POST /api/v1/billing/medicare-provider-routing": {
    summary: "Create an effective-dated Medicare provider-to-MAC jurisdiction route",
    body: MedicareProviderRoutingBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: MedicareProviderRoutingConfigureResponse,
  },
  "GET /api/v1/billing/medicare-provider-routing/:providerEntityId": {
    summary: "Read effective-dated Medicare provider routing and legacy migration issues",
    response: MedicareProviderRoutingResponseSchema,
  },
  "POST /api/v1/billing/claimmd-medicare-routing/routes": {
    summary: "Create an effective-dated Claim.MD Medicare payer route",
    body: ClaimMdMedicareRouteBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: ClaimMdMedicareIdResponse,
  },
  "GET /api/v1/billing/claimmd-medicare-routing/:providerEntityId": {
    summary: "Read Claim.MD Medicare payer routes and enrollment evidence",
    response: ClaimMdMedicareRoutingResponseSchema,
  },
  "POST /api/v1/billing/claimmd-medicare-routing/routes/close": {
    summary: "Close an active Claim.MD Medicare payer route interval",
    body: CloseClaimMdMedicareRouteBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: ClaimMdMedicareCloseRouteResponse,
  },
  "POST /api/v1/billing/claimmd-medicare-routing/enrollments": {
    summary: "Record transaction-specific Claim.MD Medicare enrollment evidence",
    body: ClaimMdMedicareEnrollmentBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: ClaimMdMedicareIdResponse,
  },
  "GET /api/v1/billing/medicare-notice-issues": {
    summary:
      "List organization-scoped Medicare notice operational issues visible under the caller's notice permissions",
    query: M23MedicareNoticeIssueListQuery,
    response: Type.Array(M23MedicareNoticeIssueResponse),
  },
  "GET /api/v1/billing/medicare-notice-issues/:id/history": {
    summary:
      "Read append-only, PHI-safe event history for an authorized Medicare notice operational issue",
    response: M23MedicareNoticeIssueHistoryResponse,
  },
  "POST /api/v1/billing/medicare-notice-issues/:id/assign": {
    summary:
      "Assign or unassign a Medicare notice operational issue to an authorized active organization member",
    body: M23MedicareNoticeIssueAssignBody,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M23MedicareNoticeIssueResponse,
  },
  "POST /api/v1/billing/medicare-notice-issues/:id/acknowledge": {
    summary:
      "Acknowledge that an authorized operator has seen a Medicare notice issue; does not resolve or file the notice",
    body: M23MedicareNoticeIssueVersionBody,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M23MedicareNoticeIssueResponse,
  },
  "GET /api/v1/billing/transfer-notices": {
    summary:
      "Transfer-notice worklist (8xC / 8xD) with each notice's §20.1.3 blockers and allowed actions",
    query: TransferNoticeListQuerySchema,
    response: TransferNoticeListResponseSchema,
  },
  "GET /api/v1/billing/transfer-notices/:id": {
    summary:
      "Transfer notice detail — blockers, derived occurrence/condition codes, allowed actions",
    response: TransferNoticeViewSchema,
  },
  "POST /api/v1/billing/transfer-notices/:id/confirm-prior-billing": {
    summary:
      "Confirm the transferring hospice finalized its billing (its final claim's Through date + status 50/51)",
    body: ConfirmPriorBillingBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: TransferNoticeViewSchema,
  },
  "POST /api/v1/billing/transfer-notices/:id/submit": {
    summary:
      "File the transfer notice with Medicare — re-checks every blocker; emits m23.transfer_notice.submit_requested (step-up; 202)",
    body: SubmitTransferNoticeBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: TransferNoticeSubmissionResponseSchema,
    status: 202,
  },
  "POST /api/v1/billing/transfer-notices/:id/cancel": {
    summary:
      "Cancel a DRAFT/READY transfer notice with a reason (a submitted one is voided instead)",
    body: CancelTransferNoticeBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: TransferNoticeViewSchema,
  },
  "POST /api/v1/billing/transfer-notices/:id/correct-date": {
    summary:
      "Draft a corrected 8xC for an accepted notice: From = corrected date, OC 56 = date on file, CC D0",
    body: CorrectTransferDateBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: TransferNoticeViewSchema,
    status: 201,
  },
  "POST /api/v1/billing/transfer-notices/:id/void": {
    summary: "Draft the 8xD that removes an accepted transfer submitted in error (§20.1.4)",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: TransferNoticeViewSchema,
    status: 201,
  },
  "POST /api/v1/billing/transfer-notices/:id/redraft": {
    summary: "Redraft a rejected or cancelled original transfer notice",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: TransferNoticeViewSchema,
    status: 201,
  },
  // ── DDE work queue, human work tracking for Medicare Direct Data Entry (dde-queue.routes.ts; ADR-0052) ──
  "GET /api/v1/billing/dde-items": {
    summary:
      "DDE work queue — filter by state, type, assignee, overdue and at-risk (an NOE/NOTR is on time only once the MAC acceptance date is recorded)",
    query: DdeItemListQuerySchema,
    response: DdeItemListViewSchema,
  },
  "GET /api/v1/billing/dde-items/:id": {
    summary: "DDE work item detail with its append-only history",
    response: DdeItemDetailViewSchema,
  },
  "POST /api/v1/billing/dde-items": {
    summary:
      "Queue DDE work for a claim, NOE or NOTR (an NOE/NOTR item takes the notice's filing window as its deadline)",
    body: CreateDdeItemBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
    status: 201,
  },
  "POST /api/v1/billing/dde-items/:id/claim": {
    summary: "Take an unassigned DDE item for yourself",
    body: DdeVersionBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/assign": {
    summary: "Assign or reassign a DDE item to a named membership (billing.dde.admin)",
    body: AssignDdeItemBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/start": {
    summary: "Start work on an assigned DDE item",
    body: DdeVersionBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/record-submission": {
    summary:
      "Attest the item was keyed in DDE (step-up). An operator attestation, not a verified fact: ChartWarden never calls DDE",
    body: RecordDdeSubmissionBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/submit-via-provider": {
    summary:
      "Send an in-progress DDE item through the bound DDE access provider as the acting operator (step-up, billing.dde.submit_via_provider). The item becomes submitted with submissionMode provider. 503 DDE_NOT_WIRED when no provider is bound, 409 DDE_OPERATOR_NOT_ENROLLED when the operator has no DDE ID with the provider; one derived idempotency key per item and attempt, so a double click never keys a second operation",
    body: SubmitDdeViaProviderBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/sync-provider": {
    summary:
      "Ask the DDE access provider what FISS did with a provider-submitted item and apply a final answer (billing.dde.submit_via_provider). Accepted feeds the notice's payer_status_date with source dde_provider; returned or rejected opens the RTP path; a pending answer changes nothing",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeProviderSyncViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/record-outcome": {
    summary:
      "Record a RETURNED / rejected outcome with its RTP reason code (an accepted outcome is record-acceptance)",
    body: RecordDdeOutcomeBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/record-acceptance": {
    summary:
      "Record that the MAC ACCEPTED the item (step-up, billing.dde.mark_submitted). On an NOE/NOTR the notice takes its existing acceptance transition with the entered date as payer_status_date (source dde_manual); the date is not before the election/termination date and not in the future",
    body: RecordDdeAcceptanceBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/retry": {
    summary: "Reopen a returned DDE item as a new attempt",
    body: DdeVersionBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/cancel": {
    summary: "Cancel a DDE item that has not yet been keyed",
    body: DdeVersionBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  "POST /api/v1/billing/dde-items/:id/close": {
    summary: "Close an accepted or returned DDE item",
    body: DdeVersionBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: DdeItemViewSchema,
  },
  // ── NOTR fast path (notr.routes.ts) ──
  "POST /api/v1/notr-records/:id/submit": {
    summary: "READY → SUBMITTED — emits m23.notr.submit_requested (step-up; 202, §4.1 #30)",
  },
  "POST /api/v1/notr-records/:id/cancel": {
    summary: "Cancel a DRAFT/READY NOTR — terminating-event-reversed guard fact (§4.1 #31)",
    body: CancelNotrBodySchema,
  },
  // ── eligibility (eligibility.routes.ts) ──
  "POST /api/v1/billing/eligibility/check": {
    summary:
      "Force / refresh-on-stale a 270/271 eligibility round-trip (202; no MBI on the wire, §4.1 #22)",
    body: CheckEligibilityBodySchema,
  },
  // ── sequestration policy (sequestration-policy.routes.ts) ──
  "POST /api/v1/billing/sequestration-policies": {
    summary:
      "Enter a sequestration policy row - percentage a decimal string in 0-2 (reason required off 2), may start in the past, non-overlapping; an open-ended entry takes over from the prior open row (201, §4.1 #33, F-212)",
    body: CreateSequestrationPolicyBodySchema,
    response: SequestrationPolicyViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/billing/sequestration-policies/:id/supersede": {
    summary:
      "Supersede a live sequestration policy row with a corrected one; the old row is kept as history (F-212)",
    body: SupersedeSequestrationPolicyBodySchema,
    response: SequestrationPolicyViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  // ── MAC credentials (mac-credentials.routes.ts, §3.6): the POST upsert is enriched beside its view schema, near the GETs ──
  // ── EDI profile (edi-profile.routes.ts; migration 1268) ──
  "PUT /api/v1/billing/edi-profiles/:providerEntityId/:routeKey": {
    summary:
      "Create (201) or update (200, If-Match) the EDI submitter/receiver profile for a ProviderEntity and route; step-up",
    body: UpsertEdiProfileBodySchema,
    response: EdiProfileViewSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  // ── clearinghouse attempt resolution (clearinghouse-attempt.routes.ts; ADR-0053) ──
  "POST /api/v1/billing/clearinghouse-attempts/resolve": {
    summary:
      "Settle a clearinghouse attempt past the vendor's key window as sent (vendor id) or released; step-up",
    body: ResolveStaleAttemptBodySchema,
    response: ResolvedAttemptSchema,
  },
  // ── internal service-to-service seams (internal.routes.ts; system-principal only) ──
  "GET /api/v1/internal/billing/claim-day-projection": {
    summary:
      "Per-patient / org day rollups by level-of-care (M26 cap + M27 cost-report consumers, §4.1 #39)",
    query: ClaimDayProjectionQuery,
    response: ClaimDayProjectionResponse,
  },
  "GET /api/v1/internal/billing/submissions": {
    summary: "Accepted submissions in a window (M25 remittance 835→claim matching, §4.1 #40)",
    query: AcceptedSubmissionsQuery,
    response: AcceptedSubmissionsResponse,
  },
  // M19 (F-030) — bind a session to an `external_triage_vendor` (D3 Hybrid/Centralized). The session id
  // is deliberately absent from the body: it is server-assembled, so a caller cannot bind someone
  // else's session. Only the vendor and the class are the caller's to choose, and both are checked
  // against the org's own vendor row and on-call policy before the binding is written.
  "POST /api/v1/oncall/vendor-sessions/bind": {
    summary: "Bind this session to an external triage vendor (D3 hybrid/centralized)",
    body: Type.Object({
      externalActorId: Type.String({ format: "uuid" }),
      sessionClass: Type.Union([
        Type.Literal("external_triage_vendor"),
        Type.Literal("external_triage_operator"),
      ]),
    }),
    response: Type.Object({
      sessionClass: Type.Union([
        Type.Literal("external_triage_vendor"),
        Type.Literal("external_triage_operator"),
      ]),
      externalActorId: Type.String({ format: "uuid" }),
    }),
  },
  // M2 (ADR-0023 D2 / SecHardening §12.2/§12.4) — device attestation. The `nonce` in the challenge
  // response and the `assertion` in the submit body are the two halves of one MAC: the server mints the
  // nonce, the device MACs it together with everything it claims about itself, and the server recomputes.
  // Nothing here is an authorization input the CALLER controls — the org and membership an attestation
  // binds to come off the session, never the body.
  "POST /api/v1/devices/attestation/challenge": {
    summary: "Mint a single-use device-attestation challenge for this session (§12.4)",
    response: Type.Object({
      challengeId: Type.String(),
      nonce: Type.String({ description: "The value the device MACs; single-use, spent on submit" }),
      expiresInSec: Type.Integer(),
    }),
  },
  "POST /api/v1/devices/attestation": {
    summary: "Submit a device attestation → record the verdict and bind the session (§12.2/§12.4)",
    body: Type.Object({
      challengeId: Type.String({ minLength: 1 }),
      deviceKeyFingerprint: Type.String({ minLength: 1 }),
      platform: Type.Union([Type.Literal("ios"), Type.Literal("android")]),
      provider: Type.Union([
        Type.Literal("managed_enrollment"),
        Type.Literal("apple_app_attest"),
        Type.Literal("google_play_integrity"),
      ]),
      posture: Type.Object({
        osVersion: Type.Optional(Type.String()),
        jailbrokenOrRooted: Type.Optional(Type.Boolean()),
        biometricAvailable: Type.Optional(Type.Boolean()),
        screenLockEnabled: Type.Optional(Type.Boolean()),
        emulator: Type.Optional(Type.Boolean()),
      }),
      assertion: Type.String({
        minLength: 1,
        description: "Base64 provider proof over the challenge nonce and every field above",
      }),
    }),
    response: Type.Object({
      attestationId: Type.String(),
      verdict: Type.Literal("attested"),
      verifiedAt: Type.String(),
      expiresAt: Type.String(),
    }),
  },
  "POST /api/v1/devices/attestation/:id/revoke": {
    summary: "Revoke a device attestation (lost or compromised handset, §12.4)",
    body: Type.Object({
      reason: Type.String({ minLength: 10, description: "Mirrors the DB CHECK floor" }),
    }),
    response: Type.Object({ attestationId: Type.String(), verdict: Type.Literal("revoked") }),
  },
  "GET /api/v1/devices/attestation": {
    summary: "List the caller's own device attestations (non-PHI)",
    response: Type.Object({
      items: Type.Array(
        Type.Object({
          id: Type.String(),
          organizationId: Type.String(),
          membershipId: Type.String(),
          deviceKeyFingerprint: Type.String(),
          platform: Type.String(),
          provider: Type.String(),
          verdict: Type.String(),
          verifiedAt: Type.String(),
          expiresAt: Type.String(),
          revokedAt: Type.Union([Type.String(), Type.Null()]),
        }),
      ),
    }),
  },
  // M1 Foundation — shared non-PHI selector lookup for provider entities used by billing/admin UX.
  "GET /api/v1/provider-entities": {
    summary: "Search provider entities for selector controls (cursor-paginated, non-PHI)",
    query: Type.Object({
      q: Type.Optional(
        Type.String({ description: "Case-insensitive search over names, CCN, and NPI" }),
      ),
      cursor: Type.Optional(
        Type.String({ description: "Opaque cursor returned by the previous page" }),
      ),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    }),
    response: Type.Object({
      items: Type.Array(
        Type.Object({
          id: Type.String(),
          legalName: Type.String(),
          doingBusinessAs: Type.Union([Type.String(), Type.Null()]),
          ccn: Type.Union([Type.String(), Type.Null()]),
          npi: Type.Union([Type.String(), Type.Null()]),
          status: Type.String(),
        }),
      ),
      nextCursor: Type.Union([Type.String(), Type.Null()]),
    }),
  },
  // M1 Foundation (#50) — the service-location directory the admission activation ceremony picks from.
  // `location` had no route at all before this, which is half of why `admission.location_id` was never
  // written: there was no way for a human to name one.
  "GET /api/v1/locations": {
    summary:
      "Search service locations for selector controls (provider-scoped, cursor-paginated, non-PHI)",
    query: Type.Object({
      providerEntityId: Type.Optional(
        Type.String({
          format: "uuid",
          description:
            "Narrow to one provider entity's locations — what an admission may legally be sited at",
        }),
      ),
      status: Type.Optional(
        Type.String({
          description: "Filter by location status (`active` for sites accepting patients)",
        }),
      ),
      q: Type.Optional(
        Type.String({ description: "Case-insensitive search over name and address fields" }),
      ),
      cursor: Type.Optional(
        Type.String({ description: "Opaque cursor returned by the previous page" }),
      ),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    }),
    response: Type.Object({
      items: Type.Array(
        Type.Object({
          id: Type.String(),
          providerEntityId: Type.String(),
          name: Type.String(),
          addressLine1: Type.String(),
          addressLine2: Type.Union([Type.String(), Type.Null()]),
          city: Type.String(),
          state: Type.String(),
          postalCode: Type.String(),
          timezone: Type.String(),
          status: Type.String(),
        }),
      ),
      nextCursor: Type.Union([Type.String(), Type.Null()]),
    }),
  },
  // M14 IDG (Track B — read surfaces the §5 screens consume; M14-T07). Reads only — the lifecycle / decision /
  // attendance / agenda / action-item / amendment write surfaces fill in as those write paths harden.
  "GET /api/v1/patients/:patientId/idg-history": {
    summary:
      "A patient's IDG review history — meetings reviewed in, with per-meeting decisions + action items (metadata only)",
    response: IdgPatientHistoryResponseSchema,
  },

  // ── M24 Billing — Medicaid (§4.1) — claim lifecycle + validation/override, per-tenant rule overlay,
  // eligibility, NF Room & Board arrangements/days, state trading-partner credentials, platform admin.
  // Money is integer cents (D8); org/actor binding is server-side, so no body carries an org/membership id;
  // secrets are write-only and the Recipient ID is never returned (only the masked last-4; D12 / §3.6).
  "GET /api/v1/medicaid-claims": {
    summary:
      "Medicaid claim workbench — cursor-paginated, filterable by state/kind/MCO/patient (§4.1)",
    query: M24ClaimListQuery,
    response: M24ClaimListResponse,
  },
  "POST /api/v1/medicaid-claims": {
    summary:
      "Assemble a Medicaid claim draft over a patient + service range (Idempotency-Key required; §2.1)",
    body: M24AssembleClaimBody,
    response: M24ClaimDto,
  },
  "POST /api/v1/medicaid-claims/assembly-preview": {
    summary:
      "Read-only payer, claim-kind, Room & Board, and Medicare-evidence preview; creates no claim or reservation",
    body: M24AssemblyPreviewBody,
    response: M24AssemblyPreviewResponse,
  },
  "POST /api/v1/medicaid-chc-pricing-preparations": {
    summary:
      "Prepare and persist source-verified local CHC hourly pricing; institutional units remain unqualified",
    body: M24ChcPricingPreparationBody,
    response: M24ChcPricingPreparationResponse,
  },
  "GET /api/v1/medicaid-chc-pricing-preparations/:id": {
    summary:
      "Read and source-revalidate a local CHC pricing preparation; this does not create an institutional claim",
    response: M24ChcPricingPreparationResponse,
  },
  "GET /api/v1/medicaid-claims/:id": {
    summary: "Single Medicaid claim — state, TOB, control number, COB + R&B linkage (§4.1)",
    response: M24ClaimDto,
  },
  "PATCH /api/v1/medicaid-claims/:id": {
    summary: "Edit a DRAFT claim's MCO routing target — If-Match version required (§2.5)",
    body: M24UpdateDraftClaimBody,
    response: M24ClaimDto,
  },
  "DELETE /api/v1/medicaid-claims/:id": {
    summary: "Delete a DRAFT claim — If-Match version required (§2.5)",
  },
  "POST /api/v1/medicaid-claims/:id/validate": {
    summary:
      "Run the §11 rule registry against the claim — returns the new validation run id (§4.1)",
    response: M24ValidateClaimResponse,
  },
  "POST /api/v1/medicaid-claims/:id/submit": {
    summary:
      "Submit to the state MMIS / MCO channel — step-up + Idempotency-Key; adapter resolves the channel (D12; §4.4)",
    body: M24SubmitClaimBody,
    response: M24ClaimDto,
  },
  "POST /api/v1/medicaid-claims/:id/replace": {
    summary: "Build the TOB-817 replacement draft — step-up; reason ≥40 chars (D12; §2.3)",
    body: M24ReplaceClaimBody,
    response: M24ClaimDto,
  },
  "POST /api/v1/medicaid-claims/:id/void": {
    summary: "Build the TOB-818 void draft — step-up; reason ≥40 chars (D12; §2.3)",
    body: M24VoidClaimBody,
    response: M24ClaimDto,
  },
  "POST /api/v1/medicaid-claims/:id/abandon": {
    summary: "Abandon a pre-submission claim — terminal, If-Match version required (§2.2)",
    response: M24ClaimDto,
  },
  "GET /api/v1/medicaid-claims/:id/lines": {
    summary: "Claim service lines — rev/Q code, LOC, units, rate + the R&B day linkage (§3.2)",
    response: M24ClaimLineListResponse,
  },
  "GET /api/v1/medicaid-claims/:id/submissions": {
    summary: "Every submission attempt with adapter vendor/version, result + retry history (§5.1)",
    response: M24SubmissionListResponse,
  },
  "GET /api/v1/medicaid-claims/:id/acknowledgments": {
    summary:
      "Every acknowledgment received — 999 / 277CA / state-specific outcome + error codes (§5.1)",
    response: M24AcknowledgmentListResponse,
  },
  "GET /api/v1/medicaid-claims/:id/validation-runs": {
    summary: "Validation-run history for a claim, most recent first (§11)",
    response: M24ValidationRunListResponse,
  },
  "GET /api/v1/medicaid-validation-runs/:id": {
    summary: "A single validation run including its per-rule results + remediation hints (§11)",
    response: M24ValidationRunDto,
  },
  "POST /api/v1/medicaid-validation-results/:id/override": {
    summary:
      "Override a failed rule — role-eligibility + step-up + AI-actor reject; reason ≥40 chars (D12/D14; §4.7)",
    body: M24ApplyOverrideBody,
    response: M24ApplyOverrideResponse,
  },
  "GET /api/v1/medicaid-validation-worklist": {
    summary:
      "Org-wide blocked-claim worklist grouped by the failing rule holding each claim (§5.1) — the response reports the blocked-claim denominator and whether the scan was truncated",
    query: M24ValidationWorklistQuery,
    response: M24ValidationWorklistDto,
  },
  "GET /api/v1/medicaid-validation-overrides": {
    summary: "Org-wide override history — actor, role, reason, ruleKey, claim reference (§5.1)",
    response: M24ValidationOverrideListResponse,
  },
  "GET /api/v1/medicaid-ar-dashboard": {
    summary: "Medicaid AR aging — open claims bucketed by age and by service state (§5.1)",
    query: M24ProviderEntityQuery,
    response: M24ArDashboardDto,
  },
  "GET /api/v1/medicaid-ar-dashboard/metrics": {
    summary:
      "Medicaid billing metrics — denial rate, open count, MCO breakdown, aging (M33-fed; §5.1)",
    query: M24ProviderEntityQuery,
    response: M24ArMetricsDto,
  },
  "GET /api/v1/medicaid-rule-config": {
    summary:
      "Per-tenant validation-rule overlay over the platform floor (regulatory rules lock; §11)",
    response: M24RuleConfigListResponse,
  },
  "PATCH /api/v1/medicaid-rule-config/:ruleKey": {
    summary:
      "Edit a rule overlay — enable/disable + parameters; regulatory-required rules reject (§11)",
    body: M24EditRuleConfigBody,
  },
  "POST /api/v1/medicaid-rule-config/custom": {
    summary: "Create a tenant custom rule over the §11 predicate DSL (§11)",
    body: M24CreateCustomRuleBody,
    response: M24CreateCustomRuleResponse,
  },
  "DELETE /api/v1/medicaid-rule-config/:ruleKey": {
    summary: "Delete a tenant custom rule — If-Match version required (§11)",
  },
  "GET /api/v1/medicaid-eligibility-checks": {
    summary:
      "Per-patient eligibility history with the MCO assignment timeline — masked Recipient ID only (D12; §3.6)",
    query: M24EligibilityListQuery,
    response: M24EligibilityCheckListResponse,
  },
  "POST /api/v1/medicaid-eligibility-checks": {
    summary: "Refresh a patient's state/MCO eligibility as of a service date (adapter-gated; §4.4)",
    body: M24RefreshEligibilityBody,
    response: M24RefreshEligibilityResponse,
  },
  "GET /api/v1/rb-arrangements": {
    summary:
      "NF Room & Board pass-through arrangements — facility, effective dates, per-diems (§2.4)",
    query: M24RbArrangementListQuery,
    response: M24RbArrangementListResponse,
  },
  "POST /api/v1/rb-arrangements": {
    summary: "Create an NF Room & Board arrangement (DRAFT; no-overlap enforced per patient; §2.4)",
    body: M24CreateRbArrangementBody,
    response: M24RbArrangementDto,
  },
  "GET /api/v1/rb-arrangements/:id": {
    summary: "A single R&B arrangement including its day-by-day status table (§5.1)",
    response: M24RbArrangementDto,
  },
  "PATCH /api/v1/rb-arrangements/:id": {
    summary: "Edit a DRAFT arrangement's per-diems / end date — If-Match version required (§2.5)",
    body: M24EditRbArrangementBody,
    response: M24RbArrangementDto,
  },
  "POST /api/v1/rb-arrangements/:id/activate": {
    summary: "Activate a DRAFT arrangement — begins day generation (§2.4)",
    response: M24RbArrangementDto,
  },
  "POST /api/v1/rb-arrangements/:id/terminate": {
    summary: "Terminate an ACTIVE arrangement — reason ≥40 chars (§2.4)",
    body: M24TerminateRbArrangementBody,
    response: M24RbArrangementDto,
  },
  "GET /api/v1/rb-days": {
    summary: "R&B days — per-day LOC, per-diem snapshot, billable/excluded status (§2.4)",
    query: M24RbDayListQuery,
    response: M24RbDayListResponse,
  },
  "PATCH /api/v1/rb-days/:id": {
    summary: "Flip a single R&B day's status with a reason — If-Match version required (§5.1)",
    body: M24OverrideRbDayBody,
  },
  "GET /api/v1/state-medicaid-trading-partner-credentials": {
    summary: "Per-PE per-state trading-partner credentials — secrets never returned (§3.6)",
    query: M24ProviderEntityQuery,
    response: M24TradingPartnerCredentialListResponse,
  },
  "POST /api/v1/state-medicaid-trading-partner-credentials": {
    summary: "Create or update a state trading-partner credential — secrets are write-only (§3.6)",
    body: M24UpsertCredentialBody,
    response: M24UpsertCredentialResponse,
  },
  "POST /api/v1/state-medicaid-trading-partner-credentials/:id/test": {
    summary: "Run the adapter's sandbox connectivity test and record the outcome (§4.4)",
    response: M24TestCredentialResponse,
  },
  "POST /api/v1/medicaid-program-assignments": {
    summary:
      "Record a candidate patient Medicaid program assignment; new records remain pending until independently verified",
    body: M24RecordProgramAssignmentBody,
    response: M24RecordPayerReadinessResponse,
  },
  "POST /api/v1/medicaid-program-assignments/:id/verify": {
    summary:
      "Independently verify a program assignment against M40 payer identity and secured external evidence",
    body: M24VerifyProgramAssignmentBody,
    response: M24VerifyPayerReadinessResponse,
  },
  "POST /api/v1/medicaid-program-assignments/:id/revoke": {
    summary: "Revoke verified Medicaid program assignment evidence with a reason and version check",
    body: M24RevokeProgramAssignmentBody,
    response: M24RevokePayerReadinessResponse,
  },
  "POST /api/v1/medicaid-enrollment-evidence": {
    summary:
      "Record a provider enrollment, payer participation, transaction enrollment, or route qualification candidate as pending",
    body: M24RecordEnrollmentEvidenceBody,
    response: M24RecordPayerReadinessResponse,
  },
  "POST /api/v1/medicaid-enrollment-evidence/:id/verify": {
    summary:
      "Independently verify provider enrollment evidence with source and secured evidence reference",
    body: M24VerifyEnrollmentEvidenceBody,
    response: M24VerifyPayerReadinessResponse,
  },
  "POST /api/v1/medicaid-enrollment-evidence/:id/revoke": {
    summary: "Revoke verified enrollment evidence with a reason and version check",
    body: M24RevokeEnrollmentEvidenceBody,
    response: M24RevokePayerReadinessResponse,
  },
  "POST /api/v1/admin/platform-medicaid-rules": {
    summary: "Register a platform-floor Medicaid validation rule — platform admin only (§11)",
    body: M24RegisterPlatformRuleBody,
  },
  "POST /api/v1/admin/state-rate-schedule-load": {
    summary: "Queue a state rate-schedule load for an effective year — platform admin only (§4.4)",
    body: M24LoadRateScheduleBody,
    response: M24LoadRateScheduleResponse,
  },

  // ── M31 Patient/Family Portal & Telehealth (§4.1–4.2). The lay-language reads publish a typed 2xx body;
  // the writes reuse the SAME TypeBox schema the handler `parse`s (portal-typebox.ts), so the published
  // contract cannot drift from the validator. Every lay read body is the D17-minimized projection. ──
  "POST /api/v1/portal/sessions/select-patient": {
    summary: "Bind the portal session to (patient, active grant) after login (D2)",
    body: M31SelectPatientRequest,
    response: M31SelectPatientResponse,
  },
  "GET /api/v1/portal/sessions/current": {
    summary: "Current portal session context (account, active patient, scope set)",
    response: M31PortalSessionCurrentResponse,
  },
  "GET /api/v1/portal/sessions/patients": {
    summary:
      "The patients this portal account holds a live grant for (the patient-select screen, D2)",
    response: M31PortalSessionPatientsResponse,
  },
  "GET /api/v1/portal/sign-in/accounts": {
    summary:
      "Pre-org: the portal accounts the signed-in user holds and whether each can sign in (no PHI, own accounts only)",
    response: M31PortalSignInAccountsResponse,
  },
  "POST /api/v1/portal/sign-in/establish": {
    summary:
      "Pre-org: bind the authenticated session to one of the user's portal accounts (org + portal session class); idempotent, throttled, audited",
    body: M31PortalSignInEstablishRequest,
    response: M31PortalSignInEstablishResponse,
  },
  "POST /api/v1/portal/sessions/step-up": {
    summary: "TOTP step-up for high-PHI portal actions",
    body: M31StepUpRequest,
    response: M31AckResponse,
  },
  "GET /api/v1/portal/care-summary": {
    summary: "The portal home view — lay-language aggregate of the upstream reader seams",
    response: M31CareSummaryResponse,
  },
  "GET /api/v1/portal/care-plan/summary": {
    summary: "Lay-language care-plan summary (M7 §5.4)",
    response: M31CarePlanSummaryResponse,
  },
  "GET /api/v1/portal/discipline-plans/summary": {
    summary: "Discipline-plan lay summaries (M15 §5.3)",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/visits/upcoming": {
    summary: "Upcoming visits (M17 PortalVisitReader), lay DTO",
    query: M31WithinQuery,
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/visits/history": {
    summary: "Visit history (M8 SignedEncountersReader), lay DTO",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/medications/active": {
    summary: "Active medications (M12 portal summary), SUD-redacted",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/administrations/recent": {
    summary: "Recent administrations (M13 portal summary), lay DTO",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/assessments/trend": {
    summary: "Symptom-trend view (M9 ScaleSeriesProvider), lay transform",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/hope/timepoints": {
    summary: "HOPE patient-facing subset (M10 HopeTimepointProvider)",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/orders/non-medication": {
    summary: "Non-medication order summary (M11), lay DTO",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/supplies/upcoming": {
    summary: "Upcoming supply deliveries (M21 portal view)",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/triage-entries": {
    summary: "Triage call log, lay DTO (M19 portal reader)",
    query: M31WithinQuery,
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/triage-entries/me": {
    summary: "Own-initiated triage entries, lay DTO",
    query: M31WithinQuery,
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/documents": {
    summary: "Disclosed documents list (M22 PortalDocumentReader)",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/documents/:documentId/download-url": {
    summary: "Mint a 60-min watermarked download URL (M22)",
    response: M31DocumentDownloadUrlResponse,
  },
  "PUT /api/v1/portal/documents/uploads/:uploadId/content": {
    summary:
      "Upload the file bytes for an initiated upload (raw body; magic-byte checked; kept only as a tenant-DEK envelope)",
    body: M31UploadContentBody,
    response: M31UploadStageResponse,
  },
  "POST /api/v1/portal/invitations/accept": {
    summary:
      "Accept a portal invitation by its single-use token (public; activates the account and creates the grant)",
    body: M31PortalInvitationAcceptRequest,
    response: M31PortalInvitationAcceptResponse,
  },
  "POST /api/v1/portal/documents/upload-init": {
    summary:
      "Record an upload intent (validated size / MIME); returns the content route to PUT the bytes to",
    body: M31PortalDocumentUploadInitRequest,
    response: M31PortalDocumentUploadInitResponse,
  },
  "POST /api/v1/portal/administrations/caregiver-attested": {
    summary: "Caregiver-attested administration into M13 (D10); TOTP step-up",
    body: M31CaregiverAttestRequest,
    response: M31CaregiverAttestResponse,
  },
  "GET /api/v1/portal/signature-requests": {
    summary: "The session patient's admission-document signature requests (ADR-0107)",
    response: M31PortalSignatureRequestListResponse,
  },
  "GET /api/v1/portal/signature-requests/:requestId": {
    summary:
      "One signature request with the exact attestation text the signer agrees to (ADR-0107)",
    response: M31PortalSignatureRequestDetailResponse,
  },
  "POST /api/v1/portal/signature-requests/:requestId/sign": {
    summary:
      "Sign an admission document with a typed name and an attestation; TOTP step-up, Idempotency-Key required (ADR-0107)",
    body: M31PortalSignatureSignRequest,
    response: M31PortalSignatureSignResponse,
  },
  "POST /api/v1/portal/signature-requests/:requestId/signed-copy": {
    summary:
      "Attach a completed signed-copy upload to an open request; parks it for staff review, never signs it (ADR-0107)",
    body: M31PortalSignatureAttachUpload,
    response: M31PortalSignatureAttachResponse,
  },
  "POST /api/v1/admin/portal-signature-requests/:requestId/review": {
    summary:
      "Accept or reject an uploaded signed paper copy; accepting records it through M39 (ADR-0107)",
    body: M31StaffSignatureRequestReview,
    response: M31StaffSignatureRequestView,
  },
  "POST /api/v1/admin/portal-signature-requests": {
    summary:
      "Send a patient an admission document to sign in the portal; one open request per patient and document kind (ADR-0107)",
    body: M31StaffSignatureRequestCreate,
    response: M31StaffSignatureRequestView,
  },
  "GET /api/v1/admin/portal-signature-requests": {
    summary: "A patient's signature requests, newest first (ADR-0107)",
    query: M31StaffSignatureRequestQuery,
    response: M31StaffSignatureRequestListResponse,
  },
  "POST /api/v1/admin/portal-signature-requests/:requestId/void": {
    summary: "Withdraw an open signature request with a coded reason (ADR-0107)",
    body: M31StaffSignatureRequestVoid,
    response: M31StaffSignatureRequestView,
  },
  "POST /api/v1/portal/amendments/submit": {
    summary: "Submit a §164.526 amendment request to M5; TOTP step-up",
    body: M31AmendmentSubmitRequest,
    response: M31AmendmentSubmitResponse,
  },
  "GET /api/v1/portal/amendments": {
    summary: "Own amendment requests (portal-submitted)",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/messages/channel": {
    summary: "The care-team channel id + last-read pointer (M36)",
    response: M31MessagesChannelResponse,
  },
  "GET /api/v1/portal/messages/history": {
    summary: "Patient-bound care-team message history (portal-safe M36 projection)",
    query: M31PortalMessageHistoryQuery,
    response: M31PortalMessageHistoryResponse,
  },
  "POST /api/v1/portal/messages/send": {
    summary: "Send to the care team (thin pass-through to M36)",
    body: M31MessageSendRequest,
    response: M31MessageSendResponse,
  },
  "GET /api/v1/portal/bereavement/program": {
    summary: "Bereavement program overview (M16 publicView), window-gated",
    response: M31LayListResponse,
  },
  "GET /api/v1/portal/bereavement/resources": {
    summary: "External grief resources (M40) + tenant catalog (M22)",
    response: M31LayListResponse,
  },
  "POST /api/v1/portal/bereavement/opt-out": {
    summary: "Self opt-out of the bereavement program (M16)",
    response: M31AckResponse,
  },
  "GET /api/v1/portal/bereavement/memorials": {
    summary:
      "The bereaved family's own memorial-service invitations (published services only; a virtual link once they said yes), window-gated (M16, ADR-0109 D10)",
    response: M31PortalMemorialInvitationListResponse,
  },
  "POST /api/v1/portal/bereavement/memorials/:invitationId/rsvp": {
    summary:
      "The family's own RSVP (yes with a guest count, no, maybe); 404 for another family's invitation, 409 `MEMORIAL_RSVP_CLOSED` after the RSVP-by date or once the service started, 409 `MEMORIAL_FULL` over capacity; `Idempotency-Key` required (M16, ADR-0109 D10)",
    body: M31PortalMemorialRsvpRequest,
    response: M31PortalMemorialInvitationResponse,
  },
  "GET /api/v1/portal/bereavement/library": {
    summary:
      "The agency's PUBLISHED grief library (title, summary, category, kind), window-gated (M16, ADR-0109 D10)",
    response: M31PortalLibraryListResponse,
  },
  "GET /api/v1/portal/bereavement/library/:itemId/url": {
    summary:
      "A short-lived URL for one published library file (`?part=transcript` for its transcript); M22's portal door serves the library type only and records the account and session first; never cached (M16, ADR-0109 D10)",
    query: M31PortalLibraryUrlQuery,
    response: M31PortalLibraryUrlResponse,
  },
  "POST /api/v1/portal/bereavement/mailing-preference": {
    summary:
      "Stop (allowMailings false) or resume (true) bereavement MAILINGS only — the contact stays in the program and calls continue (M16, ADR-0109 D10)",
    body: M31BereavementMailingPreferenceRequest,
    response: M31AckResponse,
  },
  "GET /api/v1/portal/notification-preferences": {
    summary: "Per-channel + quiet-hours notification preferences",
    response: M31NotificationPreferencesResponse,
  },
  "PATCH /api/v1/portal/notification-preferences/:id": {
    summary: "Update a notification preference (optimistic concurrency)",
    body: M31NotificationPreferenceUpdateRequest,
    response: M31AckResponse,
  },
  "POST /api/v1/portal/telehealth/visits/:visitId/join": {
    summary: "Portal-side telehealth join — mints a participant token (consent + ABAC gated)",
    response: M31TelehealthJoinResponse,
  },
  "POST /api/v1/telehealth/visits/:visitId/start-recording": {
    summary: "Start recording — D9 state-aware gate + step-up",
    body: M31StartRecordingRequest,
    response: M31AckResponse,
  },
  "POST /api/v1/telehealth/visits/:visitId/stop-recording": {
    summary: "Stop recording (idempotent)",
    response: M31AckResponse,
  },
  "POST /api/v1/telehealth/visits/:visitId/end": {
    summary: "Server-forced end of the telehealth visit",
    response: M31AckResponse,
  },
  "POST /api/v1/telehealth/webhooks/daily-co": {
    summary: "Signature-verified Daily.co webhook ingest (D13)",
    response: M31WebhookAckResponse,
  },
  "POST /api/v1/telehealth/webhooks/twilio-video": {
    summary: "Signature-verified Twilio Video webhook ingest (vendor-pluggable)",
    response: M31WebhookAckResponse,
  },
  "POST /api/v1/admin/portal-invitations": {
    summary: "Issue a magic-link portal invite (D4)",
    body: M31PortalInvitationIssueRequest,
    response: M31PortalInvitationIssueResponse,
  },
  "GET /api/v1/admin/portal-invitations": {
    summary: "Per-patient portal invite list",
    response: M31PortalInvitationListResponse,
  },
  "POST /api/v1/admin/portal-accounts/:id/invite-bereaved": {
    summary: "Issue a post-death bereaved invite (M16-coordinated)",
    body: M31InviteBereavedRequest,
    response: M31AckResponse,
  },
  "POST /api/v1/admin/portal-accounts/:id/suspend": {
    summary:
      "Org-admin temporary disable of a portal account; step-up. The `reason` is sealed and stored on the account (503 if no tenant key envelope is bound)",
    body: M31AccountSuspendRequest,
    response: M31AckResponse,
  },
  "POST /api/v1/admin/portal-accounts/:id/reinstate": {
    summary:
      "Reverse a portal-account suspension; step-up. The `reason` is sealed and stored on the account (503 if no tenant key envelope is bound)",
    body: M31AccountSuspendRequest,
    response: M31AckResponse,
  },
  "GET /api/v1/admin/portal-accounts": {
    summary: "Per-tenant portal account roster",
    response: M31PortalAccountListResponse,
  },
  "GET /api/v1/admin/portal-accounts/:id/access-grants": {
    summary: "Per-account grant list",
    response: M31PortalAccountGrantListResponse,
  },
  "GET /api/v1/admin/portal-accounts/:id/audit-views": {
    summary: "Per-account §164.528 disclosure-accounting view",
    response: M31PortalAuditViewResponse,
  },
  "GET /api/v1/admin/telehealth/visits": {
    summary: "Per-tenant telehealth visit roster",
    response: M31TelehealthVisitListResponse,
  },
  "GET /api/v1/admin/telehealth/visits/:id": {
    summary: "Per-visit telehealth detail",
    response: M31TelehealthVisitDetailResponse,
  },
  "POST /api/v1/admin/telehealth/visits/:id/halt-recording": {
    summary: "Compliance-officer emergency recording stop; step-up",
    response: M31AckResponse,
  },
  "GET /api/v1/auditor/portal-engagement/:engagementId": {
    summary: "Engagement-scoped auditor view of portal engagement",
    response: M31PortalEngagementResponse,
  },
};

// ---------------------------------------------------------------------------
// M32 AI Platform — §4.1 request contracts for the thirty-two-route surface
// (M32-T07). Every summary states what the boundary REFUSES, not just what it
// accepts: the generated client is the only place a web caller sees why a shape
// is illegal — and in this module the refusals ARE the governance model (the
// four `automated_*` kill-switch actor kinds are unspellable; no body carries a
// prompt, a response or a chart context; no body names an organization).
// ---------------------------------------------------------------------------
Object.assign(ROUTE_ENRICHMENTS, {
  // --- §2.2 capability registry + lifecycle (R1-R6) ---
  "POST /api/v1/ai/capabilities": {
    summary:
      "Register a capability into PROPOSED (R1). The SIGNER role rides the body and is checked against §2.2's own registration edge; the ACTING MEMBERSHIP is stamped from the session, so a caller may say which role they sign as and may not say that somebody else signed",
    body: M32RegisterCapabilityBody,
  },
  "POST /api/v1/ai/capabilities/:capabilityId/transitions": {
    summary:
      "Walk a §2.2 lifecycle edge (R4). STEP-UP: the stage-4 → stage-5 edge is what makes a capability servable against real charts. The FSM, the signer-role check and D10's evaluation-evidence check all re-run inside the service — the guard is the cheap early refusal, not the authority",
    body: M32TransitionCapabilityBody,
  },
  "POST /api/v1/ai/capabilities/:capabilityId/calibration": {
    summary:
      "Publish a calibration (R5): supersede the incumbent and insert the new `is_current` row in ONE store call — `ai_cap_calib_current_per_backend_idx` makes any other ordering a constraint violation rather than a race",
    body: M32PublishCalibrationBody,
  },
  // --- D8 kill switch (R7-R9) ---
  "POST /api/v1/ai/capabilities/:capabilityId/kill-switch": {
    summary:
      "Activate the kill switch (R7). `scope: 'platform'` writes the `organization_id IS NULL` row that stops EVERY agency and requires the safety-owner arm specifically; `scope: 'tenant'` resolves to the SESSION's org and never to a supplied id. The four `automated_*` actor kinds are UNSPELLABLE here, so a human cannot file a stop as though a monitor had raised it",
    body: M32ActivateKillSwitchBody,
  },
  "DELETE /api/v1/ai/capabilities/:capabilityId/kill-switch": {
    summary:
      "Lift the kill switch (R8). `resolutionNarrative` is REQUIRED (§3.2.12) and the activation half of the row is left ALONE — who stopped it and why is exactly what a post-mortem reads. Step-up is on this direction too: resuming a capability somebody paused during a SEV-1 is what a stolen session would want",
    body: M32DeactivateKillSwitchBody,
  },
  // --- §5.3 tenant opt-in / §5.4 clinician opt-out (R10-R15) ---
  "POST /api/v1/ai/tenant-opt-in": {
    summary:
      "Record the tenant opt-in (R10 / W4). The four §5.3.1 acknowledgments arrive as EVIDENCE — the reference strings and the attestation text AS SHOWN, not booleans — and W4.1's resolver decides whether they resolve. With the Phase-1 denying resolver every cloud-reachable opt-in is REFUSED, naming the specific gate",
    body: M32RecordTenantOptInBody,
  },
  "DELETE /api/v1/ai/tenant-opt-in/:capabilityId": {
    summary:
      "Revoke (default) or pause (`mode: 'pause'`) the tenant opt-in (R11 / §10.6). An unqualified DELETE WITHDRAWS: a route that silently paused would leave an agency believing it had stopped while the acknowledgment evidence — and M35's metering — said otherwise. A reason is ACCEPTED, never required",
    body: M32RevokeTenantOptInBody,
  },
  "POST /api/v1/ai/clinician-opt-out": {
    summary:
      "The clinician turns a capability off for herself (R13 / §5.4). Takes NO membership id — the acting membership is stamped from the session, so this cannot be pointed at a colleague. Idempotent by rule: a second tap returns the live row and writes nothing",
    body: M32RecordClinicianOptOutBody,
  },
  "DELETE /api/v1/ai/clinician-opt-out/:capabilityId": {
    summary:
      "The clinician re-enables the capability for herself (R14). The ROW IS KEPT and stamped `reverted_at` — §5.4's history is the record that she once declined, which is what makes a later coercion question answerable. A delete would erase the only evidence of it",
  },
  // --- §164.528 disclosure ledger (R16-R17) ---
  // --- D9 hallucination report → triage (R18-R20) ---
  "POST /api/v1/ai/hallucination-reports": {
    summary:
      "File a hallucination report (R18) — the only write a clinician makes in this module, and §5.5's widget's contract. The narrative is DEK-enveloped before it is stored; with no cipher bound the route refuses 503 rather than writing prose in the clear into a column named `_cipher`. A `critical` severity returns D16's SEV-1 follow-up PLAN attached, so the caller can see that filing this is about to stop a capability platform-wide",
    body: M32FileHallucinationReportBody,
  },
  "POST /api/v1/ai/hallucination-reports/:reportId/triage": {
    summary:
      "Record the triage decision (R20 / W5.5-5.6). The computed FOLLOW-UP rides the response for the §4.8 queue; `followUpAction: 'none'` is a RECORDED decision, so 'we decided nothing was needed' stays distinguishable from 'the worker never ran'",
    body: M32TriageHallucinationReportBody,
  },
  // --- W2 token spend (R21-R22) ---
  // --- W8 routing sovereignty (R23-R25) ---
  "POST /api/v1/ai/routing-overrides": {
    summary:
      "Pin a capability's routing (R23 / W8 `local_only`). `effectiveAt` defaults to NOW and not to the start of the day: a sovereignty decision takes effect when the admin makes it, and back-dating one would claim a period during which calls had already gone to a cloud backend",
    body: M32SetRoutingOverrideBody,
  },
  "DELETE /api/v1/ai/routing-overrides/:capabilityId": {
    summary:
      "Remove an override by CLOSING its §3.2.13 window (R24) — never by deleting the row. A delete would erase the record that the agency once required `local_only`, which is exactly the evidence a data-residency question asks for, and would free a window the EXCLUDE constraint had already reserved. 404 when no override is live, rather than a silent success that would read as 'removed'",
  },
  // --- D10 evaluation runs (R26-R28) ---
  "POST /api/v1/ai/evaluations": {
    summary:
      "Queue an evaluation run (R26). `status` is NOT an input — §3.2.11 inserts every run `pending`; a body that could set `passed` would let an operator mint the D10 evidence a stage-3 transition then cites, which is the one thing the evidence check exists to prevent",
    body: M32QueueEvaluationRunBody,
  },
  // --- §4.5 / §8.5 prompt registry (R29-R30) ---
  "POST /api/v1/ai/prompts/:capabilityKey/activate": {
    summary:
      "Activate a template version (R30). INSERT-AND-DEPRECATE, not a status flip: §3.5's immutability trigger rejects an UPDATE flipping an existing row to `active`. The ARTIFACT is read and hashed inside the service — the submitted `templateContentHash` is a claim to VERIFY, not a value to store. STEP-UP: the active template is what every consumer's D18 boot validator reads",
    body: M32ActivatePromptTemplateBody,
  },
  // --- D11 drift + backend health (R31-R32) ---
});

// M25 Medicaid ERA — separate nonposting review API; no Claim.MD posting operations are exposed here.
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/remittance/medicaid-era-reviews": {
    summary: "Tenant- and provider-scoped nonposting Medicaid ERA review worklist",
    query: M25MedicaidEraReviewQuerySchema,
    response: M25MedicaidEraReviewPageSchema,
  },
  "GET /api/v1/remittance/medicaid-era-reviews/:id": {
    summary: "Authorized PHI-minimal detail for a nonposting Medicaid ERA review",
    response: M25MedicaidEraReviewDetailSchema,
  },
  "GET /api/v1/remittance/medicaid-era-reviews/:id/history": {
    summary: "Append-only investigation history for a Medicaid ERA review",
    response: M25MedicaidEraReviewHistorySchema,
  },
  "POST /api/v1/remittance/medicaid-era-artifacts/:artifactId/evaluate": {
    summary: "Re-evaluate a scoped staged Medicaid ERA without posting or claim transitions",
    headers: { "Idempotency-Key": { required: true } },
    response: M25MedicaidEraEvaluateResultSchema,
  },
  "POST /api/v1/remittance/medicaid-era-reviews/:id/reassess": {
    summary: "Reassess an evaluator-qualified Medicaid ERA review using its server-resolved source",
    headers: { "Idempotency-Key": { required: true } },
    response: M25MedicaidEraEvaluateResultSchema,
  },
  "POST /api/v1/remittance/medicaid-era-reviews/:id/disposition": {
    summary: "Record a versioned nonposting Medicaid ERA investigation disposition",
    headers: { "Idempotency-Key": { required: true } },
    body: M25MedicaidEraDispositionSchema,
    response: M25MedicaidEraDispositionResultSchema,
  },
  "POST /api/v1/remittance/medicaid-era-reviews/:id/notes": {
    summary: "Append a coded, PHI-minimal note to a Medicaid ERA investigation",
    headers: { "Idempotency-Key": { required: true } },
    body: M25MedicaidEraNoteSchema,
    response: M25MedicaidEraDispositionResultSchema,
  },
});

Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/encounters/:encounterId/in-home-respite": {
    summary:
      "Read delivered in-home respite evidence derived from a signed encounter; this is clinical evidence only and does not establish pricing or institutional billing qualification",
    response: M8InHomeRespiteEvidenceListSchema,
  },
  "POST /api/v1/encounters/:encounterId/in-home-respite": {
    summary:
      "Record delivered in-home respite evidence from a signed encounter after an authorized clinician attests to the documented service; no reimbursement or billing code is inferred",
    response: M8InHomeRespiteEvidenceViewSchema,
  },
  "POST /api/v1/encounters/:encounterId/in-home-respite/corrections": {
    summary:
      "Correct an in-home respite service observation from its signed source encounter using an expected evidence version; the prior observation remains auditable",
    body: M8InHomeRespiteCorrectionBodySchema,
    response: M8InHomeRespiteEvidenceViewSchema,
  },
});

// ── M6 Admission, Election & Certification (§4.2). All 46 routes published NO request/response contract
// (client typed every body/query/response as `never`), so the module's 40-route enrichment deficit was the
// single largest in the corpus. Each entry reuses the SAME TypeBox schema the handler `parse`s (bodies +
// list queries) or a response DTO pinned to the service read view by a compile-time `Conforms` alias.
Object.assign(ROUTE_ENRICHMENTS, {
  // Referral (routes 1–7)
  "POST /api/v1/referrals": { summary: "Receive a referral (§5.1)", body: ReferralCreateSchema },
  "GET /api/v1/referrals": {
    summary: "Referral worklist (cursor-paginated; `q` searches the name at receipt, referrer, dx)",
    query: ReferralListQuerySchema,
    response: M6ReferralListResponseSchema,
  },
  "GET /api/v1/referrals/:id": {
    summary: "One referral's summary + state",
    response: M6SummaryRowResponseSchema,
  },
  "PATCH /api/v1/referrals/:id": { summary: "Update a referral", body: ReferralUpdateSchema },
  "POST /api/v1/referrals/:id/review": {
    summary: "Start referral review",
    body: ReferralReviewSchema,
  },
  "POST /api/v1/referrals/:id/patient-matches": {
    summary: "Run M5 patient matching for a referral",
    body: ReferralPatientMatchSchema,
  },
  "POST /api/v1/referrals/:id/confirm-patient": {
    summary: "Confirm an existing canonical M5 patient for a referral",
    body: ReferralPatientConfirmSchema,
  },
  "POST /api/v1/referrals/:id/create-patient": {
    summary: "Create a canonical M5 patient from referral intake data",
    body: ReferralPatientCreateSchema,
  },
  "POST /api/v1/referrals/:id/qualify": {
    summary: "Qualify a referral after patient resolution and intake readiness checks",
    body: ReferralQualifySchema,
  },
  "POST /api/v1/referrals/:id/triage": {
    summary: "Record a triage outcome (eligible/ineligible)",
    body: ReferralTriageSchema,
  },
  "POST /api/v1/referrals/:id/accept": {
    summary: "Accept a referral → seed the admission",
    body: ReferralAcceptSchema,
    response: ReferralAcceptResponseSchema,
  },
  "POST /api/v1/referrals/:id/convert": {
    summary: "Convert a qualified referral into exactly one pending admission",
    body: ReferralConvertSchema,
    response: ReferralAcceptResponseSchema,
  },
  "POST /api/v1/referrals/:id/decline": {
    summary: "Decline a referral",
    body: ReferralDeclineSchema,
  },
  "POST /api/v1/referrals/:id/notes": {
    summary: "Add an append-only referral note",
    body: ReferralNoteCreateSchema,
    response: ReferralNoteResponseSchema,
  },
  "GET /api/v1/referrals/:id/notes": {
    summary: "List referral notes",
    response: ReferralNoteListResponseSchema,
  },
  "GET /api/v1/referrals/:id/activity": {
    summary: "Read the referral business activity timeline",
    response: ReferralActivityListResponseSchema,
  },
  "POST /api/v1/referrals/:id/priority": {
    summary: "Update referral priority",
    body: ReferralPrioritySchema,
    response: M6SummaryRowResponseSchema,
  },
  "POST /api/v1/referrals/:id/assign": {
    summary: "Assign or clear a referral owner",
    body: ReferralAssignSchema,
    response: M6SummaryRowResponseSchema,
  },
  "POST /api/v1/referrals/:id/pending-information": {
    summary: "Request missing information and move the referral to pending-information",
    body: ReferralPendingInformationSchema,
    response: M6SummaryRowResponseSchema,
  },
  "POST /api/v1/referrals/:id/duplicate": {
    summary: "Mark a referral as duplicate",
    body: ReferralTerminalSchema,
    response: M6SummaryRowResponseSchema,
  },
  "POST /api/v1/referrals/:id/withdraw": {
    summary: "Withdraw a referral",
    body: ReferralTerminalSchema,
    response: M6SummaryRowResponseSchema,
  },
  // Admission (routes 8–14)
  "POST /api/v1/admissions": {
    summary: "Create an admission (§5.2)",
    body: AdmissionCreateSchema,
    response: M6SummaryRowResponseSchema,
  },
  "GET /api/v1/admissions": {
    summary: "Admission census (cursor-paginated, filterable by state)",
    query: AdmissionListQuerySchema,
    response: M6AdmissionSummaryPageResponseSchema,
  },
  "GET /api/v1/admissions/:id": {
    summary: "Admission aggregate + the R-AC-01 activation gate (route 10, §5.2.4/§5.2.5)",
    response: AdmissionDetailResponseSchema,
  },
  "GET /api/v1/admissions/:id/readiness": {
    summary: "Admission intake readiness requirements for activation",
    response: AdmissionReadinessResponseSchema,
  },
  "PATCH /api/v1/admissions/:id": { summary: "Update an admission", body: AdmissionUpdateSchema },
  "POST /api/v1/admissions/:id/hold": {
    summary: "Place the admission on hold",
    body: AdmissionHoldSchema,
  },
  "POST /api/v1/admissions/:id/resume": {
    summary: "Resume a held admission",
    body: AdmissionResumeSchema,
  },
  "POST /api/v1/admissions/:id/activate": {
    summary: "Activate the admission (only when the R-AC-01 gate is satisfied)",
    body: AdmissionActivateSchema,
  },
  "POST /api/v1/admissions/:id/admission-recommendation": {
    summary:
      "Record the 42 CFR 418.25(a) physician admission recommendation (medical director, physician designee, or the patient's IDG physician; attending consultation)",
    body: AdmissionRecommendationSchema,
    response: M6SummaryRowResponseSchema,
  },
  "GET /api/v1/admissions/:id/physician-signers": {
    summary:
      "Physicians eligible to sign for this admission's patient under 42 CFR 418.25(a)/418.26(b), with their capacities",
    response: PhysicianSignerListResponseSchema,
  },
  // Election statement & period (routes 15–21)
  "POST /api/v1/admissions/:id/election-statements": {
    summary: "Draft the beneficiary's election statement",
    body: ElectionStatementDraftSchema,
  },
  "GET /api/v1/election-statements/:id": {
    summary: "One election statement's summary + state",
    response: ElectionStatementDetailResponseSchema,
  },
  "POST /api/v1/election-statements/:id/sign": {
    summary: "Sign the election statement",
    body: ElectionSignSchema,
  },
  // Milestone 10a — NOMNC delivery + BFCC-QIO expedited review record-keeping (typed facts, typed deadlines).
  "GET /api/v1/admissions/:id/nomnc": {
    summary:
      "NOMNC delivery record, history, QIO review, typed deadlines and the prompts for what is missing",
    query: M6NomncOverviewQuerySchema,
    response: M6NomncOverviewSchema,
  },
  "POST /api/v1/admissions/:id/nomnc": {
    summary:
      "Record a NOMNC delivery as typed (date AND time, source note); supersedes the active record when asked",
    body: M6NomncRecordNoticeSchema,
    response: M6NomncNoticeViewSchema,
    status: 201,
  },
  "PATCH /api/v1/admissions/:id/nomnc/:noticeId": {
    summary: "Record the acknowledgement, attach the copy, or amend the delivery note",
    body: M6NomncPatchNoticeSchema,
    response: M6NomncNoticeViewSchema,
  },
  "POST /api/v1/admissions/:id/nomnc/:noticeId/withdraw": {
    summary: "Withdraw an active NOMNC record (reason required)",
    body: M6NomncWithdrawNoticeSchema,
    response: M6NomncNoticeViewSchema,
  },
  "POST /api/v1/admissions/:id/nomnc/:noticeId/expedited-review": {
    summary:
      "Open the BFCC-QIO expedited review for a NOMNC (care team and compliance are alerted)",
    body: M6NomncOpenReviewSchema,
    response: M6NomncReviewViewSchema,
    status: 201,
  },
  "POST /api/v1/admissions/:id/nomnc/:noticeId/deadlines": {
    summary: "Type a deadline from the notice (date AND time, mandatory source note)",
    body: M6NomncAddDeadlineSchema,
    response: M6NomncDeadlineViewSchema,
    status: 201,
  },
  "PATCH /api/v1/admissions/:id/expedited-reviews/:reviewId": {
    summary: "Record the DENC / records-sent facts or the QIO decision",
    body: M6NomncPatchReviewSchema,
    response: M6NomncReviewViewSchema,
  },
  "POST /api/v1/admissions/:id/expedited-reviews/:reviewId/withdraw": {
    summary: "Withdraw an open QIO review",
    body: M6NomncWithdrawReviewSchema,
    response: M6NomncReviewViewSchema,
  },
  "POST /api/v1/admissions/:id/expedited-reviews/:reviewId/deadlines": {
    summary:
      "Type a DENC / records / decision deadline from the QIO's call (date AND time, source note)",
    body: M6NomncAddDeadlineSchema,
    response: M6NomncDeadlineViewSchema,
    status: 201,
  },
  "PATCH /api/v1/admissions/:id/expedited-deadlines/:deadlineId": {
    summary: "Edit a typed deadline or mark it met",
    body: M6NomncPatchDeadlineSchema,
    response: M6NomncDeadlineViewSchema,
  },
  // FY2027 — the 42 CFR 418.24(c)/(d) election statement addendum.
  "GET /api/v1/admissions/:id/election-addendum": {
    summary: "Election statement addendum: current version, history and open 418.24(d) windows",
    response: M6ElectionAddendumOverviewSchema,
  },
  "POST /api/v1/admissions/:id/election-addendum": {
    summary:
      "Draft the addendum (initial), refresh the draft, or start an update after a plan-of-care change",
    body: M6ElectionAddendumDraftSchema,
    response: M6ElectionAddendumOverviewSchema,
  },
  "PATCH /api/v1/admissions/:id/election-addendum/:addendumId": {
    summary: "Edit a draft addendum (items, diagnoses, explanation)",
    body: M6ElectionAddendumPatchSchema,
    response: M6ElectionAddendumViewSchema,
  },
  "POST /api/v1/admissions/:id/election-addendum/:addendumId/furnish": {
    summary: "Furnish the addendum in writing (renders the PDF; closes the 418.24(d) window)",
    body: M6ElectionAddendumFurnishSchema,
    response: M6ElectionAddendumViewSchema,
  },
  "POST /api/v1/admissions/:id/election-addendum/:addendumId/signature": {
    summary: "Record the beneficiary's or representative's receipt signature (418.24(c)(9))",
    body: M6ElectionAddendumSignatureSchema,
    response: M6ElectionAddendumViewSchema,
  },
  "POST /api/v1/admissions/:id/election-addendum/:addendumId/refusal": {
    summary: "Record a refusal to sign, with the reason (418.24(c)(9))",
    body: M6ElectionAddendumRefusalSchema,
    response: M6ElectionAddendumViewSchema,
  },
  "POST /api/v1/admissions/:id/election-addendum/:addendumId/signature/uploaded-evidence": {
    summary:
      "Attach a scanned signed paper copy as the receipt signature (418.24(c)(9)); a draft needs furnishedAt and is furnished on paper in the same step",
    body: M6ElectionAddendumUploadedSignatureSchema,
    response: M6ElectionAddendumViewSchema,
  },
  "POST /api/v1/admissions/:id/election-addendum/:addendumId/refusal/uploaded-evidence": {
    summary:
      "Attach a scanned paper copy documenting a refusal to sign, with the reason (418.24(c)(9))",
    body: M6ElectionAddendumUploadedRefusalSchema,
    response: M6ElectionAddendumViewSchema,
  },
  "POST /api/v1/admissions/:id/election-addendum/:addendumId/signature-not-required": {
    summary:
      "Record that the patient died, revoked or was discharged before furnish/signature (418.24(d)(3)/(4))",
    body: M6ElectionAddendumSignatureNotRequiredSchema,
    response: M6ElectionAddendumViewSchema,
  },
  "POST /api/v1/election-statements/:id/void": {
    summary: "Void an election statement",
    body: ElectionVoidSchema,
  },
  "POST /api/v1/election-periods/:id/election-statement/uploaded-evidence": {
    summary:
      "Attach an uploaded election-statement document (unsigned or signed) to the election period",
    body: UploadedElectionEvidenceSchema,
    status: 201,
  },
  "POST /api/v1/election-statements/:id/sign/uploaded-evidence": {
    summary:
      "Attach uploaded signature evidence to an election statement (server records documentState 'signed')",
    body: UploadedElectionEvidenceSchema,
    status: 201,
  },
  "GET /api/v1/admissions/:id/election-periods": {
    summary: "The admission's benefit-period ladder",
    response: ElectionPeriodListResponseSchema,
  },
  "GET /api/v1/patients/:patientId/admissions": {
    summary:
      "The patient's admissions, newest first (F-065). Every clinical create is keyed by admissionId and nothing could resolve one for a patient — the org-wide census takes no patient filter and its items carry no patientId",
    response: M6PatientAdmissionsResponseSchema,
  },
  "GET /api/v1/patients/:patientId/election-certification": {
    summary:
      "The patient's Election & Certification aggregate (admission + period ladder + windows)",
    response: PatientElectionCertificationResponseSchema,
  },
  "POST /api/v1/admissions/:id/election-periods": {
    summary: "Open the next benefit period",
    body: ElectionPeriodCreateSchema,
  },
  "PATCH /api/v1/election-periods/:id": {
    summary: "Patch a pending election period",
    body: ElectionPeriodPatchSchema,
  },
  // CTI (routes 22–27)
  "POST /api/v1/election-periods/:id/cti": {
    summary: "Draft the certification of terminal illness for the period",
    body: CtiDraftSchema,
  },
  "POST /api/v1/election-periods/:id/cti/uploaded-evidence": {
    summary: "Attach an uploaded CTI document (unsigned or signed) to the election period",
    body: UploadedCtiEvidenceSchema,
    status: 201,
  },
  "GET /api/v1/cti/:id": {
    summary: "One CTI's summary + state",
    response: CtiDetailResponseSchema,
  },
  "POST /api/v1/cti/:id/sign-hospice-md": {
    summary: "Hospice medical director signs the CTI",
    body: CtiHospiceMdSignSchema,
  },
  "POST /api/v1/cti/:id/sign-attending": {
    summary: "Attending physician signs the CTI (period 1)",
    body: CtiSignSchema,
  },
  "POST /api/v1/cti/:id/void": { summary: "Void a CTI", body: CtiVoidSchema },
  "POST /api/v1/cti/:id/mark-late": {
    summary: "Mark a CTI signed late (written-cert deadline)",
    body: CtiMarkLateSchema,
  },
  // F2F (routes 28–32)
  "POST /api/v1/admissions/:id/face-to-face": {
    summary: "Schedule the face-to-face recertification encounter",
    body: F2fScheduleSchema,
  },
  "GET /api/v1/face-to-face/:id": {
    summary: "One F2F encounter's summary + state",
    response: F2fDetailResponseSchema,
  },
  "POST /api/v1/face-to-face/:id/complete": {
    summary: "Mark the F2F encounter completed",
    body: F2fCompleteSchema,
  },
  "POST /api/v1/face-to-face/:id/attest": {
    summary: "Physician attests the F2F encounter (§6.2 ABAC)",
    body: F2fAttestSchema,
  },
  "POST /api/v1/face-to-face/:id/override-window": {
    summary: "Override the F2F timing window (privileged)",
    body: F2fOverrideWindowSchema,
  },
  "POST /api/v1/face-to-face/:id/correction": {
    summary: "Ask for a face-to-face to be marked entered in error (privacy officer)",
    body: F2fCorrectionSchema,
  },
  "POST /api/v1/face-to-face/:id/correction/approve": {
    summary: "Second-person approval of a face-to-face correction (doctor, not an administrator)",
    body: F2fCorrectionApproveSchema,
  },
  // Level of care (routes 33–35)
  "POST /api/v1/admissions/:id/level-of-care": {
    summary: "Record a level-of-care change (§5.6)",
    body: LocChangeSchema,
  },
  "GET /api/v1/admissions/:id/level-of-care": {
    summary: "The admission's level-of-care history",
    response: M6SummaryItemsResponseSchema,
  },
  "PATCH /api/v1/level-of-care/:id": {
    summary: "Correct a level-of-care period",
    body: LocPatchSchema,
  },
  "POST /api/v1/level-of-care/:id/confirm-bed": {
    summary:
      "The §2.3.5 confirm handshake — verifies a real M37 bed assignment, then assigning → active",
    body: LocConfirmBedSchema,
  },
  // Revocation / transfer / discharge (routes 36–40)
  "POST /api/v1/admissions/:id/revocation": {
    summary: "Record a benefit revocation",
    body: RevocationCreateSchema,
    status: 201,
    response: M6SummaryRowResponseSchema,
  },
  "POST /api/v1/admissions/:id/transfer-out": {
    summary: "Transfer the beneficiary out to another hospice",
    body: TransferOutSchema,
    status: 201,
    response: M6SummaryRowResponseSchema,
  },
  "POST /api/v1/admissions/:id/transfer-in": {
    summary: "Transfer a beneficiary in (inherits the prior benefit period)",
    body: TransferInSchema,
    status: 201,
    response: TransferInResponseSchema,
  },
  "POST /api/v1/admissions/:id/discharge": {
    summary: "Discharge the admission (§6.3: permission key derived from reason)",
    body: DischargeCreateSchema,
    status: 201,
    response: DischargeCreateResponseSchema,
  },
  "POST /api/v1/discharges/:id/cosign-for-cause": {
    summary:
      "Physician cosign of a for-cause discharge — the 42 CFR 418.26(b) discharge order (medical director, physician designee, or the patient's IDG physician)",
    body: DischargeCosignSchema,
    response: M6SummaryRowResponseSchema,
  },
  "GET /api/v1/discharges/:id/cosign-context": {
    summary: "Current pending discharge event and its version for an authorized cosigner",
    response: DischargeCosignContextResponseSchema,
  },
  "POST /api/v1/discharges/:id/decline-for-cause": {
    summary:
      "Decline a for-cause discharge awaiting cosign — the discharge is voided and the admission stays active (the filer cannot cosign their own filing; another director decides)",
    body: DischargeDeclineSchema,
    response: M6SummaryRowResponseSchema,
  },
  "GET /api/v1/admissions/:id/discharge-order": {
    summary:
      "The admission's 42 CFR 418.26(b) discharge order and for-cause cosigner (null until discharged)",
    response: DischargeOrderResponseSchema,
  },
  // After-the-fact claim details (discharge-details-routes.ts)
  "GET /api/v1/admissions/:id/discharge-details": {
    summary:
      "The admission's stay-ending record (completed discharge / transfer-out) and the claim detail it lacks",
    response: DischargeDetailsViewSchema,
  },
  "POST /api/v1/discharges/:id/place-of-death": {
    summary:
      "Record the place of death on a completed death discharge (claim patient status 40/41/42); a recorded value is replaced only with a correctionReason",
    body: PlaceOfDeathRecordSchema,
    response: DischargeDetailRecordResultSchema,
  },
  "GET /api/v1/admissions/:id/readmission-context": {
    summary:
      "Readmission plan for a live-discharged admission: the previous stay, the suggested next benefit period from our own history (Medicare counts periods across all hospices — confirm in HETS / ELGA / ELGH), the chosen period's requirements (certification signers, face-to-face window, NOE due date), the two-tier RHC carry-over, and whether the prior election's NOTR / final claim is on file (a new NOE is blocked until it is)",
    query: BenefitPeriodPlanQuerySchema,
    response: BenefitPeriodPlanSchema,
  },
  "GET /api/v1/patients/:patientId/benefit-period-plan": {
    summary:
      "Benefit-period plan for any new admission of the patient: the suggested first benefit period from our own history (1 when the patient was never served), its requirements and the prior election's close-out status",
    query: BenefitPeriodPlanQuerySchema,
    response: BenefitPeriodPlanSchema,
  },
  "GET /api/v1/discharges/worklist": {
    summary:
      "End-of-episode worklist, one bucket per call: admissions ready for a discharge / transfer-out / revocation / death, stay-ending records missing a claim detail, and for-cause discharges awaiting cosign (the last needs discharge.cosign_for_cause); milestone 10a adds the open QIO reviews and the NOMNC records with no appeal-request deadline typed (both need nomnc.read)",
    query: DischargeWorklistQuerySchema,
    response: DischargeWorklistResponseSchema,
  },
  "POST /api/v1/transfers/:id/receiving-care-setting": {
    summary:
      "Record where the receiving hospice cares for the patient on a transfer-out (claim patient status 50/51); a recorded value is replaced only with a correctionReason",
    body: ReceivingCareSettingRecordSchema,
    response: DischargeDetailRecordResultSchema,
  },
  // NOR (routes 41–42)
  "POST /api/v1/admissions/:id/nor": {
    summary: "Acknowledge the notice of rights",
    body: NorAcknowledgeSchema,
  },
  "POST /api/v1/admissions/:id/nor/uploaded-evidence": {
    summary:
      "Attach an uploaded, externally acknowledged notice-of-rights document (M22 document version)",
    body: UploadedNoticeOfRightsSchema,
    status: 201,
  },
  "GET /api/v1/admissions/:id/nor": {
    summary: "The admission's notice-of-rights acknowledgment",
    response: NorDetailResponseSchema,
  },
  // Compliance windows (routes 43–46)
  "GET /api/v1/admissions/:id/compliance-windows": {
    summary: "Open compliance windows for the admission",
    response: M6ComplianceWindowItemsResponseSchema,
  },
  "GET /api/v1/compliance-windows": {
    summary:
      "Org-wide compliance-window worklist (cursor-paginated; rows carry the window kind and due instant)",
    query: M6ComplianceListQuerySchema,
    response: M6ComplianceWindowPageResponseSchema,
  },
  "POST /api/v1/compliance-windows/:id/close": {
    summary: "Close a compliance window",
    body: M6ComplianceCloseSchema,
  },
  "POST /api/v1/compliance-windows/:id/override": {
    summary: "Override a compliance window (privileged, §6.4 ABAC)",
    body: M6ComplianceOverrideSchema,
  },
});

// ── M07 Care Plan (IPOC) — §4.1 (19 routes) ──────────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/patients/:patientId/care-plan": {
    summary: "The patient's care plan aggregate (SUD-filtered per §7.6)",
    response: M7CarePlanForPatientResponseSchema,
  },
  "POST /api/v1/patients/:patientId/care-plan": {
    summary: "Bootstrap the care plan + its initial draft version",
    body: M7BootstrapCarePlanSchema,
  },
  "GET /api/v1/care-plans/:planId/versions": {
    summary: "The plan's version ladder",
    response: M7CarePlanVersionPageResponseSchema,
  },
  "GET /api/v1/care-plans/:planId/versions/:versionId": {
    summary: "One care-plan version's detail + signature state",
    response: M7CarePlanVersionResponseSchema,
  },
  "GET /api/v1/care-plans/:planId/readiness": {
    summary: "Backend-authoritative readiness for the current open care-plan version",
    response: M7CarePlanReadinessResponseSchema,
  },
  "GET /api/v1/care-plans/:planId/versions/:versionId/proposed-changes": {
    summary: "Proposed IDG care-plan changes for a governed review version",
    response: M7CarePlanProposedChangesResponseSchema,
  },
  "GET /api/v1/care-plans/:planId/review-status": {
    summary: "Backend-derived 15-day care-plan review status",
    response: M7CarePlanReviewStatusResponseSchema,
  },
  "POST /api/v1/care-plans/:planId/versions": {
    summary: "Open a new care-plan version",
    body: M7CreateVersionSchema,
  },
  "POST /api/v1/care-plans/:planId/versions/:versionId/finalize": {
    summary: "Finalize a version to in-review (locks the Required Signer Set)",
    body: M7FinalizeVersionSchema,
  },
  "POST /api/v1/care-plans/:planId/versions/:versionId/signatures": {
    summary: "Record a signature toward the version's §11 D5 quorum",
    body: M7SignVersionSchema,
  },
  "POST /api/v1/care-plans/:planId/versions/:versionId/return-to-draft": {
    summary: "Return an in-review version to draft (clears signatures, D8)",
    body: M7ReturnToDraftSchema,
  },
  "POST /api/v1/care-plans/:planId/problems": {
    summary: "Add a problem to the plan",
    body: M7CreateProblemSchema,
  },
  "PATCH /api/v1/care-plans/:planId/problems/:elementId": {
    summary: "Patch a problem (optimistic If-Match)",
    body: M7PatchProblemSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "POST /api/v1/care-plans/:planId/problems/:elementId/resolve": {
    summary: "Resolve a problem with a resolution note",
    body: M7ResolveProblemSchema,
  },
  "POST /api/v1/care-plans/:planId/goals": {
    summary: "Add a goal (agent-stated requires active DPOA consent)",
    body: M7CreateGoalSchema,
  },
  "PATCH /api/v1/care-plans/:planId/goals/:elementId": {
    summary: "Patch a goal (verbatim original_text immutable, D6)",
    body: M7PatchGoalSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "POST /api/v1/care-plans/:planId/interventions": {
    summary: "Add an intervention (§7.4 discipline_scope enforced)",
    body: M7CreateInterventionSchema,
  },
  "PATCH /api/v1/care-plans/:planId/interventions/:elementId": {
    summary: "Patch an intervention (optimistic If-Match)",
    body: M7PatchInterventionSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "POST /api/v1/care-plans/:planId/interventions/:elementId/discontinue": {
    summary: "Discontinue an intervention",
    body: M7DiscontinueInterventionSchema,
  },
  "GET /api/v1/care-plans/:planId/summary": {
    summary: "The plan's lay-language active summary",
    response: M7CarePlanSummaryResponseSchema,
  },
  "GET /api/v1/care-plans/:planId/overdue-status": {
    summary: "The 5-/15-day CoP 418.56 review-gate status",
    query: M7RelevantElementsQuerySchema,
    response: M7OverdueStatusResponseSchema,
  },
  "GET /api/v1/internal/care-plan/relevant-elements": {
    summary: "Encounter element picker (active problems/goals/interventions by discipline)",
    query: M7RelevantElementsQuerySchema,
    response: M7RelevantElementsResponseSchema,
  },
  // F-238 dx-writeback — DocLens-proposed diagnoses (never charted until a clinician accepts).
  "GET /api/v1/care-plans/:planId/problem-proposals": {
    summary: "WardenLens-proposed diagnoses on the plan (SUD-filtered per §7.6)",
    query: M7ProblemProposalListQuerySchema,
    response: M7ProblemProposalListResponseSchema,
  },
  "POST /api/v1/care-plans/:planId/change-proposals": {
    summary:
      "Record a plan change while documenting a visit (add or resolve a problem, add or update a goal, add or discontinue an intervention). It stays a draft only its author sees until the visit is finalized, then waits on the review list; the signed plan is never edited by this call",
    body: M7CreateChangeProposalSchema,
    response: M7CarePlanChangeProposalViewSchema,
    status: 201,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "PUT /api/v1/care-plans/:planId/change-proposals/:proposalId": {
    summary: "Replace one of the caller's own draft plan-change proposals",
    body: M7ReplaceChangeProposalSchema,
    response: M7CarePlanChangeProposalViewSchema,
  },
  "DELETE /api/v1/care-plans/:planId/change-proposals/:proposalId": {
    summary:
      "Withdraw one of the caller's own draft plan-change proposals (and any dependent drafts)",
    response: M7WithdrawChangeProposalResponseSchema,
  },
  "GET /api/v1/care-plans/:planId/change-proposals": {
    summary:
      "The plan's change proposals for review (pending by default; accepted or dismissed by status). Part 2 proposals are omitted without disclosure and `redacted` says so",
    query: M7ChangeProposalPlanListQuerySchema,
    response: M7CarePlanChangeProposalListResponseSchema,
  },
  "GET /api/v1/patients/:patientId/care-plan-change-proposals": {
    summary:
      "Plan-change proposals for a patient. With `sourceEncounterId` it returns that visit's proposals including the caller's own drafts (the note composer's list)",
    query: M7ChangeProposalPatientListQuerySchema,
    response: M7CarePlanChangeProposalListResponseSchema,
  },
  "POST /api/v1/care-plans/:planId/change-proposals/:proposalId/dismiss": {
    summary: "Dismiss a pending plan-change proposal with a coded reason",
    body: M7DismissChangeProposalSchema,
    response: M7DismissChangeProposalResponseSchema,
  },
  "POST /api/v1/care-plans/:planId/change-proposals/:proposalId/accept": {
    summary:
      "Accept a pending plan-change proposal: runs the manual route's own operation under the accepter's discipline scope, in one transaction. Idempotent",
    response: M7AcceptChangeProposalResponseSchema,
  },
  "POST /api/v1/care-plans/:planId/problem-proposals/:proposalId/accept": {
    summary: "Accept a proposed diagnosis: the clinician sets kind; creates the problem",
    body: M7AcceptProblemProposalSchema,
    response: M7AcceptProblemProposalResponseSchema,
  },
  "POST /api/v1/care-plans/:planId/problem-proposals/:proposalId/dismiss": {
    summary: "Dismiss a proposed diagnosis (nothing is charted)",
    body: M7DismissProblemProposalSchema,
    response: M7DismissProblemProposalResponseSchema,
  },
});

// ── M08 Encounters & Visit Notes (§4.1, 31 routes) ────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/encounters": {
    summary: "Create a draft encounter",
    body: M8CreateEncounterSchema,
    response: M8CreatedEncounterResponseSchema,
  },
  "GET /api/v1/encounters/visit-reasons": {
    summary:
      "The reasons for visit a clinician may choose on one (encounter type × discipline) pair — read by the New Encounter form before the encounter exists, so an unscheduled visit can start with its reason chosen",
    query: M8VisitReasonsQuerySchema,
    response: M8VisitReasonsResponseSchema,
  },
  "GET /api/v1/encounters": {
    summary: "List encounters for the org (filterable)",
    query: M8EncounterListQuerySchema,
    response: M8EncounterListResponseSchema,
  },
  "GET /api/v1/encounters/cosignature-queue": {
    summary:
      "RN/Supervisor cosignature work queue with SLA chips (§5.5): every open cosignature request of the tenant. Each entry is the encounter plus `cosign`, which says which request it is: a NOTE awaiting its cosigner (`subject: note`) or an AMENDMENT of a signed note awaiting its own (`subject: addendum`, with `addendumId`; the entry is then the parent encounter, which stays signed or cosigned), with the request id, its status and when it was routed (the start of its own 12h/24h/48h clock) (ADR-0114 VN-D30)",
    response: M8CosignatureQueueResponseSchema,
  },
  "GET /api/v1/encounters/my-drafts": {
    summary:
      "My notes: the caller's open encounters (draft and finalized: a note is closed only once signed), each with its visit-note closure clock (`closure.clockStartedAt`, `deadlineAt`, `stage`; a legacy note with no clock has null instants and stage ok). Nearest deadline first, legacy last",
    response: M8MyNotesResponseSchema,
  },
  "GET /api/v1/encounters/:encounterId": {
    summary:
      "Read one encounter (selections + signatures + addenda; §7.6 SUD-redacted per caller, §5.2). `finalDocumentation` is the pinned note as the SESSION viewer may read it (ADR-0114, VN-D13): a viewer with 42 CFR Part 2 disclosure, or a note with no Part 2 derived section, gets the note as pinned; any other viewer gets each Part 2 derived section replaced by a generic withheld marker (a finalized note not yet signed, whose sections are not sealed yet, is withheld whole when its text carries Part 2 content). With amendments (VN-D30) it is the CURRENT view, the latest signed text per section. `finalDocumentationView` is the same view as structured data (a withheld section has `text: null`, so no marker string reaches a client as data; `amendedByAddendumId` and `signedAt` say which version each section shows, and a withheld section keeps only its position: `sectionId`, `amendedByAddendumId` and `signedAt` are null), and `noteHistory` lists every version of each amended section (author, date, addendum) under the same per-viewer rule, one decision for every field: a reader without Part 2 disclosure gets a section with a Part 2 derived version at ANY time (the original or any amendment, whatever the latest text holds) withheld whole in the current view, omitted from the history (null when none is left), and dropped from `addenda[].amendsSectionIds`; an addendum whose every named section is withheld reads as a free addendum (`cosignStatus` not_required), one with a visible named section keeps its `cosignStatus`. 503 NOTE_VIEW_UNAVAILABLE when the Part 2 disclosure check cannot be decided (never a silent denial)",
    response: M8EncounterViewResponseSchema,
  },
  "PATCH /api/v1/encounters/:encounterId/selections": {
    summary:
      "Write the draft's HearthNote selection tree (§7.7 If-Match). Returns the Layer-1 assembly of what was stored",
    body: M8UpdateSelectionsSchema,
    response: M8SelectionsUpdateResponseSchema,
    headers: IF_MATCH_HEADER,
  },
  "GET /api/v1/encounters/:encounterId/template": {
    summary:
      "The authoring menu (F-063) — the resolved HearthNote template with the vocabulary entries each section accepts for this encounter's (type × discipline) pair. Without it a note composer can only guess at `sectionId`/`code`, which the PATCH carries as free strings",
    response: M8EncounterTemplateResponseSchema,
  },
  "GET /api/v1/encounters/:encounterId/fall-incidents": {
    summary:
      "The patient's recorded falls (Quality incident register) this visit can follow up — id, org-local date and severity only, newest first. `unavailable` is true when the register could not be read. The body names the visit's `patientId`, so the read is accounted against the patient",
    response: M8FallIncidentsResponseSchema,
  },
  "GET /api/v1/encounters/:encounterId/mileage": {
    summary:
      "The encounter's mileage row as recorded, or null (F-063: POST/PATCH .../mileage wrote a real row and nothing returned it — the write-only shape #92 fixed for vitals)",
    response: M8MileageViewResponseSchema,
  },
  "GET /api/v1/encounters/:encounterId/selections": {
    summary:
      "Read the stored HearthNote selection tree back, with its assembled Layer-1 narrative. The body names the visit's `patientId`, so the read is accounted against the patient. A finalized or signed note answers its pinned text with `editedNarrativeStale: false`",
    response: M8SelectionsViewResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/vitals": {
    summary: "Capture a vitals set",
    body: M8CaptureVitalsSchema,
    response: M8VitalsResultResponseSchema,
  },
  "GET /api/v1/encounters/:encounterId/vitals": {
    summary:
      "Read the vitals sets recorded on an encounter (the body names the `patientId`, so the read is accounted against the patient). `weightUnitMissing` / `heightUnitMissing` are true when a stored weight / height has no usable unit (kg|lb, cm|in; legacy rows): it is never stated in the note or the weight history, so the author must re-enter it with its unit",
    response: M8VitalsListResponseSchema,
  },
  "PATCH /api/v1/encounters/:encounterId/vitals/:vitalId": {
    summary: "Edit a vitals set (§7.7 If-Match)",
    body: M8CaptureVitalsSchema,
    response: M8VitalsResultResponseSchema,
    headers: IF_MATCH_HEADER,
  },
  "GET /api/v1/encounters/:encounterId/adl": {
    summary:
      'The ADL record the clinician made on this visit (functional status per activity, continence, assistive devices), or null before one is recorded. The record carries its `patientId` (the read is accounted against the patient) and its `version`, which is also the `ETag` header ("0" when none is recorded)',
    response: M8FindingsAdlResponseSchema,
  },
  "PUT /api/v1/encounters/:encounterId/adl": {
    summary:
      "Record the visit's ADLs. The body replaces the whole record; idempotent. Only a DRAFT takes it: 409 once the note is finalized (NOTE_PINNED_AT_FINALIZE; the note text is pinned) or signed (IMMUTABLE_AFTER_SIGN); 422 FINDING_NOT_IN_NOTE when the visit's note template has no ADL section; 403 for an AI principal. Optional If-Match (the `version` last read) refuses a stale record with 409 STALE_VERSION; the response carries the new `version` and `ETag`",
    body: M8FindingsAdlInputSchema,
    response: M8FindingsAdlViewSchema,
    headers: FINDINGS_IF_MATCH_HEADER,
  },
  "GET /api/v1/encounters/:encounterId/nutrition": {
    summary:
      'The nutrition and hydration record made on this visit (appetite, meal intake, fluids, swallowing, support), or null before one is recorded. The record carries its `patientId` (the read is accounted against the patient) and its `version`, which is also the `ETag` header ("0" when none is recorded)',
    response: M8FindingsNutritionResponseSchema,
  },
  "PUT /api/v1/encounters/:encounterId/nutrition": {
    summary:
      "Record the visit's nutrition and hydration status. The body replaces the whole record; idempotent. Only a DRAFT takes it: 409 once the note is finalized (NOTE_PINNED_AT_FINALIZE; the note text is pinned) or signed (IMMUTABLE_AFTER_SIGN); 422 FINDING_NOT_IN_NOTE when the visit's note template has no nutrition section; 403 for an AI principal. Optional If-Match (the `version` last read) refuses a stale record with 409 STALE_VERSION; the response carries the new `version` and `ETag`",
    body: M8FindingsNutritionInputSchema,
    response: M8FindingsNutritionViewSchema,
    headers: FINDINGS_IF_MATCH_HEADER,
  },
  "GET /api/v1/encounters/:encounterId/weight-history": {
    summary:
      "The patient's weight on this visit and on earlier SIGNED visits (last six, newest first; another visit's unsigned draft or finalized weight is not counted), so the note can state the change. The body names the `patientId`, so the read is accounted against the patient. `weightUnitMissing` is true when this visit holds a weight with no usable unit (kg|lb): it is left out of the history and the note, so the author must re-enter it with its unit",
    response: M8FindingsWeightHistoryResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/mileage": {
    summary: "Capture per-encounter mileage (D10)",
    body: M8CaptureMileageSchema,
    response: M8MileageResultResponseSchema,
  },
  "PATCH /api/v1/encounters/:encounterId/mileage": {
    summary: "Edit per-encounter mileage (§7.7 If-Match)",
    body: M8CaptureMileageSchema,
    response: M8MileageResultResponseSchema,
    headers: IF_MATCH_HEADER,
  },
  "POST /api/v1/encounters/:encounterId/care-plan-links": {
    summary: "Link the encounter to care-plan elements",
    body: M8CarePlanLinkSchema,
    status: 201,
    response: M8CarePlanLinkResponseSchema,
  },
  "GET /api/v1/encounters/:encounterId/care-plan-links": {
    summary: "The live care-plan links on an encounter",
    response: M8CarePlanLinkListResponseSchema,
  },
  "DELETE /api/v1/encounters/:encounterId/care-plan-links/:linkId": {
    summary: "Remove a care-plan link while draft (soft invalidate)",
  },
  "POST /api/v1/encounters/:encounterId/evv-reconcile": {
    summary: "Document an EVV-missing reason (D9 fallback)",
    body: M8EvvReconcileSchema,
    response: M8EvvReconcileResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/finalize": {
    summary:
      "Finalize the encounter (Layer-3 gate preview). For a tenant with the visit-note draft switched on (ADR-0114) the gate also checks that every drafted section is resolved for the finalizing author: 422 COMPLIANCE_GATE_FAILED lists each section as DRAFT_SECTION_UNRESOLVED (never confirmed or deselected) or DRAFT_SECTION_STALE (its content or the phrase-corpus version changed after it was resolved), and 503 COMPLIANCE_GATE_UNAVAILABLE says the draft could not be computed (never a pass). The note's pinned text then carries the confirmed draft text. Gate check 1 (required sections) then counts a drafted section the author confirmed as populated, with no selection or free text of their own; a deselected, unresolved or stale one does not. A tenant with the switch off sees the gate exactly as before",
    body: M8FinalizeEncounterSchema,
    response: M8FinalizeResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/hearthnote/enhance": {
    summary: "Invoke HearthNote Layer-2 enhancement",
    body: M8HearthnoteEnhanceSchema,
    response: M8HearthnoteEnhanceResponseSchema,
  },
  "PATCH /api/v1/encounters/:encounterId/hearthnote/modifications/:modId/decisions": {
    summary: "Record a per-passage accept/edit/reject decision",
    body: M8ModificationDecisionSchema,
    response: M8ModificationResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/sign": {
    summary:
      "Sign the encounter (Layer-3 gate; D13 step-up); `visitModality` is required (422 MODALITY_CONFIRMATION_REQUIRED) for a Medicare-countable discipline that has no confirmed modality, and in person / video is refused on a telephonic encounter type (422 MODALITY_CONFLICTS_WITH_VISIT_TYPE; telephonic is always allowed); optional `startedAt`/`endedAt` are the clinician's documented visit times, both or neither, each an ISO-8601 date-time with an explicit UTC offset (`Z` or +hh:mm / -hh:mm), ordered, not in the future, starting on the encounter's org-local service date and ending on that date or the next, and at most 8 hours apart (422 VISIT_TIME_INVALID otherwise); they are ignored when an M18 EVV bracket exists (EVV always wins) and never defaulted or padded; typed times are refused with 503 EVV_BRACKET_UNAVAILABLE while the M18 EVV lookup cannot be reached (retry, or sign without times) and with 422 VISIT_TIME_OVERLAP when an in-person / video bracket overlaps another the same author documented. For a tenant with the visit-note draft switched on (ADR-0114) the draft is recomputed for the SIGNER as of the visit time, inside the sign transaction: any drafted section that is unresolved or no longer matches its confirmation (including one whose 42 CFR Part 2 redaction differs for the signer) is refused with 409 DRAFT_SECTION_STALE, each section named in `details` with DRAFT_SECTION_UNRESOLVED or DRAFT_SECTION_STALE, and 503 COMPLIANCE_GATE_UNAVAILABLE says the draft could not be computed. A signed note's text is built from the confirmed draft text and the clinician's own selections (a deselected section adds nothing), pinned as the note's final text, and sealed section by section in the same transaction (one append-only row per section whose ordered text is the final text). A note finalized with drafted text that carries 42 CFR Part 2 content cannot be sealed once the draft is switched off for the organization: 409 DRAFT_OFF_AFTER_FINALIZE, switch the draft back on and sign again. A tenant with the switch off is signed exactly as before",
    body: M8SignEncounterSchema,
    response: M8SignResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/visit-modality": {
    summary:
      "One-time confirmation of how an already-signed visit was delivered, for a legacy visit whose delivery mode is still unconfirmed (author only; writes only the modality columns); a visit whose delivery mode is already confirmed answers 409 MODALITY_ALREADY_CONFIRMED and is left unchanged (a confirmed mode is not correctable through this route), the guard being part of the same UPDATE so two concurrent calls cannot both win; in person / video is refused on a telephonic encounter type (422 MODALITY_CONFLICTS_WITH_VISIT_TYPE; telephonic is always allowed); an encounter that is not signed answers 409 ILLEGAL_TRANSITION",
    body: M8ConfirmVisitModalitySchema,
    response: M8ConfirmVisitModalityResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/face-to-face-link": {
    summary:
      "Link a DRAFT face-to-face note to the face-to-face record it documents. The record must be the same patient's, on the same admission, and scheduled or completed; otherwise 404. A note that is no longer a draft answers 409 ILLEGAL_TRANSITION, and a note of another type 422",
    body: M8LinkFaceToFaceSchema,
    response: M8LinkFaceToFaceResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/late-entry-override": {
    summary: "Significant late-entry tier override (supervisor)",
    body: M8LateEntryOverrideSchema,
    response: M8EncounterStatusResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/administrative-override": {
    summary: "Administrative >14-day override (director)",
    body: M8AdministrativeOverrideSchema,
    response: M8EncounterStatusResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/void": {
    summary: "Void a draft (admin-only; reason >= 40 chars)",
    body: M8VoidEncounterSchema,
    response: M8VoidResponseSchema,
  },
  "GET /api/v1/encounters/:encounterId/cosignature": {
    summary: "Read an encounter's cosignature-request state (§5.5)",
    response: M8CosignatureReadResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/cosignature/acknowledge": {
    summary: "Cosigner acknowledges (§4.6 cosigner_role_match)",
    response: M8CosignatureStatusResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/cosignature/sign": {
    summary: "Cosigner signs (§4.6 cosigner_role_match; D13 step-up)",
    body: M8AttestationSchema,
    response: M8CosignSignResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/cosignature/supervisor-release": {
    summary: "Supervisor releases past the 48h hard cap",
    body: M8SupervisorReleaseSchema,
    response: M8CosignatureStatusResponseSchema,
  },
  // ADR-0114 PR E2b (VN-D30): the same four cosignature routes for the request an AMENDING addendum opened. One workflow: the same state machine, permissions,
  // step-up and error codes; the cosigner is not the encounter's author and not the addendum's author. 404 when the addendum has no request (it needed none).
  "GET /api/v1/encounters/:encounterId/addenda/:addendumId/cosignature": {
    summary:
      "Read the state of the cosignature request an amending addendum opened (null before any routing; 404 for an addendum of another encounter or tenant)",
    response: M8CosignatureReadResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/addenda/:addendumId/cosignature/acknowledge": {
    summary:
      "The cosigner acknowledges the request of an amendment (§4.6 cosigner_role_match: an RN who is neither the note's author nor the addendum's author)",
    response: M8CosignatureStatusResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/addenda/:addendumId/cosignature/sign": {
    summary:
      "The RN cosigner signs an amendment (D13 step-up; same errors as the note's cosignature: 403 not an RN or the author, 409 ILLEGAL_TRANSITION for a request already signed (a concurrent second sign included), 409 COSIGNATURE_LOCKED past the 48h cap until released). The encounter's own status is unchanged (answered as it stands); publishes m8.encounter.addendum_cosigned, never m8.encounter.cosigned (an amendment never re-opens billing)",
    body: M8AttestationSchema,
    response: M8CosignSignResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/addenda/:addendumId/cosignature/supervisor-release": {
    summary:
      "A supervisor releases an amendment's request past the 48h hard cap (reason of at least 40 characters, fresh step-up); the RN cosigner still has to sign",
    body: M8SupervisorReleaseSchema,
    response: M8CosignatureStatusResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/addenda": {
    summary:
      "Create an addendum draft on a signed encounter. `amendsSectionIds` (ADR-0114 VN-D30) names sections of the note's own sealed rows to amend: the author then confirms the redrafted sections through GET/PUT .../addenda/{addendumId}/draft before the addendum can sign. Only the signed note's author or a supervisor may name sections (403 FORBIDDEN, before anything is written); for a tenant with the visit-note draft on (404 NOT_FOUND when it is off, the same answer as an absent encounter) and a note with sealed rows (422 UNKNOWN_TEMPLATE_SECTION for a section the note does not carry, or a note with none); 422 AMENDMENT_PART2_NOT_ENTITLED, with a generic message that names no section, when the note holds Part 2 content in any section at any version (its pin, an original or an amendment of any section) and the author has no Part 2 disclosure: the same answer whichever section is named, so it does not tell which sections hold Part 2 (the verdict is asked only when the note has Part 2 content; an unknown section id is still 422 UNKNOWN_TEMPLATE_SECTION). Absent, the addendum is a free addendum exactly as before (anyone with the addendum permission)",
    body: M8CreateAddendumSchema,
    response: M8CreateAddendumResponseSchema,
  },
  "PATCH /api/v1/encounters/:encounterId/addenda/:addendumId/selections": {
    summary:
      "Write an addendum's HearthNote selection tree. Returns the Layer-1 assembly of what was stored. Only a draft addendum can be saved: 409 ILLEGAL_TRANSITION for a finalized or signed one, before anything is written. The save takes the encounter row lock first, so it waits for a finalize or sign in progress and then gets that 409. The If-Match header must be present (428 IF_MATCH_REQUIRED) but its value is not compared on this route: the last save wins",
    body: M8UpdateSelectionsSchema,
    response: M8AddendumSelectionsResponseSchema,
    headers: {
      "If-Match": {
        required: true,
        description:
          "The addendum version the caller last read. Missing fails with 428 IF_MATCH_REQUIRED; the value is not compared on this route (no STALE_VERSION).",
      },
    },
  },
  "GET /api/v1/encounters/:encounterId/addenda/:addendumId/selections": {
    summary:
      "Read an addendum's stored HearthNote selection tree back, assembled. The body names the visit's `patientId`, so the read is accounted against the patient",
    response: M8SelectionsViewResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/addenda/:addendumId/finalize": {
    summary: "Finalize an addendum",
    response: M8AddendumFinalizeResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/addenda/:addendumId/sign": {
    summary:
      "Sign an addendum (D13 step-up). An addendum that names sections (ADR-0114 VN-D30) signs only when every named section is confirmed or deselected against the draft as the signer sees it now (409 DRAFT_SECTION_STALE naming each unresolved or stale section; 503 COMPLIANCE_GATE_UNAVAILABLE when a source cannot be read; 409 DRAFT_OFF_AFTER_FINALIZE when the tenant has since switched the draft off). The confirmed sections are sealed as amendment rows of the signed note in the same transaction (the note's original rows are never changed), one m8.encounter.section_amended event is published per amended section (outbox: ids only; the audit event of the same name carries the Part 2 flag), and when the note needed a cosigner its amendment opens its own cosignature request (422 NO_ELIGIBLE_COSIGNER when there is none or the only eligible RN is the signer or the note's author). A second concurrent sign answers 409 ILLEGAL_TRANSITION",
    body: M8AttestationSchema,
    response: M8AddendumSignResponseSchema,
  },
  // ADR-0114 PR E2 (VN-D30) - amending a signed drafted note through the addendum path. Both answer 404 for a tenant with the switch off, for another
  // tenant's encounter and for an addendum that names no section.
  "GET /api/v1/encounters/:encounterId/addenda/:addendumId/draft": {
    summary:
      "The draft of the SIGNED note as an amending addendum's author sees it, recomputed fresh as of the visit time and restricted to the sections the addendum names: each with its `state` against the addendum's own resolutions, the redrafted `text`, the `contentHash` and `corpusVersion` a confirmation binds to, the fail-closed `part2Derived` flag and the kinds of record it was built from. 42 CFR Part 2 content is redacted for this viewer by the sources themselves. The addendum author's view alone: 403 for anyone else (the note's author and a supervisor included), whether the addendum is free, amending or absent. 404 when the tenant has the draft switched off or the author's addendum names no section; 503 DRAFT_UNAVAILABLE when a source cannot be read; encounter.read plus the source domains' read keys",
    response: M8AmendmentDraftResponseSchema,
  },
  "PUT /api/v1/encounters/:encounterId/addenda/:addendumId/draft/sections/:sectionId": {
    summary:
      "Confirm or deselect one section the addendum names, against the content the author saw (`contentHash` and `corpusVersion` from the amendment draft); 409 DRAFT_SECTION_STALE when either no longer matches. Only the addendum's author, only while the addendum is a draft or finalized (409 ILLEGAL_TRANSITION after), only for a named section (422 UNKNOWN_TEMPLATE_SECTION). Confirming amends the section when the addendum signs; deselecting declines the redraft and leaves the section as signed. A section that no longer drafts (M14 stopped handing its action item) that the author had CONFIRMED is refused at sign as 409 DRAFT_SECTION_STALE naming it: a DESELECT of it withdraws that confirmation whatever hash the request carries (nothing is drafted to match), and a CONFIRM of a section that is not drafted is always 409 DRAFT_SECTION_STALE. The note's care-plan links are never changed. Idempotent. encounter.addendum_author; AI principals refused; 404 when the tenant has the draft switched off",
    body: M8ResolveSectionSchema,
    response: M8DraftSectionResponseSchema,
  },
  "GET /api/v1/internal/encounters/billable": {
    summary: "Internal: BillableEncounterReader seam (M23/M24)",
    query: M8BillableQuerySchema,
    response: M8BillableResponseSchema,
  },
  "GET /api/v1/internal/encounters/signed-since": {
    summary: "Internal: signed-since seam (M14 IDG aggregator)",
    query: M8SignedSinceQuerySchema,
    response: M8EncounterListResponseSchema,
  },
  "GET /api/v1/internal/encounters/:encounterId/render-payload": {
    summary:
      "Internal: M22 PDF-render payload — the assembled HearthNote. 404 when the encounter has no selection tree to render (never an empty string). A document is broadly readable and M22 carries no per-document 42 CFR Part 2 signal, so for a note with a Part 2 derived section (ADR-0114, VN-D13) `final` is ALWAYS the withheld view: each such section replaced by a generic withheld marker, the entitled author included. The body names the visit's `patientId`, so the read is accounted against the patient",
    response: M8RenderPayloadResponseSchema,
  },
  // ADR-0113 — the visit-note closure clock. Static `/encounters/<segment>` paths: they win over `/encounters/:encounterId`.
  "GET /api/v1/encounters/closure-status": {
    summary:
      "The caller's own visit-note closure position (mode, stage, deadline, the oldest open clocked note, the count overdue) — the shell banner polls it. `patientId` and `encounterStatus` (draft | finalized) describe that oldest note, null exactly when `encounterId` is null, so the banner can link it without a read-audited `GET /encounters/{encounterId}`. Not read-audited (the caller's own position; opaque ids and an enum, no patient content)",
    response: M8ClosureStatusResponseSchema,
  },
  "GET /api/v1/encounters/overdue-notes": {
    summary:
      "Supervisor board: at-risk, overdue and escalated clocked open notes, oldest first (org-wide scope sees every site; otherwise the caller's sites plus any note with no site; encounter.closure_override). Read-audited as a multi-patient read: one `encounter.viewed` event per distinct patient on the page; an empty page writes none",
    query: M8OverdueNotesQuerySchema,
    response: M8OverdueNotesResponseSchema,
  },
  "POST /api/v1/encounters/closure-overrides": {
    summary:
      "Grant a supervisor override that lifts the closure BLOCK for one clinician for 1-24 hours (default 4). Needs a fresh step-up. The reason (40 to 500 characters) is free text: it is screened and refused with a 422 VALIDATION_FAILED (details[0].field `reason`, details[0].code EVIDENCE_LOOKS_LIKE_PHI, nothing written, the text never echoed) when it looks like an SSN or Medicare number; it is stored on the override row and carried, as `context.justification`, in the `m8.encounter.closure_override_granted` audit event, and no route returns it. Refused, checked in this order, with 403 FORBIDDEN for an override of oneself (before anything is read), 403 NOTE_CLOSURE_GRANTOR_BLOCKED when the granting supervisor has a note of their own past its block instant (judged with any override they hold ignored: close your own overdue notes first; only a genuinely clear supervisor releases others), and 409 NOTE_CLOSURE_SUBJECT_NOT_BLOCKED (message: There is nothing for you to lift for this clinician right now.) when there is nothing for the caller to lift: the clinician has no open note, is clear, warn-only or already overridden, or has an oldest open note outside the caller's sites (a note with no site is in scope for every supervisor; org-wide roles see every site). That is ONE answer for all of them, so a site-scoped supervisor learns nothing about a clinician outside their sites. The 409 is not replayed under the Idempotency-Key (it depends on the clinician's state at that instant); the 403 NOTE_CLOSURE_GRANTOR_BLOCKED normally IS, because the refused attempt commits a best-effort m8.encounter.closure_override_denied audit event (ids only), so retry with a new Idempotency-Key after closing your own notes. Grants and revokes share one limit of 10 requests a minute per user and 100 a minute per organization (429 RATE_LIMITED, Retry-After 60)",
    body: M8GrantClosureOverrideSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    response: M8ClosureOverrideResponseSchema,
  },
  "POST /api/v1/encounters/closure-overrides/:overrideId/revoke": {
    summary:
      "Revoke a closure override early (idempotent; needs a fresh step-up). The grant row is never deleted and a revoked grant can never be un-revoked. The response is the stored grant plus `remainingActiveUntil`: the latest expiry of any OTHER active override for the same clinician (another supervisor's grant keeps them unblocked), or null when the revoke re-blocks them. Only the supervisor who granted the override, or a caller whose scope is org-wide, may revoke it: anyone else is refused 403 NOTE_CLOSURE_SUBJECT_OUT_OF_SCOPE. The first revoke writes an `m8.encounter.closure_override_revoked` audit event (ids and instants, never the reason); a repeat writes none. Counted in the same limit as the grant route (10 a minute per user, 100 a minute per organization; 429 RATE_LIMITED, Retry-After 60)",
    response: M8ClosureOverrideRevokedResponseSchema,
  },
  "GET /api/v1/encounters/closure-policy": {
    summary:
      "The tenant's visit-note closure policy (mode off | warn | block, threshold hours; an unset tenant is warn / 24)",
    response: M8ClosurePolicyResponseSchema,
  },
  "PUT /api/v1/encounters/closure-policy": {
    summary:
      "Set the tenant's visit-note closure policy. Moving to block stamps enforce_from = now server-side so notes already overdue get a fresh window",
    body: M8PutClosurePolicySchema,
    response: M8ClosurePolicyResponseSchema,
  },
  // ADR-0114 - the visit-note draft switch. A static `/encounters/<segment>` path: it wins over `/encounters/:encounterId`.
  "GET /api/v1/encounters/draft-policy": {
    summary:
      "The tenant's visit-note draft switch (`enabled`, off for an unset tenant) and the phrase corpus's clinical review state (`reviewStatus` pending | approved, `reviewer`); encounter.draft_policy_admin",
    response: M8DraftPolicyResponseSchema,
  },
  "PUT /api/v1/encounters/draft-policy": {
    summary:
      "Switch the tenant's visit-note draft and its sign gate on or off (needs a fresh step-up; encounter.draft_policy_admin). Enabling is refused with 409 CORPUS_REVIEW_PENDING while the phrase corpus has not had its clinical review; disabling is always allowed. Every write records an m8.encounter.draft_policy_changed audit event (previous and new value)",
    body: M8PutDraftPolicySchema,
    response: M8DraftPolicyResponseSchema,
  },
  // ADR-0114 PR C2b1 - the draft itself. Both answer 404 for a tenant with the switch off and for another tenant's encounter.
  "GET /api/v1/encounters/:encounterId/draft": {
    summary:
      "The visit-note draft for the calling viewer, computed fresh as of the visit time (the end of the service date in the organization's zone, capped at now): every template section with its `state` (not_drafted | unresolved | confirmed | deselected | needs_reconfirmation), the drafted `text`, the `contentHash` and `corpusVersion` a confirmation binds to, the fail-closed `part2Derived` flag and the kinds of record it was built from (`origins`; source ids are kept in the audit trail only). 42 CFR Part 2 content is redacted for this viewer by the sources themselves. 404 when the tenant has the draft switched off; 503 DRAFT_UNAVAILABLE when a source cannot be read; encounter.read",
    response: M8DraftResponseSchema,
  },
  "PUT /api/v1/encounters/:encounterId/draft/sections/:sectionId": {
    summary:
      "Confirm or deselect one drafted section against the content the clinician saw (`contentHash` and `corpusVersion` from the draft). The server recomputes the draft for the same viewer and answers 409 DRAFT_SECTION_STALE when either no longer matches. Confirming links the section's care-plan goals and interventions to the encounter; deselecting removes them from it (a note never changes the care plan), so a deselected section is bound to what remains and a section left empty reads not_drafted. A section the clinician CONFIRMED that no longer drafts (M14 stopped handing its action item) is refused at finalize and sign as DRAFT_SECTION_STALE naming it: a DESELECT of it withdraws that confirmation whatever hash the request carries (nothing is drafted to match), a CONFIRM of a section that is not drafted is always 409 DRAFT_SECTION_STALE, and a deselect of one with no confirmation is the same 409. Idempotent. Only on an encounter that is not signed, cosigned or voided; encounter.author and caseload scope as the selections save, but the encounter's AUTHOR only (is_author; 403 for anyone else, a supervisor included: the signer must be who confirmed); AI principals refused; 404 when the tenant has the draft switched off. Answers the section's new state",
    body: M8ResolveSectionSchema,
    response: M8DraftSectionResponseSchema,
  },
  // ADR-0114 S4b - which of the discipline's goals and interventions a social-work or chaplain visit keeps in its drafted plan.
  "GET /api/v1/encounters/:encounterId/discipline-plan-elements": {
    summary:
      "The goals and interventions of the discipline's plan in effect at the visit (the latest version its clinicians signed at or before the visit time), as the calling viewer is handed them, each with its words and whether this visit keeps it (`kept`). A goal or intervention that may be 42 CFR Part 2 content is returned only to a viewer with disclosure. Only for a visit drafted from the discipline's plan (a social worker's or a chaplain's, else 422 UNKNOWN_TEMPLATE_SECTION); needs encounter.read and discipline_plan.read (403 without it); 404 for a tenant with the draft switched off and for an encounter that is not the caller's",
    response: M8DisciplinePlanElementsResponseSchema,
  },
  "PUT /api/v1/encounters/:encounterId/discipline-plan-elements/:elementId": {
    summary:
      "Keep one goal or intervention in this visit's drafted plan (`included: true`) or leave it out (`included: false`). Idempotent; the note's author alone (encounter.author, caseload scope; a supervisor is refused 403), never an AI principal; a signed, cosigned or voided note is refused (an addendum is the way). Changing what the plan states changes the section's content hash, so a section already confirmed must be confirmed again (DRAFT_SECTION_STALE otherwise). An element the viewer is not handed (absent, another plan's, or Part 2 without disclosure) is the same 404; the answer is the updated list",
    body: M8SetDisciplinePlanElementSchema,
    response: M8DisciplinePlanElementsResponseSchema,
  },
  // ADR-0114 S5b - the one M14 IDG action item an IDG follow-up visit follows up.
  "GET /api/v1/encounters/:encounterId/idg-action-items": {
    summary:
      "The IDG action items the calling viewer may link an IDG follow-up visit to: open or in progress, assigned to the viewer's own membership, for the visit's patient, linked to an encounter and naming a decision, newest meeting first, AND the item the visit is already linked to even when M14 has closed it since (M14 closes an encounter-kind item when its assignee signs any visit), each marked `linked`. Facts only: the organization-local meeting date, the decision kind and the fixed label the note states for it, the due date and the status (`open`, `in_progress`, or for the linked item `completed`, `cancelled`, `auto_closed`), never an item's title or body or the decision's narrative. M14 decides 42 CFR Part 2 per viewer: for a patient with an active SUD flag, or one no packet vouches for, a viewer without disclosure is handed nothing. Only for an IDG follow-up visit (else 422 UNKNOWN_TEMPLATE_SECTION); needs encounter.read and idg.act (403 `IDG_ACTION_PERMISSION_REQUIRED`, a stable code, without it); 404 for a tenant with the draft switched off and for an encounter that is not the caller's; 503 DRAFT_UNAVAILABLE when M14 cannot answer",
    response: M8IdgActionItemsResponseSchema,
  },
  "PUT /api/v1/encounters/:encounterId/idg-action-item": {
    summary:
      "Link this IDG follow-up visit to ONE M14 action item (`actionItemId`), or clear the link (`null`). Idempotent (naming the linked item again, even after M14 has closed it, changes nothing); a different item replaces the linked one. The draft's `idg_followup` section then states the item's meeting date, decision kind and due date (one sentence) for a viewer holding idg.act, and is not drafted for anyone else; the link does not close the item (M14's own auto-close is unchanged), and the draft states the item whatever its status. Linking needs encounter.author, idg.act (403 `IDG_ACTION_PERMISSION_REQUIRED`, a stable code, without it), the note's author alone (caseload scope; a supervisor is refused 403) and no AI principal; CLEARING (`null`) needs the author's checks only, no idg.act and no M14, and answers an empty `items` list (read the list again with GET). A signed, cosigned or voided note is refused 409 (an addendum is the way). An item the viewer is not handed (absent, closed and not the linked one, reassigned, another patient's, or Part 2 without disclosure) is the same 404; a re-link past the per-visit row cap is 409 IDG_ACTION_ITEM_LINK_LIMIT; a refused link leaves a permanent audit event, so the route allows at most 10 requests a minute per user and 100 a minute per organization (429 RATE_LIMITED, Retry-After 60; a link, a clear and a refused link all count); a link answers the updated list",
    body: M8SetIdgActionItemSchema,
    response: M8IdgActionItemsResponseSchema,
  },
});

// ── M09 Clinical Assessments Suite (18 routes) ────────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/patients/:patientId/assessments": {
    summary: "Record a scale capture (server-scored; discipline-matrix ABAC)",
    body: M9RecordAssessmentSchema,
  },
  "POST /api/v1/patients/:patientId/assessments/:id/corrections": {
    summary: "Correction-of-record (append-only supersede; If-Match)",
    body: M9CorrectAssessmentSchema,
    headers: IF_MATCH_HEADER,
    status: 201,
  },
  "GET /api/v1/patients/:patientId/assessments": {
    summary:
      "Patient assessment timeline — every captured scale, newest first; §7.6 SUD-redacted per caller (§5.2)",
    query: M9AssessmentListQuerySchema,
    response: M9AssessmentListResponseSchema,
  },
  "GET /api/v1/patients/:patientId/wounds": {
    summary:
      "A patient's wounds, each with its latest observation (filter by status; default all: open and resolved)",
    query: M9WoundListQuerySchema,
    response: M9WoundListResponseSchema,
  },
  "POST /api/v1/patients/:patientId/wounds": {
    summary:
      "Register a wound (site, laterality, etiology, onset). Idempotency-Key required, so a retried request cannot register a second open wound; 403 for an AI principal",
    body: M9CreateWoundSchema,
    response: M9WoundViewResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "GET /api/v1/patients/:patientId/wounds/:woundId": {
    summary:
      "One wound with its observations (newest first), computed area and percent change since the last measured visit",
    query: M9WoundDetailQuerySchema,
    response: M9WoundDetailResponseSchema,
  },
  "POST /api/v1/patients/:patientId/wounds/:woundId/observations": {
    summary:
      "Add a dated wound observation (may carry the visit it was made on: that must be the caller's own open note for the patient, else 404; 409 ENCOUNTER_NOT_DRAFT once finalized; 422 WOUND_NOT_IN_NOTE when the note has no wounds section, e.g. telephonic; a note finalized or voided while the observation is being saved takes it out, and the 201 then shows sourceEncounterId null). Idempotency-Key required, so a retried request cannot record a duplicate observation; 403 for an AI principal",
    body: M9RecordWoundObservationSchema,
    response: M9WoundObservationResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/patients/:patientId/wounds/:woundId/observations/:observationId/corrections": {
    summary:
      "Correct an observation (append-only supersede; coded reason; If-Match; Idempotency-Key required; 403 for an AI principal; moving it onto another visit follows the same 404 / 409 / 422 WOUND_NOT_IN_NOTE rules as recording one there)",
    body: M9CorrectWoundObservationSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
    response: M9WoundObservationResponseSchema,
    status: 201,
  },
  "POST /api/v1/patients/:patientId/wounds/:woundId/resolve": {
    summary: "Resolve a wound (healed or resolved otherwise; one-way; 403 for an AI principal)",
    body: M9ResolveWoundSchema,
    response: M9WoundViewResponseSchema,
  },
  "GET /api/v1/patients/:patientId/assessments/summary": {
    summary: "Per-scale latest-capture summary surface",
    response: M9AssessmentSummaryResponseSchema,
  },
  "POST /api/v1/patients/:patientId/assessments/summary/document": {
    summary:
      "F-208 explicit trigger — request a fresh printable assessment-summary render (M22 renders assessment_summary)",
    response: M9RequestSummaryDocumentResponseSchema,
  },
  "GET /api/v1/patients/:patientId/assessments/:id": {
    summary: "Read one assessment with ordered per-item responses",
    response: M9AssessmentDetailResponseSchema,
  },
  "GET /api/v1/patients/:patientId/scales/:scaleType/latest": {
    summary: "Latest capture of one scale",
    response: M9AssessmentViewResponseSchema,
  },
  "GET /api/v1/patients/:patientId/scales/:scaleType/series": {
    summary:
      "Per-scale scored series over a [from,to] window with significant-change markers (§5.2)",
    query: M9SeriesQuerySchema,
    response: M9ScaleSeriesResponseSchema,
  },
  "GET /api/v1/patients/:patientId/scales/:scaleType/delta": {
    summary: "Latest-vs-window delta for one scale",
    query: M9DeltaQuerySchema,
    response: M9ScaleDeltaResponseSchema,
  },
  "POST /api/v1/assessments/:id/cosignatures": {
    summary: "LPN cosignature (cosigner_role_match ABAC)",
    body: M9CosignatureSchema,
  },
  "GET /api/v1/patients/:patientId/significant-changes": {
    summary:
      "Per-patient significant-change worklist — open/escalated changes with ack state (§5.2)",
    response: M9SignificantChangeListResponseSchema,
  },
  "POST /api/v1/significant-changes/:eventId/acknowledge": {
    summary: "Acknowledge a significant-change event",
    body: M9AcknowledgeChangeSchema,
  },
  "GET /api/v1/internal/assessments/latest-batch": {
    summary: "Internal: LatestAssessmentProvider batch",
    query: M9LatestBatchQuerySchema,
    response: M9LatestBatchResponseSchema,
  },
  "GET /api/v1/internal/assessments/series-batch": {
    summary: "Internal: ScaleSeriesProvider batch",
    query: M9SeriesBatchQuerySchema,
    response: M9ScaleSeriesResponseSchema,
  },
  "GET /api/v1/admin/scales/licenses": {
    summary: "Admin: scale-license registry",
    response: M9ScaleLicenseListResponseSchema,
  },
  "POST /api/v1/admin/scales/licenses": {
    summary: "Admin: register a scale license",
    body: M9CreateLicenseSchema,
  },
  "PATCH /api/v1/admin/scales/licenses/:id": {
    summary: "Admin: update a scale license (partial)",
    body: M9UpdateLicenseSchema,
  },
  "GET /api/v1/scales": {
    summary:
      "The instrument catalog (F-067) — per scale: label, family, license requirement, whether it is RECORDABLE at all, its published score range, and the item definitions a capture form is built from. Ten of the fourteen have no scorer and raise a 500 on capture; `recordable` is what says so",
    response: M9ScaleCatalogResponseSchema,
  },
  "GET /api/v1/admin/scales/policies": {
    summary: "Admin: scale-policy registry",
    response: M9ScalePolicyListResponseSchema,
  },
  "PATCH /api/v1/admin/scales/policies/:scaleType": {
    summary: "Admin: enable/disable a scale",
    body: M9UpdateScalePolicySchema,
  },
});

// ── M10 HOPE Engine ───────────────────────────────────────────────────────────────────────────────
// The wording the M10 summaries share for two refusals, kept in ONE place so the summaries cannot drift from
// docs/api/CHANGES.md and the module spec §4.4. A lock wait that times out is retryable and releases the Idempotency-Key
// (the idempotency middleware keeps the 409 instead when an earlier step of the request already committed); a spec that
// is not in force is a 422 the idempotency layer replays, so the retry needs a new key. The Idempotency-Key sentences
// belong only to the POST/PUT/PATCH routes: the idempotency middleware skips GET and HEAD (it never claims, releases or
// caches them), so the GET summaries (`*_READ_NOTE`) carry the same code and message and say a GET is simply sent again.
const M10_RECORD_BUSY_CORE =
  '409 M10_RECORD_BUSY ("The record is busy. This step was not applied (an earlier step of the same request may have been); check the current state, then send the request again."';
const M10_RECORD_BUSY_NOTE = `${M10_RECORD_BUSY_CORE} The same Idempotency-Key may be reused because the key is released; if an earlier step of the request had already committed, the 409 is replayed on the same key, so use a new one)`;
const M10_RECORD_BUSY_READ_NOTE = `${M10_RECORD_BUSY_CORE} A GET is never claimed or cached by the idempotency layer, so it is simply sent again)`;
const M10_SPEC_NOT_IN_FORCE_CORE =
  "422 M10_SPEC_NOT_IN_FORCE (no HOPE spec is in force for that target date, and the message names no date;";
const M10_SPEC_NOT_IN_FORCE_NOTE = `${M10_SPEC_NOT_IN_FORCE_CORE} the idempotency layer replays the 422 for 24 h on the same key, so after an operator loads the spec use a NEW Idempotency-Key)`;
const M10_SPEC_NOT_IN_FORCE_READ_NOTE = `${M10_SPEC_NOT_IN_FORCE_CORE} a GET is never cached by the idempotency layer, so a retry works as soon as an operator has loaded the spec)`;
// An admission the M6 seam cannot project is the same kind of refusal as a missing spec: a 422 the idempotency layer replays
// for 24 h on the same key. Both routes that raise it are POSTs, so only the key sentence applies (no GET form).
const M10_ADMISSION_PROJECTION_GAP_NOTE =
  "422 M10_ADMISSION_PROJECTION_GAP (no admission projection is available from the M6 seam; the idempotency layer replays the 422 for 24 h on the same key, so after an operator repairs the admission use a NEW Idempotency-Key)";
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/admissions/:admissionId/hope": {
    summary: "Admission-scoped HOPE workflow summary",
    response: M10HopeWorkflowStateResponseSchema,
  },
  "GET /api/v1/hope/schedules": {
    summary: "List HOPE timepoint schedules (filter by patient / status / RFA)",
    query: M10ScheduleListQuerySchema,
    response: M10HopeScheduleListResponseSchema,
  },
  "GET /api/v1/hope/schedules/:id": {
    summary: "HOPE schedule detail with derived window state (§5.2)",
    response: M10HopeScheduleResponseSchema,
  },
  "POST /api/v1/hope/schedules/:id/skip": {
    summary: `Skip an OPEN schedule; \`reasonCode\` is one of a closed list (patient_deceased, patient_revoked, patient_hospitalized, transferred_out, admission_discharged, duplicate_window, other) and nothing else is accepted, a note included (422 VALIDATION_FAILED, which never echoes what was sent); a schedule that is already completed, expired or skipped answers 409 CONFLICT ("only an open schedule can be skipped") and is left unchanged, because the status is checked by the same UPDATE that writes the skip; an unknown schedule is 404; AI principals refused (403); ${M10_RECORD_BUSY_NOTE}`,
    body: M10SkipScheduleSchema,
    response: M10HopeScheduleResponseSchema,
  },
  "POST /api/v1/admissions/:admissionId/hope/timepoints": {
    summary: `Record a new HOPE timepoint (draft; RN/NP/MD author) — \`targetDate\` must be a real calendar date-time with an explicit offset (422 otherwise; a date that does not exist is never rolled forward); \`rfaKind\` \`04_sfv\` is accepted by the schema but refused before anything is written (422 VALIDATION_FAILED, detail code M10_RFA_KIND_NOT_A_TIMEPOINT: an SFV completion is recorded with POST /admissions/{admissionId}/hope/sfv); an admission and RFA that already has a draft returns that draft, and when the chart changed an answer the clinician did not type, the answer is rewritten, \`version\` goes up by one and the response carries it (a first fill of a new record answers version 1); ${M10_SPEC_NOT_IN_FORCE_NOTE}; ${M10_RECORD_BUSY_NOTE}`,
    body: M10RecordTimepointSchema,
    status: 201,
    response: M10HopeAssessmentResponseSchema,
  },
  "POST /api/v1/admissions/:admissionId/hope/sfv": {
    summary: `Record an SFV completion (RFA-04, inserted signed; RN/NP/LPN/LVN author) — the SFV must belong to the path admission (409 M10_SFV_NO_TRIGGER otherwise); \`attestationConfirmed: true\` required (422 M10_ATTESTATION_REQUIRED); optional \`attestationVersion\` must be the current attestation wording (409 M10_ATTESTATION_STALE otherwise: reload and review the new wording); \`targetDate\` must be a real calendar date-time with an explicit offset (422); J2053 symptom-follow-up content required and every value CMS-allowed (422 M10_SFV_COMPLETION_INCOMPLETE); the triggering assessment's target date has no HOPE spec to judge the values against (${M10_SPEC_NOT_IN_FORCE_NOTE}); ${M10_ADMISSION_PROJECTION_GAP_NOTE}; admission read failing after the caseload check passed, retry (503 DEGRADED; a failure inside the caseload check answers 404); fresh step-up required (403 STEP_UP_REQUIRED); AI principals refused (403); at most 10 requests a minute per user and 100 per organization (429 RATE_LIMITED beyond, Retry-After 60); the signer must hold an active professional licence on the signing day in the body's author discipline (403 M10_SIGNER_LICENCE_NOT_ACTIVE or M10_SIGNER_LICENCE_WRONG_DISCIPLINE, audited, no override; 503 M10_SIGNER_LICENCE_UNVERIFIABLE when the licence roster cannot be read: retry); ${M10_RECORD_BUSY_NOTE}`,
    body: M10RecordSfvSchema,
    status: 201,
    response: M10HopeAssessmentResponseSchema,
  },
  "PUT /api/v1/hope/assessments/:id": {
    summary: `Update a draft assessment; the draft is judged on the locked row, so an edit that raced a sign is refused (409 M10_CORRECTION_TARGET_NOT_SIGNED) and the signed record is untouched; ${M10_RECORD_BUSY_NOTE}`,
    body: M10UpdateDraftSchema,
    response: M10HopeAssessmentResponseSchema,
  },
  "POST /api/v1/hope/assessments/:id/sign": {
    summary: `Final-validate and sign a draft HOPE assessment — \`attestationConfirmed: true\` required (422 M10_ATTESTATION_REQUIRED); optional \`attestationVersion\` must be the current attestation wording (409 M10_ATTESTATION_STALE otherwise: reload and review the new wording); fresh step-up required (403 STEP_UP_REQUIRED); AI principals refused (403); at most 10 requests a minute per user across records (5 a minute per user and 20 in all on one record) and 100 per organization (429 RATE_LIMITED beyond, Retry-After 60, nothing written); the signer must hold an active professional licence on the signing day (the organization's local day) in the draft's author discipline (403 M10_SIGNER_LICENCE_NOT_ACTIVE or M10_SIGNER_LICENCE_WRONG_DISCIPLINE, audited, no override; 503 M10_SIGNER_LICENCE_UNVERIFIABLE when the licence roster cannot be read: retry); ${M10_SPEC_NOT_IN_FORCE_NOTE} for a legacy draft whose spec cannot be frozen; ${M10_RECORD_BUSY_NOTE}`,
    body: M10SignTimepointSchema,
    response: M10HopeSignResponseSchema,
  },
  "POST /api/v1/hope/assessments/:id/correct": {
    summary: `Create a correction draft for a signed HOPE assessment; the body's \`targetDate\` is required but IGNORED (the correction reuses the original record's date); ${M10_RECORD_BUSY_NOTE}`,
    body: M10CorrectTimepointSchema,
    status: 201,
    response: M10HopeAssessmentResponseSchema,
  },
  "POST /api/v1/hope/assessments/:id/inactivations": {
    summary: `Create an inactivation draft for a signed HOPE assessment; ${M10_RECORD_BUSY_NOTE}`,
    body: M10InactivateTimepointSchema,
    response: M10HopeAssessmentResponseSchema,
  },
  "GET /api/v1/hope/assessments/:id": {
    summary: "One assessment (sections, snapshot, validation findings)",
    response: M10HopeAssessmentResponseSchema,
  },
  "GET /api/v1/hope/assessments/:id/workspace": {
    summary: `Canonical HOPE assessment workspace from frozen spec and current answers; a caller holding hope.timepoint.write also refreshes chart-derived answers, which bumps the draft version when one changes (an older ifVersion is then refused), while a read-only caller writes nothing and is shown a workspace that equals a writer's only for the workflow-control items (A0050, A0250, derived in memory for a draft no writer has opened yet) and the progress counts that follow from them: the chart refresh and the workflow-control reconcile are done for a writer only, so a reader sees chart-derived answers as stored and the workflow controls derived on the fly, and a draft that needs a chart refresh reads differently for a reader until a writer opens it (for a legacy draft with no frozen spec, a static 409 CONFLICT); ${M10_SPEC_NOT_IN_FORCE_READ_NOTE} for a legacy draft whose spec cannot be frozen; ${M10_RECORD_BUSY_READ_NOTE}`,
    response: M10HopeAssessmentWorkspaceResponseSchema,
  },
  "GET /api/v1/hope/assessments/:id/review": {
    summary: `HOPE final-review readiness model; a read-only caller (no hope.timepoint.write) never freezes a legacy draft's spec or runs the SFV self-heal: it reads the stored state, and for a legacy draft with no frozen spec gets a static 409 CONFLICT with nothing written; ${M10_SPEC_NOT_IN_FORCE_READ_NOTE} for a legacy draft whose spec cannot be frozen; ${M10_RECORD_BUSY_READ_NOTE}`,
    response: M10HopeAssessmentReviewResponseSchema,
  },
  "PATCH /api/v1/hope/assessments/:id/answers": {
    summary: `Patch canonical HOPE item answers on a draft assessment; ${M10_RECORD_BUSY_NOTE}`,
    body: M10PatchAnswersSchema,
    response: M10HopeAnswerPatchResponseSchema,
  },
  "PATCH /api/v1/hope/assessments/:id/huv/completion-date": {
    summary: `Set the HUV completion date (Z0350) through the workflow-controlled capture path; ${M10_RECORD_BUSY_NOTE}`,
    body: M10SetHuvCompletionDateSchema,
    response: M10HopeAnswerPatchResponseSchema,
  },
  "GET /api/v1/patients/:patientId/hope/assessments": {
    summary: "Patient HOPE timeline — Admission → HUV1 → HUV2 → SFV(s) → Discharge (§5.1/§5.2)",
    response: M10HopeAssessmentListResponseSchema,
  },
  "POST /api/v1/hope/assessments/:id/summary-pdf": {
    summary: "Request the printable HOPE summary (emits summary_requested)",
    body: M10SummaryPdfSchema,
    status: 202,
    response: M10HopeSummaryRequestedResponseSchema,
  },
  "GET /api/v1/hope/assessments/:id/validation": {
    summary:
      "On-demand pre-submission validation findings for one row; `submissionDate`, when given, must be a real calendar date-time with an explicit offset (else 422); a final run is stored (the findings are reconciled) only for a caller holding hope.timepoint.write, any other caller gets the same findings computed and nothing is written",
    query: M10ValidationQuerySchema,
    response: M10HopeValidationResponseSchema,
  },
  "GET /api/v1/hope/sfv": {
    summary:
      "SFV worklist — open/overdue/missed symptom-follow-up visits across the org (§5.1/§5.2); optional `triggeringAssessmentId` returns only the SFV that assessment triggered (an unknown id is an empty list)",
    query: M10SfvWorklistQuerySchema,
    response: M10HopeSfvListResponseSchema,
  },
  "GET /api/v1/hope/sfv/:id": {
    summary: "SFV detail — triggering symptoms + 2-calendar-day countdown (§5.2)",
    response: M10HopeSfvResponseSchema,
  },
  "GET /api/v1/hope/submissions": {
    summary:
      "HOPE submission worklist — batches per ProviderEntity, per-period (§5.1/§5.2); newest first, at most 500 batches (the list is bounded, not paged, and does not say when it was cut); the cap keeps the unfinished batches first (every status but accepted, accepted_with_warnings and cancelled), so an old exported or rejected batch is not dropped behind 500 newer finished ones",
    query: M10SubmissionListQuerySchema,
    response: M10HopeSubmissionListResponseSchema,
  },
  "GET /api/v1/hope/submissions/:id": {
    summary:
      "HOPE submission detail — items, per-item CMS outcome, recorded findings (the batch's newest report rows, at most 20,000, oldest first), correction standing (§5.2)",
    response: M10HopeSubmissionDetailResponseSchema,
  },
  "GET /api/v1/hope/assessments/:id/submissions": {
    summary: "Submission batches holding one assessment, with batch and item status",
    response: M10HopeAssessmentSubmissionsResponseSchema,
  },
  "POST /api/v1/hope/submissions/:id/retry": {
    summary: `Deprecated for the UI: requeue a rejected batch (status rejected to queued; nothing consumes queued, and it neither re-validates nor re-assembles). iQIES has no retry; fix a rejected record with a correction assessment and re-package it in a new batch; AI principals refused (403); ${M10_RECORD_BUSY_NOTE}`,
    body: M10RetrySubmissionSchema,
    response: M10HopeSubmissionResponseSchema,
  },
  "GET /api/v1/hope/submissions/:id/package": {
    summary: `Download the generated manual iQIES ZIP package; a cancelled package cannot be downloaded (409 M10_SUBMISSION_CANCELLED); AI principals refused (403); the first download of a packaged batch records the acting membership as the exporter; ${M10_RECORD_BUSY_READ_NOTE}`,
  },
  "POST /api/v1/hope/submissions/:id/mark-uploaded": {
    summary: `Mark a generated HOPE package as manually uploaded to iQIES; \`submittedAt\`, when given, must be a real calendar date-time with an explicit offset (else 422); a cancelled package cannot be marked uploaded (409 M10_SUBMISSION_CANCELLED); AI principals refused (403); ${M10_RECORD_BUSY_NOTE}; \`iqiesSubmissionReference\`, when given, is at most 128 characters of letters, digits and \` . _ : # / -\` (spaces allowed after the first character; else 422) and is refused when shaped like a Social Security or Medicare number (422 EVIDENCE_LOOKS_LIKE_PHI)`,
    body: M10MarkSubmissionUploadedSchema,
    response: M10HopeSubmissionResponseSchema,
  },
  "POST /api/v1/hope/submissions/:id/cancel": {
    summary: `Cancel a generated HOPE package that was never marked uploaded (packaged/exported), freeing its assessments to be packaged again in a NEW batch; 409 once uploaded; replaying a cancel returns the cancelled batch; the package ZIP and every record's XML are deleted with the cancel unless an M4 legal hold applies (org-wide, a held patient among the batch's records, or an unreadable hold scope), in which case the batch is still cancelled but keeps all its bytes (the event says why; to delete them once the hold is released, repeat the cancel with a NEW Idempotency-Key: the response is the unchanged batch either way and the audit event is the evidence); AI principals refused (403); ${M10_RECORD_BUSY_NOTE}`,
    body: M10CancelSubmissionSchema,
    response: M10HopeSubmissionResponseSchema,
  },
  "POST /api/v1/hope/submissions/:id/results": {
    summary: `Record the CMS Final Validation Report for a downloaded/uploaded batch (per-item outcome, derived batch status, findings; idempotent; a blank iqiesRecordId is no id and is not stored on the item or the assessment); a cancelled package cannot take a result (409 M10_SUBMISSION_CANCELLED); AI principals refused (403); ${M10_RECORD_BUSY_NOTE}; \`reportReference\`, when given, is at most 128 characters of letters, digits and \` . _ : # / -\` (spaces allowed after the first character; else 422) and is refused when shaped like a Social Security or Medicare number (422 EVIDENCE_LOOKS_LIKE_PHI); each row is checked by the route and again by the service, which stores only rows it rebuilt (unknown keys and non-string values are 422), at most 2000 rows and 100,000 characters of the text the screen reads (every message and every assessmentId that is not a uuid; about 660 rows at 150-character messages, 2000 only at an average of 50; 422 TOO_LARGE, split the report), a request body of at most 3 MiB (413 beyond it) and at most 20,000 recorded report rows per batch across its imports that settle no item (a report that settles no pending item and would pass that is a static 409 and records nothing; a report that settles an item, a CMS verdict, is always recorded); a report accepted before the stricter row rules and sent again under a new Idempotency-Key, which they now refuse, is 422, not the batch's idempotent replay: \`code\`, \`itemCode\` and \`iqiesRecordId\` are one word of letters, digits and . _ : # - (no space, no slash, at most 64, empty allowed) and are refused when shaped like a date or a phone number set apart by any of - . _ : # (a uuid iqiesRecordId is exempt from the identifier screen; compact digit forms and month-name dates are a documented residual), \`severity\` is fatal, error or warning (any case) or empty (another severity such as Info makes the import 422: drop such rows; unconfirmed against real iQIES output), \`status\`, \`result\` and \`outcome\` are phrases (letters, digits, . _ : # / - and, after the first character, spaces and , ; ( ); at most 64), assessmentId is spelt like an id (hex digits, hyphens, braces, trimmed blanks; text outside a uuid's characters is 422, a hex-only word still fits and can be stored in the raw report but no read returns it, and a read of an unmatched row returns the id only when it is a uuid), message and a non-uuid assessmentId are screened for an SSN or MBI shape and a non-uuid assessmentId also for a date or a phone number set apart by hyphens, blanks, braces or a run of them (status, result, outcome, message and reportReference get the SSN and MBI screen only), and NUL, an unpaired surrogate or (as policy) any other control character in a message or id is 422 INVALID_CHARACTERS; 422 names results.<row>.<field> and never echoes the value; if the bulk item update stores fewer items than the report named nothing is kept and the call answers 409`,
    body: M10ImportSubmissionResultSchema,
    response: M10HopeSubmissionDetailResponseSchema,
  },
  "POST /api/v1/hope/submissions/assemble": {
    summary: `Assemble and package the eligible signed assessments of a provider entity into a \`packaged\` manual iQIES ZIP batch (the only assemble path; no cron runs it); one call looks at no more than 200 eligible records, oldest signed first, so a package holds at most 200 items and a second call packages the rest (the 409 says none are left); a record with no location is skipped, not an error; 409 CONFLICT when no signed assessment is eligible; 422 when the submission header or an assessment payload cannot be built (the message names what to set); AI principals refused (403); a second assemble of the same provider entity queues behind the first (an advisory lock), so it can answer ${M10_RECORD_BUSY_NOTE}`,
    body: M10AssembleSubmissionSchema,
    response: M10HopeSubmissionResponseSchema,
  },
  "GET /api/v1/hope/dashboard/compliance": {
    summary:
      "Org-level HQRP compliance posture; the submission acceptance rate counts BATCHES (accepted / answered), while M30's rollup reads the same batch statuses but sums accepted_count / item_count",
    query: M10DashboardQuerySchema,
    response: M10HopeComplianceResponseSchema,
  },
  "POST /api/v1/hope/admin/regenerate-schedules": {
    summary: `Admin: create any missing HOPE schedule windows for an admission (existing rows, in any status, are left untouched, so nothing is recomputed or reopened and a window computed from a wrong date stays as it is); returns the admission's schedule count; AI principals refused (403); a concurrent regenerate of the same admission is waited for at most 5 seconds, then ${M10_RECORD_BUSY_NOTE}; an admission the caller cannot see (absent here, or another organization's) answers 404 from the scope guard before anything is written; an admission that is visible but not sited (no provider entity or location) is ${M10_ADMISSION_PROJECTION_GAP_NOTE}`,
    body: M10RegenerateSchedulesSchema,
    response: M10HopeRegenerateResponseSchema,
  },
  "GET /api/v1/hope/admin/signer-licence-policy": {
    summary:
      "Platform operator: the organization's enforcement mode for the signer-licence check at HOPE signing (CW-AC-46): enforce (the default for an organization that never set one: configuredAt is null) or shadow, with the reason it runs below enforce; organization-level configuration, no patient data",
    response: M10HopeSignerLicencePolicyResponseSchema,
  },
  "PUT /api/v1/hope/admin/signer-licence-policy": {
    summary:
      "Platform operator (permission hope.admin.signer_licence_policy, never a tenant default): set the organization's enforcement mode for the signer-licence check (CW-AC-46). enforce refuses a signer with no active licence in the record's discipline; shadow lets the signature through and records the would-be refusal as an m10.signature.licence_refused audit finding (mode shadow) that the CW-MON-01 burst rule still counts. shadow REQUIRES a plain-text reason of 20-200 characters, screened for SSN- and MBI-shaped values (422); enforce takes none (422). No tenant role holds the permission by default. Fresh step-up required (403 STEP_UP_REQUIRED); AI principals refused (403); the change is audited (m10.signature.licence_policy_changed, the previous and new mode and the reason); idempotent",
    body: M10PutSignerLicencePolicySchema,
    response: M10HopeSignerLicencePolicyResponseSchema,
  },
});

// ── M11 Orders (28 routes) — supersedes the earlier inline M11 GET entries (later Object.assign wins) ──
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/orders": {
    summary: "List orders by patient / admission / kind / status (§4.1; ABAC caseload_or_scope)",
    query: M11OrderListQuerySchema,
    response: M11OrderListResponseSchema,
  },
  "GET /api/v1/orders/held-transmissions": {
    summary:
      "Held lab-order worklist — orders that failed AFTER their HL7 message was built (dlq_exhausted / application_reject / recovery_blocked:*) and wait for an operator to verify with the lab; oldest first, cursor-paginated, with age + escalation stage (orders.amend)",
    query: M11HeldTransmissionsQuerySchema,
    response: M11HeldTransmissionsResponseSchema,
  },
  "GET /api/v1/orders/pending-signature": {
    summary: "Physician pending-signature inbox — orders in pending_signature (§4.1 / §5.2)",
    response: M11OrderListResponseSchema,
  },
  "GET /api/v1/orders/verbal-expiring": {
    summary:
      "RN verbal-expiring queue — verbal_pending orders with a live 48h countdown (§4.1 / §5.2 D3)",
    response: M11OrderListResponseSchema,
  },
  "GET /api/v1/orders/cosign-pending": {
    summary:
      "RN cosign-pending queue — orders awaiting an RN/supervisor cosignature (§4.1 / §5.2 §2.5)",
    response: M11OrderListResponseSchema,
  },
  "GET /api/v1/orders/results-pending-review": {
    summary: "Lab orders with results received awaiting clinician Mark-reviewed (§4.1 / §5.2 D17)",
    response: M11OrderListResponseSchema,
  },
  "GET /api/v1/orders/suggestions/:patientId": {
    summary: "Derived order-suggestion banner for a patient (D7)",
    response: M11SuggestionsResponseSchema,
  },
  "POST /api/v1/orders": {
    summary: "Create a draft order (discipline_can_order ABAC)",
    body: M11CreateOrderRequest,
    response: M11OrderViewResponseSchema,
    // The route sends `reply.code(201)`; the contract declared only a 200, so the generated client had
    // no typed slot for what this actually returns (#91 / F-031's finding, one module over).
    status: 201,
  },
  "POST /api/v1/verbal-orders": {
    summary: "Create an order and record its verbal receipt atomically",
    body: M11CreateVerbalOrderRequest,
    response: M11OrderViewResponseSchema,
    status: 201,
  },
  "GET /api/v1/orders/:id": {
    summary:
      "Order detail — lifecycle status, signatures, verbal deadline, transmission/results state (§4.1)",
    response: M11OrderDetailResponseSchema,
  },
  "PATCH /api/v1/orders/:id": {
    summary: "Edit a draft order (draft only)",
    body: M11UpdateOrderRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/request-signature": {
    summary: "Draft -> pending_signature (resolves cosign requirement)",
    body: M11RequestSignatureRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/sign": {
    summary: "Sign an order -> active (signer_eligible ABAC)",
    body: M11SignOrderRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/sign-on-behalf": {
    summary: "Sign on behalf (medical_director only)",
    body: M11SignOnBehalfRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/verbal": {
    summary: "Record as verbal -> verbal_pending (starts 48h timer)",
    body: M11RecordVerbalRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/cosign": {
    summary: "Attach a cosignature (cosigner_role_match ABAC)",
    body: M11CosignRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/discontinue": {
    summary: "Discontinue an active/pending/verbal order",
    body: M11DiscontinueRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/correct": {
    summary: "Issue a corrected order (discipline_can_order ABAC)",
    body: M11CorrectOrderRequest,
    response: M11OrderViewResponseSchema,
    status: 201, // a correction MINTS a replacement order — `reply.code(201)` (#91)
  },
  "POST /api/v1/orders/:id/complete": {
    summary: "Manual completion (incl. lab Mark-reviewed)",
    body: M11CompleteOrderRequest,
    response: M11OrderViewResponseSchema,
  },
  "POST /api/v1/orders/:id/review-results": {
    summary:
      "Record the clinician's review of a lab order's current returned result (append-only; idempotent) - 403 for a non-prescriber, 409 when no result has been returned or the viewed observation is no longer current",
    body: M11ReviewResultsRequest,
    response: M11ResultReviewResponseSchema,
  },
  "GET /api/v1/orders/critical-lab-results": {
    summary:
      "Open quarantined critical-lab queue (#1136) - critical (HH/LL) results bound to NO order and not yet resolved, soonest response deadline first, cursor-paginated, narrowed to the caller's caseload (orders.read)",
    query: M11CriticalLabQueueQuerySchema,
    response: M11CriticalLabQueueResponseSchema,
  },
  "GET /api/v1/orders/critical-lab-results/:id": {
    summary:
      "One critical-lab ledger row and its resolution, if any (#1136; read-audited by id) - 404 for an unknown, cross-tenant or off-caseload result",
    response: M11CriticalLabResultDetailResponseSchema,
  },
  "POST /api/v1/orders/critical-lab-results/:id/resolve": {
    summary:
      "Resolve a quarantined critical-lab result (#1136) - matched to a lab order of the same patient, or reviewed with no action; a reason is required; append-only (a cleared result cannot be re-opened). 403 for a non-prescriber, 404 off-caseload, 409 when not quarantined or already resolved, 422 for a bad matched order (orders.complete)",
    body: M11ResolveCriticalLabRequest,
    response: M11CriticalLabResolutionResponseSchema,
  },
  "POST /api/v1/orders/:id/resend-transmission": {
    summary:
      "Re-run the outbound lab HL7 request for a signed lab order whose request was refused (orm_refused:*) — 409 when not resendable",
    response: M11ResendLabTransmissionResponseSchema,
  },
  "POST /api/v1/orders/:id/recover-transmission": {
    summary:
      "Attested recovery of a lab order that failed after its HL7 message was built (dlq_exhausted / application_reject): the operator attests the lab did NOT receive it (FILES a two-person request a different user must co-sign; nothing is re-dispatched until then) or DID (mark transmitted, send nothing) — 409 when not recoverable",
    body: M11RecoverLabTransmissionRequest,
    response: M11RecoverLabTransmissionResponseSchema,
  },
  "POST /api/v1/orders/:id/recover-transmission/:requestId/cosign": {
    summary:
      "Co-sign a pending not_received_by_lab recovery (the second person of the two-person control): re-dispatches once — 409 when the request is not pending, has lapsed (24 h), or was filed by the same user",
    response: M11RecoverLabTransmissionResponseSchema,
  },
  "POST /api/v1/orders/:id/recover-transmission/:requestId/cancel": {
    summary: "Cancel a pending recovery request (either person) — 409 when it is no longer pending",
    response: M11CancelLabTransmissionRecoveryResponseSchema,
  },
  "GET /api/v1/standing-orders": {
    summary: "Standing-order templates — cadence, next-spawn, spawn count (§4.1 / §5.2 D5)",
    response: M11StandingOrderListResponseSchema,
  },
  "GET /api/v1/standing-orders/:id": {
    summary: "Standing-order template detail + spawn history (§4.1 / §5.2 D5)",
    response: M11StandingOrderViewResponseSchema,
  },
  "POST /api/v1/standing-orders": {
    summary: "Create a standing-order template (D5 eligibility)",
    body: M11CreateStandingOrderRequest,
    response: M11StandingOrderViewResponseSchema,
    status: 201, // `reply.code(201)` (#91)
  },
  "PATCH /api/v1/standing-orders/:id": {
    summary: "Edit a standing-order template",
    body: M11UpdateStandingOrderRequest,
    response: M11StandingOrderViewResponseSchema,
  },
  "POST /api/v1/standing-orders/:id/pause": {
    summary: "Pause a standing-order template",
    response: M11StandingOrderViewResponseSchema,
  },
  "POST /api/v1/standing-orders/:id/resume": {
    summary: "Resume a paused standing-order template",
    response: M11StandingOrderViewResponseSchema,
  },
  "POST /api/v1/standing-orders/:id/discontinue": {
    summary: "Discontinue a standing-order template",
    body: M11DiscontinueStandingOrderRequest,
    response: M11StandingOrderViewResponseSchema,
  },
  "POST /api/v1/standing-orders/:id/spawn": {
    summary: "PRN manual spawn from a standing-order template",
    body: M11SpawnStandingOrderRequest,
    response: M11SpawnResponseSchema,
    status: 201, // the spawn CREATES an order — `reply.code(201)` (#91)
  },
  "GET /api/v1/admin/orders/verbal-policy": {
    summary:
      "Org verbal-order policy — window hours, cosign kinds, platform floor (§4.1 / §2.3 D3)",
    response: M11VerbalPolicyViewResponseSchema,
  },
  "PUT /api/v1/admin/orders/verbal-policy": {
    summary: "Update org verbal-order policy (tighten-only, <=48h)",
    body: M11VerbalPolicyRequest,
    response: M11VerbalPolicyViewResponseSchema,
  },
  "POST /api/v1/admin/orders/regenerate-verbal-timer/:id": {
    summary: "Platform-ops verbal-timer regeneration (audited)",
    body: M11RegenerateVerbalTimerRequest,
    response: M11OrderViewResponseSchema,
  },
});

// ── M12 DoseSpot Integration (31 routes) ──────────────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/medication-orders": {
    summary: "List medication orders (filterable)",
    query: M12MedicationOrderListQuerySchema,
    response: M12MedicationOrderListResponseSchema,
  },
  "POST /api/v1/medication-orders": {
    summary: "Create a medication-order draft (prescriber_eligible ABAC); Idempotency-Key required",
    body: M12CreateMedicationOrderRequest,
    // F-031 — the route replies 201 with the created order and published neither, so `client:gen` typed the
    // response `never` and a caller could create a draft without learning its id. M13's reconciliation
    // "send to prescriber" needs exactly that id, to write it back onto the decision line
    // (`resulting_medication_order_id`) — so the contract has to say what the write returns.
    status: 201,
    response: M12MedicationOrderResponseSchema,
  },
  "GET /api/v1/medication-orders/:id": {
    summary:
      "Medication-order detail — lifecycle status, signatures, controlled/EPCS posture, refills (§4.1)",
    response: M12MedicationOrderDetailResponseSchema,
  },
  "PATCH /api/v1/medication-orders/:id": {
    summary: "Edit a medication-order draft; Idempotency-Key required",
    body: M12UpdateMedicationOrderRequest,
  },
  "POST /api/v1/medication-orders/:id/request-signature": {
    summary: "Move a draft to pending_signature; Idempotency-Key required",
    body: M12RequestSignatureRequest,
  },
  "POST /api/v1/medication-orders/:id/sign": {
    summary: "Standard sign a medication order; Idempotency-Key required",
    body: M12SignMedicationOrderRequest,
  },
  "POST /api/v1/medication-orders/:id/sign-controlled/initiate": {
    summary:
      "Initiate an EPCS controlled-substance sign (2FA nonce; dea_schedule_authorized ABAC); Idempotency-Key required",
    body: M12SignControlledInitiateRequest,
  },
  "POST /api/v1/medication-orders/:id/sign-controlled/complete": {
    summary: "Complete an EPCS controlled-substance sign (second factor); Idempotency-Key required",
    body: M12SignControlledCompleteRequest,
  },
  "POST /api/v1/medication-orders/:id/verbal": {
    summary: "Record a medication order as verbal; Idempotency-Key required",
    body: M12RecordVerbalRequest,
  },
  "POST /api/v1/medication-orders/:id/cosign": {
    summary: "Attach a cosignature (no self-cosign); Idempotency-Key required",
    body: M12CosignRequest,
  },
  "POST /api/v1/medication-orders/:id/discontinue": {
    summary: "Discontinue a medication order; Idempotency-Key required",
    body: M12DiscontinueRequest,
  },
  "POST /api/v1/medication-orders/:id/report-error": {
    summary:
      "File a clinician-initiated medication-error report against an order (F-205, #248); Idempotency-Key required",
    body: M12ReportMedicationErrorRequest,
    response: M12MedicationErrorReportResponseSchema,
  },
  "PUT /api/v1/medication-orders/:id/coverage-determination": {
    summary:
      "COP27 (42 CFR 418.24(c)) — set/change the order's hospice coverage determination (reason required when not covered; emits m12.medication_order.coverage_determination_changed); Idempotency-Key required",
    body: M12SetCoverageDeterminationRequest,
    response: M12MedicationOrderResponseSchema,
  },
  "POST /api/v1/medication-orders/:id/complete": {
    summary: "Complete a medication order (no-refills-no-renewal); Idempotency-Key required",
    body: M12CompleteRequest,
  },
  "POST /api/v1/medication-orders/:id/correct": {
    summary:
      "Issue a corrected replacement order (prescriber_eligible ABAC); Idempotency-Key required",
    body: M12CorrectMedicationOrderRequest,
  },
  "POST /api/v1/medication-orders/:id/retransmit": {
    summary:
      "Retransmit a transmission_failed order (mints a corrected order); Idempotency-Key required",
    response: M12NewOrderIdResponseSchema,
  },
  "GET /api/v1/medication-orders/:id/transmission": {
    summary: "DoseSpot transmission status incl. retry history (§4.1 / §2.6)",
    response: M12TransmissionResponseSchema,
  },
  "GET /api/v1/patients/:patientId/medications/active": {
    summary: "Active medications for a patient (chart medication list; §4.1 / §6.1)",
    response: M12MedicationOrderListResponseSchema,
  },
  "GET /api/v1/patients/:patientId/medications/history": {
    summary:
      "Medication-history records for a patient — DoseSpot MedHx and WardenLens referral lines (`source`), for reconciliation (§4.1 / §6.1; F-238)",
    response: M12MedicationHistoryResponseSchema,
  },
  "POST /api/v1/patients/:patientId/medications/history/refresh": {
    summary: "Enqueue a DoseSpot MedHx refresh; Idempotency-Key required",
    response: M12HistoryRefreshResponseSchema,
  },
  "POST /api/v1/medication-history-records/:id/reconcile": {
    summary:
      "Record a reconciliation decision on a medication-history record (never mints a medication order; F-238); Idempotency-Key required",
    body: M12ReconcileRequest,
    response: M12ReconcileResponseSchema,
  },
  "GET /api/v1/refills": {
    summary: "Refill inbox — pending refills the caller may decide (§4.1; ABAC refill_inbox_scope)",
    response: M12RefillListResponseSchema,
  },
  "GET /api/v1/refills/:id": {
    summary:
      "Refill detail — source order + request fields for approve/deny (§4.1; ABAC refill_inbox_scope)",
    response: M12RefillRequestResponseSchema,
  },
  "POST /api/v1/refills/:id/approve": {
    summary: "Approve a refill (mints a new medication order); Idempotency-Key required",
    body: M12ApproveRefillRequest,
  },
  "POST /api/v1/refills/:id/deny": {
    summary: "Deny a refill request; Idempotency-Key required",
    body: M12DenyRefillRequest,
  },
  "POST /api/v1/rx-benefit/lookup": {
    summary: "Cached RxBenefit coverage lookup; Idempotency-Key required",
    body: M12RxBenefitLookupRequest,
  },
  "GET /api/v1/admin/dosespot-prescribers": {
    summary:
      "Per-tenant DoseSpot prescriber roster — DEA schedules, IAL2 status, enrollment (§4.1 / §6.1)",
    response: M12PrescriberRosterListResponseSchema,
  },
  "GET /api/v1/prescribing/named-prescribers": {
    summary:
      "Active prescribers with an MDM id — the valid namedPrescriberMdmId choices for recording a verbal order",
    response: M12NamedPrescriberListResponseSchema,
  },
  "POST /api/v1/admin/dosespot-prescribers/:membershipId/enroll": {
    summary:
      "Put a member on the prescriber roster and link them to a physician record (externalPhysicianMdmId). The acting administrator is recorded as the link's asserter: the linked member cannot confirm a link they made themself (409 DOSESPOT_LINK_SELF_CONFIRM on the confirmation); re-saving a link that has no recorded maker records the acting administrator as its maker. prescribing.admin.roster + a fresh step-up; Idempotency-Key required; an AI actor is refused",
    body: M12EnrollPrescriberRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/admin/dosespot-prescribers/:membershipId/revoke": {
    summary:
      "Revoke a prescriber from the roster (their link confirmation goes with it). prescribing.admin.roster + a fresh step-up; Idempotency-Key required; an AI actor is refused",
    body: M12RevokePrescriberRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "GET /api/v1/admin/refill-inbox-policy": {
    summary: "Refill-inbox SLA policy — warn/critical hours + platform floors (§4.1 / §2.7 D9)",
    response: M12RefillInboxPolicyResponseSchema,
  },
  "PATCH /api/v1/admin/refill-inbox-policy": {
    summary: "Update the refill-inbox SLA policy (tighten-only); Idempotency-Key required",
    body: M12RefillInboxPolicyRequest,
  },
  "GET /api/v1/admin/controlled-substance-policy": {
    summary:
      "Controlled-substance policy — refill caps + EPCS certification status (§4.1 / 21 CFR 1306.22 / D18)",
    response: M12ControlledSubstancePolicyResponseSchema,
  },
  "PATCH /api/v1/admin/controlled-substance-policy": {
    summary:
      "Update the controlled-substance refill policy (tighten-only, 21 CFR 1306.22); Idempotency-Key required",
    body: M12ControlledSubstancePolicyRequest,
  },
});

// ── M13 eMAR & Med Administration (28 routes) ─────────────────────────────────────────────────────
//
// F-031 — every M13 WRITE returns a real DTO (`AdministrationView`, `ScheduledDoseView`, `MissedDoseView`,
// `WorksheetView`, `DeploymentView`, `AdministrationPolicyView`, the witness token, the offline-sync
// receipt) and, for eleven of them, at HTTP 201. Until this pass none of that was published: the
// enrichments carried `body` and no `response`, so `emit.ts` wrote each one a bare `200: OK` with
// `content?: never` and `client:gen` typed every write's `data` as `never`. A caller could send the
// request and could not read what came back — which is why the M13 screens could not be built off the
// generated client without a cast, and why the witness ceremony (whose whole payload IS the returned
// token) had no typed path at all. `status` is the route's real `reply.code(...)`, so the contract now
// says 201 where the server says 201 rather than documenting a 200 nothing sends.
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/administrations": {
    summary:
      "Record a clinician administration (five-rights; administering_clinician_eligible ABAC); Idempotency-Key required",
    body: M13RecordAdministrationRequest,
    // The §2.6 D7 double-witness credential. Server-MINTED and single-use (never a self-assertion —
    // check-request-header-auth.ts classifies it `verified` for exactly that reason), so it is declared
    // here as the optional header it is: the controlled-substance branch is refused 422 without it, and
    // an undeclared header is one the generated client cannot send at all.
    headers: {
      "x-witness-attestation": {
        required: false,
        description:
          "Single-use witness-attestation token from POST /api/v1/administrations/witness-attest (60s life). REQUIRED when medClass is controlled_substance; ignored otherwise.",
      },
    },
    status: 201,
    response: M13AdministrationViewSchema,
  },
  "POST /api/v1/administrations/witness-attest": {
    summary:
      "Mint a single-use controlled-substance witness-attestation token (D7); Idempotency-Key required",
    body: M13WitnessAttestRequest,
    status: 201,
    response: M13WitnessTokenResponseSchema,
  },
  "POST /api/v1/administrations/caregiver-attested": {
    summary:
      "Record a caregiver-attested administration via the M31 portal (D10); Idempotency-Key required",
    body: M13RecordCaregiverAttestedRequest,
    status: 201,
    response: M13AdministrationViewSchema,
  },
  "POST /api/v1/administrations/:id/acknowledge-caregiver": {
    summary:
      "RN acknowledges a caregiver-attested row (caregiver_attested_review_required ABAC); Idempotency-Key required",
    body: M13AcknowledgeCaregiverRequest,
    response: M13AdministrationViewSchema,
  },
  "POST /api/v1/administrations/:id/dispute-caregiver": {
    summary: "RN disputes a caregiver-attested row; Idempotency-Key required",
    body: M13DisputeCaregiverRequest,
    response: M13AdministrationViewSchema,
  },
  "POST /api/v1/administrations/:id/correct": {
    summary: "Correct a committed administration (supersede); Idempotency-Key required",
    body: M13CorrectAdministrationRequest,
    status: 201,
    response: M13AdministrationViewSchema,
  },
  "POST /api/v1/administrations/:id/void": {
    summary: "Administrative hard-void (recorded in error); Idempotency-Key required",
    body: M13VoidAdministrationRequest,
    response: M13AdministrationViewSchema,
  },
  "GET /api/v1/administrations/:id": {
    summary:
      "Administration detail — lifecycle, late-entry tier, witness pair, BCMA match (§4.1 / §6.1 #11)",
    response: M13AdministrationViewSchema,
  },
  "GET /api/v1/administrations": {
    summary: "List a patient's administrations (administered-at window)",
    query: M13AdministrationListQuerySchema,
    response: M13AdministrationListResponseSchema,
  },
  "GET /api/v1/administrations/iv-sessions/:sessionId": {
    summary:
      "IV continuous session — the ordered start→rate_change→stop segment sequence (§4.1 / §6.1 #5)",
    response: M13IvSessionViewSchema,
  },
  "POST /api/v1/administrations/refuse": {
    summary: "Record a refusal (administering_clinician_eligible ABAC); Idempotency-Key required",
    body: M13RecordRefusalRequest,
    status: 201,
    response: M13AdministrationViewSchema,
  },
  "POST /api/v1/administrations/offline-sync": {
    summary: "Bulk offline-queue sync from device (D18); Idempotency-Key required",
    body: M13OfflineSyncRequest,
    status: 201,
    response: M13OfflineSyncResponseSchema,
  },
  "GET /api/v1/scheduled-doses": {
    summary: "Scheduled-dose timeline for a patient (the eMAR next-24h projection; §4.1 / §6.1 #1)",
    query: M13ScheduledDoseQuerySchema,
    response: M13ScheduledDoseListResponseSchema,
  },
  "POST /api/v1/scheduled-doses/:id/intentional-hold": {
    summary: "Record an intentional hold before the grace window expires; Idempotency-Key required",
    body: M13IntentionalHoldRequest,
    response: M13ScheduledDoseViewSchema,
  },
  "GET /api/v1/missed-doses": {
    summary: "List missed doses for a patient",
    query: M13MissedDoseQuerySchema,
    response: M13MissedDoseListResponseSchema,
  },
  "POST /api/v1/missed-doses/:id/acknowledge": {
    summary: "Case manager acknowledges a missed dose; Idempotency-Key required",
    response: M13MissedDoseViewSchema,
  },
  "GET /api/v1/reconciliation/worksheets": {
    summary:
      "Reconciliation worksheets for a patient (admission/transfer/discharge/recert; §4.1 / §6.1 #6)",
    query: M13WorksheetQuerySchema,
    response: M13WorksheetListResponseSchema,
  },
  "GET /api/v1/reconciliation/worksheets/:id": {
    summary: "Read one worksheet with its lines + decisions",
    response: M13WorksheetViewSchema,
  },
  "POST /api/v1/reconciliation/worksheets/:id/decisions": {
    summary:
      "Record a per-line reconciliation decision (reconciliation_authoring_eligible ABAC); Idempotency-Key required",
    body: M13RecordDecisionRequest,
    status: 201,
    response: M13WorksheetViewSchema,
  },
  "PATCH /api/v1/reconciliation/worksheets/:id/decisions/:lineId": {
    summary: "Update a per-line decision before finalization; Idempotency-Key required",
    body: M13UpdateDecisionRequest,
    response: M13WorksheetViewSchema,
  },
  "POST /api/v1/reconciliation/worksheets/:id/add-caregiver-reported-line": {
    summary: "Add a caregiver-reported home-med line; Idempotency-Key required",
    body: M13AddCaregiverReportedLineRequest,
    status: 201,
    response: M13WorksheetViewSchema,
  },
  "POST /api/v1/reconciliation/worksheets/:id/finalize": {
    summary:
      "Finalize the worksheet (emits m13.reconciliation.completed); Idempotency-Key required",
    body: M13FinalizeReconciliationRequest,
    response: M13WorksheetViewSchema,
  },
  "POST /api/v1/reconciliation/worksheets/:id/void": {
    summary: "Void a reconciliation worksheet; Idempotency-Key required",
    body: M13VoidReconciliationRequest,
    response: M13WorksheetViewSchema,
  },
  "GET /api/v1/comfort-kits/deployments": {
    summary: "Comfort-kit deployments for a patient (drawdown + disposal status; §4.1 / §6.1 #7)",
    query: M13DeploymentQuerySchema,
    response: M13DeploymentListResponseSchema,
  },
  "GET /api/v1/comfort-kits/deployments/:id": {
    summary: "Read one deployment with its drawdowns",
    response: M13DeploymentViewSchema,
  },
  "POST /api/v1/comfort-kits/deployments/:id/acknowledge-return": {
    summary: "Manual return acknowledgment (Phase-1 fallback); Idempotency-Key required",
    body: M13AcknowledgeReturnRequest,
    response: M13DeploymentViewSchema,
  },
  "GET /api/v1/admin/administration-policy": {
    summary:
      "Tenant administration policy — grace window, PRN reassessment defaults (§4.1 / §6.1 #12)",
    response: M13AdministrationPolicyViewSchema,
  },
  "PUT /api/v1/admin/administration-policy": {
    summary: "Update tenant administration policy; Idempotency-Key required",
    body: M13AdministrationPolicyRequest,
    response: M13AdministrationPolicyViewSchema,
  },
});

// ── M14 IDG (§4.1 — 26 routes) ────────────────────────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/idg/schedule": {
    summary: "List the IDG meeting schedule for a location/range",
    query: M14ScheduleQuerySchema,
    response: M14ScheduleListResponseSchema,
  },
  "POST /api/v1/idg/recurring-policies": {
    summary: "Create a recurring IDG meeting policy",
    body: M14RecurringPolicyRequest,
    response: M14RecurringPolicyViewSchema,
  },
  "PATCH /api/v1/idg/recurring-policies/:id": {
    summary: "Update a recurring IDG meeting policy",
    body: M14RecurringPolicyRequest,
    response: M14RecurringPolicyViewSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "POST /api/v1/idg/meetings": {
    summary: "Schedule a single (ad-hoc) IDG meeting",
    body: M14ScheduleMeetingRequest,
    response: M14MeetingViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "GET /api/v1/idg/meetings/:id": {
    summary: "Read one IDG meeting's lifecycle view",
    response: M14MeetingViewSchema,
  },
  "POST /api/v1/idg/meetings/:id/cancel": {
    summary: "Cancel a meeting (per-patient review-floor ABAC)",
    body: M14CancelMeetingRequest,
  },
  "POST /api/v1/idg/meetings/:id/reschedule": {
    summary: "Reschedule a meeting (per-patient review-floor ABAC)",
    body: M14RescheduleMeetingRequest,
  },
  "POST /api/v1/idg/meetings/:id/packets/build": {
    summary:
      "Trigger the per-patient packet build (enqueues the build; re-POST while packets_building retries it)",
    response: M14MeetingViewSchema,
  },
  "POST /api/v1/idg/meetings/:id/start": {
    summary: "Start the meeting (open decision/action-item writes)",
    response: M14MeetingViewSchema,
  },
  "POST /api/v1/idg/meetings/:id/adjourn": {
    summary: "Adjourn the meeting (commit point; fresh step-up, D13)",
    body: M14AdjournMeetingRequest,
  },
  "GET /api/v1/idg/meetings/:id/attendance-eligibility": {
    summary:
      "What the caller may attest at the check-in: the attendance disciplines their AUTHORITATIVE roles confer (`heldDisciplines`). A coordinator may pass `?membershipId=` for another member and also receives the closed vocabulary they may ATTEST (`attestableDisciplines`); a non-coordinator naming someone else => 403 ATTENDANCE_SELF_ONLY; unknown member => 422 ATTENDANCE_MEMBERSHIP_NOT_FOUND",
    query: M14AttendanceEligibilityQuerySchema,
    response: M14AttendanceEligibilitySchema,
  },
  "POST /api/v1/idg/meetings/:id/attendance": {
    summary:
      "Record attendance. A non-coordinator may record ONLY themself (403 ATTENDANCE_SELF_ONLY); the discipline must be in the closed vocabulary (422 UNKNOWN_DISCIPLINE) and conferred by the member's authoritative roles (422 DISCIPLINE_NOT_HELD). A coordinator (idg.coordinate) may record others and, with `coordinatorAttested: true`, an unheld discipline as a FLAGGED override (`disciplineAttested`); attesting for themself => 403 ATTESTATION_SELF_FORBIDDEN, a non-coordinator sending it => 403 ATTESTATION_REQUIRES_COORDINATOR; unknown member => 422 ATTENDANCE_MEMBERSHIP_NOT_FOUND; roles unresolvable => 503 ATTENDANCE_AUTHORITY_UNAVAILABLE",
    body: M14RecordAttendanceRequest,
    response: M14AttendanceViewSchema,
  },
  "PATCH /api/v1/idg/attendance/:id": {
    summary: "Coordinator amends an attendance row",
    body: M14UpdateAttendanceRequest,
    response: M14AttendanceViewSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "DELETE /api/v1/idg/attendance/:id": {
    summary: "Remove an erroneous attendance row (pre-start only)",
    response: M14RemovedResponseSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "GET /api/v1/idg/meetings/:id/packets": {
    summary: "List a meeting's per-patient packets",
    response: M14PacketListResponseSchema,
  },
  "GET /api/v1/idg/meetings/:meetingId/packets/:patientId": {
    summary:
      "Read one patient's packet with its content — cover summary (deterministic), per-discipline views, signed encounters, assessment changes, HOPE, order/medication changes, flagged events, carry-forward items (SUD redaction applied per caller)",
    response: M14PacketDetailViewSchema,
  },
  "GET /api/v1/idg/meetings/:id/attendance": {
    summary:
      "The meeting's attendance roster in check-in order — the §2.7 participation the quorate_decision predicate evaluates (F-062: the three attendance writes shipped with no reader)",
    response: M14AttendanceListResponseSchema,
  },
  "GET /api/v1/idg/meetings/:id/agenda": {
    summary: "The meeting's agenda in sort_order (F-062: add/update/remove had no reader)",
    response: M14AgendaListResponseSchema,
  },
  "GET /api/v1/idg/meetings/:id/recert-windows": {
    summary:
      "Per-agenda-patient recert / face-to-face windows for the IDG right pane — next recert due date, benefit-period end, F2F status/window (seam-pulled from M6's window math, org-timezone; unresolved patients are `unknown`, never fabricated)",
    response: M14RecertWindowsResponseSchema,
  },
  "GET /api/v1/idg/meetings/:id/decisions": {
    summary:
      "The meeting's decision ledger, newest first — METADATA only; the D4 payload stays off the wire (F-062: the only prior reader was the patient-scoped history tab)",
    response: M14DecisionListResponseSchema,
  },
  "POST /api/v1/idg/meetings/:id/agenda": {
    summary: "Add an agenda item to a meeting",
    body: M14AddAgendaItemRequest,
    response: M14AgendaItemViewSchema,
  },
  "PATCH /api/v1/idg/agenda/:id": {
    summary: "Update an agenda item",
    body: M14UpdateAgendaItemRequest,
    response: M14AgendaItemViewSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "DELETE /api/v1/idg/agenda/:id": {
    summary: "Remove an agenda item (always 501: the agenda is append-only; the item is unchanged)",
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "POST /api/v1/idg/meetings/:id/decisions": {
    summary: "Record a decision (quorate_decision ABAC)",
    body: M14RecordDecisionRequest,
    response: M14DecisionViewSchema,
  },
  "PATCH /api/v1/idg/decisions/:id": {
    summary: "Update an open decision (open status only)",
    body: M14UpdateDecisionRequest,
    response: M14DecisionViewSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "POST /api/v1/idg/decisions/:id/supersede": {
    summary: "Supersede a prior decision (§2.8)",
    body: M14SupersedeDecisionRequest,
    response: M14DecisionViewSchema,
  },
  "POST /api/v1/idg/meetings/:id/action-items": {
    summary: "Create an action item",
    body: M14CreateActionItemRequest,
    response: M14ActionItemViewSchema,
  },
  "PATCH /api/v1/idg/action-items/:id": {
    summary: "Update an action item (assignee self-service or coordinator)",
    body: M14UpdateActionItemRequest,
    response: M14ActionItemViewSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "DELETE /api/v1/idg/action-items/:id": {
    summary: "Remove an action item (pre-adjourn only)",
    response: M14RemovedResponseSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "GET /api/v1/idg/action-items": {
    summary: "List action items (assignee self-scoped)",
    query: M14ActionItemListQuerySchema,
    response: M14ActionItemListResponseSchema,
  },
  "GET /api/v1/idg/meetings/:id/discipline-notes": {
    summary:
      "The meeting's per-discipline notes, oldest first (optionally one patient) — readable in any status; text withheld (`bodyWithheld`) for a 42 CFR Part 2 patient the caller has no release for",
    query: M14DisciplineNoteListQuerySchema,
    response: M14DisciplineNoteListResponseSchema,
  },
  "POST /api/v1/idg/meetings/:id/discipline-notes": {
    summary:
      "Write a discipline note during a LIVE meeting (patientId omitted = meeting-level), or — once the meeting is ADJOURNED, within the addendum window and with a required `reason` — a LATE ADDENDUM (new append-only row; the frozen minutes are not modified). `reason` (≤500) is OPTIONAL context on a live note (blank = absent). A patient-scoped addendum is refused once a NEWER ADJOURNED IDG has included that patient. Coordinator: any discipline; otherwise the caller must be present for that discipline. 422 MEETING_NOT_LIVE / ADDENDUM_WINDOW_CLOSED / ADDENDUM_SUPERSEDED_BY_NEWER_IDG / ADDENDUM_REASON_REQUIRED; 503 ADDENDUM_ELIGIBILITY_UNAVAILABLE (retryable)",
    body: M14CreateDisciplineNoteRequest,
    response: M14DisciplineNoteViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "PATCH /api/v1/idg/discipline-notes/:id": {
    summary:
      "Edit a discipline note's text and/or reason (at least one; live meeting only; author or coordinator; If-Match = version). No delete. Frozen notes of an adjourned meeting => 422 MEETING_NOT_LIVE; late addenda are append-only => 422 ADDENDUM_IMMUTABLE",
    body: M14UpdateDisciplineNoteRequest,
    response: M14DisciplineNoteViewSchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
  },
  "GET /api/v1/idg/meetings/:id/minutes": {
    summary: "A meeting's minutes — in-progress or finalized (§4.1 / §5)",
    response: M14MinutesViewSchema,
  },
  "POST /api/v1/idg/minutes/:id/amendments": {
    summary: "Submit a minutes amendment (final minutes only)",
    body: M14SubmitAmendmentRequest,
    response: M14AmendmentResponseSchema,
  },
});

// ── M17 Scheduling & Route Optimization (29 routes) — supersedes the earlier inline Sched* GET block ──
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/visits": {
    summary:
      "Visits in caseload/scope — clinician/patient/status/date-window filtered (§4.1 / §5.1)",
    query: M17VisitListQuerySchema,
    response: M17VisitListResponseSchema,
  },
  "GET /api/v1/visits/:visitId": {
    summary:
      "One visit's detail — status + scheduled window + assignment (§4.1 / §5.1 visit detail)",
    response: M17VisitViewSchema,
  },
  "POST /api/v1/visits": {
    summary: "Manual visit create (runs the D8 pre-schedule gate); Idempotency-Key required",
    body: M17CreateVisitRequest,
    response: M17VisitViewSchema,
  },
  "PATCH /api/v1/visits/:visitId": {
    summary: "Edit times / discipline / assignment (reruns D8 gate); Idempotency-Key required",
    body: M17EditVisitRequest,
    response: M17VisitViewSchema,
  },
  "POST /api/v1/visits/:visitId/start": {
    summary: "Self-attest start (EVV-missing path; step-up-fresh); Idempotency-Key required",
    body: M17StartVisitRequest,
    response: M17VisitViewSchema,
  },
  "POST /api/v1/visits/:visitId/arrive": {
    summary: "Record arrival/check-in (EVV-missing path; step-up-fresh); Idempotency-Key required",
    body: M17StartVisitRequest,
    response: M17VisitViewSchema,
  },
  "POST /api/v1/visits/:visitId/cancel": {
    summary: "Cancel a visit (reason + reason code); Idempotency-Key required",
    body: M17CancelVisitRequest,
    response: M17VisitViewSchema,
  },
  "POST /api/v1/visits/:visitId/reschedule": {
    summary: "Reschedule (returns the newly-created visit, 201); Idempotency-Key required",
    body: M17RescheduleVisitRequest,
    response: M17RescheduleResponseSchema,
  },
  "POST /api/v1/visits/:visitId/no-show": {
    summary: "Mark no-show (triggers reassign-or-followup); Idempotency-Key required",
    body: M17NoShowVisitRequest,
    response: M17VisitViewSchema,
  },
  "POST /api/v1/visits/:visitId/reassign": {
    summary: "Reassign-only (reruns the D8 gate); Idempotency-Key required",
    body: M17ReassignVisitRequest,
    response: M17VisitViewSchema,
  },
  "GET /api/v1/visit-proposals": {
    summary:
      "The scheduler proposal inbox — pending frequency/order/IDG/supervisory proposals (§5.1)",
    query: M17ProposalListQuerySchema,
    response: M17ProposalListResponseSchema,
  },
  "POST /api/v1/visit-proposals/:proposalId/publish": {
    summary: "Publish a proposal as a real visit (201); Idempotency-Key required",
    response: M17VisitViewSchema,
  },
  "POST /api/v1/visit-proposals/:proposalId/dismiss": {
    summary: "Dismiss a scheduler proposal; Idempotency-Key required",
    body: M17DismissProposalRequest,
    response: M17ProposalViewSchema,
  },
  "GET /api/v1/recurring-visits": {
    summary: "A patient's recurring-visit policies — active/discontinued (§5.1 recurring)",
    query: M17RecurringListQuerySchema,
    response: M17RecurringListResponseSchema,
  },
  "POST /api/v1/recurring-visits": {
    summary: "Create a recurring policy (validates RRULE subset; 201); Idempotency-Key required",
    body: M17CreateRecurringVisitRequest,
    response: M17RecurringViewSchema,
  },
  "POST /api/v1/recurring-visits/:id/discontinue": {
    summary: "Discontinue a recurring policy (cascade-cancels future); Idempotency-Key required",
    body: M17DiscontinueRecurringVisitRequest,
    response: M17RecurringViewSchema,
  },
  "GET /api/v1/availability": {
    summary: "A membership's weekly availability pattern (§5.1 availability editor)",
    query: M17AvailabilityQuerySchema,
    response: M17AvailabilityViewSchema,
  },
  "PUT /api/v1/availability/:membershipId": {
    summary: "Upsert a membership's weekly availability; Idempotency-Key required",
    body: M17UpsertAvailabilityRequest,
    response: M17AvailabilityViewSchema,
  },
  "GET /api/v1/time-off": {
    summary: "Time-off requests — approval queue / my-PTO, membership/state/date filtered (§5.1)",
    query: M17TimeOffListQuerySchema,
    response: M17TimeOffListResponseSchema,
  },
  "POST /api/v1/time-off": {
    summary: "Request PTO (201); Idempotency-Key required",
    body: M17RequestTimeOffRequest,
    response: M17TimeOffViewSchema,
  },
  "POST /api/v1/time-off/:id/approve": {
    summary: "Approve PTO (triggers reassignment scan); Idempotency-Key required",
    body: M17ApproveTimeOffRequest,
    response: M17TimeOffViewSchema,
  },
  "POST /api/v1/time-off/:id/deny": {
    summary: "Deny PTO (reason); Idempotency-Key required",
    body: M17DenyTimeOffRequest,
    response: M17TimeOffViewSchema,
  },
  "POST /api/v1/time-off/:id/cancel": {
    summary: "Cancel own pre-start PTO; Idempotency-Key required",
    body: M17CancelTimeOffRequest,
    response: M17TimeOffViewSchema,
  },
  "GET /api/v1/day-view": {
    summary: "Day-view grid — a clinician's visits for one service date (§5.1 day)",
    query: M17DayViewQuerySchema,
    response: M17DayViewResponseSchema,
  },
  "GET /api/v1/week-view": {
    summary: "Week-view grid — a clinician's visits across a week (§5.1 week)",
    query: M17WeekViewQuerySchema,
    response: M17WeekViewResponseSchema,
  },
  "GET /api/v1/map-view": {
    summary: "Map-view ordered stops for a clinician day (coords-only polylines, D9; §5.1 map)",
    query: M17MapViewQuerySchema,
    response: M17MapViewResponseSchema,
  },
  "POST /api/v1/optimize-day": {
    summary: "On-demand route optimisation (degraded when flag OFF); Idempotency-Key required",
    body: M17OptimizeDayRequest,
    response: M17OptimizeDayResponseSchema,
  },
  "GET /api/v1/portal/upcoming": {
    summary: "Portal upcoming visits (lay-language, scrubbed)",
    query: M17PortalUpcomingQuerySchema,
    response: M17PortalUpcomingResponseSchema,
  },
  "GET /api/v1/metrics/visits": {
    summary:
      "Org-wide visit metrics — on-time / no-show / reschedule rates (§5.1 scheduling-metrics)",
    query: M17MetricsQuerySchema,
    response: M17VisitMetricsResponseSchema,
  },
  "GET /api/v1/metrics/route-efficiency": {
    summary: "Per-clinician route-efficiency metrics — proposed miles + override rate (§5.1)",
    query: M17RouteEfficiencyQuerySchema,
    response: M17RouteEfficiencyResponseSchema,
  },
  "GET /api/v1/scheduling/eligible-clinicians": {
    summary:
      "Advisory D8 projection for the scheduling UI — each active clinician with eligibility + reason codes (POST /visits still enforces every gate)",
    query: M17EligibleCliniciansQuerySchema,
    response: M17EligibleCliniciansResponseSchema,
  },
  "GET /api/v1/scheduling/staff": {
    summary:
      "Minimal scheduling staff directory — membership id, display name, clinical discipline",
    response: M17SchedulingStaffResponseSchema,
  },
  "GET /api/v1/scheduling/context": {
    summary: "Organization service timezone for authorized scheduling forms",
    response: M17SchedulingContextResponseSchema,
  },
  "GET /api/v1/memberships/:membershipId/credentials": {
    summary: "GAP-093: a membership's clinical-license/certification roster",
    response: M17CredentialListResponseSchema,
  },
  "POST /api/v1/memberships/:membershipId/credentials": {
    summary:
      "GAP-093: grant a clinical-license/certification credential (201); Idempotency-Key required. Needs a fresh step-up (403 STEP_UP_REQUIRED otherwise; break-glass cannot satisfy it). The credential cannot be recorded on the caller's own membership: that is refused 403 CREDENTIAL_SELF_GRANT_REFUSED (message: You cannot record a professional licence on your own membership. Ask another administrator to record it.) and writes no row; another member holding membership_credential.grant can record it. The refused attempt commits a best-effort m17.credential.self_grant_refused audit event (ids and the discipline only) that the security review alerts on, so the 403 is normally replayed under the same Idempotency-Key: send a new key for a different request. A membership outside the caller's organization answers 404",
    body: M17GrantCredentialRequest,
    response: M17CredentialViewSchema,
  },
  "DELETE /api/v1/memberships/:membershipId/credentials/:credentialId": {
    summary:
      "GAP-093: revoke a credential (204); Idempotency-Key required. Needs a fresh step-up (403 STEP_UP_REQUIRED otherwise). A member may revoke their own credential: it only removes a fact",
    body: M17RevokeCredentialRequest,
  },
  "GET /api/v1/oncall-rotation": {
    summary: "GAP-029: the on-call rotation M19's roster-sync reads (cancelled entries opt-in)",
    query: M17OnCallRotationQuerySchema,
    response: M17OnCallRotationListResponseSchema,
  },
  "POST /api/v1/oncall-rotation": {
    summary: "GAP-029: add an on-call rotation entry (201); Idempotency-Key required",
    body: M17CreateOnCallRotationRequest,
    response: M17OnCallRotationViewSchema,
  },
  "DELETE /api/v1/oncall-rotation/:id": {
    summary: "GAP-029: cancel an on-call rotation entry (204); Idempotency-Key required",
  },
});

// ── M18 EVV (25 routes) ───────────────────────────────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/evv/check-in": {
    summary: "Record a check-in (§4.7 capture predicates gate); Idempotency-Key required",
    body: M18CheckInRequest,
    response: M18EvvCheckResultView,
  },
  "POST /api/v1/evv/check-out": {
    summary: "Record a check-out; Idempotency-Key required",
    body: M18CheckOutRequest,
    response: M18EvvCheckResultView,
  },
  "POST /api/v1/evv/offline-sync": {
    summary: "Legacy offline-sync (array response; durable only when localId is supplied)",
    body: M18OfflineSyncRequest,
    response: M18EvvCheckResultListResponse,
  },
  "POST /api/v1/evv/offline-sync/v2": {
    summary: "Durable per-capture offline EVV reconciliation (at-least-once transport)",
    body: M18OfflineSyncV2Request,
    response: M18EvvOfflineSyncV2Response,
  },
  "POST /api/v1/evv/events/:eventId/correct": {
    summary: "Correction-of-record (Clinical Supervisor+, fresh step-up); Idempotency-Key required",
    body: M18CorrectEventRequest,
    response: M18EvvCheckResultView,
  },
  "GET /api/v1/evv/events/:eventId": {
    summary: "One EVV event (coordinate-free projection)",
    query: M18EventGetQuery,
    response: M18EvvEventView,
  },
  "GET /api/v1/evv/events": {
    summary: "List EVV events by filters",
    query: M18EventListQuery,
    response: M18EvvEventListResponse,
  },
  "GET /api/v1/evv/visits/:visitId/bracket": {
    summary: "The EVV bracket for a visit (M8 EvvBracketResolver source)",
    response: M18EvvBracketView,
  },
  "GET /api/v1/evv/devices": {
    summary: "List registered devices (self or supervisor)",
    query: M18MembershipIdQuery,
    response: M18EvvDeviceListResponse,
  },
  "POST /api/v1/evv/devices/self-register": {
    summary: "Clinician self-registers a device (-> pending_approval); Idempotency-Key required",
    body: M18SelfRegisterDeviceRequest,
    response: M18EvvDeviceView,
  },
  "POST /api/v1/evv/devices/:id/approve": {
    summary: "Approve a pending device; Idempotency-Key required",
    response: M18EvvDeviceView,
  },
  "POST /api/v1/evv/devices/:id/reject": {
    summary: "Reject a pending device; Idempotency-Key required",
    body: M18RejectDeviceRequest,
    response: M18EvvDeviceView,
  },
  "POST /api/v1/evv/devices/:id/suspend": {
    summary: "Suspend a device; Idempotency-Key required",
    body: M18SuspendDeviceRequest,
    response: M18EvvDeviceView,
  },
  "POST /api/v1/evv/devices/:id/retire": {
    summary: "Retire a device; Idempotency-Key required",
    body: M18RetireDeviceRequest,
    response: M18EvvDeviceView,
  },
  "GET /api/v1/evv/geofence-policy": {
    summary:
      "EVV geofence policy — tenant tighten-only default + per-address overrides (§5.1 geofence-policy)",
    response: M18EvvGeofencePolicyView,
  },
  "PATCH /api/v1/evv/geofence-policy/tenant": {
    summary: "Edit tenant tighten-only policy; Idempotency-Key required",
    body: M18EditTenantPolicyRequest,
    response: M18EvvGeofencePolicyView,
  },
  "POST /api/v1/evv/geofence-policy/per-address": {
    summary: "Create/replace a per-address override (reason >=30 chars); Idempotency-Key required",
    body: M18CreatePerAddressOverrideRequest,
    response: M18EvvGeofencePolicyView,
  },
  "GET /api/v1/evv/missing-resolutions": {
    summary:
      "EVV missing-resolution queue — open + recently-closed late-checkout resolutions (§5.1 missing-resolutions)",
    query: M18MissingResolutionListQuery,
    response: M18EvvMissingResolutionListResponse,
  },
  "POST /api/v1/evv/missing-resolutions/:id/clinician-attest": {
    summary: "Assigned clinician self-attests (reason >=40; D6 <=24h); Idempotency-Key required",
    body: M18ClinicianAttestResolutionRequest,
    response: M18EvvMissingResolutionView,
  },
  "POST /api/v1/evv/missing-resolutions/:id/supervisor-override": {
    summary: "Supervisor override (step-up; reason >=60; D6 <=7d); Idempotency-Key required",
    body: M18SupervisorOverrideResolutionRequest,
    response: M18EvvMissingResolutionView,
  },
  "GET /api/v1/evv/aggregator-submissions": {
    summary:
      "EVV aggregator submission queue — per-state submission status + rejection detail (§5.1 aggregator-submissions)",
    query: M18AggregatorListQuery,
    response: M18EvvAggregatorSubmissionListResponse,
  },
  "POST /api/v1/evv/aggregator-submissions/:id/resubmit": {
    summary: "Operator-initiated resubmit (from rejected/timeout); Idempotency-Key required",
    body: M18ResubmitSubmissionRequest,
    response: M18EvvAggregatorSubmissionView,
  },
  "POST /api/v1/evv/aggregator-submissions/:id/cancel": {
    summary: "Operator-initiated cancel (from a non-terminal status); Idempotency-Key required",
    body: M18CancelSubmissionRequest,
    response: M18EvvAggregatorSubmissionView,
  },
  "GET /api/v1/evv/metrics": {
    summary: "EVV metrics (M30/M33 dashboard source)",
    query: M18MetricsQuery,
    response: M18EvvMetricsView,
  },
  "GET /api/v1/evv/clinician-current-location": {
    summary: "Clinician last-known location (M20 live-awareness; D10)",
    query: M18MembershipIdQuery,
    response: M18EvvLocationListResponse,
  },
  "GET /api/v1/portal/visits/:visitId/arrival": {
    summary: "Portal arrival surface (timestamps only, no coordinates)",
    response: M18EvvArrivalView,
  },
});

// ── M22 Document Management (33 routes) ───────────────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/document-uploads": {
    summary: "Initiate a checksum-enforced direct document upload",
    body: M22InitiateVerifiedUploadRequest,
    status: 201,
    response: M22InitiateVerifiedUploadResponse,
  },
  "POST /api/v1/document-uploads/:id/complete": {
    summary: "Verify uploaded object metadata and atomically commit its document version",
    body: M22CompleteVerifiedUploadRequest,
    response: M22CompleteVerifiedUploadResponse,
  },
  "DELETE /api/v1/document-uploads/:id": {
    summary: "Abort a pending document upload and destroy its staged object versions",
    response: M22AbortVerifiedUploadResponse,
  },
  "POST /api/v1/documents": {
    summary: "Upload a new document (creates version v1)",
    body: M22UploadDocumentRequest,
  },
  "GET /api/v1/documents": {
    summary:
      "List documents — filtered by patient / aggregate / retention class, cursor-paginated (§4.1 / §5.1 DOC.Explorer)",
    query: M22DocumentListQuerySchema,
    response: M22DocumentListResponseSchema,
  },
  "POST /api/v1/documents/:id/versions": {
    summary: "Upload a new version of an existing document",
    body: M22UploadVersionRequest,
  },
  "GET /api/v1/documents/:id/versions": {
    summary: "Version history (cursor-paginated)",
    query: M22VersionListQuerySchema,
    response: M22VersionListResponseSchema,
  },
  "GET /api/v1/documents/:id/versions/:versionId/content": {
    summary: "Mint a short-lived signed URL for the version content (BAA gate)",
    query: M22SignedUrlRequest,
    response: M22SignedUrlResponseSchema,
  },
  "GET /api/v1/documents/:id/versions/:versionId": {
    summary: "Read version metadata",
    response: M22VersionViewSchema,
  },
  "GET /api/v1/documents/:id": {
    summary:
      "Document metadata + current version metadata (§4.1 / §5.1 DOC.SignedUrlPreview header)",
    response: M22DocumentViewSchema,
  },
  "PATCH /api/v1/documents/:id": {
    summary: "Edit document metadata (legal-hold aware)",
    body: M22PatchDocumentRequest,
    // #91 — the route RETURNS the patched document and the contract declared no response schema, so
    // `client:gen` typed the body `never`: a caller could send the edit and had no typed way to read
    // back what the server made of it. The emitted contract did not look absent, it looked satisfied.
    response: M22DocumentViewSchema,
  },
  // F-060 — `document_tag` had two writers and no reader. The GET is new; the POST always returned
  // the created tag on the wire and declared no response schema, so `client:gen` typed it `never`
  // and the id the DELETE below takes was unreadable — the tag became undeletable on reload.
  "GET /api/v1/documents/:id/tags": {
    summary: "List a document's tags (§3.3, cursor-paginated)",
    query: M22TagListQuerySchema,
    response: M22TagListResponseSchema,
  },
  "POST /api/v1/documents/:id/tags": {
    summary: "Add a tag to a document",
    body: M22AddTagRequest,
    status: 201,
    response: M22TagViewSchema,
  },
  "POST /api/v1/documents/:id/links": {
    summary:
      "Attach an existing document to a patient and/or admission without creating a new version",
    body: M22LinkDocumentRequest,
    response: M22DocumentViewSchema,
  },
  "DELETE /api/v1/documents/:id/tags/:tagId": { summary: "Remove a tag from a document" },
  "POST /api/v1/documents/:id/export-phi-bundle": {
    summary: "§164.524 right-of-access bulk PHI export (step-up)",
    body: M22ExportPhiBundleRequest,
  },
  "POST /api/v1/intake/uploads": {
    summary: "Upload a new intake batch",
    body: M22IntakeUploadRequest,
    response: M22IntakeBatchViewSchema,
  },
  "GET /api/v1/intake/referral-batches": {
    summary:
      "Intake batches filed against one referral — the referral's Records tab (statuses + counts, no values)",
    query: M22ReferralIntakeBatchesQuerySchema,
    response: M22ReferralIntakeBatchListResponseSchema,
  },
  "GET /api/v1/intake/uploads/:id": {
    summary: "Read batch metadata + pipeline status",
    response: M22IntakeBatchViewSchema,
  },
  "GET /api/v1/intake/uploads/:id/classification": {
    summary: "Classifier output (cursor-paginated)",
    query: M22ClassificationQuerySchema,
    response: M22ClassificationListResponseSchema,
  },
  "POST /api/v1/intake/uploads/:id/classification/confirm": {
    summary: "Human-confirm classifier results",
    body: M22ConfirmClassificationRequest,
  },
  "GET /api/v1/intake/uploads/:id/jobs": {
    summary:
      "Extraction jobs for a batch — per-job pipeline status, cursor-paginated (§4.1 / §5.1 INTAKE.BatchDetail)",
    query: M22JobsListQuerySchema,
    response: M22IntakeJobListResponseSchema,
  },
  "GET /api/v1/intake/jobs/:id": {
    summary: "Read a job + its extraction candidates (cursor-paginated)",
    query: M22JobQuerySchema,
    response: M22JobDetailResponseSchema,
  },
  "POST /api/v1/intake/uploads/:id/review": {
    summary: "Open an extraction-review session (acquires lock)",
    body: M22OpenReviewRequest,
    response: M22OpenReviewResponseSchema,
  },
  "GET /api/v1/intake/reviews/:id": {
    summary: "Read review state (candidates + decisions, cursor-paginated)",
    query: M22ReviewQuerySchema,
    response: M22ReviewDetailResponseSchema,
  },
  "POST /api/v1/intake/reviews/:id/decisions": {
    summary: "Record a per-candidate decision (§4.7 ABAC)",
    body: M22RecordDecisionRequest,
  },
  "POST /api/v1/intake/reviews/:id/decisions::bulk-approve": {
    summary: "Bulk-approve low-risk candidates (high-risk -> 422)",
    body: M22BulkApproveRequest,
  },
  "POST /api/v1/intake/reviews/:id/discrepancies/:discrepancyId/resolve": {
    summary: "Resolve a discrepancy",
    body: M22ResolveDiscrepancyRequest,
  },
  "POST /api/v1/intake/reviews/:id/complete": {
    summary: "Attest + trigger the writeback dispatcher",
    body: M22CompleteReviewRequest,
    response: M22CompleteReviewResponseSchema,
  },
  "POST /api/v1/intake/reviews/:id/abandon": {
    summary: "Release the review lock (decisions preserved)",
    body: M22AbandonReviewRequest,
  },
  "POST /api/v1/intake/uploads/:id/discard": {
    summary: "Mark a batch non-actionable",
    body: M22DiscardBatchRequest,
  },
  "GET /api/v1/form-templates": {
    summary: "List form templates (cursor-paginated)",
    query: M22TemplateListQuerySchema,
    response: M22FormTemplateListResponseSchema,
  },
  "GET /api/v1/form-templates/:key": {
    summary: "Read a template + its active version",
    response: M22FormTemplateResponseSchema,
  },
  "GET /api/v1/form-templates/:key/versions/:versionId": {
    summary: "Read a specific template version",
    response: M22FormTemplateVersionResponseSchema,
  },
  "POST /api/v1/admin/form-templates/:key/versions": {
    summary: "Publish a new template version (platform-only, §4.7 ABAC)",
    body: M22PublishTemplateRequest,
  },
  "GET /api/v1/tenant-overlays": {
    summary: "List the org's published overlays",
    response: M22TenantOverlayListResponseSchema,
  },
  "PUT /api/v1/tenant-overlays/:templateKey": {
    summary: "Publish a tenant overlay (step-up + If-Match, §4.7 ABAC)",
    body: M22PublishOverlayRequest,
    headers: IF_MATCH_HEADER,
  },
  "GET /api/v1/admin/form-fills/:id": {
    summary: "Inspect a form-fill render record (platform-only debug)",
    response: M22FormFillResponseSchema,
  },
  "POST /api/v1/admin/form-fills/:id/retry": {
    summary: "Manually retry a failed render (platform-only, step-up)",
    body: M22RetryRenderRequest,
  },
});

// ── M22 DocLens extraction routes (extraction/extraction-routes.ts — a second route file). Behind the
// DocLens flag (OFF → 503), so the agent sweep missed them; both mutate and carry a real parsed body.
import {
  CommitReviewRequest as M22CommitReviewRequest,
  RunBatchRequest as M22RunBatchRequest,
} from "../../apps/backend/src/modules/22-documents/extraction/extraction-routes";
import { PendingAddressResponseSchema as M22PendingAddressResponseSchema } from "../../apps/backend/src/modules/22-documents/extraction/pending-address-routes";
import {
  PatientIntakeSummariesResponseSchema as M22PatientIntakeSummariesResponseSchema,
  ProspectSummaryResponseSchema as M22ProspectSummaryResponseSchema,
} from "../../apps/backend/src/modules/22-documents/extraction/prospect-summary-routes";
import {
  IdentityReviewRequest as M22IdentityReviewRequest,
  IdentityReviewResponseSchema as M22IdentityReviewResponseSchema,
  PlatformSupportQuery as M22PlatformSupportQuery,
  RelinkRequest as M22RelinkRequest,
  RelinkResponseSchema as M22RelinkResponseSchema,
  ReviewQueueQuerySchema as M22ReviewQueueQuerySchema,
  ReviewQueueResponseSchema as M22ReviewQueueResponseSchema,
  ReviewWorkspaceResponseSchema as M22ReviewWorkspaceResponseSchema,
  SudReviewRequest as M22SudReviewRequest,
  SudReviewResponseSchema as M22SudReviewResponseSchema,
} from "../../apps/backend/src/modules/22-documents/extraction/review-workspace-routes";

// F-237 — the DocLens review screen's server half.
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/intake/uploads": {
    summary:
      "WardenLens: the intake work queue (pipeline status, SUD state, candidate counts; no values)",
    query: M22ReviewQueueQuerySchema,
    response: M22ReviewQueueResponseSchema,
  },
  "GET /api/v1/intake/uploads/:id/workspace": {
    summary:
      "WardenLens: one batch for side-by-side review (decrypted values, boxes, stage-5 and SUD state)",
    response: M22ReviewWorkspaceResponseSchema,
  },
  "GET /api/v1/intake/uploads/:id/pages/:page/image": {
    summary: "WardenLens: one source page as PNG (the review overlay's coordinate space x2)",
  },
  "GET /api/v1/platform/organizations/:organizationId/intake/uploads/:id/workspace": {
    summary:
      "WardenLens platform support: read one tenant batch through an active tenant-consented support session",
    query: M22PlatformSupportQuery,
    response: M22ReviewWorkspaceResponseSchema,
  },
  "GET /api/v1/platform/organizations/:organizationId/intake/uploads/:id/pages/:page/image": {
    summary:
      "WardenLens platform support: read one tenant source page through an active tenant-consented support session",
    query: M22PlatformSupportQuery,
  },
  "POST /api/v1/intake/uploads/:id/sud-review": {
    summary:
      "WardenLens: confirm or reject a SUD detection (§7.4 W4; RN-or-above; Idempotency-Key)",
    body: M22SudReviewRequest,
    response: M22SudReviewResponseSchema,
  },
  // F-238 — a prospect's records: the per-document identity check and relinking a misfiled fax.
  "POST /api/v1/intake/uploads/:id/identity-review": {
    summary:
      "WardenLens: answer a document's identity check — same patient, or another patient's (its fields are never committed); Idempotency-Key",
    body: M22IdentityReviewRequest,
    response: M22IdentityReviewResponseSchema,
  },
  "POST /api/v1/intake/uploads/:id/relink": {
    summary:
      "WardenLens: move a misfiled document to another patient and/or referral before its review completes (history kept; a Part 2 privacy flag moves with it; Idempotency-Key)",
    body: M22RelinkRequest,
    response: M22RelinkResponseSchema,
  },
  "GET /api/v1/intake/uploads/:id/summary": {
    summary:
      "WardenLens: the prospect summary of a completed review — reviewer-approved values with document/page citations and a copyable plain-text rendering (deterministic; 409 until complete)",
    response: M22ProspectSummaryResponseSchema,
  },
  "GET /api/v1/patients/:patientId/intake-summaries": {
    summary:
      "WardenLens: every completed intake review's prospect summary for this patient's chart, newest first (patient.read + caseload)",
    response: M22PatientIntakeSummariesResponseSchema,
  },
  "GET /api/v1/patients/:patientId/intake-pending-address": {
    summary:
      "WardenLens: open intake batches for this patient holding an extracted residence address not yet on the chart (undecided, or approved in a review not completed) — counts and batch ids only, never a value; newest first, at most 3 (patient.read + caseload + intake.read)",
    response: M22PendingAddressResponseSchema,
  },
});
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/intake/uploads/:id/extraction/run": {
    summary: "WardenLens: run the extraction pipeline over a batch (flag-gated, 503 when OFF)",
    body: M22RunBatchRequest,
  },
  "POST /api/v1/intake/jobs/:id/extraction/commit": {
    summary: "WardenLens: commit a reviewed extraction job's field decisions (flag-gated)",
    body: M22CommitReviewRequest,
  },
});

import {
  CancelRecordsRequestRequest as M22CancelRecordsRequestRequest,
  CreateRecordsRequestRequest as M22CreateRecordsRequestRequest,
  ExtendRecordsRequestRequest as M22ExtendRecordsRequestRequest,
  MarkRecordsRequestRequest as M22MarkRecordsRequestRequest,
  RecordsRequestListResponseSchema as M22RecordsRequestListResponseSchema,
  RecordsRequestViewSchema as M22RecordsRequestViewSchema,
  SendRecordsRequestFaxRequest as M22SendRecordsRequestFaxRequest,
  SendRecordsRequestFaxResponseSchema as M22SendRecordsRequestFaxResponseSchema,
} from "../../apps/backend/src/modules/22-documents/records-request/records-request-typebox";

// F-238 step 4 — requesting a prospect's older records (cover sheet + code the intake job recognises).
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/referrals/:id/records-requests": {
    summary:
      "Request a referral's older records from a PCP / hospital — creates the request and its cover-sheet code (RR-…)",
    body: M22CreateRecordsRequestRequest,
    response: M22RecordsRequestViewSchema,
    status: 201,
  },
  "GET /api/v1/referrals/:id/records-requests": {
    summary: "The referral's records requests, newest first (status, code, recipient, due date)",
    response: M22RecordsRequestListResponseSchema,
  },
  "POST /api/v1/referrals/:id/records-requests/:requestId/cancel": {
    summary: "Cancel an open records request (its code then files nothing)",
    body: M22CancelRecordsRequestRequest,
    response: M22RecordsRequestViewSchema,
  },
  "POST /api/v1/referrals/:id/records-requests/:requestId/status": {
    summary: "Mark a records request received or partially received",
    body: M22MarkRecordsRequestRequest,
    response: M22RecordsRequestViewSchema,
  },
  "POST /api/v1/referrals/:id/records-requests/:requestId/extend": {
    summary:
      "Extend a records request's expiry (an expired request re-opens as requested; same code and cover sheet)",
    body: M22ExtendRecordsRequestRequest,
    response: M22RecordsRequestViewSchema,
  },
  "GET /api/v1/referrals/:id/records-requests/:requestId/cover-sheet": {
    summary:
      "Cover sheet + request letter as a PDF (application/pdf, inline) carrying the request code large for OCR, the prospect's name + DOB (letter only) and what is requested",
  },
  "POST /api/v1/referrals/:id/records-requests/:requestId/send-fax": {
    summary:
      "Fax the cover sheet + letter through the outbound-fax port (idempotent per request; 409 for another number; 503 when no provider is configured)",
    body: M22SendRecordsRequestFaxRequest,
    response: M22SendRecordsRequestFaxResponseSchema,
  },
});

// ═══ WAVE 2: remaining green-module enrichment ═══
Object.assign(ROUTE_ENRICHMENTS, {
  // M2 identity routes (routes/identity-routes.ts — §7.1–7.7). Bodies read manually via
  // readString/readStringArray; DTOs mirror the routes' real shapes (MembershipView/OrgBinding pinned).
  "GET /api/v1/auth/memberships": {
    summary: "List the caller's memberships (pre-org-bind, §7.2)",
    response: M2MembershipListResponseSchema,
  },
  "GET /api/v1/auth/context": {
    summary: "App-shell identity/role/permission projection (FB-T15)",
    response: M2AuthContextResponseSchema,
  },
  "GET /api/v1/auth/csrf": {
    summary: "Bootstrap the authenticated cookie client's ChartWarden double-submit CSRF nonce",
    response: M2CsrfBootstrapResponseSchema,
  },
  "GET /api/v1/auth/credential-status": {
    summary: "Read the authenticated identity's authoritative password-rotation state",
    response: M2CredentialStatusResponseSchema,
  },
  "POST /api/v1/auth/password/complete-required-change": {
    summary: "Replace a temporary password, revoke all sessions, and require a fresh sign-in",
    body: M2RequiredPasswordChangeRequestSchema,
    response: M2RequiredPasswordChangeResponseSchema,
  },
  "POST /api/v1/auth/select-organization": {
    summary: "Bind the pre-org session to exactly one org (one-time, §7.2)",
    body: M2SelectOrganizationRequestSchema,
    response: M2OrgBindingResponseSchema,
  },
  "POST /api/v1/auth/unlock": {
    summary:
      "Unlock the idle screen lock by re-entering the password; keeps the same session (#589)",
    body: M2ScreenUnlockRequestSchema,
    response: M2ScreenUnlockResponseSchema,
  },
  "POST /api/v1/platform/organizations/:organizationId/status": {
    summary: "Activate/suspend/close an organization (platform-ops, §11 D19)",
    body: M2OrganizationTransitionRequestSchema,
    response: M2OrganizationTransitionResponseSchema,
  },
  "POST /api/v1/orgs/:id/invitations": {
    summary: "Invite a user to an org (member.invite, §7.1)",
    body: M2OrgInvitationCreateRequestSchema,
    response: M2InvitationCreatedResponseSchema,
  },
  "POST /api/v1/orgs/:orgId/users": {
    summary: "Provision a username-capable staff identity, membership, and authorized roles",
    body: M2UserProvisionRequestSchema,
    response: M2UserProvisionedResponseSchema,
  },
  "POST /api/v1/orgs/:orgId/users/:userId/password-reset": {
    summary:
      "Replace a single-tenant user's password with a temporary credential and revoke sessions",
    body: M2AdminPasswordResetRequestSchema,
    response: M2AdminPasswordResetResponseSchema,
  },
  "POST /api/v1/platform/users/:userId/password-reset": {
    summary: "Platform-authorized global password reset, including shared multi-tenant identities",
    body: M2AdminPasswordResetRequestSchema,
    response: M2AdminPasswordResetResponseSchema,
  },
  "POST /api/v1/invitations/accept": {
    summary: "Consume an invite token → membership (§7.1)",
    body: M2InvitationAcceptRequestSchema,
    response: M2InvitationAcceptedResponseSchema,
  },
  "DELETE /api/v1/orgs/:id/invitations/:invId": {
    summary: "Rescind a pending invite (member.invite)",
    response: M2InvitationRescindedResponseSchema,
  },
  "GET /api/v1/orgs/:id/invitations": {
    summary: "List an org's invitation roster — pending/accepted/revoked (member.invite, TASK-030)",
    response: M2InvitationListResponseSchema,
  },
  "POST /api/v1/orgs/:id/invitations/:invId/resend": {
    summary: "Re-mint a pending invite's token + expiry, invalidating the prior link (TASK-030)",
    response: M2InvitationResendResponseSchema,
  },
  "GET /api/v1/invitations/:token": {
    summary: "Pre-auth preview of a still-pending token's target email/org (TASK-030, §7.1)",
    response: M2InvitationPeekResponseSchema,
  },
  "GET /api/v1/orgs/:id/members": {
    summary: "List an org's memberships + pending-invites KPI (member.manage, §7.5)",
    query: M2MembersListQuerySchema,
    response: M2MembersListResponseSchema,
  },
  "PATCH /api/v1/orgs/:id/members/:mId": {
    summary: "Suspend/reinstate and/or re-scope a membership (member.manage, §7.5)",
    body: M2MemberPatchRequestSchema,
    response: M2MembershipViewSchema,
  },
  "DELETE /api/v1/orgs/:id/members/:mId": {
    summary: "Revoke a membership + reap its sessions (member.manage, §7.5)",
    response: M2MemberRevokedResponseSchema,
  },
  // M2 Identity §3.7 (GAP-043) — the per-membership NAMED APPROVAL AUTHORITY register. The designation
  // M27's §4.7 `cost_report_approver_for_provider` predicate reads; these three routes are the only way
  // a row ever enters `membership_elevated_approval`.
  "GET /api/v1/orgs/:id/members/:mId/elevated-approvals": {
    summary:
      "List a membership's approval-authority designations, live and revoked (member.manage, §3.7)",
    response: Type.Object({ grants: Type.Array(M2ElevatedApprovalGrantSchema) }),
  },
  "POST /api/v1/orgs/:id/members/:mId/elevated-approvals": {
    summary: "Designate a membership as holding a named approval authority (member.manage, §3.7)",
    body: M2ElevatedApprovalGrantRequestSchema,
    response: M2ElevatedApprovalGrantSchema,
  },
  "DELETE /api/v1/orgs/:id/members/:mId/elevated-approvals/:kind": {
    summary:
      "Revoke a membership's named approval authority; the row is retained as history (member.manage, §3.7)",
    body: M2ElevatedApprovalRevokeRequestSchema,
    response: M2ElevatedApprovalGrantSchema,
  },
  "POST /api/v1/users/:id/deactivate": {
    summary: "Full offboard: disable credentials + reap all sessions (user.deactivate, §7.5)",
    body: M2UserDeactivateRequestSchema,
    response: M2UserDeactivatedResponseSchema,
  },
  "POST /api/v1/platform/users/:id/deactivate": {
    summary:
      "Deactivate a user platform-wide, regardless of org (platform_ops/admin/owner + step-up, §4.7)",
    body: M2PlatformUserDeactivateRequestSchema,
    response: M2PlatformUserDeactivatedResponseSchema,
  },
  "POST /api/v1/collaborators/invite": {
    summary: "Mint a per-patient magic-link (caseload_membership ABAC, §7.6)",
    body: M2CollaboratorInviteRequestSchema,
    response: M2CollaboratorInviteResponseSchema,
  },
  // GAP-115 (M2 §4.1) — the org-admin surface.
  "GET /api/v1/me/session": {
    summary:
      "The caller's session metadata incl. last step-up and its freshness against the platform floor (D8)",
    response: M2MeSessionResponseSchema,
  },
  "GET /api/v1/orgs": {
    summary:
      "Organizations: the caller's own org (org admin) or every org, searchable (platform operator)",
    response: M2OrganizationListResponseSchema,
  },
  "POST /api/v1/orgs": {
    summary: "Create an organization spine row (platform operator only)",
    body: M2OrganizationCreateRequestSchema,
    response: M2OrganizationViewSchema,
  },
  "GET /api/v1/orgs/:id": {
    summary: "One organization (own org, or any for a platform operator)",
    response: M2OrganizationViewSchema,
  },
  "PATCH /api/v1/orgs/:id": {
    summary: "Edit an organization's display name (own org) / legal name (platform operator)",
    body: M2OrganizationPatchRequestSchema,
    response: M2OrganizationViewSchema,
  },
  "GET /api/v1/provider-entities/:id": {
    summary: "One provider entity of the caller's org (the tax id is never returned)",
    response: M2ProviderEntityDetailSchema,
  },
  "POST /api/v1/provider-entities": {
    summary:
      "Create a provider entity (CCN, NPI check digit, EIN enveloped by the cipher; 503 TAX_ID_CIPHER_UNBOUND until the KMS cipher is bound)",
    body: M2ProviderEntityCreateRequestSchema,
    response: M2ProviderEntityDetailSchema,
  },
  "PATCH /api/v1/provider-entities/:id": {
    summary:
      "Edit names / iQIES id / lifecycle status; the CMS identity (CCN, NPI, tax id, fiscal year end) is immutable here",
    body: M2ProviderEntityPatchRequestSchema,
    response: M2ProviderEntityDetailSchema,
  },
  "GET /api/v1/locations/:id": {
    summary: "One service location of the caller's org",
    response: M2LocationDetailSchema,
  },
  "POST /api/v1/locations": {
    summary: "Create a service location under one of the caller's provider entities",
    body: M2LocationCreateRequestSchema,
    response: M2LocationDetailSchema,
  },
  "PATCH /api/v1/locations/:id": {
    summary: "Edit a location's address / contact / timezone / lifecycle status",
    body: M2LocationPatchRequestSchema,
    response: M2LocationDetailSchema,
  },
  "GET /api/v1/orgs/:id/step-up-overrides": {
    summary: "The tenant's per-operation step-up overrides (tighten-only)",
    response: M2StepUpOverrideListResponseSchema,
  },
  "POST /api/v1/orgs/:id/step-up-overrides": {
    summary:
      "Set / replace one operation's step-up override — may only TIGHTEN the platform floor; needs a fresh step-up (W-M2-10)",
    body: M2StepUpOverrideRequestSchema,
    response: M2StepUpOverrideSchema,
  },
  "DELETE /api/v1/orgs/:id/step-up-overrides/:operationKey": {
    summary: "Remove an override (the platform floor applies again); needs a fresh step-up",
    response: M2StepUpOverrideRemovedResponseSchema,
  },
  "POST /api/v1/funeral/invite": {
    summary:
      "Mint a per-deceased funeral-home magic link, 72h, one-time (caseload ABAC; 409 unless the patient is deceased)",
    body: M2FuneralInviteRequestSchema,
    response: M2FuneralInviteResponseSchema,
  },
  "GET /api/v1/public/tenant": {
    summary:
      "Unauthenticated: the organization this tenant host serves ({ status, displayName? } - the name only for an active or created organization); 404 TENANT_HOST_UNKNOWN off a tenant host (ADR-0049 Phase 4)",
    response: M2PublicTenantResponseSchema,
  },
  "POST /api/v1/public/find-my-organization": {
    summary:
      'Unauthenticated: always 202 { status: "sent" } for a well-formed email; mails the person the sign-in address of each active organization they belong to (one email, only if any). Per-IP and per-email budgets; nothing about membership is returned (ADR-0049 Phase 4)',
    body: M2FindMyOrganizationRequestSchema,
    response: M2FindMyOrganizationResponseSchema,
    status: 202,
  },
  "POST /api/v1/auditors/redeem": {
    summary:
      "Redeem an emailed auditor link into a single-use, ENROLMENT-stage auditor session that reaches only the enrolment routes until the BAA terms are accepted and a second factor is proven (§2.2.4, §7.7)",
    body: M2AuditorRedeemRequestSchema,
    response: M2AuditorRedeemResponseSchema,
  },
  "GET /api/v1/auditors/enrolment/state": {
    summary:
      "Where the auditor is in the enrolment ceremony: the terms to read, BAA acceptance, second-factor status and lockout (§7.7)",
    response: M2AuditorEnrolmentStateSchema,
  },
  "POST /api/v1/auditors/enrolment/baa": {
    summary:
      "Accept the versioned BAA / engagement terms (version + sha-256 of the exact text; stale terms refused; idempotent) — upgrades the session once a second factor is also proven (§7.7)",
    body: M2AuditorAcceptTermsRequestSchema,
    response: M2AuditorEnrolmentStateSchema,
  },
  "POST /api/v1/auditors/enrolment/totp/begin": {
    summary:
      "First engagement only: start authenticator (TOTP) setup — a fresh unconfirmed secret as an otpauth URI and a manual-entry key (409 when a factor is already enrolled) (§7.7)",
    response: M2AuditorBeginTotpResponseSchema,
  },
  "POST /api/v1/auditors/enrolment/totp/confirm": {
    summary:
      "First engagement only: confirm the first authenticator code — the factor becomes real and ten single-use recovery codes are returned ONCE (stored hashed); wrong codes count toward a lockout (§7.7)",
    body: M2AuditorConfirmTotpRequestSchema,
    response: M2AuditorConfirmTotpResponseSchema,
  },
  "POST /api/v1/auditors/enrolment/verify": {
    summary:
      "Later engagements: present the enrolled factor — a TOTP code (a spent step cannot be replayed) or a single-use recovery code; five wrong codes lock the factor for 15 minutes (429) (§7.7)",
    body: M2AuditorVerifyFactorRequestSchema,
    response: M2AuditorEnrolmentStateSchema,
  },
  "GET /api/v1/funeral/case": {
    summary:
      "A redeemed funeral-home session reads the ONE decedent's minimum facts (legal name, date of death); session-pinned, audited",
    response: M2FuneralCaseResponseSchema,
  },
  "POST /api/v1/collaborators/consume": {
    summary:
      "Redeem a single-use link → scoped external-collaborator / funeral-home session (sets the session cookie; replay and expiry refused)",
    body: M2CollaboratorConsumeRequestSchema,
    response: M2CollaboratorConsumeResponseSchema,
  },
  // M2 step-up routes (routes/session-step-up.ts — §4.4; only WebAuthn/TOTP qualify, SMS 400).
  "POST /api/v1/sessions/step-up/initiate": {
    summary: "Start an MFA step-up challenge (WebAuthn or TOTP, §4.4)",
    body: M2StepUpInitiateRequestSchema,
    response: M2StepUpInitiateResponseSchema,
  },
  "POST /api/v1/sessions/step-up": {
    summary: "Verify a step-up challenge; paired-write freshness on success (§4.4.1, D8)",
    body: M2StepUpVerifyRequestSchema,
    response: M2StepUpVerifyResponseSchema,
  },
});

// ── M3 Authorization (17 routes — role catalog + assignment, break-glass, auditor engagements) ──────
// Full request + response contracts. Bodies reuse the boundary schemas; responses mirror the
// ../authz-ports views (RoleView / MembershipRoleView / BreakGlassView / EngagementView /
// EngagementSummary) + the @chartwarden/auth permission mirror, each pinned by a `Conforms` alias.
Object.assign(ROUTE_ENRICHMENTS, {
  // §6 role catalog + assignment
  "GET /api/v1/permissions": {
    summary: "The permission catalog (mirror rows, §6)",
    response: M3PermissionsResponseSchema,
  },
  "GET /api/v1/roles": {
    summary: "List role catalog for the org (templates + customized, §6)",
    response: M3RoleListResponseSchema,
  },
  "POST /api/v1/roles": {
    summary: "Clone/extend a platform template into an org-owned custom role (§7.6)",
    body: M3CreateRoleBody,
    response: M3RoleResponseSchema,
  },
  "PATCH /api/v1/roles/:id": {
    summary: "Rename / enable / edit a role's permission set (§7.6)",
    body: M3UpdateRoleBody,
    response: M3RoleResponseSchema,
  },
  "DELETE /api/v1/roles/:id": {
    summary: "Delete a custom role (system_locked → 409, §3.4.1)",
    response: M3RoleDeletedResponseSchema,
  },
  "GET /api/v1/memberships/:id/roles": {
    summary: "List a membership's role grants (§6)",
    response: M3MembershipRoleListResponseSchema,
  },
  "POST /api/v1/memberships/:id/roles": {
    summary: "Grant a role onto a membership (§6 anti-escalation applies)",
    body: M3AssignRoleBody,
    response: M3MembershipRoleResponseSchema,
    status: 201,
  },
  "DELETE /api/v1/memberships/:id/roles/:rid": {
    summary: "Revoke a role grant from a membership (§6)",
    response: M3RoleGrantRevokedResponseSchema,
  },
  "GET /api/v1/me/permissions": {
    summary: "The caller's effective permission keys (drives UI gating, §4.3)",
    response: M3MePermissionsResponseSchema,
  },

  // §7.4 break-glass emergency access
  "POST /api/v1/breakglass": {
    summary: "Invoke break-glass emergency access (§7.4; reason ≥10 chars)",
    body: M3InvokeBreakGlassBody,
    response: M3BreakGlassInvokedResponseSchema,
  },
  "POST /api/v1/breakglass/:id/cosign": {
    summary: "Co-sign a break-glass event → active (§7.4)",
    response: M3BreakGlassStatusResponseSchema,
  },
  "POST /api/v1/breakglass/:id/revoke": {
    summary: "Revoke an open break-glass event (§7.4)",
    response: M3BreakGlassStatusResponseSchema,
  },
  "GET /api/v1/breakglass": {
    summary: "List break-glass events for the org (§7.4)",
    response: M3BreakGlassListResponseSchema,
  },
  "GET /api/v1/breakglass/policy": {
    summary: "The tenant's break-glass policy: co-sign required, per-user daily cap (CW-AC-03)",
    response: M3BreakGlassPolicyResponseSchema,
  },
  "PUT /api/v1/breakglass/policy": {
    summary:
      "Change the tenant's break-glass policy (breakglass_policy.manage + fresh step-up; audited with old and new)",
    body: M3PutBreakGlassPolicyBody,
    response: M3BreakGlassPolicyResponseSchema,
  },

  // §7.5 auditor engagements
  "POST /api/v1/engagements": {
    summary: "Open an auditor engagement over a defined slice + window (§7.5)",
    body: M3CreateEngagementBody,
    response: M3EngagementResponseSchema,
  },
  "PATCH /api/v1/engagements/:id": {
    summary: "Shorten an engagement window or cancel it (§7.5)",
    body: M3UpdateEngagementBody,
    response: M3EngagementResponseSchema,
  },
  "POST /api/v1/engagements/:id/auditors": {
    summary: "Enroll an auditor — M2 mints the magic link out-of-band (D4)",
    body: M3EnrollAuditorBody,
    response: M3AuditorEnrolledResponseSchema,
  },
  "GET /api/v1/engagements/:id/summary": {
    summary: "Post-engagement report — auditors enrolled + resources touched (§5.2)",
    response: M3EngagementSummaryResponseSchema,
  },
});

// M04 Audit & Compliance Log — full route enrichment (4 GET reads over the append-only
// audit_event log). Response DTOs are pinned to the @chartwarden/audit AuditQuery port via Conforms in
// audit-typebox.ts. No mutating routes → no request bodies.
Object.assign(ROUTE_ENRICHMENTS, {
  // §4.2 — Compliance / survey / incident event search (cursor-paginated).
  "GET /api/v1/audit/events": {
    summary: "Search audit events (cursor-paginated, §4.2/§4.3)",
    query: M4EAuditEventsQuerySchema,
    response: M4EAuditEventsResponseSchema,
  },
  // §4.2 — single-event detail (the before/after diff). Path param only, no query.
  "GET /api/v1/audit/events/:id": {
    summary: "Fetch one audit event by id — the before/after diff (§4.2)",
    response: M4EAuditEventSchema,
  },
  // §10.2 — "who touched this chart": per-patient internal access history.
  "GET /api/v1/audit/patients/:patientId/access": {
    summary: "Per-patient internal access history — who touched this chart (§10.2)",
    query: M4EPatientAccessQuerySchema,
    response: M4EPatientAccessResponseSchema,
  },
  // §7.1 / §164.528 / 42 CFR §2.13 — patient accounting of disclosures (scope-gated).
  "GET /api/v1/audit/patients/:patientId/accounting": {
    summary: "Patient accounting of disclosures — §164.528 / 42 CFR §2.13, scope-gated (§7.1)",
    query: M4EAccountingQuerySchema,
    response: M4EAccountingResponseSchema,
  },

  // GAP-003 — legal holds (§4.2, §10.6, M04-F03).
  "GET /api/v1/legal-holds": {
    summary: "List legal holds (cursor-paginated, §4.2)",
    query: M4ELegalHoldListQuerySchema,
    response: M4ELegalHoldListResponseSchema,
  },
  "POST /api/v1/legal-holds": {
    summary:
      "Apply a legal hold (§10.6) — fresh step-up required (403 STEP_UP_REQUIRED); 422 EMPTY_CRITERIA if no selector given (patientIds, dateRange, resourceKinds, channelIds or userIds)",
    body: M4ECreateLegalHoldBodySchema,
    response: M4ECreateLegalHoldResponseSchema,
  },
  "POST /api/v1/legal-holds/:id/release": {
    summary: "Release a legal hold (§10.6) — fresh step-up required (403 STEP_UP_REQUIRED)",
    body: M4EReleaseLegalHoldBodySchema,
    response: M4EReleaseLegalHoldResponseSchema,
  },

  // GAP-003 — destruction certificates (§4.2, §6, §10.5).
  "GET /api/v1/destruction-certificates": {
    summary: "List destruction certificates (cursor-paginated, §4.2)",
    query: M4EDestructionCertificateListQuerySchema,
    response: M4EDestructionCertificateListResponseSchema,
  },
  "POST /api/v1/destruction-certificates/:id/approve": {
    summary:
      "Approve a pending destruction certificate (step-up required, §6) — 409 HELD_RECORDS_PRESENT",
    response: M4EApproveDestructionCertificateResponseSchema,
  },
  "POST /api/v1/destruction-certificates/:id/hold": {
    summary: "Defer a destruction certificate (litigation hold, §6)",
    body: M4EHoldDestructionCertificateBodySchema,
    response: M4EHoldDestructionCertificateResponseSchema,
  },

  // GAP-003 — compliance exports (§4.2, §4.3, M04-F04 / SEC-052).
  "POST /api/v1/audit/exports": {
    summary: "Request a watermarked compliance export (step-up required, M04-F04 / SEC-052)",
    body: M4ECreateAuditExportBodySchema,
    response: M4ECreateAuditExportResponseSchema,
  },
  "GET /api/v1/audit/exports/:id": {
    summary: "Fetch an export's status; `downloadUrl` present only once `status` is 'ready'",
    response: M4EAuditExportResponseSchema,
  },

  // GAP-003 — tamper-evidence report (§4.2, §10.4).
  "GET /api/v1/audit/integrity/report": {
    summary:
      "Append-only GRANT verification report (§10.4); backup-sampling/seal-chain omitted until wired",
    response: M4EIntegrityReportResponseSchema,
  },
});

// M05 Patient & Demographics — full route enrichment. Covers ALL 14 routes across
// apps/backend/src/modules/05-patient/routes/patient-routes.ts so the module's unenriched-route deficit
// drops to 0. This Object.assign runs AFTER the existing M5 block in enrichments.ts, so it SUPERSEDES it:
// the previously-bare write routes gain response DTOs, and `POST /api/v1/amendments/:id/accept` — the one
// route with NO entry — is now enriched. Response DTOs are pinned to the service read/return views by the
// `Conforms` aliases in patient-typebox.ts.
Object.assign(ROUTE_ENRICHMENTS, {
  // --- reads (§3.3–§3.5, §4.2) ---------------------------------------------------------------------
  "GET /api/v1/patients": {
    summary: "Patient census / list (cursor-paginated, §4.2)",
    query: M5EPatientListQuerySchema,
    response: M5EPatientListResponseSchema,
  },
  "GET /api/v1/patients/messaging-search": {
    summary: "Search authorized patients for the secure-messaging picker",
    query: M5EMessagingPatientSearchQuerySchema,
    response: M5EMessagingPatientSearchResponseSchema,
  },
  "GET /api/v1/patients/census-metrics": {
    summary: "Census KPI metrics — active count + per-status breakdown (§4.2)",
    response: M5ECensusMetricsResponseSchema,
  },
  "GET /api/v1/patients/:id": {
    summary: "Fetch a patient by id (merge-redirect aware, §4.8)",
    response: M5EPatientSummarySchema,
  },
  "GET /api/v1/patients/:id/demographics": {
    summary: "Patient demographics tab — name parts + SOGI/race/ethnicity codes + language (§3.3)",
    response: M5EPatientDemographicsSchema,
  },
  "GET /api/v1/patients/:id/identifiers": {
    summary: "Patient identifiers — ssn/state_id masked to last4 (§3.3/§2.2)",
    response: M5EPatientIdentifiersResponseSchema,
  },
  "GET /api/v1/patients/:id/addresses": {
    summary: "Patient address history — D5 append-only; current + closed rows (§3.3)",
    response: M5EPatientAddressesResponseSchema,
  },
  "GET /api/v1/patients/:id/payers": {
    summary: "Patient coverage / payers — ranked coverages; payer name resolved via M40 (§3.4)",
    response: M5EPatientPayersResponseSchema,
  },
  "GET /api/v1/patients/:id/allergies": {
    summary:
      "Patient allergy list (F-238) — every status; an UNVERIFIED (e.g. WardenLens referral) allergy is returned, labelled, never hidden",
    response: M5EPatientAllergyListResponseSchema,
  },
  "POST /api/v1/patients/:id/allergies/:allergyId/verify": {
    summary: "Verify an unverified allergy (clinician; optional confirmed reaction / severity)",
    body: M5EVerifyAllergyBodySchema,
    response: M5EPatientAllergyViewSchema,
  },
  "POST /api/v1/patients/:id/allergies/:allergyId/entered-in-error": {
    summary:
      "Mark an allergy entered-in-error (reason required; the row is kept for the survey trail)",
    body: M5EEnteredInErrorAllergyBodySchema,
    response: M5EPatientAllergyViewSchema,
  },
  "GET /api/v1/patients/:id/code-status": {
    summary:
      "Patient code status (ADR-0104) — current (newest entry not entered-in-error; null = not recorded, never Full Code) + append-only history",
    response: M5ECodeStatusListResponseSchema,
  },
  "POST /api/v1/patients/:id/code-status": {
    summary:
      "Record the patient's code status (patient.edit_code_status; reason required; optional source directive document validated through M22)",
    body: M5ESetCodeStatusBodySchema,
    response: M5ECodeStatusViewSchema,
  },
  "POST /api/v1/patients/:id/code-status/:entryId/entered-in-error": {
    summary:
      "Mark a code-status entry entered-in-error (reason required; the row is kept for the survey trail)",
    body: M5EEnteredInErrorCodeStatusBodySchema,
    response: M5ECodeStatusViewSchema,
  },
  "POST /api/v1/patients/:id/wristbands": {
    summary:
      "Print / reprint the patient wristband (GAP-020; patient.wristband.issue) - returns the RAW payload ONCE (Cache-Control: no-store; not Idempotency-Key captured); a stale expectedCurrentGeneration is a 409",
    body: M5IssueWristbandBodySchema,
    response: M5IssuedWristbandSchema,
  },
  "GET /api/v1/patients/:id/wristband": {
    summary:
      "Wristband status for the chart badge (GAP-020) - whether an active band exists; never a token or digest",
    response: M5WristbandStatusSchema,
  },
  "POST /api/v1/patients/:id/wristbands/:generation/void": {
    summary:
      "Void a wristband generation (GAP-020; patient.wristband.void + step-up) - identity error or compromise; a voided band never verifies",
    body: M5VoidWristbandBodySchema,
  },
  "GET /api/v1/patients/:id/assignments": {
    summary:
      "Patient care-team assignments — open first, then ended (§4.3; patient.read + caseload_or_scope)",
    response: M5EPatientAssignmentListResponseSchema,
  },
  "POST /api/v1/patients/:id/assignments": {
    summary:
      "Assign a clinician to a patient (§4.3; patient.assign) — 409 PRIMARY_RN_ALREADY_ASSIGNED / ASSIGNMENT_ALREADY_OPEN; emits m5.patient.assignment_created",
    body: M5EAssignClinicianBodySchema,
    response: M5EPatientAssignmentViewSchema,
  },
  "POST /api/v1/patients/:id/assignments/:assignmentId/end": {
    summary:
      "End an open assignment — sets unassignedAt (default today); 409 when already ended; emits m5.patient.assignment_ended (§4.3; patient.assign)",
    body: M5EEndAssignmentBodySchema,
    response: M5EPatientAssignmentViewSchema,
  },
  "GET /api/v1/orgs/:id/care-team-staff": {
    summary:
      "Staff lookup for the care-team assign dialog — id, display name and role labels only, no email/phone (patient.assign or idg.read; bound org only; q = name substring, limit 1-200, default 25)",
    query: M5ECareTeamStaffQuerySchema,
    response: M5ECareTeamStaffListResponseSchema,
  },
  "PATCH /api/v1/patients/:id": {
    summary:
      "Patch patient demographics — MRN/status/SSN are not patchable; emits m5.patient.updated (§4.3; patient.edit + caseload_or_scope)",
    body: M5EWPatchPatientBodySchema,
  },
  "POST /api/v1/patients/:id/status": {
    summary:
      "Transition patient status along the §2.4.1 machine (active/on_hold/discharged) — 409 INVALID_STATUS_TRANSITION; emits m5.patient.status_changed (patient.transition_status)",
    body: M5EWStatusBodySchema,
  },
  "POST /api/v1/patients/:id/deceased": {
    summary:
      "Record a death (§7.8 cascade) — step-up required; emits m5.patient.status_changed + m5.patient.deceased (patient.record_death)",
    body: M5EWDeceasedBodySchema,
  },
  "POST /api/v1/patients/:id/identifiers": {
    summary:
      "Add an identifier; MRN immutable (409). ssn/state_id are envelope-encrypted (phi.write_ssn + step-up; 503 IDENTIFIER_CIPHER_UNBOUND when no tenant key is bound) and the response carries only the last 4 (patient.edit_identifiers)",
    body: M5EWIdentifierBodySchema,
  },
  "POST /api/v1/patients/:id/identifiers/:identifierId/reveal": {
    summary:
      "Reveal one stored ssn/state_id (phi.read_ssn + step-up + chart scope); the access audit patient_identifier.reveal is written in the same transaction; Cache-Control: no-store",
  },
  "GET /api/v1/patients/:id/caregivers": {
    summary: "Patient caregivers incl. legal-representative flags (§4.3; patient.read)",
  },
  "POST /api/v1/patients/:id/caregivers": {
    summary:
      "Add a caregiver — single open primary (409), LR needs authority + proof doc (422) (§4.3; patient.edit)",
    body: M5EWCaregiverBodySchema,
  },
  "GET /api/v1/patient-matches": {
    summary: "Soft-duplicate review queue, open by default (§7.3; patient.match_review)",
  },
  "POST /api/v1/patient-matches/:id/merge": {
    summary:
      "Confirm a soft duplicate: fold the new chart into the existing one, in one transaction with the review close — step-up (patient.merge)",
    body: M5EWMatchMergeBodySchema,
  },
  "POST /api/v1/patient-matches/:id/not-a-match": {
    summary: "Close a soft-duplicate review as not-a-match (patient.match_review)",
    body: M5EWNotAMatchBodySchema,
  },
  "POST /api/v1/patient-merges/:id/unmerge": {
    summary:
      "Reverse a merge within 30 days (409 UNMERGE_WINDOW_EXPIRED after); restores the source status; emits m5.patient.unmerged — step-up (patient.merge)",
    body: M5EWUnmergeBodySchema,
  },
  "GET /api/v1/patients/:id/amendments": {
    summary: "A patient's §164.526 amendment requests (§4.3; patient.read + caseload_or_scope)",
  },
  "GET /api/v1/amendments": {
    summary:
      "Staff amendment inbox — pending by default, oldest SLA first (§164.526; patient.amend_review)",
  },
  "POST /api/v1/amendments/:id/statement": {
    summary:
      "Attach a statement of disagreement to a denied amendment (§164.526(d); patient.amend_request_submit)",
    body: M5EWStatementBodySchema,
  },
  "GET /api/v1/patients/:id/care-team": {
    summary: "Patient care team — assignment roster + caregivers + emergency contacts (§3.4/§3.5)",
    response: M5EPatientCareTeamResponseSchema,
  },
  "GET /api/v1/patients/:id/privacy-flags": {
    summary:
      "Patient privacy flags — active restrictions snapshot; SUD §7.6 fail-closed (§3.5/D10)",
    response: M5EPatientPrivacyFlagsResponseSchema,
  },
  "GET /api/v1/patients/:id/privacy": {
    summary:
      "Privacy Officer view (M5 §5.1) — restrictions with origin + since, M39 Part 2 consent state, WardenLens SUD batches (ids/dates/counts), snapshot timeline, drift; privacy.admin",
    response: M5EPatientPrivacyViewSchema,
  },
  "POST /api/v1/patients/:id/privacy-flags/resync": {
    summary:
      "Resync the privacy-flag snapshot from M39 consent state (M5 §4.2; privacy.admin) — WardenLens detections are re-applied, never lifted",
    response: M5EPrivacyResyncResponseSchema,
  },
  "POST /api/v1/privacy/snapshot-rebuild": {
    summary:
      "Run the M5 §4.5 privacy-snapshot rebuild for the caller's org now (manual trigger of the quarterly patient.snapshot_rebuild; privacy.admin) — counts only",
    response: M5EPrivacySnapshotRebuildResponseSchema,
  },
  "GET /api/v1/privacy/restricted-patients": {
    summary:
      "Privacy Officer work queue — patients with an active restriction or a stale snapshot, filterable by origin (privacy.admin)",
    query: M5ERestrictedPatientsQuerySchema,
    response: M5ERestrictedPatientsResponseSchema,
  },

  // --- writes (§7.1 admit / §7.4 address cascade / §7.7 right-to-amend) -----------------------------
  "POST /api/v1/patients": {
    summary: "Admit a patient (§7.1 duplicate-check; 201 created | soft_review, hard dup → 409)",
    body: M5EAdmitBodySchema,
    response: M5EAdmitResultResponseSchema,
  },
  "POST /api/v1/patients/:id/addresses": {
    summary: "Append a patient address (§7.4 cascade; isPrimary rotates the current primary)",
    body: M5EAddressBodySchema,
    response: M5EAddAddressResponseSchema,
  },
  "POST /api/v1/patients/:id/payers": {
    summary:
      "Add a patient coverage at a rank (§3.4); an active coverage at the same rank is closed, not mutated",
    body: M5EAddPatientPayerBodySchema,
    response: M5EAddPatientPayerResponseSchema,
    status: 201,
  },
  "POST /api/v1/patients/:id/payers/:payerRowId/void": {
    summary: "Void an unclaimed mistaken payer row as an audited empty window (step-up required)",
    body: M5EVoidPatientPayerBodySchema,
    response: M5EVoidPatientPayerResponseSchema,
  },
  "POST /api/v1/patients/:id/merge": {
    summary:
      "Direct patient merge (§2.4/§4.3, step-up + caseload_or_scope on both source + target) — folds :id into targetPatientId, no destructive UPDATE on satellite tables (F-171, #248)",
    body: M5EMergeBodySchema,
    response: M5EMergeResponseSchema,
  },
  "POST /api/v1/patients/:id/amendments": {
    summary: "Open a record-amendment request (§7.7, 60-day SLA)",
    body: M5EAmendmentBodySchema,
    response: M5EAmendmentResponseSchema,
  },
  "POST /api/v1/amendments/:id/accept": {
    summary: "Accept an amendment request (§7.7)",
    response: M5EAmendmentResponseSchema,
  },
  "POST /api/v1/amendments/:id/deny": {
    summary: "Deny an amendment request (denial reason required, §7.7)",
    body: M5EDenyBodySchema,
    response: M5EAmendmentResponseSchema,
  },
});

// M15 Discipline Care Plans — FULL §4.1 surface (28 routes). Append after the last existing
// `Object.assign(ROUTE_ENRICHMENTS, {...})`; later Object.assign wins, so this SUPERSEDES the earlier M15
// entries and closes the 5-route response deficit (the two view reads + the version-detail read + the two
// sign mutations that published no response contract). Org / acting-membership binding is server-side
// (§8.6 S); Idempotency-Key (§F08) and If-Match (§2.5) ride headers, enforced by preHandlers, not bodies.
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/discipline-plans": {
    summary:
      "Discipline-plan worklist — cursor-paginated, filterable by patient/admission/kind/status (§4.1 #1)",
    query: M15PlanListQuerySchema,
    response: M15DisciplinePlanListPageResponseSchema,
  },
  "GET /api/v1/discipline-plans/:planId": {
    summary:
      "The full plan — goals/interventions/assessments/supervisory visits/volunteer assignments, SQL-filtered per §7.8/§7.9 with the withheld categories on `redacted_categories` (§4.1 #2)",
    response: M15DisciplinePlanDetailResponseSchema,
  },
  "GET /api/v1/discipline-plans/:planId/summary": {
    summary:
      "The patient-shareable summary — both confidential categories always stripped (§7.9; §4.1 #3)",
    response: M15DisciplinePlanSummaryResponseSchema,
  },
  "GET /api/v1/discipline-plans/:planId/aide-supervision-roster": {
    summary:
      "The aides and RN supervisors active at an Aide POC's location — the supervisory-visit pickers; membership id, display name and role key only, readable with discipline_plan.read",
    response: M15AideSupervisionRosterResponseSchema,
  },
  "GET /api/v1/discipline-plans/:planId/versions": {
    summary: "The plan's version chain, cursor-paginated by sequence (§4.1 #4)",
    query: M15VersionListQuerySchema,
    response: M15DisciplinePlanVersionListPageResponseSchema,
  },
  "GET /api/v1/discipline-plans/:planId/versions/:versionId": {
    summary:
      "One version with its sealed state snapshot, frozen D11 quorum and collected signatures (§4.1 #5)",
    response: M15DisciplinePlanVersionDetailResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/versions": {
    summary:
      "Open the first draft or the next interim revision; IDG-review and discharge versions remain system-owned",
    body: M15OpenVersionBody,
    response: M15OpenDisciplinePlanVersionResponseSchema,
    status: 201,
  },
  "POST /api/v1/discipline-plans/:planId/versions/:versionId/finalize": {
    summary:
      "Finalize a draft version — seals the state snapshot and freezes the D11 quorum, which a tenant may tighten but never loosen (§4.1 #6)",
    body: M15FinalizeVersionBody,
    response: M15DisciplinePlanVersionDetailResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/versions/:versionId/sign": {
    summary:
      "Sign one slot of the sealed quorum — step-up; the last signature flips the version to signed and triggers the plan-PDF render (§4.1 #7)",
    body: M15SignVersionBody,
    response: M15DisciplinePlanVersionDetailResponseSchema,
  },
  "PUT /api/v1/discipline-plans/:planId/aide-assignment": {
    summary:
      "Bind the aide and the supervising RN to an Aide POC — both must be active staff at the plan's location; If-Match carries the plan version (§2.3)",
    body: M15AssignAideTeamBody,
    response: M15AideAssignmentResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/goals": {
    summary: "Author a discipline goal refining an IPOC problem (§4.1 #8)",
    body: M15CreateGoalBody,
    response: M15DisciplineGoalViewResponseSchema,
  },
  "PATCH /api/v1/discipline-plans/:planId/goals/:goalId": {
    summary:
      "Edit a goal — a status event and/or the refinement fields; `originalText` is immutable (§2.3; §4.1 #9)",
    body: M15UpdateGoalBody,
    response: M15DisciplineGoalViewResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/interventions": {
    summary: "Author a discipline intervention (§4.1 #10)",
    body: M15CreateInterventionBody,
    response: M15DisciplineInterventionViewResponseSchema,
  },
  "PATCH /api/v1/discipline-plans/:planId/interventions/:interventionId": {
    summary: "Edit an intervention — discontinue (reason required) / complete / refine (§4.1 #11)",
    body: M15UpdateInterventionBody,
    response: M15DisciplineInterventionViewResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/assessments": {
    summary:
      "Capture a discipline assessment (draft); `data` is validated against the per-kind schema, and the SUD / family-violence flags drive every later read's SQL filter (§4.1 #12)",
    body: M15CreateAssessmentBody,
    response: M15DisciplineAssessmentViewResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/assessments/:assessmentId/sign": {
    summary:
      "Sign a drafted assessment — step-up; closes the D10 initial-assessment clock when `isInitial` (§4.1 #13)",
    response: M15DisciplineAssessmentViewResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/assessments/:assessmentId/amend": {
    summary:
      "Amend a signed assessment — append-only correction of record; the superseded row is retained (§4.1 #14)",
    body: M15AmendAssessmentBody,
    response: M15DisciplineAssessmentViewResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/aide-supervisory-visits": {
    summary:
      "Record an RN supervisory attestation (42 CFR §418.76(h)); a null sourceEncounterId is a phone-only contact and does NOT re-arm the 14-day clock (§4.1 #15)",
    body: M15CreateSupervisoryVisitBody,
    response: M15AideSupervisoryVisitViewResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/aide-supervisory-visits/:visitId/sign": {
    summary: "Sign a recorded supervisory attestation — step-up (§4.1 #16)",
    response: M15AideSupervisoryVisitViewResponseSchema,
  },
  "POST /api/v1/discipline-plans/:planId/volunteer-assignments": {
    summary:
      "Create a volunteer assignment — the 418.78 gate check runs unless a documented overrideReason is supplied (§8.6; §4.1 #17)",
    body: M15CreateVolunteerAssignmentBody,
    response: M15VolunteerAssignmentViewResponseSchema,
  },
  "PATCH /api/v1/discipline-plans/:planId/volunteer-assignments/:assignmentId": {
    summary:
      "Edit / acknowledge / inactivate / reactivate an assignment — reactivation is always manual (§7.5; §4.1 #18)",
    body: M15UpdateVolunteerAssignmentBody,
    response: M15VolunteerAssignmentViewResponseSchema,
  },
  "GET /api/v1/volunteer-compliance-gates": {
    summary:
      "Volunteer compliance-gate worklist — cursor-paginated; status is re-derived over the validity window as of now (§2.2.6; §4.1 #19)",
    query: M15GateListQuerySchema,
    response: M15VolunteerComplianceGateListPageResponseSchema,
  },
  "POST /api/v1/volunteer-compliance-gates": {
    summary: "Record a 42 CFR §418.78(b)/(d) compliance gate for a volunteer (§4.1 #20)",
    body: M15CreateVolunteerGateBody,
    response: M15VolunteerComplianceGateViewResponseSchema,
  },
  "PATCH /api/v1/volunteer-compliance-gates/:gateId": {
    summary: "Correct a recorded gate's validity window / evidence (§4.1 #21)",
    body: M15UpdateVolunteerGateBody,
    response: M15VolunteerComplianceGateViewResponseSchema,
  },
  "POST /api/v1/volunteer-compliance-gates/:gateId/revoke": {
    summary:
      "Revoke a satisfied gate — reason required; cascades the volunteer to inactive (§4.1 #22)",
    body: M15RevokeVolunteerGateBody,
    response: M15VolunteerComplianceGateViewResponseSchema,
  },
  "GET /api/v1/volunteer-hour-ratio": {
    summary:
      "The 418.78(e) 5% ratio for one provider entity × fiscal year; an unbound cost basis returns `unavailable` with its reason, never a 0% breach (§7.6; §4.1 #23)",
    query: M15HourRatioQuerySchema,
    response: M15VolunteerHourRatioViewResponseSchema,
  },
  "POST /api/v1/volunteer-hour-entries": {
    summary:
      "Record an audited manual hour adjustment — the only ledger path that may carry negative minutes (§4.1 #24)",
    body: M15CreateHourEntryBody,
    response: M15VolunteerHourEntryViewResponseSchema,
  },
  "GET /internal/discipline-plans/relevant-elements": {
    summary:
      "System-principal seam — discipline goals/interventions for a patient's plans (§4.1 #25)",
    query: M15RelevantElementsQuerySchema,
    response: M15RelevantElementsPageResponseSchema,
  },
  "GET /internal/discipline-plans/msw-risk-factors": {
    summary:
      "System-principal seam — MSW psychosocial risk factors for an admission (M16; §4.1 #26)",
    query: M15RiskFactorQuerySchema,
    response: M15MswRiskFactorPageResponseSchema,
  },
  "GET /internal/discipline-plans/volunteer-effective-status": {
    summary:
      "System-principal seam — a volunteer's effective 418.78 status; fail-CLOSED (an unreadable gate store answers not-active; §4.1 #27)",
    query: M15VolunteerStatusQuerySchema,
    response: M15VolunteerEffectiveStatusViewResponseSchema,
  },
  "GET /internal/discipline-plans/supervisory-cadence": {
    summary:
      "System-principal seam — the supervisory-cadence worklist for a scope (M17/M14; §4.1 #28)",
    query: M15SupervisoryCadenceQuerySchema,
    response: M15SupervisoryCadencePageResponseSchema,
  },
});

// M16 Bereavement — enrichment block for ALL 33 §4.1 routes (later Object.assign wins over the existing
// M16 entries, so every route is re-listed here with its request contract AND its typed 2xx response). The
// two previously-omitted reads (GET /plans/:planId, GET /plans/:planId/closure) are now covered → deficit 0.
Object.assign(ROUTE_ENRICHMENTS, {
  // ── plans.routes.ts ──
  "GET /api/v1/bereavement/plans": {
    summary:
      "Bereavement plan worklist — cursor-paginated; the counselor's own caseload by default, widened by the filters for an oversight role (§4.1 #1)",
    query: M16PlanListQuerySchema,
    response: M16PlanPageResponse,
  },
  "GET /api/v1/bereavement/plans/:planId": {
    summary:
      "Bereavement plan detail — the header with its rolled-up roster + risk; an off-caseload plan 404s (never 403) so the response can't reveal a patient died (§4.1 #2)",
    response: M16PlanDetailResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/assign-counselor": {
    summary: "Assign the bereavement counselor — eligible → initiating (§4.1 #3)",
    body: M16AssignCounselorBody,
    response: M16PlanDetailResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/assign-volunteer": {
    summary:
      "Assign a bereavement volunteer — the 42 CFR §418.78 gates resolve through Module 15's compliance seam, never the body (§4.1 #4)",
    body: M16AssignVolunteerBody,
    response: M16PlanDetailResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/seed-roster-and-schedule": {
    summary:
      "Seed the survivor roster from M5 and materialize the D4 platform-floor schedule — initiating → active (§4.1 #5)",
    body: M16SeedRosterAndScheduleBody,
    response: M16PlanActivationResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/pause": {
    summary:
      "Pause the plan — cancels every future-dated touchpoint; a recorded reason is mandatory, because a pause without one is a lapse (§4.1 #6)",
    body: M16PausePlanBody,
    response: M16PlanDetailResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/resume": {
    summary:
      "Resume the plan — regenerates the schedule FROM NOW; a touchpoint whose due date passed during the pause is not resurrected as a backdated obligation (§4.1 #7)",
    body: M16ResumePlanBody,
    response: M16PlanDetailResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/close-early": {
    summary:
      "D7 early-close request — step-up; ≥40-char narrative; records a pending request only, the plan stays open until a different supervisor cosigns (§4.1 #8)",
    body: M16CloseEarlyBody,
    response: M16PlanDetailResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/cosign-close": {
    summary:
      "The clinical-supervisor cosign that performs the early close (a different supervisor than the requester; self-cosign is 403) — step-up; the cosigner is the server-assembled acting membership (§4.1 #9)",
    body: M16CosignCloseBody,
    response: M16ClosureResponse,
  },
  "GET /api/v1/bereavement/plans/:planId/closure": {
    summary:
      "The §3.3.7 closure record — the §7.15 survey-reconstruction rollup; a closed plan is outside the window, so oversight or the plan's own counselor reads it; `dischargeSummaryDocumentId` (the internal discharge summary, once rendered) is shown to oversight only (§4.1 #10, ADR-0109 D9)",
    response: M16ClosureResponse,
  },
  "GET /api/v1/bereavement/plans/:planId/outreach": {
    summary: "The plan's touchpoints, scheduled and historical, cursor-paginated (§4.1 #19)",
    query: M16OutreachListQuerySchema,
    response: M16OutreachPageResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/regenerate-schedule": {
    summary:
      "Regenerate the FORWARD outreach book — whole plan or one survivor; never writes a backdated obligation (§4.1 #27)",
    body: M16RegenerateScheduleBody,
    response: M16ScheduleRegenResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/recompute-risk": {
    summary:
      "Recompute the deterministic D3/D17 risk score (Layer 2 narrative only when the platform's full-AI capability is on) — ALWAYS an append; the ledger refuses UPDATE (§4.1 #28)",
    body: M16RecomputeRiskBody,
    response: M16RiskScoreResponse,
  },
  "GET /api/v1/bereavement/plans/:planId/risk-scores": {
    summary:
      "The append-only risk-score ledger — per-survivor and plan-level, newest first (§4.1 #29)",
    query: M16RiskScoreListQuerySchema,
    response: M16RiskScorePageResponse,
  },
  "POST /api/v1/bereavement/plans/:planId/initiate-contact": {
    summary:
      "The counselor's FIRST contact — D18-gated: an external-source plan awaiting its medical-director cosign is refused with the machine-readable gate reason, not a bare 403 (§4.1 #33)",
    body: M16InitiateContactBody,
    response: M16OutreachRowResponse,
  },
  "GET /api/v1/bereavement/plans/:planId/assessment-tasks": {
    summary:
      "The plan's two assessment checkpoints per survivor (initial d28, midpoint d180) with the human-appended score that completed each; empty when the reader's scope holds no clinical content (ADR-0109 D3, #37)",
    response: M16AssessmentTaskListResponse,
  },
  "GET /api/v1/bereavement/pre-death-assessments/:admissionId": {
    summary:
      "The pre-death risk-assessment draft for an admission — eight tri-state factors, an empty all-unknown draft at version 0 when nothing is recorded; the care-team MSW / chaplain / bereavement counselor or oversight only (ADR-0109 D5, #35)",
    response: M16PreDeathDraftResponse,
  },
  "PUT /api/v1/bereavement/pre-death-assessments/:admissionId": {
    summary:
      "Record the pre-death risk-assessment draft — replaces the whole eight-factor vector; `If-Match` (0 for the first write) and `Idempotency-Key` required; the substance-use slot is stored `unknown` unless the writer is cleared for 42 CFR Part 2; 409 `DRAFT_LOCKED` once a bereavement plan exists (ADR-0109 D5, #36)",
    body: M16PreDeathDraftBody,
    response: M16PreDeathDraftResponse,
  },

  // ── physician-letter.routes.ts (ADR-0109 D6) ──
  "GET /api/v1/bereavement/physician-letters": {
    summary:
      "The physician condolence-letter review queue (`?status=`), oldest due first, cursor-paginated; bereavement oversight only (ADR-0109 D6, #38)",
    query: M16PhysicianLetterListQuerySchema,
    response: M16PhysicianLetterPageResponse,
  },
  "GET /api/v1/bereavement/plans/:planId/physician-letter": {
    summary:
      "The plan's physician condolence letter; 404 for a plan that has none; bereavement oversight only (ADR-0109 D6, #38)",
    response: M16PhysicianLetterResponse,
  },
  "POST /api/v1/bereavement/physician-letters/:letterId/approve": {
    summary:
      "Approve a pending letter and request its render in the same transaction — an optional personal note (at most 1000 characters, sealed at rest) and, when the care team resolved no attending, the internal clinician who should receive it (an active member of the organization); `If-Match` and `Idempotency-Key` required (ADR-0109 D6, #39)",
    body: M16ApproveLetterBody,
    response: M16PhysicianLetterResponse,
  },
  "POST /api/v1/bereavement/physician-letters/:letterId/decline": {
    summary:
      "Decline a pending letter with a documented reason of at least 20 characters; `If-Match` and `Idempotency-Key` required (ADR-0109 D6, #40)",
    body: M16DeclineLetterBody,
    response: M16PhysicianLetterResponse,
  },

  // ── mailing.routes.ts (ADR-0109 D10) ──
  "GET /api/v1/bereavement/mailings/config": {
    summary:
      "The four configurable mailings (quarterly newsletter, December holiday, Mother's Day, Father's Day), each merged with its stored config or a disabled default at version 0; bereavement oversight only (ADR-0109 D10, #42)",
    response: M16MailingConfigListResponse,
  },
  "PUT /api/v1/bereavement/mailings/config/:mailingKey": {
    summary:
      "Configure one mailing: enabled, lead days (3..60), the occurrence dates, the audience and the agency's own wording (no default wording ships); `If-Match` (0 for the first write) and `Idempotency-Key` required (ADR-0109 D10, #43)",
    body: M16PutMailingConfigBody,
    response: M16MailingConfigResponse,
  },
  "GET /api/v1/bereavement/mailings/runs": {
    summary:
      "Mailing runs, newest scheduled first (`?status=`), cursor-paginated, each with its item counts; bereavement oversight only (ADR-0109 D10, #44)",
    query: M16MailingRunListQuerySchema,
    response: M16MailingRunPageResponse,
  },
  "GET /api/v1/bereavement/mailings/runs/:runId": {
    summary:
      "One mailing run: status, wording snapshot, recipient / excluded counts and per-state item counts; the batch document itself is reached only through download (ADR-0109 D10, #45)",
    response: M16MailingRunResponse,
  },
  "GET /api/v1/bereavement/mailings/runs/:runId/items": {
    summary:
      "A run's items in letter order: contact id, relationship, channel, status and exclusion reason; never a name or an address (ADR-0109 D10, #46)",
    query: M16MailingItemListQuerySchema,
    response: M16MailingItemPageResponse,
  },
  "PATCH /api/v1/bereavement/mailings/runs/:runId/content": {
    summary:
      "Replace a DRAFT run's wording; 409 once the run is generating or later; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #47)",
    body: M16UpdateMailingRunContentBody,
    response: M16MailingRunResponse,
  },
  "POST /api/v1/bereavement/mailings/runs/:runId/generate": {
    summary:
      "Generate the batch: compare-and-set draft, failed or ready to generating, select the recipients set-based through the eligibility rule, hand the render to the worker (which re-checks eligibility just before rendering). From `ready` it REGENERATES a batch that went stale (download answered 409 `MAILING_RUN_STALE`): the old PDF is detached and a fresh one rendered; 422 `MAILING_CONTENT_EMPTY` when no wording was written (no default ships); a run with no eligible recipient lands `failed` (`NO_RECIPIENTS`); `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #48)",
    response: M16MailingRunResponse,
  },
  "GET /api/v1/bereavement/mailings/runs/:runId/download": {
    summary:
      "A short-lived URL for the rendered batch PDF (every recipient's name and address, across the whole tenant: internal-only), minted through the M22 org-level document seam, which records the access; needs a fresh step-up; the URL is served as an attachment; 409 `MAILING_RUN_NOT_READY` unless the run is ready; 409 `MAILING_RUN_ALREADY_MAILED` once it was confirmed mailed (the batch went out; there is no reprint); eligibility is re-checked first and a batch naming anyone no longer eligible is refused with 409 `MAILING_RUN_STALE` (a count only): regenerate it (#48) and download again; never cached (ADR-0109 D10, #49)",
    response: M16MailingDownloadResponse,
  },
  "POST /api/v1/bereavement/mailings/runs/:runId/confirm-mailed": {
    summary:
      "Confirm the batch was mailed (bookkeeping): re-check eligibility over the rendered contacts (an opt-out or closure since the download is flagged `excluded_after_render` and never logged as mailed; staff pull that letter by its printed Ref; nothing recalls a letter already posted), ready to mailed, `m16.bereavement.mailing_run_mailed`; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #50)",
    response: M16MailingRunResponse,
  },
  "POST /api/v1/bereavement/mailings/runs/:runId/cancel": {
    summary:
      "Cancel a draft, ready or failed run; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #51)",
    response: M16MailingRunResponse,
  },
  "GET /api/v1/bereavement/contacts/:contactId/timeline": {
    summary:
      "The contact's touchpoints and program activities (mailings, sessions), newest first, cursor-paginated; program activities satisfy no cadence item; a bereavement volunteer sees no touchpoint outcome (ADR-0109 D10, #52)",
    query: M16ContactTimelineQuerySchema,
    response: M16ContactTimelinePageResponse,
  },

  // ── group.routes.ts (ADR-0109 D10, PR 3) ──
  "GET /api/v1/bereavement/groups": {
    summary:
      "Support groups, newest first (`?status=`), cursor-paginated, each with its enrolled count and next session; bereavement oversight or bereavement-capable staff; names no family (ADR-0109 D10, #53)",
    query: M16GroupListQuerySchema,
    response: M16GroupPageResponse,
  },
  "POST /api/v1/bereavement/groups": {
    summary:
      "Create a DRAFT support group (recurring with its schedule, or drop-in), in person or virtual, facilitated by bereavement-capable staff or a bereavement volunteer; oversight only; `Idempotency-Key` required (ADR-0109 D10, #54)",
    body: M16CreateGroupBody,
    response: M16GroupDetailResponse,
  },
  "GET /api/v1/bereavement/groups/:groupId": {
    summary: "One support group with its meeting link (ADR-0109 D10, #55)",
    response: M16GroupDetailResponse,
  },
  "PATCH /api/v1/bereavement/groups/:groupId": {
    summary:
      "Edit a draft or open group (a recurring group's schedule only while a draft); oversight or the group's staff facilitator; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #56)",
    body: M16UpdateGroupBody,
    response: M16GroupDetailResponse,
  },
  "POST /api/v1/bereavement/groups/:groupId/open": {
    summary:
      "Open a draft group: a recurring group's sessions are materialized (group-local wall time, kept across DST); a volunteer facilitator must pass the 418.78 gates now (422 `GROUP_FACILITATOR_INELIGIBLE`); `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #57)",
    response: M16GroupDetailResponse,
  },
  "POST /api/v1/bereavement/groups/:groupId/close": {
    summary:
      "Complete or cancel a group: live enrollments are withdrawn (`group_ended`) and future sessions cancelled; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #58)",
    body: M16CloseGroupBody,
    response: M16GroupDetailResponse,
  },
  "GET /api/v1/bereavement/groups/:groupId/sessions": {
    summary: "A group's sessions by start, with attendee counts (ADR-0109 D10, #59)",
    response: M16GroupSessionListResponse,
  },
  "POST /api/v1/bereavement/groups/:groupId/sessions": {
    summary:
      "Add one session (a drop-in meeting, or an extra meeting of a recurring group); `Idempotency-Key` required (ADR-0109 D10, #60)",
    body: M16AddGroupSessionBody,
    response: M16GroupSessionResponse,
  },
  "POST /api/v1/bereavement/groups/:groupId/sessions/:sessionId/cancel": {
    summary:
      "Cancel a scheduled session; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #61)",
    response: M16GroupSessionResponse,
  },
  "GET /api/v1/bereavement/groups/:groupId/roster": {
    summary:
      "The roster of live program families (an opted-out or closed-plan contact drops off); oversight, the staff facilitator, or a volunteer facilitator passing the 418.78 gates, who gets the reduced projection (display name, enrollment status, attended) (ADR-0109 D10, #62)",
    response: M16GroupRosterResponse,
  },
  "POST /api/v1/bereavement/groups/:groupId/enrollments": {
    summary:
      "Enroll a program family member (active plan and contact, no full / pause opt-out) into an open group under capacity; the contact's counselor or oversight; idempotent for a contact already enrolled; `Idempotency-Key` required (ADR-0109 D10, #63)",
    body: M16EnrollContactBody,
    response: M16GroupEnrollmentResponse,
  },
  "POST /api/v1/bereavement/groups/:groupId/enrollments/:contactId/withdraw": {
    summary:
      "Withdraw a contact's live enrollment (requested by the family, or removed by staff); `Idempotency-Key` required (ADR-0109 D10, #64)",
    body: M16WithdrawEnrollmentBody,
    response: M16GroupEnrollmentResponse,
  },
  "POST /api/v1/bereavement/groups/:groupId/sessions/:sessionId/attendance": {
    summary:
      "Record who attended a session that has started (idempotent per contact): each new attendee gets a contact-log activity row (`support_group_session`, outcome `attended`) that satisfies no cadence item; emits `m16.bereavement.support_group_attendance_recorded`; `Idempotency-Key` required (ADR-0109 D10, #65)",
    body: M16RecordAttendanceBody,
    response: M16AttendanceResultResponse,
  },
  "GET /api/v1/bereavement/contacts/:contactId/support-groups": {
    summary: "One contact's support-group enrollments, live and past (ADR-0109 D10, #66)",
    response: M16GroupEnrollmentListResponse,
  },

  // ── memorial.routes.ts (ADR-0109 D10, PR 3) ──
  "GET /api/v1/bereavement/memorials": {
    summary:
      "Memorial services, newest start first (`?status=`), cursor-paginated, each with its RSVP counts; oversight or bereavement-capable staff; names no family (ADR-0109 D10, #67)",
    query: M16MemorialListQuerySchema,
    response: M16MemorialPageResponse,
  },
  "POST /api/v1/bereavement/memorials": {
    summary:
      "Create a DRAFT memorial service (title, time, place or meeting link, capacity, RSVP-by date, invitation window of 1..13 months, default 12); oversight only; `Idempotency-Key` required (ADR-0109 D10, #68)",
    body: M16MemorialFieldsBody,
    response: M16MemorialDetailResponse,
  },
  "GET /api/v1/bereavement/memorials/:serviceId": {
    summary: "One memorial service with its meeting link and RSVP counts (ADR-0109 D10, #69)",
    response: M16MemorialDetailResponse,
  },
  "PATCH /api/v1/bereavement/memorials/:serviceId": {
    summary:
      "Edit a draft or published service (the invitation window is fixed once published); oversight only; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #70)",
    body: M16MemorialFieldsBody,
    response: M16MemorialDetailResponse,
  },
  "POST /api/v1/bereavement/memorials/:serviceId/publish": {
    summary:
      "Publish: invite, set-based, every program family whose decedent died within the window before the service (`mailing` when the mailing rule lets them receive a letter, else `portal_only`) and draft ONE `memorial_invitation` mailing run for the mailing invitees (no default wording); `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #71)",
    response: M16MemorialDetailResponse,
  },
  "POST /api/v1/bereavement/memorials/:serviceId/close": {
    summary:
      "Mark a started service held, or cancel a draft or published one (its unmailed invitation run is cancelled too); `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #72)",
    body: M16CloseMemorialBody,
    response: M16MemorialDetailResponse,
  },
  "GET /api/v1/bereavement/memorials/:serviceId/invitations": {
    summary:
      "Every invitation of a service by family name, with delivery, RSVP and attendance; oversight only (ADR-0109 D10, #73)",
    response: M16MemorialInvitationListResponse,
  },
  "PUT /api/v1/bereavement/contacts/:contactId/memorial-invitations/:invitationId/rsvp": {
    summary:
      "Record a family's RSVP taken by phone (yes with a guest count, no, maybe) until the service starts; 409 `MEMORIAL_FULL` over capacity; emits `m16.bereavement.memorial_rsvp_recorded`; `Idempotency-Key` required (ADR-0109 D10, #74)",
    body: M16MemorialRsvpBody,
    response: M16ContactMemorialInvitationResponse,
  },
  "POST /api/v1/bereavement/memorials/:serviceId/invitations/:invitationId/attendance": {
    summary:
      "Mark an invitee attended (a contact-log activity row `memorial_service_attendance`, no cadence item; final) or a no-show, once the service has started; oversight only; `Idempotency-Key` required (ADR-0109 D10, #75)",
    body: M16MemorialAttendanceBody,
    response: M16MemorialInvitationResponse,
  },
  "GET /api/v1/bereavement/contacts/:contactId/memorial-invitations": {
    summary: "One contact's memorial invitations, newest service first (ADR-0109 D10, #76)",
    response: M16ContactMemorialInvitationListResponse,
  },

  // ── library.routes.ts (ADR-0109 D10, PR 3) ──
  "GET /api/v1/bereavement/library": {
    summary:
      "Every grief-library item (`?status=`), portal order; bereavement oversight only; agency content, no person named (ADR-0109 D10, #77)",
    query: M16LibraryListQuerySchema,
    response: M16LibraryItemListResponse,
  },
  "POST /api/v1/bereavement/library": {
    summary:
      "Register an uploaded M22 `bereavement_library_item` document (active, org-level; checked through the M22 seam) as a DRAFT item; its kind and MIME type come from the document; a transcript must be a PDF; 409 when the file is already listed; `Idempotency-Key` required (ADR-0109 D10, #78)",
    body: M16CreateLibraryItemBody,
    response: M16LibraryItemResponse,
  },
  "PATCH /api/v1/bereavement/library/:itemId": {
    summary:
      "Edit an item's title, summary, category, transcript and order; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #79)",
    body: M16UpdateLibraryItemBody,
    response: M16LibraryItemResponse,
  },
  "POST /api/v1/bereavement/library/:itemId/status": {
    summary:
      "Publish an item to the bereaved portal, archive it, or return it to draft; `If-Match` and `Idempotency-Key` required (ADR-0109 D10, #80)",
    body: M16SetLibraryStatusBody,
    response: M16LibraryItemResponse,
  },
  "GET /api/v1/bereavement/library/:itemId/url": {
    summary:
      "A short-lived preview URL for the item's file (`?part=transcript` for its transcript), minted through M22's org-level seam, which records the access; never cached (ADR-0109 D10, #81)",
    query: M16LibraryUrlQuerySchema,
    response: M16LibraryItemUrlResponse,
  },

  // ── contacts.routes.ts ──
  "POST /api/v1/bereavement/plans/:planId/contacts": {
    summary: "Add a bereaved contact to an open plan — lands `proposed` (§4.1 #11)",
    body: M16CreateContactBody,
    response: M16ContactRowResponse,
  },
  "PUT /api/v1/bereavement/contacts/:contactId/care-plan": {
    summary:
      "Record the contact's care goals (ADR-0109, #41) — at most 3 goals of 1..280 characters, sealed with the tenant DEK; `If-Match` and `Idempotency-Key` required; an empty list clears them; a volunteer neither reads nor writes them",
    body: M16CareGoalsBody,
    response: M16ContactRowResponse,
  },
  "PATCH /api/v1/bereavement/contacts/:contactId": {
    summary:
      "Update a survivor's preferences / channels — `If-Match` required, because a blind overwrite could send a condolence letter to an address the family already corrected (§4.1 #12)",
    body: M16UpdateContactBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/confirm": {
    summary:
      "Confirm a survivor — proposed → active; the M39 consent verdict is resolved server-side and fails CLOSED (§4.1 #13)",
    body: M16ConfirmContactBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/opt-out": {
    summary:
      "Record a per-survivor opt-out (D9) — staff, or the survivor's own portal session; `m39_revocation_cascade` is never accepted from the wire (§4.1 #14)",
    body: M16OptOutBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/rescind-opt-out": {
    summary:
      "Undo an opt-out — the D9 90-day window binds the self-service path; a counselor rescind must say why (§4.1 #15)",
    body: M16RescindOptOutBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/mark-deceased": {
    summary:
      "Mark the survivor deceased — the lifecycle's only terminal state, so the verified date and its source are both required (§4.1 #16)",
    body: M16MarkDeceasedBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/mark-unreachable": {
    summary:
      "Accept the nightly three-strikes proposal — the threshold is enforced by the lifecycle machine, so an early call is refused (§4.1 #17)",
    body: M16MarkUnreachableBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/dismiss-unreachable-proposal": {
    summary:
      "Keep trying: dismiss the nightly unreachable proposal until a strictly newer no-response strike (§4.1 #34)",
    body: M16DismissUnreachableProposalBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/flag-complicated-grief": {
    summary:
      "§7.7 complicated-grief escalation — ends the program for this survivor and routes them to the named M40 resource, which is REQUIRED (§4.1 #18)",
    body: M16FlagComplicatedGriefBody,
    response: M16ContactRowResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/log-direct": {
    summary:
      "Log an ad-hoc contact with no scheduled outreach — the kind must be one the survivor allows, stricter than the schedule generator (§4.1 #26)",
    body: M16LogDirectContactBody,
    response: M16ContactLogResponse,
  },
  "POST /api/v1/bereavement/contacts/:contactId/refer-external": {
    summary:
      "Log an M40 external-resource referral WITHOUT ending the program — a different clinical fact from the §7.7 escalation (§4.1 #32)",
    body: M16ReferExternalBody,
    response: M16ContactLogResponse,
  },

  // ── outreach.routes.ts ──
  "POST /api/v1/bereavement/outreach/:outreachId/start": {
    summary: "Start a touchpoint — scheduled → in_progress (§4.1 #20)",
    body: M16StartOutreachBody,
    response: M16OutreachRowResponse,
  },
  "POST /api/v1/bereavement/outreach/:outreachId/complete": {
    summary:
      "Complete a touchpoint, writing its contact log in the SAME transaction. D15: the in-person branch REQUIRES the M8 encounter and every other kind must NOT carry one (§4.1 #21)",
    body: M16CompleteOutreachBody,
    response: M16OutreachRowResponse,
  },
  "POST /api/v1/bereavement/outreach/:outreachId/decline": {
    summary:
      "The survivor declined THIS touchpoint — not an opt-out: the forward schedule continues untouched (§4.1 #22)",
    body: M16OutreachOutcomeBody,
    response: M16OutreachRowResponse,
  },
  "POST /api/v1/bereavement/outreach/:outreachId/no-response": {
    summary: "No response after retries — feeds the three-strikes unreachable proposal (§4.1 #23)",
    body: M16OutreachOutcomeBody,
    response: M16OutreachRowResponse,
  },
  "POST /api/v1/bereavement/outreach/:outreachId/cancel": {
    summary: "Cancel a scheduled touchpoint — a reason is mandatory (§4.1 #24)",
    body: M16CancelOutreachBody,
    response: M16OutreachRowResponse,
  },
  "POST /api/v1/bereavement/outreach/:outreachId/late-attempt": {
    summary:
      "Re-open a missed touchpoint inside the 7-day late grace — audit-flagged, but NOT a compliance failure (§4.1 #25)",
    body: M16LateAttemptBody,
    response: M16OutreachRowResponse,
  },

  // ── dashboard.routes.ts ──
  "GET /api/v1/bereavement/dashboard/counselor": {
    summary:
      "The caller's OWN bereavement caseload plus what is due in N days — the counselor id comes from the session, never a query param (§4.1 #30)",
    query: M16CounselorDashboardQuerySchema,
    response: M16CounselorDashboardResponse,
  },
  "GET /api/v1/bereavement/dashboard/supervisor": {
    summary:
      "Full-tenant bereavement rollups, optionally narrowed to one CCN / location — COUNTS, never rates (§4.1 #31)",
    query: M16SupervisorDashboardQuerySchema,
    response: M16SupervisorDashboardResponse,
  },
});

// M19 On-Call Triage — full §4.1 route enrichment (all 38 routes), now carrying the §4.2 response DTOs.
// Placed AFTER the existing M19 Object.assign so the later assignment wins per key; every route is
// re-declared with its response so the deficit reaches 0 and `client:gen` stops typing bodies `never`.
Object.assign(ROUTE_ENRICHMENTS, {
  // ── triage-call lifecycle (§4.1 rows 1-14 + §2.7 paper re-entry) ──
  "POST /api/v1/triage-calls": {
    summary:
      "Open a triage call — `source` is pinned to `manual` and the covering shift is resolved server-side, because attributing a call to somebody else's coverage window would forge the CoP 418.100(c)(2) record (§4.1 #1)",
    body: M19OpenTriageCallBody,
    response: M19OpenTriageCallResultResponse,
  },
  "GET /api/v1/triage-calls": {
    summary:
      "The supervisor board / caseload list — cursor-paginated (offset is refused); `openOnly` is the six-state live set, which deliberately includes `documented_pending_encounter` (§4.1 #2)",
    query: M19ListTriageCallsQuery,
    response: M19TriageCallListPageResponse,
  },
  "GET /api/v1/triage-calls/:triageCallId": {
    summary:
      "The full call — the STAFF projection or the PHI-minimized VENDOR one depending on the session class (a different TYPE, not a filtered one) (§4.1 #3)",
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/identify-patient": {
    summary:
      "Resolve the caller to a served person — patient AND admission together, because M8's encounter creator requires both NOT NULL (§4.1 #4)",
    body: M19IdentifyPatientBody,
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/apply-protocol": {
    summary:
      "Pin the protocol (D4) and, when the catalog row demands it, write the D7 mandatory escalation in the SAME transaction; `aiOverrideReason` is required only above the §8.6 confidence floor (§4.1 #5)",
    body: M19ApplyProtocolBody,
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/answers": {
    summary:
      "Append one answer — a DISCRIMINATED value union, so 'exactly one typed value' is a 422 at the boundary rather than a CHECK violation from the driver; `red_flag_hit` is absent because D5 makes it the server's (§4.1 #6)",
    body: M19RecordAnswerBody,
    response: M19AnswerWriteResultResponse,
  },
  "PATCH /api/v1/triage-calls/:triageCallId/answers/:answerId/correct": {
    summary:
      "Append a CORRECTION (§2.2.3 amend-by-append) — the original row is preserved, because a 'no' later corrected to 'yes' means the call HAD a red flag (§4.1 #7)",
    body: M19CorrectAnswerBody,
    response: M19AnswerWriteResultResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/complete-protocol": {
    summary:
      "Close the protocol walk — the machine's two §2.3 gates run: every required question answered, and no red-flag escalation still open (§4.1 #8)",
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/awaiting-callback": {
    summary:
      "Park the call on a callback; it stays in the open set so it keeps its place on the supervisor board while the SLA detector watches the clock (§4.1 #9)",
    body: M19AwaitingCallbackBody,
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/resume": {
    summary:
      "Resume the same walk at the server's own cursor — no answer is discarded and none is re-asked (§4.1 #10)",
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/disposition": {
    summary:
      "Select the disposition (D6) over the PUBLISHED `TriageDispositionData` union — one route for both §2.2.1 edges into `documented_pending_encounter` (§4.1 #11)",
    body: M19SelectDispositionBody,
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/document": {
    summary:
      "Invoke M8's `EncounterCreator` (D8). The call does NOT reach `documented` here — that transition belongs to the `m8.encounter.signed` consumer (§4.1 #12)",
    body: M19DocumentCallBody,
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/abandon": {
    summary:
      "The caller disconnected. A mandatory escalation still blocks: 'the caller hung up' is not an answer to 'did a human respond to the suicidal-ideation page?' (§4.1 #13)",
    body: M19AbandonCallBody,
    response: M19TriageCallResponse,
  },
  "POST /api/v1/triage-calls/:triageCallId/request-summary": {
    summary:
      "F-224 explicit staff action — request the caregiver or attending summary document for a documented/closed call (emits m19.triage.summary_requested; M22 renders triage_summary_caregiver / triage_summary_attending)",
    body: M19RequestSummaryBody,
    response: M19RequestSummaryResponse,
  },
  "GET /api/v1/triage-calls/:triageCallId/transcript-decrypt": {
    summary:
      "Decrypt the transcript — distinct permission + M2 step-up + a per-access M4 audit row; the plaintext never rides the detail DTO (§8.7.2 / §4.1 #14)",
    response: M19TriageTranscriptResponse,
  },
  "POST /api/v1/triage-calls/paper-reentry": {
    summary:
      "§2.7 BCP paper-origin re-entry — its own permission plus a step-up, because the back-dated `opened_at` is §8.3.2's way a coverage gap gets hidden; the instant is range-checked against the worklist row's outage window",
    body: M19PaperReentryBody,
    response: M19OpenTriageCallResultResponse,
  },
  "GET /api/v1/triage-calls/paper-reentry/worklist": {
    summary:
      "The DON's outstanding paper-re-entry worklist — outage-window scheduling metadata only (no patient, no caller, no clinical content) (§2.7)",
    response: M19PaperReentryWorklistResponse,
  },
  // ── escalations (§4.1 rows 15-18) ──
  "POST /api/v1/triage-calls/:triageCallId/escalations": {
    summary:
      "Raise an escalation on a call — gated by the CALL's predicate, not the escalation ones, because the actor raising the page is the clinician working the call (§4.1 #15)",
    body: M19EscalateBody,
    response: M19EscalationInboxItemResponse,
  },
  "GET /api/v1/escalations": {
    summary:
      "The escalation inbox, narrowed server-side to the actor's tier band; `openOnly` defaults TRUE because an inbox shows what is outstanding (§4.1 #16)",
    query: M19ListEscalationsQuery,
    response: M19EscalationInboxPageResponse,
  },
  "POST /api/v1/escalations/:escalationId/acknowledge": {
    summary:
      "Acknowledge — the write §7.2 waits on; until it lands the call may take no disposition but the hand-off (§4.1 #17)",
    body: M19AcknowledgeEscalationBody,
    response: M19EscalationInboxItemResponse,
  },
  "POST /api/v1/escalations/:escalationId/resolve": {
    summary:
      "Resolve with the escalated party's own account (≥ 30 chars) — the ONLY place a MANDATORY row can reach `resolved` (§2.2.4 / §4.1 #18)",
    body: M19ResolveEscalationBody,
    response: M19EscalationInboxItemResponse,
  },
  // ── shifts + policy (§4.1 rows 19-26) ──
  "GET /api/v1/oncall/shifts": {
    summary: "The on-call schedule, cursor-paginated (§4.1 #19)",
    query: M19ListShiftsQuery,
    response: M19OnCallShiftPageResponse,
  },
  "POST /api/v1/oncall/shifts": {
    summary:
      "Manual shift create — `policySnapshot` is NOT a body field: D7 pins it from the tenant policy at activation, and a caller-supplied snapshot would be a caller-supplied answer to 'which ladder was in effect that night' (§4.1 #20)",
    body: M19CreateShiftBody,
    response: M19OnCallShiftViewResponse,
  },
  "PATCH /api/v1/oncall/shifts/:shiftId/cancel": {
    summary:
      "Cancel with a reason. No outbox event: a shift that never activated was never in M36's `on_call` channel, so the hole it leaves is the coverage-gap watchdog's finding (§4.1 #21)",
    body: M19CancelShiftBody,
    response: M19OnCallShiftViewResponse,
  },
  "POST /api/v1/oncall/shifts/:shiftId/open": {
    summary:
      "Manual 'go on shift' — pins the D7 policy snapshot and emits the single canonical shift-open topic M36's synchronizer and M20's SOS path both subscribe to (§4.1 #22)",
    body: M19ShiftTransitionBody,
    response: M19OnCallShiftViewResponse,
  },
  "POST /api/v1/oncall/shifts/:shiftId/close": {
    summary:
      "Manual close — removes the departing actor from M36's channel; messages sent during their tenure stay attributed to them (§4.1 #23)",
    body: M19ShiftTransitionBody,
    response: M19OnCallShiftViewResponse,
  },
  "GET /api/v1/oncall/current": {
    summary:
      "Who is on call NOW, keyed PER ProviderEntity and never unioned — CoP 418.100(c)(2) is per-CCN, and `actors: []` for an entity is a REAL answer (a coverage gap), not an empty result (§4.1 #24)",
    query: M19CurrentOnCallQuery,
    response: M19CurrentOnCallResponse,
  },
  "GET /api/v1/oncall/policy": {
    summary:
      "The tenant on-call policy for one ProviderEntity. NOT auto-created on read: a default invented at read time would be pinned onto shifts as though the tenant had chosen it (§4.1 #25)",
    query: M19PolicyQuery,
    response: M19OncallPolicyResponse,
  },
  "PATCH /api/v1/oncall/policy": {
    summary:
      "Edit the policy (step-up) — a `hybrid`/`centralized` selection where the D3 flag is off is REFUSED rather than accepted-and-ignored, so a tenant can never believe a vendor is answering their nights (§4.1 #26)",
    body: M19PatchOncallPolicyBody,
    query: M19PolicyQuery,
    response: M19OncallPolicyResponse,
  },
  // ── protocol catalog (§4.1 rows 27-32) ──
  "GET /api/v1/triage-protocols": {
    summary:
      "The catalog — the org-less platform floor plus this tenant's own rows (D4), effective-dated by default (§4.1 #27)",
    query: M19ListProtocolsQuery,
    response: M19TriageProtocolPageResponse,
  },
  "GET /api/v1/triage-protocols/:protocolId": {
    summary:
      "One protocol with its ordered questions — what the §5 stepper renders from (§4.1 #28)",
    response: M19TriageProtocolViewResponse,
  },
  "POST /api/v1/triage-protocols": {
    summary:
      "Author a TENANT-CUSTOM protocol (step-up). `isSystemLocked` is absent: accepting and ignoring it would leave the DON believing they had authored a protected question (§4.1 #29)",
    body: M19CreateProtocolBody,
    response: M19TriageProtocolViewResponse,
  },
  "PATCH /api/v1/triage-protocols/:protocolId": {
    summary:
      "Edit a tenant protocol — a platform-floor row is refused with its key NAMED, because '0 rows updated' is not an answer a DON can act on (§4.1 #30)",
    body: M19PatchProtocolBody,
    response: M19TriageProtocolViewResponse,
  },
  "POST /api/v1/triage-protocols/:protocolId/questions": {
    summary:
      "Add a question — a tenant cannot write a child row against an org-less parent, so the attempt is refused with the protocol named rather than failing as a policy violation (§4.1 #31)",
    body: M19ProtocolQuestionBody,
    response: M19TriageProtocolViewResponse,
  },
  "PATCH /api/v1/triage-protocol-questions/:questionId": {
    summary:
      "Edit one question — a system-locked question is refused: it is the D5 red-flag predicate behind a platform-floor mandatory escalation, and editing it is the cheapest way to disable one (§4.1 #32)",
    body: M19PatchProtocolQuestionBody,
    response: M19TriageProtocolViewResponse,
  },
  // ── external vendor bindings (§4.1 rows 33-35) ──
  "GET /api/v1/oncall/external-vendors": {
    summary:
      "The tenant's vendor bindings, each with whether its §8.5 adapter is actually loaded — NO secret is projected (ADR-0026) (§4.1 #33)",
    response: M19VendorBindingListResponse,
  },
  "POST /api/v1/oncall/external-vendors": {
    summary:
      "Create a vendor binding (step-up). The BAA is a PRECONDITION, and there is deliberately NO secret field — ADR-0026 puts vendor credentials in the platform secret store, and the absence of the field is the control (§4.1 #34)",
    body: M19CreateVendorBindingBody,
    response: M19VendorBindingViewResponse,
  },
  "PATCH /api/v1/oncall/external-vendors/:vendorId": {
    summary:
      "BAA renewal updates only — the narrow request shape IS the rule: changing the adapter key or the minimization profile would silently re-point live PHI at a different contract (§4.1 #35)",
    body: M19PatchVendorBindingBody,
    response: M19VendorBindingViewResponse,
  },
  // ── portal projection (§4.1 row 36) ──
  "GET /api/v1/portal/triage/recent": {
    summary:
      "The M31 portal projection — lay-language, caregiver-scoped, with the D11 advisory and the D13 vendor-handoff details excluded BY CONSTRUCTION rather than by filtering (§4.1 #36)",
    query: M19PortalRecentQuery,
    response: M19PortalRecentPageResponse,
  },
});

// ── M20 Field Safety (30 routes: check-ins · SOS spine · incidents + D9 sign-off · policy/subscriptions/
// high-risk-areas · dashboard + consent). Every route carries a typed response; the SOS press fans out
// on a minimal body (coordinates OPTIONAL, M20-F16) and still returns its parsed RaiseSosResponse. ──
Object.assign(ROUTE_ENRICHMENTS, {
  // check-ins.routes.ts (rows 1-4)
  "POST /api/v1/safety/check-ins": {
    summary: "Record a safety check-in (attestation; no If-Match, idempotency-keyed)",
    body: M20RecordCheckInBody,
    response: M20RecordCheckInResponse,
  },
  "GET /api/v1/safety/check-ins/:checkInId": {
    summary: "Read one check-in (self ∨ supervisor; 404 on deny)",
    response: M20SafetyCheckInResponse,
  },
  "PATCH /api/v1/safety/check-ins/:checkInId": {
    summary: "Amend within the 5-minute grace (supersedes, never mutates)",
    body: M20AmendCheckInBody,
    response: M20SafetyCheckInResponse,
  },
  "GET /api/v1/safety/check-ins/me/today": {
    summary: "The clinician's own day: obligations + posted check-ins",
    query: M20CheckInListQuery,
    response: M20SafetyMyDayResponse,
  },

  // sos.routes.ts (rows 5-11)
  "POST /api/v1/safety/sos": {
    summary: "The SOS press (no idempotency key; coordinates optional, M20-F16)",
    body: M20RaiseSosBody,
    response: M20RaiseSosResponse,
  },
  "POST /api/v1/safety/sos/:sosAlertId/cancel": {
    summary:
      "The D5 mid-visit cancel (biometric). A REJECTED cancel is a 200 carrying `cancel_attempted_but_rejected`, never a 4xx — an error would tell a hostile actor holding the device that their tap did something (§4.1 #6)",
    body: M20CancelSosBody,
    response: M20CancelSosResponse,
  },
  "POST /api/v1/safety/sos/:sosAlertId/acknowledge": {
    summary: "A responder acknowledges (ack row on the same tx)",
    body: M20AcknowledgeSosBody,
    response: M20SafetySosAlertResponse,
  },
  "POST /api/v1/safety/sos/:sosAlertId/resolve": {
    summary: "Resolve, or convert into an incident (dispatches on the flag)",
    body: M20ResolveSosBody,
    response: M20SafetySosAlertResponse,
  },
  "GET /api/v1/safety/sos/active": {
    summary: "The active-SOS board tile (registered before :sosAlertId)",
    response: M20ActiveSosResponse,
  },
  "GET /api/v1/safety/sos/:sosAlertId": {
    summary: "Alert detail with §2.2.2 ledger + §2.2.6 acknowledgments",
    response: M20SafetySosAlertResponse,
  },
  "GET /api/v1/safety/sos/:sosAlertId/location-stream": {
    summary: "The D6 coordinate stream (own permission + warn-audit; ≥40-char reason once closed)",
    query: M20LocationStreamQuery,
    response: M20SosLocationStreamResponse,
  },
  // terminus.routes.ts (GAP-032) - the SOS emergency terminus read surfaces
  "GET /api/v1/safety/sos/:sosAlertId/psap": {
    summary:
      "The tenant-curated PSAP administrative line for an alert at the emergency terminus (409 otherwise); the static 911 line is always shown by the client",
    response: Type.Object({
      sosAlertId: Type.String(),
      emergencyLine: Type.String(),
      psap: Type.Union([
        Type.Object({
          jurisdictionId: Type.String(),
          name: Type.String(),
          psapName: Type.String(),
          phone: Type.String(),
          secondaryPhone: Type.Union([Type.String(), Type.Null()]),
          verifiedAt: Type.String(),
          stale: Type.Boolean(),
        }),
        Type.Null(),
      ]),
      reason: Type.Union([
        Type.Literal("resolved"),
        Type.Literal("none"),
        Type.Literal("unavailable"),
        Type.Literal("pending"),
      ]),
    }),
  },
  "GET /api/v1/safety/sos/:sosAlertId/terminus": {
    summary:
      "Ledger status of each emergency-terminus effect (ops page, contact call, PSAP resolution); reason codes only, never a number",
    response: Type.Object({
      sosAlertId: Type.String(),
      actions: Type.Array(
        Type.Object({
          actionKind: Type.String(),
          loopIteration: Type.Integer(),
          attemptNo: Type.Integer(),
          status: Type.String(),
          outcomeCode: Type.Union([Type.String(), Type.Null()]),
          settledAt: Type.Union([Type.String(), Type.Null()]),
        }),
      ),
    }),
  },
  "GET /api/v1/safety/admin/terminus-readiness": {
    summary:
      "Can this deployment actually page ops, place the contact call and resolve a PSAP? Degraded while the pager is unbound or terminus work is stuck",
    response: Type.Object({
      opsPagerBound: Type.Boolean(),
      contactCallerBound: Type.Boolean(),
      contactDialEnabled: Type.Boolean(),
      psapReaderBound: Type.Boolean(),
      stuckActionCount: Type.Integer(),
      degraded: Type.Boolean(),
      degradedReasons: Type.Array(Type.String()),
    }),
  },

  // incidents.routes.ts (rows 12-17)
  "POST /api/v1/safety/incidents": {
    summary:
      "Open a draft incident (affectedClinicianMembershipId is the one caller-named membership)",
    body: M20CreateIncidentBody,
    response: M20SafetyIncidentResponse,
  },
  "GET /api/v1/safety/incidents": {
    summary: "The review queue (narrowed to own incidents without oversight)",
    query: M20IncidentListQuery,
    response: M20SafetyIncidentPageResponse,
  },
  "GET /api/v1/safety/incidents/:incidentId": {
    summary: "One incident (narrative is a cipher until a decipher is bound)",
    response: M20SafetyIncidentResponse,
  },
  "PATCH /api/v1/safety/incidents/:incidentId": {
    summary: "Edit a draft (the draft qualifier runs in the transaction)",
    body: M20PatchIncidentBody,
    response: M20SafetyIncidentResponse,
  },
  "POST /api/v1/safety/incidents/:incidentId/submit": {
    summary: "Submit for review (oshaReportable:true needs the signed-off pair)",
    body: M20SubmitIncidentBody,
    response: M20SafetyIncidentResponse,
  },
  "POST /api/v1/safety/incidents/:incidentId/state": {
    summary:
      "The supervisor state machine (§2.2.3) — `reopened` re-enters review on the SAME row, because a second row would break the workers-comp timeline an insurer reads (§4.1 #16)",
    body: M20TransitionIncidentBody,
    response: M20SafetyIncidentResponse,
  },
  "POST /api/v1/safety/incidents/:incidentId/osha-signoff": {
    summary: "D9 OSHA-equivalent sign-off (step-up; state code + reporting-window clock)",
    body: M20OshaSignoffBody,
    response: M20SafetyIncidentResponse,
  },

  // admin.routes.ts (rows 18-25)
  "GET /api/v1/safety/policy": {
    summary:
      "The effective policy — §2.2.4's `asOf` is the REPLAY arm: a 2031 review of a 2026 incident has to read the 2026 thresholds, and reading today's would turn a policy that tightened into a regression that never happened (§4.1 #18)",
    query: M20PolicyQuery,
    response: M20SafetyPolicyEffectiveResponse,
  },
  "PATCH /api/v1/safety/policy": {
    summary: "Edit the policy (step-up; editReason ≥30; a NEW version row)",
    body: M20PatchPolicyBody,
    response: M20SafetyPolicyEffectiveResponse,
  },
  "GET /api/v1/safety/supervisor-subscriptions": {
    summary:
      "Who watches whom (§2.2.5 / D8) — dashboard VISIBILITY is RBAC+ABAC and deliberately independent: a supervisor may SEE a board she is not paged for, and D8 exists because the inverse (visible to everyone, paged by nobody) is the §7.8 failure (§4.1 #20)",
    query: M20SubscriptionListQuery,
    response: M20SafetySubscriptionPageResponse,
  },
  "POST /api/v1/safety/supervisor-subscriptions": {
    summary: "Add a subscription (scope-selector pairing re-checked in service)",
    body: M20CreateSubscriptionBody,
    response: M20SafetySubscriptionResponse,
  },
  "DELETE /api/v1/safety/supervisor-subscriptions/:subscriptionId": {
    summary: "Deactivate (always succeeds; reports coverageGapsCreated)",
    response: M20DeleteSubscriptionResponse,
  },
  "GET /api/v1/safety/high-risk-areas": {
    summary:
      "The advisory polygons in force — `includeExpired` defaults FALSE so the pre-visit advisory never surfaces a polygon retired last winter; the editor asks for history explicitly (§4.1 #23)",
    query: M20HighRiskAreaListQuery,
    response: M20SafetyHighRiskAreaPageResponse,
  },
  "POST /api/v1/safety/high-risk-areas": {
    summary: "Draw an advisory polygon (M20-F07: ring validity in app code, no PostGIS)",
    body: M20CreateHighRiskAreaBody,
    response: M20SafetyHighRiskAreaResponse,
  },
  "PATCH /api/v1/safety/high-risk-areas/:areaId": {
    summary: "Edit or retire an area (retire is effectiveTo, never a delete)",
    body: M20PatchHighRiskAreaBody,
    response: M20SafetyHighRiskAreaResponse,
  },

  // dashboard.routes.ts (rows 26-29)
  "GET /api/v1/safety/dashboard": {
    summary: "The supervisor live-awareness board (no coordinate; own row without oversight)",
    query: M20DashboardQuery,
    response: M20SafetyDashboardResponse,
  },
  "GET /api/v1/safety/consent": {
    summary: "The clinician's own consent surface (membership from the session)",
    query: M20ConsentQuery,
    response: M20SafetyConsentSurfaceResponse,
  },
  "POST /api/v1/safety/consent/grant": {
    summary: "Grant one consent purpose (three are separately grantable, M20-F16)",
    body: M20GrantConsentBody,
    response: M20SafetyConsentResponse,
  },
  "POST /api/v1/safety/consent/revoke": {
    summary:
      "Revoke one purpose — writes `revoked`, never `expired`: the rotation sweep owns the second, and a coercion review reads exactly that difference (§2.2.8, §4.1 #29)",
    body: M20RevokeConsentBody,
    response: M20SafetyConsentResponse,
  },
});

// ── M21 Supplies, DME & Comfort Kits (37 routes) ────────────────────────────────────────────────────
Object.assign(ROUTE_ENRICHMENTS, {
  // supply-requests.routes.ts — §4.1 rows 1–10 (the §2.2 fulfillment machine)
  "POST /api/v1/supplies/supply-requests": {
    summary: "Create a supply / DME / comfort-kit request (freezes the D4 routing record; 201)",
    body: M21CreateSupplyRequestBody,
    response: M21CreateSupplyRequestResultSchema,
  },
  "GET /api/v1/supplies/supply-requests": {
    summary:
      "The supply-team worklist — cursor-paginated; `openOnly` narrows to the §2.2 non-terminal set, which is the dashboard's default view (§4.1 #2)",
    query: M21ListSupplyRequestsQuery,
    response: M21SupplyRequestListResponseSchema,
  },
  "GET /api/v1/supplies/supply-requests/:supplyRequestId": {
    summary: "Request detail (D13 delivery text + frozen D4 routing record)",
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/assign-vendor": {
    summary: "D4 vendor override (recorded on top of the ladder trace; If-Match)",
    body: M21AssignVendorBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/mark-ordered": {
    summary:
      "Vendor accepted (PO reference; optional vendorQuotedTotalCents accrues the quote and emits invoice_accrued, GAP-063; If-Match)",
    body: M21MarkOrderedBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/vendor-invoice": {
    summary:
      "GAP-063 / D16 — record the vendor's actual invoice against the accrued quote (signed variance; emits invoice_reconciled once; 409 when never accrued or already reconciled; If-Match)",
    body: M21RecordVendorInvoiceBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/mark-in-transit": {
    summary: "Record shipment identifiers (If-Match)",
    body: M21MarkInTransitBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/mark-delivered": {
    summary: "D7 courier attestation (deliveredBy stamped from session; If-Match)",
    body: M21MarkDeliveredBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/caregiver-signature": {
    summary:
      "M21's own caregiver-signature capture (F-193, #248) — not a status transition, no outbox emission, refuses a second capture (If-Match)",
    body: M21CaptureCaregiverSignatureBody,
    response: M21SupplyRequestDetailSchema,
  },
  "PUT /api/v1/supplies/supply-requests/:supplyRequestId/coverage-determination": {
    summary:
      "COP27 (42 CFR 418.24(c)) — set/change a dme/supply request's hospice coverage determination (reason required when not covered; kit kinds refused; If-Match)",
    body: M21SetCoverageDeterminationBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/confirm-received": {
    summary: "Caregiver/clinician confirms receipt (If-Match)",
    body: M21ConfirmReceivedBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/cancel": {
    summary: "Cancel (service picks the immediate vs two-phase edge; If-Match)",
    body: M21CancelRequestBody,
    response: M21SupplyRequestDetailSchema,
  },
  "POST /api/v1/supplies/supply-requests/:supplyRequestId/return": {
    summary: "Initiate an equipment return (the DME pickup path; If-Match)",
    body: M21ReturnRequestBody,
    response: M21SupplyRequestDetailSchema,
  },

  // catalog.routes.ts — §4.1 rows 11–19 (D11 SKU catalog + §2.3 kit templates)
  "GET /api/v1/supplies/supply-items": {
    summary:
      "The D11 SKU catalog — the platform rows UNION the tenant overlay, one browsable list (§4.1 #11)",
    query: M21ListSupplyItemsQuery,
    response: M21SupplyItemListResponseSchema,
  },
  "POST /api/v1/supplies/supply-items": {
    summary: "Create a canonical HCPCS-keyed SKU (PLATFORM-ONLY; 201)",
    body: M21CreateSupplyItemBody,
    response: M21SupplyItemViewSchema,
  },
  "GET /api/v1/supplies/supply-items/:id": {
    summary: "One SKU (platform or overlay; disjoint id space)",
    response: M21SupplyItemViewSchema,
  },
  "POST /api/v1/supplies/supply-items/:id/retire": {
    summary: "Retire a canonical SKU (effective-dating, PLATFORM-ONLY)",
    body: M21RetireSupplyItemBody,
    response: M21SupplyItemViewSchema,
  },
  "POST /api/v1/supplies/tenant-supply-items": {
    summary: "Create a tenant-local non-billable item (D11 overlay; 201)",
    body: M21UpsertTenantSupplyItemBody,
    response: M21SupplyItemViewSchema,
  },
  "PUT /api/v1/supplies/tenant-supply-items/:id": {
    summary: "Edit a tenant-local overlay item (§4.1 #16)",
    body: M21UpsertTenantSupplyItemBody,
    response: M21SupplyItemViewSchema,
  },
  "GET /api/v1/supplies/comfort-kit-templates": {
    summary: "Comfort-kit templates (D3 floor row included by default)",
    query: M21ListTemplatesQuery,
    response: M21ComfortKitTemplateListResponseSchema,
  },
  "POST /api/v1/supplies/comfort-kit-templates": {
    summary: "Author a tenant template (D3 four-medication floor validated first; 201)",
    body: M21CreateTemplateBody,
    response: M21ComfortKitTemplateViewSchema,
  },
  "PUT /api/v1/supplies/comfort-kit-templates/:templateId": {
    summary: "Supersede a template (INSERTS a new row via replaces_template_id)",
    body: M21SupersedeTemplateBody,
    response: M21ComfortKitTemplateViewSchema,
  },

  // comfort-kits.routes.ts — §4.1 rows 20–27 + the DEA §1304 perpetual log / retriever / unreturnable edges
  "POST /api/v1/supplies/comfort-kit-dispatches": {
    summary: "Dispatch a comfort kit (§2.5 five refusals + DEA outbound log, one tx; step-up; 201)",
    body: M21CreateDispatchBody,
    response: M21DispatchDetailSchema,
  },
  "GET /api/v1/supplies/comfort-kit-dispatches": {
    summary:
      "Dispatch list — per patient, per Location, or per IPU room for the D17 stock-kit view (§4.1 #21)",
    query: M21ListDispatchesQuery,
    response: M21DispatchListResponseSchema,
  },
  "GET /api/v1/supplies/comfort-kit-dispatches/:dispatchId": {
    summary: "Dispatch detail with the full per-line DEA 1304 manifest",
    response: M21DispatchDetailSchema,
  },
  "POST /api/v1/supplies/comfort-kit-dispatches/:dispatchId/deploy-at-patient": {
    summary: "Mark the kit physically at the patient (event M13 builds deployments from; If-Match)",
    body: M21DeployAtPatientBody,
    response: M21DispatchDetailSchema,
  },
  "GET /api/v1/supplies/comfort-kit-dispatches/:dispatchId/perpetual-log": {
    summary: "§8.1 DEA 21 CFR §1304 perpetual log for one kit",
    response: M21PerpetualLogViewSchema,
  },
  "POST /api/v1/supplies/comfort-kit-returns": {
    summary: "Open a return obligation (refused before M13 acks the deployment; 201)",
    body: M21CreateReturnBody,
    response: M21ComfortKitReturnDetailSchema,
  },
  "GET /api/v1/supplies/comfort-kit-returns": {
    summary:
      "The reconciliation worklist — OLDEST due first, with `daysOverdue` computed at read time from `return_due_at` (§4.1 #25)",
    query: M21ListReturnsQuery,
    response: M21ComfortKitReturnListResponseSchema,
  },
  "GET /api/v1/supplies/comfort-kit-returns/:returnId": {
    summary: "Return detail with per-line accounting + disposal record",
    response: M21ComfortKitReturnDetailSchema,
  },
  "POST /api/v1/supplies/comfort-kit-returns/:returnId/assign-retriever": {
    summary: "Assign the supply-team member who will physically retrieve (If-Match)",
    body: M21AssignRetrieverBody,
    response: M21ComfortKitReturnDetailSchema,
  },
  "POST /api/v1/supplies/comfort-kit-returns/:returnId/reconcile": {
    summary:
      "Reconcile (D8 discrepancy COMPUTED, never accepted; SoD predicate + step-up; If-Match)",
    body: M21ReconcileReturnBody,
    response: M21ReconcileReturnResultSchema,
  },
  "POST /api/v1/supplies/comfort-kit-returns/:returnId/declare-unreturnable": {
    summary: "§2.6 90-day assumption of loss (attested reason; step-up; If-Match)",
    body: M21DeclareUnreturnableBody,
    response: M21ComfortKitReturnDetailSchema,
  },

  // operations.routes.ts — §4.1 rows 28–34 (D4 vendor-routing ladder + D5 par-stock shelf)
  "GET /api/v1/supplies/vendor-routing-rules": {
    summary: "The D4 routing ladder (most-specific first; platform floor + overlay)",
    query: M21ListRoutingRulesQuery,
    response: M21VendorRoutingRuleListResponseSchema,
  },
  "POST /api/v1/supplies/vendor-routing-rules": {
    summary: "Author a routing rule (platform scope refused; 201)",
    body: M21UpsertRoutingRuleBody,
    response: M21VendorRoutingRuleViewSchema,
  },
  "PUT /api/v1/supplies/vendor-routing-rules/:ruleId": {
    summary: "Edit a routing rule (§4.1 #30)",
    body: M21UpsertRoutingRuleBody,
    response: M21VendorRoutingRuleViewSchema,
  },
  "DELETE /api/v1/supplies/vendor-routing-rules/:ruleId": {
    summary: "Retire a routing rule (is_active=false; NOT a delete — history must resolve)",
    response: M21VendorRoutingRuleViewSchema,
  },
  "GET /api/v1/supplies/par-stock": {
    summary: "Hub shelf with DERIVED severity band (ok/below_threshold/critical_low/depleted)",
    query: M21ListParStockQuery,
    response: M21ParStockListResponseSchema,
  },
  "PUT /api/v1/supplies/par-stock/:parStockId": {
    summary: "Edit par thresholds (ordering mirrored at boundary; If-Match)",
    body: M21UpdateParStockBody,
    response: M21ParStockViewSchema,
  },
  "POST /api/v1/supplies/par-stock/observe": {
    summary: "Record an on-hand count (SETS the shelf, never adjusts; §2.7 pure rule)",
    body: M21ObserveParStockBody,
    response: M21ParStockViewSchema,
  },
});

// M25 Remittance & Denials — FULL enrichment (all 31 routes). Later Object.assign wins, so this
// supersedes the earlier partial M25 block and drives the module's unenriched deficit to 0.
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/remittance/claimmd-era": {
    summary:
      "Tenant- and provider-scoped aggregate list of Claim.MD ERA stages for nonposting review",
    query: M25ClaimMdEraReviewQuerySchema,
    response: M25ClaimMdEraReviewPageSchema,
  },
  "GET /api/v1/remittance/claimmd-era/:id": {
    summary: "Authorized nonposting detail for one tenant-owned Claim.MD ERA stage",
    response: M25ClaimMdEraReviewDetailSchema,
  },
  "GET /api/v1/remittance/claimmd-era/:id/matching": {
    summary: "Nonposting matching review based only on verified original submission evidence",
    response: M25ClaimMdEraMatchReviewSchema,
  },
  "GET /api/v1/remittance/claimmd-era/:id/matching/claims/:claimIndex/candidates": {
    summary:
      "Bounded tenant/provider-scoped historical submission candidates for nonposting reviewer matching",
    response: M25ClaimMdEraHistoricalCandidatesSchema,
  },
  "POST /api/v1/remittance/claimmd-era/:id/matching/claims/:claimIndex/decision": {
    summary:
      "Append a reviewer confirmation for an already verified source claim identity; no financial effects",
    body: M25ClaimMdEraMatchDecisionRequestSchema,
    response: M25ClaimMdEraMatchDecisionResultSchema,
  },
  "POST /api/v1/remittance/claimmd-era/:id/financial-review/decision": {
    summary:
      "Append a nonposting financial-review decision; does not allocate, reconcile, or post funds",
    body: M25ClaimMdEraFinancialReviewDecisionRequestSchema,
    response: M25ClaimMdEraFinancialReviewDecisionResultSchema,
  },
  "GET /api/v1/remittance/claimmd-era/:id/posting-history": {
    summary:
      "Tenant- and provider-scoped immutable Claim.MD posting approval and execution history",
    response: M25ClaimMdEraPostingHistorySchema,
  },
  "POST /api/v1/remittance/claimmd-era/:id/posting-plan": {
    summary:
      "Generate or retrieve the current server-calculated, nonposting Claim.MD financial plan",
    response: M25ClaimMdEraPostingPlanSchema,
  },
  "POST /api/v1/remittance/claimmd-era/:id/posting-plans/:planId/approval": {
    summary: "Record a separate approval for one exact eligible Claim.MD posting plan",
    body: M25ClaimMdEraPostingActionRequestSchema,
    response: M25ClaimMdEraPostingApprovalResultSchema,
  },
  "POST /api/v1/remittance/claimmd-era/:id/posting-plans/:planId/execution": {
    summary:
      "Execute one current approved Claim.MD plan through the controlled M25 transaction core",
    body: M25ClaimMdEraPostingActionRequestSchema,
    response: M25ClaimMdEraPostingActionResultSchema,
  },
  // ── remittance.routes.ts (§4.1 routes 1-8) ────────────────────────────────────────────────────
  "GET /api/v1/remittance/advices": {
    summary: "Remittance advices (835 headers, cursor-paginated, §4.12)",
    query: M25ListQuerySchema,
    response: M25RemittanceAdviceSummaryPageSchema,
  },
  "GET /api/v1/remittance/advices/:id": {
    summary: "Remittance advice detail (835 header, §4.1)",
    response: M25RemittanceAdviceSummarySchema,
  },
  "POST /api/v1/remittance/advices/:id/replay": {
    summary: "Queue a remittance advice for re-parse/replay (§4.1)",
    response: M25ReplayQueuedResponseSchema,
  },
  "GET /api/v1/remittance/lines": {
    summary: "Remittance service lines (cursor-paginated, §4.12)",
    query: M25ListQuerySchema,
    response: M25RemittanceLineSummaryPageSchema,
  },
  "GET /api/v1/remittance/lines/:id": {
    summary: "Remittance service line detail (§4.1)",
    response: M25RemittanceLineSummarySchema,
  },
  "GET /api/v1/remittance/unmatched": {
    summary: "Unmatched remittance lines awaiting manual match (cursor-paginated, §4.1)",
    query: M25ListQuerySchema,
    response: M25RemittanceLineSummaryPageSchema,
  },
  "POST /api/v1/remittance/lines/:id/manual-match": {
    summary: "Manually match a remittance line to a claim (§4.1)",
    body: M25ManualMatchRequestSchema,
    response: M25ManualMatchResponseSchema,
  },
  "POST /api/v1/remittance/adjustments/:id/override": {
    summary: "Override an adjustment's taxonomy classification (step-up, §4.1)",
    body: M25AdjustmentOverrideRequestSchema,
    response: M25AdjustmentOverrideResponseSchema,
  },

  // ── denials.routes.ts (§4.1 routes 9-18) ──────────────────────────────────────────────────────
  "GET /api/v1/denials": {
    summary: "Denial worklist (cursor-paginated, §4.12)",
    query: M25ListQuerySchema,
    response: M25DenialWorklistPageSchema,
  },
  "GET /api/v1/denials/:id": {
    summary: "Denial case detail (§4.1)",
    response: M25DenialWorklistItemSchema,
  },
  "PATCH /api/v1/denials/:id/assign": {
    summary: "Assign a denial case to a membership (§4.1)",
    body: M25DenialAssignRequestSchema,
    response: M25VersionedResultSchema,
  },
  "PATCH /api/v1/denials/:id/escalate": {
    summary: "Escalate a denial case (§4.1)",
    body: M25DenialEscalateRequestSchema,
    response: M25VersionedResultSchema,
  },
  "PATCH /api/v1/denials/:id/resolve": {
    summary: "Resolve a denial case (§4.1)",
    body: M25DenialResolveRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/denials/:id/close-write-off": {
    summary: "Close a denial case as a write-off (step-up, §4.1)",
    body: M25DenialCloseWriteOffRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/denials/:id/reopen": {
    summary: "Reopen a closed denial case (§4.1)",
    body: M25DenialReopenRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/denials/:id/appeals": {
    summary:
      "Open an appeal against a denial case (§4.1); refused with 409 ROUTE_IS_REOPENING when the routing rules send the denial to a MAC reopening, and with 422 PAYER_IS_MEDICAID when the denied remittance is Medicaid (Medicare tiers do not apply)",
    body: M25AppealCreateRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/denials/:id/appeals/override": {
    summary:
      "Appeal a denial the routing rules send to a MAC reopening, with an audited reason (milestone 3); a Medicaid denial is still refused with 422 PAYER_IS_MEDICAID",
    body: M25AppealOverrideRequestSchema,
    response: M25VersionedResultSchema,
    status: 201,
  },

  // ── adr.routes.ts (hospice ADR/TPE/QIC PRD, milestone 2a) ───────────────────────────────────────
  "GET /api/v1/adrs": {
    summary: "ADR worklist, soonest response due first",
    response: M25AdrPageSchema,
  },
  "GET /api/v1/adrs/:id": {
    summary: "ADR case detail with its due-date derivation and event timeline",
    response: M25AdrDetailSchema,
  },
  "POST /api/v1/adrs": {
    summary:
      "Log an additional documentation request; the response due date is derived from the MAC rule",
    body: M25AdrCreateRequestSchema,
    response: M25AdrVersionedResultSchema,
    status: 201,
  },
  "POST /api/v1/adrs/:id/transition": {
    summary: "Move an ADR through assembly, review, withdrawal or a missed response (If-Match)",
    body: M25AdrTransitionRequestSchema,
    response: M25AdrVersionedResultSchema,
  },
  // Milestone 2b — the response packet.
  "POST /api/v1/adrs/:id/documents": {
    summary: "Attach an M22 document to the ADR response (appeal enclosure rules; If-Match)",
    body: M25AdrAttachDocumentRequestSchema,
    response: M25AdrVersionedResultSchema,
  },
  "DELETE /api/v1/adrs/:id/documents/:documentId": {
    summary: "Detach a document from the ADR response while it is in assembly (If-Match)",
    response: M25AdrVersionedResultSchema,
  },
  "PUT /api/v1/adrs/:id/checklist/:key": {
    summary: "Set one documentation checklist item while the ADR is in assembly (If-Match)",
    body: M25AdrChecklistRequestSchema,
    response: M25AdrVersionedResultSchema,
  },
  "POST /api/v1/adrs/:id/sign-off": {
    summary: "Sign off the packet; the reviewer must differ from who sent it to review (If-Match)",
    response: M25AdrVersionedResultSchema,
  },
  "POST /api/v1/adrs/:id/submit": {
    summary:
      "Record the filed ADR response with its proof of submission: step-up, frozen manifest, retained PDF (If-Match)",
    body: M25AdrSubmitRequestSchema,
    response: M25AdrVersionedResultSchema,
  },
  "GET /api/v1/mac-rules": {
    summary: "The organization's MAC response-window rules",
    response: M25MacRulePageSchema,
  },
  "PUT /api/v1/mac-rules": {
    summary: "Create or update a MAC response-window rule",
    body: M25MacRuleRequestSchema,
    response: M25AdrVersionedResultSchema,
  },

  // ── reopening.routes.ts (hospice ADR/TPE/QIC PRD, milestone 3) ──────────────────────────────────
  "GET /api/v1/reopenings": {
    summary: "MAC reopening worklist, newest first",
    query: M25ReopeningListQuerySchema,
    response: M25ReopeningPageSchema,
  },
  "GET /api/v1/reopenings/:id": {
    summary: "MAC reopening detail with its filing proof and event timeline",
    response: M25ReopeningDetailSchema,
  },
  "POST /api/v1/reopenings": {
    summary:
      "Open a MAC reopening for a denial the routing rules send to one; an ADR it links to becomes a non-response",
    body: M25ReopeningCreateRequestSchema,
    response: M25ReopeningVersionedResultSchema,
    status: 201,
  },
  "PUT /api/v1/reopenings/:id/due": {
    summary: "Record (or clear) the deadline the MAC gave for the reopening (If-Match)",
    body: M25ReopeningDueRequestSchema,
    response: M25ReopeningVersionedResultSchema,
  },
  "POST /api/v1/reopenings/:id/submit": {
    summary:
      "Record the reopening request filed with the MAC and its proof: step-up, frozen once recorded (If-Match)",
    body: M25ReopeningSubmitRequestSchema,
    response: M25ReopeningVersionedResultSchema,
  },
  "POST /api/v1/reopenings/:id/decide": {
    summary: "Record the MAC's decision on a filed reopening (If-Match)",
    body: M25ReopeningDecideRequestSchema,
    response: M25ReopeningVersionedResultSchema,
  },
  "POST /api/v1/reopenings/:id/withdraw": {
    summary: "Withdraw a reopening that has not been decided (If-Match)",
    response: M25ReopeningVersionedResultSchema,
  },
  "POST /api/v1/reopenings/:id/close": {
    summary: "Close a decided reopening (If-Match)",
    response: M25ReopeningVersionedResultSchema,
  },
  // ── adr-readiness.routes.ts (hospice ADR/TPE/QIC PRD, milestone 8a-1; advisory, gates nothing) ──
  "GET /api/v1/adrs/:id/readiness": {
    summary:
      "Documentation readiness: the deterministic gap view (no model) plus the latest stored advisory review",
    response: M25AdrReadinessViewSchema,
  },
  "POST /api/v1/adrs/:id/readiness/reviews": {
    summary:
      "Request an advisory readiness review; with the AI check unavailable the review is recorded as such and nothing else changes",
    response: M25AdrReadinessRequestResultSchema,
    status: 201,
  },
  "POST /api/v1/adrs/:id/readiness/findings/:findingId/disposition": {
    summary: "Acknowledge, dismiss or dispute an advisory readiness finding",
    body: M25AdrReadinessDispositionRequestSchema,
    response: M25AdrReadinessDispositionResultSchema,
  },
  // ── medical-review-report.routes.ts (hospice ADR/TPE/QIC PRD, milestone 9a-2; figures only, no target or benchmark) ──
  "GET /api/v1/medical-review/report": {
    summary:
      "Leadership medical-review report for a window: ADR, denial, appeal, reopening, TPE, audit and playbook-coverage figures with change against the previous equal period",
    query: M25MedicalReviewReportQuerySchema,
    response: M25MedicalReviewReportSchema,
  },
  // ── playbook.routes.ts (hospice ADR/TPE/QIC PRD, milestone 9a-1; organization-authored guidance, gates nothing) ──
  "GET /api/v1/playbooks": {
    summary: "The organization's denial playbooks and which version is published (none are seeded)",
    response: M25PlaybookListSchema,
  },
  "GET /api/v1/playbooks/:id": {
    summary: "One playbook with every version, newest first",
    response: M25PlaybookDetailSchema,
  },
  "POST /api/v1/playbooks": {
    summary:
      "Write a playbook for one denial reason (code kind, code, optional MAC) as its first draft; a source note is required",
    body: M25PlaybookCreateRequestSchema,
    response: M25PlaybookCreatedSchema,
    status: 201,
  },
  "POST /api/v1/playbooks/:id/versions": {
    summary: "Start a new draft version of a playbook (one draft at a time)",
    body: M25PlaybookContentRequestSchema,
    response: M25PlaybookDraftCreatedSchema,
    status: 201,
  },
  "PATCH /api/v1/playbook-versions/:id": {
    summary: "Edit a draft version (If-Match); a published version is never edited",
    body: M25PlaybookContentRequestSchema,
    response: M25PlaybookVersionResultSchema,
  },
  "POST /api/v1/playbook-versions/:id/publish": {
    summary:
      "Publish a draft (If-Match); someone other than the author must publish, and the previous version is retired",
    response: M25PlaybookPublishResultSchema,
  },
  "POST /api/v1/playbook-versions/:id/retire": {
    summary: "Retire a published version (If-Match)",
    response: M25PlaybookVersionResultSchema,
  },
  "GET /api/v1/denials/:id/playbook": {
    summary:
      "The published playbook that applies to this denial with its step ticks, or playbook null when the organization has not written one",
    response: M25DenialPlaybookViewSchema,
  },
  "PUT /api/v1/denials/:id/playbook-steps/:stepKey": {
    summary:
      "Tick a playbook step on this denial (advisory; changes no case state); versionId must be the version now in force (409 otherwise)",
    body: M25PlaybookStepRequestSchema,
    response: M25PlaybookStepResultSchema,
  },
  // ── audit-request.routes.ts / later-tier.routes.ts / case-view.routes.ts (hospice ADR/TPE/QIC PRD, milestone 7a-1) ──
  "GET /api/v1/audit-requests": {
    summary: "RAC / UPIC / SMRC audit request worklist, newest first",
    query: M25AuditListQuerySchema,
    response: M25AuditPageSchema,
  },
  "GET /api/v1/audit-requests/:id": {
    summary: "Audit request detail: claims, recorded deadlines and history",
    response: M25AuditDetailSchema,
  },
  "POST /api/v1/audit-requests": {
    summary:
      "Log an audit request for one or many claims; the authority is a label only and no due date is computed",
    body: M25AuditCreateRequestSchema,
    response: M25AuditVersionedResultSchema,
    status: 201,
  },
  "PATCH /api/v1/audit-requests/:id": {
    summary: "Edit an open audit request's intake facts or its ADR / denial link (If-Match)",
    body: M25AuditPatchRequestSchema,
    response: M25AuditVersionedResultSchema,
  },
  "POST /api/v1/audit-requests/:id/claims": {
    summary: "Add a claim to an open audit request (If-Match; bumps the request version)",
    body: M25AuditClaimRequestSchema,
    response: M25AuditVersionedResultSchema,
    status: 201,
  },
  "DELETE /api/v1/audit-requests/:id/claims/:claimId": {
    summary:
      "Remove a claim from an open audit request (If-Match; the removal is kept in the trail)",
    response: M25AuditVersionedResultSchema,
  },
  "POST /api/v1/audit-requests/:id/state": {
    summary: "Move an audit request forward, or withdraw it (If-Match)",
    body: M25AuditMoveRequestSchema,
    response: M25AuditVersionedResultSchema,
  },
  "GET /api/v1/audit-requests/:id/recorded-deadlines": {
    summary: "Deadlines typed from a notice for this audit request, each with its source note",
    response: M25RecordedDeadlinePageSchema,
  },
  "POST /api/v1/audit-requests/:id/recorded-deadlines": {
    summary:
      "Record a due date typed from a notice (the source note is required; no CMS date is computed)",
    body: M25RecordedDeadlineRequestSchema,
    response: M25RecordedDeadlineResultSchema,
    status: 201,
  },
  "PATCH /api/v1/audit-requests/:id/recorded-deadlines/:deadlineId": {
    summary: "Correct a recorded deadline until it is satisfied (If-Match)",
    body: M25RecordedDeadlinePatchSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  "POST /api/v1/audit-requests/:id/recorded-deadlines/:deadlineId/satisfy": {
    summary: "Mark a recorded deadline satisfied (If-Match)",
    body: M25RecordedDeadlineSatisfyRequestSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  "GET /api/v1/appeals/:id/later-tier": {
    summary:
      "Later-tier (ALJ / Council / federal court) facts, the window-not-confirmed flag and recorded deadlines",
    response: M25LaterTierViewSchema,
  },
  "PUT /api/v1/appeals/:id/later-tier/detail": {
    summary:
      "Record the authority reference, amount in controversy (stored only), hearing facts, disposition label and counsel filing (If-Match 0 creates)",
    body: M25TierDetailRequestSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  "GET /api/v1/appeals/:id/recorded-deadlines": {
    summary: "Deadlines typed from a notice for this appeal case, each with its source note",
    response: M25RecordedDeadlinePageSchema,
  },
  "POST /api/v1/appeals/:id/recorded-deadlines": {
    summary:
      "Record a due date typed from a notice (the source note is required; no CMS date is computed)",
    body: M25RecordedDeadlineRequestSchema,
    response: M25RecordedDeadlineResultSchema,
    status: 201,
  },
  "PATCH /api/v1/appeals/:id/recorded-deadlines/:deadlineId": {
    summary: "Correct a recorded deadline until it is satisfied (If-Match)",
    body: M25RecordedDeadlinePatchSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  "POST /api/v1/appeals/:id/recorded-deadlines/:deadlineId/satisfy": {
    summary: "Mark a recorded deadline satisfied (If-Match)",
    body: M25RecordedDeadlineSatisfyRequestSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  "GET /api/v1/claims/:claimId/case-view": {
    summary:
      "The one case view: ADR, reopening, appeal chain, submission attempts, recorded deadlines and audit requests on one claim (Medicare or Medicaid), with the next deadline",
    response: M25CaseViewSchema,
  },
  "GET /api/v1/denials/:denialCaseId/case-view": {
    summary:
      "The one case view keyed on the denial, so a claim-less commercial denial has one: payer appeal levels, recorded deadlines and (with a claim) the claim timeline, with the next deadline",
    response: M25DenialCaseViewSchema,
  },
  // ── payer-appeal-path.routes.ts / payer-appeal.routes.ts (hospice ADR/TPE/QIC PRD, milestone 12a-1) ──
  "GET /api/v1/payer-appeal-paths": {
    summary: "The organization's payer appeal paths (written by a person; none are seeded)",
    query: M25PayerAppealPathListQuerySchema,
    response: M25PayerAppealPathPageSchema,
  },
  "GET /api/v1/payer-appeal-paths/:id": {
    summary: "One payer appeal path with its levels, source notes and verification",
    response: M25PayerAppealPathViewSchema,
  },
  "POST /api/v1/payer-appeal-paths": {
    summary:
      "Write a draft payer appeal path from a contract or notice (source note required); a second person verifies it",
    body: M25PayerAppealPathRequestSchema,
    response: M25PayerAppealPathVersionedResultSchema,
    status: 201,
  },
  "POST /api/v1/payer-appeal-paths/:id/verify": {
    summary:
      "Verify a draft path as a person other than its author; it becomes active and frozen (If-Match)",
    response: M25PayerAppealPathVersionedResultSchema,
  },
  "POST /api/v1/payer-appeal-paths/:id/retire": {
    summary: "Retire a draft or active path; cases opened under it keep their snapshot (If-Match)",
    response: M25PayerAppealPathVersionedResultSchema,
  },
  "GET /api/v1/denials/:denialCaseId/payer-appeals": {
    summary:
      "A denial's payer appeal levels, the payer's recorded path (or the no-path prompt) and whether a payer appeal may be opened",
    response: M25PayerAppealDenialViewSchema,
  },
  "POST /api/v1/denials/:denialCaseId/payer-appeals": {
    summary:
      "Open a payer appeal level on a non-Medicare denial; a deadline is computed only from a complete path row and a typed notice date",
    body: M25PayerAppealOpenRequestSchema,
    response: M25PayerAppealOpenedSchema,
    status: 201,
  },
  "GET /api/v1/payer-appeals/:id": {
    summary: "One payer appeal level with its deadline derivation, recorded deadlines and decision",
    response: M25PayerAppealCaseViewSchema,
  },
  "PUT /api/v1/payer-appeals/:id/notice": {
    summary:
      "Type the date printed on the notice a level's clock runs from (If-Match); computes the deadline once",
    body: M25PayerAppealNoticeRequestSchema,
    response: M25PayerAppealOpenedSchema,
  },
  "POST /api/v1/payer-appeals/:id/state": {
    summary:
      "Record that a level was submitted, is under review, was decided, closed or withdrawn (If-Match)",
    body: M25PayerAppealMoveRequestSchema,
    response: M25PayerAppealVersionedSchema,
  },
  "GET /api/v1/payer-appeals/:id/recorded-deadlines": {
    summary: "Deadlines typed from a notice for this payer appeal level, each with its source note",
    response: M25RecordedDeadlinePageSchema,
  },
  "POST /api/v1/payer-appeals/:id/recorded-deadlines": {
    summary: "Record a due date typed from a payer notice (the source note is required)",
    body: M25RecordedDeadlineRequestSchema,
    response: M25RecordedDeadlineResultSchema,
    status: 201,
  },
  "PATCH /api/v1/payer-appeals/:id/recorded-deadlines/:deadlineId": {
    summary: "Correct a recorded deadline until it is satisfied (If-Match)",
    body: M25RecordedDeadlinePatchSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  "POST /api/v1/payer-appeals/:id/recorded-deadlines/:deadlineId/satisfy": {
    summary: "Mark a recorded deadline satisfied (If-Match)",
    body: M25RecordedDeadlineSatisfyRequestSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  // ── representative.routes.ts / beneficiary-appeal.routes.ts (hospice ADR/TPE/QIC PRD, milestone 13a) ──
  "GET /api/v1/representative-form-versions": {
    summary:
      "The organization's own appointment form versions (typed by a person with a source note; none are seeded)",
    response: M25RepresentativeFormVersionPageSchema,
  },
  "POST /api/v1/representative-form-versions": {
    summary:
      "Enter an appointment form version exactly as compliance supplies it (source note required; frozen once written)",
    body: M25RepresentativeFormVersionRequestSchema,
    response: M25RepresentativeVersionedResultSchema,
    status: 201,
  },
  "POST /api/v1/representative-form-versions/:id/retire": {
    summary:
      "Retire a form version so new drafts cannot use it; existing appointments keep their checklist (If-Match)",
    response: M25RepresentativeVersionedResultSchema,
  },
  "GET /api/v1/claims/:claimId/representative-appointments": {
    summary:
      "The appointments of representative recorded for the claim's patient, each with a status derived from typed dates only",
    response: M25ClaimAppointmentsSchema,
  },
  "POST /api/v1/claims/:claimId/representative-appointments": {
    summary:
      "Record an appointment of representative as a draft from a claim (patient and provider entity come from the claim); a second person activates it",
    body: M25AppointmentDraftRequestSchema,
    response: M25RepresentativeVersionedResultSchema,
    status: 201,
  },
  "GET /api/v1/representative-appointments/:id": {
    summary:
      "One appointment of representative with its element checklist, signed document and activation record",
    response: M25AppointmentViewSchema,
  },
  "PATCH /api/v1/representative-appointments/:id": {
    summary: "Edit a draft appointment (If-Match); an active appointment can only be revoked",
    body: M25AppointmentPatchRequestSchema,
    response: M25RepresentativeVersionedResultSchema,
  },
  "PUT /api/v1/representative-appointments/:id/document": {
    summary:
      "Attach the signed appointment document: validated against the patient and M22's active version, and the validated version id is stored (If-Match)",
    body: M25AppointmentDocumentRequestSchema,
    response: M25RepresentativeVersionedResultSchema,
  },
  "PUT /api/v1/representative-appointments/:id/elements": {
    summary:
      "Confirm which of the form version's required elements are present on the signed document (If-Match)",
    body: M25AppointmentElementsRequestSchema,
    response: M25RepresentativeVersionedResultSchema,
  },
  "POST /api/v1/representative-appointments/:id/activate": {
    summary:
      "Activate a draft as a person other than the one who recorded it, with a fresh step-up; needs the signed document and every element confirmed (If-Match)",
    response: M25AppointmentActivatedSchema,
  },
  "POST /api/v1/representative-appointments/:id/revoke": {
    summary:
      "Record a revocation (typed date and note); needs a step-up but never a second person (If-Match)",
    body: M25AppointmentRevokeRequestSchema,
    response: M25RepresentativeVersionedResultSchema,
  },
  "GET /api/v1/claims/:claimId/beneficiary-appeals": {
    summary:
      "Appeals the beneficiary or their representative filed on this claim, as recorded by the hospice",
    response: M25ClaimBeneficiaryAppealsSchema,
  },
  "POST /api/v1/claims/:claimId/beneficiary-appeals": {
    summary:
      "Record a beneficiary-filed appeal (ChartWarden records it; it computes no deadline and files nothing)",
    body: M25BeneficiaryAppealIntakeRequestSchema,
    response: M25BeneficiaryAppealVersionedSchema,
    status: 201,
  },
  "GET /api/v1/beneficiary-appeals/:id": {
    summary:
      "One beneficiary appeal with its representative status, documents and recorded deadlines",
    response: M25BeneficiaryAppealViewSchema,
  },
  "PATCH /api/v1/beneficiary-appeals/:id": {
    summary: "Correct a beneficiary appeal record until it is closed or withdrawn (If-Match)",
    body: M25BeneficiaryAppealPatchRequestSchema,
    response: M25BeneficiaryAppealVersionedSchema,
  },
  "POST /api/v1/beneficiary-appeals/:id/state": {
    summary:
      "Record that the hospice is supporting the appeal, that it was decided, closed or withdrawn (If-Match)",
    body: M25BeneficiaryAppealMoveRequestSchema,
    response: M25BeneficiaryAppealVersionedSchema,
  },
  "POST /api/v1/beneficiary-appeals/:id/documents": {
    summary:
      "Attach a document, validated against the claim's patient and admission and M22's active version (If-Match)",
    body: M25BeneficiaryAppealDocumentRequestSchema,
    response: M25BeneficiaryAppealVersionedSchema,
    status: 201,
  },
  "POST /api/v1/beneficiary-appeals/:id/documents/:documentId/remove": {
    summary: "Detach a document from a beneficiary appeal (If-Match)",
    response: M25BeneficiaryAppealVersionedSchema,
  },
  "GET /api/v1/beneficiary-appeals/:id/recorded-deadlines": {
    summary: "Deadlines typed from a notice for this beneficiary appeal, each with its source note",
    response: M25RecordedDeadlinePageSchema,
  },
  "POST /api/v1/beneficiary-appeals/:id/recorded-deadlines": {
    summary:
      "Record a due date typed from a notice (the source note is required; none is computed)",
    body: M25RecordedDeadlineRequestSchema,
    response: M25RecordedDeadlineResultSchema,
    status: 201,
  },
  "PATCH /api/v1/beneficiary-appeals/:id/recorded-deadlines/:deadlineId": {
    summary: "Correct a recorded deadline until it is satisfied (If-Match)",
    body: M25RecordedDeadlinePatchSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  "POST /api/v1/beneficiary-appeals/:id/recorded-deadlines/:deadlineId/satisfy": {
    summary: "Mark a recorded deadline satisfied (If-Match)",
    body: M25RecordedDeadlineSatisfyRequestSchema,
    response: M25RecordedDeadlineResultSchema,
  },
  // ── audit-response.routes.ts (hospice ADR/TPE/QIC PRD, milestone 7a-2) ─────────────────────────────
  "PUT /api/v1/audit-requests/:id/response-items": {
    summary:
      "Replace the response checklist typed from the request letter while the audit request is open for assembly (If-Match; nothing is seeded)",
    body: M25AuditResponseItemsRequestSchema,
    response: M25AuditResponseVersionedResultSchema,
  },
  "POST /api/v1/audit-requests/:id/documents": {
    summary:
      "Attach an M22 document to the audit response under a live claim of the request (appeal enclosure rules; If-Match)",
    body: M25AuditAttachDocumentRequestSchema,
    response: M25AuditResponseVersionedResultSchema,
  },
  "DELETE /api/v1/audit-requests/:id/documents/:documentId": {
    summary: "Detach a document from the audit response while it is in assembly (If-Match)",
    response: M25AuditResponseVersionedResultSchema,
  },
  "POST /api/v1/audit-requests/:id/deadline-none-stated": {
    summary:
      "Attest that the request letter states no due date (only while no deadline is recorded; once made it never changes; If-Match)",
    response: M25AuditResponseVersionedResultSchema,
  },
  "POST /api/v1/audit-requests/:id/sign-off": {
    summary:
      "Sign off the response packet; the reviewer must differ from who sent it to review (If-Match)",
    response: M25AuditResponseVersionedResultSchema,
  },
  "POST /api/v1/audit-requests/:id/submit": {
    summary:
      "Record the filed audit response with its proof of submission: step-up, frozen manifest, retained PDF (If-Match)",
    body: M25AuditSubmitRequestSchema,
    response: M25AuditResponseVersionedResultSchema,
  },
  "GET /api/v1/audit-requests/:id/submission": {
    summary: "Submission attempts of this audit response: status, proof and adapter availability",
    response: M25SubmissionViewSchema,
  },
  "POST /api/v1/audit-requests/:id/submission-receipt": {
    summary:
      "Amend the receipt of a filed audit response: step-up, the original receipt stays frozen (If-Match)",
    body: M25SubmissionReceiptRequestSchema,
    response: M25SubmissionReceiptResultSchema,
  },
  "GET /api/v1/adrs/:id/submission": {
    summary:
      "Submission attempts of this ADR response: status, proof missing, guided checklist and adapter availability",
    response: M25SubmissionViewSchema,
  },
  "POST /api/v1/adrs/:id/submission-receipt": {
    summary:
      "Record (or, once recorded, amend) the receipt of a filing made outside ChartWarden: step-up, frozen once recorded (If-Match)",
    body: M25SubmissionReceiptRequestSchema,
    response: M25SubmissionReceiptResultSchema,
  },
  "POST /api/v1/adrs/:id/submission-cancel": {
    summary:
      "Cancel a submission attempt that is not waiting for its receipt: step-up and a reason; a needs_manual attempt is never cancellable (If-Match)",
    body: M25SubmissionCancelRequestSchema,
    response: M25SubmissionVersionedResultSchema,
  },
  "GET /api/v1/appeals/:id/submission": {
    summary:
      "Submission attempts of this appeal or QIC request: status, proof missing, guided checklist and adapter availability",
    response: M25SubmissionViewSchema,
  },
  "POST /api/v1/appeals/:id/submission-receipt": {
    summary:
      "Record (or, once recorded, amend) the receipt of a filing made outside ChartWarden: step-up, frozen once recorded (If-Match)",
    body: M25SubmissionReceiptRequestSchema,
    response: M25SubmissionReceiptResultSchema,
  },
  "POST /api/v1/appeals/:id/submission-cancel": {
    summary:
      "Cancel a submission attempt that is not waiting for its receipt: step-up and a reason; a needs_manual attempt is never cancellable (If-Match)",
    body: M25SubmissionCancelRequestSchema,
    response: M25SubmissionVersionedResultSchema,
  },
  "GET /api/v1/reopenings/:id/submission": {
    summary:
      "Submission attempts of this reopening request: status, proof missing, guided checklist and adapter availability",
    response: M25SubmissionViewSchema,
  },
  "POST /api/v1/reopenings/:id/submission-receipt": {
    summary:
      "Record (or, once recorded, amend) the receipt of a filing made outside ChartWarden: step-up, frozen once recorded (If-Match)",
    body: M25SubmissionReceiptRequestSchema,
    response: M25SubmissionReceiptResultSchema,
  },
  "POST /api/v1/reopenings/:id/submission-cancel": {
    summary:
      "Cancel a submission attempt that is not waiting for its receipt: step-up and a reason; a needs_manual attempt is never cancellable (If-Match)",
    body: M25SubmissionCancelRequestSchema,
    response: M25SubmissionVersionedResultSchema,
  },
  "GET /api/v1/denials/:id/route": {
    summary:
      "Which path a denial takes (appeal, reopening or undetermined) and the routing rule that decided",
    response: M25DenialRouteSchema,
  },
  "PUT /api/v1/denials/:id/mac-reason-code": {
    summary: "Record the MAC's own reason code on a denial, for example 56900 (If-Match)",
    body: M25MacReasonCodeRequestSchema,
    response: M25ReopeningVersionedResultSchema,
  },
  "GET /api/v1/denial-route-rules": {
    summary: "The organization's denial routing rules",
    response: M25RouteRulePageSchema,
  },
  "PUT /api/v1/denial-route-rules": {
    summary: "Create or update a denial routing rule",
    body: M25RouteRuleRequestSchema,
    response: M25ReopeningVersionedResultSchema,
  },

  // ── tpe.routes.ts (hospice ADR/TPE/QIC PRD, milestone 5) ────────────────────────────────────────
  "GET /api/v1/tpe-programs": {
    summary:
      "TPE programs with current round, the MAC's rate against the threshold, next round and advisory risk",
    query: M25TpeProgramListQuerySchema,
    response: M25TpeProgramPageSchema,
  },
  "GET /api/v1/tpe-programs/:id": {
    summary: "TPE program detail: rounds, sampled claims with their ADR state, warnings, outcome",
    response: M25TpeProgramDetailSchema,
  },
  "POST /api/v1/tpe-programs": {
    summary: "Open a TPE program for a provider entity and MAC (one active program per pair)",
    body: M25TpeProgramCreateRequestSchema,
    response: M25TpeVersionedResultSchema,
    status: 201,
  },
  "POST /api/v1/tpe-programs/:id/rounds": {
    summary:
      "Start the next TPE round (max 3; the previous round needs results); an interval under 45 days is a warning (If-Match on the program)",
    body: M25TpeRoundCreateRequestSchema,
    response: M25TpeRoundCreatedSchema,
    status: 201,
  },
  "PUT /api/v1/tpe-rounds/:id/results": {
    summary:
      "Record the MAC's results letter for a round; the threshold in force is snapshotted on first record (If-Match)",
    body: M25TpeResultsRequestSchema,
    response: M25TpeVersionedResultSchema,
  },
  "PUT /api/v1/tpe-rounds/:id/education": {
    summary: "Record (or clear) the education date and note for a round (If-Match)",
    body: M25TpeEducationRequestSchema,
    response: M25TpeVersionedResultSchema,
  },
  "PUT /api/v1/tpe-rounds/:id/claims/:claimId": {
    summary:
      "Add or update a sampled claim of a round: its ADR link and result (If-Match on the round)",
    body: M25TpeClaimRequestSchema,
    response: M25TpeVersionedResultSchema,
  },
  "POST /api/v1/tpe-programs/:id/outcome": {
    summary:
      "Record the program outcome from the CMS / MAC letter: relief (compliant) or referral with its types (If-Match)",
    body: M25TpeOutcomeRequestSchema,
    response: M25TpeVersionedResultSchema,
  },
  "POST /api/v1/tpe-programs/:id/close": {
    summary: "Close a TPE program; a closed program is frozen by the database (If-Match)",
    response: M25TpeVersionedResultSchema,
  },
  "GET /api/v1/tpe-rules": {
    summary: "The organization's per-MAC TPE exit thresholds (none are seeded)",
    response: M25TpeRulePageSchema,
  },
  "PUT /api/v1/tpe-rules": {
    summary: "Create or update a per-MAC TPE exit threshold with its source and verification day",
    body: M25TpeRuleRequestSchema,
    response: M25TpeVersionedResultSchema,
  },

  // ── qic.routes.ts (hospice ADR/TPE/QIC PRD, milestone 4) ────────────────────────────────────────
  "GET /api/v1/appeals/:id/qic": {
    summary:
      "QIC reconsideration view: cited evidence, the 60-day decision clock with its derivation, and escalation state",
    response: M25QicViewSchema,
  },
  "PATCH /api/v1/appeals/:id/cited-evidence": {
    summary:
      "Set the documentation the redetermination notice named as missing, or attest it named none (draft only; If-Match)",
    body: M25CitedEvidenceRequestSchema,
    response: M25QicVersionedResultSchema,
  },
  "PATCH /api/v1/appeals/:id/qic-clock": {
    summary:
      "Record the date the QIC received the request, or add a late-evidence extension of 0-14 days (If-Match)",
    body: M25QicClockRequestSchema,
    response: M25QicVersionedResultSchema,
  },
  "POST /api/v1/appeals/:id/request-escalation": {
    summary:
      "Record the OMHA escalation request made outside ChartWarden once the QIC's decision date has passed: step-up, frozen once recorded (If-Match)",
    body: M25EscalationRequestSchema,
    response: M25QicVersionedResultSchema,
  },
  "POST /api/v1/appeals/:id/confirm-escalation": {
    summary:
      "Confirm the QIC forwarded the case to OMHA: the reconsideration becomes escalated and an ALJ case opens (If-Match)",
    body: M25EscalationConfirmRequestSchema,
    response: M25QicEscalationConfirmedSchema,
  },

  // ── appeals.routes.ts (§4.1 routes 19-26) ─────────────────────────────────────────────────────
  "GET /api/v1/appeals": {
    summary: "Appeal tracker (cursor-paginated, §4.12)",
    query: M25ListQuerySchema,
    response: M25AppealSummaryPageSchema,
  },
  "GET /api/v1/appeals/:id": {
    summary: "Appeal case detail + event timeline (§4.1)",
    response: M25AppealDetailSchema,
  },
  "PATCH /api/v1/appeals/:id/attach": {
    summary: "Attach a supporting M22 document to an appeal (§4.1)",
    body: M25AppealAttachRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/appeals/:id/submit": {
    summary: "Submit an appeal to the payer (within-deadline + step-up, §4.1)",
    body: M25AppealSubmitRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/appeals/:id/submit-late-good-cause": {
    summary:
      "Submit an appeal past its deadline as a late good-cause filing (redetermination/reconsideration only, step-up, §4.1 / M25-F03)",
    body: M25AppealSubmitLateGoodCauseRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/appeals/:id/decide": {
    summary: "Record the payer's appeal decision (typed outcome, §4.1)",
    body: M25AppealDecideRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/appeals/:id/withdraw": {
    summary: "Withdraw a submitted appeal (§4.1)",
    body: M25AppealWithdrawRequestSchema,
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/appeals/:id/close": {
    summary: "Close a decided/withdrawn appeal case (§4.1)",
    response: M25VersionedResultSchema,
  },

  // ── taxonomy.routes.ts (§4.1 routes 27-28) ────────────────────────────────────────────────────
  "GET /api/v1/taxonomy/carc/:code": {
    summary: "Merged CARC/RARC taxonomy view — M38 floor + tenant overlay (§4.1)",
    response: M25TaxonomyMergedViewSchema,
  },
  "PATCH /api/v1/taxonomy/overlays/:carc": {
    summary: "Patch the tenant CARC taxonomy overlay (§4.1)",
    body: M25TaxonomyOverlayPatchSchema,
    response: M25VersionedResultSchema,
  },

  // ── internal.routes.ts (§4.1 routes 29-31, §17 system-principal seams) ─────────────────────────
  "GET /api/v1/internal/remittance/reader": {
    summary: "Internal RemittanceReader seam — advice by id (§17 system principal)",
    response: M25RemittanceAdviceReaderResponseSchema,
  },
  "GET /api/v1/internal/denials/metrics": {
    summary: "Internal DenialMetricsProvider seam — aging/open aggregates (§17 system principal)",
    response: M25DenialMetricsViewSchema,
  },
  "GET /api/v1/internal/patient-responsibility": {
    summary: "Internal PatientResponsibilityReader seam — PR ledger rows (§17 system principal)",
    response: M25PrLedgerItemsResponseSchema,
  },
  "POST /api/v1/internal/remittance/advices": {
    summary:
      "Receive a raw 835 already staged in the object store; dedups + emits m25.edi.835_received (§17 system principal, WX-PR-012)",
    body: M25ReceiveAdviceRequestSchema,
    response: M25ReceiveAdviceResponseSchema,
  },
});

// M26 Cap Management (§4.1) — full route coverage. A LATER Object.assign than the base M26 block, so
// these entries WIN: every read that returned a bare §4.1 view interface now publishes its response DTO
// (the 8-route deficit), and every write's response is re-pinned to the service VIEW it actually returns
// (not the contracts.* DTO). Bodies are the §4.2 contract schemas the handlers `parse()`; org/actor
// binding is server-side, so no body carries an org/user id. `close` parses no body (params only). The
// three 204 mutations (acknowledge / amend / resolve) carry a body but no response. Queries are read via
// qStr (no TypeBox query schema exists), so none are published.
Object.assign(ROUTE_ENRICHMENTS, {
  // ── cap periods ──
  "GET /api/v1/cap/periods": {
    summary: "List cap periods for the calling tenant — status + methodology (§4.1)",
    response: M26PeriodViewListResponse,
  },
  "POST /api/v1/cap/periods": {
    summary:
      "Open a new cap period (snapshots the platform constant; emits m26.cap.year_opened; §4.1)",
    body: M26OpenCapPeriodRequest,
    response: M26PeriodViewDto,
  },
  "GET /api/v1/cap/periods/:periodId": {
    summary: "Single cap period including methodology lock + status (§4.1)",
    response: M26PeriodViewDto,
  },
  "PATCH /api/v1/cap/periods/:periodId/close": {
    summary: "Close a cap period — active → in_settlement (cap_period_open ABAC; M26-F06; §4.1)",
    response: M26PeriodViewDto,
  },
  "PATCH /api/v1/cap/periods/:periodId/reopen": {
    summary: "Reopen a settled period — step-up required (cap_period_settled ABAC; D12; §4.1)",
    body: M26ReopenCapPeriodRequest,
    response: M26PeriodViewDto,
  },
  "POST /api/v1/cap/periods/:periodId/methodology": {
    summary:
      "Lock the streamlined/proportional methodology — one-time, step-up required (D2/D12; §4.1)",
    body: M26LockMethodologyRequest,
    response: M26PeriodViewDto,
  },
  // ── projections ──
  "GET /api/v1/cap/projections": {
    summary: "Latest projection snapshots (agency + inpatient) for a period (§4.1)",
    response: M26ProjectionViewListResponse,
  },
  "GET /api/v1/cap/projections/agency/:periodId": {
    summary: "Agency-aggregate projection snapshot — utilization + band (§4.1)",
    response: M26ProjectionViewDto,
  },
  "GET /api/v1/cap/projections/patient/:periodId/:patientId": {
    summary: "Per-patient projection snapshot — contribution + band (§4.1)",
    response: M26ProjectionViewDto,
  },
  "GET /api/v1/cap/projections/inpatient/:periodId": {
    summary: "Inpatient (20%) cap utilization — GIP+IRC day count + band (§4.1)",
    response: M26ProjectionViewDto,
  },
  "POST /api/v1/cap/projections/:periodId/recompute": {
    summary: "Force an immediate projection recompute (cap_period_open ABAC; §4.1)",
    response: M26ProjectionViewListResponse,
  },
  // ── accruals ──
  "GET /api/v1/cap/accruals/patient/:periodId/:patientId": {
    summary:
      "Per-patient accrual — paid + outstanding-billed cents, first election, last-paid-through (§4.1)",
    response: M26PatientAccrualViewDto,
  },
  "GET /api/v1/cap/accruals/patient/:periodId/:patientId/lines": {
    summary:
      "Per-patient accrual source lines — cursor-paginated (source kind/id, amount cents, service span; §4.1)",
    query: M26AccrualLinesQuery,
    response: M26AccrualLinePageResponse,
  },
  "GET /api/v1/cap/accruals/inpatient/:periodId": {
    summary: "Inpatient accrual — GIP/IRC/total patient days + inpatient pct for the period (§4.1)",
    response: M26InpatientAccrualViewDto,
  },
  // ── threshold events ──
  "GET /api/v1/cap/threshold-events": {
    summary: "Threshold-event queue — filter by period/scope/band and unacknowledged-only (§4.1)",
    response: M26ThresholdEventViewListResponse,
  },
  "PATCH /api/v1/cap/threshold-events/:eventId/acknowledge": {
    summary:
      "Acknowledge a threshold event — records actor + timestamp (does not clear the breach; 204; §4.1)",
    body: M26AcknowledgeEventRequest,
  },
  // ── dashboard ──
  "GET /api/v1/cap/dashboard": {
    summary:
      "Cap-watch dashboard composite — period + agency/inpatient projection + recent events + open variances (§4.1)",
    response: M26DashboardViewDto,
  },
  // ── PS&R ──
  "POST /api/v1/cap/periods/:periodId/psr-imports": {
    summary: "Upload a PS&R CSV — sha256-deduped, queued for reconciliation (202; §4.1)",
    body: M26PsrImportRequest,
    response: M26PsrImportQueuedResponse,
  },
  "GET /api/v1/cap/psr-imports/:importId": {
    summary:
      "PS&R import status — MAC region, PSR period span, parse status/error, PSR totals (§4.1)",
    response: M26PsrImportViewDto,
  },
  "GET /api/v1/cap/psr-imports/:importId/reconciliation": {
    summary:
      "PS&R reconciliation lines — per-scope M26-accrual vs PSR amount + variance + status (§4.1)",
    response: M26PsrVarianceViewListResponse,
  },
  "PATCH /api/v1/cap/psr-imports/:importId/reconciliation/:lineId/resolve": {
    summary: "Resolve a variance line with a categorical reason + note (204; §4.1)",
    body: M26ResolveVarianceRequest,
  },
  // ── settlement ──
  "GET /api/v1/cap/settlements/:periodId": {
    summary: "Settlement worksheet — final paid/cap/overage + owed direction (§4.1)",
    response: M26SettlementViewDto,
  },
  "POST /api/v1/cap/settlements/:periodId/propose": {
    summary:
      "Propose a settlement worksheet from current accruals (cap_period_in_settlement ABAC; 201; §4.1)",
    response: M26SettlementViewDto,
  },
  "PATCH /api/v1/cap/settlements/:periodId/finalize": {
    summary: "Finalize settlement — step-up; in_settlement → settled (D12; M26-F06; §4.1)",
    body: M26FinalizeSettlementRequest,
    response: M26SettlementViewDto,
  },
  // ── platform constants ──
  "GET /api/v1/platform/cap/constants": {
    summary:
      "List CMS per-cap-year cap amounts — platform-admin (cap_platform_admin ABAC; D3; §4.1)",
    response: M26PlatformConstantViewListResponse,
  },
  "POST /api/v1/platform/cap/constants": {
    summary:
      "Publish a CMS per-cap-year cap amount — platform-admin (cap_platform_admin ABAC; D3; 201; §4.1)",
    body: M26PublishConstantRequest,
    response: M26PublishConstantAckResponse,
  },
  "PATCH /api/v1/platform/cap/constants/:capYear": {
    summary:
      "Amend a published cap amount before first tenant use — platform-admin (D3; 204; §4.1)",
    body: M26AmendConstantRequest,
  },
});

// ── M27 Cost Report (Form CMS-1984-14; §4.1 — all 45 routes, F0 response enrichment) ──────────────────
// Later Object.assign wins: this supersedes the earlier partial M27 block (11 request-only entries) and
// closes the deficit to 0 by pairing every route with its §4.2 response DTO. Money is INTEGER CENTS (D8);
// M27 carries no PHI (D18). Reads/writes returning opaque jsonb (worksheet `data`, statistic breakdowns,
// snapshot materialized payloads) publish the envelope with `Type.Unknown()` internals.
Object.assign(ROUTE_ENRICHMENTS, {
  // ── cost-report lifecycle root ──
  "GET /api/v1/cost-reports": {
    summary:
      "List cost reports by (ProviderEntity, fiscal year) + lifecycle state (cost_report.read; §4.1)",
    query: M27CostReportListQuerySchema,
    response: M27CostReportPageResponseSchema,
  },
  "POST /api/v1/cost-reports": {
    summary:
      "Create a cost report for a ProviderEntity + fiscal-year-end (cost_report.create; D1; §4.1)",
    body: M27CreateCostReportBodySchema,
    response: M27CostReportDetailResponseSchema,
  },
  "GET /api/v1/cost-reports/:id": {
    summary:
      "Read one cost report — summary + latest snapshot/validation/submission + compliance window (§4.1)",
    response: M27CostReportDetailResponseSchema,
  },
  "PATCH /api/v1/cost-reports/:id": {
    summary:
      "Edit cost-report metadata — bad-debt-claimed / wage source; version-checked (cost_report.edit; §4.1)",
    body: M27PatchCostReportBodySchema,
    response: M27CostReportDetailResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/refresh-inputs": {
    summary: "Enqueue trial-balance + wage-data + statistics refresh (cost_report.edit; §4.8)",
    response: M27RefreshInputsAcceptedResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/allocate": {
    summary: "Enqueue the step-down allocation recompute (cost_report.edit; §4.8)",
    response: M27AllocationAcceptedResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/return-to-draft": {
    summary: "Return a validating/ready report to draft (cost_report.edit; §4.1)",
    response: M27CostReportDetailResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/approve-for-submit": {
    summary:
      "Approve a cost report for submission — step-up (cost_report.approve_for_submit; D14; §4.1)",
    body: M27ApproveForSubmitBodySchema,
    response: M27CostReportDetailResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/submit": {
    summary:
      "Submit — step-up + attestation; builds the content-hashed snapshot (cost_report.submit; D10/D14; §4.1)",
    body: M27SubmitBodySchema,
    response: M27CostReportDetailResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/submit-past-deadline": {
    summary:
      "Submit past the effective deadline — documented reason + attestation (cost_report.submit; §4.1)",
    body: M27SubmitPastDeadlineBodySchema,
    response: M27CostReportDetailResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/reopen": {
    summary:
      "Reopen a submitted cost report — elevated approval + documented reason (cost_report.reopen_submitted; D19; §4.1)",
    body: M27ReopenBodySchema,
    response: M27CostReportDetailResponseSchema,
  },

  // ── worksheets ──
  "GET /api/v1/cost-reports/:id/worksheets/:code": {
    summary:
      "Read a worksheet's data jsonb (lazy — TypeBox default when unpopulated; cost_report.read; §4.2)",
    response: M27WorksheetResponseSchema,
  },
  "PUT /api/v1/cost-reports/:id/worksheets/:code": {
    summary: "Write a worksheet's TypeBox-validated data jsonb (cost_report.edit; §4.2)",
    body: M27PutWorksheetBodySchema,
    response: M27WorksheetResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/worksheets/:code/compute": {
    summary: "Enqueue a single-worksheet recompute (cost_report.edit; §4.8)",
    response: M27AllocationAcceptedResponseSchema,
  },

  // ── cost-center mappings ──
  "GET /api/v1/cost-reports/:id/cost-center-mappings": {
    summary: "List the effective Xero->CMS cost-center mappings (cost_report.read; §4.1)",
    response: M27CostCenterMappingListResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/cost-center-mappings/preview": {
    summary:
      "Dry-run a mapping change — changed accounts + unmapped GL accounts, no write (cost_report.edit; §4.1)",
    body: M27PreviewMappingBodySchema,
    response: M27MappingPreviewResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/cost-center-mappings/apply": {
    summary: "Apply tenant mapping overrides/extensions (cost_report.edit; §4.1)",
    body: M27ApplyMappingBodySchema,
    response: M27CostCenterMappingListResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/cost-center-mappings/reset-to-platform-default": {
    summary:
      "Reset mappings to the platform default (optionally keep tenant overrides) (cost_report.edit; §4.1)",
    body: M27ResetMappingBodySchema,
    response: M27CostCenterMappingListResponseSchema,
  },

  // ── bad debt ──
  "GET /api/v1/cost-reports/:id/bad-debt": {
    summary: "List Medicare bad-debt entries (cost_report.read; D7; §4.1)",
    response: M27BadDebtRecordListResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/bad-debt": {
    summary:
      "Add a Medicare bad-debt entry — deductible/coinsurance (cost_report.edit_bad_debt; D7; §4.1)",
    body: M27AddBadDebtBodySchema,
    response: M27BadDebtRecordResponseSchema,
  },
  "PATCH /api/v1/cost-reports/:id/bad-debt/:recordId": {
    summary: "Edit a bad-debt entry (cost_report.edit_bad_debt; D7; §4.1)",
    body: M27UpdateBadDebtBodySchema,
    response: M27BadDebtRecordResponseSchema,
  },
  "DELETE /api/v1/cost-reports/:id/bad-debt/:recordId": {
    summary:
      "Soft-delete a bad-debt entry (returns the tombstoned record; cost_report.edit_bad_debt; §4.1)",
    response: M27BadDebtRecordResponseSchema,
  },

  // ── statistics ──
  "GET /api/v1/cost-reports/:id/statistics": {
    summary:
      "Read the census/visit/FTE statistics block (null until refreshed; cost_report.read; §4.1)",
    response: M27StatisticDataOrNullResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/statistics/refresh": {
    summary: "Enqueue a statistics recompute (cost_report.edit; §4.8)",
    response: M27StatisticsRefreshAcceptedResponseSchema,
  },

  // ── imports ──
  "GET /api/v1/cost-reports/:id/imports/trial-balance": {
    summary: "List trial-balance import runs (cost_report.read; §4.1)",
    response: M27TrialBalanceImportListResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/imports/trial-balance": {
    summary: "Trigger a Xero trial-balance pull (cost_report.edit; §4.8)",
    response: M27ImportJobAcceptedResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/imports/trial-balance/manual": {
    summary: "Manual trial-balance upload — pre-normalized GL rows (cost_report.edit; §4.1)",
    body: M27ManualTrialBalanceBodySchema,
    response: M27TrialBalanceImportResponseSchema,
  },
  "GET /api/v1/cost-reports/:id/imports/wage-data": {
    summary: "List wage-data import runs (cost_report.read; §4.1)",
    response: M27WageDataImportListResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/imports/wage-data": {
    summary: "Trigger a Gusto wage-data pull (cost_report.edit; §4.8)",
    response: M27ImportJobAcceptedResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/imports/wage-data/manual": {
    summary: "Manual wage-data upload — pre-normalized wage rows (cost_report.edit; §4.1)",
    body: M27ManualWageDataBodySchema,
    response: M27WageDataImportResponseSchema,
  },

  // ── validations ──
  "GET /api/v1/cost-reports/:id/validations": {
    summary: "List validation runs for a cost report (cost_report.read; §4.1)",
    response: M27ValidationRunSummaryListResponseSchema,
  },
  "GET /api/v1/cost-reports/:id/validations/:vid": {
    summary:
      "Read one validation run + its per-rule results and overrides (cost_report.read; §4.1)",
    response: M27ValidationRunDetailResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/validate": {
    summary: "Enqueue a validation run against the effective rule set (cost_report.edit; §4.8)",
    response: M27ValidationJobAcceptedResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/validations/:vid/overrides": {
    summary:
      "Override a validation result — elevated approval + reason + audit (cost_report.override_validation; §11.B)",
    body: M27OverrideValidationResultBodySchema,
    response: M27ValidationOverrideResponseSchema,
  },

  // ── ECR submissions ──
  "GET /api/v1/cost-reports/:id/ecr-submissions": {
    summary: "List MCReF ECR submissions (cost_report.read; §4.1)",
    response: M27EcrSubmissionListResponseSchema,
  },
  "GET /api/v1/cost-reports/:id/ecr-submissions/:sid": {
    summary: "Read one ECR submission + MCReF acknowledgment/rejection (cost_report.read; §4.1)",
    response: M27EcrSubmissionResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/ecr-submissions/:sid/acknowledgments": {
    summary:
      "Record the MCReF acknowledgment / rejection for a submission (cost_report.record_acknowledgment; §4.1)",
    body: M27RecordAcknowledgmentBodySchema,
    response: M27EcrSubmissionResponseSchema,
  },

  // ── snapshots ──
  "GET /api/v1/cost-reports/:id/snapshots": {
    summary: "List content-hashed submission/reopen snapshots (cost_report.read; §4.1)",
    response: M27SnapshotSummaryListResponseSchema,
  },
  "GET /api/v1/cost-reports/:id/snapshots/:sid": {
    summary:
      "Read one snapshot + its materialized inputs/worksheet payload (audit-read-logged; cost_report.read; §4.1)",
    response: M27SnapshotDetailResponseSchema,
  },

  // ── compliance window ──
  "GET /api/v1/cost-reports/:id/compliance-window": {
    summary:
      "Read the deadline/alert-tier compliance window (null when none; cost_report.read; §4.1)",
    response: M27ComplianceWindowOrNullResponseSchema,
  },
  "POST /api/v1/cost-reports/:id/deadline-extensions": {
    summary: "Record a MAC-granted deadline extension (cost_report.edit; §4.1)",
    body: M27DeadlineExtensionBodySchema,
    response: M27ComplianceWindowResponseSchema,
  },

  // ── validation-rule library ──
  "GET /api/v1/cost-report-validation-rules": {
    summary:
      "List the effective validation-rule library — platform floor + tenant layer (cost_report.read; §11.B)",
    response: M27ValidationRuleListResponseSchema,
  },
  "POST /api/v1/cost-report-validation-rules": {
    summary:
      "Create a tenant validation rule layered on the platform floor (cost_report.manage_rules; D21; §11.B)",
    body: M27CreateValidationRuleBodySchema,
    response: M27ValidationRuleResponseSchema,
  },
  "PATCH /api/v1/cost-report-validation-rules/:id": {
    summary: "Edit a tenant validation rule (cost_report.manage_rules; §11.B)",
    body: M27UpdateValidationRuleBodySchema,
    response: M27ValidationRuleResponseSchema,
  },
  "POST /api/v1/cost-report-validation-rules/:id/disable": {
    summary: "Deprecate/disable a tenant validation rule (cost_report.manage_rules; §11.B)",
    response: M27ValidationRuleResponseSchema,
  },
});

// M30 HQRP & Quality — closes the last 3 unenriched routes (deficit 3 → 0).
//
// All three are mutating POSTs with NO request body and NO query: the transition is server-derived
// from the :incidentId path param (submit/close) or from nothing (risk-register MV refresh). No body
// contract exists to publish, so each is `summary`-only — the same shape the module already uses for
// its bodyless mutations. `Object.assign` (later wins) so these merge over any prior ROUTE_ENRICHMENTS.
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/quality/risk-register/refresh": {
    summary: "Force a risk-register materialized-view refresh",
  },
});

// ── M33 Reporting & Dashboards (42 routes) — full enrichment. Later Object.assign wins, so this block
// supersedes the 4 earlier partial Track-B entries (dashboards / admin/mvs / schedules / drilldown-emit),
// adding their response DTOs. CSV export (#32) + bulk drilldown export (#36) hijack the response and stream
// chunked CSV — no JSON body — so they are summary-only. Everything else carries a request contract and/or
// a response DTO pinned to the service view by `Conforms` (reporting-typebox READ views / write-typebox
// mutating + export/drilldown views).
Object.assign(ROUTE_ENRICHMENTS, {
  // ── dashboards + tiles (#1–#4) ──
  "GET /api/v1/reporting/dashboards": {
    summary: "List dashboards in the actor's org scope (cursor-paginated)",
    query: M33DashboardListQuerySchema,
    response: M33DashboardListResponseSchema,
  },
  "GET /api/v1/reporting/dashboards/:dashboardId": {
    summary: "Read one dashboard: summary + its tile manifest (share-scope visibility gate)",
    // F-044 — was the SUMMARY schema, which carries `tileCount` and no tiles. The render screen has
    // always read `detail.tiles`; with the contract declaring no such field the generated client typed it
    // away, and the screen's own fallback ("the tile manifest is not available in this context") became
    // the only branch it could take.
    response: M33DashboardDetailViewSchema,
  },
  "GET /api/v1/reporting/tiles/:tileKey": {
    summary: "Read a tile: compile+execute its spec (aggregate-only, D6)",
    query: M33TileReadQuery,
    response: M33TileReadResponse,
  },
  "GET /api/v1/reporting/tiles/:tileKey/freshness": {
    summary: "Tile freshness badge (data_freshness_seconds + as-of)",
    response: M33TileFreshnessViewSchema,
  },

  // ── report bases + metric catalog (#5–#7) ──
  "GET /api/v1/reporting/bases": {
    summary: "List report bases (status-filtered, cursor-paginated)",
    query: M33BaseListQuerySchema,
    response: M33ReportBaseListResponseSchema,
  },
  "GET /api/v1/reporting/bases/:baseKey": {
    summary: "Read one report base (dimensions + measures + drilldown template)",
    response: M33ReportBaseDetailViewSchema,
  },
  "GET /api/v1/reporting/metrics": {
    summary: "List the platform metric catalog (status-filtered, cursor-paginated)",
    query: M33MetricListQuerySchema,
    response: M33ReportMetricListResponseSchema,
  },

  // ── report definitions + D9 immutable version chain (#8–#14) ──
  "POST /api/v1/reporting/definitions": {
    summary: "Create a tenant definition + its initial draft (v1) spec (201)",
    body: M33CreateDefinitionRequest,
    response: M33DefinitionViewSchema,
  },
  "GET /api/v1/reporting/definitions": {
    summary: "List the org's definitions (status/authorship-filtered, cursor-paginated)",
    query: M33DefinitionListQuery,
    response: M33DefinitionListResponseSchema,
  },
  "GET /api/v1/reporting/definitions/:id": {
    summary: "Read one definition (latest-version pointer + lock)",
    response: M33DefinitionViewSchema,
  },
  "GET /api/v1/reporting/definitions/:id/versions": {
    summary: "List a definition's version chain (newest first, D9)",
    query: M33DefinitionListQuery,
    response: M33DefinitionVersionListResponseSchema,
  },
  "POST /api/v1/reporting/definitions/:id/versions": {
    summary: "Append a NEW immutable version (editing is never in-place, D9) (201)",
    body: M33CreateVersionRequest,
    response: M33DefinitionVersionViewSchema,
  },
  "POST /api/v1/reporting/definitions/:id/versions/:vid/publish": {
    summary: "Publish a version: promote to latest, supersede the prior (D9) (201)",
    response: M33PublishVersionResponseSchema,
  },
  "POST /api/v1/reporting/definitions/:id/archive": {
    summary: "Archive a definition (terminal; version chain retained) (201)",
    response: M33DefinitionViewSchema,
  },

  // ── saved views + sharing (#15–#21) ──
  "GET /api/v1/reporting/views": {
    summary: "List views (scope=mine own / scope=org shared; cursor-paginated)",
    query: M33ViewListQuery,
    response: M33ViewListResponseSchema,
  },
  "POST /api/v1/reporting/views": {
    summary: "Create a saved view over a published definition version (201)",
    body: M33CreateViewRequest,
    response: M33ViewViewSchema,
  },
  "GET /api/v1/reporting/views/:id": {
    summary: "Read one view (§4.7.2 visibility ladder gates access)",
    response: M33ViewViewSchema,
  },
  "PATCH /api/v1/reporting/views/:id": {
    summary: "Edit a view (display / pinned filters / share scope)",
    body: M33UpdateViewRequest,
    response: M33ViewViewSchema,
  },
  "POST /api/v1/reporting/views/:id/share": {
    summary: "Set a view's share scope (D17; org needs report.share.org) (201)",
    body: M33ShareViewRequest,
    response: M33ShareViewResponseSchema,
  },
  "POST /api/v1/reporting/views/:id/set-org-default": {
    summary: "Set the single org-default view (Org Admin, D17) (201)",
    response: M33ViewViewSchema,
  },
  "POST /api/v1/reporting/views/:id/archive": {
    summary: "Archive a view (clears the org-default flag) (201)",
    response: M33ViewViewSchema,
  },

  // ── scheduled reports (#22–#31) ──
  "GET /api/v1/reporting/schedules": {
    summary: "List schedules (status-filtered, cursor-paginated)",
    query: M33ScheduleListQuery,
    response: M33ScheduleListResponseSchema,
  },
  "POST /api/v1/reporting/schedules": {
    summary: "Create a schedule (§2.3 cron/recipient/pdf-row-limit rules) (201)",
    body: M33ScheduledReportCreate,
    response: M33ScheduleViewSchema,
  },
  "GET /api/v1/reporting/schedules/:id": {
    summary: "Read one schedule",
    response: M33ScheduleViewSchema,
  },
  "PATCH /api/v1/reporting/schedules/:id": {
    summary: "Edit a schedule (re-validates the §2.3 rules on changed fields)",
    body: M33UpdateScheduleRequest,
    response: M33ScheduleViewSchema,
  },
  "POST /api/v1/reporting/schedules/:id/pause": {
    summary: "Pause a schedule (clears next_run_at) (201)",
    response: M33ScheduleViewSchema,
  },
  "POST /api/v1/reporting/schedules/:id/resume": {
    summary: "Resume a paused schedule (recomputes next_run_at) (201)",
    response: M33ScheduleViewSchema,
  },
  "POST /api/v1/reporting/schedules/:id/cancel": {
    summary: "Cancel a schedule (terminal) (201)",
    response: M33ScheduleViewSchema,
  },
  "POST /api/v1/reporting/schedules/:id/delete_all_runs": {
    summary: "Bulk-delete the run history (step-up + org-admin, D11)",
    response: M33DeleteAllRunsResponseSchema,
  },
  "GET /api/v1/reporting/schedules/:id/runs": {
    summary: "Read a schedule's run ledger (newest first, cursor-paginated)",
    query: M33ScheduleRunListQuery,
    response: M33ScheduleRunListResponseSchema,
  },
  "GET /api/v1/reporting/schedules/runs/:runId": {
    summary: "Read one run (M22 document back-ref + failure telemetry)",
    response: M33ScheduleRunViewSchema,
  },

  // ── exports (#32–#34) ── (#32 CSV streams the response → summary-only)
  "POST /api/v1/reporting/views/:id/export.csv": {
    summary:
      "Stream a saved view as CSV (direct replica stream; §4.8 250k cap → 413). Response is a chunked CSV stream, not JSON",
    body: M33ExportRequest,
  },
  "POST /api/v1/reporting/views/:id/export.pdf": {
    summary: "Request a PDF render (M22 handshake; ≤5000-row gate → 413) → 202",
    body: M33ExportRequest,
    response: M33ExportAcceptedResponseSchema,
  },
  "POST /api/v1/reporting/views/:id/export.xlsx": {
    summary: "Request an XLSX render (M22 handshake; no row gate) → 202",
    body: M33ExportRequest,
    response: M33ExportAcceptedResponseSchema,
  },

  // ── drilldown (#35–#36) ── (#36 bulk export streams the response → summary-only)
  "POST /api/v1/reporting/drilldown/emit": {
    summary:
      "Resolve + consent-narrow a drilldown URL + write the audit row (W-R-05) (201). 409 DRILLDOWN_NOT_SUPPORTED: the base has no drilldown URL template; 422 DRILLDOWN_TEMPLATE_UNKNOWN_DIMENSION / DRILLDOWN_CONTEXT_MISSING_VALUE / DRILLDOWN_TEMPLATE_INVALID: the template cannot produce a target. These refusals write no audit row and emit no event",
    body: M33DrilldownEmitRequest,
    response: M33DrilldownEmitResponseSchema,
  },
  "POST /api/v1/reporting/drilldown/bulk_export": {
    summary:
      "Compliance bulk drilldown export (step-up + device attestation, §12.4). Response is a chunked CSV stream, not JSON",
    body: M33DrilldownBulkExportRequest,
  },

  // ── platform / compliance admin (#37–#41) ──
  "GET /api/v1/reporting/admin/mvs": {
    summary: "List the registered materialized views (refresh telemetry + status)",
    query: M33MvListQuerySchema,
    response: M33MvMetadataListResponseSchema,
  },
  "POST /api/v1/reporting/admin/mvs/:mvKey/refresh": {
    summary: "Refresh an MV (enqueues the on-primary worker) → 202",
    response: M33MvCommandAcceptedSchema,
  },
  "POST /api/v1/reporting/admin/mvs/:mvKey/suspend": {
    summary: "Suspend an MV (halt its refresh schedule) → 202",
    response: M33MvCommandAcceptedSchema,
  },
  "GET /api/v1/reporting/admin/lag": {
    summary: "Read the replica-lag posture (the D14 breaker + freshness)",
    response: M33ReplicaLagViewSchema,
  },
  "GET /api/v1/reporting/admin/audit/drilldowns": {
    summary: "Query the compliance drilldown-audit trail (query_filters_cipher denylisted)",
    query: M33DrilldownAuditListQuerySchema,
    response: M33DrilldownAuditListResponseSchema,
  },

  // ── internal MetricsProvider seam (#42) ──
  "GET /api/v1/reporting/metrics_seam/dashboard/:metricKey": {
    summary: "Read a single dashboard metric at an as-of/window (backs the MetricsProvider seam)",
    query: M33MetricSeamQuerySchema,
    response: M33MetricSeamViewSchema,
  },
});

// ── M34 SaaS Tenant Platform (48 routes — full request/response contracts; deficit → 0) ──────────────
// Tenant-scoped (DSAR §164.524 / tenant-export / onboarding / support-consent / BAA), platform-ops
// (tenant lifecycle / key-ring / support-sessions / onboarding-templates / feature-flags / invitations /
// BAA register / signup-intent triage), and the public self-serve signup surface. Org/actor binding is
// server-side, so no body carries an org/membership id. Empty request bodies (fulfill / start-task /
// elevate / verify-email) are summary-only — no requestBody. This block supersedes the earlier partial
// M34 entries (later Object.assign wins).
Object.assign(ROUTE_ENRICHMENTS, {
  // ── tenant-scoped BAA (§4.1) ──
  "GET /api/v1/tenant/baa": {
    summary: "Tenant's platform→tenant BAA history (cursor-paginated; D11)",
    query: M34BaaListQuerySchema,
    response: M34BaaRecordListResponseSchema,
  },
  "POST /api/v1/tenant/baa/:id/attest": {
    summary: "Compliance-officer attestation of a BAA record (step-up)",
    body: M34BaaAttestRequest,
    response: M34TenantBaaRecordViewSchema,
  },

  // ── tenant-scoped DSAR export jobs (§164.524) ──
  "POST /api/v1/tenant/dsar-export-jobs": {
    summary: "Request a patient-scoped DSAR export (enqueues tenant.dsar_export; §164.524)",
    body: M34DsarExportRequest,
    response: M34DsarExportJobViewSchema,
  },
  "GET /api/v1/tenant/dsar-export-jobs": {
    summary: "The tenant's DSAR export queue (filtered, cursor-paginated)",
    query: M34DsarListQuerySchema,
    response: M34DsarExportJobListResponseSchema,
  },
  "POST /api/v1/tenant/dsar-export-jobs/:id/extend": {
    summary: "One-time §164.524 30-day extension",
    body: M34DsarExtendRequest,
    response: M34DsarExportJobViewSchema,
  },
  "POST /api/v1/tenant/dsar-export-jobs/:id/deny": {
    summary: "Deny a DSAR job with a permitted-denial reason (step-up)",
    body: M34DsarDenyRequest,
    response: M34DsarExportJobViewSchema,
  },
  "GET /api/v1/tenant/dsar-export-jobs/:id/download": {
    summary: "Mint a 24h presigned DSAR bundle URL (SEC-052; rate-limited)",
    response: M34DownloadUrlViewSchema,
  },

  // ── tenant-scoped full export jobs ──
  "POST /api/v1/tenant/tenant-export-jobs": {
    summary: "Request a tenant-wide export archive (enqueues tenant.export; step-up)",
    body: M34TenantExportRequest,
    response: M34TenantExportJobViewSchema,
  },
  "GET /api/v1/tenant/tenant-export-jobs": {
    summary: "The tenant's export queue (filtered, cursor-paginated)",
    query: M34TenantExportListQuerySchema,
    response: M34ScopedTenantExportJobListResponseSchema,
  },
  "GET /api/v1/tenant/tenant-export-jobs/:id/download": {
    summary: "Mint a 24h presigned tenant-export URL (SEC-052; step-up)",
    response: M34DownloadUrlViewSchema,
  },

  // ── tenant-scoped onboarding (wizard v2: ordered steps, strict sequence, owner role, attestation, two-party go-live) ──
  "GET /api/v1/tenant/onboarding": {
    summary:
      "The tenant's ordered onboarding wizard: steps with lock state, owner, completion mode, evidence and who/when, the current step, the go-live state and the org profile (items is the older name of steps)",
    query: M34OnboardingListQuerySchema,
    response: M34TenantWizardResponseSchema,
  },
  "POST /api/v1/tenant/onboarding/:taskId/attest": {
    summary:
      "Mark a step done with required evidence (human actor; the step's owner role; strict sequence). 409 ONBOARDING_STEP_OUT_OF_ORDER, 403 ONBOARDING_STEP_OWNER_MISMATCH",
    body: M34TenantAttestStepRequest,
    response: M34WizardStepViewSchema,
  },
  "POST /api/v1/tenant/onboarding/:taskId/complete": {
    summary:
      "Deprecated alias of /attest: evidenceNote is required at runtime (422 ONBOARDING_EVIDENCE_REQUIRED); completionEvidence is ignored",
    body: M34TenantCompleteStepRequest,
    response: M34WizardStepViewSchema,
  },
  "POST /api/v1/tenant/onboarding/:taskId/reopen": {
    summary:
      "Re-open a done or skipped step to edit it, with a required written reason (later steps keep their state; refused while a go-live attestation is pending)",
    body: M34TenantReopenStepRequest,
    response: M34WizardStepViewSchema,
  },
  "POST /api/v1/tenant/onboarding/:taskId/block": {
    summary: "Block a step with a reason (emits M36 alert)",
    body: M34OnboardingBlockRequest,
    response: M34WizardStepViewSchema,
  },
  "POST /api/v1/tenant/onboarding/:taskId/skip": {
    summary:
      "The organization's own \"this does not apply to us\" for MAC credentials, payer enrollment or DoseSpot kickoff (org_admin only; a fresh step-up; no AI actor; Idempotency-Key required). The rationale is screened for patient identifiers (422 EVIDENCE_LOOKS_LIKE_PHI). 409 ONBOARDING_STEP_NOT_TENANT_SKIPPABLE for any other step (sample data and a step an operator added stay operator-only), 409 ONBOARDING_STEP_OUT_OF_ORDER, 409 ONBOARDING_STEP_ALREADY_SETTLED. Recorded as the tenant's (the step's `skippedBy` says tenant, with the rationale, which the go-live approver sees) and, like any onboarding-data change, voids a pending go-live attestation. Reversible by re-opening",
    body: M34SkipOnboardingTaskRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34WizardStepViewSchema,
  },
  "PATCH /api/v1/tenant/org-profile": {
    summary: "Set the organization's display name and IANA time zone during onboarding (org_admin)",
    body: M34OrgProfileRequest,
    response: M34OrgProfileViewSchema,
  },
  "PUT /api/v1/tenant/compliance-officer": {
    summary:
      "Assign the compliance officer (an active member of this organization holding the compliance_officer role) who attests go-live readiness (org_admin; step-up). Allowed while the tenant is onboarding or active; a pending go-live attestation by another officer is voided. 422 COMPLIANCE_OFFICER_NOT_A_MEMBER, 422 COMPLIANCE_OFFICER_LACKS_ROLE, 409 COMPLIANCE_OFFICER_LOCKED",
    body: M34SetComplianceOfficerRequest,
    response: M34ComplianceOfficerResponseSchema,
  },
  "POST /api/v1/tenant/go-live/attest": {
    summary:
      "The compliance officer attests go-live readiness (step-up); a platform operator then approves. 409 ACTIVATION_GUARDS_FAILED lists the guards that fail",
    body: M34GoLiveAttestRequest,
    response: M34GoLiveResponseSchema,
  },

  // ── tenant-scoped support-consent grants ──
  "GET /api/v1/tenant/support-consent-grants": {
    summary: "Tenant's support-access consent grants (cursor-paginated)",
    query: M34GrantListQuerySchema,
    response: M34SupportConsentGrantListResponseSchema,
  },
  "POST /api/v1/tenant/support-consent-grants": {
    summary:
      "Issue a support-access consent grant (≤72h; step-up). Scopes: organization_scoped and patient_scoped (PHI-bearing) and assist (non-PHI, for help during onboarding: a session on it can never be elevated). 403 SUPPORT_GRANT_SCOPE_NOT_ALLOWED when the grantor may not issue the scope: assist needs the org_admin or compliance_officer role",
    body: M34TenantSupportConsentGrantRequest,
    response: M34SupportConsentGrantViewSchema,
  },
  "POST /api/v1/tenant/support-consent-grants/:id/revoke": {
    summary:
      "Revoke a grant: ends every support_session open on it (ledger row, critical audit, outbox event, grantor alert) and resolves a linked help request, in one transaction. A later start on it is 409 SUPPORT_GRANT_INACTIVE; repeating the revoke answers the same grant and writes nothing more",
    body: M34RevokeConsentGrantRequest,
    response: M34SupportConsentGrantViewSchema,
  },
  "GET /api/v1/tenant/support-sessions": {
    summary:
      "ChartWarden support sessions on the organization, newest first: when each started, when it expires or ended and why, and how many actions it took (never an operator's id, name or address). Requires the support-consent-grant list key; a list read, audited",
    query: M34TenantSupportSessionListQuerySchema,
    response: M34TenantSupportSessionListResponseSchema,
  },
  "GET /api/v1/tenant/support-sessions/:id/events": {
    summary:
      "A support session's ledger on the organization, newest first: its start, close and every write the operator made under it, as the route template, method and status (never a body, an id from it, or the operator's address). Requires the support-consent-grant list key; a list read, audited",
    query: M34TenantSupportSessionListQuerySchema,
    response: M34TenantSupportSessionEventListResponseSchema,
  },
  "GET /api/v1/tenant/help-requests": {
    summary: "Tenant's current and previous onboarding help requests",
    query: M34TenantHelpRequestListQuerySchema,
    response: M34TenantHelpRequestListResponseSchema,
  },
  "POST /api/v1/tenant/help-requests": {
    summary: "File a non-PHI onboarding help request",
    body: M34FileHelpRequestRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34HelpRequestViewSchema,
  },
  "POST /api/v1/tenant/help-requests/:id/approve": {
    summary: "Approve a help request and issue its time-boxed non-PHI assist grant",
    body: M34ApproveHelpRequestRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34HelpRequestViewSchema,
  },
  "POST /api/v1/tenant/help-requests/:id/close": {
    summary: "Close the tenant's help request and revoke any linked support access",
    body: M34CloseHelpRequestRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34HelpRequestViewSchema,
  },

  // ── platform-ops tenant lifecycle (§4.1) ──
  "GET /api/v1/platform/tenants": {
    summary: "Platform tenant inventory (cross-tenant; status/plan/search filters)",
    query: M34TenantListQuerySchema,
    response: M34TenantListResponseSchema,
  },
  "GET /api/v1/platform/tenant-slugs/:slug/availability": {
    summary:
      "Is a tenant subdomain usable? Label rules, reserved names, live and retired slugs (read; no step-up; 429 past 30 probes a minute per user; each probe is one audited platform read)",
    response: M34TenantSlugAvailabilitySchema,
  },
  "POST /api/v1/platform/tenants": {
    summary:
      "Provision a tenant from a signup_intent or raw input (enqueues tenant.provision; step-up). planLabel is optional: omitted, the tenant is stored as 'unassigned' until a census-banded contract is signed at onboarding step 2",
    body: M34ProvisionTenantRequest,
    response: M34TenantJobAckSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug": {
    summary: "Full tenant overview (account + status event + key-ring + onboarding + BAA; §5.2)",
    response: M34TenantOverviewViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/status": {
    summary:
      "Apply a lifecycle status transition (eleven-state machine; step-up). onboarding → active is refused 409 GO_LIVE_TWO_PARTY_REQUIRED: go live through the compliance officer's attestation and POST /go-live/approve",
    body: M34StatusTransitionRequest,
    response: M34TenantStatusAckSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/provision-status": {
    summary:
      "A tenant's lifecycle status next to its tenant.provision job state (queued/running/failed/…)",
    response: M34ProvisionStatusViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/provision/retry": {
    summary: "Re-run a failed tenant.provision job for a tenant still in provisioning (step-up)",
    response: M34ProvisionRetryAckSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/offboard": {
    summary: "Initiate offboarding cascade (step-up)",
    body: M34OffboardTenantRequest,
    response: M34TenantStatusAckSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/shred": {
    summary: "Execute the cryptographic shred (enqueues tenant.shred; passkey-2min + co-signer)",
    body: M34ShredTenantRequest,
    response: M34TenantJobAckSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/dek-rotate": {
    summary: "Request a DEK rotation (enqueues tenant.dek_rotate; step-up)",
    body: M34DekRotateRequest,
    response: M34TenantJobAckSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/key-ring": {
    summary: "Read key-ring METADATA only (ciphertext never exposed; §3.5)",
    response: M34KeyRingMetadataViewSchema,
  },

  // ── platform-ops support sessions (break-glass; F01/D8/D16) ──
  "GET /api/v1/platform/support-sessions": {
    summary: "Active + recent support sessions across tenants (cursor-paginated)",
    query: M34SupportSessionListQuerySchema,
    response: M34SupportSessionListResponseSchema,
  },
  "GET /api/v1/platform/support-sessions/:id/events": {
    summary: "A session's event ledger — the surveyor trail (cursor-paginated; audited)",
    query: M34SessionEventListQuerySchema,
    response: M34SupportSessionEventListResponseSchema,
  },
  "POST /api/v1/platform/support-sessions": {
    summary:
      "Start a session against a consent grant (distinct actor, by membership and by person; passkey-5min step-up). The session, its ledger and its audit are recorded in the grant's (the tenant's) organization, never the operator's. 409 SUPPORT_GRANT_INACTIVE when the grant is revoked or expired",
    body: M34StartSessionRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34StartSessionAckSchema,
    status: 201,
  },
  "POST /api/v1/platform/support-sessions/:id/close": {
    summary:
      "Close a session with reason='manual' (no step-up): the close stamp, a session.close ledger row, a critical audit, m34.support_session.expired (closeReason manual_close) and the grantor alert. Repeatable: a session already closed answers its reason and writes nothing more",
    body: M34CloseSessionRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34CloseSessionAckSchema,
  },
  "GET /api/v1/platform/support-consent-grants": {
    summary: "Active or historical consent grants available to the support-session picker",
    query: M34PlatformSupportConsentGrantListQuerySchema,
    response: M34PlatformSupportConsentGrantListResponseSchema,
  },
  "GET /api/v1/platform/help-requests": {
    summary:
      "The operators' help inbox across tenants (platform ops; audited list read): each row's phase (waiting_for_consent, ready_to_start, in_session, ended), the step, the tenant, the consent grant id to start a support session against, and the session summary. `status` filters by a comma-separated list and defaults to open,approved (the live requests; ask for resolved or cancelled by name; the nav badge asks open,approved with limit 1). A page is at most 50 rows",
    query: M34PlatformHelpRequestListQuerySchema,
    response: M34PlatformHelpRequestListResponseSchema,
  },
  "POST /api/v1/platform/help-requests/:id/resolve": {
    summary:
      "End help from ChartWarden's side with a tenant-visible note of 8 to 500 characters (platform ops; no AI actor; Idempotency-Key required): revokes its consent grant and closes the request's open support sessions with it (close reason grant_revoked), and resolves the request (an open request, which has no grant, is resolved with the note alone). It ends the consent and the session, not ChartWarden's contractual access to onboard the tenant",
    body: M34ResolveHelpRequestRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34PlatformHelpRequestViewSchema,
  },

  // ── platform-ops onboarding-template catalog ──
  "GET /api/v1/platform/onboarding-templates": {
    summary: "Platform onboarding-template catalog (cursor-paginated)",
    query: M34OnboardingTemplateListQuerySchema,
    response: M34OnboardingTemplateListResponseSchema,
  },
  "POST /api/v1/platform/onboarding-templates": {
    summary:
      "Add/edit a NON-canonical onboarding template (the step catalog every tenant's wizard shows): a key that names a canonical template is 409 ONBOARDING_TEMPLATE_CANONICAL and changes nothing, and canonical is migration-only (the database refuses the platform credential a canonical row too). onboarding_template.write + the tenant_lifecycle_platform_ops predicate + a fresh step-up; an Idempotency-Key and a `reason` (8-500 characters, screened for patient identifiers) are required, an AI actor is refused. The audit trail names the operator: the row-level trail by actor, and one m34.onboarding_template.upserted event with the operator, the reason and the step",
    body: M34UpsertOnboardingTemplateRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingTemplateViewSchema,
  },

  // ── platform-ops feature-flag admin (delegates to M1 FeatureFlagAdmin; D13) ──
  "GET /api/v1/platform/feature-flags": {
    summary: "Platform-global + per-tenant feature flags (cursor-paginated)",
    query: M34FeatureFlagListQuerySchema,
    response: M34FeatureFlagListResponseSchema,
  },
  "POST /api/v1/platform/feature-flags": {
    summary: "Create/update a feature flag via the M1 admin seam (step-up)",
    body: M34UpsertFeatureFlagRequest,
    response: M34FeatureFlagViewSchema,
  },
  "POST /api/v1/platform/feature-flags/:flagKey/kill-switch": {
    summary: "Toggle a flag's kill switch (emits M36 emergency alert; step-up)",
    body: M34KillSwitchRequest,
    response: M34FeatureFlagViewSchema,
  },

  // ── platform-ops tenant invitations ──
  "GET /api/v1/platform/tenant-invitations": {
    summary:
      "Platform → first-admin invitations across tenants (cursor-paginated; ?tenantAccountId narrows the list to one tenant)",
    query: M34InvitationListQuerySchema,
    response: M34InvitationListResponseSchema,
  },
  "POST /api/v1/platform/tenant-invitations": {
    summary: "Issue a single-use first-admin invitation token (sent via M36; step-up)",
    body: M34IssueInvitationRequest,
    response: M34TenantInvitationViewSchema,
  },
  "DELETE /api/v1/platform/tenant-invitations/:id": {
    summary: "Revoke a pending invitation",
    response: M34RevokeInvitationAckSchema,
  },

  // ── platform-ops BAA register (§3.8/D11) ──
  "GET /api/v1/platform/baa-register": {
    summary: "Platform→tenant BAA register across tenants (cursor-paginated)",
    query: M34BaaRegisterListQuerySchema,
    response: M34BaaRegisterListResponseSchema,
  },
  "POST /api/v1/platform/baa-register": {
    summary:
      "File a BAA record for a (tenant_account, addendum_version) — UNIQUE (platform_tenant_baa.write_platform; step-up; no AI actor)",
    body: M34CreateBaaRequest,
    response: M34PlatformBaaRecordViewSchema,
  },
  "PATCH /api/v1/platform/baa-register/:id": {
    summary:
      "Update a BAA record (execution/termination/dates/contacts/document linkage) (platform_tenant_baa.write_platform; step-up; no AI actor)",
    body: M34UpdateBaaRequest,
    response: M34PlatformBaaRecordViewSchema,
  },

  // ── platform-ops signup-intent triage (F02/ADR-0010) ──
  "GET /api/v1/platform/signup-intents": {
    summary: "Signup-intent triage queue (status/source filters; cursor-paginated)",
    query: M34SignupIntentListQuerySchema,
    response: M34SignupIntentListResponseSchema,
  },
  "POST /api/v1/platform/signup-intents/:id/qualify": {
    summary: "Qualify an intent (new → qualified; enqueues tenant.provision)",
    body: M34QualifyIntentRequest,
    response: M34QualifyIntentAckSchema,
  },
  "POST /api/v1/platform/signup-intents/:id/reject": {
    summary: "Reject an intent (new → rejected) with a recorded rationale",
    body: M34RejectIntentRequest,
    response: M34RejectIntentAckSchema,
  },

  // ── tenant export: the platform-ops discovery list (GAP-098) ──
  "GET /api/v1/platform/tenant-export-jobs": {
    summary:
      "Cross-tenant tenant-export jobs; `held=true` narrows to bundles awaiting a SEC-052 co-sign",
    query: M34TenantExportJobListQuerySchema,
    response: M34PlatformTenantExportJobListResponseSchema,
  },

  // ── tenant export: SEC-052 oversized-hold release (GAP-097) ──
  "POST /api/v1/platform/tenant-export-jobs/:id/approve-oversized": {
    summary: "Second-actor release of an oversized-hold tenant-export bundle (flips to fulfilled)",
    body: M34ApproveOversizedExportRequest,
    response: M34ApproveOversizedExportAckSchema,
  },

  // ── public self-serve signup (§7.1 Phase-3; flag-gated 503 when OFF) ──
  "POST /api/v1/public/signup-intents": {
    summary: "Public self-serve signup intake (no session; source server-pinned; rate-limited)",
    body: M34PublicSignupIntentRequest,
    response: M34PublicSignupIntentAckSchema,
  },
  "POST /api/v1/public/signup-intents/:tokenHash/verify-email": {
    summary: "Consume the single-use email-verification token (idempotent re-consume → 409)",
    response: M34VerifyEmailAckSchema,
  },
  "POST /api/v1/public/tenant-invitations/:tokenHash/accept": {
    summary: "Accept the platform → first-admin invitation (creates M2 user + first org_admin)",
    body: M34AcceptInvitationRequest,
    response: M34AcceptInvitationAckSchema,
  },
});

// ── M36 Secure Messaging & Alerts (22 routes: 19 messaging/notification/alert + 3 vendor webhooks) ──
// Webhook routes carry no session auth and no TypeBox body (Twilio/Postmark urlencoded vendor callback
// read as a raw Record<string,string>) and return 204 → summary-only. The four other 204 mutations
// (delete message / remove member / remove endpoint) are summary-only. `announce` reuses the
// send-message response shape; verify-endpoint reuses the register-endpoint response shape.
Object.assign(ROUTE_ENRICHMENTS, {
  // channels & messages (§4.2)
  "GET /api/v1/messaging/channels": {
    summary: "List the channels the actor is a member of",
    response: M36ChannelListResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id": {
    summary: "Channel detail + recent members (channel_visibility ABAC)",
    response: M36ChannelDetailResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/messages": {
    summary: "Paginated message history (bodies decrypted for entitled readers)",
    query: M36ListMessagesQuerySchema,
    response: M36MessageListResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/messages/:messageId/thread": {
    summary:
      "A message and its direct replies, oldest reply first (WP 2.2; channel_visibility ABAC, so a non-member, a removed member and another org get the 404 a random id gets)",
    query: M36ListThreadQuerySchema,
    response: M36ThreadResponseSchema,
  },
  // WP 2.4 reactions & pins (channel_visibility ABAC; every refusal is the 404 a random id gets)
  "PUT /api/v1/messaging/channels/:id/messages/:messageId/reactions/:emoji": {
    summary:
      "Add the caller's non-clinical reaction (idempotent; NOT an acknowledgement and writes no receipt; 422 unknown key, 410 archived, 404 deleted/other-channel message)",
    response: M36SetReactionResponseSchema,
  },
  "DELETE /api/v1/messaging/channels/:id/messages/:messageId/reactions/:emoji": {
    summary: "Remove the caller's reaction (idempotent)",
    response: M36SetReactionResponseSchema,
  },
  "PUT /api/v1/messaging/channels/:id/messages/:messageId/pin": {
    summary:
      "Pin a message in its channel (idempotent; audited; 409 PIN_LIMIT_REACHED at 20 pins; 410 archived)",
    response: M36PinResponseSchema,
  },
  "DELETE /api/v1/messaging/channels/:id/messages/:messageId/pin": {
    summary: "Unpin a message (idempotent; audited with the actor; 204)",
  },
  "GET /api/v1/messaging/channels/:id/pins": {
    summary: "The channel's pinned messages, most recently pinned first (read-audited)",
    response: M36PinListResponseSchema,
  },
  // WP 3.6 IDG discussions (read-only; same guards and refusals as the pin list; flag off => 200 enabled:false)
  "GET /api/v1/messaging/channels/:id/idg-discussions": {
    summary:
      "The care-team channel's IDG discussions: root messages linked to an IDG meeting, newest first, hydrated like the pin list (WP 3.6; read-only, read-audited; enabled:false when the tenant flags messaging.idg + messaging.clinical_links are not both on; a non-care-team channel answers an empty list; the discussion never changes an IDG meeting or the plan of care)",
    query: M36IdgDiscussionQuerySchema,
    response: M36IdgDiscussionListResponseSchema,
  },
  // WP 2.10 polls (non-clinical; single choice; named votes; channel_visibility ABAC, refusals are the 404 a random id gets)
  "POST /api/v1/messaging/channels/:id/polls": {
    summary:
      "Create a poll as a message (WP 2.10; Idempotency-Key required; 2-10 options, plain text only; 422 POLL_NOT_ALLOWED_IN_PATIENT_CHANNEL in a care_team/bereavement channel, 422 VALIDATION_FAILED on bad text/options, 410 archived; announcement channel needs messaging.announce)",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36CreatePollBodySchema,
    response: M36CreatePollResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/messages/:messageId/poll": {
    summary:
      "A poll's results with who voted for each option and the caller's own vote (WP 2.10; read-audited; never cached)",
    response: M36PollDetailViewSchema,
  },
  "PUT /api/v1/messaging/channels/:id/messages/:messageId/poll/vote": {
    summary:
      "Cast or change the caller's single vote (WP 2.10; idempotent; one vote per user, a change is audited; 409 POLL_CLOSED, 422 INVALID_POLL_OPTION, 410 archived)",
    body: M36VotePollBodySchema,
    response: M36PollResultResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/messages/:messageId/poll/close": {
    summary:
      "Close a poll (WP 2.10; the poll's author or a channel manager, else 403; idempotent; closed polls reject votes)",
    response: M36PollResultResponseSchema,
  },
  // WP 2.12 presence/typing (ephemeral, Valkey, never persisted; tenant flag messaging.presence_enabled, default off)
  "POST /api/v1/messaging/channels/:id/presence": {
    summary:
      "Heartbeat / typing marker for the caller in a channel (ephemeral ids with a short TTL, never stored in Postgres; at most one write per 3 s per user per channel, extra calls are 204 no-ops; 403 PRESENCE_DISABLED when the tenant flag is off, and the channel guard's refusal for a non-member, removed member or other tenant)",
    body: M36PresenceHeartbeatBodySchema,
  },
  "GET /api/v1/messaging/channels/:id/presence": {
    summary:
      "Ids of channel members currently present / typing (poll; ids only, no names; 403 PRESENCE_DISABLED when the tenant flag is off; a non-member gets what a random channel id gets)",
    response: M36PresenceResponseSchema,
  },
  "GET /api/v1/messaging/search": {
    summary:
      "Search every channel the caller may read (WP 2.7b, ADR-0058 Proposed, INERT until enabled: whole words, last word is a word beginning; blind-token index, authority re-checked per request; 403 GLOBAL_SEARCH_DISABLED / GLOBAL_SEARCH_ROLE_NOT_PERMITTED, 503 GLOBAL_SEARCH_INDEX_NOT_READY / DEGRADED, 422 bad query; `refine: true` asks the user to add a word; read-audited without the query or cursor; never cached)",
    query: M36GlobalSearchQuerySchema,
    response: M36GlobalSearchResponseSchema,
  },
  "GET /api/v1/messaging/patients/:patientId/context": {
    summary:
      "Patient context panel (WP 3.1): a read-only projection through the owning modules' seams. Each tile re-checks that module's permission on the request; a tile the caller may not see is ABSENT (never null/403) and its source is not read; a failing seam makes only its own tile `unavailable`; `as_of` is when the panel read the source. Read-audited against the patient.",
    response: M36PatientContextResponseSchema,
  },
  "GET /api/v1/messaging/clinical-links/:linkId/resolve": {
    summary:
      "Open a message's clinical link (WP 3.2): READ-THROUGH, GET only. Requires messaging.read and that the caller can view the message's channel, then re-runs the linked record's own permission + scope NOW on the live `linkSummary`. Missing, forbidden, other-tenant, erased and failing sources, a hidden channel and a deleted message are ONE answer, `{state:\"unavailable\"}`; 404 only when the tenant flag `messaging.clinical_links` is off. `as_of` is when M36 read the source. Read-audited (resource = the link).",
    response: M36ClinicalLinkResolveResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/search": {
    summary:
      "Search ONE channel's live messages (WP 2.7a, option A: decrypt-and-filter, no index; scans at most 5000 bodies per request and returns a continuation cursor; read-audited without the query text; 404 non-member, 410 archived, 422 bad query)",
    query: M36SearchMessagesQuerySchema,
    response: M36SearchMessagesResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/draft": {
    summary:
      "The caller's own unsent draft for a channel (or a thread root via parentMessageId); null when none (WP 2.5; never another user's)",
    query: M36DraftQuerySchema,
    response: M36DraftResponseSchema,
  },
  "PUT /api/v1/messaging/channels/:id/draft": {
    summary:
      "Autosave the caller's draft (revision + device checked; a blank body discards; 409 DRAFT_CONFLICT when another device wrote since baseRevision)",
    body: M36SaveDraftBodySchema,
    response: M36DraftResponseSchema,
  },
  "DELETE /api/v1/messaging/channels/:id/draft": {
    summary: "Discard the caller's draft (idempotent, 204)",
    query: M36DraftQuerySchema,
  },
  "POST /api/v1/messaging/channels/:id/scheduled-messages": {
    summary:
      "Schedule a message for later (WP 2.6; Idempotency-Key required; 1 minute to 30 days ahead; announcement channel needs messaging.announce; 409 SCHEDULE_LIMIT_REACHED at 50; a repeated clientMessageId with the same content returns the original, with a different channel, text or time it is 409 CLIENT_MESSAGE_ID_CONFLICT). Re-checked at dispatch.",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36CreateScheduledBodySchema,
    response: M36ScheduledMessageViewSchema,
  },
  "GET /api/v1/messaging/scheduled-messages": {
    summary:
      "The caller's own scheduled messages (pending and blocked), soonest first; never anyone else's",
    query: M36ScheduledListQuerySchema,
    response: M36ScheduledListResponseSchema,
  },
  "PATCH /api/v1/messaging/scheduled-messages/:id": {
    summary:
      "Reschedule one of the caller's scheduled messages (a blocked one becomes pending again)",
    body: M36RescheduleBodySchema,
    response: M36ScheduledMessageViewSchema,
  },
  "DELETE /api/v1/messaging/scheduled-messages/:id": {
    summary:
      "Cancel a scheduled message before dispatch (idempotent; cancelled=false when nothing was left to cancel)",
    response: M36CancelScheduledResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/mention-candidates": {
    summary:
      "Search staff, the linked patient and (ADR-0108, PROPOSED; only while the tenant flag `messaging.group_tags` is on) the group tags `role`, `team` and `on_call` eligible for a structured reference. A group candidate is a label: who is behind it is never listed",
    query: M36MentionCandidateQuerySchema,
    response: M36MentionCandidateResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/mention-non-members": {
    summary:
      "Search colleagues who are not in this conversation (names only; canAdd tells whether the caller may add them)",
    query: M36MentionNonMemberQuerySchema,
    response: M36MentionNonMemberResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/messages": {
    summary:
      "Post a message (201; CHANNEL_ARCHIVED 410; Idempotency-Key required, replay returns the original). A reference of kind `role`, `team` or `on_call` is a group tag (ADR-0108, PROPOSED; tenant flag `messaging.group_tags`): the server resolves it to people who are active members of the channel, freezes them, and sends each one an ordinary mention notification. Typed 422: GROUP_TAGS_DISABLED, GROUP_TAG_INVALID, GROUP_TAG_EMPTY, GROUP_TAG_TOO_MANY (50 people per tag, 3 tags per message), GROUP_TAG_ON_CALL_UNRESOLVED (no confirmed on-call person; nothing is sent)",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36SendMessageBodySchema,
    response: M36SendMessageResponseSchema,
  },
  "PATCH /api/v1/messaging/messages/:id": {
    summary: "Edit a message within the edit window (author-only)",
    body: M36EditMessageBodySchema,
    response: M36EditMessageResponseSchema,
  },
  "DELETE /api/v1/messaging/messages/:id": { summary: "Soft-delete a message (author-only; 204)" },
  "POST /api/v1/messaging/messages/:id/read": {
    summary: "Mark message(s) read — single or up-through-id (204)",
    body: M36ReadBodySchema,
  },
  // WP 1.5 attachments (scan-gated; every refusal is the 404 a random id gets)
  "POST /api/v1/messaging/attachments/uploads": {
    summary:
      "Authorize an attachment upload: returns attachmentId + a presigned PUT (201; 415 type (audio/webm and audio/mp4 voice notes are allowed only while the tenant flag messaging.voice_notes is on, and are capped at 8,000,000 bytes), 422 size/checksum/name, 410 archived, 413 ATTACHMENT_QUOTA_EXCEEDED when the user's or the organization's total stored bytes would pass the quota (details[0].message is the scope: user | organization), 409 TENANT_ERASURE_IN_PROGRESS while the organization's messaging data is being erased, 429 TOO_MANY_OPEN_UPLOADS past 20 open uploads per user; Idempotency-Key required; Cache-Control: no-store)",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36AuthorizeAttachmentBodySchema,
    response: M36AuthorizeAttachmentResponseSchema,
  },
  "POST /api/v1/messaging/attachments/:id/complete": {
    summary:
      "Uploader verifies the object landed (409 ATTACHMENT_NOT_UPLOADED or TENANT_ERASURE_IN_PROGRESS, 422 ATTACHMENT_UPLOAD_MISMATCH, 503 DEGRADED when the object store does not answer in time) and triggers the malware scan; scanState stays pending until a verdict (Idempotency-Key required; Cache-Control: no-store)",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M36AttachmentStatusResponseSchema,
  },
  "GET /api/v1/messaging/attachments/:id": {
    summary: "Uploader-only attachment status (pending | clean | quarantined)",
    response: M36AttachmentStatusResponseSchema,
  },
  "GET /api/v1/messaging/attachments/:id/access": {
    summary:
      "Short-lived signed download URL (120 s) for a clean attachment; current channel members only; one attachment_access_event per open; Cache-Control: no-store",
    response: M36AttachmentAccessResponseSchema,
  },
  // WP 2.8 message templates & saved replies (plain non-clinical text; PHI lint on every save)
  "GET /api/v1/messaging/templates": {
    summary:
      "The caller's saved-reply picker: platform templates (tenant overlay applied, disabled ones omitted), the organization's shared templates and the caller's own personal replies (messaging.send)",
    response: M36TemplateListResponseSchema,
  },
  "GET /api/v1/messaging/templates/:id": {
    summary:
      "One template from the caller's picker; any id that is not theirs to read is the 404 a random id gets",
    response: M36TemplateViewSchema,
  },
  "POST /api/v1/messaging/templates/personal": {
    summary:
      "Save a personal reply, private to the caller (201; 422 TEMPLATE_PHI_DETECTED names the field and reason code, never the text; 409 TEMPLATE_TITLE_TAKEN or TEMPLATE_LIMIT_REACHED; Idempotency-Key required)",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36CreateTemplateBodySchema,
    response: M36TemplateViewSchema,
  },
  "PATCH /api/v1/messaging/templates/personal/:id": {
    summary: "Edit one of the caller's own personal replies (422 PHI lint; 404 for anyone else's)",
    body: M36UpdateTemplateBodySchema,
    response: M36TemplateViewSchema,
  },
  "DELETE /api/v1/messaging/templates/personal/:id": {
    summary: "Delete one of the caller's own personal replies (204; 404 for anyone else's)",
  },
  "GET /api/v1/messaging/global-search/settings": {
    summary:
      "The organization's global search switch with the go-live checklist and the index rebuild progress (messaging.global_search.manage)",
    response: M36GlobalSearchSettingsViewSchema,
  },
  "PUT /api/v1/messaging/global-search/settings": {
    summary:
      "Switch global search on or off for the organization (messaging.global_search.manage + a fresh step-up). ON needs acknowledgedNoticeVersion equal to the GET notice.version (409 GLOBAL_SEARCH_NOTICE_NOT_ACKNOWLEDGED, NOTICE_ACK_REQUIRED or NOTICE_ACK_STALE) and is 409 GLOBAL_SEARCH_PREREQUISITES_UNMET naming each failing checklist item (including EXCLUDED_MEMBERS_PRESENT), or PURGE_IN_PROGRESS while the last switch-off purge is unfinished; OFF is always accepted without an acknowledgement and requests the token purge",
    body: M36PutGlobalSearchSettingsBodySchema,
    response: M36GlobalSearchSettingsViewSchema,
  },
  "GET /api/v1/messaging/template-admin": {
    summary:
      "Template administration view: the platform wording and required phrases, this organization's overlay on each, and its shared templates (messaging.template.manage)",
    response: M36TemplateAdminResponseSchema,
  },
  "POST /api/v1/messaging/template-admin/shared": {
    summary:
      "Author a shared template every sender in the organization sees (messaging.template.manage; 422 PHI lint; 409 title taken or limit; Idempotency-Key required)",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36CreateTemplateBodySchema,
    response: M36TemplateViewSchema,
  },
  "PATCH /api/v1/messaging/template-admin/shared/:id": {
    summary: "Edit a shared template (messaging.template.manage; 422 PHI lint)",
    body: M36UpdateTemplateBodySchema,
    response: M36TemplateViewSchema,
  },
  "DELETE /api/v1/messaging/template-admin/shared/:id": {
    summary: "Delete a shared template (204; messaging.template.manage)",
  },
  "PUT /api/v1/messaging/template-admin/platform/:id/overlay": {
    summary:
      "Re-word or disable a platform template for this organization (204). An overlay can never loosen the platform floor: a body that drops a required phrase is 422 TEMPLATE_FLOOR_VIOLATION; text is held to the PHI lint (422 TEMPLATE_PHI_DETECTED)",
    body: M36PutOverlayBodySchema,
  },
  "DELETE /api/v1/messaging/template-admin/platform/:id/overlay": {
    summary: "Remove this organization's overlay, restoring the platform text (204)",
  },
  "GET /api/v1/messaging/sbar/policy": {
    summary:
      "The effective SBAR policy for the composer (WP 3.3): the platform floor tightened by this organization's policy, per-section minimum length, the 2000 character maximum, whether a patient channel is required, and the hint text. messaging.send; 404 while the tenant flag `messaging.sbar` is off. Organization configuration, no patient data",
    response: M36SbarPolicyResponseSchema,
  },
  "PUT /api/v1/messaging/template-admin/sbar-policy": {
    summary:
      "Replace this organization's tighten-only SBAR policy (WP 3.3; messaging.template.manage). A minimum below the platform floor is 422 SBAR_POLICY_FLOOR_VIOLATION; a hint that looks like a patient identifier is 422 SBAR_HINT_PHI_DETECTED. Omitted fields return to the platform default. Returns the effective policy",
    body: M36PutSbarPolicyBodySchema,
    response: M36SbarPolicyResponseSchema,
  },
  "DELETE /api/v1/messaging/template-admin/sbar-policy": {
    summary:
      "Remove this organization's SBAR policy, restoring the platform defaults (204; messaging.template.manage)",
  },
  "POST /api/v1/messaging/channels/:id/messages/:messageId/tasks": {
    summary:
      "Convert a message into a task for an assignee (WP 3.4; messaging.send + channel visibility; 404 while the tenant flag `messaging.tasks` is off). 201 created, or 200 with created:false when the assignee already holds an ACTIVE task on the message (replay changes nothing). The patient is derived from the channel, never the body. 422 TASK_ASSIGNEE_INVALID (the assignee cannot read the channel), TASK_DUE_INVALID; 404 is one answer for a hidden channel, missing or deleted message. Tasks do not page anyone and are not the emergency path",
    body: M36ConvertTaskBodySchema,
    response: M36ConvertTaskResponseSchema,
    status: 201,
  },
  "POST /api/v1/messaging/channels/:id/medication-questions": {
    summary:
      "Ask a nurse about a medication (WP 3.10; messaging.send + channel visibility + a required Idempotency-Key; 404 while the tenant flags `messaging.medication_questions` AND `messaging.tasks` are not both on). The server builds the message from `text` (never parsed) and an optional read-only medication link, and creates a task for the patient's primary RN (or the chosen colleague) in ONE transaction. Only a care-team channel of a patient qualifies (422 MEDICATION_QUESTION_NOT_PATIENT_CHANNEL); the patient comes from the channel. 422 MEDICATION_QUESTION_ASSIGNEE_INVALID (chosen colleague not on the care team or not eligible), MEDICATION_QUESTION_NO_NURSE (nobody to route to and `allow_unrouted` is not true), CLINICAL_LINK_NOT_AVAILABLE (the caller may not link that medication; nothing is written). With allow_unrouted:true and no nurse the message is sent with no task and the supervisor audience is alerted (routed:false). 201 created; 200 created:false replays the same client_message_id. A message never creates or changes an order: orders are entered and signed in Orders. Not the emergency path. Read-audited against the message and patient",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36AskMedicationQuestionBodySchema,
    response: M36MedicationQuestionResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/channels/:id/medication-questions/options": {
    summary:
      "Who a medication question in this channel would go to (WP 3.10; messaging.read + channel visibility): the patient's primary RN when eligible, up to 20 eligible care-team colleagues (names only), and whether medication links are on. 200 {enabled:false} while the feature flags are off; a hidden channel is the uniform 404. Read-audited (it discloses care-team names)",
    response: M36MedicationQuestionOptionsResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/urgent-messages": {
    summary:
      "Send an urgent clinical message (WP 4.1, ADR-0068; messaging.send + messaging.urgent.send + channel visibility + a required Idempotency-Key; 404 while the tenant flags `messaging.urgent_clinical` AND `messaging.sbar` are not both on). The body is an SBAR document (`body_doc`) and ONE named recipient; the message is stored with urgency `urgent`, fixed at send, and cannot be edited. The recipient must be a qualified clinician (holds messaging.urgent.receive, never an aide), on the patient's care team, an active member of the channel, not the sender and admitted by the Part 2 gate: any failure is one uniform 422 URGENT_RECIPIENT_INVALID that names no reason. 422 URGENT_NOT_PATIENT_CHANNEL (only a patient's care-team channel qualifies; the patient comes from the channel), URGENT_SBAR_REQUIRED, SBAR_INVALID, CLINICAL_LINK_NOT_AVAILABLE. The recipient gets ONE generic in-app alert; nobody is paged, escalated or asked to acknowledge (WP 4.2 - 4.4), and the message text is never parsed. NOT the emergency path: critical symptoms follow the agency telephone procedure. 201 created; 200 created:false replays the same client_message_id (409 if that id names a different recipient). Read-audited against the message and patient",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36SendUrgentMessageBodySchema,
    response: M36UrgentMessageResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/channels/:id/role-send/resolution": {
    summary:
      "Who covers a role NOW, for the sender to confirm (role-based send, ADR-0081 PROPOSED; messaging.read + messaging.urgent.send + messaging.oncall.send + channel visibility + patient.read with caseload_or_scope on `patient_id` (no break-glass), otherwise 403; a patient the caller cannot see, outside the organisation or not this conversation's patient is the uniform 404 and the router is never asked; the uniform 404 while the tenant flag `messaging.role_send` is off). Read-only: nothing is paged or sent. Asks the guarded M19 EscalationRouter seam for TIER 1 only. `status` is covered (`people` are the user ids, display names and `rank`, the router's explicit primary or backup, primaries listed first, to choose from), coverage_gap, roster_not_connected (no M19 router is bound: coverage is UNKNOWN) not_configured, or lookup_failed (only while after-hours triage is on: the router or its store FAILED; a distinct status, never a coverage gap and never a person): in every status but covered `people` is empty and the sender must use the agency telephone procedure (there is NO fall-back to a backup tier or another role). `time_zone` is the roster's IANA zone; `shift_ends_at` only when the roster supplied a valid future instant. A role outside the closed list, a malformed patient id or an unknown key is a 422. `afterhours_triage` is true when the send will ALSO ask M19 for an after-hours triage call (ADR-0082; shown before the sender confirms). Never cached. Read-audited against the patient",
    query: M36RoleSendResolutionQuerySchema,
    response: M36RoleSendResolutionResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/afterhours-triage": {
    summary:
      "The fixed-text after-hours triage line of the given messages of this channel (ADR-0082 slices S4/S5, PROPOSED; messaging.read + channel visibility; the uniform 404 while the tenant flag `messaging.afterhours_triage` (with role send, response requests, urgent clinical and SBAR) is off, and for a hidden channel). `message_ids` is a comma-separated list of at most 50 message ids; only messages of THIS channel that asked M19 for a triage call get a line, others are absent. `state` is not_confirmed (M19 has not answered: shown as 'Triage call not confirmed', never a silent drop), opened, coalesced or no_coverage (M19's recorded answer), or withheld (the channel's patient is restricted under 42 CFR Part 2, or that could not be read: the outcome wording is not shown). `text` is chosen from a closed map; nothing from the triage call (no content, caller, disposition or phone) ever appears. Read only; a malformed id list is a 422. Never cached",
    query: M36AfterHoursLinesQuerySchema,
    response: M36AfterHoursLinesResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/role-send": {
    summary:
      "Send an urgent clinical message to the person who covers a ROLE, after the sender confirmed that person (role-based send, ADR-0081 PROPOSED; messaging.send + messaging.urgent.send + messaging.oncall.send + channel visibility + patient.read with caseload_or_scope on `patient_id` + a required Idempotency-Key + the urgent route's rate limit; the uniform 404 while the tenant flag `messaging.role_send` is off or for an invisible, missing or other-conversation patient). `recipient_user_id` is the confirmed person from the resolution read. The server re-resolves TIER 1 at send time: 422 ROLE_SEND_NO_COVERAGE when nobody is confirmed on call (a gap, an unconnected roster, no ladder; the message tells the sender to use the agency telephone procedure; NOTHING is sent and there is no fall-back to a backup tier, another role or a guessed person); 409 ROLE_SEND_RESOLUTION_CHANGED when the confirmed person no longer covers (nothing is sent, the sender confirms again). Otherwise it is the ordinary urgent send (see POST urgent-messages for the recipient qualification, SBAR and replay rules) and the response request stores the ROLE as well as the person. 503 ROLE_SEND_LOOKUP_FAILED when, with after-hours triage on, the router or its store failed (nothing is sent; never treated as a gap). With after-hours triage on, the send ALSO writes an id-only request for an M19 triage call in the same transaction (ADR-0082). 503 ROLE_SEND_UNAVAILABLE when response tracking (`messaging.ack_requests`) is off: a role send is never made without a record of the role. 201 created; 200 created:false replays the same client_message_id with the STORED role (a replay to the same person and role does not re-resolve and answers even if response tracking was turned off since); 409 ROLE_SEND_CLIENT_ID_REUSED when that id was used for a person-send or another role. The Idempotency-Key middleware caches refusals too: use a fresh key after a 409 or 422 refusal. Read-audited against the message and patient",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36SendRoleMessageBodySchema,
    response: M36RoleSendResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/channels/:id/urgent-messages/options": {
    summary:
      "Who can receive an urgent clinical message in this channel (WP 4.1; messaging.read + channel visibility): up to 30 qualified care-team colleagues who can see the channel (names only), never the caller. 200 {enabled:false} while the feature flags are off; a hidden channel is the uniform 404. Read-audited (it discloses care-team names)",
    response: M36UrgentMessageOptionsResponseSchema,
  },
  "GET /api/v1/messaging/escalations/unacknowledged": {
    summary:
      "The supervisor's queue of every acknowledgment request that still waits for a human (WP 4.9, ADR-0076; messaging.read + messaging.review, otherwise 403). Lists the organisation's pending, escalated and failed_unreachable requests, oldest deadline first (overdue longest first); acknowledged, resolved and cancelled requests are not listed. The default view is everything. The only filters are `status` and `overdue`, and they only narrow: the response always states `counts.unfiltered` (every waiting request in the organisation), `counts.matching`, whether a filter was applied and whether this page ends the list (`complete`, `next_cursor`); an unknown query key or an out-of-range value is a 422 and a malformed cursor a 422 INVALID_CURSOR, never ignored. A request whose thread the caller cannot open (not a member of the channel, or a Part 2 patient they are not released to) is still listed and counted as a `restricted` row: the request, channel, message, patient and assignee ids are withheld, while the assignee's display name, class, status, times, tier and note stay so the supervisor can chase it. Each visible row has ids, class, status, assignee (id and display name), the sender's display name (`requester_display_name`, also on a restricted row, ADR-0078), `request_ref` (the request's own id, the handle the supervisor reassign acts on, also on a restricted row), requested_at, deadline_at, overdue and overdue_seconds, tier, the escalation note (route_unavailable / ladder_exhausted) and delivery_failed. No message text and no patient name or label. Read-only: it never acknowledges, reassigns or resolves. Read-audited with one event per distinct patient the page discloses",
    query: M36UnacknowledgedQuerySchema,
    response: M36UnacknowledgedResponseSchema,
  },
  "GET /api/v1/messaging/inbox": {
    summary:
      "The smart work inbox (WP 6.1, ADR-0091; messaging.read): ONE read-only ranked queue of the caller's OWN waiting work: acknowledgment requests assigned to them, handoffs awaiting their answer, their active tasks, unread care-team conversations with mentions first. Ranking is a fixed rule table (band, then sub-rank, then soonest clock, then key), never a model, and every row carries the reason it ranks where it does. Urgent rows are never cut by `limit` (default 50, max 100); `band_counts` cover the whole list and `unavailable_sources` names any source that failed to read. Rows carry generic titles, ids and instants, never message text or a patient name; a request in a conversation the caller cannot open is a restricted row with no ids. 200 {enabled:false} while the tenant flag `messaging.smart_inbox` is off. Acts on nothing: every row points at the screen that owns the item. Never cached.",
    query: M36InboxQuerySchema,
    response: M36InboxResponseSchema,
  },
  "GET /api/v1/messaging/oncall/coverage": {
    summary:
      "Who is covering now for a role (WP 4.12, ADR-0080; messaging.read + messaging.oncall.read + patient.read with caseload_or_scope on `patient_id` (no break-glass), otherwise 403; a patient the caller cannot see or outside the organisation is the uniform 404 and the router is never asked; the uniform 404 while the tenant flag `messaging.oncall_directory` is off). Read-only: nothing is paged or sent. Asks the M19 EscalationRouter tier by tier (at most 4) for the role and the given patient's team, as of the server clock. `status` is covered, coverage_gap (the ladder has tier 1 and nobody covers it now: stated, never silent), roster_not_connected (no M19 router is bound: coverage is UNKNOWN, not empty) or not_configured (no ladder for the role). Each tier has display names only (null when a name cannot be found; no user id, contact detail or patient data), the roster's IANA `time_zone` (render times in it), and `shift_ends_at` only when the roster supplied a valid future instant, else null. A role outside the closed list, a malformed patient id or an unknown key is a 422. Responses are never cached. Read-audited against `patient_id` (it discloses the patient's care-team coverage)",
    query: M36OnCallCoverageQuerySchema,
    response: M36OnCallCoverageResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/snooze": {
    summary:
      "The caller's own snooze of a conversation, and whether it can be snoozed now (WP 4.10, ADR-0077; messaging.read; 404 while the tenant flag `messaging.notification_policy` is off or the conversation is not visible). `snoozable` is false while the caller is the sender or the assignee of an OPEN acknowledgment request in it; a snooze such a request voids is reported as not snoozed. Read-audited against the channel",
    response: M36SnoozeResponseSchema,
  },
  "PUT /api/v1/messaging/channels/:id/snooze": {
    summary:
      "Snooze a conversation's NON-URGENT out-of-band notices (push / SMS / email) for 5 minutes to 24 hours (WP 4.10, ADR-0077; messaging.read; a required Idempotency-Key). It never hides anything in the app and never quiets an urgent or acknowledgment-bound alert. 409 SNOOZE_URGENT_NOT_ALLOWED while the caller is the sender or the assignee of an open acknowledgment request in the conversation; 422 SNOOZE_DURATION_INVALID outside the bounds; one 404 while the flag is off or the conversation is not visible. Re-snoozing replaces the window",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36SnoozeBodySchema,
    response: M36SnoozeResponseSchema,
  },
  "DELETE /api/v1/messaging/channels/:id/snooze": {
    summary:
      "End the caller's snooze of a conversation (idempotent; cleared=false when none was set)",
    response: M36ClearedResponseSchema,
  },
  "GET /api/v1/messaging/reminders": {
    summary:
      "The caller's own pending message reminders, soonest first, with the per-user cap (WP 4.10, ADR-0077; messaging.read). Ids and instants only. Read-audited (a list)",
    response: M36ReminderListResponseSchema,
  },
  "PUT /api/v1/messaging/messages/:id/reminder": {
    summary:
      "Remind the caller of a NON-URGENT message at an instant 1 minute to 30 days ahead (WP 4.10, ADR-0077; messaging.read; a required Idempotency-Key; one reminder per message, setting again replaces the time). At most 25 pending: 409 REMINDER_LIMIT_REACHED. 409 REMINDER_URGENT_NOT_ALLOWED for an urgent message or one with an open acknowledgment request; 422 REMINDER_TIME_INVALID for a time without an offset or outside the bounds; one 404 while the flag is off or the message is missing, deleted or not visible. The reminder arrives as an alert with fixed generic text and a link, never the message",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36ReminderBodySchema,
    response: M36ReminderResponseSchema,
  },
  "DELETE /api/v1/messaging/messages/:id/reminder": {
    summary:
      "Cancel the caller's reminder on a message (idempotent; cleared=false when none was set)",
    response: M36ClearedResponseSchema,
  },
  "GET /api/v1/messaging/deliveries/:id/target": {
    summary:
      "Resolve the opaque id of an out-of-band link (`{origin}/n/{id}`) to its in-app target (WP 4.8, ADR-0075; messaging.read). The id is not an access grant: the delivery must be the CALLER's own, in the caller's organisation, the message must still exist in that channel and the caller must still be able to see the channel. A missing, malformed, someone else's, other-tenant, no-longer-visible or deleted target is one identical 404 (the id is never echoed). Returns three ids only (channel, message, and the open acknowledgment request on it, if any), no patient and no text. Read-only: opening a link never acknowledges anything. Read-audited against the delivery",
    response: M36DeliveryTargetResponseSchema,
  },
  "POST /api/v1/messaging/escalations": {
    summary:
      "Ask ONE named, qualified colleague to take clinical responsibility for a message the caller wrote (WP 4.2, ADR-0069; messaging.send + messaging.urgent.send + a required Idempotency-Key; rate limited per user, organisation and caller-colleague pair; 404 while the tenant flag `messaging.ack_requests` is off, 503 ACK_UNAVAILABLE when the flag cannot be read). The message must be in a patient care-team channel; the class is derived from the message (an urgent message needs its named recipient, any other is `important`) and the deadline is the platform default (important 60 min, urgent 15 min; provisional), so the body has only `message_id` and `assigned_user_id`. The assignee must be a care-team member of the channel who holds messaging.urgent.receive (never an aide), is admitted by the Part 2 gate and is not the caller: any failure is one uniform 422 ACK_ASSIGNEE_INVALID. 403 ACK_NOT_REQUESTER (not the author), 422 ACK_NOT_PATIENT_CHANNEL, 409 ACK_ALREADY_REQUESTED (another assignee). 201 created; 200 created:false replays the same request. An urgent message sent while the flag is on already has its request. NOT a page and NOT the emergency path. Read-audited against the request and patient",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36CreateAckBodySchema,
    response: M36AckCreateResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/escalations/:id": {
    summary:
      "One acknowledgment request with its append-only history (WP 4.2; messaging.read + the caller can see the request's channel). A missing, malformed, other-tenant or hidden-channel id is the same 404. Never writes anything: opening or reading a request does not acknowledge it. Read-audited against the request and patient",
    response: M36AckDetailResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/escalations": {
    summary:
      "The acknowledgment requests of one channel: every open request first, then the newest closed ones up to 100 in all (WP 4.2; messaging.read + channel visibility), for the thread card. Each carries `viewer_actions`, a hint from identity and state only (the server decides every action). Never writes anything. Read-audited against the channel",
    response: M36AckChannelListResponseSchema,
  },
  "POST /api/v1/messaging/escalations/:id/acknowledge": {
    summary:
      "The assigned clinician takes clinical responsibility (WP 4.2; messaging.read + messaging.urgent.receive; an aide cannot). An explicit authenticated action by the ASSIGNED user only, who must still be qualified now (active, keys, Part 2 gate): 403 ACK_NOT_ASSIGNEE for anyone else including the author and a supervisor, 403 ACK_NOT_QUALIFIED, 409 ACK_STATE_INVALID once resolved or cancelled. A repeat by the same user is 200 changed:false with no new event. Opening or reading never does this. Audited with the actor; the request must be settleable even while the creation flag is off. Read-audited",
    body: M36EmptyAckBodySchema,
    response: M36AckRequestResponseSchema,
  },
  "POST /api/v1/messaging/escalations/:id/reassign": {
    summary:
      "Move a request to another qualified colleague (WP 4.2; messaging.read, rate limited like create). Only the current assignee may at any open state (no qualification check, so a hand-off never strands the item); the requester may only until the request is taken (403 ACK_NOT_ASSIGNEE once acknowledged) and must still hold messaging.urgent.send. The new assignee passes the same checks as at create and differs from the current one and the requester (422 ACK_ASSIGNEE_INVALID otherwise, 403 ACK_NOT_PARTY for anyone else). The window restarts for the new assignee (status back to pending, new default deadline) and `requested_at` is kept. A repeat by the same actor is 200 changed:false. 409 once resolved or cancelled. Read-audited",
    body: M36ReassignAckBodySchema,
    response: M36AckRequestResponseSchema,
  },
  "GET /api/v1/messaging/escalations/:id/reassign-candidates": {
    summary:
      "Who the caller may hand THIS request to (ADR-0078, G-6; messaging.read + the caller can see the channel): care-team colleagues who can see the channel, hold messaging.urgent.receive and pass the Part 2 gate, never the sender or the current assignee; user ids and display names only, up to 50; rate limited like reassign. The same party rules as reassign: 403 ACK_NOT_PARTY for anyone but the sender or the assignee, 403 ACK_NOT_ASSIGNEE once the request is taken and the caller is the sender, 409 ACK_STATE_INVALID when closed, one 404 when missing or the channel is hidden. Read-only",
    response: M36AckReassignCandidatesResponseSchema,
  },
  "GET /api/v1/messaging/escalations/:id/supervisor-reassign-candidates": {
    summary:
      "The same list for a supervisor (ADR-0078, G-2; messaging.read + messaging.review, otherwise 403). Works on a request the supervisor cannot open (no channel visibility is needed or checked) and returns user ids and display names of eligible colleagues only: no channel, message or patient id. A supervisor the Part 2 gate walls off from the patient gets an EMPTY list (the care team is never named to them). Rate limited like reassign. 404 when the request is missing or in another organisation; 409 ACK_STATE_INVALID unless the request still waits (pending, escalated or failed_unreachable). Read-only",
    response: M36AckReassignCandidatesResponseSchema,
  },
  "POST /api/v1/messaging/escalations/:id/supervisor-reassign": {
    summary:
      "A supervisor moves a request that still WAITS to an eligible colleague (ADR-0078, G-2; messaging.read + messaging.review, otherwise 403; a required Idempotency-Key; rate limited like reassign). The body is the new assignee and a REQUIRED reason_code from a fixed non-clinical set (assignee_unreachable, assignee_unable_to_sign_in, assignee_off_shift, coverage_change, workload, other_operational; assignee_left_organisation is written only by the offboarding run and is a 422 here); there is no free text. It acts on pending, escalated and failed_unreachable requests only (409 ACK_STATE_INVALID for acknowledged, resolved or cancelled), needs no channel membership, reads no conversation and acknowledges nothing: only the new assignee, signed in as themselves, can take responsibility. The new assignee passes the same checks as a normal reassign and differs from the sender and the current assignee (422 ACK_ASSIGNEE_INVALID, one answer for every reason, including naming the supervisor themselves and a supervisor the Part 2 gate walls off). At most 5 supervisor moves of one request per rolling 24 hours (409 ACK_SUPERVISOR_REASSIGN_LIMIT). The window restarts (status back to pending, new default deadline, tier 0) so the escalation timer is re-armed, the history (`events[].reason_code`) records the supervisor as the actor with the reason, and the previous assignee, the new assignee and the sender are told in-app with generic text. The response names the request by `request_ref` only: no channel, message or patient id. A repeat of the supervisor's own reassign with the same reason is 200 changed:false",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36SupervisorReassignBodySchema,
    response: M36AckSupervisorReassignResponseSchema,
  },
  "POST /api/v1/messaging/escalations/:id/resolve": {
    summary:
      "Close an acknowledged request (WP 4.2; messaging.read + messaging.urgent.receive). The assigned user only; 409 ACK_NOT_ACKNOWLEDGED before the request has been acknowledged. A repeat is 200 changed:false. Resolving never writes an order or a chart note (those go through their owning modules). Read-audited",
    body: M36EmptyAckBodySchema,
    response: M36AckRequestResponseSchema,
  },
  "GET /api/v1/messaging/tasks": {
    summary:
      "The caller's own tasks (WP 3.4; messaging.read): scope assigned|created, state active|closed|all, limit up to 100 (default 50), overdue first. Rows whose channel the caller can no longer view are omitted. 200 {enabled:false,tasks:[]} while the tenant flag `messaging.tasks` is off. Read-audited (list)",
    query: M36ListTasksQuerySchema,
    response: M36TaskListResponseSchema,
  },
  "GET /api/v1/messaging/tasks/:taskId": {
    summary:
      "One task and its append-only events (WP 3.4; messaging.read). Only the creator or assignee sees it, and only while they can still view the channel; a missing, foreign, hidden or flag-off task is ONE 404. `allowed_actions` is computed server-side. Read-audited against the task and its patient",
    response: M36TaskDetailResponseSchema,
  },
  "POST /api/v1/messaging/tasks/:taskId/accept": {
    summary:
      "Accept a task (WP 3.4; messaging.send; assignee only). Repeating on an accepted task returns it unchanged. 403 when the caller may not take this action, 409 TASK_STATE_CONFLICT from a closed task, 404 uniform",
    response: M36TaskResponseSchema,
  },
  "POST /api/v1/messaging/tasks/:taskId/complete": {
    summary:
      "Complete a task (WP 3.4; messaging.send; assignee only). A clinical task (patient channel, or flagged at creation) needs a closing reason CODE (422 TASK_CLOSE_REASON_REQUIRED; unknown code 422 TASK_CLOSE_REASON_INVALID); no free text. 403 when the caller may not complete, 409 TASK_STATE_CONFLICT, 404 uniform",
    body: M36CloseTaskBodySchema,
    response: M36TaskResponseSchema,
  },
  "POST /api/v1/messaging/tasks/:taskId/cancel": {
    summary:
      "Cancel a task (WP 3.4; messaging.send; creator or assignee). Same closing-reason rule as complete. 403 when the caller may not cancel, 409 TASK_STATE_CONFLICT, 404 uniform",
    body: M36CloseTaskBodySchema,
    response: M36TaskResponseSchema,
  },
  "POST /api/v1/messaging/tasks/:taskId/reassign": {
    summary:
      "Hand a task to another user (WP 3.4; messaging.send; creator or assignee). The new assignee must be able to read the channel (422 TASK_ASSIGNEE_INVALID) and must not already hold an active task on the message (409 TASK_ASSIGNEE_ALREADY_HAS_ACTIVE). The task returns to open and any needs-owner flag clears. 403 when the caller may not reassign, 409 TASK_STATE_CONFLICT, 404 uniform",
    body: M36ReassignTaskBodySchema,
    response: M36TaskResponseSchema,
  },
  "GET /api/v1/messaging/handoffs": {
    summary:
      "The caller's own clinical handoffs (WP 3.5; messaging.read): scope incoming|outgoing, state active|closed|all, limit up to 100 (default incoming/active/50). Rows carry counts and allowed_actions but no items and no patient. 200 {enabled:false,handoffs:[]} while the tenant flag `messaging.handoffs` is off. Read-audited (list)",
    query: M36ListHandoffsQuerySchema,
    response: M36HandoffListResponseSchema,
  },
  "GET /api/v1/messaging/handoffs/caseload": {
    summary:
      "The caller's own caseload patients that can be handed off (WP 3.5; messaging.read + patient.read; 404 while the tenant flag is off): patient id, 'First L.' display name and MRN last four, at most 200. Read-audited (list)",
    response: M36HandoffCaseloadResponseSchema,
  },
  "POST /api/v1/messaging/handoffs/prefill": {
    summary:
      "Open work for the chosen caseload patients (WP 3.5; messaging.send + patient.read; 404 while the flag is off). A pure READ: nothing is written or published. 1 to 50 patients, every one on the caller's caseload (else 422 HANDOFF_ITEM_INVALID). Per patient the offerable items (the patient itself, the next visit within 48 hours, pending refill requests, open symptom follow-ups, the caller's active tasks) and `unavailable_sources`: item kinds whose owning module could not be read, which are NOT included. Callbacks are not offered in this version",
    body: M36HandoffPrefillBodySchema,
    response: M36HandoffPrefillResponseSchema,
  },
  "POST /api/v1/messaging/handoffs": {
    summary:
      "Offer a handoff to one colleague (WP 3.5; messaging.send + patient.read; 404 while the flag is off). Items are (kind, ref_id, patient_id) pointers; the server re-verifies every one against the caller's caseload and the owning module (422 HANDOFF_ITEM_INVALID, HANDOFF_ITEMS_REQUIRED, HANDOFF_TOO_MANY_ITEMS) and refuses an ineligible receiver with one uniform 422 HANDOFF_RECIPIENT_INVALID. 201 created; 200 created:false returns the caller's own open offer to the same person unchanged (the new body is ignored; cancel and re-offer to change it). 409 HANDOFF_ITEM_CONFLICT when an item is already part of another open handoff (no data about it). Until the receiver accepts an item the sender stays accountable for it. No paging",
    body: M36OfferHandoffBodySchema,
    response: M36OfferHandoffResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/handoffs/policy": {
    summary:
      "The effective handoff expiry (WP 3.5; messaging.send; 404 while the flag is off): minutes, the platform maximum (240; a tenant may only shorten it, minimum 15) and whether the tenant customised it. PROVISIONAL numbers",
    response: M36HandoffPolicyViewSchema,
  },
  "GET /api/v1/messaging/handoffs/:handoffId": {
    summary:
      "One handoff with its items (WP 3.5; messaging.read). Only the sender or the receiver sees it; a missing, foreign and flag-off handoff is ONE 404. Each item shows the patient label and a live status re-read from the owning module (`summary.state` ok|gone|unavailable|restricted; a patient the viewer may not see under Part 2 is `restricted` with no label or ids). `allowed_actions` is computed server-side. Read-audited against the handoff and against EVERY patient it discloses (one read event per patient)",
    response: M36HandoffResponseSchema,
  },
  "POST /api/v1/messaging/handoffs/:handoffId/accept": {
    summary:
      "Accept chosen items (WP 3.5; messaging.send; receiver only; 1 to 250 item ids). Accountability for exactly those items moves to the caller; the handoff stays offered while any item is pending. A task item also reassigns that task to the caller in the same transaction (422 HANDOFF_ITEM_NOT_TRANSFERABLE refuses the whole call). Repeating an accept returns the handoff unchanged. 409 HANDOFF_STATE_CONFLICT after the deadline or from a closed handoff, 403 for the sender, 404 uniform",
    body: M36AcceptHandoffBodySchema,
    response: M36HandoffResponseSchema,
  },
  "POST /api/v1/messaging/handoffs/:handoffId/decline": {
    summary:
      "Decline chosen items, or every pending item when `item_ids` is omitted (WP 3.5; messaging.send; receiver only). Declined items stay with the sender; when nothing is pending the handoff closes and the sender and supervisors are alerted. 409 HANDOFF_STATE_CONFLICT, 403 for the sender, 404 uniform",
    body: M36DeclineHandoffBodySchema,
    response: M36HandoffResponseSchema,
  },
  "POST /api/v1/messaging/handoffs/:handoffId/cancel": {
    summary:
      "Withdraw an offered handoff (WP 3.5; messaging.send; sender only). Pending items become cancelled and stay with the sender; accepted items keep their new owner. Repeating returns the handoff unchanged. 403 for the receiver, 409 HANDOFF_STATE_CONFLICT from another closed state, 404 uniform",
    response: M36HandoffResponseSchema,
  },
  "PUT /api/v1/messaging/template-admin/handoff-policy": {
    summary:
      "Set this organization's handoff expiry in minutes (WP 3.5; messaging.template.manage). Tighten-only: 15 to 240, anything else is 422 HANDOFF_POLICY_INVALID. The shorter value also applies to offers already open. Returns the effective policy",
    body: M36PutHandoffPolicyBodySchema,
    response: M36HandoffPolicyViewSchema,
  },
  "DELETE /api/v1/messaging/template-admin/handoff-policy": {
    summary:
      "Remove this organization's handoff expiry override, restoring the platform default of 240 minutes (WP 3.5; messaging.template.manage). Returns the effective policy (200)",
    response: M36HandoffPolicyViewSchema,
  },
  "GET /api/v1/messaging/review-items": {
    summary:
      "The lifecycle review queue (WP 3.8; messaging.read + messaging.review + patient.read): open messaging tasks of a patient who was discharged, died or transferred out, waiting for a supervisor. state open|resolved|all (default open), limit up to 100 (default 50); open first, oldest first. Org-wide for the permission holder. A patient the caller may not see under Part 2 is a `restricted` row (no patient fields, no actions) that is still listed. No message text. 200 {enabled:false,items:[]} while the tenant flag `messaging.tasks` is off. Read-audited against EVERY patient it discloses (one event per patient)",
    query: M36ListReviewItemsQuerySchema,
    response: M36ReviewListResponseSchema,
  },
  "POST /api/v1/messaging/review-items/:reviewItemId/reassign": {
    summary:
      "Reassign the item's task to an eligible colleague (WP 3.8; messaging.read + messaging.review + patient.read; 404 while the flag is off). The target must be an active user who can read the task's channel (Part 2 included), differ from the current assignee and hold no other active task on the message (422 REVIEW_ASSIGNEE_INVALID). Resolves the item as reassigned and tells the new assignee. Repeating the same call returns the item unchanged; any other state is 409 REVIEW_ITEM_STATE_CONFLICT. A missing, foreign, restricted and flag-off item is ONE 404. Nothing is deleted",
    body: M36ReassignReviewBodySchema,
    response: M36ReviewItemResponseSchema,
  },
  "POST /api/v1/messaging/review-items/:reviewItemId/close": {
    summary:
      "Close the item's task with a reason code (WP 3.8; messaging.read + messaging.review + patient.read; 404 while the flag is off). action_taken and handled_elsewhere complete the task; no_action_needed, unable_to_complete and duplicate cancel it. There is no free-text justification: the code is the justification. Repeating the same call returns the item unchanged; any other state is 409 REVIEW_ITEM_STATE_CONFLICT. A missing, foreign, restricted and flag-off item is ONE 404. Nothing is deleted",
    body: M36CloseReviewBodySchema,
    response: M36ReviewItemResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/messages/:messageId/chart-promotions": {
    summary:
      "Propose that a secure message belong in the chart (WP 3.7; messaging.send + messaging.promote + patient.read; 404 while the flag `messaging.promotions` is off). The target is exactly (m8, encounter_addendum) or (m14, idg_agenda_item); any other module or kind is 422 and there is no path to an order. The patient is derived from the channel (422 PROMOTION_SOURCE_NOT_PATIENT_LINKED for a message outside a patient's channel); a hidden channel, a deleted message, a missing permission and a Part 2 denial are ONE 404. `suggested_target_ref` (m14 only) is an IDG meeting of the organisation (422 PROMOTION_SUGGESTED_REF_INVALID). The proposal stores a pointer, the author and sent time and a hash of the body, never the text. Nothing is written to the chart until a reviewer accepts in the owning module. 201 created; 200 created:false replays the existing proposed or accepted request; an edited message supersedes the old proposal. Read-audited against the patient",
    body: M36RequestPromotionBodySchema,
    response: M36RequestPromotionResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/channels/:id/messages/:messageId/chart-promotions": {
    summary:
      "The proposals on one message (WP 3.7; messaging.read + patient.read; 404 while the flag is off). Only what the caller may already read: the requester, or a channel viewer who passes the Part 2 gate for the patient. Metadata only: no text, no hash. Read-audited (list)",
    response: M36MessagePromotionsResponseSchema,
  },
  "GET /api/v1/messaging/chart-promotions": {
    summary:
      "The caller's own chart-promotion proposals (WP 3.7; messaging.read): status active|closed|all (default active), limit up to 100 (default 50). 200 {enabled:false,promotions:[]} while the tenant flag `messaging.promotions` is off. Read-audited (list)",
    query: M36ListPromotionsQuerySchema,
    response: M36PromotionListResponseSchema,
  },
  "GET /api/v1/messaging/chart-promotions/:promotionId": {
    summary:
      "One chart-promotion proposal (WP 3.7; messaging.read + patient.read; 404 while the flag is off). Visible to the requester or to a channel viewer who passes the Part 2 gate; a missing, foreign, hidden and flag-off proposal is ONE 404. `allowed_actions` is computed server-side; `result_ref` and `decided_by` appear only after the owning module reports its decision. Read-audited against the proposal and the patient",
    response: M36PromotionResponseSchema,
  },
  "POST /api/v1/messaging/chart-promotions/:promotionId/withdraw": {
    summary:
      "Take back a proposal that is still waiting (WP 3.7; messaging.send + messaging.promote + patient.read; requester only; 404 while the flag is off). Repeating returns it unchanged. 409 PROMOTION_STATE_CONFLICT once a reviewer has decided it, 403 for anyone but the requester, 404 uniform. A reviewer who already signed in the owning module still wins: the proposal then reads accepted",
    response: M36PromotionResponseSchema,
  },
  "POST /api/v1/messaging/dm": {
    summary: "Open or find a 1:1 DM channel (idempotent; 200/201)",
    body: M36OpenDmBodySchema,
    response: M36OpenDmResponseSchema,
  },
  "POST /api/v1/messaging/groups": {
    summary: "Create a staff group conversation without a patient context",
    body: M36CreateGroupBodySchema,
    response: M36OpenDmResponseSchema,
  },
  "GET /api/v1/messaging/dm/staff": {
    summary: "Search active staff eligible for a direct conversation",
    query: M36DmStaffSearchQuerySchema,
    response: M36DmStaffSearchResponseSchema,
  },
  "POST /api/v1/messaging/patients/:patientId/care-team-channel": {
    summary: "Open or provision an authorized patient care-team conversation",
    response: M36OpenCareTeamConversationResponseSchema,
  },
  "GET /api/v1/messaging/channels/:id/members": {
    summary:
      "Full active member list of a channel (messaging.manage_members + channel_member_admin; 403 for a DM)",
    response: M36ChannelMembersResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/archive": {
    summary:
      "Archive a discipline/location channel (org_admin only; 204, idempotent; 409 CHANNEL_LIFECYCLE_MANAGED for care_team/bereavement/on_call/announcement; 403 for a DM)",
  },
  "POST /api/v1/messaging/channels/:id/unarchive": {
    summary:
      "Unarchive a discipline/location channel (org_admin only; 204, idempotent; 409 CHANNEL_LIFECYCLE_MANAGED for care_team/bereavement/on_call/announcement; 403 for a DM)",
  },
  "POST /api/v1/messaging/channels/:id/members": {
    summary:
      "Add a manual member (admin override on auto channels; 204). 422 MEMBER_CATEGORY_NOT_ALLOWED when the identity holds a patient_family, external_auditor or platform_staff role",
    body: M36AddMemberBodySchema,
  },
  "DELETE /api/v1/messaging/channels/:id/members/:userId": {
    summary: "Remove a channel member (204)",
  },
  "POST /api/v1/messaging/announce": {
    summary: "Post to the tenant announcement channel (org_admin; 201; Idempotency-Key required)",
    headers: IDEMPOTENCY_KEY_HEADER,
    body: M36AnnounceBodySchema,
    response: M36SendMessageResponseSchema,
  },
  "GET /api/v1/messaging/announcements/:messageId/receipts": {
    summary:
      "Who has read one announcement: counts plus capped reader / unread lists (messaging.announce; 404 outside the announcement channel)",
    response: M36AnnouncementReceiptsResponseSchema,
  },
  "POST /api/v1/messaging/messages/:messageId/emergency": {
    summary:
      "Declare a message an EMERGENCY (ADR-0106, PROPOSED; messaging.send; only the AUTHOR of a live message, else the uniform 404). Freezes the audience (every other active member of the channel, at most 500, none = typed 422 EMERGENCY_NO_RECIPIENTS) and alarms each of them until they acknowledge; the 15-minute deadline is the database's. A repeat is 200 `created:false` and leaves the audience untouched. The uniform 404 while the tenant flag `messaging.emergency` is off, before the request is parsed. The lock-screen text is fixed and names no channel, patient or sender. Never cached",
    response: M36EmergencyCreatedSchema,
  },
  "GET /api/v1/messaging/messages/:messageId/emergency": {
    summary:
      "Who has and has not acknowledged an emergency (ADR-0106 D6; messaging.send; only the AUTHOR, anyone else and an unknown id are the uniform 404, as is a tenant with the flag off). Counts plus every recipient with their acknowledgment instant. Never cached",
    response: M36EmergencyDetailSchema,
  },
  "GET /api/v1/messaging/emergencies": {
    summary:
      "The caller's OWN emergencies, newest first, with counts (ADR-0106; messaging.send; uniform 404 while the tenant flag `messaging.emergency` is off). Never cached",
    response: M36EmergencyListSchema,
  },
  "GET /api/v1/messaging/emergencies/mine": {
    summary:
      "The alarms addressed to the caller, waiting first (ADR-0106; messaging.read; uniform 404 while the tenant flag `messaging.emergency` is off). Ids and instants only. Never cached",
    response: M36EmergencyMineSchema,
  },
  "POST /api/v1/messaging/emergencies/:emergencyId/ack": {
    summary:
      "Acknowledge an emergency for yourself (ADR-0106 D4; messaging.read; idempotent: a repeat is `already:true` with the first instant; not in the frozen audience, the author included, is the uniform 404; uniform 404 while the tenant flag `messaging.emergency` is off). No user field: nobody acknowledges for someone else. Never cached",
    response: M36EmergencyAcknowledgedSchema,
  },
  "POST /api/v1/messaging/announcements/:messageId/ack-broadcast": {
    summary:
      "Require acknowledgment of an announcement (WP 6.8, ADR-0097; messaging.announce; only the AUTHOR of a live announcement, else the uniform 404). Freezes the audience (every active member but the author) and returns the counts; a repeat is 200 `created:false` and leaves the audience untouched. The uniform 404 while the tenant flag `messaging.ack_broadcast` is off, before the request is parsed. A tenant above 5000 active members is a typed 422. The body is optional in practice (an empty POST still works): `deadlineAt` (ISO, 5 minutes to 90 days ahead, else a typed 422 ACK_BROADCAST_DEADLINE_INVALID) is a DISPLAY-ONLY deadline fixed at creation: passing it marks the broadcast past deadline on the author's list and triggers no reminder, push, SMS, email or escalation. Never cached",
    body: M36AckBroadcastCreateBodySchema,
    response: M36AckBroadcastCreatedSchema,
  },
  "POST /api/v1/messaging/announcements/:messageId/ack-broadcast/withdraw": {
    summary:
      "Withdraw the acknowledgment requirement (WP 6.8, ADR-0097 D14; messaging.announce; only the broadcast's CREATOR, anyone else and an unknown id are the uniform 404, as is a tenant with the flag off, before the request is parsed). One-way and idempotent on the database clock: a repeat is 200 `already:true` with the original instant. Recipients are no longer asked (the broadcast leaves their `mine` list and acknowledging it is a 404); acknowledgments already recorded are kept and stay visible to the author. No body, no user field. Never cached",
    response: M36AckBroadcastWithdrawnSchema,
  },
  "GET /api/v1/messaging/announcements/:messageId/ack-broadcast": {
    summary:
      "Who has not acknowledged one announcement (WP 6.8, ADR-0097; messaging.announce; the uniform 404 for an announcement with no broadcast and while the flag is off). Counts cover the whole frozen audience; people are paged exactly (filter pending|acknowledged|ineligible|all, limit up to 200, offset), nothing is cut. A recipient who is no longer an active member is `ineligible`, never a silent non-reader; `outsideAudience` counts active staff who joined after publish. Display names, states and instants only, never message text. Read-audited against the message. Never cached",
    query: M36AckBroadcastDetailQuerySchema,
    response: M36AckBroadcastDetailSchema,
  },
  "GET /api/v1/messaging/ack-broadcasts": {
    summary:
      "The acknowledge-required announcements of the organisation, newest first, with counts (WP 6.8, ADR-0097; messaging.announce; the uniform 404 while the tenant flag is off). No person and no message text. Never cached",
    response: M36AckBroadcastListSchema,
  },
  "GET /api/v1/messaging/ack-broadcasts/mine": {
    summary:
      "The caller's OWN acknowledge-required announcements (WP 6.8, ADR-0097; messaging.read; the uniform 404 while the tenant flag is off): ids and instants, waiting ones carry `acknowledgedAt:null`. Never cached",
    response: M36AckBroadcastMineSchema,
  },
  "POST /api/v1/messaging/announcements/:messageId/ack": {
    summary:
      "Acknowledge an announcement as yourself (WP 6.8, ADR-0097; messaging.read). Explicit, no body and no user field: the actor is the session. Idempotent: a repeat returns the original instant with `already:true`. Opening an announcement never acknowledges it. The author, a person who joined after publish, a person no longer active, another tenant and an unknown id are all the same 404; so is a tenant with the flag off. Never cached",
    response: M36AckBroadcastAcknowledgedSchema,
  },
  "POST /api/v1/messaging/department-channels": {
    summary:
      "Find-or-create a discipline or location department channel (messaging.announce; 201 created, 200 found, 404 foreign subject)",
    body: M36CreateDepartmentChannelBodySchema,
    response: M36CreateDepartmentChannelResponseSchema,
  },

  // notification preferences & endpoints (§4.2; SELF-only)
  "GET /api/v1/notifications/preferences": {
    summary: "Read the actor's notification preferences",
    response: M36NotificationPreferencesResponseSchema,
  },
  "PUT /api/v1/notifications/preferences": {
    summary: "Replace preferences (INVALID_ROUTING_MAP 422 / VACATION_FORWARD_* 409)",
    body: M36PreferencesBodySchema,
    response: M36PutPreferencesResponseSchema,
  },
  "POST /api/v1/notifications/endpoints": {
    summary:
      "Register a push/sms/email delivery endpoint (201); a native install (installId) re-registering with a rotated token replaces its token in place (ADR-0105)",
    body: M36RegisterEndpointBodySchema,
    response: M36DeliveryEndpointResponseSchema,
  },
  "GET /api/v1/notifications/endpoints": {
    summary:
      "List the caller's own delivery endpoints (provider, install, environment, status); never the token",
    response: M36EndpointListResponseSchema,
  },
  "POST /api/v1/notifications/endpoints/:id/verify": {
    summary: "Confirm an endpoint verification token",
    body: M36VerifyEndpointBodySchema,
    response: M36DeliveryEndpointResponseSchema,
  },
  "DELETE /api/v1/notifications/endpoints/:id": { summary: "Remove a delivery endpoint (204)" },

  // device and session manager (WP 5.5, ADR-0083 PROPOSED)
  "GET /api/v1/devices": {
    summary:
      "The caller's OWN staff sessions as devices (any authenticated organisation-bound caller; own sessions only). Each has a coarse label (browser and operating system only), created and last-used times, `push_registered` (a verified push endpoint is linked to the session) and `current` (the session making this request, listed first). Never returns the session token, the IP address, the raw user agent or an endpoint value. Not cached",
    response: M36DeviceListResponseSchema,
  },
  "DELETE /api/v1/devices/:id": {
    summary:
      "Revoke one of the caller's own sessions, in one transaction: the session is deleted (its next REST call is 401 and a socket handshake with it is refused), every endpoint linked to it is expired, and an `m36.session.revoked` audit row is written; then the session's live sockets are closed on every api node. `current:true` means the caller revoked the session making this request and must sign in again. A session that is not the caller's, an unknown id and one already revoked are the same 404 (no existence oracle; a repeat is a 404). If closing the sockets fails the revoke still stands and the realtime re-check ends the socket within a minute",
    response: M36DeviceRevokeResponseSchema,
  },
  "GET /api/v1/messaging/governance/sessions": {
    summary:
      "Security officer: another user's staff sessions bound to the officer's organisation (messaging.sessions.manage). Same fields as GET /devices. A user with no sessions in this organisation, an unknown user and another tenant's user are all an empty list (never an error, never another tenant's data). Audited as m36.session.admin_listed. Not cached",
    query: M36SessionAdminListQuerySchema,
    response: M36DeviceListResponseSchema,
  },
  "DELETE /api/v1/messaging/governance/sessions/:id": {
    summary:
      "Security officer: revoke one staff session bound to the officer's organisation (messaging.sessions.manage + a fresh step-up for `messaging.sessions.revoke`, else 403 STEP_UP_REQUIRED). Same transaction and socket close as DELETE /devices/{id}, with the owner's endpoints expired under the owner's scope; audited with actor and target (severity warn). A session of another organisation, a pre-organisation session, an unknown id and one already revoked are the same 404",
    response: M36DeviceRevokeResponseSchema,
  },

  // workforce offboarding (WP 5.9, ADR-0084 PROPOSED)
  "GET /api/v1/messaging/governance/offboarding/:userId": {
    summary:
      "Security officer: dry run of a departed user's offboarding in the officer's organisation (messaging.offboarding.manage). Returns, per item (sessions and devices, channel memberships, tasks, handoffs, acknowledgment requests assigned and sent, untracked urgent messages, on-call seats, scheduled sends, reminders and snoozes, drafts), a state (pending, needs_person, kept, advisory, done) and counts. Nothing changes. Counts and fixed keys only: no name, message or patient. A user who has not left is 409 OFFBOARDING_USER_ACTIVE; an unknown user and another tenant's user are the same 404. Audited as m36.offboarding.viewed. Not cached",
    response: M36OffboardingResponseSchema,
  },
  "POST /api/v1/messaging/governance/offboarding/:userId/execute": {
    summary:
      "Security officer: run a departed user's offboarding (messaging.offboarding.manage + messaging.read + messaging.review, the supervisor-reassign keys, + a fresh step-up for `messaging.offboarding.execute`, else 403 STEP_UP_REQUIRED). Idempotent and resumable: every step recounts the live rows, so a repeat finishes what a partial failure left and changes nothing otherwise (`acted` is 0). Order: sessions and endpoints (the ADR-0083 revoke), memberships, tasks, handoffs, acknowledgment requests (the ADR-0078 supervisor reassign with reason assignee_unable_to_sign_in; one nobody can take stays assigned and visible with one supervisor alert), scheduled sends, reminders and snoozes removed; drafts and past messages kept. Returns the same shape as the preview with the state after the run (`needs_person` and `failed` items keep `complete` false). Audited as m36.offboarding.executed with counts only",
    response: M36OffboardingResponseSchema,
  },

  // response analytics (WP 6.2, ADR-0092 PROPOSED), served by M33 over the M36 seam
  "GET /api/v1/messaging/analytics/response": {
    summary:
      "Compliance / operations: aggregate response analytics (messaging.analytics.read; 404 while the tenant flag messaging.response_analytics is off). Acknowledgment latency (median), share acknowledged before the deadline, escalation rate and handoff acceptance for a window of at most 92 days (default 30); from and to are snapped by the server to COMPLETED whole UTC days (from floored to its day start, to = the start of the day after its day, capped at the start of the current UTC day, so today is never served; the default is the 30 completed days before today; a window with no completed day answers insufficient_data) and the snapped values are echoed, with a breakdown by ack class or by clinical discipline (the assignee's clinical role key, never the person). AGGREGATES ONLY: no person, patient or message content in the body. A group with fewer than minCohort (provisional 5) distinct people is withheld, and the combined hidden residual must itself involve at least minCohort distinct people, else the next-smallest visible group is withheld too (suppressedGroups counts them, never names them); if that cannot be reached the breakdown is withheld (breakdownWithheld true); fewer than minCohort people in the whole organisation is status insufficient_data. Handoff figures are null under the same floor. There is no individual-level view. Not cached",
    query: M36ResponseAnalyticsQuerySchema,
    response: M36ResponseAnalyticsResponseSchema,
  },

  // message retention and legal hold (WP 5.6, ADR-0086 PROPOSED)
  "GET /api/v1/messaging/governance/retention": {
    summary:
      "Compliance officer: message retention view (messaging.retention.manage). Per class (care_related 7y, bereavement 7y, operational 1y, platform defaults, read-only) the counts the last weekly scan planned (eligible, held, capped) and the pending M4 destruction certificate it opened; the next scan time (Sunday 02:00 UTC); destruction_mode is the executor's state for this tenant: off (the tenant ops flag messaging.retention_destruction is off, the default), dry_run (on, but the deployment has not set M36_RETENTION_DESTRUCTION_EXECUTE: it reports and deletes nothing) or live (it destroys messages under an APPROVED M4 certificate, never a held one). Ids, counts and dates only. Not cached",
    response: M36RetentionOverviewResponseSchema,
  },
  "GET /api/v1/messaging/governance/legal-holds": {
    summary:
      "Compliance officer: the organisation's legal holds (messaging.retention.manage) with scope ids (channels, users, patients, or org-wide), the placing staff member's id and display name (placed_by_name, null when the directory cannot resolve it) and the number of messages each active hold covers now. Hold names are shown; no message and no patient. Not cached",
    response: M36HoldListResponseSchema,
  },
  "POST /api/v1/messaging/governance/legal-holds": {
    summary:
      "Compliance officer: place a legal hold on messages (messaging.retention.manage + a fresh step-up for `messaging.legal_hold.apply`, else 403 STEP_UP_REQUIRED). Name channels, users and/or patients, or hold the whole organisation (org_wide, alone); a reason of at least 10 characters is required (422). Written through M4's seam in one transaction: the hold, its data.legal_hold_applied audit row with the reason, the m4.legal_hold.applied outbox event and a bounded materialisation of the per-message overlay (the weekly scan covers any remainder; enforcement also reads the live criteria). A held message cannot be edited (409 MESSAGE_UNDER_LEGAL_HOLD)",
    body: M36ApplyHoldBodySchema,
    response: M36HoldResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/governance/legal-holds/:id/release-preview": {
    summary:
      "Compliance officer: what releasing a hold would do (messaging.retention.manage): held_messages and eligible_on_release (past their retention window and held by no other active hold). Another tenant's or an unknown hold is 404. Read-audited. Not cached",
    response: M36ReleasePreviewResponseSchema,
  },
  "POST /api/v1/messaging/governance/legal-holds/:id/release": {
    summary:
      "Compliance officer: release a legal hold (messaging.retention.manage + a fresh step-up for `messaging.legal_hold.release`, else 403 STEP_UP_REQUIRED). A reason of at least 10 characters (422) and the eligible count the officer saw in the preview; the server recomputes and a different number is 409 RELEASE_PREVIEW_STALE with nothing changed. 404 unknown or another tenant's hold, 409 ALREADY_RELEASED. Audited as data.legal_hold_released with the reason. No clock extension: messages are eligible again on their original clock",
    body: M36ReleaseHoldBodySchema,
    response: M36HoldResponseSchema,
  },

  // redaction of a message (WP 5.6, ADR-0055 item 7, ADR-0086 PROPOSED)
  "POST /api/v1/messaging/governance/redactions": {
    summary:
      "Compliance officer: ask for a message to be redacted (messaging.redact.request; message_id and a reason of 10 to 1000 characters, 422). No channel membership is needed and the requester never sees the body. The request already takes the message out of search and blocks edits (409 MESSAGE_REDACTED); nothing is masked until a DIFFERENT person approves. One request per message (409 REDACTION_EXISTS); an unknown or another tenant's message is 404. A legal hold does not block it: a redaction only masks, the cipher is retained. Audited by the table's trigger (the reason text is left out)",
    body: M36RequestRedactionBodySchema,
    response: M36RedactionResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/governance/redactions": {
    summary:
      "Compliance officer: the newest redactions (messaging.redact.request, messaging.redact.approve or messaging.redact.countersign) with status (requested, awaiting_countersign, approved or lapsed), the requester, approver and countersigner ids and display names, instants and whether an active legal hold covers the message now; single_officer_fallback_available says whether the PROVISIONAL self-approve route can be used now (setting on and exactly one eligible approver). Never the message or the reason. Read-audited. Not cached",
    response: M36RedactionListResponseSchema,
  },
  "POST /api/v1/messaging/governance/redactions/:id/approve": {
    summary:
      "Compliance officer: approve a redaction (messaging.redact.approve + a fresh step-up for `messaging.redact.approve`, else 403 STEP_UP_REQUIRED). The approver is never the requester (403 REDACTION_SELF_APPROVAL, and the database refuses it too); 409 REDACTION_ALREADY_APPROVED; 404 unknown or another tenant's redaction. From the approval every reader of the message sees an empty body with a redactedAt instant, no attachments, links, poll or mentions, and the message is out of search and exports; the cipher and hash are untouched, so a held message stays retained under the mask",
    response: M36RedactionResponseSchema,
  },
  "POST /api/v1/messaging/governance/redactions/:id/self-approve": {
    summary:
      "Compliance officer, PROVISIONAL single-officer fallback (ADR-0055 D9; pending compliance sign-off): approve your OWN redaction request. Needs messaging.redact.approve and a fresh step-up for `messaging.redact.self_approve` (else 403 STEP_UP_REQUIRED), the tenant setting messaging.redaction_single_officer_fallback ON (off by default) and exactly ONE person who can approve (else 403 REDACTION_FALLBACK_UNAVAILABLE); only the requester (403 REDACTION_SELF_APPROVAL_NOT_REQUESTER); 409 REDACTION_ALREADY_APPROVED. NOT final: it masks nothing and the message stays editable-blocked and out of search until a second role countersigns within 72 hours (status awaiting_countersign, then lapsed). Audited by the row's trigger and m36.redaction.self_approved",
    response: M36RedactionResponseSchema,
  },
  "POST /api/v1/messaging/governance/redactions/:id/countersign": {
    summary:
      "Second role (org admin or privacy officer; messaging.redact.countersign + a fresh step-up for `messaging.redact.countersign`, else 403 STEP_UP_REQUIRED): countersign a sole officer's self-approved redaction within its 72 hour period, which makes it final (the mask applies to every reader). Never the requester (403 REDACTION_COUNTERSIGN_SELF, and the database refuses it too); 403 REDACTION_FALLBACK_UNAVAILABLE when the fallback has since closed (the tenant setting turned off or a second officer added: the row then needs an ordinary two-person approval); 409 REDACTION_COUNTERSIGN_LAPSED after the period (it stays non-final), 409 REDACTION_NOT_AWAITING_COUNTERSIGN; 404 unknown or another tenant's redaction. Audited by the row's trigger and m36.redaction.countersigned. PROVISIONAL pending compliance sign-off",
    response: M36RedactionResponseSchema,
  },

  // break-glass (WP 5.8, ADR-0087 PROPOSED)
  "POST /api/v1/messaging/break-glass": {
    summary:
      "Open a self-approved, time-limited, READ-ONLY break-glass grant on one channel the caller cannot otherwise read (messaging.break_glass.invoke + a fresh step-up for `messaging.break_glass.invoke`, else 403 STEP_UP_REQUIRED; 404 while the tenant flag messaging.break_glass is off). A closed reason code, a justification of 20 to 280 characters (reviewer-only) and a duration of 15 to 1440 minutes (default 240, the database caps it at 24 hours; the clock is the database's). Written with its mandatory review row in one transaction, with the m36.break_glass.granted outbox event (ids and instants only) and a warn alert to the review-permission holders. The grant opens only the channel detail, the message list and the thread of that one channel, over REST; it never writes, never passes the Part 2 gate and ends at expiry or when revoked. Every refusal (unknown or another tenant's channel, an excluded role category, a Part 2 patient's channel, an inactive user) is the same 404; 409 BREAK_GLASS_NOT_NEEDED when the caller can already read it, 409 BREAK_GLASS_ALREADY_ACTIVE when a live grant exists",
    body: M36BreakGlassCreateBodySchema,
    response: M36BreakGlassGrantResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/break-glass/mine": {
    summary:
      "The caller's own break-glass grants, newest first (messaging.break_glass.invoke): id, channel id and kind, reason code, instants and a status (active, expired, revoked) judged on the database clock. No justification and no message. Not cached",
    response: M36BreakGlassGrantListResponseSchema,
  },
  "POST /api/v1/messaging/break-glass/:id/end": {
    summary:
      "End a break-glass grant now (the holder with messaging.break_glass.invoke, or a reviewer with messaging.break_glass.review; no step-up). Idempotent: an already ended grant is returned unchanged. Someone else's grant (unless the caller is a reviewer) and an unknown id are the same 404. Publishes m36.break_glass.revoked once",
    response: M36BreakGlassGrantResponseSchema,
  },
  "GET /api/v1/messaging/break-glass/reviews": {
    summary:
      "Compliance review queue (messaging.break_glass.review): status pending (default, oldest first), reviewed or all. Each row: holder, channel kind (title and patient id only where it is safe), reason code, the justification (reviewer-only text), when the grant ended, how many reads it left, the due time (one business day after it ends, a default pending compliance confirmation) and whether it is overdue. Read-audited. Not cached",
    query: M36BreakGlassReviewsQuerySchema,
    response: M36BreakGlassReviewListResponseSchema,
  },
  "GET /api/v1/messaging/break-glass/reviews/:id": {
    summary:
      "One break-glass review with the audited reads the grant left (messaging.break_glass.review): read kind, optional resource id, item count and instant. Ids and times only, never a message body. Read-audited. Another tenant's and an unknown review are the same 404. Not cached",
    response: M36BreakGlassReviewDetailResponseSchema,
  },
  "POST /api/v1/messaging/break-glass/reviews/:id/complete": {
    summary:
      "Complete a break-glass review (messaging.break_glass.review) with the outcome reviewed or concern (a concern needs a note, 422). Never the grantee's own grant (403), only after the grant has ended (409 BREAK_GLASS_STILL_ACTIVE), once (409 BREAK_GLASS_REVIEW_DONE). Publishes m36.break_glass.reviewed (ids and the outcome only, never the note)",
    body: M36BreakGlassCompleteBodySchema,
    response: M36BreakGlassReviewDetailResponseSchema,
  },

  // restricted messaging export (WP 5.7, ADR-0089 PROPOSED)
  "POST /api/v1/messaging/export": {
    summary:
      "Request a scoped messaging export (messaging.export.request + a fresh step-up for `messaging.export.request`, else 403 STEP_UP_REQUIRED; 404 while the tenant flag messaging.export is off). Exactly one of channelId or patientId (a patient's care-team and bereavement channels), an optional date range of at most 366 days (both dates or neither), a justification of 20 to 280 characters (requester and approver only). Nothing is built until a SECOND person approves. Every refusal (flag off, a role without the permission, an excluded role category, an unknown or another tenant's channel, a patient with no channel) is the same 404; 429 EXPORT_LIMIT beyond 3 live or 10 requests a day. Publishes m36.export.requested (ids only) and alerts the approvers",
    body: M36ExportCreateBodySchema,
    response: M36ExportDetailResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/export/mine": {
    summary:
      "The caller's own export jobs, newest first (messaging.export.request): id, closed status, scope ids, counts and instants. No justification and no message. Not cached",
    response: M36ExportListResponseSchema,
  },
  "GET /api/v1/messaging/export/pending": {
    summary:
      "The approvers' queue (messaging.export.approve): jobs waiting for a decision, oldest first, never the caller's own. Ids, scope ids, the requester's name and instants; no justification and no message. Not cached",
    response: M36ExportListResponseSchema,
  },
  "GET /api/v1/messaging/export/:id": {
    summary:
      "One export job with its justification and decision note (messaging.export.request or messaging.export.approve; only the requester or an approver, anyone else and an unknown id are the same 404). `downloadable` is true only for the requester while the job is ready and unexpired on the database clock. Read-audited. Not cached",
    response: M36ExportDetailResponseSchema,
  },
  "POST /api/v1/messaging/export/:id/approve": {
    summary:
      "Approve an export (messaging.export.approve + a fresh step-up for `messaging.export.approve`). Never the requester's own (403). Only a pending job: 409 EXPORT_ALREADY_DECIDED otherwise. Publishes m36.export.approved, which the builder consumes; the flag does not gate this",
    body: M36ExportDecideBodySchema,
    response: M36ExportDetailResponseSchema,
  },
  "POST /api/v1/messaging/export/:id/reject": {
    summary:
      "Reject an export with an optional note (messaging.export.approve + a fresh step-up for `messaging.export.approve`). Never the requester's own (403); 409 EXPORT_ALREADY_DECIDED unless pending. Publishes m36.export.rejected",
    body: M36ExportDecideBodySchema,
    response: M36ExportDetailResponseSchema,
  },
  "POST /api/v1/messaging/export/:id/cancel": {
    summary:
      "Cancel the caller's own export while it is still pending (messaging.export.request). Someone else's job and an unknown id are the same 404; 409 EXPORT_ALREADY_DECIDED once decided",
    response: M36ExportDetailResponseSchema,
  },
  "GET /api/v1/messaging/export/:id/download": {
    summary:
      "Download the export artefact as one JSON document (messaging.export.download + a fresh step-up for `messaging.export.download`; the requester only, anyone else the same 404). Only while the job is ready and unexpired on the database clock (409 EXPORT_NOT_READY / EXPORT_EXPIRED). The trail row and the download count are written before any byte is returned; if they cannot be, nothing is. Content-Disposition: attachment, Cache-Control: no-store. Read-audited",
  },

  // AI summaries and reply drafts (WP 6.5, ADR-0095 PROPOSED)
  "GET /api/v1/messaging/ai/status": {
    summary:
      "Whether the AI summary panel is offered to the caller (WP 6.5, ADR-0095 PROPOSED; messaging.read): true only when the tenant flag `messaging.ai.enabled` is on AND the caller holds `messaging.ai.use`. A single boolean; any failure reads as false. It does not say whether a model is bound (a call may still answer AI unavailable). Never cached",
    response: M36AiStatusResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/summaries": {
    summary:
      "An AI summary of the part of this conversation the caller can read (WP 6.5, ADR-0095 PROPOSED; messaging.ai.use + the channel_visibility MEMBERSHIP predicate, never the break-glass read variant; membership and permission are checked again immediately before the model is called and once more before the answer is returned). Optional `thread_root_message_id` summarises one reply thread. The input is the caller's own thread read, bounded to the newest 50 messages of the last 14 days, with redacted, deleted, legally held, system and unreadable messages EXCLUDED (the model sees only the placeholder; `withheld_count` is a bare count), senders replaced by a role token and alias, the patient by [PATIENT], times relative, identifiers masked. ONLY a patient's care-team channel is eligible (any other kind may name other patients in free text and is refused as AI_NOT_AVAILABLE_FOR_CHANNEL). A pending (requested, not approved) redaction also withholds a message; `withheld_count` leaves legally held messages out (a hold's existence is not for readers). Fewer than 3 includable messages, or a model that says so, is `status: insufficient_context` with no points (the model is not called for the former). Every point has `confidence` and `sources` mapped server-side from opaque refs to message ids of THIS conversation that were sent (an invented or withheld ref is dropped and the point demoted; a point with no valid source is discarded); text is plain (links, markup and images are stripped); an answer that states a dose, order or diagnosis is refused with 422 AI_OUTPUT_REFUSED. 404 AI_NOT_ENABLED while the tenant flag is off; 422 AI_NOT_AVAILABLE_FOR_CHANNEL for a Part 2 patient (generic; the model is never called); 429 over the limits (10 per user per hour, 3 per channel per 10 minutes; a quota store outage refuses); 503 AI_UNAVAILABLE for every other refusal (M32 gates, no BAA-covered backend, vendor error, invalid answer twice). Nothing is stored by M36; the only server copy is M32's encrypted ai_invocation row. Writes one m36.ai.summary_viewed audit row (ids and counts). Never cached; no Idempotency-Key",
    body: M36AiRequestBodySchema,
    response: M36AiSummaryResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/draft-replies": {
    summary:
      "Up to two AI draft replies for the COMPOSER (WP 6.5, ADR-0095 PROPOSED; messaging.ai.use + messaging.send + the channel_visibility membership predicate; not for an archived channel). Same input rules, gates, limits (20 per user per hour) and refusals as summaries. The draft is returned in the response only: it is never written to the message store or the drafts store and never queued or sent; a human edits it and sends through the normal send path. Plain text only; no attachments, mentions or orders. Never cached",
    body: M36AiRequestBodySchema,
    response: M36AiDraftResponseSchema,
  },
  "POST /api/v1/messaging/channels/:id/ai-outcomes": {
    summary:
      "Record what the person did with an AI answer (WP 6.5, ADR-0095 PROPOSED; messaging.ai.use + channel_visibility): accepted, edited or rejected, on the M32 ai_invocation row. Only the actor's own call, about THIS channel, by a messaging capability, and only while the outcome is still open (pending, or accepted which may be refined to edited): anything else, including an unknown id, is the same 404. 204",
    body: M36AiOutcomeBodySchema,
    status: 204,
  },

  // death-event coordination board (WP 6.9, ADR-0098 PROPOSED)
  "GET /api/v1/messaging/death-boards": {
    summary:
      "The death follow-up boards the caller may see (WP 6.9; messaging.read + patient.read; messaging.review marks a supervisor). One board per deceased patient, six fixed checklist items, each with ONE owner. Visible to a supervisor, anyone who owns or acted on an item, and the patient's live care team; a viewer the 42 CFR Part 2 gate refuses (or cannot evaluate) sees nothing. limit up to 50 (default 25) over the 100 most recent boards. 200 {enabled:false,boards:[]} while the tenant flag `messaging.death_board` is off, checked before the query is parsed. Read-audited against every patient it discloses",
    query: M36ListDeathBoardsQuerySchema,
    response: M36DeathBoardListResponseSchema,
  },
  "GET /api/v1/messaging/death-boards/:boardId": {
    summary:
      "One death follow-up board (WP 6.9). A missing, foreign, not-your-patient, Part 2-refused and flag-off board is ONE 404. Items carry ids, a fixed label, the owner, a state and the actions the caller may take now. No free text. Read-audited against the patient",
    response: M36DeathBoardResponseSchema,
  },
  "GET /api/v1/messaging/death-board-items/:itemId/history": {
    summary:
      "The owner and status history of one checklist item (WP 6.9): created, reassigned, needs_owner, completed, each with its actor (or the system) and instants. Same visibility and 404 as the board",
    response: M36DeathBoardHistoryResponseSchema,
  },
  "POST /api/v1/messaging/death-board-items/:itemId/complete": {
    summary:
      "Mark a checklist item complete (WP 6.9; the item's OWNER only: 403 DEATH_BOARD_NOT_OWNER for anyone else who can see it). Explicit, idempotent (the owner repeating it gets the same item), stamped by the database clock. A flagged item (no owner) is 409 DEATH_BOARD_ITEM_STATE_CONFLICT until a supervisor reassigns it. Coordination only: nothing is written to the chart",
    response: M36DeathBoardItemResponseSchema,
  },
  "POST /api/v1/messaging/death-board-items/:itemId/reassign": {
    summary:
      "Reassign a checklist item (WP 6.9; the owner, or a messaging.review holder). The target must be an active user the Part 2 gate admits for the patient (422 DEATH_BOARD_OWNER_INVALID). Audited with the actor and reason, tells the new owner with fixed text, clears the no-owner flag. Repeating it is a no-op; a finished item is 409",
    body: M36ReassignDeathBoardItemBodySchema,
    response: M36DeathBoardItemResponseSchema,
  },

  // external partner share (WP 6.6, ADR-0096 PROPOSED)
  "POST /api/v1/messaging/external-shares": {
    summary:
      "Share ONE conversation read-only with an external partner (messaging.share.manage + a fresh step-up; 404 while the tenant flag messaging.external_partners is off). Only discipline, location and on_call channels, and only for a creator who is a member of the channel (no break-glass bypass); a care_team, bereavement, announcement, direct-message, unknown or non-member channel is the same 404. Expiry 1 to 30 days (default 7). The body must carry `acknowledgedMinimumNecessary: true` (an outside party reads the conversation; patient names in free text are NOT filtered; messages with a date of birth, record/phone number, email or street address are withheld). Returns the one-time invitation token and the 8-digit code ONCE; the creator gives them to the partner through different channels. 503 PARTNER_ACCESS_UNAVAILABLE when the deployment has no trusted proxy configuration. 429 EXTERNAL_SHARE_LIMIT beyond 10 live shares or 3 created per day",
    body: M36ExtShareCreateBodySchema,
    response: M36ExtShareCreatedResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/external-shares": {
    summary:
      "The tenant's partner shares, newest first (messaging.share.manage; never depends on the flag): ids, partner label, kind, status (active, expired, revoked), instants and whether the invitation was redeemed or the code locked. No token, code or message",
    response: M36ExtShareListResponseSchema,
  },
  "DELETE /api/v1/messaging/external-shares/:id": {
    summary:
      "Revoke a partner share now (messaging.share.manage + a fresh step-up; never depends on the flag). The partner's very next request is a 404 (nothing is cached). 409 when already revoked; publishes m36.external_share.revoked (ids only)",
    response: M36ExtShareResponseSchema,
  },
  "POST /api/v1/messaging/external-shares/:id/reissue": {
    summary:
      "Reissue the invitation of an ACTIVE partner share (messaging.share.manage + a fresh step-up, and the caller must be a MEMBER of the shared channel, no break-glass: otherwise the same 404 as an unknown share; 404 while the tenant flag is off; 409 when the share is revoked or expired; 503 PARTNER_ACCESS_UNAVAILABLE without trusted proxy configuration). A new single-use invitation AND a NEW 8-digit code are returned once; every session and the old code of the earlier invitation are dead, and the attempt counter restarts. This is the only way to reset it. Publishes m36.external_share.reissued (ids only)",
    response: M36ExtShareCreatedResponseSchema,
  },
  "POST /api/v1/messaging/partner/redeem": {
    summary:
      "PARTNER (no user session): redeem the one-time invitation for an enrolment-stage bearer (single use; budgeted per client address and organisation). The bearer reaches only the state and verify routes until the 8-digit code is proven. Every refusal (flag off, unknown, used, revoked, expired invitation, wrong organisation) is the same 404",
    body: M36PartnerRedeemBodySchema,
    response: M36PartnerRedeemResponseSchema,
  },
  "GET /api/v1/messaging/partner/shares/:shareId": {
    summary:
      "PARTNER (Authorization: Bearer): the partner's own share state (stage, label, expiry). Any other share id, a revoked or expired share or a bad bearer is the same 404",
    response: M36PartnerStateResponseSchema,
  },
  "POST /api/v1/messaging/partner/shares/:shareId/verify": {
    summary:
      "PARTNER (Authorization: Bearer): prove the out-of-band 8-digit code to activate the session. Activation ROTATES the bearer: the response carries the NEW active-stage `sessionToken` (once) and the enrolment token is dead from then on. Five wrong attempts lock the share for good (404 afterwards, until staff reissue the invitation); a wrong code is 422 EXTERNAL_SHARE_CODE_INVALID. The bearer is resolved before the body is validated (an unauthenticated caller never sees a 422)",
    body: M36PartnerVerifyBodySchema,
    response: M36PartnerVerifiedResponseSchema,
  },
  "GET /api/v1/messaging/partner/shares/:shareId/messages": {
    summary:
      "PARTNER (Authorization: Bearer, active stage only): the shared conversation, oldest first, only messages posted after the share and without attachments, clinical links, patient or staff references, redaction rows, urgent or targeted messages, acknowledgment requests, legal holds, or a high-signal identifier in the text (withheld, never masked; names are NOT detected). The session dies after 30 idle minutes or 12 hours. Keyset cursor, at most 50 per page, 60 reads a minute per share (429). Every read leaves a trail row before any byte is returned",
    response: M36PartnerMessagesResponseSchema,
  },

  // family / caregiver messaging (WP 6.7, ADR-0099 PROPOSED)
  "GET /api/v1/messaging/family/settings": {
    summary:
      "The tenant's family-messaging settings (messaging.family.manage): the neutral agency name, the 24-hour number the not-an-emergency notice shows and the bereavement support number. No patient or person",
    response: M36FamilySettingsResponseSchema,
  },
  "PUT /api/v1/messaging/family/settings": {
    summary:
      "Set the family-messaging settings (messaging.family.manage; never depends on the flag). Empty text clears a value. The 24-hour number must exist before an invitation can be created",
    body: M36FamilySettingsBodySchema,
    response: M36FamilySettingsResponseSchema,
  },
  "GET /api/v1/messaging/family/patients/:patientId/caregivers": {
    summary:
      "The patient's caregivers with the eligibility reason (messaging.family.manage; the caller must be on the patient's care team, otherwise the unknown-patient 404). `ok` is the only reason that allows an invitation: no_consent, involvement_ended, part2_restricted, patient_status, not_in_bereavement_plan, blocked. Audited as a patient read",
    response: M36FamilyCaregiversResponseSchema,
  },
  "POST /api/v1/messaging/family/invitations": {
    summary:
      "Invite (or reissue for) ONE consented family contact (messaging.family.manage + a fresh step-up; 404 while the tenant flag messaging.family_messaging is off; 503 FAMILY_ACCESS_UNAVAILABLE without a validated TRUSTED_PROXY_CIDRS and the code pepper; 409 FAMILY_SETTINGS_MISSING without the 24-hour number; 409 FAMILY_CONTACT_NOT_ELIGIBLE with the reason code; 429 over the daily caps). A reissue supersedes the older link, whose sessions die. The link token and the 8-digit code are returned ONCE; the code is given by voice, never in the same message as the link",
    body: M36FamilyInviteBodySchema,
    response: M36FamilyInviteResponseSchema,
    status: 201,
  },
  "GET /api/v1/messaging/family/contacts": {
    summary:
      "The Family lane (messaging.family.respond; never depends on the flag): the thread links of patients the caller's care-team predicate admits, with consent state, link state, mode, last activity, the oldest unanswered message instant and a high-volume flag. No message text, token or code",
    response: M36FamilyContactListResponseSchema,
  },
  "GET /api/v1/messaging/family/contacts/:contactId/thread": {
    summary:
      "One family thread, oldest first, newest 200 (messaging.family.respond; unknown id, another tenant and a patient outside the caller's care team are the same 404). Reading marks the contact's messages 'received by the care team'. Approved redactions are masked",
    response: M36FamilyThreadResponseSchema,
  },
  "POST /api/v1/messaging/family/contacts/:contactId/reply": {
    summary:
      "Reply to a family contact (messaging.family.respond; 404 while the flag is off). Refused with 409 unless the contact is eligible right now (the Part 2 / consent / block check), the thread is open and the contact has written. Text only, 1 to 2,000 characters. This is a message to a family thread, not a chart note",
    body: M36FamilyReplyBodySchema,
    response: M36FamilyReplyResponseSchema,
    status: 201,
  },
  "DELETE /api/v1/messaging/family/contacts/:contactId/invitation": {
    summary:
      "Revoke the contact's live link now (messaging.family.manage + a fresh step-up; never depends on the flag). The contact's very next request is a 404 (nothing is cached). 409 when no link is live",
    response: M36FamilyContactSummarySchema,
  },
  "POST /api/v1/messaging/family/contacts/:contactId/close": {
    summary:
      "Close a family thread (messaging.family.manage). The contact's send then answers a plain 409 'call the agency'; reading stays",
    response: M36FamilyContactSummarySchema,
  },
  "POST /api/v1/messaging/family/contacts/:contactId/reopen": {
    summary: "Reopen a closed family thread (messaging.family.manage)",
    response: M36FamilyContactSummarySchema,
  },
  "POST /api/v1/messaging/family/contacts/:contactId/block": {
    summary:
      "Block a contact (messaging.family.manage + a fresh step-up): revokes the live link and refuses a reissue until the block is lifted by a SECOND person",
    response: M36FamilyContactSummarySchema,
  },
  "POST /api/v1/messaging/family/contacts/:contactId/unblock": {
    summary:
      "Lift a block (messaging.family.manage + a fresh step-up). 409 when the caller is the person who set the block: a second authoriser is required (database guard)",
    response: M36FamilyContactSummarySchema,
  },
  "POST /api/v1/messaging/family-contact/redeem": {
    summary:
      "FAMILY CONTACT (no user session): redeem the one-time link for an enrolment-stage bearer (single use; budgeted per client address). The bearer reaches only state and verify until the spoken 8-digit code is proven. Every refusal (flag off, unknown, used, expired, revoked, ineligible, wrong shape) is the same neutral 404",
    body: M36FamilyRedeemBodySchema,
    response: M36FamilyRedeemResponseSchema,
  },
  "GET /api/v1/messaging/family-contact/state": {
    summary:
      "FAMILY CONTACT (Authorization: Bearer): the contact's own access state (stage, mode standard or bereavement, the agency numbers, language, closed). No patient, no staff, no id. Eligibility is re-judged in the same statement; any loss of it is the neutral 404",
    response: M36FamilyContactStateResponseSchema,
  },
  "POST /api/v1/messaging/family-contact/verify": {
    summary:
      "FAMILY CONTACT (Authorization: Bearer): prove the spoken 8-digit code to activate the session. Activation ROTATES the bearer: the response carries the NEW `sessionToken` (once). Five wrong attempts lock the link for good (the sixth answer is the neutral 404)",
    body: M36FamilyVerifyBodySchema,
    response: M36FamilyContactVerifiedResponseSchema,
  },
  "GET /api/v1/messaging/family-contact/messages": {
    summary:
      "FAMILY CONTACT (Authorization: Bearer, active stage only): the contact's own thread, oldest first: its own text as 'you', staff text as 'care_team' with no staff identity. Never staff channels, other contacts, system, urgent, deleted or redacted lines. Every read leaves a trail row",
    response: M36FamilyContactMessagesResponseSchema,
  },
  "POST /api/v1/messaging/family-contact/messages": {
    summary:
      "FAMILY CONTACT (Authorization: Bearer, active stage only): send text, 1 to 2,000 characters, no attachments. The conversation comes from the link, never the request. 409 FAMILY_THREAD_CLOSED when closed; 429 over 10 an hour, 40 a day or 200 unanswered. Every send leaves a trail row",
    body: M36FamilySendBodySchema,
    response: M36FamilySendResponseSchema,
    status: 201,
  },

  // alarm ingest, watch only (ADR-0102, PROPOSED)
  "GET /api/v1/messaging/alarm-sources": {
    summary:
      "The tenant's alarm sources (messaging.alarm_ingest.manage; never depends on the flag): ids, a staff-chosen name, state, secret version, the alarm-code mappings with their severity ceilings, the last accepted instant and the last 24 hours' outcome counts (alerted, nobody to alert, unmapped, waiting). No secret, cipher or alarm detail",
    response: M36AlarmSourceListResponseSchema,
  },
  "POST /api/v1/messaging/alarm-sources": {
    summary:
      "Create an alarm source (messaging.alarm_ingest.manage + a fresh step-up; 404 while the tenant flag is off; 503 ALARM_INGEST_UNAVAILABLE without trusted proxy configuration; 409 at 20 enabled sources). Each mapping sends a sender alarm code to one alarm_ingest.* catalog alert type with a severity ceiling of info or warn (never critical). The credential (`keyId` and `secret`) is returned ONCE; the secret is stored sealed under the tenant key",
    body: M36AlarmCreateBodySchema,
    response: M36AlarmCredentialResponseSchema,
    status: 201,
  },
  "POST /api/v1/messaging/alarm-sources/:id/rotate-secret": {
    summary:
      "Replace a source's secret (messaging.alarm_ingest.manage + a fresh step-up; 404 while the flag is off or the source is unknown or disabled). The old secret stops verifying at once; the new credential is returned ONCE",
    response: M36AlarmCredentialResponseSchema,
  },
  "POST /api/v1/messaging/alarm-sources/:id/disable": {
    summary:
      "Disable a source for good (messaging.alarm_ingest.manage + a fresh step-up; never depends on the flag). One way: create a new source to resume. Idempotent",
    response: M36AlarmSourceResponseSchema,
  },
  "POST /api/v1/messaging/alarm-ingest/events": {
    summary:
      "INBOUND, no user session. A third-party alarm becomes an ordinary in-app alert (never a response request, never routed or paged by this route). Headers x-wx-key-id (`<organizationId>.<sourceId>`), x-wx-timestamp (epoch seconds, within 300 s) and x-wx-signature (`v1=` + hex HMAC-SHA256 of `<timestamp>.<keyId>.<raw body>` under the source secret). Every refusal up to a wrong signature is the same 401. Body at most 1 KiB, no free text. `eventId` is the idempotency key (a replay is 202 duplicate; the same id with a different body is 409). The effective severity is the requested one capped at the mapping's ceiling (info or warn). 422 ALARM_KIND_UNMAPPED when the code is not mapped (recorded and counted); 503 ALARM_NOT_ALERTED when the alert could not be raised (retry with the same eventId); 429 over budget",
    body: M36AlarmEventBodySchema,
    response: M36AlarmAcceptedResponseSchema,
    status: 202,
  },

  // alerts (§4.2)
  "GET /api/v1/alerts/inbox": {
    summary: "The actor's recent alerts with delivery status",
    response: M36AlertInboxResponseSchema,
  },
  "GET /api/v1/attention": {
    summary:
      "A bounded, actor-scoped attention projection with conservative individual fallback and signed keyset pagination",
    query: M36AttentionInboxQuerySchema,
    response: M36AttentionInboxResponseSchema,
  },
  "GET /api/v1/attention/counters": {
    summary:
      "Authoritative alert receipt counters for the actor; unsupported domain-owned sources are explicitly marked",
    response: M36AttentionCountersResponseSchema,
  },
  "GET /api/v1/attention/:id": {
    summary: "Return one recipient-authorized attention item or persistent episode summary",
    params: M36AttentionParamsSchema,
    response: M36AttentionDetailResponseSchema,
  },
  "GET /api/v1/attention/:id/history": {
    summary: "Return a recipient-authorized, keyset-paginated history of notification occurrences",
    params: M36AttentionParamsSchema,
    query: M36AttentionHistoryQuerySchema,
    response: M36AttentionHistoryResponseSchema,
  },
  "POST /api/v1/attention/:id/read": {
    summary: "Mark the caller's delivered occurrence receipts for one attention item as read",
    params: M36AttentionParamsSchema,
    status: 204,
  },
  "POST /api/v1/attention/read-all": {
    summary: "Mark the caller's delivered alert occurrences read in one database snapshot",
    status: 204,
  },
  "GET /api/v1/alert-rules": {
    summary: "Tenant + inherited platform alert rules",
    response: M36AlertRuleListResponseSchema,
  },
  "PATCH /api/v1/alert-rules/:id": {
    summary: "Enable/disable/override a rule (SYSTEM_LOCKED 403; clones platform default)",
    body: M36AlertRulePatchSchema,
    response: M36AlertRuleResponseSchema,
  },
  "POST /api/v1/alerts/:id/read": {
    summary: "Mark one alert read for the current actor (204)",
  },
  "POST /api/v1/alerts/read-all": {
    summary: "Mark every unread alert read for the current actor (204)",
    status: 204,
  },
  // Platform-ops cross-tenant delivery drill (§4.1, GAP-165) — metadata only, audited per read.
  "GET /api/v1/admin/messaging/alert-deliveries": {
    summary:
      "Platform-ops: notification delivery failures across tenants (metadata only; platform_ops-only, audited per read, keyset-paginated)",
    query: M36AlertDeliveriesQuerySchema,
    response: M36AlertDeliveriesResponseSchema,
  },

  // vendor delivery webhooks (§4.9) — signature-authed, raw urlencoded vendor body, 204 → summary-only
  "POST /webhooks/twilio/sms-status": {
    summary:
      "Twilio SMS delivery-status callback (HMAC-verified; reconciles notification_delivery)",
  },
  "POST /webhooks/twilio/voice-status": {
    summary: "Twilio Voice (SOS) delivery-status callback (HMAC-verified)",
  },
  "POST /webhooks/postmark/event": {
    summary: "Postmark bounce/delivery event callback (IP allowlist + bearer)",
  },
});

// M38 Clinical Terminology Service — enrichment block for ALL M38 routes (§4.1–4.2).
// Append as a trailing `Object.assign(ROUTE_ENRICHMENTS, { ... })` — later wins, so re-covering
// `GET /:system/search` (already enriched upstream) is harmless. Paths are exact `METHOD /path`.
Object.assign(ROUTE_ENRICHMENTS, {
  // Binary validate (hot path on claim lines / problem lists) — ValidateResult + echoed asOf.
  "GET /api/v1/terminology/:system/validate": {
    summary: "Version-aware validate a (system, code) at asOf (§4.2)",
    query: M38ValidateQuerySchema,
    response: M38ValidateResponseSchema,
  },
  // Search (exact/fuzzy/semantic) — re-covered here; matches the upstream entry.
  "GET /api/v1/terminology/:system/search": {
    summary: "Search concepts within a code system (§4.2)",
    query: TerminologySearchQuerySchema,
    response: TerminologySearchResponseSchema,
  },
  // Deprecation successor mapping.
  "GET /api/v1/terminology/:system/:code/deprecation": {
    summary: "Deprecation successor mapping for a code, or null (§4.2)",
    response: M38DeprecationLookupResponseSchema,
  },
  // Lookup full concept (system-specific properties; per-system `properties` union is open).
  "GET /api/v1/terminology/:system/:code": {
    summary: "Lookup a full concept at asOf (§4.2)",
    query: M38LookupQuerySchema,
    response: M38ConceptResponseSchema,
  },
  // Value-set expansion at asOf (paginated; unioned with tenant extensions).
  "GET /api/v1/terminology/value-sets/:id/expand": {
    summary: "Expand a value set at asOf, with tenant extensions (§4.2)",
    query: M38ExpandQuerySchema,
    response: M38ExpandResponseSchema,
  },
  // (system, code, asOf) → membership with provenance.
  "GET /api/v1/terminology/value-sets/:id/is-member": {
    summary: "Membership of a (system, code) in a value set + provenance (§4.2)",
    query: M38IsMemberQuerySchema,
    response: M38MembershipResponseSchema,
  },
  // Tenant adds a (system, code) to a value set — the ONLY tenant write (§7.4/§7.6); 201.
  "POST /api/v1/terminology/value-sets/:id/extensions": {
    summary: "Add a (system, code) tenant extension to a value set (§4.2)",
    body: M38ExtensionBodySchema,
    response: M38ExtensionCreatedResponseSchema,
  },
  // Tenant removes an extension (soft-delete) — 204, no response body → summary-only.
  "DELETE /api/v1/terminology/value-sets/:id/extensions/:extId": {
    summary: "Remove a tenant value-set extension (soft-delete; 204, §4.2)",
  },
  // ── GAP-063: the six §4.1 rows that had no route registration at all ──
  // Value-set catalog (§4.1 row 6).
  "GET /api/v1/terminology/value-sets": {
    summary: "Catalog of platform value sets (§4.1)",
    query: M38ValueSetCatalogQuerySchema,
    response: M38ValueSetCatalogResponseSchema,
  },
  // Per-tenant deprecation remediation report (§4.2 / §7.3) — org-scoped by RLS, not by a parameter.
  "GET /api/v1/terminology/remediation": {
    summary: "This tenant's records still using recently-deprecated codes (§7.3)",
    query: M38RemediationQuerySchema,
    response: M38RemediationResponseSchema,
  },
  // Platform load history (§4.1 row 11) — platform-ops only, audited as audit.elevated_access.
  "GET /api/v1/admin/terminology/versions": {
    summary: "Platform terminology load history (platform-ops, §4.1)",
    query: M38AdminVersionsQuerySchema,
    response: M38AdminVersionsResponseSchema,
  },
  // Register a source version AND enqueue its load (§4.2 row 12, GAP-108) — step-up; licence-gated; 409 idempotent.
  "POST /api/v1/admin/terminology/:system/load": {
    summary:
      "Register a source version and enqueue its load (platform-ops + step-up; non-public systems need a licence attestation, §4.2)",
    body: M38AdminLoadBodySchema,
    response: M38AdminLoadResponseSchema,
  },
  // Recompute embeddings at the system's ACTIVE version (§4.2 row 13).
  "POST /api/v1/admin/terminology/:system/refresh-embeddings": {
    summary:
      "Enqueue an embeddings recompute at the active version (platform-ops, §4.2; 503 EMBEDDINGS_NOT_CONFIGURED while no embeddings backend is bound)",
    response: M38AdminRefreshEmbeddingsResponseSchema,
  },
  // GAP-108 — presign the platform-bucket upload a release file goes through.
  "POST /api/v1/admin/terminology/uploads": {
    summary:
      "Presign a checksum-enforced upload of a release file into the platform terminology bucket (platform-ops)",
    body: M38AdminUploadBodySchema,
    response: M38AdminUploadResponseSchema,
  },
  // GAP-108 — the licence attestations the load gate checks.
  "GET /api/v1/admin/terminology/license-attestations": {
    summary: "Licence attestations for non-public code systems (platform-ops)",
    query: M38AdminAttestationsQuerySchema,
    response: M38AdminAttestationsResponseSchema,
  },
  "POST /api/v1/admin/terminology/:system/license-attestation": {
    summary:
      "Record a licence attestation (licensee, reference, validity, attribution text) for a non-public code system (platform-ops + step-up)",
    body: M38AdminAttestationBodySchema,
    response: M38AdminAttestationCreatedResponseSchema,
  },
  "POST /api/v1/admin/terminology/license-attestations/:id/revoke": {
    summary:
      "Revoke a licence attestation (platform-ops + step-up); loads of the system are refused afterwards",
    response: M38AdminAttestationRevokedResponseSchema,
  },
  // GAP-108 — the attributions a UI must display with licensed code systems.
  "GET /api/v1/terminology/attributions": {
    summary:
      "Licence attribution text in force for SNOMED CT / LOINC / RxNorm (any terminology.read caller)",
    response: M38AttributionsResponseSchema,
  },
  // Cross-tenant tenant-extension governance view (§4.1 row 14).
  "GET /api/v1/admin/terminology/value-set-extensions": {
    summary: "Cross-tenant view of tenant value-set extensions (platform-ops, §4.1)",
    query: M38AdminExtensionsQuerySchema,
    response: M38AdminExtensionsResponseSchema,
  },
});

// M39 Consent & Authorization Management — complete route enrichment (all 27 routes).
// Paste AFTER the existing partial M39 block; a later Object.assign wins, so this supersedes it and
// drives the module deficit to 0. Routes 25-27 (portal) do not exist yet (no portal session_class).
Object.assign(ROUTE_ENRICHMENTS, {
  // ── catalog + overlay (routes 1-2) ──
  "GET /api/v1/consent-types": {
    summary: "Consent-type catalog + applicable tenant overlay (§4.1 #1)",
    response: M39ConsentCatalogListResponse,
  },
  "POST /api/v1/consent-types/overlay": {
    summary: "Publish a TIGHTEN-ONLY tenant consent-type overlay (§7.6, step-up)",
    body: M39UpsertOverlayBody,
    response: M39ConsentTypeOverlayResponse,
  },

  // ── record reads (routes 3-5) ──
  "GET /api/v1/patients/:patientId/consents": {
    summary: "A patient's ACTIVE consents (§4.1 #3)",
    response: M39ConsentListResponse,
  },
  "GET /api/v1/consents/:consentId": {
    summary: "Read a full consent record (§4.1 #4)",
    response: M39ConsentRecordResponse,
  },
  "GET /api/v1/consents/:consentId/version-chain": {
    summary: "Both ancestor chains — supersession (D1) + renewal (D13)",
    response: M39ConsentVersionChainResponse,
  },

  // ── record lifecycle (routes 6-10, 20) ──
  "POST /api/v1/patients/:patientId/consents": {
    summary: "Create a consent DRAFT for a patient (§4.1 #6)",
    body: M39CreateDraftBody,
    response: M39ConsentRecordResponse,
  },
  "PATCH /api/v1/consents/:consentId": {
    summary: "Edit a consent draft — only `status='draft'` is editable (D1)",
    body: M39UpdateDraftBody,
    response: M39ConsentRecordResponse,
  },
  "POST /api/v1/consents/:consentId/sign": {
    summary: "Sign a consent (step-up; emits m39.consent.signed)",
    body: M39SignConsentBody,
    response: M39ConsentRecordResponse,
  },
  "POST /api/v1/consents/:consentId/supersede": {
    summary: "Supersede an active consent with a new row (D1 append-only, step-up)",
    body: M39SupersedeBody,
    response: M39ConsentRecordResponse,
  },
  "POST /api/v1/consents/:consentId/revoke": {
    summary: "Revoke a consent (§7.3 cascade; staff revocation needs evidence, step-up)",
    body: M39RevokeBody,
    response: M39ConsentRecordResponse,
  },
  "POST /api/v1/consents/:consentId/renew": {
    summary: "Renew an expired/revoked consent (D13 renewal chain, step-up)",
    body: M39RenewBody,
    response: M39ConsentRecordResponse,
  },

  // ── recipients (routes 11-13) ──
  "GET /api/v1/consents/:consentId/recipients": {
    summary: "Named disclosure recipients on a consent, active + historical (D6)",
    response: M39ConsentRecipientListResponse,
  },
  "POST /api/v1/consents/:consentId/recipients": {
    summary: "Add a named disclosure recipient (D6, step-up)",
    body: M39AddRecipientBody,
    response: M39ConsentRecipientResponse,
  },
  "DELETE /api/v1/consents/:consentId/recipients/:recipientId": {
    summary: "Remove a named recipient — flips removed_at, never deletes (D6, step-up)",
    body: M39RemoveRecipientBody,
    response: M39ConsentRecipientResponse,
  },

  // ── DPOA agents (routes 14-17) ──
  "GET /api/v1/consents/:consentId/dpoa-agents": {
    summary: "Named DPOA agents on a consent, active + historical (D5)",
    response: M39ConsentDpoaAgentListResponse,
  },
  "POST /api/v1/consents/:consentId/dpoa-agents": {
    summary: "Name a DPOA agent (D5, step-up)",
    body: M39AddDpoaAgentBody,
    response: M39ConsentDpoaAgentResponse,
  },
  "PATCH /api/v1/consents/:consentId/dpoa-agents/:agentId": {
    summary: "Mutate a DPOA agent's scope / activation / term, or retire them (D5, step-up)",
    body: M39UpdateDpoaAgentBody,
    response: M39ConsentDpoaAgentResponse,
  },
  "GET /api/v1/patients/:patientId/dpoa/active-primary": {
    summary: "The patient's ACTIVE primary DPOA agent, or null (M7/M11/M14 consumer, D5)",
    response: M39ActivePrimaryDpoaResponse,
  },

  // ── expiry + renewal cycles (routes 18-19) ──
  "GET /api/v1/patients/:patientId/expiring-consents": {
    summary: "Consents inside the renewal window (cursor-paginated, §4.12)",
    query: M39ExpiringConsentsQuery,
    response: M39ExpiringConsentsResponse,
  },
  "GET /api/v1/consents/:consentId/renewal-cycle": {
    summary: "Open + closed renewal cycles on a consent (D8)",
    response: M39ConsentRenewalCycleListResponse,
  },

  // ── delegated access (route 21) ──
  "GET /api/v1/patients/:patientId/delegated-access": {
    summary: "The D10 delegated-access projection a portal/caregiver session resolves against",
    response: M39DelegatedAccessListResponse,
  },

  // ── decision audit (routes 22-23) ──
  "GET /api/v1/consents/:consentId/eval-audit": {
    summary: "Per-consent decision audit (cursor-paginated, §4.12)",
    query: M39ConsentEvalAuditQuery,
    response: M39EvalAuditPageResponse,
  },
  "GET /api/v1/consents/eval-audit/by-patient": {
    summary: "Patient-scoped consent-decision audit (cursor-paginated, §4.12)",
    query: M39EvalAuditByPatientQuery,
    response: M39EvalAuditPageResponse,
  },

  // ── admin + post-mortem (routes 24, 28-30) ──
  "POST /api/v1/consents/:consentId/document/re-render": {
    summary:
      "Re-emit m39.consent.signed so M22 re-renders the signed PDF (compliance-only, step-up)",
    response: M39ReRenderReceiptResponse,
  },
  "GET /api/v1/consents/post-mortem-eligible/:patientId": {
    summary: "Which of a patient's consents survive death vs terminate (M16 consumer, D13)",
    response: M39PostMortemEligibilityListResponse,
  },
  "POST /api/v1/consents/bereavement-outreach": {
    summary: "Capture post-mortem bereavement-outreach consent (D14, step-up)",
    body: M39BereavementOutreachBody,
    response: M39ConsentRecordResponse,
  },
  "POST /api/v1/consents/:consentId/cascade/retry": {
    summary: "Re-fire a stuck revocation cascade — reports partial_failed honestly (D7, step-up)",
    response: M39CascadeRetryResponse,
  },
});

// M40 MDM (Track A — Master Data Management console) — full route enrichment.
// Later Object.assign wins, so this re-covers `GET …/:kind/search` (already enriched upstream) and
// adds the other 13 routes → deficit 0. `MdmSearchQuerySchema` is the existing upstream import.
Object.assign(ROUTE_ENRICHMENTS, {
  // Reads through the MdmEntityProvider seam (canonical + this-tenant overlay; merged excluded).
  "GET /api/v1/mdm/:kind/search": {
    summary: "Search a kind's canonical master-data set (§4.2)",
    query: MdmSearchQuerySchema,
    response: M40SearchResponseSchema,
  },
  "GET /api/v1/mdm/:kind/:id": {
    summary: "Resolve one entity by kind — follows merged_into_id transparently (§4.2 / §7.2)",
    response: M40ResolvedResponseSchema,
  },
  "POST /api/v1/mdm/:kind/get-or-create": {
    summary: "Match by identifier; write a provisional if no canonical match (§4.2 / §7.1)",
    body: M40GetOrCreateBodySchema,
    response: M40GetOrCreateResponseSchema,
  },
  "PATCH /api/v1/mdm/:kind/:id/overlay": {
    summary: "Upsert this tenant's overlay (Phase-1: physician only) (§4.2)",
    body: M40OverlayBodySchema,
    response: M40OverlayAppliedResponseSchema,
  },
  "GET /api/v1/mdm/:kind/:id/relationships": {
    summary: "Canonical parent/children for the entity (no overlay join) (§4.2)",
    response: M40RelationshipsResponseSchema,
  },
  // Tenant BAA register + manual license entry.
  "GET /api/v1/mdm/baa": {
    summary: "The tenant's BAA register across MDM entities (§4.2)",
    response: M40BaaListResponseSchema,
  },
  "POST /api/v1/mdm/baa": {
    summary: "Record/update a BAA execution + expiration (§4.2)",
    body: M40BaaBodySchema,
    response: M40BaaCreatedResponseSchema,
  },
  "POST /api/v1/mdm/license/manual": {
    summary: "Enter/update a license + expiration — Phase-1 manual (§4.2)",
    body: M40LicenseBodySchema,
    response: M40LicenseRecordedResponseSchema,
  },
  "POST /api/v1/mdm/license/verification": {
    summary: "Record human-reviewed, date-bounded genuine physician-license evidence",
    body: M40PhysicianLicenseVerificationBodySchema,
    response: M40PhysicianLicenseEvidenceCreatedResponseSchema,
    status: 201,
  },
  "POST /api/v1/mdm/license/evidence/:id/revoke": {
    summary: "Append a revocation revision to genuine physician-license evidence",
    body: M40PhysicianLicenseRevocationBodySchema,
    response: M40PhysicianLicenseEvidenceCreatedResponseSchema,
    status: 201,
  },
  // Platform-ops (keys never granted to a tenant role; approve additionally step-ups, §7.6).
  "GET /api/v1/admin/mdm/merge-requests": {
    summary: "Pending merge requests (platform-ops, §4.2)",
    response: M40MergeRequestsResponseSchema,
  },
  "POST /api/v1/admin/mdm/merge-requests/:id/approve": {
    summary: "Approve a merge — flips the duplicate to merged (step-up re-auth, §7.6)",
    response: M40MergeApprovedResponseSchema,
  },
  "POST /api/v1/admin/mdm/merge-requests/:id/reject": {
    summary: "Reject a pending merge with a reason — 204 no content (§4.2)",
    body: M40RejectBodySchema,
  },
  "POST /api/v1/admin/mdm/provisional/:id/promote": {
    summary: "Promote a provisional to canonical (§4.2)",
    response: M40ProvisionalPromotedResponseSchema,
  },
  "POST /api/v1/admin/mdm/nppes/lookup": {
    summary: "On-demand single-NPI NPPES sync (§4.2)",
    body: M40NppesLookupBodySchema,
    response: M40NppesLookupResponseSchema,
  },
  "GET /api/v1/admin/mdm/nppes/sync-log": {
    summary: "Recent NPPES sync outcomes (§4.2)",
    response: M40NppesSyncLogResponseSchema,
  },
});

// ---------------------------------------------------------------------------
// M28 FHIR Gateway — §4.1 request contracts for the thirty-nine-route surface
// (M28-T08). The FHIR-spec surface (R1-R22) authenticates with a SMART bearer
// token and returns `application/fhir+json` / OperationOutcome; the admin
// surface (R23-R39) uses the ChartWarden envelope. Phase 1 is READ-ONLY US Core
// R4 (`fhir.write` OFF), so every write-facing summary states what the
// boundary refuses.
// ---------------------------------------------------------------------------
Object.assign(ROUTE_ENRICHMENTS, {
  // --- FHIR-spec surface (R1-R18) ---
  "POST /fhir/oauth2/token": {
    summary:
      "SMART Backend Services token mint (R3). Verifies the client_assertion JWT against the client's jwks_uri. Phase-1 fail-closed (`invalid_client`) until the platform-bypass client-resolution path is bound — no external client is provisioned yet",
    body: M28TokenFormBody,
  },
  "POST /fhir/r4/$export": {
    summary:
      "System-level bulk export (R7, D4). 202 + Content-Location; the requested `_type` set must be a subset of the client's granted scopes or the deviating type is named in a 403 OperationOutcome",
    query: M28ExportQuery,
  },
  "POST /fhir/r4/Patient/$export": {
    summary: "All-patient bulk export (R9). Same scope + concurrency posture as the system export",
    query: M28ExportQuery,
  },
  "POST /fhir/r4/Group/:id/$export": {
    summary: "Group-scoped bulk export (R8). Same scope + concurrency posture as the system export",
    query: M28ExportQuery,
  },
  "DELETE /fhir/r4/$export-poll-status/:jobId": {
    summary: "Cancel a bulk-export job (R11). 202 Accepted; the job's in-flight status is closed",
  },
  "POST /fhir/r4/CodeSystem/$validate-code": {
    summary:
      "CodeSystem $validate-code (R13). Requires `system/CodeSystem.read`; resolves the supplied Parameters (`url` or `system`, plus `code`) through M38 terminology and returns the answer as Parameters. 400 when either is missing; 404 `not-supported` for a code system this server does not serve",
    body: M28ValidateCodeBody,
  },
  // --- client registry admin (R23-R30) ---
  "POST /api/v1/fhir/clients": {
    summary:
      "Propose a new FHIR client (R24, D12). The proposing Org Admin is stamped as the FIRST of the two DISTINCT dual-approval approvers; `rate_limit_rps` is platform-floor / tighten-only and an override may only LOWER the tier floor",
    body: M28CreateClientBody,
  },
  "POST /api/v1/fhir/clients/:id/approve": {
    summary:
      "The Compliance Officer co-approves (R25, D12). The store refuses self-approval — the two approver memberships must be DISTINCT",
    body: M28ApproveClientBody,
  },
  "POST /api/v1/fhir/clients/:id/revoke": {
    summary:
      "Revoke a client (R26). Terminal; runs the W-FHIR-12 cascade — every live session is revoked and every in-flight export cancelled inside the same transaction. Rationale ≥40 chars",
    body: M28RevokeClientBody,
  },
  "POST /api/v1/fhir/clients/:id/suspend": {
    summary:
      "Suspend a client (R27). Reversible, but also runs the cascade — a suspended client's live bearer tokens must die now, not at their TTL",
    body: M28SuspendClientBody,
  },
  "POST /api/v1/fhir/clients/:id/credentials/rotate": {
    summary:
      "Rotate the API-key credential (R28). The prior credential is retired with a 30-day overlap; the plaintext secret is returned ONCE and never persisted in the clear",
  },
  "POST /api/v1/fhir/clients/:id/sessions/:jti/revoke": {
    summary: "Manually revoke one session (R30) — a leaked bearer token dies immediately",
  },
  // --- bulk export admin (R31-R33) ---
  "POST /api/v1/fhir/bulk-export-jobs": {
    summary:
      "Operator-initiated bulk export (R32). The acting membership is stamped as the initiator, which is what `bulk_export_initiator_or_admin` reads at cancel time",
    body: M28InitiateBulkExportBody,
  },
  "POST /api/v1/fhir/bulk-export-jobs/:id/cancel": {
    summary:
      "Cancel a job (R33). Gated on `bulk_export_initiator_or_admin` (§4.7) — the initiator, the bearer client, or a cancel-permitted operator",
  },
  // --- inbound proposal review (R34-R36) ---
  "POST /api/v1/fhir/inbound-proposals/:id/accept": {
    summary:
      "Accept a staged proposal (R35, D8). Gated on `fhir_inbound_owner_module_match` — only a reviewer holding the owner module's native write path may decide it. The owner module now owns the native record it created",
    body: M28AcceptProposalBody,
  },
  "POST /api/v1/fhir/inbound-proposals/:id/reject": {
    summary:
      "Reject a staged proposal (R36, D8). Gated on `fhir_inbound_owner_module_match`; the rationale must be ≥40 chars and the payload is destruction-scheduled at +30 days (§3.7)",
    body: M28RejectProposalBody,
  },
  // --- tenant config (R37-R39) ---
  "PUT /api/v1/fhir/config": {
    summary: "Upsert the tenant's FHIR host + identifier-URI base + review/dedup knobs (R38)",
    body: M28PutConfigBody,
  },
  "POST /api/v1/fhir/config/rotate-cursor-key": {
    summary:
      "Rotate the per-tenant HMAC cursor-signing key (R39). STEP-UP required — the rotation invalidates every outstanding signed search cursor, so a stolen session must not be able to do it. The key never leaves the server",
  },
});

// ── M29 External Interfaces (§4.1 operator + §4.2 clinician) ─────────────────────────────────────────
// Appended as a trailing `Object.assign(ROUTE_ENRICHMENTS, {...})` — later wins, so this covers every M29
// route the scanner discovers (openapi:coverage floor for a new module is 0 — an unenriched route fails).
Object.assign(ROUTE_ENRICHMENTS, {
  // §4.1.1 feed + credential admin
  "POST /api/admin/external-interfaces/feeds": {
    summary:
      "Create a feed (step-up, D18). Lands `pending_approval`: the proposing operator is stamped as the first of two DISTINCT dual-approval actors; a compliance officer activates (§4.1.1)",
    body: M29CreateFeedBody,
  },
  "PATCH /api/admin/external-interfaces/feeds/:feedId": {
    summary: "Edit non-credential feed metadata (step-up, D18) (§4.1.1)",
    body: M29UpdateFeedBody,
  },
  "POST /api/admin/external-interfaces/feeds/:feedId/suspend": {
    summary: "Suspend an active feed; the listener unbinds (reason required, step-up) (§4.1.1)",
    body: M29SuspendFeedBody,
  },
  "POST /api/admin/external-interfaces/feeds/:feedId/revoke": {
    summary:
      "Terminally revoke a feed (dual-approval, `external_feed_compliance_co_approver_distinct`, D20; step-up). The row is retained so every message FK resolves (§4.1.1)",
    body: M29RevokeFeedBody,
  },
  "POST /api/admin/external-interfaces/feeds/:feedId/credentials": {
    summary:
      "Mint / rotate a channel credential (step-up, D18). The prior active credential of the kind is retired; the secret is stored as its sha256 digest (no DEK bound in Phase 1) and never returned in the clear (§4.1.1)",
    body: M29MintCredentialBody,
  },
  // §4.1.2 ADT proposal review
  "POST /api/admin/external-interfaces/inbound-proposals/:proposalId/accept": {
    summary:
      "Adjudicate ACCEPT — apply via the owner module's native write path (`hl7_inbound_proposal_owner_module_match`, step-up D18). Decided-is-decided (§4.1.2)",
    body: M29AcceptProposalBody,
  },
  "POST /api/admin/external-interfaces/inbound-proposals/:proposalId/reject": {
    summary:
      "Adjudicate REJECT — no mutation; rationale ≥40 chars (W-XI-04); owner-module-gated + step-up (§4.1.2)",
    body: M29RejectProposalBody,
  },
  "POST /api/admin/external-interfaces/inbound-proposals/:proposalId/defer": {
    summary: "Punt a proposal to a caseload-RN task (M19 forward-seam); stays `pending` (§4.1.2)",
    body: M29DeferProposalBody,
  },
  // §4.1.3 message search / replay / retry / decrypt
  "POST /api/admin/external-interfaces/messages/inbound/:messageId/decrypt": {
    summary:
      "Server-side plaintext decrypt for compliance review (step-up; a §164.528 disclosure). Phase-1 fail-closed 501 until the per-tenant DEK envelope binds (§4.1.3)",
  },
  "POST /api/admin/external-interfaces/messages/inbound/:messageId/replay": {
    summary:
      "Re-enqueue a parse_error/rejected inbound message for parsing/matching (step-up) (§4.1.3)",
  },
  "POST /api/admin/external-interfaces/messages/outbound/:messageId/retry": {
    summary:
      "Manual retry of a failed/dlq outbound message after a DLQ landing (D9; step-up) (§4.1.3)",
  },
  // §4.1.4 NPPES administration
  "POST /api/admin/external-interfaces/nppes/sync-runs": {
    summary:
      "Trigger a manual NPPES sync — platform-only (`nppes_platform_job_caller`, W-XI-12; step-up) and requires an Idempotency-Key. An ambiguous enqueue returns IDEMPOTENCY_KEY_STUCK and keeps the claim pending; reconcile queue/worker state before using a new key because a missing run row does not prove enqueue failed (§4.1.4)",
    headers: {
      "Idempotency-Key": {
        required: true,
        description:
          "Client-generated key (1-128 chars) that prevents a duplicate NPPES queue effect. If enqueue acknowledgement is lost, the response is 409 IDEMPOTENCY_KEY_STUCK and the key remains pending; do not retry with this key. Inspect sync-run history and reconcile queue/worker state. A missing run row does not prove the job was not accepted; use a new key only after confirming no job can run.",
      },
    },
    body: M29NppesSyncTriggerBody,
    status: 202,
  },
  // §4.2 clinician lab surface
  "POST /api/clinical/labs/observations/:observationId/attach-patient": {
    summary:
      "Manual patient attach for an unmatched result (step-up). Phase-1 fail-closed 501: materializing a lab_observation from the stored wire message lands in T-29.13 (§4.2)",
    body: M29AttachPatientBody,
  },
  "POST /api/clinical/labs/observations/:observationId/discard": {
    summary:
      "Discard an unmatched result (reason required, step-up). Phase-1 deferred to T-29.13 (§4.2)",
    body: M29DiscardObservationBody,
  },
  "POST /api/clinical/labs/observations/:observationId/acknowledge-abnormal": {
    summary: "RN acknowledges an abnormal-flag alert; clears the M36 badge (D7) (§4.2)",
  },
});

// ── M37 Inpatient Unit (IPU) Management — the §4.2 request/response DTOs the T11b core route spine binds
// (the same TypeBox schemas the handlers `parse(...)` / return, so the contract cannot drift). The
// remaining §4.1 routes are enriched as they land.
import {
  AdmissionListSchema as M37AdmissionListSchema,
  AdmissionViewSchema as M37AdmissionViewSchema,
  AdvanceBodyReleaseBodySchema as M37AdvanceBodyReleaseBodySchema,
  ApplyRestraintBodySchema as M37ApplyRestraintBodySchema,
  ApplyVisitorRestrictionBodySchema as M37ApplyVisitorRestrictionBodySchema,
  AssignBedBodySchema as M37AssignBedBodySchema,
  AssignEquipmentBedBodySchema as M37AssignEquipmentBedBodySchema,
  AssignStaffBodySchema as M37AssignStaffBodySchema,
  AttestGipBodySchema as M37AttestGipBodySchema,
  BedCleaningBodySchema as M37BedCleaningBodySchema,
  BedListSchema as M37BedListSchema,
  BedViewSchema as M37BedViewSchema,
  BodyReleaseViewSchema as M37BodyReleaseViewSchema,
  CensusListSchema as M37CensusListSchema,
  CheckInVisitorBodySchema as M37CheckInVisitorBodySchema,
  ConfirmStaffBodySchema as M37ConfirmStaffBodySchema,
  ConfirmTransferBodySchema as M37ConfirmTransferBodySchema,
  CreateBedBodySchema as M37CreateBedBodySchema,
  CreateEquipmentBodySchema as M37CreateEquipmentBodySchema,
  CreateRoomBodySchema as M37CreateRoomBodySchema,
  CreateShiftBodySchema as M37CreateShiftBodySchema,
  CreateUnitBodySchema as M37CreateUnitBodySchema,
  DischargeBodySchema as M37DischargeBodySchema,
  EquipmentListSchema as M37EquipmentListSchema,
  EquipmentViewSchema as M37EquipmentViewSchema,
  GipCriteriaListSchema as M37GipCriteriaListSchema,
  GipCriteriaViewSchema as M37GipCriteriaViewSchema,
  GipProposalListSchema as M37GipProposalListSchema,
  InitiateTransferBodySchema as M37InitiateTransferBodySchema,
  InvokeRnBreakGlassBodySchema as M37InvokeRnBreakGlassBodySchema,
  IrcEpisodeListSchema as M37IrcEpisodeListSchema,
  IrcEpisodeViewSchema as M37IrcEpisodeViewSchema,
  IrcOverrideBodySchema as M37IrcOverrideBodySchema,
  LiftVisitorRestrictionBodySchema as M37LiftVisitorRestrictionBodySchema,
  LogInspectionBodySchema as M37LogInspectionBodySchema,
  LogMaintenanceBodySchema as M37LogMaintenanceBodySchema,
  LogMealBodySchema as M37LogMealBodySchema,
  MealViewSchema as M37MealViewSchema,
  OpenAdmissionBodySchema as M37OpenAdmissionBodySchema,
  ReassessGipBodySchema as M37ReassessGipBodySchema,
  ReassessRestraintBodySchema as M37ReassessRestraintBodySchema,
  RequestBedBodySchema as M37RequestBedBodySchema,
  RestraintListSchema as M37RestraintListSchema,
  RestraintViewSchema as M37RestraintViewSchema,
  RnBreakGlassViewSchema as M37RnBreakGlassViewSchema,
  RnCoverageViewSchema as M37RnCoverageViewSchema,
  RoomListSchema as M37RoomListSchema,
  RoomViewSchema as M37RoomViewSchema,
  ShiftListSchema as M37ShiftListSchema,
  ShiftViewSchema as M37ShiftViewSchema,
  StaffAssignmentViewSchema as M37StaffAssignmentViewSchema,
  UnassignStaffBodySchema as M37UnassignStaffBodySchema,
  UnitListSchema as M37UnitListSchema,
  UnitViewSchema as M37UnitViewSchema,
  UpdateBedBodySchema as M37UpdateBedBodySchema,
  UpdateRoomBodySchema as M37UpdateRoomBodySchema,
  UpdateUnitBodySchema as M37UpdateUnitBodySchema,
  VisitorListQuerySchema as M37VisitorListQuerySchema,
  VisitorListSchema as M37VisitorListSchema,
  VisitorRestrictionListQuerySchema as M37VisitorRestrictionListQuerySchema,
  VisitorRestrictionListSchema as M37VisitorRestrictionListSchema,
  VisitorRestrictionViewSchema as M37VisitorRestrictionViewSchema,
  VisitorViewSchema as M37VisitorViewSchema,
} from "../../apps/backend/src/modules/37-ipu/routes/ipu-typebox";

Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/inpatient-units": {
    response: M37UnitListSchema,
    summary: "List IPU units for the org (§4.1)",
  },
  "POST /api/v1/inpatient-units": {
    body: M37CreateUnitBodySchema,
    response: M37UnitViewSchema,
    summary: "Create an IPU unit (org admin; step-up). RN-coverage-exempt admin route (§2.3)",
  },
  "PATCH /api/v1/inpatient-units/:id": {
    body: M37UpdateUnitBodySchema,
    response: M37UnitViewSchema,
    summary: "Update IPU unit config (§4.1)",
  },
  "POST /api/v1/inpatient-units/:id/deactivate": {
    response: M37UnitViewSchema,
    summary: "Deactivate an IPU unit (step-up, §4.1)",
  },
  "GET /api/v1/inpatient-units/:id/rooms": {
    response: M37RoomListSchema,
    summary: "List rooms in a unit (§4.1)",
  },
  "POST /api/v1/inpatient-units/:id/rooms": {
    body: M37CreateRoomBodySchema,
    response: M37RoomViewSchema,
    summary: "Create a room (§4.1)",
  },
  "PATCH /api/v1/ipu-rooms/:id": {
    body: M37UpdateRoomBodySchema,
    response: M37RoomViewSchema,
    summary: "Update room config (§4.1)",
  },
  "GET /api/v1/ipu-rooms/:id/beds": {
    response: M37BedListSchema,
    summary: "List beds in a room (§4.1)",
  },
  "POST /api/v1/ipu-rooms/:id/beds": {
    body: M37CreateBedBodySchema,
    response: M37BedViewSchema,
    summary: "Create a bed (§4.1)",
  },
  "PATCH /api/v1/ipu-beds/:id": {
    body: M37UpdateBedBodySchema,
    response: M37BedViewSchema,
    summary: "Update bed geofence/label (§4.1)",
  },
  "GET /api/v1/ipu-admissions": {
    response: M37AdmissionListSchema,
    summary: "List IPU admissions (§4.1)",
  },
  "GET /api/v1/ipu-intake/gip-proposals": {
    response: M37GipProposalListSchema,
    summary:
      "F-219 intake worklist — pending M19 GIP admission PROPOSALS (a pull; never an ipu_admission row)",
  },
  "POST /api/v1/ipu-admissions": {
    body: M37OpenAdmissionBodySchema,
    response: M37AdmissionViewSchema,
    summary:
      "Open an IPU admission. GIP/IRC compose the m37.ipu.rn_coverage_active gate (412 IPU_RN_COVERAGE_UNAVAILABLE when the unit is uncovered); arranged remote-IPU bypasses (§2.2/§2.3)",
  },
  "GET /api/v1/ipu-admissions/:id": {
    response: M37AdmissionViewSchema,
    summary: "Read an IPU admission (§4.1)",
  },
  "POST /api/v1/ipu-beds/:id/cleaning-status": {
    body: M37BedCleaningBodySchema,
    response: M37BedViewSchema,
    summary:
      "Transition a bed's §2.12 cleaning state (409 ILLEGAL_BED_CLEANING_TRANSITION on an illegal edge); writes the ipu_bed_cleaning_event ledger row + emits the M33/M36 signal",
  },
  "POST /api/v1/ipu-admissions/:id/request-bed": {
    body: M37RequestBedBodySchema,
    response: M37AdmissionViewSchema,
    summary:
      "Transition an admission to bed_pending (RN-coverage gated; requires an active unit + a ready bed, §2.2)",
  },
  "POST /api/v1/ipu-admissions/:id/assign-bed": {
    body: M37AssignBedBodySchema,
    response: M37AdmissionViewSchema,
    summary:
      "Assign a specific bed (bed_assigned); reserves the bed + persists the assignment; 409 if the bed is not ready (§2.2)",
  },
  "POST /api/v1/ipu-admissions/:id/discharge": {
    body: M37DischargeBodySchema,
    response: M37AdmissionViewSchema,
    summary:
      "Discharge an admission; dirties the source bed + closes the irc_episode for an IRC stay (§2.2). 422 unless the M6 admission is ITSELF discharged — resolved server-side through M6's AdmissionStatusReader, not asserted by the caller (F-070)",
  },
  "POST /api/v1/ipu-admissions/:id/confirm": {
    response: M37AdmissionViewSchema,
    summary:
      "M6 LCP-ack handler — SYSTEM-INTERNAL: every tenant session is refused (403); the handshake is driven by M6 through its typed system actor (GAP-106). No request body",
  },
  "POST /api/v1/ipu-admissions/:id/initiate-transfer": {
    body: M37InitiateTransferBodySchema,
    response: M37AdmissionViewSchema,
    summary:
      "Begin a transfer (RN-coverage gated for to_unit); persists the transition ledger row (§2.2)",
  },
  "POST /api/v1/ipu-admissions/:id/confirm-transfer": {
    body: M37ConfirmTransferBodySchema,
    response: M37AdmissionViewSchema,
    summary: "Complete a transfer; dirties the source bed + ends the assignment (§2.2)",
  },
  "POST /api/v1/ipu-admissions/:id/gip-criteria": {
    body: M37AttestGipBodySchema,
    response: M37GipCriteriaViewSchema,
    summary:
      "Attest GIP criteria (step-up); the 3-kind discriminated union (422 on an invalid payload) (§2.4)",
  },
  "POST /api/v1/ipu-admissions/:id/gip-criteria/reassess": {
    body: M37ReassessGipBodySchema,
    response: M37GipCriteriaViewSchema,
    summary: "Record a GIP reassessment (rationale >=50) (§2.4)",
  },
  "POST /api/v1/ipu-admissions/:id/irc-cap-override": {
    body: M37IrcOverrideBodySchema,
    response: M37IrcEpisodeViewSchema,
    summary:
      "Break-glass IRC cap override (step-up; reason >=100; <=2 days) — recomputes the episode state (§2.5)",
  },
  "GET /api/v1/ipu-admissions/:id/restraints": {
    response: M37RestraintListSchema,
    summary:
      "The admission's restraint events, newest first, with each one's reassessment count and next-due instant (F-069 — reassess/release are keyed by an id no read route returned)",
  },
  "GET /api/v1/ipu-admissions/:id/gip-criteria": {
    response: M37GipCriteriaListSchema,
    summary:
      "The admission's attested GIP criteria and their reassessment trail. The §2.4 `data` payload is NOT projected — it carries clinical narrative; the M22 render is the readable document",
  },
  "GET /api/v1/ipu-admissions/:id/irc-episodes": {
    response: M37IrcEpisodeListSchema,
    summary: "The admission's IRC episodes, newest first (consecutive-day count vs the cap)",
  },
  "GET /api/v1/ipu-visitors": {
    query: M37VisitorListQuerySchema,
    response: M37VisitorListSchema,
    summary:
      "Visitors for one IPU admission, newest check-in first (F-069 — check-out is keyed by an id no read route returned)",
  },
  "POST /api/v1/ipu-admissions/:id/restraint": {
    body: M37ApplyRestraintBodySchema,
    response: M37RestraintViewSchema,
    summary:
      "Apply a restraint (step-up + m37.ipu.rn_coverage_active). `orderingOrderId` is RESOLVED through M11: 422 unless the order exists, is for this admission's patient, is signed, and names an ordering physician (which is where the stored ordering physician comes from). 422 on a <100-char justification; 403 without step-up (§2.10)",
  },
  "POST /api/v1/ipu-restraint/:id/reassess": {
    body: M37ReassessRestraintBodySchema,
    response: M37RestraintViewSchema,
    summary:
      "Record a restraint reassessment (continue/modify/release); 409 on an already-released event (§2.10)",
  },
  "POST /api/v1/ipu-restraint/:id/release": {
    response: M37RestraintViewSchema,
    summary: "Release a restraint (§2.10)",
  },
  "GET /api/v1/ipu-shifts": {
    response: M37ShiftListSchema,
    summary:
      "List IPU shifts with their staff assignments (F-070 — the assignments the route's audit config already claimed it carried, and the only source of the `assignmentId` that unassign takes)",
  },
  "POST /api/v1/ipu-shifts": {
    body: M37CreateShiftBodySchema,
    response: M37ShiftViewSchema,
    summary: "Create an IPU shift (§4.1)",
  },
  "POST /api/v1/ipu-shifts/:id/staff": {
    body: M37AssignStaffBodySchema,
    response: M37StaffAssignmentViewSchema,
    summary: "Assign staff to a shift (§4.1)",
  },
  "DELETE /api/v1/ipu-shifts/:id/staff": {
    body: M37UnassignStaffBodySchema,
    response: M37StaffAssignmentViewSchema,
    summary: "Cancel a staff assignment (§4.1)",
  },
  "POST /api/v1/ipu-shifts/:id/staff/confirm": {
    body: M37ConfirmStaffBodySchema,
    response: M37StaffAssignmentViewSchema,
    summary:
      "Confirm a staff assignment (F-080 — `tentative` -> `confirmed`). §2.3 counts only CONFIRMED assignments toward RN coverage and the column defaults to `tentative`, so before this route no assignment made through any product path could cover an hour: `ipu_rn_coverage_window.is_covered` was false for every hour of every unit, and every GIP and inpatient-respite admission was refused at open",
  },
  "GET /api/v1/ipu-units/:id/rn-coverage": {
    response: M37RnCoverageViewSchema,
    summary: "Read the unit's RN-coverage window grid (§2.3)",
  },
  "POST /api/v1/ipu-units/:id/rn-coverage/break-glass": {
    body: M37InvokeRnBreakGlassBodySchema,
    response: M37RnBreakGlassViewSchema,
    summary:
      "Invoke an RN-coverage break-glass override (step-up; 15m-4h; §2.3). F-071 — this WRITES an `ipu_rn_break_glass` row that the coverage gate reads; it used to publish an outbox event and persist nothing, so the documented escape hatch from an uncovered unit changed no gate's answer. A reason (>= 40 chars) is required. A second call while one is live reports it (`alreadyActive`) rather than extending the window",
  },
  "POST /api/v1/ipu-visitors": {
    body: M37CheckInVisitorBodySchema,
    response: M37VisitorViewSchema,
    summary: "Check in a visitor; 412 on full_block / immediate_family_only restriction (§2.7)",
  },
  "POST /api/v1/ipu-visitors/:id/check-out": {
    response: M37VisitorViewSchema,
    summary: "Check out a visitor (§4.1)",
  },
  "GET /api/v1/ipu-visitor-restrictions": {
    query: M37VisitorRestrictionListQuerySchema,
    response: M37VisitorRestrictionListSchema,
    summary:
      "Visitor restrictions in force (F-070 — `DELETE` lifts by an id that no read route returned, so a restriction could be lifted only from the session that applied it). `active=false` reads the lifted trail",
  },
  "POST /api/v1/ipu-visitor-restrictions": {
    body: M37ApplyVisitorRestrictionBodySchema,
    response: M37VisitorRestrictionViewSchema,
    summary: "Apply a unit/patient visitor restriction (§2.7)",
  },
  "DELETE /api/v1/ipu-visitor-restrictions": {
    body: M37LiftVisitorRestrictionBodySchema,
    response: M37VisitorRestrictionViewSchema,
    summary: "Lift a visitor restriction (§2.7)",
  },
  "POST /api/v1/ipu-meals": {
    body: M37LogMealBodySchema,
    response: M37MealViewSchema,
    summary: "Log a meal-service entry (§2.8)",
  },
  "GET /api/v1/ipu-equipment": {
    response: M37EquipmentListSchema,
    summary: "List IPU equipment (§4.1)",
  },
  "POST /api/v1/ipu-equipment": {
    body: M37CreateEquipmentBodySchema,
    response: M37EquipmentViewSchema,
    summary: "Create an equipment asset (§4.1)",
  },
  "POST /api/v1/ipu-equipment/:id/maintenance": {
    body: M37LogMaintenanceBodySchema,
    response: M37EquipmentViewSchema,
    summary: "Log equipment maintenance (§2.9)",
  },
  "POST /api/v1/ipu-equipment/:id/inspection": {
    body: M37LogInspectionBodySchema,
    response: M37EquipmentViewSchema,
    summary: "Log a biomed inspection; rolls next_inspection_due_date forward (§2.9)",
  },
  "POST /api/v1/ipu-equipment/:id/assign-bed": {
    body: M37AssignEquipmentBedBodySchema,
    response: M37EquipmentViewSchema,
    summary:
      "Assign equipment to a bed/patient; 412 EQUIPMENT_INSPECTION_OVERDUE on an overdue inspection (§2.9)",
  },
  "GET /api/v1/ipu-body-release/:admissionId": {
    response: M37BodyReleaseViewSchema,
    summary: "Read a body-release record (§2.11)",
  },
  "POST /api/v1/ipu-body-release/:admissionId": {
    body: M37AdvanceBodyReleaseBodySchema,
    response: M37BodyReleaseViewSchema,
    summary:
      "Advance body-release (identifyFuneralHome/releaseBody/postClose); releaseBody resumes bed cleaning (§2.11)",
  },
  "GET /api/v1/ipu-census/:date": {
    response: M37CensusListSchema,
    summary: "Read the IPU census snapshot for a date (§4.1)",
  },
});

// ── WX-PR-015 body/response gap-fill — 35-subscription ─────────────────────────────────────────
// M35 Subscription Billing — WX-PR-015 body-schema fill-in for 10 admin/tenant action routes whose
// handlers accept a body but never `parse()` it (dunning reset/skip-stage, plan activate/deprecate,
// refund approve, subscription cancel/resume admin+tenant, setup_intent). Since the handlers read
// nothing off `request.body`, the honest contract is "no body fields" — a locally-authored empty-object
// schema (matches the same `Type.Object({}, { additionalProperties: false })` shape M02/M19 use for their
// genuinely-empty action bodies) rather than inventing fields the service layer never consumes.
const _M35EmptyActionBody = Type.Object({}, { additionalProperties: false });

Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/admin/dunning/:subscriptionId/reset": {
    response: M35DunningDto,
    summary: "Reset dunning",
  },
  "POST /api/admin/dunning/:subscriptionId/skip_stage": {
    response: M35DunningDto,
    summary: "Skip dunning stage",
  },
  "POST /api/admin/plans/:id/activate": {
    response: M35PlanAdminDto,
    summary: "Activate plan",
  },
  "POST /api/admin/plans/:id/deprecate": {
    response: M35PlanAdminDto,
    summary: "Deprecate plan",
  },
  "POST /api/admin/refunds/:id/approve": {
    response: M35RefundDto,
    summary: "Approve refund",
  },
  "POST /api/admin/subscriptions/:id/cancel": {
    response: M35SubscriptionAdminResponseDto,
    summary: "Cancel immediately",
  },
  "POST /api/admin/subscriptions/:id/resume": {
    response: M35SubscriptionAdminResponseDto,
    summary: "Resume subscription (admin)",
  },
  "POST /api/v1/payment_methods/setup_intent": {
    response: M35SetupIntentResponseDto,
    summary: "Create Stripe SetupIntent",
  },
  "POST /api/v1/subscription/cancel": {
    response: M35SubscriptionResponseDto,
    summary: "Cancel at period end",
  },
  "POST /api/v1/subscription/resume": {
    response: M35SubscriptionResponseDto,
    summary: "Resume subscription",
  },
});

// ── WX-PR-015 body/response gap-fill — 25-remittance ─────────────────────────────────────────
// M25 Remittance & Denials — body-schema gap-fill for 3 routes whose handlers parse no request body
// (ack / start / close are pure state-transition PATCH/POST routes gated by the If-Match header only,
// not by any request.body field — see appeals.routes.ts / denials.routes.ts). No new imports are needed:
// `Type` (from "@sinclair/typebox") and `M25VersionedResultSchema` (from
// "../../apps/backend/src/modules/25-remittance/routes/m25-typebox") are already imported earlier in
// this file. This Object.assign re-states each route's existing `summary`/`response` verbatim (Object.assign
// replaces the whole entry per key, so omitting them would regress the routes already enriched at
// "PATCH /api/v1/denials/:id/start", "POST /api/v1/denials/:id/close", and "PATCH /api/v1/appeals/:id/ack")
// and adds an explicit empty-object `body` schema — honest to what the handler actually accepts (nothing).

const _M25RemittanceEmptyBodySchema = Type.Object(
  {},
  {
    additionalProperties: false,
    description:
      "No body fields are read by this route; If-Match header carries the concurrency token.",
  },
);

Object.assign(ROUTE_ENRICHMENTS, {
  "PATCH /api/v1/appeals/:id/ack": {
    summary: "Record the payer's receipt acknowledgement of an appeal (§4.1)",
    response: M25VersionedResultSchema,
  },
  "POST /api/v1/denials/:id/close": {
    summary: "Close a resolved denial case (§4.1)",
    response: M25VersionedResultSchema,
  },
  "PATCH /api/v1/denials/:id/start": {
    summary: "Start work on a denial case (→ in_progress, §4.1)",
    response: M25VersionedResultSchema,
  },
});

// ── WX-PR-015 body/response gap-fill — 31-portal ─────────────────────────────────────────
// M31 Portal/Telehealth (WX-PR-015) — body-schema gap fill. None of these 6 handlers actually parse a
// request body (verified in apps/backend/src/modules/31-portal/routes/{admin,write,session,telehealth}.routes.ts
// — no `parse(...)`/`request.body` read on any of them), so the accurate contract is an empty object body,
// not an invented shape. `summary`/`response` below are copied verbatim from the existing entries for these
// same keys earlier in this file so this Object.assign only ADDS `body` and does not regress them.
const _M31EmptyBody = Type.Object({}, { additionalProperties: false });

Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/admin/portal-invitations/:id/revoke": {
    summary: "Revoke a portal invite before acceptance",
    response: M31AckResponse,
  },
  "POST /api/v1/portal/documents/upload-complete/:uploadId": {
    summary: "Confirm the M22 intake batch received",
    response: M31UploadCompleteResponse,
  },
  "POST /api/v1/portal/sessions/logout": {
    summary: "Server-side portal session close",
    response: M31AckResponse,
  },
  "POST /api/v1/portal/telehealth/visits/:visitId/leave": {
    summary: "Portal-side telehealth leave (idempotent)",
    response: M31AckResponse,
  },
  "POST /api/v1/telehealth/visits/:visitId/join": {
    summary: "Clinician-side telehealth join — mints a participant token",
    response: M31TelehealthJoinResponse,
  },
  "POST /api/v1/telehealth/visits/:visitId/leave": {
    summary: "Clinician-side telehealth leave",
    response: M31AckResponse,
  },
});

// ── WX-PR-015 body/response gap-fill — 34-saas-tenant-platform ─────────────────────────────────────────
import { ElevateSessionRequest as M34ElevateSessionRequest } from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/platform/platform-typebox";
import {
  DsarFulfillRequest as M34DsarFulfillRequest,
  OnboardingStartRequest as M34OnboardingStartRequest,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/tenant/tenant-typebox";

Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/platform/support-sessions/:id/elevate": {
    summary:
      "Elevate for the PHI write window (fresh passkey-2min; Part 2-heightened → 403). 403 SUPPORT_SESSION_NON_PHI on a session opened against an assist grant: it has no PHI to read or write",
    body: M34ElevateSessionRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34ElevateSessionAckSchema,
    status: 201,
  },
  "POST /api/v1/tenant/dsar-export-jobs/:id/fulfill": {
    summary: "Flip a DSAR job to fulfilled + trigger presigned-URL email (step-up)",
    body: M34DsarFulfillRequest,
    response: M34DsarExportJobViewSchema,
  },
  "POST /api/v1/tenant/onboarding/:taskId/start": {
    summary:
      "Advance an onboarding step pending → in_progress (strict sequence; the step's owner role)",
    body: M34OnboardingStartRequest,
    response: M34WizardStepViewSchema,
  },
});

// ── WX-PR-015 body/response gap-fill — 30-quality ─────────────────────────────────────────
const _M30EmptyIncidentActionBody = Type.Object({});

Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/quality/incidents/:incidentId/submit": {
    summary:
      "Submit a draft incident for triage (draft to submitted; reporter-owned, no body fields consumed) (Sec 4.1 R-54)",
  },
  "POST /api/v1/quality/incidents/:incidentId/close": {
    summary:
      "Close a resolved incident (resolved to closed_followup_complete; no body fields consumed) (Sec 4.1 R-59)",
  },
});

// ── WX-PR-015 body/response gap-fill — 23-billing-medicare ─────────────────────────────────────────
// M23 Billing — Medicare: response schemas newly authored to mirror the REAL DTOs the route handlers
// return (apps/backend/src/modules/23-billing-medicare/routes/read-service.ts + read-service-drizzle.ts),
// NOT the packages/billing/src/schemas/*.ts contracts - those are marked TODO(P2) SKELETON shapes in
// packages/billing/src/contracts.ts and have drifted from the live Drizzle-backed projections (e.g. the
// package ClaimSummaryView omits organizationId/macJurisdiction/payerClaimControlNumber/
// totalExpectedPaymentCents that the live DTO carries, and the package PageOf() envelope omits hasMore
// that every live CursorPage carries). Reusing the drifted package schemas here would silently add/drop
// fields relative to what the handler actually returns, which is exactly what this enrichment pass must
// not do - so these are freshly authored, field-for-field, off the read-service.ts interfaces instead.
// The route-level QUERY schemas referenced below (ClaimListQuerySchema, NoeListQuerySchema, etc.) are
// already imported earlier in this file from billing-typebox and are reused as-is (module top-level scope).

const M23ClaimState = Type.Union([
  Type.Literal("draft"),
  Type.Literal("validating"),
  Type.Literal("ready"),
  Type.Literal("submitted"),
  Type.Literal("ack_pending"),
  Type.Literal("ack_accepted"),
  Type.Literal("ack_partial"),
  Type.Literal("ack_rejected"),
  Type.Literal("paid"),
  Type.Literal("partial_paid"),
  Type.Literal("denied"),
  Type.Literal("replaced"),
  Type.Literal("voided"),
]);
const M23TypeOfBill = Type.Union([
  Type.Literal("811"),
  Type.Literal("812"),
  Type.Literal("813"),
  Type.Literal("814"),
  Type.Literal("817"),
  Type.Literal("818"),
]);
const M23LevelOfCare = Type.Union([
  Type.Literal("routine_home_care"),
  Type.Literal("continuous_home_care"),
  Type.Literal("inpatient_respite_care"),
  Type.Literal("general_inpatient_care"),
]);
const M23NoticeState = Type.Union([
  Type.Literal("draft"),
  Type.Literal("ready"),
  Type.Literal("submitted"),
  Type.Literal("ack_pending"),
  Type.Literal("ack_accepted"),
  Type.Literal("ack_rejected"),
  Type.Literal("cancelled"),
]);
const M23EligibilityOutcome = Type.Union([
  Type.Literal("active_part_a"),
  Type.Literal("inactive_part_a"),
  Type.Literal("mbi_invalid"),
  Type.Literal("indeterminate"),
  Type.Literal("error"),
]);
const M23ValidationSeverity = Type.Union([
  Type.Literal("error"),
  Type.Literal("warn"),
  Type.Literal("info"),
]);
const M23OverrideRole = Type.Union([
  Type.Literal("billing_manager"),
  Type.Literal("compliance_officer"),
  Type.Literal("medical_director"),
  Type.Literal("org_admin"),
]);
const M23ValidationRunTrigger = Type.Union([
  Type.Literal("initial_assembly"),
  Type.Literal("pre_submission"),
  Type.Literal("re_validation_after_correction"),
  Type.Literal("re_validation_after_override"),
  Type.Literal("manual_re_run"),
]);
const M23ValidationRunOutcome = Type.Union([
  Type.Literal("all_pass"),
  Type.Literal("failures_present"),
  Type.Literal("overrides_required"),
  Type.Literal("ready_for_submission"),
]);
const M23ValidationResultOutcome = Type.Union([
  Type.Literal("pass"),
  Type.Literal("fail"),
  Type.Literal("warn"),
  Type.Literal("info"),
]);
const M23ClaimSubmissionKind = Type.Union([
  Type.Literal("claim_837i"),
  Type.Literal("noe"),
  Type.Literal("notr"),
  Type.Literal("transfer_notice"),
]);
const M23ClaimSubmissionOutcome = Type.Union([
  Type.Literal("queued"),
  Type.Literal("generated"),
  Type.Literal("submitted"),
  Type.Literal("failed_worker"),
  Type.Literal("failed_portal"),
  Type.Literal("held_stale_source"),
]);
const M23ClaimAcknowledgmentKind = Type.Union([
  Type.Literal("ack_999"),
  Type.Literal("ack_277ca"),
  Type.Literal("ack_835"),
]);
const M23NotrTriggerKind = Type.Union([
  Type.Literal("revocation"),
  Type.Literal("transfer_out"),
  Type.Literal("discharge"),
]);

// What a biller must do because of how the claim's stay ended (services/claim-attention.ts), computed from
// M6's live stay-end facts on the claim list and detail reads.
const M23ClaimAttentionView = Type.Object(
  {
    stayEnd: Type.Union([
      Type.Object({ kind: Type.String(), effectiveDate: Type.String() }),
      Type.Null(),
    ]),
    typeOfBill: Type.Object({
      stored: Type.String(),
      derived: Type.Union([M23TypeOfBill, Type.Null()]),
      changed: Type.Boolean(),
      remedy: Type.Union([
        Type.Literal("revalidate"),
        Type.Literal("await_acknowledgment"),
        Type.Literal("replace"),
        Type.Literal("manual"),
        Type.Null(),
      ]),
    }),
    missingDischargeDetail: Type.Union([
      Type.Object({
        detail: Type.Union([
          Type.Literal("place_of_death"),
          Type.Literal("receiving_care_setting"),
        ]),
        admissionId: Type.String(),
        dischargeEventId: Type.Union([Type.String(), Type.Null()]),
        transferEventId: Type.Union([Type.String(), Type.Null()]),
        fixPath: Type.String(),
      }),
      Type.Null(),
    ]),
    flags: Type.Array(
      Type.Union([Type.Literal("missing_discharge_details"), Type.Literal("tob_changed")]),
    ),
  },
  {
    description:
      "Needs-attention facts from how the stay ended: a missing place of death / receiving care setting (the " +
      "patient status cannot be derived), and whether the Type of Bill derived today differs from the stored " +
      "one, with the remedy for the claim's state (revalidate / await_acknowledgment / replace / manual).",
  },
);
const M23ClaimSummaryView = Type.Object({
  claimId: Type.String(),
  organizationId: Type.String(),
  providerEntityId: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  tob: M23TypeOfBill,
  state: M23ClaimState,
  serviceFrom: Type.String(),
  serviceTo: Type.String(),
  claimControlNumber: Type.String(),
  payerClaimControlNumber: Type.Union([Type.String(), Type.Null()]),
  macJurisdiction: Type.String(),
  totalChargeCents: Type.Integer(),
  totalExpectedPaymentCents: Type.Integer(),
  version: Type.Integer(),
  attention: Type.Optional(Type.Union([M23ClaimAttentionView, Type.Null()])),
  latestValidationSummary: Type.Optional(
    Type.Union([
      Type.Object({ outcome: M23ValidationRunOutcome, runAt: Type.String() }),
      Type.Null(),
    ]),
  ),
});
const M23ClaimListResponse = Type.Object({
  items: Type.Array(M23ClaimSummaryView),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  hasMore: Type.Boolean(),
});
const M23ValidationRunView = Type.Object({
  validationRunId: Type.String(),
  claimId: Type.String(),
  trigger: M23ValidationRunTrigger,
  outcome: M23ValidationRunOutcome,
  rulesExecuted: Type.Integer(),
  rulesPassed: Type.Integer(),
  rulesFailed: Type.Integer(),
  rulesWarn: Type.Integer(),
  rulesInfo: Type.Integer(),
  startedAt: Type.String(),
  completedAt: Type.String(),
  durationMs: Type.Integer(),
  initiatedByMembershipId: Type.Union([Type.String(), Type.Null()]),
});
const M23ClaimPricingView = Type.Object({
  perDiemClass: Type.Union([
    Type.Object({
      perDiemClassCode: Type.String(),
      perDiemRateCents: Type.Integer(),
      wageIndexCcn: Type.String(),
      wageIndexFiscalYear: Type.Integer(),
      wageIndexFactor: Type.String(),
      segments: Type.Unknown(),
      calculatedAt: Type.String(),
      rhcDays1to60: Type.Integer(),
      rhcDays61Plus: Type.Integer(),
      // Two-tier RHC carry-over the claim was priced with (null on rows priced before migration 0376).
      rhcCarryOver: Type.Union([M23RhcCarryOverSchema, Type.Null()]),
    }),
    Type.Null(),
  ]),
  // The newest SIA revision, published straight from the schema the read mapper (`siaViewOf`) is typed against.
  sia: Type.Union([SiaView, Type.Null()]),
});
const M23ClaimDetailResponse = Type.Composite([
  M23ClaimSummaryView,
  Type.Object({
    electionPeriodIdFrom: Type.String(),
    electionPeriodIdTo: Type.String(),
    patientPayerId: Type.String(),
    sequestrationAppliedPct: Type.String(),
    sequestrationPolicyId: Type.String(),
    replacesClaimId: Type.Union([Type.String(), Type.Null()]),
    replacedByClaimId: Type.Union([Type.String(), Type.Null()]),
    replacementReason: Type.Union([Type.String(), Type.Null()]),
    latestValidationRunId: Type.Union([Type.String(), Type.Null()]),
    latestSubmissionId: Type.Union([Type.String(), Type.Null()]),
    acknowledgmentDocumentId: Type.Union([Type.String(), Type.Null()]),
    // CMS Pub. 100-04 Ch. 11 §30.3 discharge claim codes (patient status FL 17 / condition FL 18-28 /
    // occurrence FL 31-34), persisted at assembly and refreshed on re-validation.
    dischargeCodes: Type.Object({
      patientStatusCode: Type.Union([Type.String(), Type.Null()]),
      conditionCodes: Type.Array(Type.String()),
      occurrenceCodes: Type.Array(Type.Object({ code: Type.String(), date: Type.String() })),
    }),
    latestValidation: Type.Union([M23ValidationRunView, Type.Null()]),
    pricing: M23ClaimPricingView,
    createdAt: Type.String(),
    updatedAt: Type.String(),
  }),
]);
const M23ClaimLineView = Type.Object({
  claimLineId: Type.String(),
  claimId: Type.String(),
  lineNumber: Type.Integer(),
  revenueCode: Type.String(),
  qCode: Type.String(),
  levelOfCare: M23LevelOfCare,
  hcpcsCode: Type.Union([Type.String(), Type.Null()]),
  serviceDateFrom: Type.String(),
  serviceDateTo: Type.String(),
  unitCount: Type.Number(),
  unitRateCents: Type.Integer(),
  lineChargeCents: Type.Integer(),
  levelOfCarePeriodId: Type.String(),
  modifiers: Type.Array(Type.String()),
  icdPointerPositions: Type.Array(Type.Integer()),
  backingEncounterIds: Type.Array(Type.String()),
});
const M23ClaimLinesResponse = Type.Array(M23ClaimLineView);
const M23ClaimPreparationResponse = Type.Object({
  route: Type.Object({
    status: Type.Union([
      Type.Literal("verified"),
      Type.Literal("not_configured"),
      Type.Literal("not_applicable"),
    ]),
    reasonCode: Type.Optional(Type.String()),
  }),
  previewVersion: Type.Integer(),
  previewGeneratedAt: Type.String({ format: "date-time" }),
  previewExpiresAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  previewConfirmationToken: Type.Union([Type.String(), Type.Null()]),
  rendererStatus: Type.Union([Type.Literal("rendered"), Type.Literal("blocked")]),
  billingPreview: Type.Optional(
    Type.Object({
      tob: Type.String(),
      serviceFrom: Type.String({ format: "date" }),
      serviceTo: Type.String({ format: "date" }),
      admissionDate: Type.String({ format: "date" }),
      lines: Type.Array(
        Type.Object({
          lineNumber: Type.Integer(),
          revenueCode: Type.String(),
          hcpcs: Type.String(),
          modifiers: Type.Array(Type.String()),
          units: Type.Number(),
          chargeCents: Type.Integer(),
          serviceDateFrom: Type.String({ format: "date" }),
          serviceDateTo: Type.String({ format: "date" }),
        }),
      ),
      diagnosisCodes: Type.Array(Type.String()),
      totalChargeCents: Type.Integer(),
      nonCoveredChargeCents: Type.Integer(),
    }),
  ),
  rendererGaps: Type.Optional(
    Type.Array(Type.Object({ field: Type.String(), reason: Type.String() })),
  ),
  payloadDigest: Type.Null(),
  payloadDigestStatus: Type.Literal("not_available_from_read_projection"),
  submissionEligible: Type.Boolean(),
});
const M23ClaimStateHistoryView = Type.Object({
  historyId: Type.String(),
  claimId: Type.String(),
  fromState: Type.Union([M23ClaimState, Type.Null()]),
  toState: M23ClaimState,
  at: Type.String(),
  actorMembershipId: Type.Union([Type.String(), Type.Null()]),
  actorKind: Type.String(),
  reason: Type.Union([Type.String(), Type.Null()]),
  validationRunId: Type.Union([Type.String(), Type.Null()]),
  submissionId: Type.Union([Type.String(), Type.Null()]),
  acknowledgmentId: Type.Union([Type.String(), Type.Null()]),
  remittanceAdviceId: Type.Union([Type.String(), Type.Null()]),
});
const M23ClaimStateHistoryResponse = Type.Object({
  items: Type.Array(M23ClaimStateHistoryView),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  hasMore: Type.Boolean(),
});
const M23ClaimSubmissionView = Type.Object({
  submissionId: Type.String(),
  providerEntityId: Type.String(),
  kind: M23ClaimSubmissionKind,
  claimId: Type.Union([Type.String(), Type.Null()]),
  noeId: Type.Union([Type.String(), Type.Null()]),
  notrId: Type.Union([Type.String(), Type.Null()]),
  transferNoticeId: Type.Union([Type.String(), Type.Null()]),
  claimControlNumber: Type.String(),
  attemptIndex: Type.Integer(),
  outcome: M23ClaimSubmissionOutcome,
  dispatchState: Type.Union([
    Type.Literal("pending"),
    Type.Literal("sending"),
    Type.Literal("in_doubt"),
    Type.Literal("finished"),
  ]),
  dispatchReasonCode: Type.Union([Type.String({ pattern: "^[A-Z0-9_]{1,64}$" }), Type.Null()]),
  outcomeReason: Type.Union([Type.String(), Type.Null()]),
  generatedFileUri: Type.Union([Type.String(), Type.Null()]),
  submittedAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});
const M23ClaimSubmissionsResponse = Type.Array(M23ClaimSubmissionView);
const M23ClaimAcknowledgmentView = Type.Object({
  acknowledgmentId: Type.String(),
  submissionId: Type.String(),
  claimId: Type.Union([Type.String(), Type.Null()]),
  kind: M23ClaimAcknowledgmentKind,
  macJurisdiction: Type.String(),
  ackReceivedAt: Type.String(),
  parsedAt: Type.String(),
  outcomeStatus: Type.String(),
  parsedPayload: Type.Record(Type.String(), Type.Unknown()),
  createdAt: Type.String(),
});
const M23ClaimAcknowledgmentsResponse = Type.Array(M23ClaimAcknowledgmentView);

const M23ValidationResultView = Type.Object({
  resultId: Type.String(),
  validationRunId: Type.String(),
  ruleKey: Type.String(),
  ruleVersion: Type.Integer(),
  severity: M23ValidationSeverity,
  outcome: M23ValidationResultOutcome,
  remediation: Type.Record(Type.String(), Type.Unknown()),
  overridden: Type.Boolean(),
  override: Type.Union([
    Type.Object({
      overrideId: Type.String(),
      resultId: Type.String(),
      overrideMembershipId: Type.String(),
      overrideRoleApplied: M23OverrideRole,
      reason: Type.String(),
      appliedAt: Type.String(),
    }),
    Type.Null(),
  ]),
  recordedAt: Type.String(),
});
const M23ValidationRunDetailView = Type.Composite([
  M23ValidationRunView,
  Type.Object({ results: Type.Array(M23ValidationResultView) }),
]);
const M23ClaimValidationRunsResponse = Type.Object({
  claimId: Type.String(),
  runs: Type.Array(M23ValidationRunView),
});

// The MAC's answer (0377) + Medicare's own date for it and the correction chain (0378), on NOE and NOTR alike.
const M23NoticeAckAndCorrection = {
  acceptedAt: Type.Union([Type.String(), Type.Null()]),
  rejectedAt: Type.Union([Type.String(), Type.Null()]),
  rejectionStage: Type.Union([Type.Literal("999"), Type.Literal("277ca"), Type.Null()]),
  rejectionCodes: Type.Array(Type.String()),
  payerStatusDate: Type.Union([Type.String(), Type.Null()]),
  payerStatusDateSource: Type.Union([
    Type.Literal("277ca_stc02"),
    Type.Literal("999_gs04"),
    Type.Literal("999_isa09"),
    Type.Literal("receipt"),
    Type.Literal("dde_manual"),
    Type.Literal("dde_provider"),
    Type.Null(),
  ]),
  correctsNoticeId: Type.Union([Type.String(), Type.Null()]),
  correctionReason: Type.Union([Type.String(), Type.Null()]),
  correctedBy: Type.Union([
    Type.Object({ noticeId: Type.String(), state: M23NoticeState }),
    Type.Null(),
  ]),
  // A tenant that bills outside ChartWarden files the notice itself (owner decision D4): parked = "file with your biller",
  // recorded = the date the tenant filed. Null on ChartWarden's own path.
  externalFiling: Type.Union([
    Type.Object({
      status: Type.Union([
        Type.Literal("filed_externally_pending"),
        Type.Literal("filed_externally"),
      ]),
      filedOn: Type.Union([Type.String(), Type.Null()]),
      recordedAt: Type.Union([Type.String(), Type.Null()]),
    }),
    Type.Null(),
  ]),
};
const M23NoeView = Type.Object({
  ...M23NoticeAckAndCorrection,
  noeId: Type.String(),
  organizationId: Type.String(),
  providerEntityId: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  electionPeriodId: Type.String(),
  state: M23NoticeState,
  electionEffectiveDate: Type.String(),
  windowTargetAt: Type.String(),
  windowBreachedAt: Type.Union([Type.String(), Type.Null()]),
  noeControlNumber: Type.String(),
  payerNoeControlNumber: Type.Union([Type.String(), Type.Null()]),
  latestSubmissionId: Type.Union([Type.String(), Type.Null()]),
  latestAcknowledgmentId: Type.Union([Type.String(), Type.Null()]),
  confirmationDocumentId: Type.Union([Type.String(), Type.Null()]),
  version: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});
const M23NoeListResponse = Type.Object({
  items: Type.Array(M23NoeView),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  hasMore: Type.Boolean(),
});
const M23NotrView = Type.Object({
  ...M23NoticeAckAndCorrection,
  notrId: Type.String(),
  organizationId: Type.String(),
  providerEntityId: Type.String(),
  patientId: Type.String(),
  admissionId: Type.String(),
  triggerKind: M23NotrTriggerKind,
  revocationEventId: Type.Union([Type.String(), Type.Null()]),
  transferEventId: Type.Union([Type.String(), Type.Null()]),
  dischargeEventId: Type.Union([Type.String(), Type.Null()]),
  effectiveEndDate: Type.String(),
  windowTargetAt: Type.String(),
  windowBreachedAt: Type.Union([Type.String(), Type.Null()]),
  state: M23NoticeState,
  notrControlNumber: Type.String(),
  payerNotrControlNumber: Type.Union([Type.String(), Type.Null()]),
  latestSubmissionId: Type.Union([Type.String(), Type.Null()]),
  latestAcknowledgmentId: Type.Union([Type.String(), Type.Null()]),
  confirmationDocumentId: Type.Union([Type.String(), Type.Null()]),
  version: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});
const M23NotrListResponse = Type.Object({
  items: Type.Array(M23NotrView),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  hasMore: Type.Boolean(),
});

const M23EligibilityCheckView = Type.Object({
  checkId: Type.String(),
  providerEntityId: Type.String(),
  patientId: Type.String(),
  asOfServiceDate: Type.String(),
  outcome: M23EligibilityOutcome,
  parsedPayload: Type.Record(Type.String(), Type.Unknown()),
  checkedAt: Type.String(),
  staleAt: Type.String(),
});
const M23EligibilityListResponse = Type.Object({ items: Type.Array(M23EligibilityCheckView) });
const M23EligibilityLatestResponse = Type.Union([M23EligibilityCheckView, Type.Null()]);

const M23RuleConfigView = Type.Object({
  ruleConfigId: Type.String(),
  organizationId: Type.String(),
  ruleKey: Type.String(),
  ruleVersion: Type.Integer(),
  isCustom: Type.Boolean(),
  enabled: Type.Boolean(),
  severity: M23ValidationSeverity,
  overrideRoleRequired: Type.Union([M23OverrideRole, Type.Null()]),
  parameters: Type.Record(Type.String(), Type.Unknown()),
  regulatoryRequiredSnapshot: Type.Boolean(),
  predicateDsl: Type.Unknown(),
  setByMembershipId: Type.String(),
  setReason: Type.Union([Type.String(), Type.Null()]),
  version: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});
const M23RuleConfigListResponse = Type.Object({
  items: Type.Array(M23RuleConfigView),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  hasMore: Type.Boolean(),
});

/**
 * What `lastSandboxTestAt` and the test route's `ok` mean. The probe is the launch gateway's portal health check for the credential's
 * jurisdiction: it sends neither the secret nor the client id, so it cannot say the credential works (the secret is first used by the
 * first real submission). The names stay; the words must not promise more than the check does.
 */
const M23_MAC_PORTAL_CHECK_NOTE =
  "It does not validate the credential: the secret, client id and submitter id are not sent (the first real submission is the first time they are used)";
const M23MacCredentialView = Type.Object({
  credentialId: Type.String(),
  organizationId: Type.String(),
  providerEntityId: Type.String(),
  macJurisdiction: Type.String(),
  submitterId: Type.String(),
  tradingPartnerId: Type.String(),
  clientId: Type.String(),
  hasSecret: Type.Boolean(),
  baaRecordRef: Type.Union([Type.String(), Type.Null()]),
  credentialExpiresAt: Type.Union([Type.String(), Type.Null()]),
  lastSandboxTestAt: Type.Union([Type.String(), Type.Null()], {
    description: `When the MAC portal for this credential's jurisdiction last answered the portal check (POST .../test), or null if it has not. ${M23_MAC_PORTAL_CHECK_NOTE}.`,
  }),
  version: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});
const M23MacCredentialListResponse = Type.Object({
  items: Type.Array(M23MacCredentialView),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  hasMore: Type.Boolean(),
});
const M23MacCredentialTestResponse = Type.Object({
  providerEntityId: Type.String(),
  macJurisdiction: Type.String(),
  ok: Type.Boolean({
    description: `True when the MAC portal for the credential's jurisdiction answered. ${M23_MAC_PORTAL_CHECK_NOTE}.`,
  }),
  method: Type.Literal("portal_health_probe", {
    description:
      "Always portal_health_probe: the check calls the jurisdiction's MAC portal health endpoint. It does not submit a test claim and does not use the stored credential.",
  }),
  detail: Type.String({
    description:
      "What the check saw (the portal answered or did not). It is never about the credential itself.",
  }),
  checkedAt: Type.String(),
  lastSandboxTestAt: Type.Union([Type.String(), Type.Null()], {
    description: `The time the credential now records for this check: set when the portal answered, null when it did not. ${M23_MAC_PORTAL_CHECK_NOTE}.`,
  }),
});
const M23ValidationOverrideAuditPage = Type.Object({
  items: Type.Array(
    Type.Object({
      overrideId: Type.String(),
      resultId: Type.String(),
      overrideMembershipId: Type.String(),
      overrideRoleApplied: Type.String(),
      reason: Type.String(),
      appliedAt: Type.String(),
      claimId: Type.String(),
      ruleKey: Type.String(),
      m4AuditEventId: Type.String(),
    }),
  ),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  hasMore: Type.Boolean(),
});
const M23MacCredentialByProviderResponse = Type.Union([M23MacCredentialView, Type.Null()]);
/** The upsert pins the version it changes: absent on a first save, required on a change (428 / 409). */
const M23_MAC_CREDENTIAL_WRITE_HEADERS = {
  ...IDEMPOTENCY_KEY_HEADER,
  "If-Match": {
    required: false,
    description:
      "The credential's current integer version; required to change an existing credential (428 IF_MATCH_REQUIRED without one, 409 STALE_VERSION when stale), absent on a first save.",
  },
};

const M23ArAgingDto = Type.Object({
  bucket0to30Cents: Type.Integer(),
  bucket31to60Cents: Type.Integer(),
  bucket61to90Cents: Type.Integer(),
  bucket90PlusCents: Type.Integer(),
});
const M23MetricsBucket = Type.Object({
  key: Type.String(),
  count: Type.Integer(),
  amountCents: Type.Integer(),
});
const M23MetricsResponse = Type.Object({ buckets: Type.Array(M23MetricsBucket) });

const M23ClaimValidationOverview = Type.Object({
  totalClaims: Type.Integer(),
  neverValidated: Type.Integer(),
  byOutcome: Type.Object({
    all_pass: Type.Integer(),
    failures_present: Type.Integer(),
    overrides_required: Type.Integer(),
    ready_for_submission: Type.Integer(),
  }),
  oldestLatestRunAt: Type.Union([Type.String(), Type.Null()]),
});

Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/billing/claim-validation-summary": {
    summary:
      "Claims by newest validation outcome across the org (aggregate; narrowed to the caller's provider scope like the claim list)",
    response: M23ClaimValidationOverview,
  },
  "GET /api/v1/billing/ar-dashboard": {
    summary:
      "AR-aging dashboard - aging buckets + denial / NOE-NOTR window-breach rates (org-wide or per-PE, §4.1 #37)",
    query: BillingMetricsQuerySchema,
    response: M23ArAgingDto,
  },
  "GET /api/v1/billing/claims": {
    summary: "List claims - cursor-paginated; filter by state / patient / ProviderEntity (§4.1 #2)",
    query: ClaimListQuerySchema,
    response: M23ClaimListResponse,
  },
  "GET /api/v1/billing/claims/:id": {
    summary:
      "Single-claim detail - lines + per-diem class + SIA + latest run + submissions + acks (§4.1 #3)",
    response: M23ClaimDetailResponse,
  },
  "GET /api/v1/billing/claims/:id/preparation": {
    summary: "Read-only claim preparation and verified payer-route readiness projection",
    response: M23ClaimPreparationResponse,
  },
  "GET /api/v1/billing/claims/:id/acknowledgments": {
    summary: "All 999 / 277CA / 835 acknowledgments for a claim (§4.1 #13)",
    response: M23ClaimAcknowledgmentsResponse,
  },
  "GET /api/v1/billing/claims/:id/lines": {
    summary: "The claim_line projection for a claim (§4.1 #10)",
    response: M23ClaimLinesResponse,
  },
  "GET /api/v1/billing/claims/:id/state-history": {
    summary: "Per-claim transition timeline (cursor-paginated, §4.1 #11)",
    response: M23ClaimStateHistoryResponse,
  },
  "GET /api/v1/billing/claims/:id/submissions": {
    summary: "All dispatch attempts for a claim (§4.1 #12)",
    response: M23ClaimSubmissionsResponse,
  },
  "GET /api/v1/billing/eligibility": {
    summary: "Per-patient eligibility-check history (§4.1 #23)",
    query: BillingPatientQuerySchema,
    response: M23EligibilityListResponse,
  },
  "GET /api/v1/billing/eligibility/hospice-periods": {
    summary:
      "The beneficiary's cross-hospice hospice election / benefit-period history from the latest resolved HETS 271, with the computed next benefit period and, given an electionDate, the two-tier RHC day-count carry-over (readmission screen)",
    query: M23HospicePeriodsQuerySchema,
    response: M23HospicePeriodsResponseSchema,
  },
  "GET /api/v1/billing/eligibility/latest": {
    summary: "The latest eligibility check for a patient (auto-refresh-on-stale read, §4.1)",
    query: BillingPatientQuerySchema,
    response: M23EligibilityLatestResponse,
  },
  "POST /api/v1/billing/mac-credentials/:providerEntityId/test": {
    summary:
      "Check that the MAC portal for this credential's jurisdiction answers (a portal health probe) and, when it does, record the time as lastSandboxTestAt. It does not validate the credential: the secret, client id and submitter id are not sent, and the first real submission is the first time they are used. billing.mac_credential.admin + the provider-entity scope + a fresh step-up; Idempotency-Key required; 503 when no MAC gateway is configured (§4.1 #36)",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M23MacCredentialTestResponse,
  },
  "POST /api/v1/billing/mac-credentials": {
    summary:
      "Upsert a MAC credential: create (201) or version-checked change (200, If-Match). clientSecret is write-only and encrypted at the boundary, never returned; billing.mac_credential.admin + the provider-entity scope + a fresh step-up; Idempotency-Key required; an AI actor is refused (§4.1 #35)",
    body: UpsertMacCredentialBodySchema,
    headers: M23_MAC_CREDENTIAL_WRITE_HEADERS,
    status: 201,
    additionalSuccessStatuses: [200],
    response: M23MacCredentialView,
  },
  "GET /api/v1/billing/validation-overrides": {
    summary:
      "Org-wide validation-override audit view for a ProviderEntity, newest first, cursor-paginated (§4.1 #17)",
    query: ValidationOverrideListQuerySchema,
    response: M23ValidationOverrideAuditPage,
  },
  "POST /api/v1/admin/billing/platform-rules": {
    summary:
      "Register a platform validation rule — 409 if the key exists, 501 (platform rules are code-defined); platform-admin + step-up (§4.1 #41)",
    body: RegisterPlatformRuleBodySchema,
  },
  "GET /api/v1/admin/billing/dde-provider": {
    summary:
      "Read-only platform status of the DDE access provider binding (manual = none bound, every send answers DDE_NOT_WIRED); platform-admin; no credentials (ADR-0103 D2)",
    response: Type.Object({
      provider: Type.Union([
        Type.Literal("manual"),
        Type.Literal("in_memory"),
        Type.Literal("episode_alert"),
      ]),
      wired: Type.Boolean(),
    }),
  },
  "GET /api/v1/admin/billing/npi-verifications": {
    summary:
      "List every tenant's provider entities with the platform verification state of their current NPI (the Claim.MD sweep routes enrollment reports only to a verified one); platform-admin + platform-ops role (ADR-0053 amendment)",
    response: NpiVerificationListSchema,
  },
  "POST /api/v1/admin/billing/npi-verifications/:providerEntityId/verify": {
    summary:
      "Record that platform staff verified the provider entity owns its current NPI — 409 NPI_CHANGED when it is no longer the NPI checked, ALREADY_VERIFIED when live; platform-admin + step-up (ADR-0053 amendment)",
    body: VerifyNpiBodySchema,
    response: NpiVerificationViewSchema,
  },
  "POST /api/v1/admin/billing/npi-verifications/:providerEntityId/revoke": {
    summary:
      "Revoke the live NPI verification (enrollment reports for it become unroutable) — 409 NOT_VERIFIED when none; platform-admin + step-up (ADR-0053 amendment)",
    response: NpiVerificationViewSchema,
  },
  "POST /api/v1/admin/billing/wage-indexes/load": {
    summary:
      "Load the annual CMS hospice wage index into the platform table — all-or-nothing; platform-admin + step-up (§4.1 #42)",
    body: LoadWageIndexesBodySchema,
    response: LoadWageIndexesResultSchema,
  },
  "POST /api/v1/webhooks/object-store/access-log": {
    summary:
      "Object-store audit receiver: records successful GetObject calls on tenant buckets as signed_url_consumed (bearer-token authenticated; M22 §4.8)",
    body: Type.Union([
      Type.Record(Type.String(), Type.Unknown()),
      Type.Array(Type.Record(Type.String(), Type.Unknown())),
    ]),
    response: Type.Object({
      received: Type.Integer(),
      recorded: Type.Integer(),
      unattributed: Type.Integer(),
      duplicates: Type.Integer(),
    }),
  },
  "GET /api/v1/billing/mac-credentials": {
    summary:
      "List per-ProviderEntity MAC credentials - secrets masked, cursor-paginated (§4.1 #34)",
    query: MacCredentialListQuerySchema,
    response: M23MacCredentialListResponse,
  },
  "GET /api/v1/billing/mac-credentials/:providerEntityId": {
    summary: "The MAC credential for one ProviderEntity, or null (§4.1)",
    response: M23MacCredentialByProviderResponse,
  },
  "GET /api/v1/billing/edi-profiles/:providerEntityId": {
    summary: "Every route's EDI submitter/receiver profile for one ProviderEntity (migration 1268)",
    response: EdiProfileListResponseSchema,
  },
  "GET /api/v1/billing/metrics": {
    summary:
      "Per-window claim metric buckets (the M33 reporting consumer; org-wide or per-PE, §4.1 #38)",
    query: BillingMetricsQuerySchema,
    response: M23MetricsResponse,
  },
  "GET /api/v1/billing/rule-configs": {
    summary:
      "List validation-rule overlay rows - platform snapshot + tenant overlays (cursor-paginated, §4.1 #18)",
    query: RuleConfigListQuerySchema,
    response: M23RuleConfigListResponse,
  },
  "GET /api/v1/billing/rule-configs/:id": {
    summary: "Read a single validation-rule overlay row (§4.1)",
    response: M23RuleConfigView,
  },
  "GET /api/v1/billing/sequestration-policies": {
    summary:
      "Per-ProviderEntity sequestration-percentage timeline - effective-dated rows (D11, §4.1 #32)",
    query: SequestrationPolicyListQuerySchema,
    response: SequestrationPolicyListResponseSchema,
  },
  "GET /api/v1/billing/sequestration-policies/active": {
    summary: "The current open-ended sequestration policy for a ProviderEntity (or null, §4.1)",
    query: SequestrationPolicyGetQuerySchema,
    response: SequestrationPolicyNullableResponseSchema,
  },
  "GET /api/v1/billing/sequestration-policies/effective": {
    summary:
      "The live sequestration policy claim assembly would apply on a service date, or null (F-212)",
    query: SequestrationPolicyEffectiveQuerySchema,
    response: SequestrationPolicyNullableResponseSchema,
  },
  "GET /api/v1/billing/sequestration-policies/:id": {
    summary: "Read one sequestration policy row (F-212)",
    query: SequestrationPolicyGetQuerySchema,
    response: SequestrationPolicyViewSchema,
  },
  // ── F-210: the tenant-entered hospice per-diem rate table (rate-table.routes.ts) ──
  "GET /api/v1/billing/rate-tables": {
    summary:
      "List a ProviderEntity's hospice rate-table versions, newest window first (F-210; includeSuperseded=true adds history)",
    query: RateTableListQuerySchema,
    response: RateTableListResponseSchema,
  },
  "GET /api/v1/billing/rate-tables/effective": {
    summary:
      "The live hospice rate table claim assembly would price a service date from, or null (F-210)",
    query: RateTableEffectiveQuerySchema,
    response: RateTableEffectiveResponseSchema,
  },
  "GET /api/v1/billing/rate-tables/national-reference": {
    summary:
      "The CMS national hospice per-diem base rates for a fiscal year, HQRP-compliant and non-compliant, with sources (reference only; pricing reads the tenant-entered table)",
    query: RateTableNationalReferenceQuerySchema,
    response: RateTableNationalReferenceResponseSchema,
  },
  "GET /api/v1/billing/rate-tables/:id": {
    summary: "Read one hospice rate-table version (F-210)",
    query: RateTableGetQuerySchema,
    response: RateTableViewSchema,
  },
  "POST /api/v1/billing/rate-tables": {
    summary:
      "Enter a hospice rate-table version - whole-cent PRE-wage-index per-diems for a fiscal year; non-overlapping (F-210)",
    body: CreateRateTableBodySchema,
    response: RateTableViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/billing/rate-tables/:id/supersede": {
    summary:
      "Supersede a live rate-table version with a corrected one; the old version is kept as history (F-210)",
    body: SupersedeRateTableBodySchema,
    response: RateTableViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  // ── Migration 1056: the tenant-entered hospice visit-charge schedule (visit-charge.routes.ts) ──
  "GET /api/v1/billing/visit-charge-schedules": {
    summary:
      "List a ProviderEntity's hospice visit-charge schedule versions, newest window first (includeSuperseded=true adds history)",
    query: VisitChargeListQuerySchema,
    response: VisitChargeListResponseSchema,
  },
  "GET /api/v1/billing/visit-charge-schedules/effective": {
    summary: "The live visit-charge schedule claim assembly would bill a visit date from, or null",
    query: VisitChargeEffectiveQuerySchema,
    response: VisitChargeEffectiveResponseSchema,
  },
  "GET /api/v1/billing/visit-charge-schedules/:id": {
    summary: "Read one hospice visit-charge schedule version",
    query: VisitChargeGetQuerySchema,
    response: VisitChargeViewSchema,
  },
  "POST /api/v1/billing/visit-charge-schedules": {
    summary:
      "Enter a hospice visit-charge schedule version - whole-cent charges per 15-minute unit per discipline; non-overlapping",
    body: CreateVisitChargeBodySchema,
    response: VisitChargeViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/billing/visit-charge-schedules/:id/supersede": {
    summary:
      "Supersede a live visit-charge schedule version with a corrected one; the old version is kept as history",
    body: SupersedeVisitChargeBodySchema,
    response: VisitChargeViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  // ── F-211: the tenant-entered CMS hospice wage index (wage-index.routes.ts) ──
  "GET /api/v1/billing/wage-indexes": {
    summary:
      "List the tenant-entered hospice wage indexes, newest fiscal year first (F-211; includeSuperseded=true adds history)",
    query: WageIndexListQuerySchema,
    response: WageIndexListResponseSchema,
  },
  "GET /api/v1/billing/wage-indexes/effective": {
    summary: "The live tenant-entered wage index for a CCN + fiscal year, or null (F-211)",
    query: WageIndexEffectiveQuerySchema,
    response: WageIndexEffectiveResponseSchema,
  },
  "GET /api/v1/billing/wage-indexes/:id": {
    summary: "Read one tenant-entered wage-index version (F-211)",
    response: WageIndexViewSchema,
  },
  "POST /api/v1/billing/wage-indexes": {
    summary:
      "Enter the CMS hospice wage index for a CCN + fiscal year - one live value per pair; org-scoped, never shared (F-211)",
    body: CreateWageIndexBodySchema,
    response: WageIndexViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/billing/wage-indexes/:id/supersede": {
    summary:
      "Supersede a live wage index with a corrected value for the same CCN + fiscal year; the old value is kept as history (F-211)",
    body: SupersedeWageIndexBodySchema,
    response: WageIndexViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "GET /api/v1/claims/:id/validation-runs": {
    summary: "List a claim's validation runs, most recent first (§4.1 #14)",
    response: M23ClaimValidationRunsResponse,
  },
  "GET /api/v1/claims/:id/validation-runs/:runId": {
    summary: "Single validation run - per-rule results + override status (§4.1 #15)",
    response: M23ValidationRunDetailView,
  },
  "GET /api/v1/noe-records": {
    summary: "List NOE records - timely-filing worklist, cursor-paginated (§4.1 #24)",
    query: NoeListQuerySchema,
    response: M23NoeListResponse,
  },
  "GET /api/v1/noe-records/:id": {
    summary: "NOE detail (§4.1 #25)",
    response: M23NoeView,
  },
  "GET /api/v1/noe-records/:id/exception-reviews": {
    summary:
      "List protected NOE exception-review records; these are operator-attested external workflows, not MAC decisions",
    query: M23NoeExceptionListQuerySchema,
    response: M23NoeExceptionReviewListResponseSchema,
  },
  "GET /api/v1/noe-records/:id/exception-reviews/:reviewId/history": {
    summary: "Read append-only NOE exception-review events and safe evidence references",
    response: M23NoeExceptionReviewHistoryResponseSchema,
  },
  "POST /api/v1/noe-records/:id/exception-reviews": {
    summary:
      "Start an operator-managed NOE exception review with protected M22 evidence; does not request or approve an exception",
    body: M23CreateNoeExceptionReviewSchema,
    response: M23NoeExceptionReviewViewSchema,
    status: 201,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/noe-records/:id/exception-reviews/:reviewId/evidence": {
    summary: "Attach additional authorized M22 evidence to an open NOE exception review",
    body: M23AddNoeExceptionEvidenceSchema,
    response: M23NoeExceptionReviewViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/noe-records/:id/exception-reviews/:reviewId/record-request": {
    summary:
      "Record an externally made exception request with step-up and supporting M22 evidence; WardenX does not transmit it",
    body: M23RecordNoeExceptionRequestSchema,
    response: M23NoeExceptionReviewViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/noe-records/:id/exception-reviews/:reviewId/record-decision": {
    summary:
      "Record an externally received decision with step-up and supporting M22 evidence; this is operator attestation, not verified MAC acceptance",
    body: M23RecordNoeExceptionDecisionSchema,
    response: M23NoeExceptionReviewViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "GET /api/v1/notr-records": {
    summary: "List NOTR records - timely-filing worklist, cursor-paginated (§4.1 #28)",
    query: NotrListQuerySchema,
    response: M23NotrListResponse,
  },
  "GET /api/v1/notr-records/:id": {
    summary: "NOTR detail (§4.1 #29)",
    response: M23NotrView,
  },
  "POST /api/v1/noe-records/:id/correct": {
    summary:
      "File a corrected NOE for a rejected one — a new DRAFT copying it, linked by correctsNoticeId (201; 200 replays the correction in progress)",
    body: CorrectNoticeBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: Type.Object({ created: Type.Boolean(), notice: M23NoeView }),
    status: 201,
  },
  "POST /api/v1/notr-records/:id/correct": {
    summary:
      "File a corrected NOTR for a rejected one — a new DRAFT copying it, linked by correctsNoticeId (201; 200 replays the correction in progress)",
    body: CorrectNoticeBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: Type.Object({ created: Type.Boolean(), notice: M23NotrView }),
    status: 201,
  },
  "POST /api/v1/noe-records/:id/record-external-filing": {
    summary:
      "Record the date an organization that bills outside ChartWarden filed the NOE itself (step-up; 200, idempotent for the same date, 409 for another). Nothing is transmitted; the notice leaves the deadline tracker",
    body: RecordExternalFilingBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M23NoeView,
  },
  "POST /api/v1/notr-records/:id/record-external-filing": {
    summary:
      "Record the date an organization that bills outside ChartWarden filed the NOTR itself (step-up; 200, idempotent for the same date, 409 for another). Nothing is transmitted; the notice leaves the deadline tracker",
    body: RecordExternalFilingBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M23NotrView,
  },
});

// ── WX-PR-015 body/response gap-fill — 28-fhir ─────────────────────────────────────────
// M28 FHIR Gateway — response-contract backfill (WX-PR-015). Reuses the existing M28 import block's
// bindings (M28ClientListQuery, M28BulkExportListQuery, M28InboundListQuery, M28ResourceSearchQuery) —
// only NEW symbols are imported here.
import {
  FhirClientStatusSchema as M28FhirClientStatusSchema,
  FhirClientTierSchema as M28FhirClientTierSchema,
  FhirClientTypeSchema as M28FhirClientTypeSchema,
  FhirInboundOwnerModuleSchema as M28FhirInboundOwnerModuleSchema,
  FhirInboundStatusSchema as M28FhirInboundStatusSchema,
  InboundResourceBody as M28InboundResourceBody,
} from "../../apps/backend/src/modules/28-fhir/routes/m28-typebox";

// ── newly authored response schemas (mirror store.ts DTOs / route handler return shapes) ──────────────

const M28FhirClientSummarySchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  name: Type.String(),
  type: M28FhirClientTypeSchema,
  tier: M28FhirClientTierSchema,
  status: M28FhirClientStatusSchema,
  baaContractReference: Type.String(),
  approvedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  createdAt: Type.String({ format: "date-time" }),
});

const M28ClientListResponse = Type.Object({
  clients: Type.Array(
    Type.Composite([
      M28FhirClientSummarySchema,
      Type.Object({
        // GAP-083 — server-derived via the M40 BaaStatusProvider seam; `unknown` = seam error/unbound.
        baaStatus: Type.Union([
          Type.Literal("in_force"),
          Type.Literal("not_in_force"),
          Type.Literal("unknown"),
        ]),
      }),
    ]),
  ),
});

const M28FhirSessionSummarySchema = Type.Object({
  jti: Type.String({ format: "uuid" }),
  clientId: Type.String({ format: "uuid" }),
  scopesGranted: Type.Array(Type.String()),
  issuedAt: Type.String({ format: "date-time" }),
  expiresAt: Type.String({ format: "date-time" }),
  revokedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
});

const M28ClientSessionsResponse = Type.Object({
  sessions: Type.Array(M28FhirSessionSummarySchema),
});

const M28FhirBulkExportJobViewSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  clientId: Type.String({ format: "uuid" }),
  requestKind: Type.Union([Type.Literal("system"), Type.Literal("group"), Type.Literal("patient")]),
  resourceTypes: Type.Array(Type.String()),
  status: Type.String(),
  initiatedByMembershipId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
  createdAt: Type.String({ format: "date-time" }),
  completedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  expiresAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
});

const M28BulkExportListResponse = Type.Object({
  jobs: Type.Array(M28FhirBulkExportJobViewSchema),
});

const M28FhirInboundProposalViewSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  resourceType: Type.String(),
  sourceClientId: Type.String({ format: "uuid" }),
  sourceFhirId: Type.Union([Type.String(), Type.Null()]),
  ownerModule: M28FhirInboundOwnerModuleSchema,
  proposalStatus: M28FhirInboundStatusSchema,
  payloadSha256: Type.String(),
  proposedAt: Type.String({ format: "date-time" }),
  decidedByMembershipId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
  decidedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  decisionRationale: Type.Union([Type.String(), Type.Null()]),
  acceptedAggregateId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
});

const M28InboundProposalsResponse = Type.Object({
  proposals: Type.Array(M28FhirInboundProposalViewSchema),
});

const M28FhirTenantConfigViewSchema = Type.Object({
  organizationId: Type.String({ format: "uuid" }),
  tenantFhirHost: Type.String(),
  identifierUriBase: Type.String(),
  inboundReviewSlaHours: Type.Integer(),
  exportDedupWindowMinutes: Type.Integer(),
  cursorKeyFingerprint: Type.String(),
});

const M28ConfigResponse = Type.Object({
  config: Type.Union([M28FhirTenantConfigViewSchema, Type.Null()]),
});

// ── FHIR-spec surface response shapes (Phase-1: read-only US Core R4; operation-outcome.ts DTO) ────────

const M28FhirOperationOutcomeResponse = Type.Object({
  resourceType: Type.Literal("OperationOutcome"),
  issue: Type.Array(
    Type.Object({
      severity: Type.Union([
        Type.Literal("fatal"),
        Type.Literal("error"),
        Type.Literal("warning"),
        Type.Literal("information"),
      ]),
      code: Type.Union([
        Type.Literal("not-found"),
        Type.Literal("not-supported"),
        Type.Literal("forbidden"),
        Type.Literal("security"),
        Type.Literal("invalid"),
        Type.Literal("processing"),
        Type.Literal("throttled"),
        Type.Literal("login"),
        Type.Literal("unknown"),
      ]),
      diagnostics: Type.String(),
      details: Type.Optional(
        Type.Object({
          coding: Type.Array(Type.Object({ system: Type.String(), code: Type.String() })),
        }),
      ),
    }),
  ),
});

const M28SmartConfigurationResponse = Type.Object({
  token_endpoint: Type.String(),
  token_endpoint_auth_methods_supported: Type.Array(Type.String()),
  token_endpoint_auth_signing_alg_values_supported: Type.Array(Type.String()),
  grant_types_supported: Type.Array(Type.String()),
  scopes_supported: Type.Array(Type.String()),
  capabilities: Type.Array(Type.String()),
});

const M28CapabilityStatementResponse = Type.Object({
  resourceType: Type.Literal("CapabilityStatement"),
  status: Type.Literal("active"),
  date: Type.String(),
  kind: Type.Literal("instance"),
  fhirVersion: Type.String(),
  format: Type.Array(Type.String()),
  implementation: Type.Object({ description: Type.String(), url: Type.String() }),
  rest: Type.Array(
    Type.Object({
      mode: Type.Literal("server"),
      resource: Type.Array(
        Type.Object({
          type: Type.String(),
          interaction: Type.Array(Type.Object({ code: Type.String() })),
          searchParam: Type.Optional(
            Type.Array(Type.Object({ name: Type.String(), type: Type.String() })),
          ),
        }),
      ),
      operation: Type.Array(Type.Object({ name: Type.String(), definition: Type.String() })),
    }),
  ),
});

const M28SearchsetBundleResponse = Type.Object({
  resourceType: Type.Literal("Bundle"),
  type: Type.Literal("searchset"),
  total: Type.Integer(),
  entry: Type.Array(Type.Unknown()),
  link: Type.Optional(Type.Array(Type.Unknown())),
});

const M28ExportPollStatusResponse = Type.Union([
  Type.Object({
    transactionTime: Type.Union([Type.String(), Type.Null()]),
    request: Type.String(),
    requiresAccessToken: Type.Boolean(),
    output: Type.Array(Type.Unknown()),
  }),
  Type.Object({ status: Type.String() }),
]);

const M28ValueSetExpandResponse = Type.Object({
  resourceType: Type.Literal("ValueSet"),
  status: Type.Literal("active"),
  expansion: Type.Object({ total: Type.Integer(), contains: Type.Array(Type.Unknown()) }),
});

Object.assign(ROUTE_ENRICHMENTS, {
  "GET /fhir/r4/metadata": {
    summary:
      "The deterministic US Core R4 CapabilityStatement (R1). Anonymous per FHIR convention, rate-limited per-IP; the signed checksum is the survey-defense artifact (D11)",
    response: M28CapabilityStatementResponse,
  },
  "GET /fhir/.well-known/smart-configuration": {
    summary:
      "SMART Backend Services well-known config (R2). Anonymous; advertises the client-credentials + private_key_jwt token endpoint and the system/*.read scope model",
    response: M28SmartConfigurationResponse,
  },
  "GET /fhir/r4/:resourceType/:id": {
    summary:
      "Single-resource read (R4). Bearer scope `system/{ResourceType}.read` required; the disclosure is D15-audited. Phase 1 returns a well-formed not-found OperationOutcome — the projection reader seams are fail-closed deny-stubs this wave",
    response: M28FhirOperationOutcomeResponse,
  },
  "GET /fhir/r4/:resourceType": {
    summary:
      "Type-level search (R5). `patient` is the W-FHIR-14 US Core parameter. Returns a well-formed empty searchset Bundle in Phase 1; the scope check + disclosure audit are real",
    query: M28ResourceSearchQuery,
    response: M28SearchsetBundleResponse,
  },
  "GET /fhir/r4/Patient/:id/$everything": {
    summary:
      "Patient $everything (R6, D5). Requires read scope for every linked resource type; D15-audited. Returns a well-formed empty Bundle in Phase 1",
    response: M28SearchsetBundleResponse,
  },
  "GET /fhir/r4/$export-poll-status/:jobId": {
    summary:
      "Poll a bulk-export job (R10). 202 In-Progress | 200 Completed (with the output manifest) | 410 Expired once the 24h NDJSON TTL has passed",
    response: M28ExportPollStatusResponse,
  },
  "GET /fhir/r4/CodeSystem/:system": {
    summary:
      "CodeSystem read (R12). Requires `system/CodeSystem.read`. Not served in Phase 1 (a warning OperationOutcome), which the terminology seam fills when M38 binds live",
    response: M28FhirOperationOutcomeResponse,
  },
  "POST /fhir/r4/:resourceType": {
    summary:
      "Inbound staging (R16, D8). Requires `system/{ResourceType}.write`. M28 NEVER writes a native record — it stages the resource as a PROPOSAL the owner module (m5/m12) reviews; an unsupported resource type is a 501",
    body: M28InboundResourceBody,
  },
  "GET /fhir/r4/ValueSet/:vs": {
    summary: "ValueSet read (R14). Requires `system/ValueSet.read`; not served in Phase 1",
    response: M28FhirOperationOutcomeResponse,
  },
  "GET /fhir/r4/ValueSet/:vs/$expand": {
    summary:
      "ValueSet $expand (R15). Requires `system/ValueSet.read`; returns a well-formed empty expansion in Phase 1",
    response: M28ValueSetExpandResponse,
  },
  "GET /fhir/r5/*": {
    summary:
      "FHIR R5 is not supported (R17, D1/D7) — 415 Unsupported Media Type + OperationOutcome",
    response: M28FhirOperationOutcomeResponse,
  },
  "GET /fhir/r6/*": {
    summary:
      "FHIR R6 is not supported (R18, D1/D7) — 415 Unsupported Media Type + OperationOutcome",
    response: M28FhirOperationOutcomeResponse,
  },
  "GET /api/v1/fhir/clients": {
    summary: "List the org's registered FHIR clients (R23)",
    query: M28ClientListQuery,
    response: M28ClientListResponse,
  },
  "GET /api/v1/fhir/clients/:id/sessions": {
    summary: "List a client's active bearer sessions (R29)",
    response: M28ClientSessionsResponse,
  },
  "GET /api/v1/fhir/bulk-export-jobs": {
    summary: "List the org's bulk-export jobs (R31)",
    query: M28BulkExportListQuery,
    response: M28BulkExportListResponse,
  },
  "GET /api/v1/fhir/inbound-proposals": {
    summary: "The operator review queue of staged inbound proposals (R34)",
    query: M28InboundListQuery,
    response: M28InboundProposalsResponse,
  },
  "GET /api/v1/fhir/config": {
    summary: "Read the tenant's FHIR config (R37)",
    response: M28ConfigResponse,
  },
});

// ── WX-PR-015 body/response gap-fill — 29-external-interfaces ─────────────────────────────────────────
// ── M29 External Interfaces — response DTOs (WX-PR-015) ─────────────────────────────────────────────────
// Mirrors the route-facing DTOs `apps/backend/src/modules/29-external-interfaces/routes/store.ts` declares
// (FeedSummary/FeedDetail/CredentialSummary/FeedHealthView/ProposalSummary/ProposalDetail/
// InboundMessageView/OutboundMessageView/NppesProviderView/SyncRunView/FeedHealthAggregate/
// ListenerStatusView/LabObservationSummary/LabObservationDetail/UnmatchedLabView/Page<T>) field-for-field —
// the SAME vocabulary unions the request-side `m29-typebox.ts` schemas already publish, so list/detail
// responses cannot drift from what the handlers actually return.
import {
  AbnormalFlagSchema as M29AbnormalFlagSchema,
  CredentialKindSchema as M29CredentialKindSchema,
  FeedKindSchema as M29FeedKindSchema,
  FeedProtocolSchema as M29FeedProtocolSchema,
  FeedStatusSchema as M29FeedStatusSchema,
  OutboundStatusSchema as M29OutboundStatusSchema,
  ParseStatusSchema as M29ParseStatusSchema,
  ProposalOwnerModuleSchema as M29ProposalOwnerModuleSchema,
  ProposalStatusSchema as M29ProposalStatusSchema,
} from "../../apps/backend/src/modules/29-external-interfaces/routes/m29-typebox";

const M29PageOf = <T extends TSchema>(item: T) =>
  Type.Object({
    items: Type.Array(item),
    nextCursor: Type.Optional(Type.String()),
  });

const M29FeedSummarySchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  kind: M29FeedKindSchema,
  displayName: Type.String(),
  status: M29FeedStatusSchema,
  protocol: M29FeedProtocolSchema,
  host: Type.Union([Type.String(), Type.Null()]),
  port: Type.Integer(),
  baaContractRef: Type.Union([Type.String(), Type.Null()]),
  baaExpiresOn: Type.Union([Type.String(), Type.Null()]),
  activeFrom: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});

const M29FeedDetailSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  kind: M29FeedKindSchema,
  displayName: Type.String(),
  status: M29FeedStatusSchema,
  protocol: M29FeedProtocolSchema,
  host: Type.Union([Type.String(), Type.Null()]),
  port: Type.Integer(),
  baaContractRef: Type.Union([Type.String(), Type.Null()]),
  baaExpiresOn: Type.Union([Type.String(), Type.Null()]),
  activeFrom: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  channelCertPin: Type.Union([Type.String(), Type.Null()]),
  sendingFacilityAllowlist: Type.Array(Type.String()),
  rateLimitMsgPerSec: Type.Integer(),
  labDestinationFacilityId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
  mshSendingApplication: Type.Union([Type.String(), Type.Null()]),
  mshSendingFacility: Type.Union([Type.String(), Type.Null()]),
  mshReceivingApplication: Type.Union([Type.String(), Type.Null()]),
  mshReceivingFacility: Type.Union([Type.String(), Type.Null()]),
  receiverDedupesControlId: Type.Boolean(),
  inFlightLeaseSeconds: Type.Union([Type.Integer(), Type.Null()]),
  proposedByMembershipId: Type.String(),
  approvedByOpId: Type.Union([Type.String(), Type.Null()]),
  approvedByComplId: Type.Union([Type.String(), Type.Null()]),
  approvedAt: Type.Union([Type.String(), Type.Null()]),
  revokedAt: Type.Union([Type.String(), Type.Null()]),
});

const M29FeedListResponse = M29PageOf(M29FeedSummarySchema);
const M29FeedDetailResponse = Type.Object({ feed: M29FeedDetailSchema });

const M29CredentialSummarySchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  feedId: Type.String({ format: "uuid" }),
  kind: M29CredentialKindSchema,
  fingerprint: Type.String(),
  status: Type.Union([Type.Literal("active"), Type.Literal("retired")]),
  rotatedAt: Type.String(),
  createdAt: Type.String(),
});
const M29CredentialListResponse = Type.Object({
  credentials: Type.Array(M29CredentialSummarySchema),
});

const M29FeedHealthViewSchema = Type.Object({
  feedId: Type.String({ format: "uuid" }),
  hourBucket: Type.String(),
  listenerUpSeconds: Type.Integer(),
  listenerDownSeconds: Type.Integer(),
  inboundMessageCount: Type.Integer(),
  outboundMessageCount: Type.Integer(),
  ackAaCount: Type.Integer(),
  ackAeCount: Type.Integer(),
  ackArCount: Type.Integer(),
  ackTimeoutCount: Type.Integer(),
  parseErrorCount: Type.Integer(),
  senderRejectedCount: Type.Integer(),
  lastMessageAt: Type.Union([Type.String(), Type.Null()]),
});
const M29FeedHealthResponse = Type.Object({
  health: Type.Union([M29FeedHealthViewSchema, Type.Null()]),
});

const M29FeedHealthAggregateSchema = Type.Object({
  feedCount: Type.Integer(),
  activeFeedCount: Type.Integer(),
  listenersUp: Type.Integer(),
  listenersDown: Type.Integer(),
  inboundMessageCount: Type.Integer(),
  outboundMessageCount: Type.Integer(),
  parseErrorCount: Type.Integer(),
});
const M29HealthAggregateResponse = Type.Object({ health: M29FeedHealthAggregateSchema });

const M29ListenerStatusViewSchema = Type.Object({
  feedId: Type.String({ format: "uuid" }),
  displayName: Type.String(),
  status: M29FeedStatusSchema,
  listenerUp: Type.Boolean(),
  lastMessageAt: Type.Union([Type.String(), Type.Null()]),
});
const M29ListenerStatusResponse = Type.Object({
  listeners: Type.Array(M29ListenerStatusViewSchema),
});

const M29ProposalSummarySchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  sourceMessageId: Type.String({ format: "uuid" }),
  resourceKind: Type.String(),
  matchOutcome: Type.String(),
  matchedPatientId: Type.Union([Type.String(), Type.Null()]),
  ownerModule: M29ProposalOwnerModuleSchema,
  proposalStatus: M29ProposalStatusSchema,
  proposedAt: Type.String(),
  expiresAt: Type.String(),
});
const M29ProposalDetailSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  sourceMessageId: Type.String({ format: "uuid" }),
  resourceKind: Type.String(),
  matchOutcome: Type.String(),
  matchedPatientId: Type.Union([Type.String(), Type.Null()]),
  ownerModule: M29ProposalOwnerModuleSchema,
  proposalStatus: M29ProposalStatusSchema,
  proposedAt: Type.String(),
  expiresAt: Type.String(),
  matchConfidence: Type.Union([Type.Number(), Type.Null()]),
  matchCandidateIds: Type.Array(Type.String()),
  decidedByMembershipId: Type.Union([Type.String(), Type.Null()]),
  decidedAt: Type.Union([Type.String(), Type.Null()]),
  decisionRationale: Type.Union([Type.String(), Type.Null()]),
  acceptedAggregateId: Type.Union([Type.String(), Type.Null()]),
});
const M29ProposalListResponse = M29PageOf(M29ProposalSummarySchema);
const M29ProposalDetailResponse = Type.Object({ proposal: M29ProposalDetailSchema });

const M29InboundMessageViewSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  feedId: Type.String({ format: "uuid" }),
  messageType: Type.String(),
  messageControlId: Type.String(),
  payloadSha256: Type.String(),
  parseStatus: M29ParseStatusSchema,
  sendingFacilityRawId: Type.String(),
  matchedPatientId: Type.Union([Type.String(), Type.Null()]),
  receivedAt: Type.String(),
});
const M29InboundMessageListResponse = M29PageOf(M29InboundMessageViewSchema);
const M29InboundMessageResponse = Type.Object({ message: M29InboundMessageViewSchema });

const M29OutboundMessageViewSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  feedId: Type.String({ format: "uuid" }),
  messageType: Type.String(),
  messageControlId: Type.String(),
  payloadSha256: Type.String(),
  status: M29OutboundStatusSchema,
  sourceAggregateId: Type.String({ format: "uuid" }),
  ackStatus: Type.Union([Type.String(), Type.Null()]),
  retryCount: Type.Integer(),
  queuedAt: Type.String(),
  transmittedAt: Type.Union([Type.String(), Type.Null()]),
});
const M29OutboundMessageListResponse = M29PageOf(M29OutboundMessageViewSchema);
const M29OutboundMessageResponse = Type.Object({ message: M29OutboundMessageViewSchema });

const M29NppesProviderViewSchema = Type.Object({
  npi: Type.String(),
  enumerationType: Type.String(),
  status: Type.String(),
  basic: Type.Unknown(),
  addresses: Type.Unknown(),
  taxonomies: Type.Unknown(),
  deactivationDate: Type.Union([Type.String(), Type.Null()]),
  lastUpdatedInNppes: Type.Union([Type.String(), Type.Null()]),
  fetchedAt: Type.String(),
});
const M29NppesProviderResponse = Type.Object({ provider: M29NppesProviderViewSchema });

const M29SyncRunViewSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  kind: Type.String(),
  triggeredBy: Type.String(),
  status: Type.String(),
  startedAt: Type.String(),
  completedAt: Type.Union([Type.String(), Type.Null()]),
  providersFetchedCount: Type.Integer(),
  providersUpdatedCount: Type.Integer(),
  providersDeactivatedCount: Type.Integer(),
  errorsCount: Type.Integer(),
});
const M29SyncRunListResponse = M29PageOf(M29SyncRunViewSchema);

const M29LabAbnormalSummarySchema = Type.Union([
  Type.Literal("any_critical"),
  Type.Literal("any_abnormal"),
  Type.Literal("all_normal"),
  Type.Literal("no_flags"),
]);

const M29LabObservationSummarySchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  patientId: Type.String({ format: "uuid" }),
  orderId: Type.Union([Type.String(), Type.Null()]),
  loincCode: Type.String(),
  loincDisplayText: Type.String(),
  observationDate: Type.String(),
  resultStatus: Type.String(),
  abnormalSummary: M29LabAbnormalSummarySchema,
  attachedDocumentId: Type.Union([Type.String(), Type.Null()]),
  receivedAt: Type.String(),
});
const M29LabObservationValueViewSchema = Type.Object({
  obxSetId: Type.Integer(),
  loincCode: Type.String(),
  loincDisplayText: Type.String(),
  valueType: Type.String(),
  numericValue: Type.Union([Type.Number(), Type.Null()]),
  stringValue: Type.Union([Type.String(), Type.Null()]),
  units: Type.Union([Type.String(), Type.Null()]),
  referenceRange: Type.Union([Type.String(), Type.Null()]),
  abnormalFlag: Type.Union([M29AbnormalFlagSchema, Type.Null()]),
});
const M29LabObservationDetailSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  patientId: Type.String({ format: "uuid" }),
  orderId: Type.Union([Type.String(), Type.Null()]),
  loincCode: Type.String(),
  loincDisplayText: Type.String(),
  observationDate: Type.String(),
  resultStatus: Type.String(),
  abnormalSummary: M29LabAbnormalSummarySchema,
  attachedDocumentId: Type.Union([Type.String(), Type.Null()]),
  receivedAt: Type.String(),
  values: Type.Array(M29LabObservationValueViewSchema),
});
const M29ObservationListResponse = M29PageOf(M29LabObservationSummarySchema);
const M29ObservationDetailResponse = Type.Object({ observation: M29LabObservationDetailSchema });

const M29UnmatchedLabViewSchema = Type.Object({
  id: Type.String({ format: "uuid" }),
  observationId: Type.String({ format: "uuid" }),
  sourceMessageId: Type.String({ format: "uuid" }),
  obrPlacerOrderNumber: Type.Union([Type.String(), Type.Null()]),
  matchMethod: Type.String(),
  candidatePatientId: Type.Union([Type.String(), Type.Null()]),
  candidateMatchLevel: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});
const M29UnmatchedObservationListResponse = M29PageOf(M29UnmatchedLabViewSchema);

// NOTE on `POST /api/admin/external-interfaces/feeds/:feedId/activate`: the handler
// (`routes/feed.routes.ts`) never calls `parse()`/`parseQuery()` on `request.body` — the route reads only
// the `:feedId` param and the actor, so there is no request-body contract to publish (no `body` key below,
// per the "never invent a shape the handler doesn't validate" rule). It DOES have a real response gap
// (`{ feed: FeedDetail }`), which is what's filled in here. The other 17 keys below restate each route's
// pre-existing `summary`/`body`/`query` verbatim (a later `Object.assign` replaces the whole per-key value,
// not a deep merge) and add only the previously-missing `response`.
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/admin/external-interfaces/feeds": {
    summary: "List the org's HL7/NPPES feeds, filterable by kind/status (§4.1.1)",
    query: M29FeedListQuery,
    response: M29FeedListResponse,
  },
  "GET /api/admin/external-interfaces/feeds/:feedId": {
    summary: "Single feed detail incl. redacted credential metadata — NEVER ciphertext (§4.1.1)",
    response: M29FeedDetailResponse,
  },
  "POST /api/admin/external-interfaces/feeds/:feedId/activate": {
    summary:
      "Activate a feed: pending_approval → active. Requires a compliance co-approver DISTINCT from the operator (D18) AND the M40 BAA gate (`external_feed_baa_satisfied`, D16) (§4.1.1)",
    response: M29FeedDetailResponse,
  },
  "GET /api/admin/external-interfaces/feeds/:feedId/credentials": {
    summary: "List credential metadata (fingerprint + status only, NEVER ciphertext) (§4.1.1)",
    response: M29CredentialListResponse,
  },
  "GET /api/admin/external-interfaces/feeds/:feedId/health": {
    summary: "Current rolling per-hour health snapshot for a feed (§4.1.1)",
    response: M29FeedHealthResponse,
  },
  "GET /api/admin/external-interfaces/health/aggregate": {
    summary:
      "Tenant feed-health overview — listener up/down, message + parse-error counts (§4.1.5)",
    response: M29HealthAggregateResponse,
  },
  "GET /api/admin/external-interfaces/inbound-proposals": {
    summary:
      "List the propose-then-review ADT queue, filterable by status/owner_module/feed (§4.1.2)",
    query: M29ProposalListQuery,
    response: M29ProposalListResponse,
  },
  "GET /api/admin/external-interfaces/inbound-proposals/:proposalId": {
    summary: "Single ADT proposal detail (owner-module-scoped, D5) (§4.1.2)",
    response: M29ProposalDetailResponse,
  },
  "GET /api/admin/external-interfaces/messages/inbound": {
    summary: "Search inbound HL7 messages (metadata only, no plaintext) (§4.1.3)",
    query: M29InboundMessageListQuery,
    response: M29InboundMessageListResponse,
  },
  "GET /api/admin/external-interfaces/messages/inbound/:messageId": {
    summary:
      "Single inbound message — metadata only; plaintext is the dedicated decrypt route (§4.1.3)",
    response: M29InboundMessageResponse,
  },
  "GET /api/admin/external-interfaces/messages/outbound": {
    summary: "Search outbound HL7 messages, filterable by placer order / dispatch status (§4.1.3)",
    query: M29OutboundMessageListQuery,
    response: M29OutboundMessageListResponse,
  },
  "GET /api/admin/external-interfaces/messages/outbound/:messageId": {
    summary: "Single outbound message incl. the ACK/NACK chain (§4.1.3)",
    response: M29OutboundMessageResponse,
  },
  "GET /api/admin/external-interfaces/metrics/listener-status": {
    summary: "Per-feed listener socket status (up/down + last message time) (§4.1.5)",
    response: M29ListenerStatusResponse,
  },
  "GET /api/admin/external-interfaces/nppes/providers/:npi": {
    summary: "Read one cached platform-shared NPPES provider (public directory, no PHI) (§4.1.4)",
    response: M29NppesProviderResponse,
  },
  "GET /api/admin/external-interfaces/nppes/sync-runs": {
    summary: "List NPPES sync-run history (§4.1.4)",
    query: M29NppesSyncRunListQuery,
    response: M29SyncRunListResponse,
  },
  "GET /api/clinical/labs/observations": {
    summary: "List caseload lab observations, filterable by patient/loinc/abnormal-flag (§4.2)",
    query: M29ObservationListQuery,
    response: M29ObservationListResponse,
  },
  "GET /api/clinical/labs/observations/unmatched": {
    summary:
      "The unmatched-lab review queue (failed patient-match cascade, D6; review-unmatched role) (§4.2)",
    query: M29ObservationListQuery,
    response: M29UnmatchedObservationListResponse,
  },
  "GET /api/clinical/labs/observations/:observationId": {
    summary:
      "Single observation with its value rows (`lab_observation_patient_caseload_or_scope`, D20) (§4.2)",
    response: M29ObservationDetailResponse,
  },
});

// ── WX-PR-015 body/response gap-fill — 32-ai-platform ─────────────────────────────────────────
// M32 AI Platform — WX-PR-015 response contracts for the 17 GET routes whose OpenAPI entries (added
// earlier, see the "GET /api/v1/ai/capabilities" etc. block above) carry a summary/query but no
// `response`. Every shape below mirrors a real TS interface field-for-field: `AiCapabilityGovernanceRow`
// + `AiLifecycleEventRow` + `AiCalibrationRow` (governance/store.ts), `AiClinicianOptOutRow` /
// `AiTenantOptInRow` (governance/store.ts), `AiEvaluationRunRowProjection` / `AiHallucinationReportRowProjection`
// / `AiKillSwitchRowProjection` (safety/store.ts), `AiInvocationLedgerView` / `AiTokenLedgerEntryView` /
// `AiTokenForecastView` / `AiHealthView` (read-service.ts), `AiRoutingOverrideRowProjection`
// (invocation/store.ts) and the R29 hand-projected prompt-metadata literal in safety-ops.routes.ts.
// None of these row shapes has a TypeBox mirror anywhere in the module (M32-T07's m32-typebox.ts only
// ever needed request bodies/queries — §4.1's own routes prove it by hand-projecting every read), so
// they are authored fresh here rather than imported, per the enrichment-agent instructions. The
// STRING-LITERAL VOCAB is reused from `m32-typebox.ts` wherever it already exists there, and authored
// fresh only for the handful of unions that file never needed (hitl outcome, routing decision, eval
// decision, kill-switch actor kind, tenant opt-in status, capability consumer posture).
//
// Each entry below is merged onto its EXISTING `ROUTE_ENRICHMENTS[key]` (spread-preserved, not
// overwritten) because the M32-T07 batch already populated `summary`/`query` for every one of these
// fifteen GET routes earlier in this file — a bare `Object.assign` here would silently drop that work.
import {
  LifecycleApprovalKind as M32VocabApprovalKind,
  EvaluationRunStage as M32VocabEvalStage,
  EvaluationRunStatus as M32VocabEvalStatus,
  HallucinationKind as M32VocabHallucinationKind,
  HallucinationSeverity as M32VocabHallucinationSeverity,
  InvocationStatus as M32VocabInvocationStatus,
  KillSwitchReason as M32VocabKillSwitchReason,
  CapabilityLifecycleState as M32VocabLifecycleState,
  CapabilityOwningRole as M32VocabOwningRole,
  CapabilityRiskTier as M32VocabRiskTier,
  RoutingOverrideReason as M32VocabRoutingOverrideReason,
  RoutingPreference as M32VocabRoutingPreference,
  HallucinationTriageDisposition as M32VocabTriageDisposition,
  HallucinationTriageStatus as M32VocabTriageStatus,
} from "../../apps/backend/src/modules/32-ai-platform/routes/m32-typebox";

const M32RespUuid = Type.String({ format: "uuid" });
const M32RespInstant = Type.String({ format: "date-time" });
const M32RespInstantOrNull = Type.Union([Type.String({ format: "date-time" }), Type.Null()]);
const M32RespStrOrNull = Type.Union([Type.String(), Type.Null()]);

// ── vocab this file's routes need but `m32-typebox.ts` never did (response-only unions) ───────────────

const M32VocabHitlOutcome = Type.Union([
  Type.Literal("accepted"),
  Type.Literal("edited"),
  Type.Literal("rejected"),
  Type.Literal("pending"),
  Type.Literal("not_applicable"),
]);

const M32VocabRoutingDecision = Type.Union([
  Type.Literal("primary"),
  Type.Literal("fallback_1"),
  Type.Literal("fallback_2"),
]);

const M32VocabEvalDecision = Type.Union([
  Type.Literal("approve_for_pilot"),
  Type.Literal("approve_for_ga"),
  Type.Literal("reject"),
  Type.Literal("recalibrate_thresholds"),
  Type.Literal("no_decision"),
]);

const M32VocabKillSwitchActorKind = Type.Union([
  Type.Literal("ai_safety_owner"),
  Type.Literal("incident_commander"),
  Type.Literal("automated_cost_watch"),
  Type.Literal("automated_drift_monitor"),
  Type.Literal("automated_vendor_health_monitor"),
  Type.Literal("automated_lifecycle_demotion"),
]);

const M32VocabTenantOptInStatus = Type.Union([
  Type.Literal("active"),
  Type.Literal("paused"),
  Type.Literal("opted_out"),
]);

const M32VocabUnavailableReason = Type.Union([
  Type.Literal("phase_1_capability_shell"),
  Type.Literal("lifecycle_state_below_approved"),
  Type.Literal("lifecycle_state_retired"),
  Type.Literal("not_enrolled_as_pilot_tenant"),
  Type.Literal("tenant_not_opted_in"),
  Type.Literal("clinician_opted_out"),
  Type.Literal("kill_switch_active"),
  Type.Literal("token_hard_cap_reached"),
  Type.Literal("phi_minimization_failure"),
  Type.Literal("backend_unhealthy"),
  Type.Literal("provider_unregistered"),
  Type.Literal("output_validation_failed_after_retry"),
]);

/** `AiCapabilityConsumerPosture` (packages/types/src/ai-platform.ts) — the §2.2 posture R3 publishes. */
const M32VocabConsumerPosture = Type.Union([
  Type.Object({ kind: Type.Literal("unavailable"), reason: M32VocabUnavailableReason }),
  Type.Object({ kind: Type.Literal("pilot_tenants_only") }),
  Type.Object({ kind: Type.Literal("generally_available") }),
  Type.Object({ kind: Type.Literal("existing_opt_ins_only") }),
]);

// ── row schemas ─────────────────────────────────────────────────────────────────────────────────────

/** `AiCapabilityGovernanceRow` (governance/store.ts). */
const M32CapabilityGovernanceRowSchema = Type.Object({
  id: M32RespUuid,
  capabilityKey: Type.String(),
  displayName: Type.String(),
  riskTier: M32VocabRiskTier,
  lifecycleState: M32VocabLifecycleState,
  defaultBackendKey: Type.String(),
  allowedBackendKeys: Type.Array(Type.String()),
  tenantOptInRequired: Type.Boolean(),
  clinicianOptOutSupported: Type.Boolean(),
  currentPromptTemplateKey: M32RespStrOrNull,
  firstApprovedAt: M32RespInstantOrNull,
  lastReapprovedAt: M32RespInstantOrNull,
  nextReapprovalDueAt: M32RespInstantOrNull,
});

/** `AiLifecycleEventRow` (governance/store.ts) — one §2.2 ledger entry. */
const M32LifecycleEventRowSchema = Type.Object({
  id: M32RespUuid,
  capabilityId: M32RespUuid,
  fromState: Type.Union([M32VocabLifecycleState, Type.Null()]),
  toState: M32VocabLifecycleState,
  actorMembershipId: M32RespUuid,
  actorRole: M32VocabOwningRole,
  approvalKind: M32VocabApprovalKind,
  reason: Type.String(),
  rationaleText: Type.String(),
  linkedEvaluationRunId: M32RespStrOrNull,
  stageArtifacts: Type.Record(Type.String(), Type.Unknown()),
  transitionedAt: M32RespInstant,
});

/** `AiCalibrationRow` (governance/store.ts) — one §3.2.3 calibration publication. */
const M32CalibrationRowSchema = Type.Object({
  id: M32RespUuid,
  capabilityId: M32RespUuid,
  backendKey: Type.String(),
  thresholds: Type.Unknown(),
  baselineMetrics: Type.Unknown(),
  baselineSetAt: M32RespInstant,
  baselineEvaluationRunId: Type.String(),
  isCurrent: Type.Boolean(),
  supersededReason: M32RespStrOrNull,
  supersededById: M32RespStrOrNull,
  createdAt: M32RespInstant,
  supersededAt: M32RespInstantOrNull,
});

/** `AiClinicianOptOutRow` (governance/store.ts). */
const M32ClinicianOptOutRowSchema = Type.Object({
  id: M32RespUuid,
  organizationId: M32RespUuid,
  membershipId: M32RespUuid,
  capabilityId: M32RespUuid,
  optedOut: Type.Boolean(),
  reason: M32RespStrOrNull,
  optedOutAt: M32RespInstant,
  revertedAt: M32RespInstantOrNull,
});

/** `AiTenantOptInRow` (governance/store.ts). */
const M32TenantOptInRowSchema = Type.Object({
  id: M32RespUuid,
  organizationId: M32RespUuid,
  capabilityId: M32RespUuid,
  status: M32VocabTenantOptInStatus,
  orgAdminMembershipId: M32RespUuid,
  routingPreferenceSnapshot: M32VocabRoutingPreference,
  pilotEnrollment: Type.Boolean(),
  optedInAt: M32RespInstantOrNull,
  pausedAt: M32RespInstantOrNull,
  pausedReason: M32RespStrOrNull,
  optedOutAt: M32RespInstantOrNull,
  optedOutReason: M32RespStrOrNull,
});

/** `AiEvaluationRunRowProjection` (safety/store.ts, extends `AiEvaluationRunSnapshot`). */
const M32EvaluationRunRowSchema = Type.Object({
  id: M32RespUuid,
  capabilityId: M32RespUuid,
  backendId: M32RespUuid,
  stage: M32VocabEvalStage,
  status: M32VocabEvalStatus,
  decision: M32VocabEvalDecision,
  startedAt: M32RespInstantOrNull,
  completedAt: M32RespInstantOrNull,
  datasetVersionRef: Type.String(),
  mlflowRunId: Type.String(),
  summaryMetrics: Type.Record(Type.String(), Type.Unknown()),
  initiatedByMembershipId: M32RespUuid,
  createdAt: M32RespInstant,
});

/** `AiHallucinationReportRowProjection` (safety/store.ts) — the §5.1.5 triage-queue row (no cipher). */
const M32HallucinationReportRowSchema = Type.Object({
  id: M32RespUuid,
  organizationId: M32RespUuid,
  providerEntityId: M32RespUuid,
  locationId: M32RespStrOrNull,
  invocationId: M32RespStrOrNull,
  capabilityId: M32RespUuid,
  reporterMembershipId: M32RespUuid,
  reporterRole: Type.String(),
  severity: M32VocabHallucinationSeverity,
  hallucinationKind: M32VocabHallucinationKind,
  triageStatus: M32VocabTriageStatus,
  triageOwnerMembershipId: M32RespStrOrNull,
  triageDisposition: Type.Union([M32VocabTriageDisposition, Type.Null()]),
  mitigationActionRef: M32RespStrOrNull,
  reportedAt: M32RespInstant,
  triagedAt: M32RespInstantOrNull,
  closedAt: M32RespInstantOrNull,
});

/** `AiKillSwitchRowProjection` (safety/store.ts, extends `AiKillSwitchRowSnapshot`). */
const M32KillSwitchRowSchema = Type.Object({
  id: M32RespUuid,
  organizationId: M32RespStrOrNull,
  capabilityId: M32RespUuid,
  active: Type.Boolean(),
  reason: Type.Union([M32VocabKillSwitchReason, Type.Null()]),
  activationActorKind: Type.Union([M32VocabKillSwitchActorKind, Type.Null()]),
  activationActorMembershipId: M32RespStrOrNull,
  activationMessage: M32RespStrOrNull,
  activatedAt: M32RespInstantOrNull,
  deactivationActorKind: Type.Union([M32VocabKillSwitchActorKind, Type.Null()]),
  deactivationActorMembershipId: M32RespStrOrNull,
  deactivationMessage: M32RespStrOrNull,
  deactivatedAt: M32RespInstantOrNull,
});

/** `AiRoutingOverrideRowProjection` (invocation/store.ts). */
const M32RoutingOverrideRowSchema = Type.Object({
  id: M32RespUuid,
  organizationId: M32RespUuid,
  capabilityId: M32RespUuid,
  backendKeyPreference: Type.String(),
  overrideReason: M32VocabRoutingOverrideReason,
  setByMembershipId: M32RespUuid,
  effectiveAt: M32RespInstant,
  expiresAt: M32RespInstantOrNull,
});

/** `AiInvocationLedgerView` (read-service.ts) — the §164.528 disclosure-ledger row, masking-ready. */
const M32InvocationLedgerViewSchema = Type.Object({
  invocationId: M32RespUuid,
  organizationId: M32RespUuid,
  providerEntityId: M32RespUuid,
  locationId: M32RespStrOrNull,
  capabilityId: M32RespUuid,
  capabilityKey: Type.String(),
  backendId: M32RespUuid,
  backendKey: Type.String(),
  modelVersionPin: Type.String(),
  promptTemplateVersion: M32RespStrOrNull,
  actorMembershipId: M32RespUuid,
  actorRole: Type.String(),
  patientId: M32RespStrOrNull,
  touchedPatientChart: Type.Boolean(),
  consumerCorrelationId: M32RespStrOrNull,
  routingDecision: M32VocabRoutingDecision,
  routingReason: Type.String(),
  inputTokenCount: Type.Integer(),
  outputTokenCount: Type.Integer(),
  durationMs: Type.Integer(),
  status: M32VocabInvocationStatus,
  errorClass: M32RespStrOrNull,
  errorMessage: M32RespStrOrNull,
  hitlOutcome: M32VocabHitlOutcome,
  zdrConfirmed: Type.Boolean(),
  invokedAt: M32RespInstant,
  completedAt: M32RespInstantOrNull,
  disclosedToVendor: Type.Boolean(),
});

/** `AiTokenLedgerEntryView` (read-service.ts). */
const M32TokenLedgerEntryViewSchema = Type.Object({
  ledgerId: M32RespUuid,
  capabilityId: M32RespUuid,
  backendId: M32RespUuid,
  inputTokens: Type.Integer(),
  outputTokens: Type.Integer(),
  cloudCostUsd: M32RespStrOrNull,
  localComputeAttribution: M32RespStrOrNull,
  accruedAt: M32RespInstant,
});

/** `AiTokenForecastView` (read-service.ts) — spend vs. caps; `null` caps mean "unconfigured". */
const M32TokenForecastViewSchema = Type.Object({
  capabilityId: M32RespUuid,
  capabilityKey: Type.String(),
  windowStart: M32RespInstant,
  windowEnd: M32RespInstant,
  spentTokens: Type.Integer(),
  softCap: Type.Union([Type.Integer(), Type.Null()]),
  hardCap: Type.Union([Type.Integer(), Type.Null()]),
  burnRatePerHour: Type.Number(),
  projectedWindowTotal: Type.Number(),
  projectedBreach: Type.Union([Type.Boolean(), Type.Null()]),
});

/** `AiBackendHealthView` (read-service.ts). */
const M32BackendHealthViewSchema = Type.Object({
  backendId: M32RespUuid,
  backendKey: Type.String(),
  kind: Type.String(),
  isActive: Type.Boolean(),
  lastHealthStatus: Type.String(),
  zdrStatus: Type.String(),
  modelVersionPin: Type.String(),
});

/** `AiHealthView` (read-service.ts) — R32's envelope. */
const M32HealthViewSchema = Type.Object({
  status: Type.Union([Type.Literal("ok"), Type.Literal("degraded")]),
  checkedAt: M32RespInstant,
  backends: Type.Array(M32BackendHealthViewSchema),
  capabilityShellMode: Type.Boolean(),
});

// ── response envelopes, one per route ──────────────────────────────────────────────────────────────

/** R2 — GET /api/v1/ai/capabilities. */
const M32CapabilityListResponse = Type.Object({
  capabilities: Type.Array(M32CapabilityGovernanceRowSchema),
  hotPhase1FilterApplied: Type.Boolean(),
});

/** R3 — GET /api/v1/ai/capabilities/:capabilityId (`AiCapabilityGovernanceDetail`, governance/service.ts). */
const M32CapabilityDetailResponse = Type.Object({
  capability: M32CapabilityGovernanceRowSchema,
  posture: M32VocabConsumerPosture,
  lifecycleEvents: Type.Array(M32LifecycleEventRowSchema),
  calibrations: Type.Array(M32CalibrationRowSchema),
  permittedNextStates: Type.Array(M32VocabLifecycleState),
});

/** R6 — GET /api/v1/ai/capabilities/:capabilityId/calibration/history. */
const M32CalibrationHistoryResponse = Type.Object({
  calibrations: Type.Array(M32CalibrationRowSchema),
});

/** R15 — GET /api/v1/ai/clinician-opt-out. */
const M32ClinicianOptOutListResponse = Type.Object({
  optOuts: Type.Array(M32ClinicianOptOutRowSchema),
});

/** R31 — GET /api/v1/ai/drift/recent (`AiDriftFindingView[]`, read-service.ts). */
const M32DriftRecentResponse = Type.Object({
  source: Type.String(),
  withinHours: Type.Integer(),
  findings: Type.Array(
    Type.Object({ run: M32EvaluationRunRowSchema, capabilityKey: Type.String() }),
  ),
});

/** R27 — GET /api/v1/ai/evaluations. */
const M32EvaluationListResponse = Type.Object({
  runs: Type.Array(M32EvaluationRunRowSchema),
});

/** R18 — GET /api/v1/ai/hallucination-reports. */
const M32HallucinationListResponse = Type.Object({
  reports: Type.Array(M32HallucinationReportRowSchema),
});

/** R32 — GET /api/v1/ai/health. */
const M32HealthResponse = M32HealthViewSchema;

/** R16 — GET /api/v1/ai/invocations (`AiInvocationLedgerPage` + the route's `phiMasked`). */
const M32InvocationSearchResponse = Type.Object({
  rows: Type.Array(M32InvocationLedgerViewSchema),
  nextInvokedAtBefore: M32RespStrOrNull,
  phiMasked: Type.Boolean(),
});

/** R17 — GET /api/v1/ai/invocations/:invocationId (the ledger row + the route's `phiMasked`). */
const M32InvocationDetailResponse = Type.Object({
  ...M32InvocationLedgerViewSchema.properties,
  phiMasked: Type.Boolean(),
});

/** R9 — GET /api/v1/ai/kill-switches. */
const M32KillSwitchListResponse = Type.Object({
  killSwitches: Type.Array(M32KillSwitchRowSchema),
});

/** R29 — GET /api/v1/ai/prompts/:capabilityKey/active. The route hand-projects `ActivePromptDetail`
 *  (packages/ai-platform/src/prompts/prompt-registry.ts) field by field to keep `promptBody` off the
 *  wire (see the handler's own comment); this mirrors exactly that projection. */
const M32PromptActiveResponse = Type.Object({
  capabilityKey: Type.String(),
  templateKey: Type.String(),
  version: Type.Integer(),
  contentHash: Type.String(),
  outputEntityTargetPrefix: Type.String(),
  outputTypePrefix: Type.String(),
  gitArtifactPath: Type.String(),
  approvedAt: M32RespInstantOrNull,
  inputSchemaRef: Type.String(),
  outputSchemaRef: Type.String(),
  compatibleBackendKeys: Type.Array(Type.String()),
  clinicalReviewerAttestation: M32RespStrOrNull,
});

/** R25 — GET /api/v1/ai/routing-overrides. */
const M32RoutingOverrideListResponse = Type.Object({
  overrides: Type.Array(M32RoutingOverrideRowSchema),
});

/** R12 — GET /api/v1/ai/tenant-opt-in. */
const M32TenantOptInListResponse = Type.Object({
  optIns: Type.Array(M32TenantOptInRowSchema),
});

/** R22 — GET /api/v1/ai/tokens/forecast. */
const M32TokenForecastResponse = Type.Object({
  forecasts: Type.Array(M32TokenForecastViewSchema),
});

/** R21 — GET /api/v1/ai/tokens/ledger (`AiTokenLedgerPage`, read-service.ts). */
const M32TokenLedgerResponse = Type.Object({
  entries: Type.Array(M32TokenLedgerEntryViewSchema),
  windowInputTokens: Type.Integer(),
  windowOutputTokens: Type.Integer(),
});

/** R28 — GET /api/v1/ai/evaluations/:runId (bare row; `readAiEvaluationRun` returns it unwrapped). */
const M32EvaluationDetailResponse = M32EvaluationRunRowSchema;

// Every one of these 17 keys already has an entry earlier in this file (M32-T07's summary/query batch)
// — spread-preserve it and add ONLY `response`, so this pass cannot clobber that work.
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/ai/capabilities": {
    summary:
      "List the platform-shared capability registry (R2). §6 grants the read to every clinical role — a clinician offered an AI-enhanced note may look up what the capability is and which lifecycle state it is in. `hotPhase1` is an INVENTORY fact, not a column, and the response reports the filter as unapplied rather than silently ignoring it",
    query: M32CapabilityListQuery,
    response: M32CapabilityListResponse,
  },
  "GET /api/v1/ai/capabilities/:capabilityId": {
    summary:
      "Capability detail (R3): the row, the §2.2 posture it publishes to consumers, its lifecycle ledger, its calibration trail and the states it can reach next — one read, because four would show a capability mid-transition as four inconsistent panels",
    response: M32CapabilityDetailResponse,
  },
  "GET /api/v1/ai/capabilities/:capabilityId/calibration/history": {
    summary:
      "Calibration trail (R6). Behind `ai_safety_owner` rather than the open capability read: a calibration row states the decision boundary a model is held to, which is the one piece of the registry an adversary could use to shape an input that lands just inside it (§8.1 tampering)",
    response: M32CalibrationHistoryResponse,
  },
  "GET /api/v1/ai/clinician-opt-out": {
    summary:
      "Her own opt-out history, reverted rows included — that IS the history (R15). Scoped to the SESSION's membership inside the service",
    response: M32ClinicianOptOutListResponse,
  },
  "GET /api/v1/ai/drift/recent": {
    summary:
      "Drift findings within the last N hours (R31). M32 owns NO drift table: §4.8's sweep publishes `m32.drift.detected` and writes a `drift_response` EVALUATION RUN, which is the durable record — so the response names its `source`, and an empty list cannot be mistaken for 'no drift' when it may mean 'no sweep has run'",
    query: M32DriftQuery,
    response: M32DriftRecentResponse,
  },
  "GET /api/v1/ai/evaluations": {
    summary: "Recent evaluation runs, filterable by capability and status (R27)",
    query: M32EvaluationRunQuery,
    response: M32EvaluationListResponse,
  },
  "GET /api/v1/ai/evaluations/:runId": {
    summary:
      "One evaluation run with its metric snapshot and MLflow handle (R28). MLflow stays the record of the run; `summary_metrics` is the headline §3.2.11 keeps so a governance review need not reach into a second system to see why an edge was approved",
    response: M32EvaluationDetailResponse,
  },
  "GET /api/v1/ai/hallucination-reports": {
    summary:
      "The triage queue (R19). Defaults to the two OPEN statuses §3.2.10's partial index covers — that IS the working set; a queue that opened on every closed report ever filed would need a filter before it was usable",
    query: M32HallucinationQueueQuery,
    response: M32HallucinationListResponse,
  },
  "GET /api/v1/ai/health": {
    summary:
      "Liveness plus per-backend health (R32). Reports `ok` in capability-shell mode: with `ai.full` OFF, 'no healthy backend' is the EXPECTED state, and reporting `degraded` for the platform's intended posture is the fastest way to teach an operator to ignore the endpoint. `lastHealthStatus: 'unknown'` is a real state — a backend nobody has probed is not healthy",
    response: M32HealthResponse,
  },
  "GET /api/v1/ai/invocations": {
    summary:
      "The compliance search over `ai_invocation` (R16) — the §164.528 disclosure ledger. PHI masking is STRUCTURAL: the projection has no field for the prompt, the response or the chart context at all, and `chartwarden.phi.full_read` unlocks only the patient identity and the free-text error. Without it a row still reports `touchedPatientChart`, which is the fact the accounting turns on. Default window: 90 days (the table is RANGE-partitioned on `invoked_at`)",
    query: M32InvocationSearchQuery,
    response: M32InvocationSearchResponse,
  },
  "GET /api/v1/ai/invocations/:invocationId": {
    summary:
      "One invocation (R17). 404-on-deny, not 403: an invocation id is 1:1 with 'this named patient's chart went to a model vendor at this hour', which §8.2's isolation test asks to be unprobeable",
    response: M32InvocationDetailResponse,
  },
  "GET /api/v1/ai/kill-switches": {
    summary:
      "The §5.1.3 dashboard (R9) — the DISJUNCTION of this org's rows and the platform rows, which is the same disjunction the gate applies. A view of only the tenant's own rows would tell an agency a capability was running while a platform switch had it stopped",
    response: M32KillSwitchListResponse,
  },
  "GET /api/v1/ai/prompts/:capabilityKey/active": {
    summary:
      "The active template's METADATA (R29) — never its body. §8.5: the body is the platform's prompt-injection surface, PR-gated in `packages/prompts` with a clinical-reviewer attestation, and an HTTP route serving it would be a second distribution channel with none of that review attached. 404 when the capability genuinely has no active template",
    response: M32PromptActiveResponse,
  },
  "GET /api/v1/ai/routing-overrides": {
    summary:
      "List routing overrides including EXPIRED rows (R25) — the question a data-residency review asks is 'what was in force in March', not 'what is in force now'",
    response: M32RoutingOverrideListResponse,
  },
  "GET /api/v1/ai/tenant-opt-in": {
    summary:
      "The org's opt-in records (R12). Granted to `tenant_admin` and `compliance_officer`: the frozen acknowledgment evidence is what a privacy review reads to answer who agreed to what, and when",
    response: M32TenantOptInListResponse,
  },
  "GET /api/v1/ai/tokens/forecast": {
    summary:
      "Spend vs. caps with a linear burn-rate projection (R22). Nothing here predicts. `softCap`, `hardCap` and `projectedBreach` are ALL `null` when M2 states no budget — an absent bound is not an unbounded one, and a green 'no breach projected' tile minted from a missing configuration is the failure this avoids",
    query: M32TokenForecastQuery,
    response: M32TokenForecastResponse,
  },
  "GET /api/v1/ai/tokens/ledger": {
    summary:
      "The token ledger plus the window total (R21). The window is the CALENDAR MONTH, because that is what §3.8 partitions `ai_token_ledger` by and what §1.1's budget is stated in — a rolling 30 days would straddle two partitions and answer a different question from the one the cap enforces",
    query: M32TokenLedgerQuery,
    response: M32TokenLedgerResponse,
  },
});

// WX-PR-020 (OPS-004) — M1 operator outbox visibility (apps/backend/src/bootstrap/routes/ops-outbox.ts).
const OpsOutboxStatus = Type.Union([
  Type.Literal("pending"),
  Type.Literal("dispatching"),
  Type.Literal("dispatched"),
  Type.Literal("failed"),
]);
const OpsOutboxRowSummary = Type.Object({
  id: Type.String({ format: "uuid" }),
  eventType: Type.String(),
  aggregateKind: Type.String(),
  aggregateId: Type.String({ format: "uuid" }),
  status: OpsOutboxStatus,
  attemptCount: Type.Integer(),
  createdAt: Type.String({ format: "date-time" }),
  dispatchedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  nextAttemptAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
});
const OpsOutboxListQuery = Type.Object({
  status: Type.Optional(OpsOutboxStatus),
  before: Type.Optional(Type.String({ format: "date-time" })),
  limit: Type.Optional(Type.String()),
});
const OpsOutboxListResponse = Type.Object({
  data: Type.Array(OpsOutboxRowSummary),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
});
const OpsOutboxDetailResponse = Type.Object({
  ...OpsOutboxRowSummary.properties,
  lastError: Type.Union([Type.String(), Type.Null()]),
  payload: Type.Unknown(),
});

Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/ops/outbox": {
    summary: "List outbox events (operator recovery view, WX-PR-020)",
    query: OpsOutboxListQuery,
    response: OpsOutboxListResponse,
  },
  "GET /api/v1/ops/outbox/:id": {
    summary: "Outbox event detail — full payload + last error (operator recovery view, WX-PR-020)",
    response: OpsOutboxDetailResponse,
  },
});

// ── M1 bootstrap system routes (#94) ──────────────────────────────────────────────────────────────────
// `POST /api/v1/admin/system/status` reads and validates a real body and published none, so `client:gen`
// typed that body as `never` — the generated client could not express the call. The schemas live beside
// the route's own runtime validator so the two cannot drift.
Object.assign(ROUTE_ENRICHMENTS, {
  // GAP-114 — the unauthenticated probes and the feature-flag read carried no published contract.
  "GET /health": {
    summary: "Liveness probe (unauthenticated)",
    response: M1HealthResponseSchema,
  },
  "GET /ready": {
    summary:
      "Readiness probe (unauthenticated): per-dependency reachability; 503 with the same body when any dependency is down",
    response: M1ReadyResponseSchema,
  },
  // Prometheus text exposition (not JSON), so no JSON response schema — the entry documents the route.
  "GET /metrics": {
    summary:
      "Prometheus text-format metrics for internal scraping (unauthenticated, not a public route)",
  },
  "GET /version": {
    summary: "Build identity: version, git SHA and build time (unauthenticated)",
    response: M1VersionResponseSchema,
  },
  "GET /api/v1/system/feature-flags": {
    summary: "This org's resolved feature flags",
    response: M1FeatureFlagsResponseSchema,
  },
  "GET /api/v1/system/status": {
    summary: "Read this org's system-status components",
    response: M1SystemStatusResponseSchema,
  },
  "POST /api/v1/admin/system/status": {
    summary: "Upsert one system-status component (platform_ops only)",
    body: M1SystemStatusComponentBodySchema,
    response: M1SystemStatusResponseSchema,
  },
});

// ── GAP-164 - the six M34 routes added after the first build ──────────────────────────────────────────────
import { PlatformDsarListQuerySchema as M34PlatformDsarListQuerySchema } from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/platform/ops-routes";
import {
  SkipOnboardingTaskRequest as M34SkipOnboardingTaskRequest,
  TenantFlagWriteRequest as M34TenantFlagWriteRequest,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/typebox";

const _M34Nullable = (t: TSchema) => Type.Union([t, Type.Null()]);
const _M34Str = Type.String();
const _M34PlatformDsarJobView = Type.Object({
  id: _M34Str,
  organizationId: _M34Str,
  orgSlug: _M34Str,
  status: _M34Str,
  requestSource: _M34Str,
  requestedAt: _M34Str,
  slaDueAt: _M34Str,
  extendedUntil: _M34Nullable(_M34Str),
  fulfilledAt: _M34Nullable(_M34Str),
  slaBreached: Type.Boolean(),
});
const _M34TenantFlagView = Type.Object({
  flagKey: _M34Str,
  flagKind: _M34Str,
  valueType: _M34Str,
  value: Type.Unknown(),
  rolloutPercent: _M34Nullable(Type.Number()),
  killSwitchActive: Type.Boolean(),
  scope: Type.Union([Type.Literal("tenant"), Type.Literal("platform")]),
  tenantToggleable: Type.Boolean(),
  updatedAt: _M34Str,
});

Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/platform/dsar-export-jobs": {
    summary: "Cross-tenant DSAR export jobs with SLA filtering (PHI-minimal; platform ops)",
    query: M34PlatformDsarListQuerySchema,
    response: Type.Object({
      items: Type.Array(_M34PlatformDsarJobView),
      nextCursor: _M34Nullable(_M34Str),
      hasMore: Type.Boolean(),
    }),
  },
  "GET /api/v1/platform/tenants/:orgSlug/onboarding": {
    summary:
      "A tenant's ordered onboarding wizard (platform ops): steps with lock state, owner, completion mode, evidence and who/when, the current step, the go-live state and the org profile (tasks and currentStep are the older names)",
    response: M34PlatformWizardResponseSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/onboarding/:taskId/skip": {
    summary:
      "Skip an onboarding step with a recorded rationale (platform ops; step-up; strict sequence). Only a non-canonical catalog step (added by platform ops) or a canonical step on the server's allowlist (MAC configuration, payer enrollment, DoseSpot kickoff, sample data) is skippable; any other, go-live included, is 409 ONBOARDING_STEP_NOT_SKIPPABLE",
    body: M34SkipOnboardingTaskRequest,
    response: M34WizardStepViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/onboarding/:taskId/attest": {
    summary:
      "Settle a step on the tenant's behalf with required evidence and a reason (platform ops; step-up; no AI actor; strict sequence)",
    body: M34PlatformAttestStepRequest,
    response: M34WizardStepViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/onboarding/:taskId/reopen": {
    summary:
      "Re-open a done or skipped step with a reason (platform ops; step-up; later steps keep their state)",
    body: M34PlatformReasonRequest,
    response: M34WizardStepViewSchema,
  },
  "PATCH /api/v1/platform/tenants/:orgSlug/org-profile": {
    summary:
      "Set the tenant organization's display name and IANA time zone during onboarding (platform ops; step-up)",
    body: M34OrgProfileRequest,
    response: M34OrgProfileViewSchema,
  },
  "PUT /api/v1/platform/tenants/:orgSlug/compliance-officer": {
    summary:
      "Assign the tenant's compliance officer, an active member of that organization holding the compliance_officer role, with a required reason of 8 to 500 characters (platform ops; step-up). The operator and the reason are recorded in the audit trail; a pending go-live attestation by another officer is voided. 422 COMPLIANCE_OFFICER_NOT_A_MEMBER, 422 COMPLIANCE_OFFICER_LACKS_ROLE, 409 COMPLIANCE_OFFICER_LOCKED",
    body: M34SetComplianceOfficerPlatformRequest,
    response: M34ComplianceOfficerResponseSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/go-live/approve": {
    summary:
      "Approve a pending go-live attestation: the tenant goes active only if the activation guards pass now (platform ops; step-up; human actor). The approver must be a different PERSON than the attester (409 GO_LIVE_SAME_PERSON) and must not have recorded, last changed or uploaded the signed agreement of the governing BAA (409 GO_LIVE_APPROVER_WROTE_BAA), the attestation must be at most 14 days old (409 GO_LIVE_ATTESTATION_EXPIRED) and its attester still an active compliance officer and the assigned one (409 GO_LIVE_ATTESTATION_STALE). 409 GO_LIVE_NOT_ATTESTED, 409 ACTIVATION_GUARDS_FAILED",
    body: M34PlatformReasonRequest,
    response: M34GoLiveResponseSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/go-live/revoke": {
    summary: "Revoke a pending go-live attestation with a reason (platform ops; step-up)",
    body: M34PlatformReasonRequest,
    response: M34GoLiveResponseSchema,
  },
  "GET /api/v1/tenant/account": {
    summary: "The tenant's own account record",
    response: Type.Object({
      tenantAccountId: _M34Str,
      organizationId: _M34Str,
      status: _M34Str,
      planLabel: _M34Str,
      legalBusinessName: _M34Str,
      dbaName: _M34Nullable(_M34Str),
      billingContactEmail: _M34Str,
      breachNotificationEmail: _M34Str,
      provisionedAt: _M34Nullable(_M34Str),
      activatedAt: _M34Nullable(_M34Str),
      createdAt: _M34Str,
    }),
  },
  "GET /api/v1/tenant/feature-flags": {
    summary: "Feature flags effective for this tenant (own row overrides the platform row)",
    response: Type.Object({ items: Type.Array(_M34TenantFlagView) }),
  },
  "POST /api/v1/tenant/feature-flags/:flagKey": {
    summary: "Toggle a tenant-toggleable feature flag (org admin; step-up)",
    body: M34TenantFlagWriteRequest,
    response: _M34TenantFlagView,
  },
});

// GAP-158 - M40 external grief-resource catalog (tenant-curated; `mdm.grief_resource.{read,manage}`).
const _M40GriefResourceView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  url: Type.Union([Type.String(), Type.Null()]),
  description: Type.Union([Type.String(), Type.Null()]),
  resourceKind: Type.String(),
  phone: Type.Union([Type.String(), Type.Null()]),
  audience: Type.Union([Type.String(), Type.Null()]),
  isActive: Type.Boolean(),
  updatedAt: Type.String(),
});
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/mdm/grief-resources": {
    summary: "The tenant's grief-resource catalog (active by default)",
    query: M40GriefResourceListQuery,
    response: Type.Object({ items: Type.Array(_M40GriefResourceView) }),
  },
  "POST /api/v1/mdm/grief-resources": {
    summary: "Add a grief-resource to the tenant catalog",
    body: M40GriefResourceBody,
    response: _M40GriefResourceView,
  },
  "PATCH /api/v1/mdm/grief-resources/:id": {
    summary: "Edit a grief resource",
    body: M40GriefResourcePatch,
    response: _M40GriefResourceView,
  },
  "POST /api/v1/mdm/grief-resources/:id/deactivate": {
    summary: "Retire a grief resource (never deleted; M16 referral history points at it)",
    response: _M40GriefResourceView,
  },
  "POST /api/v1/mdm/grief-resources/:id/reactivate": {
    summary: "Reactivate a retired grief resource",
    response: _M40GriefResourceView,
  },
});

// M40 PSAP jurisdiction catalog (GAP-032): the tenant-curated emergency-service lines the SOS terminus resolves.
const _M40PsapJurisdictionView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  state: Type.String(),
  countyFips: Type.Union([Type.String(), Type.Null()]),
  hasPolygon: Type.Boolean(),
  psapName: Type.String(),
  psapPhone: Type.String(),
  secondaryPhone: Type.Union([Type.String(), Type.Null()]),
  appliesToLocationId: Type.Union([Type.String(), Type.Null()]),
  isOrgDefault: Type.Boolean(),
  source: Type.String(),
  sourceRef: Type.Union([Type.String(), Type.Null()]),
  verifiedAt: Type.String(),
  verifyEveryDays: Type.Integer(),
  stale: Type.Boolean(),
  isActive: Type.Boolean(),
  updatedAt: Type.String(),
});
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/mdm/psap-jurisdictions": {
    summary: "The tenant's PSAP jurisdiction catalog (active by default)",
    query: M40PsapJurisdictionListQuery,
    response: Type.Object({ items: Type.Array(_M40PsapJurisdictionView) }),
  },
  "POST /api/v1/mdm/psap-jurisdictions": {
    summary: "Add a PSAP jurisdiction (stamped verified now by the caller)",
    body: M40PsapJurisdictionBody,
    response: _M40PsapJurisdictionView,
  },
  "PATCH /api/v1/mdm/psap-jurisdictions/:id": {
    summary:
      "Edit a PSAP jurisdiction; changing the number or its coverage clears the verification until re-verified",
    body: M40PsapJurisdictionPatch,
    response: _M40PsapJurisdictionView,
  },
  "POST /api/v1/mdm/psap-jurisdictions/:id/verify": {
    summary: "Stamp a PSAP jurisdiction verified by the caller, now",
    response: _M40PsapJurisdictionView,
  },
  "POST /api/v1/mdm/psap-jurisdictions/:id/deactivate": {
    summary: "Retire a PSAP jurisdiction (never deleted)",
    response: _M40PsapJurisdictionView,
  },
  "POST /api/v1/mdm/psap-jurisdictions/:id/reactivate": {
    summary: "Reactivate a retired PSAP jurisdiction",
    response: _M40PsapJurisdictionView,
  },
});

// ── WP 3.7 chart promotion, owner side (S3: M8 encounter addendum + M14 IDG agenda) ───────────────────────────────────
// The reviewer acts under the OWNING module's own permissions and auth; M36 only records the outcome from the owner event.
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/encounters/:encounterId/chart-promotions": {
    summary:
      "Secure-message proposals waiting on a reviewer for this encounter's patient (WP 3.7; encounter.addendum_author + caseload scope). `enabled:false` with an empty list while the tenant flag `messaging.promotions` is off or the messaging seam is unavailable. Each entry carries the quoted snapshot (shown beside the editor, never inserted for the reviewer), the author, the sent time and `source_state` (`edited_since` when the sender edited the message after it was proposed). A proposal the caller may not read (Part 2, erased or unprovable text) is simply absent. Read-audited",
    response: M8ChartPromotionListResponseSchema,
  },
  "POST /api/v1/encounters/:encounterId/chart-promotions/:requestId/reject": {
    summary:
      "Decline a proposal (WP 3.7; encounter.addendum_author + caseload scope). Writes nothing in M8 except the `m8.chart_promotion.decided` outbox event (rejected + reason code). 422 PROMOTION_NOT_AVAILABLE when the proposal is not open, not for this encounter's patient, or not visible to the caller",
    body: M8RejectChartPromotionSchema,
    response: M8RejectChartPromotionResponseSchema,
  },
  "GET /api/v1/idg/meetings/:id/chart-promotions": {
    summary:
      "Secure-message proposals waiting on the coordinator (WP 3.7; idg.read + meeting scope), for the patients in the caller's IDG scope. Metadata only: the IDG screen never receives the message text. `enabled:false` while the tenant flag is off. Read-audited (list)",
    response: M14ChartPromotionListResponseSchema,
  },
  "POST /api/v1/idg/meetings/:id/agenda/from-promotion": {
    summary:
      "Add an `other` agenda item from a proposal (WP 3.7; idg.coordinate + meeting scope; Idempotency-Key required). The item is a pointer plus attribution (author, sent time, message id); no message text is copied and no decision or plan-of-care change is made. Publishes `m14.chart_promotion.decided` (accepted) in the same transaction. 422 PROMOTION_NOT_AVAILABLE when the proposal is not open, outside the caller's scope or not visible; 409 when the proposal already has an item",
    body: M14AddAgendaItemFromPromotionRequest,
    response: M14AgendaItemViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/idg/meetings/:id/chart-promotions/:requestId/reject": {
    summary:
      "Decline a proposal (WP 3.7; idg.coordinate + meeting scope). Writes nothing in M14 except the `m14.chart_promotion.decided` outbox event (rejected + reason code). 422 PROMOTION_NOT_AVAILABLE as for add",
    body: M14RejectChartPromotionRequest,
    response: M14RejectChartPromotionResponseSchema,
  },
});

// ── M41 Billing - Commercial (#722): claim assembly, validation, pre-authorization, audited override ───────────────────
// Ids, dates, codes, money and rule messages only; never a member id, MBI, authorization number or patient name.
Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/billing/commercial/claims/assemble": {
    summary:
      "Assemble a hospice 837I claim for a COMMERCIAL primary payer from the shared claim facts, priced from the plan's contract rates (plan, route and rate periods intersected with the window); records COB when Medicare or Medicaid is secondary. 409 NON_COMMERCIAL_PRIMARY_PAYER when the primary payer is not a commercial plan (Medicare is Module 23, Medicaid Module 24); 422 COMMERCIAL_PLAN_NOT_FOUND",
    body: M41AssembleBodySchema,
    response: M41AssembleResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/billing/commercial/claims/:id/corrections/clearinghouse-rejection": {
    summary:
      "Create a new original-frequency draft from current authoritative claim facts after a verified clearinghouse-stage rejection and before any payer response. The original claim and attempts remain unchanged. Payer-accepted replacements and payer-side voids remain blocked pending a verified plan contract.",
    body: M41RejectedCorrectionBodySchema,
    response: M41RejectedCorrectionResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "GET /api/v1/billing/commercial/claims/:id": {
    summary:
      "A commercial claim with its lines and the latest validation run (rule, severity, overridable, overridden, blocking, actionable message). Read-audited",
    response: M41ClaimViewSchema,
  },
  "GET /api/v1/billing/commercial/claims": {
    summary:
      "The commercial claim work queue for one provider entity (commercial_billing.read; provider entity scope, caseload-filtered; read-audited list). Filter by state and payer kind (commercial only, Medicare secondary, Medicaid secondary). Keyset paging: `limit` (default 50, max 100) and an opaque `cursor`; `nextCursor` is null on the last page. A page may hold fewer than `limit` rows (and even none) when claims outside the caseload were skipped; keep following `nextCursor`. Ids, dates, plan name and money only",
    query: M41ClaimListQuerySchema,
    response: M41ClaimListResponseSchema,
  },
  "GET /api/v1/billing/commercial/payer-plans": {
    summary:
      "The supported-payers view: the tenant's commercial payer plans with filing indicator, authorization policy, payer state (from M40) and the clearinghouse payer ids each plan routes on (commercial_billing.read; provider entity scope). No patient data",
    query: M41PlanListQuerySchema,
    response: M41PayerPlanListResponseSchema,
  },
  "POST /api/v1/billing/commercial/claims/:id/validate": {
    summary:
      "Re-run the payer-specific rules (plan, payer state, route, contract rate, authorization, diagnosis, attending). A ready claim that now has a block drops back to draft. 409 COMMERCIAL_SUBMISSION_IN_FLIGHT while the claim has a submission queued, in doubt or sent and not settled",
    response: M41ValidationRunViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/billing/commercial/claims/:id/ready": {
    summary:
      "Move a draft claim to ready after a fresh validation. 409 COMMERCIAL_CLAIM_BLOCKED (with the blocking rules and what to do) while a hard block fails or a soft block lacks an audited override; 409 COMMERCIAL_SUBMISSION_IN_FLIGHT while the claim has a live submission",
    response: M41ReadyResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/billing/commercial/claims/:id/void": {
    summary:
      "Void a commercial claim (frees its service window for a corrected re-assembly). 409 COMMERCIAL_SUBMISSION_IN_FLIGHT while the claim has a submission queued, in doubt or sent and not settled; settle it first (reconcile)",
    response: M41VoidResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/billing/commercial/claims/:id/validation-results/:resultId/override": {
    summary:
      "Override ONE failing soft-block (warn) validation result with a reason of at least 40 characters; step-up, never an AI actor, one override per result, bound to the exact facts. A hard block is refused (403). Writes a prominent M4 audit event and an m41.claim.override_applied outbox event in the same transaction",
    body: M41OverrideBodySchema,
    response: M41OverrideResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/billing/commercial/authorizations": {
    summary:
      "Record a pre-authorization for a patient and plan (optionally for one level of care). The authorization number is stored but never shown in a rule message or audit event",
    body: M41RecordAuthorizationBodySchema,
    response: M41AuthorizationViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
  },
  "POST /api/v1/billing/commercial/authorizations/:id/status": {
    summary:
      "Mark a pre-authorization denied or voided; the next validation sees the change. 409 COMMERCIAL_SUBMISSION_IN_FLIGHT when ANY ready claim that depends on it has a submission queued, in doubt or sent and not settled: one claim in flight blocks the change for all of them (the whole change rolls back), so settle that submission first",
    body: M41SetAuthorizationStatusBodySchema,
    response: M41AuthorizationViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "GET /api/v1/billing/commercial/authorizations": {
    summary: "A patient's pre-authorizations, newest first. Read-audited (list)",
    query: M41AuthorizationListQuerySchema,
    response: M41AuthorizationListResponseSchema,
  },
  "GET /api/v1/billing/commercial/claims/:id/send-gate": {
    summary:
      "Every reason a commercial claim cannot be sent right now, before the user clicks (commercial_billing.read; provider entity and caseload scope; read-audited). Fixed order: claim state, submission already in flight, validation, authorization, eligibility, transport bound (CH_NOT_WIRED), payer route, enrollment. Each reason has a stable code, a fixed message that says what to do next, and for rule-backed reasons the rule keys. Judged on the claim's current facts, not the stored validation run",
    response: M41SendGateViewSchema,
  },
  "GET /api/v1/billing/commercial/claims/:id/status-capability": {
    summary:
      "Whether this claim has a sent submission, payer-stage acceptance, complete current subscriber/provider facts and the same active clearinghouse route required for a status inquiry. Stedi real-time 276/277 is production-only and needs provider enrollment; Test credentials are never used. Read-audited, provider and caseload scoped",
    params: M41ClaimStatusParamsSchema,
    response: M41ClaimStatusCapabilitySchema,
  },
  "POST /api/v1/billing/commercial/claims/:id/status-inquiry": {
    summary:
      "Request one payer claim-status inquiry for a claim whose submission has a payer-stage acceptance. Stedi requires a production credential and a claim already in payer processing; Test API keys are refused. Uses persisted claim, payer, provider, subscriber and service-date facts, returns matched/pending/rejected/no-match status codes only, and never writes an acknowledgment, ERA or payment. commercial_billing.submit + provider/caseload scope + fresh step-up, not an AI actor, Idempotency-Key required",
    params: M41ClaimStatusParamsSchema,
    body: M41ClaimStatusBodySchema,
    response: M41ClaimStatusResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "GET /api/v1/billing/commercial/claims/:id/timeline": {
    summary:
      "A commercial claim's history in order: state changes (from, to, actor kind), submissions (status, control number, attempts, failure code, sent time) and acknowledgments (stage clearinghouse or payer, disposition, reason codes, payer claim number). Ids, dates and codes only; bounded (200 state changes, 50 submissions and 100 acknowledgments, newest kept; `truncated` says when older rows were cut). Read-audited (commercial_billing.read; caseload scope)",
    response: M41TimelineViewSchema,
  },
  "POST /api/v1/billing/commercial/claims/:id/submissions/:submissionId/reconcile": {
    summary:
      "Settle a submission that is IN DOUBT (an ambiguous send is never resent automatically). Body `{outcome, evidence?}`: `received` (needs `evidence`: clearinghouse_portal, payer_portal or vendor_support, what you relied on; the submission becomes sent and the claim moves ready to submitted; 409 COMMERCIAL_CLAIM_NOT_READY if the claim is no longer ready) or `not_received` (no evidence; the submission fails with COMMERCIAL_RECONCILED_NOT_RECEIVED and the claim may be submitted again; the re-send replays an earlier receipt if the file had in fact arrived; 409 COMMERCIAL_RECONCILE_RECEIPT_ON_FILE when the clearinghouse already accepted the file, so only received is open). 503 COMMERCIAL_DRAIN_NOT_SCHEDULED while the background sender is not scheduled. commercial_billing.submit + a FRESH step-up, never an AI actor, Idempotency-Key required, no free text. 409 unless the submission is in doubt. Writes the row audit and an m41.claim.submit_reconciled event",
    body: M41ReconcileBodySchema,
    response: M41SubmissionViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "GET /api/v1/billing/commercial/ack-quarantine": {
    summary:
      "Held or resolved acknowledgment records in the authenticated actor's provider scope (commercial_billing.read). An optional providerEntityId narrows that scope; includeResolved returns processing history. Id, provider, reason, control number, clearinghouse stream, evidence-present flag, held/resolved time and resolution only. No patient data or event payload; newest first, bounded to 200. Read-audited as none",
    query: M41AckQuarantineListQuerySchema,
    response: M41AckQuarantineListResponseSchema,
  },
  "POST /api/v1/billing/commercial/ack-quarantine/replay": {
    summary:
      "Run the held-acknowledgment replay for ONE provider entity now instead of waiting for the next pull: each unresolved no_receipt, scope_mismatch or vendor_mismatch row is re-applied if its blocking condition has cleared, otherwise it stays held (past 45 days it is asked about once, then abandoned with an m41.claim.ack_abandoned event). Idempotent. commercial_billing.submit + provider scope + a FRESH step-up, never an AI actor, Idempotency-Key required",
    body: M41AckReplayBodySchema,
    response: M41AckReplayResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/billing/commercial/ack-quarantine/:id/resolve": {
    summary:
      "Close ONE unresolved quarantine row (the only exit for a `malformed` row, which keeps nothing to replay) with the resolution abandoned_operator and an m41.claim.ack_abandoned event naming the acting user. 404 for a row that is not this provider entity's; an already-closed row answers outcome already_resolved and publishes nothing. commercial_billing.submit + provider scope + a FRESH step-up, never an AI actor, Idempotency-Key required",
    params: M41AckResolveParamsSchema,
    body: M41AckResolveBodySchema,
    response: M41AckResolveResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/billing/commercial/ack-quarantine/abandon-foreign": {
    summary:
      "Close, now, the organization's held rows that belong to ANOTHER clearinghouse's stream than the bound one (abandoned_foreign_vendor, one m41.claim.ack_abandoned event each naming the acting user; bounded to 200 per call). Does nothing while no clearinghouse is bound. Needs an organization-wide billing scope (403 otherwise). commercial_billing.submit + a FRESH step-up, never an AI actor, Idempotency-Key required",
    body: M41AckAbandonForeignBodySchema,
    response: M41AckAbandonForeignResponseSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
  },
  "POST /api/v1/billing/commercial/claims/:id/submit": {
    summary:
      "Send a ready commercial claim through the platform clearinghouse (commercial_billing.submit + a FRESH step-up, as M23's filing actions; never an AI actor; Idempotency-Key required). The request only decides and records: 202 with a `queued` submission and an m41.claim.submit_requested event; the worker sends it, and the claim moves ready to submitted only when the transport has accepted the file. The same key replays the stored answer with 200 and `replayed: true`. The send gate refuses with 409 COMMERCIAL_SEND_REFUSED (503 when the transport is unbound, CH_NOT_WIRED), carrying every reason as a detail {code, message}; a refusal writes no submission and no event, so no job exists. 503 COMMERCIAL_DRAIN_NOT_SCHEDULED while the background sender is not scheduled (checked against the shared queue store, so it holds in a split API and worker deployment)",
    response: M41SubmissionViewSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 202,
  },
});

// M41 Billing - Commercial: eligibility (270/271) and enrollment (#724, ADR-0100 D4, D5).
import {
  CheckEligibilityBodySchema as M41CheckEligibilityBodySchema,
  CreateEnrollmentBodySchema as M41CreateEnrollmentBodySchema,
  EligibilityCheckResponseSchema as M41EligibilityCheckResponseSchema,
  EligibilityListResponseSchema as M41EligibilityListResponseSchema,
  EligibilityPolicyBodySchema as M41EligibilityPolicyBodySchema,
  EligibilityPolicyResponseSchema as M41EligibilityPolicyResponseSchema,
  EnrollmentListQuerySchema as M41EnrollmentListQuerySchema,
  EnrollmentListResponseSchema as M41EnrollmentListResponseSchema,
  EnrollmentReportListQuerySchema as M41EnrollmentReportListQuerySchema,
  EnrollmentReportListResponseSchema as M41EnrollmentReportListResponseSchema,
  EnrollmentReportResponseSchema as M41EnrollmentReportResponseSchema,
  EnrollmentResponseSchema as M41EnrollmentResponseSchema,
  LatestEligibilityResponseSchema as M41LatestEligibilityResponseSchema,
  LatestQuerySchema as M41LatestQuerySchema,
  PatchEnrollmentBodySchema as M41PatchEnrollmentBodySchema,
  PatientPlanQuerySchema as M41PatientPlanQuerySchema,
  ResolveEnrollmentReportBodySchema as M41ResolveEnrollmentReportBodySchema,
} from "../../apps/backend/src/modules/41-billing-commercial/routes/typebox";

Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/billing/commercial/eligibility/check": {
    summary:
      "Run a commercial 270/271 eligibility check through the platform clearinghouse (commercial_billing.write; provider entity and patient scope; Idempotency-Key required, and a repeat of the same key answers the stored result with `replayed: true` without a second send). The member id is read server side from the patient's coverage and is never in the request, the stored row, the response or a log. Refuses with a stable code and sends nothing: 503 CH_NOT_WIRED (no clearinghouse bound), 409 COMMERCIAL_PAYER_NOT_ROUTED (the bound clearinghouse has no payer id for the plan), 409 COMMERCIAL_PROVIDER_NOT_ENROLLED, 409 COMMERCIAL_PROVIDER_NPI_MISSING, 422 COMMERCIAL_COVERAGE_NOT_FOUND. A clearinghouse that cannot answer is 503 COMMERCIAL_ELIGIBILITY_UNAVAILABLE (nothing recorded). The response carries the plan's freshness verdict",
    body: M41CheckEligibilityBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M41EligibilityCheckResponseSchema,
  },
  "GET /api/v1/billing/commercial/eligibility": {
    summary:
      "A patient's commercial eligibility checks, newest first (commercial_billing.read; provider entity and patient scope, and only that provider entity's checks are returned; read-audited). Outcome and as-of date only: no member id, no 271 body",
    query: M41PatientPlanQuerySchema,
    response: M41EligibilityListResponseSchema,
  },
  "GET /api/v1/billing/commercial/eligibility/latest": {
    summary:
      "The newest check for a patient and plan plus the plan's freshness verdict (rule M41.ELIGIBILITY.FRESHNESS): missing or stale follows the plan's warn/block policy, a fresh inactive answer always blocks (commercial_billing.read; provider entity and patient scope; read-audited)",
    query: M41LatestQuerySchema,
    response: M41LatestEligibilityResponseSchema,
  },
  "PATCH /api/v1/billing/commercial/payer-plans/:id/eligibility-policy": {
    summary:
      "Set what stale or missing eligibility does for a plan: `warn` (default) or `block`, and how many days (1 to 365; default 30) make a check stale (commercial_billing.manage_enrollment + a fresh step-up, because relaxing it weakens a billing control; Idempotency-Key required)",
    body: M41EligibilityPolicyBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M41EligibilityPolicyResponseSchema,
  },
  "GET /api/v1/billing/commercial/enrollments": {
    summary:
      "A provider entity's enrollments with commercial payers on a clearinghouse (commercial_billing.read; provider entity scope)",
    query: M41EnrollmentListQuerySchema,
    response: M41EnrollmentListResponseSchema,
  },
  "POST /api/v1/billing/commercial/enrollments": {
    summary:
      "Record a provider entity's enrollment with a payer on a clearinghouse (commercial_billing.manage_enrollment + a fresh step-up; Idempotency-Key required). Only status `enrolled`, in effect on the day, lets a send through. 409 CONFLICT when the period overlaps another for the same provider entity, payer and clearinghouse; 422 when the payer is not an active commercial payer",
    body: M41CreateEnrollmentBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M41EnrollmentResponseSchema,
    status: 201,
  },
  "GET /api/v1/billing/commercial/enrollment-reports": {
    summary:
      "Advisory enrollment statuses a clearinghouse reported for a provider entity (Claim.MD webhook), newest first (commercial_billing.read; provider entity scope). A report never changes a send gate: staff apply it through the enrollments routes",
    query: M41EnrollmentReportListQuerySchema,
    response: M41EnrollmentReportListResponseSchema,
  },
  "POST /api/v1/billing/commercial/enrollment-reports/:id/resolve": {
    summary:
      "Close an enrollment report as applied (after the enrollment was recorded through the enrollments routes) or dismissed (commercial_billing.manage_enrollment; provider entity scope). Idempotent; 409 when it was already resolved the other way or superseded",
    body: M41ResolveEnrollmentReportBodySchema,
    response: M41EnrollmentReportResponseSchema,
  },
  "PATCH /api/v1/billing/commercial/enrollments/:id": {
    summary:
      "Change an enrollment's status, end date or evidence reference (commercial_billing.manage_enrollment + a fresh step-up; Idempotency-Key required). The body names the provider entity; an enrollment of another provider entity or tenant is a 404",
    body: M41PatchEnrollmentBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M41EnrollmentResponseSchema,
  },
});

// ── M34: a platform operator enters a tenant's onboarding data on its behalf (routes/platform/onboarding-data-routes.ts) ──
import {
  OnboardingLocationCreateRequest as M34OnboardingLocationCreateRequest,
  LocationDetailSchema as M34OnboardingLocationDetailSchema,
  OnboardingLocationListSchema as M34OnboardingLocationListSchema,
  OnboardingLocationPatchRequest as M34OnboardingLocationPatchRequest,
  OnboardingMacCredentialListSchema as M34OnboardingMacCredentialListSchema,
  OnboardingMacCredentialUpsertRequest as M34OnboardingMacCredentialUpsertRequest,
  OnboardingMacCredentialViewSchema as M34OnboardingMacCredentialViewSchema,
  OnboardingMedicaidCredentialIdSchema as M34OnboardingMedicaidCredentialIdSchema,
  OnboardingMedicaidCredentialListSchema as M34OnboardingMedicaidCredentialListSchema,
  OnboardingMedicaidCredentialUpsertRequest as M34OnboardingMedicaidCredentialUpsertRequest,
  OnboardingMemberListSchema as M34OnboardingMemberListSchema,
  OnboardingProviderEntityCreateRequest as M34OnboardingProviderEntityCreateRequest,
  ProviderEntityDetailSchema as M34OnboardingProviderEntityDetailSchema,
  OnboardingProviderEntityListSchema as M34OnboardingProviderEntityListSchema,
  OnboardingProviderEntityPatchRequest as M34OnboardingProviderEntityPatchRequest,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/platform/onboarding-data-typebox";

const M34_ONBOARDING_WRITE_NOTE =
  "tenant_onboarding_data.write_platform + the platform_ops role + a fresh step-up; Idempotency-Key and a `reason` (8-500 characters, recorded on the audit row beside the operator and the tenant) are required. Accepted only while the tenant is provisioning or onboarding (409 TENANT_NOT_ONBOARDING otherwise); an AI actor is refused";
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/platform/tenants/:orgSlug/members": {
    summary:
      "A tenant's ACTIVE staff, for assigning its compliance officer: membership id, display name, email and the role keys held (nothing else; read on the tenant's own RLS scope, audited; capped at 500). tenant_onboarding_data.read_platform + the platform_ops role",
    response: M34OnboardingMemberListSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/provider-entities": {
    summary:
      "A tenant's provider entities, on the tenant's own RLS scope (platform ops; read is audited; the tax id is never returned)",
    response: M34OnboardingProviderEntityListSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/provider-entities": {
    summary: `Create a provider entity for a tenant (CCN, NPI check digit, EIN sealed under the tenant's key and never returned; 503 TAX_ID_CIPHER_UNBOUND / TAX_ID_KEY_UNAVAILABLE until the key ring is bound) — ${M34_ONBOARDING_WRITE_NOTE}`,
    body: M34OnboardingProviderEntityCreateRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    response: M34OnboardingProviderEntityDetailSchema,
  },
  "PATCH /api/v1/platform/tenants/:orgSlug/provider-entities/:id": {
    summary: `Edit a tenant provider entity's names / iQIES id / billing address / lifecycle status; the CMS identity (CCN, NPI, tax id, fiscal year end) is immutable here — ${M34_ONBOARDING_WRITE_NOTE}`,
    body: M34OnboardingProviderEntityPatchRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingProviderEntityDetailSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/locations": {
    summary:
      "A tenant's service locations, on the tenant's own RLS scope (platform ops; read is audited)",
    response: M34OnboardingLocationListSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/locations": {
    summary: `Create a service location under one of the tenant's provider entities — ${M34_ONBOARDING_WRITE_NOTE}`,
    body: M34OnboardingLocationCreateRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    response: M34OnboardingLocationDetailSchema,
  },
  "PATCH /api/v1/platform/tenants/:orgSlug/locations/:id": {
    summary: `Edit a tenant service location's address / contact / timezone / lifecycle status — ${M34_ONBOARDING_WRITE_NOTE}`,
    body: M34OnboardingLocationPatchRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingLocationDetailSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/mac-credentials": {
    summary:
      "A tenant's MAC submitter credentials, masked (a hasSecret flag and the safe identifiers; the secret is never projected) — platform ops; read is audited",
    response: M34OnboardingMacCredentialListSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/mac-credentials": {
    summary: `Create (201) or version-checked update (200, If-Match) of a tenant's MAC credential; clientSecret is write-only and sealed under the tenant's key — ${M34_ONBOARDING_WRITE_NOTE}`,
    body: M34OnboardingMacCredentialUpsertRequest,
    headers: {
      ...IDEMPOTENCY_KEY_HEADER,
      "If-Match": {
        required: false,
        description:
          "The credential's current integer version; required to update an existing credential, absent on a first create.",
      },
    },
    status: 201,
    response: M34OnboardingMacCredentialViewSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/state-medicaid-credentials": {
    summary:
      "A tenant's state Medicaid trading-partner credentials, masked (presence flags only; no secret or key is ever projected) — platform ops; read is audited",
    response: M34OnboardingMedicaidCredentialListSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/state-medicaid-credentials": {
    summary: `Create or version-bump a tenant's state Medicaid trading-partner credential; clientSecret / sftpKey are write-only and sealed under the tenant's key (503 CREDENTIAL_CRYPTO_UNBOUND until the credential key is bound) — ${M34_ONBOARDING_WRITE_NOTE}`,
    body: M34OnboardingMedicaidCredentialUpsertRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    response: M34OnboardingMedicaidCredentialIdSchema,
  },
});

// ── ADR-0053 amendment 2026-11-06: the tenant's clearinghouse choice (M23 tenant routes + the M34 platform copy) ──
import {
  ClearinghouseConfigViewSchema as M23ClearinghouseConfigViewSchema,
  PutClearinghouseBodySchema as M23PutClearinghouseBodySchema,
  RecordBaaBodySchema as M23RecordBaaBodySchema,
  VerifyClearinghouseBodySchema as M23VerifyClearinghouseBodySchema,
  VerifyClearinghouseResponseSchema as M23VerifyClearinghouseResponseSchema,
} from "../../apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/typebox";
import {
  OnboardingBaaDocumentUploadRequest as M34OnboardingBaaDocumentUploadRequest,
  OnboardingBaaDocumentViewSchema as M34OnboardingBaaDocumentViewSchema,
  OnboardingBaaRevokeRequest as M34OnboardingBaaRevokeRequest,
  OnboardingBaaVerifyRequest as M34OnboardingBaaVerifyRequest,
  OnboardingClearinghousePutRequest as M34OnboardingClearinghousePutRequest,
  OnboardingClearinghouseReadSchema as M34OnboardingClearinghouseReadSchema,
  OnboardingClearinghouseReleaseResponseSchema as M34OnboardingClearinghouseReleaseResponseSchema,
  OnboardingClearinghouseVerifyRequest as M34OnboardingClearinghouseVerifyRequest,
  OnboardingClearinghouseVerifyResponseSchema as M34OnboardingClearinghouseVerifyResponseSchema,
  OnboardingClearinghouseViewSchema as M34OnboardingClearinghouseViewSchema,
  OnboardingClearinghouseWriteSchema as M34OnboardingClearinghouseWriteSchema,
  OnboardingNoticeFilingListSchema as M34OnboardingNoticeFilingListSchema,
  OnboardingNoticeWithdrawalViewSchema as M34OnboardingNoticeWithdrawalViewSchema,
  OnboardingReasonSchema as M34OnboardingReasonSchema,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/platform/onboarding-data-typebox";
import { EXTERNAL_NOTICE_FILING_LIST_CAP } from "../../packages/types/src/notice-filing-list";

const CLEARINGHOUSE_IF_MATCH_HEADERS = {
  ...IDEMPOTENCY_KEY_HEADER,
  "If-Match": {
    required: false,
    description:
      "The config's current integer version; required to change an existing config, absent on a first choice.",
  },
};
const M34_CLEARINGHOUSE_WRITE_NOTE =
  "tenant_clearinghouse.write_platform + the platform_ops role + a fresh step-up; Idempotency-Key and a `reason` (8-500 characters, recorded on the audit row beside the operator and the tenant) are required. Accepted only while the tenant is provisioning or onboarding (409 TENANT_NOT_ONBOARDING otherwise); an AI actor is refused";
const M34_CLEARINGHOUSE_PUT_NOTE = M34_CLEARINGHOUSE_WRITE_NOTE.replace(
  "Accepted only while the tenant is provisioning or onboarding (409 TENANT_NOT_ONBOARDING otherwise)",
  "Accepted only while the tenant is provisioning or onboarding (409 TENANT_NOT_ONBOARDING otherwise), except the switch out of outside that names a billing service mode (in the statuses named above)",
);
const M34_CLEARINGHOUSE_BAA_NOTE =
  "tenant_clearinghouse.verify_baa_platform (its own key) + the platform_ops role + a fresh step-up; Idempotency-Key and a `reason` (8-500 characters, recorded on the audit row beside the operator and the tenant) are required. NOT limited to an onboarding tenant (a live tenant that changed vendor needs it too); an AI actor is refused";
const M34_CLEARINGHOUSE_REVOKE_NOTE =
  "tenant_clearinghouse.revoke_baa_platform (its own key) + the platform_ops role + a fresh step-up; Idempotency-Key, If-Match and a closed `reasonCode` plus a `ticketRef` (no free text exists on this route) are required. NOT limited to an onboarding tenant (a live tenant is the point); an AI actor is refused; 10 revokes per operator (across every tenant) and 20 in all per ten minutes, answering 429 beyond that (the limiter fails open)";
const M34_CLEARINGHOUSE_RELEASE_NOTE =
  "tenant_clearinghouse.release_credential_platform (its own key) + the platform_ops role + a fresh step-up; Idempotency-Key and a `reason` (8-500 characters, recorded on the audit row beside the operator, the tenant and how many were released) are required. NOT limited to an onboarding tenant; an AI actor is refused";
const M34_NOTICE_WITHDRAW_NOTE =
  "tenant_notice_filing.withdraw_platform (its own key) + the platform_ops role + a fresh step-up; Idempotency-Key and a `reason` (8-500 characters, recorded on the audit row beside the operator, the tenant and the filed date withdrawn) are required. A tenant cannot do this, and a tenant's own cancel of a recorded notice is refused. NOT limited to an onboarding tenant; an AI actor is refused. The notice returns to its pre-record state (marker and filed date cleared, so it can be recorded or submitted again); a breach stamp the watchdog set is kept, the stamp a withdrawn LATE record wrote itself is cleared with it, and a NOTR's prior-election closure goes with the record";
const M34_NOTICE_WITHDRAW_HEADERS = {
  ...IDEMPOTENCY_KEY_HEADER,
  "If-Match": {
    required: true,
    description:
      "The `externalFiling.recordedAt` (UTC ISO timestamp) of the filing record the operator read from the notice; a record withdrawn and re-recorded since is refused with 409 NOTICE_FILING_RECORD_CHANGED, and a request without it with 428 IF_MATCH_REQUIRED; both put the record's current recordedAt in the error details (field currentRecordedAt), so the operator can retry.",
  },
};
const CLEARINGHOUSE_CHOICE_NOTE =
  "stedi or claimmd (ChartWarden transmits with the tenant's own sealed credential) or outside (the tenant bills outside ChartWarden). draft -> verified -> active; only an active stedi / claimmd config allows claims and eligibility work";
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/tenant/clearinghouse": {
    summary: `The organization's clearinghouse choice, masked (hasSecret; the credential is never returned; baa shows the tenant-held vendor BAA and whether an operator verified it) — ${CLEARINGHOUSE_CHOICE_NOTE}. billing.clearinghouse.read (org-level)`,
    response: M23ClearinghouseConfigViewSchema,
  },
  "PUT /api/v1/tenant/clearinghouse": {
    summary: `Choose the clearinghouse: create (201) or version-checked change (200, If-Match). The credential is write-only; any change (vendor, mode, or a credential rotation) restarts at draft for the new key and clears what the old one earned (a vendor change also voids the vendor BAA); vendor and mode lock (409 CLEARINGHOUSE_VENDOR_LOCKED) while a production submission is in flight or was sent in the last 90 days, except while a platform operator has revoked the vendor BAA (then the tenant may change vendor or mode or switch to outside, and the vendor it left no longer locks the next one), and a switch is refused while claims or submissions are queued (409 CLEARINGHOUSE_WORK_WAITING); a credential another organization holds (it stays held through that organization's switch to outside or a rotation, until a platform operator releases it), or the platform's own, is refused (409 CLEARINGHOUSE_ACCOUNT_IN_USE; the holder is never named; the tenant route allows 10 saves a minute per user); a tenant that bills outside ChartWarden cannot leave outside on its own while it has a pricing contract (409 CLEARINGHOUSE_OUTSIDE_SWITCH_REQUIRES_OPERATOR: the switch also sets its billing mode, which only a platform operator does); test mode is refused on a production deployment (422) — ${CLEARINGHOUSE_CHOICE_NOTE}. billing.clearinghouse.admin (org-level) + a fresh step-up; Idempotency-Key required; an AI actor is refused`,
    body: M23PutClearinghouseBodySchema,
    headers: CLEARINGHOUSE_IF_MATCH_HEADERS,
    status: 201,
    response: M23ClearinghouseConfigViewSchema,
  },
  "POST /api/v1/tenant/clearinghouse/baa": {
    summary:
      "Record the BAA the tenant holds with its own vendor account (held by the tenant, the effective date, a screened document reference; never patient information), pinned by If-Match to the clearinghouse version the administrator read. A platform operator verifies it; activation is refused (409 CLEARINGHOUSE_BAA_NOT_VERIFIED) until then. Re-recording a changed BAA voids its verification. Recording a BAA also clears a revocation by a platform operator (it is a new agreement, so it starts again at unverified; re-recording the same document counts, but the operator must then acknowledge that the document was revoked before). Leaving the vendor (a vendor change, or outside) clears it too. billing.clearinghouse.admin (org-level) + a fresh step-up; Idempotency-Key and If-Match required; an AI actor is refused",
    body: M23RecordBaaBodySchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
    response: M23ClearinghouseConfigViewSchema,
  },
  "POST /api/v1/tenant/clearinghouse/verify": {
    summary:
      "Verify the vendor connection, pinned by If-Match to the clearinghouse version the administrator read: a no-PHI connection test where the vendor has a safe probe (Claim.MD), an attestation with an evidence note and the confirmation that it names no patient information where it has none (Stedi). The vendor probe runs with no transaction open (409 CLEARINGHOUSE_CHANGED_DURING_VERIFY if the config moved meanwhile); 6 requests/min/user. A failed test is a 200 with the outcome and leaves the config at draft. billing.clearinghouse.admin (org-level) + a fresh step-up; Idempotency-Key and If-Match required",
    body: M23VerifyClearinghouseBodySchema,
    headers: IDEMPOTENCY_AND_IF_MATCH_HEADERS,
    response: M23VerifyClearinghouseResponseSchema,
  },
  "POST /api/v1/tenant/clearinghouse/activate": {
    summary:
      "Activate a verified config: claims and eligibility work is then allowed (409 CLEARINGHOUSE_NOT_VERIFIED before verification, 409 CLEARINGHOUSE_BAA_NOT_VERIFIED until an operator verified the vendor BAA, 409 CLEARINGHOUSE_BAA_REVOKED while an operator's revocation of it stands; idempotent once active). billing.clearinghouse.admin (org-level) + a fresh step-up; Idempotency-Key required",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M23ClearinghouseConfigViewSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/clearinghouse": {
    summary:
      "A tenant's clearinghouse choice, masked (hasSecret; the credential is never returned), and whether the tenant holds a pricing contract that is not canceled (hasContract: the server's answer to whether a switch out of outside also takes a billing mode) — platform ops; read is audited. 503 CLEARINGHOUSE_CONTRACT_UNAVAILABLE when the contract cannot be read",
    response: M34OnboardingClearinghouseReadSchema,
  },
  "PUT /api/v1/platform/tenants/:orgSlug/clearinghouse": {
    summary: `Choose a tenant's clearinghouse on its behalf: create (201) or version-checked change (200, If-Match); the credential is write-only and sealed under the tenant's key, and a credential another organization holds (until a platform operator releases it), or the platform's own, is refused (409 CLEARINGHOUSE_ACCOUNT_IN_USE; the holder is never named; the route allows 10 saves a minute per operator and tenant, and answers 503 when its limiter is unavailable) — ${CLEARINGHOUSE_CHOICE_NOTE}. Moving a tenant that has a contract OUT of outside to a vendor requires \`billingServiceMode\` (422 BILLING_SERVICE_MODE_REQUIRED): the mode is set first through the pricing path and put back if the vendor change fails; the field is refused (422 BILLING_SERVICE_MODE_NOT_APPLICABLE) on any other write. A body that names the mode also needs the pricing key subscription.onboard_platform (403 without it). That switch is the one write on this route accepted outside onboarding, and only while the tenant is provisioning, onboarding, active, at risk or suspended (409 TENANT_NOT_ONBOARDING for any other status: offboarding, final export pending, retained, being destroyed, destroyed, sign-up intent; the status is read before the billing mode is written, and a refusal that cannot be audited is 503 ONBOARDING_AUDIT_UNAVAILABLE); every other write on this route is onboarding-only. Every refusal that can be foreseen (the plan, the body's rules, the If-Match, the locks, the credential) is made BEFORE the mode is written; after the vendor commits the mode is asked for again (idempotent), and once more if that fails; if it still cannot be confirmed the answer carries billingModeConfirmed: false and the vendor change stands (read the contract and set the mode if it is not the one chosen). If the vendor's commit fails without a definite answer from the database the vendor is read again before the mode is undone: saved, the switch stands; not saved, the mode goes back to none; unreadable, the mode is left as set and the answer is 503 CLEARINGHOUSE_SWITCH_OUTCOME_UNKNOWN (and a commit the server gave up on can still land after the read-back saw outside, leaving a vendor with the mode put back to none: after any failed switch, read the tenant's clearinghouse and contract). ${M34_CLEARINGHOUSE_PUT_NOTE}`,
    body: M34OnboardingClearinghousePutRequest,
    headers: CLEARINGHOUSE_IF_MATCH_HEADERS,
    status: 201,
    response: M34OnboardingClearinghouseWriteSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/clearinghouse/verify": {
    summary: `Verify a tenant's clearinghouse connection (a no-PHI connection test for Claim.MD, an attestation with evidence for Stedi). ${M34_CLEARINGHOUSE_WRITE_NOTE}`,
    body: M34OnboardingClearinghouseVerifyRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingClearinghouseVerifyResponseSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/clearinghouse/baa/verify": {
    summary: `Verify the vendor BAA the tenant recorded for its own clearinghouse account (409 CLEARINGHOUSE_BAA_NOT_RECORDED if it has not; idempotent). A record whose document is the one a platform operator revoked before (the platform view's baa.previousRevocation.sameDocument) is refused with 409 CLEARINGHOUSE_BAA_PREVIOUSLY_REVOKED unless the request carries acknowledgePreviousRevocation: true; the audit row then records the supersession and the earlier revocation's time; a BAA that is currently revoked is refused with 409 CLEARINGHOUSE_BAA_REVOKED. Pinned to the record the operator read: If-Match is that record's baa.recordedAt, required (428), and a record the tenant changed since is a 409 CLEARINGHOUSE_BAA_CHANGED; the audit row names the document reference and effective date verified. ${M34_CLEARINGHOUSE_BAA_NOTE}`,
    body: M34OnboardingBaaVerifyRequest,
    headers: {
      ...IDEMPOTENCY_KEY_HEADER,
      "If-Match": {
        required: true,
        description:
          "The `baa.recordedAt` (UTC ISO timestamp) of the BAA record the operator read from the clearinghouse view; a changed record is refused with 409 CLEARINGHOUSE_BAA_CHANGED.",
      },
    },
    response: M34OnboardingClearinghouseViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/clearinghouse/baa/revoke": {
    summary: `Revoke the vendor BAA the tenant recorded for its own clearinghouse account (the vendor ended it). In ONE transaction under the tenant's own scope the verification is voided, a live config leaves active (it becomes verified, as when a changed BAA is re-recorded), the audit row is written and the tenant is told (the outbox event m23.tenant_clearinghouse.baa_revoked becomes an alert to its billing, compliance and org administrators and a platform-ops notice, carrying ids, the closed code and counts of attempts still in flight or sent in the response window and of queued claims). Its claims, NOE, NOTR and transfer notices are then held and its acknowledgment (999/277CA) and 835 pulls skip, with a once-a-day alert while responses may still be owed, until the tenant records a new BAA, an operator verifies it and the tenant activates the config again; no new job or tick starts after the commit, and a job already past its pre-flight finishes (an M41 drain stops at the next row). While revoked, baa/verify and activate are refused with 409 CLEARINGHOUSE_BAA_REVOKED, the claims gate answers 402 clearinghouse_baa_revoked, and the tenant (never the operator) may change vendor or mode or switch to outside although production traffic is recent (it is not locked by 409 CLEARINGHOUSE_VENDOR_LOCKED); once it has left the revoked vendor, that vendor's attempts no longer lock the next one. The tenant clears the revocation by recording a new BAA or by leaving the vendor. NO free text: the body is a closed reasonCode (vendor_terminated, account_closed, baa_expired, other) and a ticketRef such as SEC-42; the audit row and the BAA record carry only those, and the tenant's own view shows the code and the time but never the ticket. Pinned to the record the operator read: If-Match is that record's baa.recordedAt, required (428), and a record the tenant changed since is a 409 CLEARINGHOUSE_BAA_CHANGED; 409 CLEARINGHOUSE_BAA_NOT_RECORDED when none was recorded, 409 CLEARINGHOUSE_BAA_REVOKED when it is already revoked, 422 CLEARINGHOUSE_BAA_NOT_APPLICABLE for outside, 503 CLEARINGHOUSE_OUTBOX_UNBOUND when the outbox is not bound. The write touches only the BAA and status columns, so it works whatever the state of the credential or the encryption key (a row sealed before migration 1434 loses its credential with the BAA). A revoke is not an expiry: nothing ends a BAA by itself and no vendor signal reaches ChartWarden. ${M34_CLEARINGHOUSE_REVOKE_NOTE}`,
    body: M34OnboardingBaaRevokeRequest,
    headers: {
      ...IDEMPOTENCY_KEY_HEADER,
      "If-Match": {
        required: true,
        description:
          "The `baa.recordedAt` (UTC ISO timestamp) of the BAA record the operator read from the clearinghouse view; a changed record is refused with 409 CLEARINGHOUSE_BAA_CHANGED.",
      },
    },
    response: M34OnboardingClearinghouseViewSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/notice-filings": {
    summary: `The NOEs and NOTRs a tenant recorded as filed outside ChartWarden, newest record first (capped at ${EXTERNAL_NOTICE_FILING_LIST_CAP}, \`truncated\` says so): notice kind and id, its state, deadline and breach dates, the date the tenant filed and the \`recordedAt\` a withdrawal must pin with If-Match; no patient, admission or control number. An audited read on the tenant's own RLS scope (the row names the operator and the count of NOEs and NOTRs shown, never which records), not gated on its onboarding status. A notice id with its dates identifies a patient's record, so this read takes the notice-filing key, not the generic onboarding read key: tenant_notice_filing.withdraw_platform + the platform_ops role`,
    response: M34OnboardingNoticeFilingListSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/clearinghouse/credentials/release": {
    summary: `Release every clearinghouse credential the tenant still holds except its current one, so another organization may seal it (an account moved to a new organization, a key retired by a rotation). A credential stays reserved to the tenant through a switch to outside and a rotation until this runs; refused with 409 CLEARINGHOUSE_RESPONSES_PENDING while the tenant has a production submission in flight or sent one in the last 90 days, and 409 CLEARINGHOUSE_NOT_CONFIGURED when it never chose. The reason is recorded as given on the tenant's own audit trail, which the tenant can read: give a ticket reference only, never the name of the organization an account moved to. ${M34_CLEARINGHOUSE_RELEASE_NOTE}`,
    body: M34OnboardingReasonSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingClearinghouseReleaseResponseSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/noe-records/:id/withdraw-external-filing": {
    summary: `Withdraw the "filed outside ChartWarden" record of a tenant's NOE (409 NOTICE_NOT_FILED_EXTERNALLY when none is recorded, 409 NOTICE_FILING_RECORD_CHANGED for a stale If-Match, 428 IF_MATCH_REQUIRED for none; the last two carry the record's current recordedAt in the error details as {field: "currentRecordedAt", message: <timestamp>}, the value to retry with). ${M34_NOTICE_WITHDRAW_NOTE}`,
    body: M34OnboardingReasonSchema,
    headers: M34_NOTICE_WITHDRAW_HEADERS,
    response: M34OnboardingNoticeWithdrawalViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/notr-records/:id/withdraw-external-filing": {
    summary: `Withdraw the "filed outside ChartWarden" record of a tenant's NOTR, which reopens the prior election that record closed (409 NOTICE_NOT_FILED_EXTERNALLY when none is recorded, 409 NOTICE_FILING_RECORD_CHANGED for a stale If-Match, 428 IF_MATCH_REQUIRED for none; the last two carry the record's current recordedAt in the error details as {field: "currentRecordedAt", message: <timestamp>}, the value to retry with). ${M34_NOTICE_WITHDRAW_NOTE}`,
    body: M34OnboardingReasonSchema,
    headers: M34_NOTICE_WITHDRAW_HEADERS,
    response: M34OnboardingNoticeWithdrawalViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/baa-document": {
    summary:
      "Upload the signed business associate agreement for a tenant that is onboarding (wizard step 3) or live (a renewal), through the documents module's own pipeline: size (10 MiB), type allowlist, magic bytes, the malware scan where one is bound, the tenant's bucket. The document is filed on the TENANT's RLS scope under the one kind this route files (tenant_baa); the body names no kind, patient or title, and nothing is read back or listed. The response carries the document id (what the BAA register row's `documentId` links) and the server-computed type, size and SHA-256. 409 TENANT_NOT_ONBOARDING unless the tenant is provisioning, onboarding, active, at risk or suspended (never once it is offboarding or later); 413 BAA_UPLOAD_TOO_LARGE past the size cap; 415 for a type or content mismatch, 422 for a size, bad base64 or a scanner verdict, 503 when no object store is configured. tenant_baa_document.upload_platform (its own key, not documents.upload) + the platform_baa_steward role + a fresh step-up; Idempotency-Key and a `reason` (8-500 characters, recorded on the audit row beside the operator, the tenant and the document id and digest) are required; an AI actor is refused. A successful upload voids a pending go-live attestation like any other onboarding data write",
    body: M34OnboardingBaaDocumentUploadRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    response: M34OnboardingBaaDocumentViewSchema,
  },
});

// ── Claim.MD ERA recovery (platform ops) ──────────────────────────────────────────────────────────────────
import { ClaimMdEraRecoveryBodySchema as M25ClaimMdEraRecoveryBodySchema } from "../../apps/backend/src/bootstrap/routes/ops-claimmd-era-recovery";

Object.assign(ROUTE_ENRICHMENTS, {
  "POST /api/v1/ops/claimmd/eras/:inboxId/recovery": {
    summary:
      "Requeue one stuck Claim.MD ERA at a named stage (platform operator role + billing.rule_config.platform_admin + platform scope + a fresh step-up). Optimistic on expectedState/expectedVersion: a stale action is a 409",
    body: M25ClaimMdEraRecoveryBodySchema,
  },
});

// ── tenant onboarding slice 4 (ADR-0111): the tenant's DoseSpot clinic registration (M12 tenant routes + the M34 platform copy) ──
import {
  ClinicConfigViewSchema as M12ClinicConfigViewSchema,
  ConfirmPractitionerLinkBodySchema as M12ConfirmPractitionerLinkBodySchema,
  EnrollPrescriberVendorBodySchema as M12EnrollPrescriberVendorBodySchema,
  PractitionerLinkViewSchema as M12PractitionerLinkViewSchema,
  PrescriberVendorEnrollmentViewSchema as M12PrescriberVendorEnrollmentViewSchema,
  PutClinicBodySchema as M12PutClinicBodySchema,
  ResolveHeldTransmissionBodySchema as M12ResolveHeldTransmissionBodySchema,
  ResolveHeldTransmissionResponseSchema as M12ResolveHeldTransmissionResponseSchema,
  VerifyClinicResponseSchema as M12VerifyClinicResponseSchema,
} from "../../apps/backend/src/modules/12-dosespot/tenant-config/typebox";
import {
  OnboardingDoseSpotEnrollRequest as M34OnboardingDoseSpotEnrollRequest,
  OnboardingDoseSpotEnrollViewSchema as M34OnboardingDoseSpotEnrollViewSchema,
  OnboardingDoseSpotPrescriberListSchema as M34OnboardingDoseSpotPrescriberListSchema,
  OnboardingDoseSpotPutRequest as M34OnboardingDoseSpotPutRequest,
  OnboardingDoseSpotVerifyResponseSchema as M34OnboardingDoseSpotVerifyResponseSchema,
  OnboardingDoseSpotViewSchema as M34OnboardingDoseSpotViewSchema,
} from "../../apps/backend/src/modules/34-saas-tenant-platform/routes/platform/onboarding-dosespot-typebox";

const DOSESPOT_IF_MATCH_HEADERS = {
  ...IDEMPOTENCY_KEY_HEADER,
  "If-Match": {
    required: false,
    description:
      "The registration's current integer version; required to change an existing registration, absent on a first save.",
  },
};
const DOSESPOT_FLOW_NOTE =
  "draft -> registered -> verified -> active: only an ACTIVE registration transmits (an org with no registration of its own keeps its DOSESPOT_TENANT_CONFIGS env entry, if it has one; a registration that exists is served by itself alone). The clinic key (and a Subscription-Key) are write-only, sealed under the tenant's own key and never returned";
const M34_DOSESPOT_WRITE_NOTE =
  "tenant_dosespot.write_platform + the platform_ops role + a fresh step-up; Idempotency-Key and a `reason` (8-500 characters, recorded on the audit row beside the operator and the tenant) are required. Accepted only while the tenant is provisioning or onboarding (409 TENANT_NOT_ONBOARDING otherwise; deactivate is the one exception); an AI actor is refused";
Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/tenant/dosespot": {
    summary: `The organization's DoseSpot registration, masked (hasSecret; no credential is ever returned; prescribersEnrolled and queuedTransmissions are shown, neither gates anything) — ${DOSESPOT_FLOW_NOTE}. prescribing.clinic.read (org-level)`,
    response: M12ClinicConfigViewSchema,
  },
  "PUT /api/v1/tenant/dosespot": {
    summary: `Save the DoseSpot registration: create (201) or version-checked change (200, If-Match). Complete input is \`registered\`, incomplete stays \`draft\` (save and resume); ANY change to the environment, clinic, clinician or a key sends the row back and clears the test and activation (a change of environment or clinic also drops the stored key). The environment is a name, never a URL. A tenant administrator cannot introduce a Subscription-Key (422 DOSESPOT_SUBSCRIPTION_KEY_PLATFORM_ONLY) but may rotate one platform support set — ${DOSESPOT_FLOW_NOTE}. prescribing.clinic.admin (org-level) + a fresh step-up; Idempotency-Key required; an AI actor is refused`,
    body: M12PutClinicBodySchema,
    headers: DOSESPOT_IF_MATCH_HEADERS,
    status: 201,
    response: M12ClinicConfigViewSchema,
  },
  "POST /api/v1/tenant/dosespot/verify": {
    summary:
      "Test the DoseSpot connection: one service-clinician token mint with the stored credential, no patient data. The probe runs with no transaction open (409 DOSESPOT_CHANGED_DURING_VERIFY if the registration moved meanwhile); 6 requests/min/user. A failed test is a 200 with the outcome (credential_rejected or unreachable) and leaves the status where it was; production is refused (409 DOSESPOT_PRODUCTION_NOT_ENABLED) until the platform enables it. prescribing.clinic.admin (org-level) + a fresh step-up; Idempotency-Key required",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M12VerifyClinicResponseSchema,
  },
  "POST /api/v1/tenant/dosespot/activate": {
    summary:
      "Activate a verified registration: e-prescribing then transmits for the organization (409 DOSESPOT_NOT_VERIFIED before a passed test; production only when the platform enabled it; idempotent once active). prescribing.clinic.admin (org-level) + a fresh step-up; Idempotency-Key required",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M12ClinicConfigViewSchema,
  },
  "POST /api/v1/tenant/dosespot/deactivate": {
    summary:
      "Take an active registration out of service (back to verified; the credential is unchanged, so no new test is owed). Newly signed orders then activate locally and queued ones wait. prescribing.clinic.admin (org-level) + a fresh step-up; Idempotency-Key required",
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M12ClinicConfigViewSchema,
  },
  "POST /api/v1/admin/dosespot-prescribers/:membershipId/dosespot-enrollment": {
    summary:
      "Register a roster prescriber with DoseSpot and record the vendor's id (the link transmission sends under). Needs a verified or active registration (409 DOSESPOT_NOT_READY) and a membership of this organization (404). The body is empty: the NPI and legal name are NEVER taken from the caller (a typed npi, firstName or lastName is a 422) but derived from the physician record the prescriber roster links the member to (409 DOSESPOT_PRACTITIONER_NOT_LINKED / _NOT_ACTIVE / _NPI_MISSING / _NAME_MISSING, 422 DOSESPOT_NPI_INVALID by its check digit), and cross-checked against NPPES (409 DOSESPOT_NPPES_MISMATCH when NPPES lists an organization, a deactivated provider or another surname; a production registration also needs NPPES to list the NPI, 409 DOSESPOT_NPPES_UNVERIFIED); idempotent for a prescriber already linked; never reinstates a revoked prescriber (409 DOSESPOT_PRESCRIBER_REVOKED); a second enrolment in flight is 409 DOSESPOT_ENROLLMENT_IN_PROGRESS; the prescriber must first have confirmed the linked record themself (409 DOSESPOT_PRACTITIONER_UNCONFIRMED); a roster re-link while it ran is 409 DOSESPOT_ROSTER_CHANGED; a registration move to another clinic while the vendor call ran is 409 DOSESPOT_REGISTRATION_MOVED (nothing is linked: enrol again under the new registration); a 2xx DoseSpot accepted but did not confirm is 502 DOSESPOT_ENROLLMENT_UNCONFIRMED (the claim is kept: the clinician may exist); the vendor call runs with no transaction open. Never starts EPCS or IAL2. prescribing.admin.roster + a fresh step-up; Idempotency-Key required; an AI actor is refused",
    body: M12EnrollPrescriberVendorBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M12PrescriberVendorEnrollmentViewSchema,
  },
  "GET /api/v1/me/dosespot-prescriber-link": {
    summary:
      "The signed-in prescriber's OWN link: the physician record the prescriber roster linked them to, shown with its name and NPI (public provider data), and whether they have confirmed it. prescribing.sign; the session's membership selects the roster row",
    response: M12PractitionerLinkViewSchema,
  },
  "POST /api/v1/me/dosespot-prescriber-link/confirm": {
    summary:
      "The prescriber confirms, from their own account, that the physician record the roster linked them to is theirs. Pinned to the link and NPI they were shown (409 DOSESPOT_ROSTER_CHANGED if either moved); a link the member made themself cannot be confirmed by them (409 DOSESPOT_LINK_SELF_CONFIRM: another roster administrator must link them), nor can a link whose maker was never recorded (409 DOSESPOT_LINK_MAKER_UNKNOWN: a roster administrator must link them again), and the enrolment refuses a link whose linker is its confirmer; 409 DOSESPOT_PRACTITIONER_NOT_LINKED when they are not on the roster, _NOT_ACTIVE / _NPI_MISSING / DOSESPOT_NPPES_MISMATCH when the record cannot vouch. Never on behalf of another member and no platform route exists. The DoseSpot enrolment, on both lanes, is refused (409 DOSESPOT_PRACTITIONER_UNCONFIRMED) until a confirmation matches the current link. prescribing.sign + a fresh step-up; Idempotency-Key required; an AI actor is refused",
    body: M12ConfirmPractitionerLinkBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M12PractitionerLinkViewSchema,
  },
  "POST /api/v1/medication-orders/:id/resolve-held-transmission": {
    summary:
      "An organization administrator resolves a medication order HELD because DoseSpot may have acted on its NewRx call but did not confirm the outcome (an unreadable or id-less 2xx, a lost send answer, or a send answered with a 5xx other than 503; the order is in flight and its transmission is marked unconfirmed_outcome; while it is held no worker fails, retries or re-sends it, though the slow original call's own late answer can still end the hold). Check the prescriber's DoseSpot account, then say `sent` (with the DoseSpot prescription id: the order becomes transmitted and the status poll follows it as for any transmitted order) or `not_sent` (the order becomes transmission_failed and the prescriber retransmits it; it is never re-sent). Accepted only while the order is still held, under a row lock (409 DOSESPOT_TRANSMISSION_NOT_HELD otherwise, including a second resolution); `sent` without an id is 422 DOSESPOT_PRESCRIPTION_ID_REQUIRED, `not_sent` with one is 422 DOSESPOT_PRESCRIPTION_ID_UNEXPECTED, and an id another order of the organization already carries is 409 DOSESPOT_PRESCRIPTION_ID_IN_USE (webhooks bind by it); a reason that is under 10 characters once trimmed (it passed the request schema's length only because it was padded with whitespace) is 422 DOSESPOT_REASON_REQUIRED, while one under 10 characters as sent, or nothing but whitespace, is already a 400 from the request schema; an order of another organization is 404. The reason is kept on the transmission record, never in an event or an audit entry. prescribing.clinic.admin + a fresh step-up; Idempotency-Key required; an AI actor is refused",
    body: M12ResolveHeldTransmissionBodySchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M12ResolveHeldTransmissionResponseSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/dosespot": {
    summary:
      "A tenant's DoseSpot registration, masked (hasSecret; no credential is ever returned) — platform ops; read is audited",
    response: M34OnboardingDoseSpotViewSchema,
  },
  "PUT /api/v1/platform/tenants/:orgSlug/dosespot": {
    summary: `Register a tenant's DoseSpot clinic on its behalf: create (201) or version-checked change (200, If-Match). Platform support may set the clinic's own Subscription-Key; ${DOSESPOT_FLOW_NOTE}. ${M34_DOSESPOT_WRITE_NOTE}`,
    body: M34OnboardingDoseSpotPutRequest,
    headers: DOSESPOT_IF_MATCH_HEADERS,
    status: 201,
    response: M34OnboardingDoseSpotViewSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/dosespot/verify": {
    summary: `Test a tenant's DoseSpot connection (a no-PHI token mint; a failed test is a 200 with the outcome); 6 requests/min per target tenant. ${M34_DOSESPOT_WRITE_NOTE}`,
    body: M34OnboardingReasonSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingDoseSpotVerifyResponseSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/dosespot/deactivate": {
    summary: `Take a tenant's active DoseSpot registration out of service (back to verified). NOT limited to an onboarding tenant: a live tenant needs it too. tenant_dosespot.write_platform + the platform_ops role + a fresh step-up; Idempotency-Key and a \`reason\` are required; an AI actor is refused`,
    body: M34OnboardingReasonSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingDoseSpotViewSchema,
  },
  "GET /api/v1/platform/tenants/:orgSlug/dosespot/prescribers": {
    summary:
      "A tenant's prescriber roster and whether each prescriber is linked to DoseSpot (no NPI, no DEA number, no vendor id) — platform ops; read is audited",
    response: M34OnboardingDoseSpotPrescriberListSchema,
  },
  "POST /api/v1/platform/tenants/:orgSlug/dosespot/prescribers/:membershipId/enroll": {
    summary: `Register a roster prescriber with DoseSpot on the tenant's behalf and record the vendor's id (409 DOSESPOT_NOT_READY until the registration is verified or active; the NPI and legal name are derived from the physician record the roster links the member to and cross-checked against NPPES, never typed, so the body is the reason alone, and the prescriber must have confirmed that link themself (the roster list shows linkConfirmed; the operator cannot confirm for them): see the tenant route for the 409/422 codes; idempotent for a linked prescriber; never starts EPCS). ${M34_DOSESPOT_WRITE_NOTE}`,
    body: M34OnboardingDoseSpotEnrollRequest,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M34OnboardingDoseSpotEnrollViewSchema,
  },
  "GET /api/v1/billing/claims/in-doubt-submissions": {
    summary: "List Medicare submissions whose transport outcome requires investigation",
    query: M23InDoubtSubmissionListQuerySchema,
    response: M23InDoubtSubmissionListResponseSchema,
  },
  "GET /api/v1/billing/commercial/submissions/in-doubt": {
    summary: "List commercial submissions whose transport outcome requires investigation",
    query: M41InDoubtSubmissionListQuerySchema,
    response: M41InDoubtSubmissionListResponseSchema,
  },
  "GET /api/v1/billing/operations/investigations": {
    summary:
      "List billing operations investigations within the caller's authorized provider-entity scope",
    query: M25BillingOperationsInvestigationListQuerySchema,
    response: M25BillingOperationsInvestigationListSchema,
  },
  "GET /api/v1/billing/operations/investigations/investigators": {
    summary: "List eligible investigators for a billing submission",
    query: M25BillingOperationsInvestigatorQuerySchema,
    response: M25BillingOperationsInvestigatorsSchema,
  },
  "POST /api/v1/billing/operations/investigations": {
    summary: "Open a billing operations investigation for a durable submission attempt",
    body: M25BillingOperationsInvestigationSourceSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    status: 201,
    response: M25BillingOperationsInvestigationSchema,
  },
  "GET /api/v1/billing/operations/investigations/:id": {
    summary: "Read a billing operations investigation and its source evidence",
    response: M25BillingOperationsInvestigationDetailSchema,
  },
  "POST /api/v1/billing/operations/investigations/:id/assignment": {
    summary: "Assign or unassign a billing operations investigation",
    body: M25BillingOperationsInvestigationAssignmentSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M25BillingOperationsInvestigationSchema,
  },
  "POST /api/v1/billing/operations/investigations/:id/notes": {
    summary: "Add an operator note to a billing operations investigation",
    body: M25BillingOperationsInvestigationNoteSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M25BillingOperationsInvestigationNoteResultSchema,
  },
  "POST /api/v1/billing/operations/investigations/:id/transitions": {
    summary: "Transition a billing operations investigation",
    body: M25BillingOperationsInvestigationTransitionSchema,
    headers: IDEMPOTENCY_KEY_HEADER,
    response: M25BillingOperationsInvestigationSchema,
  },
  "GET /api/v1/billing/commercial/claims/:id/payment-reconciliation": {
    summary:
      "Read the commercial claim's remittance reconciliation within the caller's claim caseload",
    response: M41PaymentReconciliationResponseSchema,
  },
  "GET /api/v1/messaging/death-boards/:boardId/notifications": {
    summary: "List the death notifications for a visible coordination board",
    response: M36DeathNotificationListResponseSchema,
  },
  "POST /api/v1/messaging/death-notifications/:notificationId/ack": {
    summary: "Explicitly acknowledge receipt of a death notification",
    response: M36DeathNotificationResponseSchema,
  },
  "POST /api/v1/messaging/death-boards/:boardId/funeral-home": {
    summary: "Send the selected funeral home a BAA-gated death notification",
    body: M36SendFuneralHomeBodySchema,
    response: M36FuneralHomeSendResponseSchema,
  },
  "GET /api/v1/ops/claimmd/eras/:inboxId/recovery-preflight": {
    summary: "Assess whether one Claim.MD ERA is eligible for a recovery simulation",
    query: OpsClaimMdRecoveryReadinessQuerySchema,
    response: OpsClaimMdRecoveryReadinessResponseSchema,
  },
  "POST /api/v1/ops/claimmd/eras/:inboxId/recovery-dry-run": {
    summary: "Simulate Claim.MD ERA recovery readiness without mutating source state",
    query: OpsClaimMdRecoveryReadinessQuerySchema,
    response: OpsClaimMdRecoveryReadinessResponseSchema,
  },
  "GET /api/v1/ops/claimmd/observability": {
    summary: "Read bounded central Claim.MD account operational evidence",
    response: OpsClaimMdObservabilityResponseSchema,
  },
  "GET /api/v1/remittance/claimmd-operational-health": {
    summary: "Read tenant-safe Claim.MD remittance staging health",
    query: M25ClaimMdOperationalHealthQuerySchema,
    response: M25ClaimMdOperationalHealthResponseSchema,
  },
  "GET /api/v1/remittance/revenue-cycle-summary": {
    summary: "Read the M25 source-backed revenue-cycle summary",
    query: M25RevenueCycleSummaryQuerySchema,
    response: M25RevenueCycleSummaryResponseSchema,
  },
});

Object.assign(ROUTE_ENRICHMENTS, {
  "GET /api/v1/billing/claims/:id/837i/synthetic-preview": {
    summary:
      "Download a local synthetic institutional 837I preview for an isolated billing-preparation claim; this route never queues or transmits a claim",
    response: Type.String(),
    responseContentType: "application/edi-x12",
  },
});
