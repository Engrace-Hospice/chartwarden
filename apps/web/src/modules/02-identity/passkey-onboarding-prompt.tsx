import { Button, Glyph, Modal, safeReturnTo } from "@chartwarden/ui";
import type { JSX } from "react";
// Optional passkey onboarding prompt. Mandatory MFA policy is enforced before the app shell; this
// only suggests enrollment to an authenticated user who does not already have a passkey.
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  dismissPasskeyPromptForLogin,
  isPasskeyPromptDismissed,
  wasPasskeyEnrolledDuringPage,
} from "../../shell/passkey-prompt-state";
import { useSession } from "../../shell/session";
import { authClient } from "./auth-client";

interface PasskeyCheck {
  readonly userId: string;
  readonly loaded: boolean;
  readonly hasPasskey: boolean;
}

export function PasskeyOnboardingPrompt(): JSX.Element | null {
  const session = useSession();
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const [check, setCheck] = useState<PasskeyCheck | null>(null);
  const [dismissedUserId, setDismissedUserId] = useState<string | null>(null);
  const [interactedUserId, setInteractedUserId] = useState<string | null>(null);

  const userId = session?.userId ?? null;
  const organizationId = session?.organizationId ?? "";

  useEffect(() => {
    if (!userId || !organizationId) {
      setCheck(null);
      return;
    }
    let active = true;
    void authClient.passkey
      .listUserPasskeys()
      .then(({ data, error }) => {
        if (!active) return;
        setCheck({
          userId,
          loaded: !error,
          hasPasskey: wasPasskeyEnrolledDuringPage(userId) || (data ?? []).length > 0,
        });
      })
      .catch(() => {
        if (active) setCheck({ userId, loaded: false, hasPasskey: false });
      });
    return () => {
      active = false;
    };
  }, [organizationId, userId]);

  useEffect(() => {
    if (!userId) {
      setInteractedUserId(null);
      setDismissedUserId(null);
      return;
    }
    // The passkey lookup is asynchronous. If the user starts working while it is pending, don't
    // open a modal over a form whose state this global prompt cannot preserve.
    if (check?.userId === userId) return;
    const noteInteraction = () => setInteractedUserId(userId);
    for (const eventName of ["pointerdown", "keydown", "input", "change", "submit"] as const) {
      document.addEventListener(eventName, noteInteraction, true);
    }
    return () => {
      for (const eventName of ["pointerdown", "keydown", "input", "change", "submit"] as const) {
        document.removeEventListener(eventName, noteInteraction, true);
      }
    };
  }, [check?.userId, userId]);

  if (!session || !userId || !organizationId || session.organizationStage === "onboarding") {
    return null;
  }
  const activeUserId = session.userId;
  const accountCheck = check?.userId === activeUserId ? check : null;
  const hiddenForEnrollment = pathname === "/security/passkeys" || pathname === "/step-up";
  const dismissed = dismissedUserId === activeUserId || isPasskeyPromptDismissed(activeUserId);
  if (
    !accountCheck?.loaded ||
    accountCheck.hasPasskey ||
    wasPasskeyEnrolledDuringPage(activeUserId) ||
    dismissed ||
    interactedUserId === activeUserId ||
    hiddenForEnrollment
  )
    return null;

  function setUpPasskey(): void {
    const returnTo = safeReturnTo(`${pathname}${search}${hash}`);
    navigate(`/security/passkeys?returnTo=${encodeURIComponent(returnTo)}`);
  }

  function later(): void {
    dismissPasskeyPromptForLogin(activeUserId);
    setDismissedUserId(activeUserId);
  }

  return (
    <Modal open dismissOnScrim={false} ariaLabel="Set up a passkey" width="34rem">
      <div style={cardStyle}>
        <div aria-hidden style={iconStyle}>
          <Glyph name="lock" size={20} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
          <h2 style={titleStyle}>Make sensitive actions easier to verify</h2>
          <p style={descriptionStyle}>
            Add a passkey to confirm actions that need a fresh security check with your fingerprint,
            face unlock, device PIN, or security key. You can keep using your account without one.
          </p>
        </div>
        <div style={actionsStyle}>
          <Button tone="primary" onClick={setUpPasskey}>
            Set up a passkey
          </Button>
          <Button tone="tertiary" onClick={later}>
            Later
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const cardStyle = {
  display: "flex",
  flexDirection: "column" as const,
  gap: "1rem",
  padding: "1.5rem",
};

const iconStyle = {
  display: "grid",
  placeItems: "center",
  width: "2.75rem",
  height: "2.75rem",
  borderRadius: "0.85rem",
  background: "var(--color-primary-tint)",
  color: "var(--color-primary)",
};

const titleStyle = {
  margin: 0,
  color: "var(--color-on-surface)",
  fontSize: "1.2rem",
  lineHeight: 1.35,
};

const descriptionStyle = {
  margin: 0,
  color: "var(--color-on-surface-variant)",
  fontSize: "0.9rem",
  lineHeight: 1.55,
};

const actionsStyle = {
  display: "flex",
  flexWrap: "wrap" as const,
  gap: "0.625rem",
  justifyContent: "flex-end",
};
