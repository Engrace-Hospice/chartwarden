// The console sign-in: email + password, or a passkey. A passkey is the only factor the platform roles can satisfy at
// organization selection (CW-AC-45), so the button runs the same Better Auth ceremony as the staff app's /login/passkey
// and then hands off to the organization picker exactly like the password path. Every refusal is one announced message.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JSX } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Login } from "./login";

const auth = vi.hoisted(() => ({
  email: vi.fn(),
  passkey: vi.fn(),
}));
vi.mock("./auth-client", () => ({
  authClient: { signIn: { email: auth.email, passkey: auth.passkey } },
}));

function Where(): JSX.Element {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

function mount(): void {
  render(
    <MemoryRouter initialEntries={["/login"]}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

// A busy button's name gains the spinner's "Working" prefix, so match the label, not the whole name.
const passkeyButton = (): HTMLElement =>
  screen.getByRole("button", { name: /Sign in with a passkey$/ });

beforeEach(() => {
  auth.email.mockReset();
  auth.passkey.mockReset();
  vi.stubGlobal("PublicKeyCredential", class {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Login with a passkey", () => {
  it("offers the passkey button next to the password form", () => {
    mount();

    passkeyButton();
    screen.getByRole("button", { name: /^Sign in$/ });
    screen.getByRole("textbox", { name: "Email" });
  });

  it("runs the passkey ceremony and goes to the organization picker, like the password path", async () => {
    auth.passkey.mockResolvedValue({ data: {}, error: null });
    mount();

    fireEvent.click(passkeyButton());

    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toBe("/login/organization"),
    );
    expect(auth.passkey).toHaveBeenCalledTimes(1);
    expect(auth.email).not.toHaveBeenCalled();
  });

  it("shows the passkey button busy while the ceremony is open", async () => {
    let finish: (value: unknown) => void = () => {};
    auth.passkey.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    mount();

    fireEvent.click(passkeyButton());

    await waitFor(() => expect(passkeyButton().getAttribute("aria-busy")).toBe("true"));
    finish({ data: {}, error: null });
    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toBe("/login/organization"),
    );
  });

  it("says the ceremony was cancelled or found no passkey, and stays on the sign-in", async () => {
    auth.passkey.mockResolvedValue({
      data: null,
      error: {
        code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY",
        message: "Auth cancelled",
        status: 400,
      },
    });
    mount();

    fireEvent.click(passkeyButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("cancelled");
    expect(alert.textContent).toContain("no passkey");
    expect(screen.queryByTestId("where")).toBeNull();
    expect(passkeyButton().getAttribute("aria-busy")).not.toBe("true");
  });

  it("reads Better Auth's AUTH_CANCELLED (a status 400 with a ceremony code) as a cancellation, not a server refusal", async () => {
    auth.passkey.mockResolvedValue({
      data: null,
      error: { code: "AUTH_CANCELLED", message: "Auth cancelled", status: 400 },
    });
    mount();

    fireEvent.click(passkeyButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("cancelled");
    expect(alert.textContent).not.toContain("could not be verified");
  });

  it("locks the password button while a passkey ceremony is open, and the reverse", async () => {
    let finish: (value: unknown) => void = () => {};
    auth.passkey.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    mount();

    fireEvent.click(passkeyButton());

    await waitFor(() => expect(passkeyButton().getAttribute("aria-busy")).toBe("true"));
    expect((screen.getByRole("button", { name: /^Sign in$/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    finish({ data: null, error: { code: "AUTH_CANCELLED", status: 400 } });
    await screen.findByRole("alert");
  });

  it("locks the passkey button while a password sign-in is pending", async () => {
    let finish: (value: unknown) => void = () => {};
    auth.email.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    mount();
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), {
      target: { value: "ops@example.test" },
    });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "pw-for-test" } });

    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));

    await waitFor(() => expect((passkeyButton() as HTMLButtonElement).disabled).toBe(true));
    finish({ data: null, error: { message: "Invalid" } });
    await screen.findByRole("alert");
    expect((passkeyButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([
    [429, "Too many sign-in attempts"],
    [503, "service is unavailable"],
  ])("does not call a %i on the passkey endpoints a verification failure", async (status, text) => {
    auth.passkey.mockResolvedValue({ data: null, error: { status, message: "x" } });
    mount();

    fireEvent.click(passkeyButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(text);
    expect(alert.textContent).not.toContain("could not be verified");
  });

  it("explains a refused relying-party id as a passkey registered for another address", async () => {
    auth.passkey.mockResolvedValue({
      data: null,
      error: { code: "ERROR_INVALID_RP_ID", message: "Auth cancelled", status: 400 },
    });
    mount();

    fireEvent.click(passkeyButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("different address");
    expect(alert.textContent).toContain("Contact your administrator");
  });

  it("names a server refusal of the assertion, not a cancellation", async () => {
    auth.passkey.mockResolvedValue({
      data: null,
      error: { code: "AUTHENTICATION_FAILED", status: 400, message: "Authentication failed" },
    });
    mount();

    fireEvent.click(passkeyButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("could not be verified");
  });

  it("says so, without opening a ceremony, when the browser has no passkey support", async () => {
    vi.stubGlobal("PublicKeyCredential", undefined);
    mount();

    fireEvent.click(passkeyButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("does not support passkeys");
    expect(auth.passkey).not.toHaveBeenCalled();
  });

  it("recovers from a thrown request: one message, the button usable again", async () => {
    auth.passkey.mockRejectedValue(new TypeError("Failed to fetch"));
    mount();

    fireEvent.click(passkeyButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not reach the server");
    expect((passkeyButton() as HTMLButtonElement).disabled).toBe(false);
    expect(passkeyButton().getAttribute("aria-busy")).not.toBe("true");
  });
});

describe("Login with a password", () => {
  const fill = (): void => {
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), {
      target: { value: "ops@example.test" },
    });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "pw-for-test" } });
  };

  it("still goes to the organization picker on success", async () => {
    auth.email.mockResolvedValue({ data: {}, error: null });
    mount();
    fill();

    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));

    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toBe("/login/organization"),
    );
    expect(auth.email).toHaveBeenCalledWith({ email: "ops@example.test", password: "pw-for-test" });
  });

  it("keeps the credential error", async () => {
    auth.email.mockResolvedValue({ data: null, error: { message: "Invalid" } });
    mount();
    fill();

    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Sign-in failed. Check your email and password.");
  });

  it("sends an authenticator-app account to the passkey instead of a session that does not exist", async () => {
    auth.email.mockResolvedValue({ data: { twoFactorRedirect: true }, error: null });
    mount();
    fill();

    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("passkey");
    expect(screen.queryByTestId("where")).toBeNull();
  });

  it("does not call a rate limit or an outage a wrong password", async () => {
    auth.email.mockResolvedValueOnce({ data: null, error: { status: 429 } });
    mount();
    fill();

    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Too many sign-in attempts");

    auth.email.mockResolvedValueOnce({ data: null, error: { status: 503 } });
    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("service is unavailable"),
    );
  });

  it("recovers from a thrown request", async () => {
    auth.email.mockRejectedValue(new TypeError("Failed to fetch"));
    mount();
    fill();

    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not reach the server");
  });
});
