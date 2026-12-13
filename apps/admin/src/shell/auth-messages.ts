// apps/admin/src/shell — what the console tells a person when sign-in or organization selection is refused.
// Mirrors apps/web's organization-select.tsx `selectionFailure`: the server's error `code` picks the sentence, and the
// `correlationId` (the reference support looks up in the logs) is shown when the response carries one.

export const NETWORK_FAILURE_MESSAGE =
  "Could not reach the server. Check your connection and try again.";

const RATE_LIMITED_MESSAGE = "Too many sign-in attempts. Wait a minute and try again.";
const UNAVAILABLE_MESSAGE = "The sign-in service is unavailable. Try again shortly.";

/** WebAuthn client codes whose cause is the relying-party id not covering this host (@simplewebauthn/browser). */
const RELYING_PARTY_CODES = new Set(["ERROR_INVALID_RP_ID", "ERROR_INVALID_DOMAIN"]);

interface PasskeyFailure {
  readonly code?: unknown;
  readonly status?: unknown;
}

/** True when this browser can run a WebAuthn ceremony at all. */
export function browserSupportsPasskeys(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";
}

export const PASSKEY_UNSUPPORTED_MESSAGE =
  "This browser does not support passkeys. Use a current version of Chrome, Edge, Safari or Firefox.";

/**
 * One sentence for a failed passkey sign-in. Better Auth's client maps every ceremony failure (cancel, timeout, no
 * credential on the device) to a code that starts with `ERROR_` or is `AUTH_CANCELLED`; a server refusal of the
 * assertion arrives with an HTTP status and no such code.
 */
export function passkeySignInMessage(error: PasskeyFailure | null | undefined): string {
  const code = typeof error?.code === "string" ? error.code : "";
  if (RELYING_PARTY_CODES.has(code)) {
    return "This passkey is registered for a different address than this console, so the browser refused it. Contact your administrator.";
  }
  const ceremonyFailed = code.startsWith("ERROR_") || code === "AUTH_CANCELLED";
  if (!ceremonyFailed && typeof error?.status === "number") {
    if (error.status === 429) return RATE_LIMITED_MESSAGE;
    if (error.status >= 500) return UNAVAILABLE_MESSAGE;
    return "The passkey could not be verified. Try again, or contact your administrator.";
  }
  return "Passkey sign-in was cancelled, or no passkey for this account was found on this device. Try again.";
}

export const AUTHENTICATOR_APP_ACCOUNT_MESSAGE =
  "This account is set up with an authenticator app. The console needs a passkey: use Sign in with a passkey, or register one in the staff web app first if you have none.";

/** One sentence for a failed password sign-in: a rate limit or an outage must not read as a wrong password. */
export function passwordSignInMessage(
  error: { readonly status?: unknown } | null | undefined,
): string {
  const status = typeof error?.status === "number" ? error.status : 0;
  if (status === 429) return RATE_LIMITED_MESSAGE;
  if (status >= 500) return UNAVAILABLE_MESSAGE;
  return "Sign-in failed. Check your email and password.";
}

export interface SelectionFailure {
  readonly message: string;
  /** The server's correlation id, when the refusal carried one. */
  readonly reference?: string;
  readonly action?: { readonly href: string; readonly label: string };
}

const SESSION_ENDED: SelectionFailure = {
  message: "Your session has ended. Sign in again.",
  action: { href: "/login", label: "Sign in again" },
};

/** Messages per server error code, besides the two MFA variants below. */
const BY_CODE: Readonly<Record<string, SelectionFailure>> = {
  TENANT_HOST_MISMATCH: {
    message:
      "Only members of the organization at this address can work here. Sign out and sign in with an account that is a member.",
  },
  NO_ACTIVE_MEMBERSHIP: {
    message:
      "Your account has no active membership in that organization. Contact your administrator.",
  },
  ORGANIZATION_NOT_ACTIVE: {
    message: "That organization is not active, so the session cannot work in it.",
  },
  SESSION_EXPIRED: SESSION_ENDED,
  UNAUTHORIZED: SESSION_ENDED,
  CSRF_VALIDATION_FAILED: {
    message:
      "The request was refused as coming from an unexpected address. Reload the console from its usual address and try again.",
  },
};

const MFA_SIGN_IN_AGAIN: SelectionFailure = {
  message:
    "Your role requires a passkey, and this session has not proved one. Sign out and sign in again with a passkey.",
  action: { href: "/login", label: "Sign in with a passkey" },
};

const MFA_REGISTER: SelectionFailure = {
  message:
    "Your role requires a passkey and your account has none. Register a passkey in the staff web app, then sign in here with it.",
};

const GENERIC: SelectionFailure = {
  message: "That organization could not be selected. Contact your administrator.",
};

interface Envelope {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly correlationId?: unknown;
}

/** Maps a failed select-organization response body (`{ error: { code, message, correlationId } }`) to what to show. */
export function selectionFailure(response: unknown): SelectionFailure {
  const envelope = (response as { error?: Envelope } | null | undefined)?.error;
  const code = typeof envelope?.code === "string" ? envelope.code : "";
  const serverMessage = typeof envelope?.message === "string" ? envelope.message : "";
  const mapped =
    code === "MFA_ENROLMENT_REQUIRED"
      ? /sign in again/i.test(serverMessage)
        ? MFA_SIGN_IN_AGAIN
        : MFA_REGISTER
      : (BY_CODE[code] ?? GENERIC);
  const reference =
    typeof envelope?.correlationId === "string" && envelope.correlationId
      ? envelope.correlationId
      : undefined;
  return reference ? { ...mapped, reference } : mapped;
}
