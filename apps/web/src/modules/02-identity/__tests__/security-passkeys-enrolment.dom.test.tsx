// @vitest-environment jsdom
// A person sent here by organization select's MFA_ENROLMENT_REQUIRED refusal sees why; a normal visit does not.
// After registering, the screen returns them to `returnTo` carrying the loop-guard state. The WebAuthn ceremony itself
// (authClient.passkey.addPasskey) is mocked: a real authenticator is not available in jsdom.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PASSKEY_REGISTERED_STATE } from "../auth-continuation";
import { SecurityPasskeys } from "../security-passkeys";

const { listUserPasskeys, addPasskey } = vi.hoisted(() => ({
  listUserPasskeys: vi.fn(),
  addPasskey: vi.fn(),
}));

vi.mock("../auth-client", () => ({
  authClient: { passkey: { listUserPasskeys, addPasskey, deletePasskey: vi.fn() } },
}));

// The suite runs without vitest globals, so Testing Library does not unmount between tests on its own.
afterEach(cleanup);

const BANNER = /A passkey is required for your role\. Register one now\./;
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

  it("returns to organization selection, with the loop-guard state, after registering", async () => {
    renderAt(SENT_BY_REFUSAL);

    fireEvent.click(await screen.findByRole("button", { name: "Register passkey" }));

    await waitFor(() =>
      expect(screen.getByTestId("at").textContent).toBe(
        `/login/organization ${JSON.stringify(PASSKEY_REGISTERED_STATE)}`,
      ),
    );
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

    await waitFor(() => expect(screen.getByTestId("at").textContent).toMatch(/^\/ /));
  });
});
