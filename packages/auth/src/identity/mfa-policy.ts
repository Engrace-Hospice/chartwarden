// @chartwarden/auth · identity — the server-side MFA matrix (M2 §2.3 "MFA required", Security Hardening §5.1.2,
// HIPAA 164.312(d); GAP-003 / GAP-005).
//
// WHAT WAS MISSING. Better Auth's `twoFactor()` plugin only CHALLENGES a user who has already enrolled; nothing
// required enrolment, so any staff member could sign in with a password alone, bind an organization and reach
// PHI. The matrix below is the policy; the enforcement points (select-organization, the authenticate hook, the
// `two-factor/disable` guard) live in the backend and call these pure functions.
//
// THE MATRIX. Every staff role is a clinical or administrative role, so a second factor (TOTP or a passkey) is
// required of every staff member who holds at least one live role. `org_admin` and `platform_ops` additionally
// require a PASSKEY (phishing-resistant). A membership with no live role confers no access and requires nothing
// (it cannot reach PHI; requiring enrolment of someone who can do nothing would only add friction).
//
// Auditor, collaborator, funeral-home, portal and vendor sessions are NOT staff sessions: they carry their own
// stage-gated enrolment (auditor, M2 §7.7) or are link-bound and pinned to one patient. {@link
// sessionClassRequiresMfa} scopes the matrix to the staff class.
import { PLATFORM_DUTY_ROLE_KEYS } from "../roles/templates";

/** Role keys whose holders must have a passkey enrolled (Security Hardening §5.1.2). */
export const PASSKEY_REQUIRED_ROLE_KEYS: ReadonlySet<string> = new Set([
  "org_admin",
  "platform_ops",
  // CW-AC-22: go-live approval, the BAA filing and tenant pricing used to sit on platform_ops, which needs a passkey; the roles they moved
  // to carry the same powers, so they need the same factor (a split must not lower it).
  ...PLATFORM_DUTY_ROLE_KEYS,
  // SUPERADMIN_ROLE_KEY: it reads as both of the above (expandSuperadminRoles), so it is held to the same factor.
  "superadmin",
]);

export type MfaRequirement = "none" | "second_factor" | "passkey";

/** What the user has enrolled, verified and usable. */
export interface MfaFactorState {
  readonly totp: boolean;
  readonly passkey: boolean;
}

/** The decision for one user in one role set. */
export interface MfaVerdict {
  readonly requirement: MfaRequirement;
  readonly satisfied: boolean;
}

/** The session classes the matrix governs. Only interactive staff sessions are; see the file header. */
export function sessionClassRequiresMfa(sessionClass: string | null | undefined): boolean {
  return sessionClass === undefined || sessionClass === null || sessionClass === "staff";
}

/** The strongest requirement any of `roleKeys` imposes. */
export function mfaRequirementFor(roleKeys: readonly string[]): MfaRequirement {
  if (roleKeys.length === 0) return "none";
  return roleKeys.some((key) => PASSKEY_REQUIRED_ROLE_KEYS.has(key)) ? "passkey" : "second_factor";
}

/** Whether `factors` satisfies `requirement`. */
export function mfaSatisfied(requirement: MfaRequirement, factors: MfaFactorState): boolean {
  switch (requirement) {
    case "none":
      return true;
    case "second_factor":
      return factors.totp || factors.passkey;
    case "passkey":
      return factors.passkey;
  }
}

/** Evaluate the matrix for a role set against the user's enrolled factors. */
export function evaluateMfa(roleKeys: readonly string[], factors: MfaFactorState): MfaVerdict {
  const requirement = mfaRequirementFor(roleKeys);
  return { requirement, satisfied: mfaSatisfied(requirement, factors) };
}

/** The one value that relaxes the matrix. Anything else - unset, `true`, `True`, `1`, a typo - leaves it enforced. */
export const MFA_ENFORCEMENT_ENV = "CHARTWARDEN_MFA_ENFORCEMENT";
export const MFA_ENFORCEMENT_RELAXED_VALUE = "false";
/** Why (and under which ticket) the matrix is relaxed; REQUIRED when `NODE_ENV=production` relaxes it. */
export const MFA_RELAXATION_REASON_ENV = "CHARTWARDEN_MFA_RELAXATION_REASON";
/** Shortest reason that can name a ticket and a purpose; a bare "x" or "ok" is not a record. */
export const MFA_RELAXATION_REASON_MIN_LENGTH = 12;
/** Longest reason written to the audit trail. */
export const MFA_RELAXATION_REASON_MAX_LENGTH = 200;

type MfaEnforcementEnv = {
  readonly CHARTWARDEN_MFA_ENFORCEMENT?: string | undefined;
  readonly CHARTWARDEN_MFA_RELAXATION_REASON?: string | undefined;
  readonly NODE_ENV?: string | undefined;
};

/**
 * Whether the server enforces the matrix. ENFORCED BY DEFAULT (CW-AC-45): a deployment that says nothing enforces
 * it, and only the exact value `CHARTWARDEN_MFA_ENFORCEMENT=false` relaxes it, so a typo, a stray capital or a
 * missing variable can never turn a privileged-factor control off. In production the relaxation also needs
 * {@link MFA_RELAXATION_REASON_ENV} (`collectEnvProblems` refuses to boot without it) and the boot writes
 * `m2.auth.mfa_enforcement_relaxed` to the audit trail.
 *
 * The enrolment path that the previous opt-in default waited for now exists: a held session reaches `/api/auth/*`
 * (passkey registration, TOTP enrolment), `select-organization` answers 403 `MFA_ENROLMENT_REQUIRED` with the
 * requirement in the message, and apps/web sends the person to the matching chromeless setup flow. A newly added
 * passkey is proved before organization selection resumes; an authenticator is proved with its first TOTP code.
 */
export function resolveMfaEnforcement(env: MfaEnforcementEnv): boolean {
  return env.CHARTWARDEN_MFA_ENFORCEMENT !== MFA_ENFORCEMENT_RELAXED_VALUE;
}

/** The recorded reason for a relaxation, trimmed and capped; null when none was given. */
export function mfaRelaxationReason(env: MfaEnforcementEnv): string | null {
  const reason = env.CHARTWARDEN_MFA_RELAXATION_REASON?.trim();
  return reason ? reason.slice(0, MFA_RELAXATION_REASON_MAX_LENGTH) : null;
}
