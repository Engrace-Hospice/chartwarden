// The optional passkey prompt is snoozed for the current browser login only. Its dismissal lives in
// sessionStorage so a page reload does not reopen it, while sign-out clears it for the next login.
const DISMISSED_PREFIX = "wx.passkey-prompt.dismissed:";
const enrolledDuringPage = new Set<string>();

function dismissalKey(userId: string): string {
  return `${DISMISSED_PREFIX}${encodeURIComponent(userId)}`;
}

export function isPasskeyPromptDismissed(userId: string): boolean {
  try {
    return window.sessionStorage.getItem(dismissalKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function dismissPasskeyPromptForLogin(userId: string): void {
  try {
    window.sessionStorage.setItem(dismissalKey(userId), "1");
  } catch {
    // Non-fatal: the prompt can be dismissed again if browser storage is unavailable.
  }
}

/** A successful registration is remembered in memory until this document signs out or reloads. */
export function markPasskeyEnrolledDuringPage(userId: string): void {
  enrolledDuringPage.add(userId);
}

export function wasPasskeyEnrolledDuringPage(userId: string): boolean {
  return enrolledDuringPage.has(userId);
}

/** Clear snoozes on sign-out so an unenrolled user is asked again on their next login. */
export function clearPasskeyPromptDismissals(): void {
  enrolledDuringPage.clear();
  try {
    for (let index = window.sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = window.sessionStorage.key(index);
      if (key?.startsWith(DISMISSED_PREFIX)) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Non-fatal: the next login still has no passkey and can be prompted again.
  }
}
