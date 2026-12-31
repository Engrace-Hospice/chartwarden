import { CenteredCardLayout, Glyph, safeReturnTo, t } from "@chartwarden/ui";
import * as bwip from "bwip-js/generic";
import type { CSSProperties, FormEvent, JSX } from "react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { stepUpRedirectFor } from "../../shell/step-up-redirect";
import { authClient } from "./auth-client";
import { AUTHENTICATOR_REGISTERED_STATE } from "./auth-continuation";
import { BrandLockup } from "./brand-lockup";

type Setup = { readonly uri: string; readonly secret: string; readonly recoveryCodes: string[] };
type Completion = { readonly codes: string[]; readonly regenerated: boolean };
type SvgEncoder = (options: Record<string, unknown>, drawing: unknown) => string;

/** Authenticator enrollment and recovery-code management. QR rendering stays in the browser. */
export function AuthenticatorApp(): JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const onboarding = location.pathname === "/login/security";
  const sentByRefusal = params.get("enrolment") === "required";
  const requirement = params.get("requirement") === "passkey" ? "passkey" : "second_factor";
  const rawReturnTo = params.get("returnTo");
  const returnTo = rawReturnTo === null ? null : safeReturnTo(rawReturnTo);
  const [loading, setLoading] = useState(true);
  const [signedIn, setSignedIn] = useState(false);
  const [hasAuthenticator, setHasAuthenticator] = useState(false);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [completion, setCompletion] = useState<Completion | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    void authClient
      .getSession()
      .then((result) => {
        if (!active) return;
        setSignedIn(Boolean(result.data?.user));
        setHasAuthenticator(result.data?.user.twoFactorEnabled === true);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const qrSvg = useMemo(() => (setup ? makeTotpQr(setup.uri) : null), [setup]);
  const loginPasskeyUrl = `/login/passkey?returnTo=${encodeURIComponent(returnTo ?? "/login/organization")}&enrolment=required&requirement=${requirement}`;

  async function beginSetup(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    let result: Awaited<ReturnType<typeof authClient.twoFactor.enable>>;
    try {
      result = await authClient.twoFactor.enable({ password, method: "totp" });
    } catch {
      setBusy(false);
      setError("We could not reach the sign-in service. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if (result.error) {
      const stepUpUrl = stepUpRedirectFor(result.error, `${location.pathname}${location.search}`);
      if (stepUpUrl) {
        navigate(stepUpUrl);
        return;
      }
      setError("We could not start setup. Check your password and try again.");
      return;
    }
    const uri = result.data?.totpURI;
    const recoveryCodes = result.data?.backupCodes;
    const parsed = typeof uri === "string" ? parseTotpUri(uri) : null;
    if (
      typeof uri !== "string" ||
      !parsed ||
      !Array.isArray(recoveryCodes) ||
      recoveryCodes.length === 0
    ) {
      setError("The setup details could not be read. Start again or contact your administrator.");
      return;
    }
    setSetup({ uri, secret: parsed.secret, recoveryCodes });
    setPassword("");
  }

  async function confirmAuthenticator(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    let result: Awaited<ReturnType<typeof authClient.twoFactor.verifyTotp>>;
    try {
      result = await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") });
    } catch {
      setBusy(false);
      setError("We could not reach the sign-in service. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if (result.error) {
      setError("That code did not work. Check the time on your phone and enter the newest code.");
      return;
    }
    setHasAuthenticator(true);
    setCompletion({ codes: setup?.recoveryCodes ?? [], regenerated: false });
    setSetup(null);
    setCode("");
  }

  async function regenerateRecoveryCodes(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    let result: Awaited<ReturnType<typeof authClient.twoFactor.generateBackupCodes>>;
    try {
      result = await authClient.twoFactor.generateBackupCodes({ password });
    } catch {
      setBusy(false);
      setError("We could not reach the sign-in service. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if (result.error) {
      const stepUpUrl = stepUpRedirectFor(result.error, `${location.pathname}${location.search}`);
      if (stepUpUrl) {
        navigate(stepUpUrl);
        return;
      }
      setError("We could not create new recovery codes. Check your password and try again.");
      return;
    }
    const codes = result.data?.backupCodes;
    if (!Array.isArray(codes) || codes.length === 0) {
      setError("Recovery codes were not returned. Please try again.");
      return;
    }
    setPassword("");
    setSaved(false);
    setCompletion({ codes, regenerated: true });
  }

  async function copyCodes(): Promise<void> {
    if (!completion) return;
    try {
      await navigator.clipboard.writeText(completion.codes.join("\n"));
      setCopied(true);
    } catch {
      setError("Copy was unavailable. Select the codes and copy them manually.");
    }
  }

  function finish(): void {
    setCompletion(null);
    setSaved(false);
    setCopied(false);
    if (onboarding) {
      navigate(returnTo ?? "/login/organization", {
        replace: true,
        state: AUTHENTICATOR_REGISTERED_STATE,
      });
    }
  }

  async function signOutAndRestart(): Promise<void> {
    try {
      await authClient.signOut();
    } catch {
      // The session may already be unusable; the sign-in page is where this ends either way.
    }
    navigate("/login", { replace: true });
  }

  if (loading) {
    return (
      <CenteredCardLayout>
        <p style={mutedStyle}>Checking your sign-in security…</p>
      </CenteredCardLayout>
    );
  }

  if (!signedIn) {
    return (
      <CenteredCardLayout>
        <BrandLockup />
        <h1 style={titleStyle}>Sign in to set up your account</h1>
        <p style={mutedStyle}>
          Your session expired before setup finished. Sign in again and we’ll take you back to
          organization access.
        </p>
        <Link to="/login" style={linkStyle}>
          Sign in
        </Link>
      </CenteredCardLayout>
    );
  }

  if (requirement === "passkey" && onboarding) {
    return (
      <CenteredCardLayout>
        <BrandLockup />
        <h1 style={titleStyle}>Your role requires a passkey</h1>
        <p style={mutedStyle}>
          An authenticator app is useful as an extra sign-in method, but it cannot replace the
          passkey required for this role.
        </p>
        <Link to={loginPasskeyUrl} style={primaryLinkStyle}>
          Set up a passkey
        </Link>
        <Link to="/login" style={linkStyle}>
          Sign in another way
        </Link>
      </CenteredCardLayout>
    );
  }

  return (
    <CenteredCardLayout>
      <div style={contentStyle}>
        <BrandLockup />
        <div>
          <h1 style={titleStyle}>
            {onboarding ? "Set up an authenticator app" : "Authenticator app"}
          </h1>
          <p style={mutedStyle}>
            {onboarding
              ? "Use an app such as Google Authenticator, Microsoft Authenticator, or 1Password. It creates a fresh 6-digit code every 30 seconds."
              : "Use a time-based code when you sign in with your password. Keep recovery codes somewhere separate from your phone."}
          </p>
        </div>
        {!onboarding ? (
          <Link to="/security/passkeys" style={linkStyle}>
            Manage passkeys
          </Link>
        ) : null}

        {sentByRefusal && !hasAuthenticator ? (
          <div role="status" style={noticeStyle}>
            <Glyph name="info" size={16} />
            <span>
              Your role needs a second sign-in factor. Set up the app here, or choose a passkey.
            </span>
          </div>
        ) : null}

        {error ? (
          <p role="alert" style={errorStyle}>
            {error}
          </p>
        ) : null}

        {completion ? (
          <section aria-labelledby="recovery-title" style={sectionStyle}>
            <h2 id="recovery-title" style={sectionTitleStyle}>
              {completion.regenerated ? "New recovery codes" : "Save your recovery codes"}
            </h2>
            <p style={mutedStyle}>
              {completion.regenerated
                ? "These replace every previous recovery code. Each code works once."
                : "Your authenticator is verified. Each code works once if your phone is unavailable. You will not see this set again."}
            </p>
            <textarea
              aria-label="Recovery codes"
              readOnly
              value={completion.codes.join("\n")}
              style={codesStyle}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button type="button" onClick={() => void copyCodes()} style={secondaryButtonStyle}>
              {copied ? "Copied" : "Copy codes"}
            </button>
            <label style={checkStyle}>
              <input
                type="checkbox"
                checked={saved}
                onChange={(event) => setSaved(event.target.checked)}
              />
              <span>I saved these codes somewhere safe.</span>
            </label>
            <button type="button" disabled={!saved} onClick={finish} style={primaryButtonStyle}>
              {onboarding ? "Continue to your organization" : "Done"}
            </button>
          </section>
        ) : setup ? (
          <section aria-labelledby="scan-title" style={sectionStyle}>
            <h2 id="scan-title" style={sectionTitleStyle}>
              1. Scan the QR code
            </h2>
            <p style={mutedStyle}>
              In your authenticator app, add an account and scan this code. If scanning is
              unavailable, enter the setup key manually.
            </p>
            {qrSvg ? (
              <img
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}
                alt="Authenticator setup QR code"
                style={qrStyle}
              />
            ) : (
              <p role="alert" style={errorStyle}>
                The QR code could not be created. Use the setup key below.
              </p>
            )}
            <div style={fieldStyle}>
              <span>Setup key</span>
              <code style={secretStyle}>{setup.secret}</code>
            </div>
            <h2 style={sectionTitleStyle}>2. Enter a code from the app</h2>
            <form onSubmit={(event) => void confirmAuthenticator(event)} style={formStyle}>
              <label style={fieldStyle}>
                <span>6-digit authenticator code</span>
                <input
                  aria-label="6-digit authenticator code"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  style={inputStyle}
                />
              </label>
              <button type="submit" disabled={busy || code.length !== 6} style={primaryButtonStyle}>
                {busy ? "Checking…" : "Verify app"}
              </button>
            </form>
            <button
              type="button"
              onClick={() => {
                setSetup(null);
                setCode("");
              }}
              style={textButtonStyle}
            >
              Cancel setup
            </button>
          </section>
        ) : hasAuthenticator ? (
          <section aria-labelledby="enabled-title" style={sectionStyle}>
            <div style={inlineStyle}>
              <Glyph name="check" size={18} />
              <h2 id="enabled-title" style={sectionTitleStyle}>
                Authenticator app is set up
              </h2>
            </div>
            <p style={mutedStyle}>
              At sign-in, enter your password and then the current 6-digit code from your app. Use a
              recovery code if your phone is unavailable.
            </p>
            <form onSubmit={(event) => void regenerateRecoveryCodes(event)} style={formStyle}>
              <label style={fieldStyle}>
                <span>Confirm your password to create a new recovery-code set</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  style={inputStyle}
                />
              </label>
              <button type="submit" disabled={busy || !password} style={secondaryButtonStyle}>
                {busy ? "Creating…" : "Create new recovery codes"}
              </button>
            </form>
            {onboarding && returnTo ? (
              <Link to={returnTo} style={linkStyle}>
                Continue to organization selection
              </Link>
            ) : null}
          </section>
        ) : (
          <section aria-labelledby="setup-title" style={sectionStyle}>
            <h2 id="setup-title" style={sectionTitleStyle}>
              Add an authenticator app
            </h2>
            <p style={mutedStyle}>
              Confirm your password to begin. We will ask you to verify one code before the app can
              be used to sign in.
            </p>
            <form onSubmit={(event) => void beginSetup(event)} style={formStyle}>
              <label style={fieldStyle}>
                <span>Password</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  style={inputStyle}
                />
              </label>
              <button type="submit" disabled={busy || !password} style={primaryButtonStyle}>
                {busy ? "Preparing setup…" : "Set up authenticator app"}
              </button>
            </form>
            {onboarding ? (
              <Link to={loginPasskeyUrl} style={linkStyle}>
                Use a passkey instead
              </Link>
            ) : null}
          </section>
        )}

        {onboarding ? (
          <button type="button" onClick={() => void signOutAndRestart()} style={subtleLinkStyle}>
            Sign out and start again
          </button>
        ) : null}
      </div>
    </CenteredCardLayout>
  );
}

function parseTotpUri(value: string): { secret: string } | null {
  try {
    const uri = new URL(value);
    const secret = uri.searchParams.get("secret");
    return uri.protocol === "otpauth:" && uri.hostname === "totp" && secret ? { secret } : null;
  } catch {
    return null;
  }
}

function makeTotpQr(value: string): string | null {
  if (!parseTotpUri(value)) return null;
  try {
    const qrcode = bwip.qrcode as unknown as SvgEncoder;
    return qrcode(
      { bcid: "qrcode", text: value, eclevel: "M", scale: 4, padding: 4 },
      bwip.drawingSVG(),
    );
  } catch {
    return null;
  }
}

const contentStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "1rem",
  width: "100%",
};
const titleStyle: CSSProperties = {
  margin: "0.25rem 0",
  fontFamily: t.fontDisplay,
  fontWeight: 500,
  fontSize: "1.35rem",
  color: t.onSurface,
};
const sectionTitleStyle: CSSProperties = {
  margin: 0,
  fontSize: "1rem",
  fontWeight: 600,
  color: t.onSurface,
};
const mutedStyle: CSSProperties = {
  margin: "0.25rem 0 0",
  color: t.onSurfaceVariant,
  fontSize: "0.88rem",
  lineHeight: 1.5,
};
const sectionStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.8rem",
  padding: "1rem",
  border: `1px solid ${t.outlineVariant}`,
  borderRadius: t.radiusMd,
  background: t.surfaceLow,
};
const formStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: "0.8rem" };
const fieldStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.35rem",
  color: t.onSurfaceVariant,
  fontSize: "0.8rem",
};
const inputStyle: CSSProperties = {
  padding: "0.65rem 0.75rem",
  border: "none",
  borderRadius: t.radiusMd,
  background: t.surface,
  color: t.onSurface,
  fontSize: "0.95rem",
};
const primaryButtonStyle: CSSProperties = {
  padding: "0.7rem 1rem",
  border: "none",
  borderRadius: "9999px",
  background: t.primary,
  color: t.onPrimary,
  cursor: "pointer",
  fontWeight: 600,
};
const secondaryButtonStyle: CSSProperties = {
  alignSelf: "flex-start",
  padding: "0.55rem 0.8rem",
  border: `1px solid ${t.outlineVariant}`,
  borderRadius: t.radiusMd,
  background: "transparent",
  color: t.onSurface,
  cursor: "pointer",
  fontWeight: 600,
};
const textButtonStyle: CSSProperties = {
  alignSelf: "flex-start",
  border: "none",
  background: "transparent",
  color: t.primary,
  cursor: "pointer",
  padding: 0,
};
const linkStyle: CSSProperties = {
  color: t.primary,
  textDecoration: "none",
  fontSize: "0.88rem",
  fontWeight: 600,
};
const primaryLinkStyle: CSSProperties = {
  ...linkStyle,
  display: "inline-block",
  padding: "0.7rem 1rem",
  borderRadius: "9999px",
  background: t.primary,
  color: t.onPrimary,
  textAlign: "center",
};
const subtleLinkStyle: CSSProperties = {
  alignSelf: "center",
  border: 0,
  background: "none",
  color: t.onSurfaceVariant,
  cursor: "pointer",
  fontFamily: "inherit",
  padding: 0,
  textDecoration: "none",
  textAlign: "center",
  fontSize: "0.8rem",
};
const noticeStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.55rem",
  padding: "0.7rem",
  borderRadius: t.radiusMd,
  background: "var(--color-primary-tint)",
  color: t.onSurface,
  fontSize: "0.84rem",
};
const errorStyle: CSSProperties = {
  margin: 0,
  padding: "0.65rem 0.75rem",
  borderRadius: t.radiusMd,
  background: "color-mix(in srgb, var(--color-error) 10%, transparent)",
  color: t.error,
  fontSize: "0.85rem",
};
const qrStyle: CSSProperties = {
  alignSelf: "center",
  width: "13rem",
  height: "13rem",
  padding: "0.5rem",
  background: "white",
  borderRadius: t.radiusMd,
};
const secretStyle: CSSProperties = {
  display: "block",
  padding: "0.65rem",
  overflowWrap: "anywhere",
  borderRadius: t.radiusMd,
  background: t.surface,
  color: t.onSurface,
  fontSize: "0.85rem",
  userSelect: "all",
};
const codesStyle: CSSProperties = {
  minHeight: "10rem",
  width: "100%",
  padding: "0.75rem",
  resize: "vertical",
  border: `1px solid ${t.outlineVariant}`,
  borderRadius: t.radiusMd,
  background: t.surface,
  color: t.onSurface,
  fontFamily: t.fontMono,
  lineHeight: 1.7,
};
const checkStyle: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: "0.55rem",
  color: t.onSurface,
  fontSize: "0.85rem",
};
const inlineStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.55rem",
  color: "var(--color-success)",
};
