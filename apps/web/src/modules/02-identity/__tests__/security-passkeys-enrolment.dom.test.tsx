// @vitest-environment jsdom
// A person sent here by organization select's MFA_ENROLMENT_REQUIRED refusal sees why, registers a passkey, then
// explicitly proves it before returning to organization selection. WebAuthn ceremonies are mocked in jsdom.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PASSKEY_REGISTERED_STATE } from "../auth-continuation";
import { SecurityPasskeys } from "../security-passkeys";

const { listUserPasskeys, addPasskey, signInPasskey, signOut } = vi.hoisted(() => ({
  listUserPasskeys: vi.fn(),
  addPasskey: vi.fn(),
  signInPasskey: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("../auth-client", () => ({
  authClient: {
    signOut,
    signIn: { passkey: signInPasskey },
    passkey: { listUserPasskeys, addPasskey, deletePasskey: vi.fn() },
  },
}));

const BANNER = /Your role requires a passkey\. Add one here, then sign in with it to continue\./;
const SENT_BY_REFUSAL = "/login/passkey?returnTo=%2Flogin%2Forganization&enrolment=required";

function LocationProbe(): JSX.Element {
  const { pathname, search, state } = useLocation();
  return <output data-testid="at">{`${pathname}${search} ${JSON.stringify(state)}`}</output>;
}

function renderAt(url: string): void {
  render(
    <MemoryRouter initialEntries={[url]}>
      <SecurityPasskeys />
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe("SecurityPasskeys sent here by the MFA enrolment refusal", () => {
  beforeEach(() => {
    listUserPasskeys.mockReset().mockResolvedValue({ data: [], error: undefined });
    addPasskey.mockReset().mockResolvedValue({ data: {}, error: undefined });
    signInPasskey.mockReset().mockResolvedValue({ error: null });
    signOut.mockReset().mockResolvedValue({ error: null });
  });

  it("shows the banner when the enrolment=required flag is present", async () => {
    renderAt(SENT_BY_REFUSAL);

    expect(await screen.findByText(BANNER)).toBeTruthy();
  });

  it("shows no banner on a normal visit", async () => {
    renderAt("/security/passkeys");
    await screen.findByText("No passkeys");
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("shows no banner for a returnTo alone, as the optional onboarding prompt sends it", async () => {
    renderAt("/security/passkeys?returnTo=%2Fstaff");
    await screen.findByText("No passkeys");
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("shows no banner for an unrecognised enrolment value", async () => {
    renderAt("/login/passkey?enrolment=other");
    await screen.findByText("No passkeys");
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("asks the person to prove the new passkey before returning to organization selection", async () => {
    renderAt(SENT_BY_REFUSAL);

    fireEvent.click(await screen.findByRole("button", { name: "Register passkey" }));

    expect(await screen.findByRole("heading", { name: "Passkey added" })).toBeTruthy();
    expect(signInPasskey).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue with this passkey" }));

    await waitFor(() =>
      expect(screen.getByTestId("at").textContent).toBe(
        `/login/organization ${JSON.stringify(PASSKEY_REGISTERED_STATE)}`,
      ),
    );
  });

  it("keeps the person on the page if the new passkey sign-in is cancelled", async () => {
    signInPasskey.mockResolvedValueOnce({ error: { message: "cancelled" } });
    renderAt(SENT_BY_REFUSAL);

    fireEvent.click(await screen.findByRole("button", { name: "Register passkey" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue with this passkey" }));

    expect(await screen.findByText(/passkey was added/i)).toBeTruthy();
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login\/passkey/);
  });

  it("signs out when the person stops the required-passkey setup", async () => {
    signInPasskey.mockResolvedValueOnce({ error: { message: "cancelled" } });
    renderAt(SENT_BY_REFUSAL);
    fireEvent.click(await screen.findByRole("button", { name: "Register passkey" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue with this passkey" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login /);
  });

  it("stays on the screen, with the banner, when registration is cancelled", async () => {
    addPasskey.mockResolvedValueOnce({ data: null, error: { message: "cancelled" } });
    renderAt(SENT_BY_REFUSAL);

    fireEvent.click(await screen.findByRole("button", { name: "Register passkey" }));

    expect(await screen.findByText(/registration failed or was cancelled/i)).toBeTruthy();
    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login\/passkey/);
  });

  it("collapses an off-site returnTo to the app root, never the other host", async () => {
    renderAt("/login/passkey?returnTo=%2F%2Fevil.example&enrolment=required");

    fireEvent.click(await screen.findByRole("button", { name: "Register passkey" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue with this passkey" }));

    await waitFor(() => expect(screen.getByTestId("at").textContent).toMatch(/^\/ /));
  });
});
