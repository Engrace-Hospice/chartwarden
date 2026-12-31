// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthenticatorApp } from "../authenticator-app";

const { getSession, signOut, enable, verifyTotp, generateBackupCodes } = vi.hoisted(() => ({
  getSession: vi.fn(),
  signOut: vi.fn(),
  enable: vi.fn(),
  verifyTotp: vi.fn(),
  generateBackupCodes: vi.fn(),
}));

vi.mock("../auth-client", () => ({
  authClient: {
    getSession: (...args: unknown[]) => getSession(...args),
    signOut: (...args: unknown[]) => signOut(...args),
    twoFactor: {
      enable: (...args: unknown[]) => enable(...args),
      verifyTotp: (...args: unknown[]) => verifyTotp(...args),
      generateBackupCodes: (...args: unknown[]) => generateBackupCodes(...args),
    },
  },
}));

function LocationProbe(): JSX.Element {
  const { pathname, state } = useLocation();
  return <output data-testid="at">{`${pathname} ${JSON.stringify(state)}`}</output>;
}

function renderAt(url: string): void {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/login/security" element={<AuthenticatorApp />} />
        <Route path="/security/authenticator" element={<AuthenticatorApp />} />
        <Route path="/login/organization" element={<p>organization page</p>} />
        <Route path="/login/passkey" element={<p>passkey page</p>} />
        <Route path="/login" element={<p>login page</p>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

const TOTP_URI =
  "otpauth://totp/ChartWarden%3Astaff%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=ChartWarden";

describe("authenticator app setup and recovery codes", () => {
  beforeEach(() => {
    getSession.mockReset().mockResolvedValue({
      data: { user: { id: "u-1", email: "staff@example.test", twoFactorEnabled: false } },
      error: null,
    });
    signOut.mockReset().mockResolvedValue({ error: null });
    enable.mockReset().mockResolvedValue({
      data: { method: "totp", totpURI: TOTP_URI, backupCodes: ["ABCD-EFGH", "IJKL-MNOP"] },
      error: null,
    });
    verifyTotp.mockReset().mockResolvedValue({ error: null });
    generateBackupCodes.mockReset().mockResolvedValue({
      data: { backupCodes: ["NEW-CODE-ONE", "NEW-CODE-TWO"] },
      error: null,
    });
  });

  it("shows a local QR and setup key, verifies a code, then waits for recovery-code acknowledgement", async () => {
    renderAt(
      "/login/security?returnTo=%2Flogin%2Forganization&enrolment=required&requirement=second_factor",
    );

    fireEvent.change(await screen.findByLabelText("Password"), {
      target: { value: "ValidPassword#123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" }));

    expect(await screen.findByRole("img", { name: "Authenticator setup QR code" })).toBeTruthy();
    expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("6-digit authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify app" }));

    expect(await screen.findByLabelText("Recovery codes")).toBeTruthy();
    expect(verifyTotp).toHaveBeenCalledWith({ code: "123456" });
    const continueButton = screen.getByRole("button", { name: "Continue to your organization" });
    expect((continueButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I saved these codes/));
    fireEvent.click(continueButton);

    await waitFor(() =>
      expect(screen.getByTestId("at").textContent).toContain("/login/organization"),
    );
    expect(screen.getByTestId("at").textContent).toContain("authenticatorRegistered");
  });

  it("keeps the setup secret on screen when the first code is incorrect", async () => {
    verifyTotp.mockResolvedValueOnce({ error: { message: "invalid code" } });
    renderAt("/login/security?returnTo=%2Flogin%2Forganization&enrolment=required");

    fireEvent.change(await screen.findByLabelText("Password"), {
      target: { value: "ValidPassword#123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" }));
    fireEvent.change(await screen.findByLabelText("6-digit authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify app" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/check the time on your phone/i);
    expect(screen.getByRole("img", { name: "Authenticator setup QR code" })).toBeTruthy();
  });

  it("regenerates the recovery-code set from security settings after password confirmation", async () => {
    getSession.mockResolvedValueOnce({
      data: { user: { id: "u-1", email: "staff@example.test", twoFactorEnabled: true } },
      error: null,
    });
    renderAt("/security/authenticator");

    fireEvent.change(await screen.findByLabelText(/Confirm your password/), {
      target: { value: "ValidPassword#123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create new recovery codes" }));

    expect(await screen.findByLabelText("Recovery codes")).toHaveValue(
      "NEW-CODE-ONE\nNEW-CODE-TWO",
    );
    expect(generateBackupCodes).toHaveBeenCalledWith({ password: "ValidPassword#123" });
    fireEvent.click(screen.getByLabelText(/I saved these codes/));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Authenticator app is set up");
  });

  it("explains that a passkey-required role cannot use TOTP as a substitute", async () => {
    renderAt("/login/security?requirement=passkey&returnTo=%2Flogin%2Forganization");
    expect(
      await screen.findByRole("heading", { name: "Your role requires a passkey" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Set up a passkey" }).getAttribute("href")).toContain(
      "/login/passkey",
    );
    expect(enable).not.toHaveBeenCalled();
  });

  it("actually signs out when the user leaves first-time setup", async () => {
    renderAt("/login/security?enrolment=required&requirement=second_factor");
    fireEvent.click(await screen.findByRole("button", { name: "Sign out and start again" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
    expect(screen.getByTestId("at").textContent).toContain("/login ");
  });
});
