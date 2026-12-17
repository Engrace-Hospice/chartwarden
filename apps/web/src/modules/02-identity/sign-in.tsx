import { CenteredCardLayout, t, useApiClient } from "@chartwarden/ui";
import type { CSSProperties, FormEvent, JSX } from "react";
// apps/web/src/modules/02-identity — Sign In (M2 Auth, AUTH-T07, ADR-0033 §4).
// Spec: docs/design/screens/core/CHARTWARDEN_UI_AUTH.md "Sign in" (/login). Matched to the P0 Pencil frame
// (chartwarden-P0-foundation.pen `a1dbhD`, "Card Sign in"): a single centered card — gold hearth mark +
// Fraunces "ChartWarden" lockup, "Sign in" title + subtitle, filled fields, a full-width pill button, and a
// "Forgot password? · Use a passkey" links row. Email + password go through Better Auth's own client
// (@chartwarden/auth/client — NOT the generated REST client); on success the session cookie is set and we
// hand off to organization-select. Imports its own M2 package (codePath) + leaves only.
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { authClient } from "./auth-client";
import { authenticationContinuation, continuationPath } from "./auth-continuation";
import { BrandLockup } from "./brand-lockup";
import { fetchTenantInfo } from "./tenant-info";

export function SignIn(): JSX.Element {
  const client = useApiClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tenantName, setTenantName] = useState<string | null>(null);

  // On a tenant host the page names the organization; anywhere else (404) it stays generic.
  useEffect(() => {
    let active = true;
    void fetchTenantInfo(client).then((info) => {
      if (active && info?.displayName) setTenantName(info.displayName);
    });
    return () => {
      active = false;
    };
  }, [client]);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const value = identifier.trim();
    try {
      const { data, error: err } = value.includes("@")
        ? await authClient.signIn.email({ email: value, password })
        : await authClient.signIn.username({ username: value, password });
      if (err) {
        setBusy(false);
        setError("Invalid username/email or password.");
        return;
      }
      if (data?.twoFactorRedirect) {
        setBusy(false);
        navigate("/login/2fa"); // a second factor is required before the session is fully established
        return;
      }
      const continuation = await authenticationContinuation(client);
      setBusy(false);
      const path = continuationPath(continuation);
      if (path) navigate(path);
      else
        setError(
          continuation.kind === "error" ? continuation.message : "Sign-in could not continue.",
        );
    } catch {
      setBusy(false);
      setError("We could not reach the sign-in service. Check your connection and try again.");
    }
  }

  async function signInWithPasskey(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await authClient.signIn.passkey();
      if (err) {
        setBusy(false);
        setError(
          "Passkey sign-in was not completed. Try again, or use your password and authenticator code.",
        );
        return;
      }
      const continuation = await authenticationContinuation(client);
      setBusy(false);
      const path = continuationPath(continuation);
      if (path) navigate(path);
      else
        setError(
          continuation.kind === "error" ? continuation.message : "Sign-in could not continue.",
        );
    } catch {
      setBusy(false);
      setError("Passkey sign-in could not connect. Check your connection and try again.");
    }
  }

  return (
    <CenteredCardLayout>
      <div style={{ display: "flex", flexDirection: "column", gap: "1.125rem" }}>
        <BrandLockup />
        <div style={{ textAlign: "center" }}>
          {/* The page heading stays for screen readers; sighted users already see the lockup and the button. */}
          <h1 className="wx-sr-only">Sign in</h1>
          <p style={subStyle}>
            {tenantName ? `Sign in to ${tenantName}` : "Welcome back. Sign in to continue."}
          </p>
        </div>

        {searchParams.get("passwordChanged") === "1" ? (
          <output style={successStyle}>
            Your password was changed. Sign in with your new password to continue.
          </output>
        ) : null}

        {searchParams.get("factor") === "passkey" ? (
          <output style={guidanceStyle}>
            This organization requires a passkey. Choose “Use a passkey” below; if it is on another
            device, follow the browser prompt to use that device.
          </output>
        ) : searchParams.get("factor") === "second_factor" ? (
          <output style={guidanceStyle}>
            This organization requires a second sign-in factor. Use your password to receive an
            authenticator-code prompt, or sign in with a passkey.
          </output>
        ) : null}

        <form
          onSubmit={submit}
          style={{ display: "flex", flexDirection: "column", gap: "0.875rem" }}
        >
          <label style={fieldWrap}>
            <span style={labelStyle}>Username or Email</span>
            <input
              type="text"
              autoComplete="username"
              placeholder="Enter your username or email"
              required
              value={identifier}
              onChange={(ev) => setIdentifier(ev.target.value)}
              style={inputStyle}
            />
          </label>
          <div style={fieldWrap}>
            <label htmlFor="login-password" style={labelStyle}>
              Password
            </label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              placeholder="••••••••••"
              required
              value={password}
              onChange={(ev) => setPassword(ev.target.value)}
              style={inputStyle}
            />
            <span style={helperStyle}>
              If you use an authenticator app, we’ll ask for its 6-digit code next.
            </span>
          </div>
          {error ? (
            <p role="alert" style={errorStyle}>
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy || !identifier.trim() || !password}
            style={primaryBtn}
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <div style={linksRow}>
          <a href="/forgot" style={linkStyle}>
            Forgot password?
          </a>
          <div style={passkeyHelpStyle}>
            <button type="button" onClick={signInWithPasskey} disabled={busy} style={linkBtn}>
              Use a passkey
            </button>
            <span style={helperStyle}>
              You can use this device, a security key, or a nearby phone.
            </span>
          </div>
        </div>
        <p style={recoveryHelpStyle}>
          Lost your password? Reset it above. If you also cannot use your passkey, authenticator
          app, or saved recovery codes, contact your organization administrator.
        </p>
      </div>
    </CenteredCardLayout>
  );
}

