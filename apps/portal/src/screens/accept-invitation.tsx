import { CenteredCardLayout, InlineAlert, useApiClient } from "@chartwarden/ui";
import type { JSX } from "react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  PortalOnboardingBrand,
  PortalOnboardingHeading,
  PortalOnboardingHelp,
} from "./onboarding-ui";

type State = "working" | "accepted" | "failed";

/** Extract only the opaque invitation token; never display it or include it in logs. */
export function tokenFromSearch(search: string): string | null {
  const token = new URLSearchParams(search).get("token");
  return token && token.length > 0 ? token : null;
}

export function PortalAcceptInvitation(): JSX.Element {
  const client = useApiClient();
  const [token] = useState(() =>
    tokenFromSearch(typeof window === "undefined" ? "" : window.location.search),
  );
  const [state, setState] = useState<State>(token ? "working" : "failed");

  useEffect(() => {
    if (!token) return;
    let active = true;
    // Remove the sensitive query from browser history after capturing it. The POST still uses the original token.
    if (typeof window !== "undefined" && window.location.search.includes("token=")) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
    void (async () => {
      try {
        const res = await client.POST("/api/v1/portal/invitations/accept", {
          body: { token },
        });
        if (active) setState("error" in res ? "failed" : "accepted");
      } catch {
        if (active) setState("failed");
      }
    })();
    return () => {
      active = false;
    };
  }, [client, token]);

  return (
    <CenteredCardLayout brand={<PortalOnboardingBrand />} footer={<PortalOnboardingHelp />}>
      <div className="wx-portal-onboarding wx-portal-auth-form">
        {state === "working" ? (
          // biome-ignore lint/a11y/useSemanticElements: <output> allows phrasing content only; this status holds flow content.
          <div role="status">
            <PortalOnboardingHeading
              eyebrow="Secure invitation"
              title="Setting up your access"
              description="We are checking your invitation and opening the access your hospice team shared."
            />
          </div>
        ) : state === "accepted" ? (
          // biome-ignore lint/a11y/useSemanticElements: <output> allows phrasing content only; this status holds flow content.
          <div role="status" className="wx-portal-auth-form">
            <PortalOnboardingHeading
              eyebrow="Invitation accepted"
              title="Your access is ready"
              description="Sign in with the email address your hospice team invited to the portal."
            />
            <InlineAlert tone="success">Your invitation was accepted.</InlineAlert>
            <p className="wx-portal-auth-note">
              For your security, any password or passkey set up for this email address before now
              may have been removed. Use the emailed sign-in link, or{" "}
              {/* The reset page belongs to the staff app served on the same host, so this is a full page load. */}
              <a href="/forgot">Reset your password</a>. After resetting, come back to this family
              portal to sign in.
            </p>
            <Link className="wx-portal-auth-primary-link" to="/">
              Continue to sign in →
            </Link>
          </div>
        ) : (
          <div role="alert" className="wx-portal-auth-form">
            <PortalOnboardingHeading
              eyebrow="Invitation unavailable"
              title="This link can't be used"
              description="It may have expired, already been used, or been replaced. Ask your care team for a new invitation."
            />
            <Link className="wx-portal-auth-primary-link" to="/">
              Go to sign in →
            </Link>
          </div>
        )}
      </div>
    </CenteredCardLayout>
  );
}
