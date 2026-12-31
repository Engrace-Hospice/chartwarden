// @chartwarden/auth · identity — account-security notices sent to the account holder (M2, SECURITY_HARDENING §5.1.5).
//
// PHI-free and token-free by construction: the text names the event and what to do, never a link, a credential or
// a patient. Delivered through the same transactional transport as the reset and sign-in links.
import type { EmailMessage } from "./email-transport";

/** Told to the account holder when a passkey is added to their account. */
export function passkeyAddedNotice(to: string): EmailMessage {
  return {
    to,
    subject: "A passkey was added to your ChartWarden account",
    text: [
      "A passkey was just added to your ChartWarden account.",
      "",
      "If this was you, no action is needed.",
      "If it was not you, sign in, remove the passkey you do not recognise and change your password, then tell your administrator.",
    ].join("\n"),
  };
}
