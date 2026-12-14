import {
  Button,
  CenteredCardLayout,
  InlineAlert,
  TextField,
  focusFirstInvalid,
} from "@chartwarden/ui";
import type { FormEvent, JSX } from "react";
// apps/admin/src/shell — Sign in (M1/M34, ADR-0030). Adapted from
// apps/web/src/modules/02-identity/sign-in.tsx: email + password, or a passkey, through Better Auth's own client
// (@chartwarden/auth/client, NOT the generated REST client); on success the session cookie is set and we
// hand off to organization-select. Deliberately simplified vs. the tenant web app's version — no
// forgot-password flow, since this console has no self-service account recovery surface and platform-ops
// accounts are provisioned by hand, not self-registered. The platform roles need a PASSKEY proved on the session
// (CW-AC-45, mfa-policy.ts), so "Sign in with a passkey" is the path that reaches the console; a password-only session
// is refused at organization selection with a message that says so. Whether the signed-in account may use the
// console (platform_ops only) is decided after org selection by RequireChrome, not here.
// Laid out like the console's step-up page (the shared StepUpCard): brand lockup above the card, kit fields.
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { authClient } from "./auth-client";
import {
  AUTHENTICATOR_APP_ACCOUNT_MESSAGE,
  NETWORK_FAILURE_MESSAGE,
  PASSKEY_UNSUPPORTED_MESSAGE,
  browserSupportsPasskeys,
  passkeySignInMessage,
  passwordSignInMessage,
} from "./auth-messages";
import { BrandLockup } from "./brand-lockup";

type Pending = "password" | "passkey" | null;

export function Login(): JSX.Element {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [attempted, setAttempted] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setAttempted(true);
    if (!email.trim() || !password) {
      focusFirstInvalid(formRef.current);
      return;
    }
    setPending("password");
    setError(null);
    try {
      const { data, error: err } = await authClient.signIn.email({ email, password });
      if (err) {
        setError(passwordSignInMessage(err));
        return;
      }
      if (data?.twoFactorRedirect) {
        // The password alone opened no session; the authenticator-app challenge is not offered here (platform roles
        // need a passkey, which an authenticator code cannot stand in for), so say what to do instead.
        setError(AUTHENTICATOR_APP_ACCOUNT_MESSAGE);
        return;
      }
      navigate("/login/organization"); // bind the org for this session
    } catch {
      setError(NETWORK_FAILURE_MESSAGE);
    } finally {
      setPending(null);
    }
  }

  async function signInWithPasskey(): Promise<void> {
    setError(null);
    if (!browserSupportsPasskeys()) {
      setError(PASSKEY_UNSUPPORTED_MESSAGE);
      return;
    }
    setPending("passkey");
    try {
      const { error: err } = await authClient.signIn.passkey();
      if (err) {
        setError(passkeySignInMessage(err));
        return;
      }
      navigate("/login/organization"); // the session now carries a proved passkey
    } catch {
      setError(NETWORK_FAILURE_MESSAGE);
    } finally {
      setPending(null);
    }
  }

  return (
    <CenteredCardLayout brand={<BrandLockup />}>
      <form onSubmit={submit} ref={formRef} noValidate className="wx-form-stack">
        <div className="wx-auth-head">
          <h1>Sign in</h1>
          <p>Platform-ops console. Sign in to continue.</p>
        </div>
        <TextField
          label="Email"
          type="email"
          autoComplete="username"
          placeholder="you@chartwarden.com"
          required
          value={email}
          onChange={(ev) => setEmail(ev.target.value)}
          error={attempted && !email.trim() ? "Enter your email address." : undefined}
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          placeholder="••••••••••"
          required
          value={password}
          onChange={(ev) => setPassword(ev.target.value)}
          error={attempted && !password ? "Enter your password." : undefined}
        />
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        <Button
          type="submit"
          size="lg"
          loading={pending === "password"}
          disabled={pending !== null}
        >
          {pending === "password" ? "Signing in…" : "Sign in"}
        </Button>
        <Button
          type="button"
          tone="secondary"
          size="lg"
          loading={pending === "passkey"}
          disabled={pending !== null}
          onClick={() => void signInWithPasskey()}
        >
          Sign in with a passkey
        </Button>
      </form>
    </CenteredCardLayout>
  );
}