const subStyle: CSSProperties = {
  margin: "0.25rem 0 0",
  color: t.onSurfaceVariant,
  fontSize: "0.85rem",
};
const fieldWrap: CSSProperties = { display: "flex", flexDirection: "column", gap: "0.35rem" };
const labelStyle: CSSProperties = {
  fontSize: "0.78rem",
  fontWeight: 500,
  color: t.onSurfaceVariant,
};
const inputStyle: CSSProperties = {
  padding: "0.65rem 0.75rem",
  border: "none",
  borderRadius: t.radiusMd,
  background: t.surfaceLow,
  outline: "none",
  fontSize: "0.9rem",
  color: t.onSurface,
};
const errorStyle: CSSProperties = { color: t.error, margin: 0, fontSize: "0.85rem" };
const successStyle: CSSProperties = {
  color: "var(--color-success)",
  background: "color-mix(in srgb, var(--color-success) 10%, transparent)",
  borderRadius: t.radiusMd,
  padding: "0.65rem 0.75rem",
  margin: 0,
  fontSize: "0.82rem",
};
const primaryBtn: CSSProperties = {
  padding: "0.7rem 1rem",
  border: "none",
  borderRadius: "9999px",
  background: t.primary,
  color: t.onPrimary,
  cursor: "pointer",
  fontWeight: 600,
};
const linksRow: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
};
const linkStyle: CSSProperties = { color: t.primary, fontSize: "0.85rem", textDecoration: "none" };
const linkBtn: CSSProperties = {
  border: "none",
  background: "transparent",
  color: t.primary,
  fontSize: "0.85rem",
  cursor: "pointer",
  padding: 0,
};
const helperStyle: CSSProperties = {
  color: t.onSurfaceVariant,
  fontSize: "0.72rem",
  lineHeight: 1.4,
};
const passkeyHelpStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-end",
  gap: "0.25rem",
};
const recoveryHelpStyle: CSSProperties = {
  margin: 0,
  color: t.onSurfaceVariant,
  fontSize: "0.72rem",
  lineHeight: 1.45,
};
const guidanceStyle: CSSProperties = {
  color: t.onSurface,
  background: "var(--color-primary-tint)",
  borderRadius: t.radiusMd,
  padding: "0.65rem 0.75rem",
  margin: 0,
  fontSize: "0.8rem",
  lineHeight: 1.45,
};
