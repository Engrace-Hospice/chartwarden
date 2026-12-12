// @chartwarden/auth · identity (M2 — Identity & Org). Owned per module-manifest.ts codePath
// `packages/auth/src/identity`. Better Auth integration lands in M2-T01 (see ./auth);
// the session-class taxonomy + lifecycle (M2-T03) in ./session-classes; the published
// cross-module seams (M2-T07) in ./session-seam + ./auditor-session.

export {
  type NewTotpEnrolment,
  RECOVERY_CODE_COUNT,
  TOTP_PERIOD_SEC,
  type TotpSecretOptions,
  type TotpStepResult,
  createTotpEnrolment,
  generateRecoveryCodes,
  hashRecoveryCode,
  matchTotpStep,
  normalizeRecoveryCode,
  recoveryCodeMatches,
  totpStepStart,
} from "./auditor-second-factor";
export {
  type AuditorMagicLinkIssuer,
  type AuditorSessionMintInput,
  createAuditorSessionMinter,
  createInMemoryAuditorMagicLinkIssuer,
} from "./auditor-session";
export {
  type AuditorIssuerAuth,
  type AuditorIssuerAuthContext,
  AuditorSessionIssueError,
  type AuditorSessionIssuer,
  type IssueAuditorSessionInput,
  type IssuedAuditorSession,
  createAuditorSessionIssuer,
  signSessionCookieValue,
} from "./auditor-session-issuer";
export {
  INVITE_TOKEN_HEADER,
  type IdentityAuth,
  type IdentityAuthDb,
  type IdentityAuthOptions,
  type ResetPasswordSender,
  createIdentityAuth,
  resolveMobileAuthOrigins,
  resolvePasskeyOrigins,
  resolvePasskeyRpId,
  resolveSignUpRequiresInvite,
  resolveTrustedOrigins,
  resolveWebTrustedOrigins,
} from "./auth";
export {
  AUTH_AUDIT_EVENTS,
  type AuthAuditActor,
  type AuthAuditEvent,
  type AuthAuditEventType,
  type AuthAuditSink,
  FACTOR_MUTATION_PATHS,
  buildAuthAuditEvent,
  buildPasswordResetEvent,
  ipPrefixOf,
} from "./auth-audit";
export {
  type CredentialAdminCapableAuth,
  type IdentityCredentialAdmin,
  type ProvisionIdentityCredentialInput,
  RESERVED_USERNAMES,
  USERNAME_PATTERN,
  createIdentityCredentialAdmin,
  credentialAdminPlugin,
  isAllowedUsername,
  normalizeUsername,
} from "./credential-admin";
export {
  CREDENTIAL_THROTTLE_POLICY,
  type CredentialOutcome,
  type CredentialThrottle,
  CredentialThrottleError,
  type CredentialThrottlePolicy,
  type FailedLoginStore,
  createCredentialThrottle,
  createInMemoryFailedLoginStore,
  credentialKey,
  isGuardedSignInPath,
  outcomeOfStatus,
  usernameFromBody,
} from "./credential-throttle";
export {
  type DeviceAttestationRow,
  type SessionRow,
  createDbSessionContextStore,
  liveDeviceAttestation,
  toSessionContextRecord,
} from "./db-session-store";
export {
  type EmailMessage,
  type EmailTransport,
  createConsoleEmailTransport,
  createNoopEmailTransport,
} from "./email-transport";
// GAP-115 follow-up — the server-only session mint behind a redeemed collaborator / funeral-home link.
export {
  LINK_SESSION_CLASSES,
  type LinkSessionCapableAuth,
  type LinkSessionClass,
  type LinkSessionMintInput,
  type LinkSessionMinter,
  type MintedLinkSession,
  createLinkSessionMinter,
  linkSessionPlugin,
} from "./link-session";
export { type MagicLinkPolicy, createDbMagicLinkPolicy } from "./magic-link-policy";
export {
  MFA_ENFORCEMENT_ENV,
  MFA_ENFORCEMENT_RELAXED_VALUE,
  MFA_RELAXATION_REASON_ENV,
  MFA_RELAXATION_REASON_MAX_LENGTH,
  MFA_RELAXATION_REASON_MIN_LENGTH,
  type MfaFactorState,
  type MfaRequirement,
  type MfaVerdict,
  PASSKEY_REQUIRED_ROLE_KEYS,
  evaluateMfa,
  mfaRelaxationReason,
  mfaRequirementFor,
  mfaSatisfied,
  resolveMfaEnforcement,
  sessionClassRequiresMfa,
} from "./mfa-policy";
export {
  type MountableAuth,
  type RegisterIdentityAuthOptions,
  registerIdentityAuth,
} from "./mount";
export { argon2idHash, argon2idVerify } from "./password-hash";
export {
  type PasswordVerifier,
  type PasswordVerifierCapableAuth,
  createPasswordVerifier,
} from "./password-verifier";
export {
  PortalSessionBindError,
  type PortalSessionRow,
  type PortalSessionStore,
  createInMemoryPortalSessionStore,
  createPortalSessionBinder,
} from "./portal-session-binder";
export { passkeyAddedNotice } from "./security-notices";
export {
  AUDITOR_STAGE_ACTIVE,
  AUDITOR_STAGE_ENROLMENT,
  type AuditorSessionStage,
  PORTAL_SESSION_CLASSES,
  SESSION_CLASSES,
  SESSION_CLASS_DESCRIPTORS,
  SESSION_LIFECYCLE_TRANSITIONS,
  type SessionClass,
  type SessionClassDescriptor,
  type SessionConcurrency,
  type SessionLifecycleState,
  type SessionScopeFields,
  type SessionScopeKind,
  TERMINAL_SESSION_STATES,
  VENDOR_SESSION_CLASSES,
  assertSessionScope,
  canTransitionSession,
  isPortalSessionClass,
  isSessionScopeValid,
  isVendorSessionClass,
  sessionAllowsConcurrent,
  sessionAuditorStage,
  sessionClassDescriptor,
  sessionEngagementId,
  sessionExternalActorId,
  sessionPinnedPatientId,
} from "./session-classes";
export {
  type SessionContextRecord,
  type SessionContextStore,
  createInMemorySessionContextStore,
  createSessionContextResolver,
} from "./session-seam";
export {
  type IdentitySessionSnapshot,
  getIdentitySession,
} from "./session-snapshot";
export {
  SESSION_ACTIVITY_TOUCH_SEC,
  SESSION_MAX_ABSOLUTE_SEC,
  type SessionEnforceOptions,
  type SessionTimeoutEnforcer,
  type SessionTimeoutFacts,
  type SessionTimeoutState,
  createDbSessionTimeoutEnforcer,
  evaluateSessionTimeout,
  isUserStatusBlocked,
} from "./session-timeout";
export {
  type StepUpOverrideRecord,
  type StepUpOverrideStore,
  createInMemoryStepUpOverrideStore,
  tightenStepUpPolicy,
} from "./step-up-policy";
export {
  type TenantOriginMatcher,
  type TenantOriginResolver,
  createTenantOriginMatcher,
} from "./tenant-origin";
export {
  type StoredTotpEnrolment,
  type TotpEnrolmentStore,
  type TotpVerifier,
  type TotpVerifierOptions,
  type TotpVerifyResult,
  createDbTotpEnrolmentStore,
  createTotpStepUpVerifier,
} from "./totp-verifier";
export {
  type EncryptableAdapter,
  type TwoFactorEncryptionConfig,
  withTwoFactorEncryption,
} from "./two-factor-adapter";
export { isSealed, loadTwoFactorKey, open, seal } from "./two-factor-crypto";
export {
  LEGACY_TWO_FACTOR_KEY_ID,
  TWO_FACTOR_ACTIVE_KEY_ENV,
  TWO_FACTOR_RETIRED_KEYS_ENV,
  TWO_FACTOR_SEAL_SCHEME_ENV,
  type TwoFactorKey,
  TwoFactorKeyError,
  type TwoFactorKeyOptions,
  type TwoFactorKeySet,
  type TwoFactorSealScheme,
  assertTwoFactorBootEnv,
  isTwoFactorKeyId,
  loadTwoFactorKeySet,
  twoFactorKeySetOfKey,
  twoFactorSealSchemeFromEnv,
} from "./two-factor-key-set";
export {
  TWO_FACTOR_SEAL_PURPOSE,
  TwoFactorOpenError,
  type TwoFactorResealEvent,
  classifyTwoFactorValue,
  isTwoFactorKeyUnavailable,
  openTwoFactorValue,
  resealTwoFactorValue,
  sealTwoFactorValue,
} from "./two-factor-ring-seal";
export {
  VendorSessionBindError,
  type VendorSessionRow,
  type VendorSessionStore,
  createInMemoryVendorSessionStore,
  createVendorSessionBinder,
} from "./vendor-session-binder";
export {
  type PasskeyCredentialStore,
  type StoredPasskey,
  type WebauthnVerifier,
  type WebauthnVerifyInput,
  createDbPasskeyCredentialStore,
  createWebauthnAssertionVerifier,
} from "./webauthn-verifier";
