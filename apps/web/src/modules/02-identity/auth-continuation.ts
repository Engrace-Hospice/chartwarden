import type { ApiClient } from "@chartwarden/ui";

export type AuthenticationContinuation =
  | { readonly kind: "password-change" }
  | { readonly kind: "organization" }
  | { readonly kind: "error"; readonly message: string };

/**
 * Resolve the next post-credential step from the server-owned credential state. MFA remains a
 * Better Auth concern and calls this only after its challenge has completed.
 */
export async function authenticationContinuation(
  client: ApiClient,
): Promise<AuthenticationContinuation> {
  const { data, error } = await client.GET("/api/v1/auth/credential-status");
  if (error || !data) {
    return {
      kind: "error",
      message: "We could not verify your account setup state. Please sign in again.",
    };
  }
  return data.passwordChangeRequired ? { kind: "password-change" } : { kind: "organization" };
}

export function continuationPath(continuation: AuthenticationContinuation): string | null {
  if (continuation.kind === "password-change") return "/login/change-password";
  if (continuation.kind === "organization") return "/login/organization";
  return null;
}

/**
 * Navigation state the passkey screen attaches when it sends the person back after a registration. Organization
 * select reads it as the loop guard: a second MFA_ENROLMENT_REQUIRED in that visit is shown, never redirected again.
 * History state lives and dies with the tab; nothing is written to storage.
 */
export const PASSKEY_REGISTERED_STATE = { passkeyRegistered: true } as const;
export const AUTHENTICATOR_REGISTERED_STATE = { authenticatorRegistered: true } as const;

export function returnedFromPasskeyRegistration(state: unknown): boolean {
  const value = state as { passkeyRegistered?: unknown; authenticatorRegistered?: unknown } | null;
  return value?.passkeyRegistered === true || value?.authenticatorRegistered === true;
}
