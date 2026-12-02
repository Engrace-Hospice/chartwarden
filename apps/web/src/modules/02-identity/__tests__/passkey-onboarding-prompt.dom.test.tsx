// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../../../shell/session";
import type { Session } from "../../../shell/session";
import { PasskeyOnboardingPrompt } from "../passkey-onboarding-prompt";

const { listUserPasskeys } = vi.hoisted(() => ({ listUserPasskeys: vi.fn() }));

vi.mock("../auth-client", () => ({
  authClient: { passkey: { listUserPasskeys } },
}));

const session: Session = { userId: "user-1", organizationId: "org-1" };

function renderPrompt(): void {
  render(
    <MemoryRouter initialEntries={["/staff"]}>
      <SessionProvider session={session}>
        <PasskeyOnboardingPrompt />
        <label htmlFor="active-form-name">Full name</label>
        <input id="active-form-name" />
      </SessionProvider>
    </MemoryRouter>,
  );
}

describe("PasskeyOnboardingPrompt", () => {
  beforeEach(() => {
    listUserPasskeys.mockReset();
  });

  it("does not cover an active form when the passkey lookup resolves late", async () => {
    let resolveLookup!: (value: { data: never[]; error: undefined }) => void;
    listUserPasskeys.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    );
    renderPrompt();
    await waitFor(() => expect(listUserPasskeys).toHaveBeenCalledOnce());

    const input = screen.getByLabelText("Full name") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "Jordan Smith" } });
    await act(async () => resolveLookup({ data: [], error: undefined }));

    expect(input.value).toBe("Jordan Smith");
    expect(screen.queryByText("Make sensitive actions easier to verify")).toBeNull();
  });

  it("offers enrollment when the user has not interacted before the lookup resolves", async () => {
    listUserPasskeys.mockResolvedValueOnce({ data: [], error: undefined });
    renderPrompt();
    expect(await screen.findByText("Make sensitive actions easier to verify")).toBeTruthy();
  });
});
