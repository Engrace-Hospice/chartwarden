// apps/backend/src/modules/02-identity/factor-mutation-guard.ts — changing a sign-in factor needs either the very
// first enrolment or a fresh step-up (M2 §7.4, SECURITY_HARDENING §5.1.5).
//
// SCOPE. Better Auth's own `/api/auth/*` surface can add, replace or remove a factor. This guard decides each such
// call: on an account that already has a factor, the session must carry a fresh second-factor step-up.
//
// THE RULE (one decision, three outcomes):
//   - the account has no usable factor yet  -> allowed: this is the very first enrolment;
//   - the session carries a fresh qualifying step-up -> allowed;
//   - otherwise -> 403 STEP_UP_REQUIRED, the same refusal `requireStepUp` raises, so the web client already
//     knows to route to /step-up.
//
// Pure over injected ports (the composition root passes the enrolment reader and `stepUpFreshFor`), so it is
// tested without a database. Step-up freshness is org-scoped: a session that has no organisation bound yet cannot
// prove one, so on an account that already has a factor it is refused until the org is selected (fail closed).
import { type AuthAuditActor, FACTOR_MUTATION_PATHS } from "@chartwarden/auth";
import { StepUpRequiredError, UnauthorizedError } from "@chartwarden/types";

export { FACTOR_MUTATION_PATHS };

/** The operation key a tenant may tighten (never loosen) in `tenant_step_up_policy_override`. */
export const FACTOR_CHANGE_STEP_UP_KEY = "identity.factor_change";

export interface FactorMutationGuardDeps {
  /** Does the user already have a usable factor (a verified TOTP secret or a registered passkey)? */
  readonly hasAnyFactor: (userId: string) => Promise<boolean>;
  /** Does the session carry a fresh, qualifying step-up for {@link FACTOR_CHANGE_STEP_UP_KEY}? */
  readonly stepUpFresh: (input: {
    readonly organizationId: string | undefined;
    readonly sessionId: string;
  }) => Promise<boolean>;
}

export type FactorMutationGuard = (input: {
  relativePath: string;
  actor: AuthAuditActor | null;
}) => Promise<void>;

export function createFactorMutationGuard(deps: FactorMutationGuardDeps): FactorMutationGuard {
  return async ({ relativePath, actor }) => {
    if (!FACTOR_MUTATION_PATHS.has(relativePath)) return;
    // An unresolvable session never reaches a factor change: Better Auth would refuse an anonymous caller too, but
    // a failed lookup here must not be read as "nobody is acting".
    if (!actor) throw new UnauthorizedError();
    if (!(await deps.hasAnyFactor(actor.userId))) return; // the very first enrolment
    if (
      await deps.stepUpFresh({ organizationId: actor.organizationId, sessionId: actor.sessionId })
    )
      return;
    throw new StepUpRequiredError(
      "a recent second-factor verification is required to change your sign-in factors",
    );
  };
}
