import type { ApiClient } from "@chartwarden/ui";
import { ApiClientProvider } from "@chartwarden/ui";
// @vitest-environment jsdom
// The server refuses `select-organization` until the membership's MFA requirement is enrolled and proved. First-time
// users go to passkey enrollment for passkey-required roles, or to authenticator/passkey setup for other staff roles.
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberPendingNotificationLink } from "../../../shell/pending-deep-link";
import { PASSKEY_REGISTERED_STATE } from "../auth-continuation";
import { OrganizationSelect } from "../organization-select";

const MEMBERSHIP = {
  membershipId: "m-1",
  organizationId: "o-1",
  organizationName: "Cedar Ridge Hospice",
  status: "active",
  isAdmin: true,
  defaultLocationIds: [],
};

function LocationProbe(): JSX.Element {
  const { pathname, search, state } = useLocation();
  return <output data-testid="at">{`${pathname}${search} ${JSON.stringify(state)}`}</output>;
}

function renderInRouter(
  client: ApiClient,
  entry: { pathname: string; state?: unknown } = { pathname: "/login/organization" },
): void {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <ApiClientProvider client={client}>
        <Routes>
          <Route path="/login/organization" element={<OrganizationSelect />} />
          <Route path="/login/passkey" element={<p>Passkey registration screen</p>} />
          <Route path="/login/security" element={<p>Authenticator setup screen</p>} />
        </Routes>
        <LocationProbe />
      </ApiClientProvider>
    </MemoryRouter>,
  );
}

function renderWithSelectError(error: unknown, afterRegistration = false): void {
  const client = {
    GET: vi.fn(async (path: string) =>
      path.endsWith("/credential-status")
        ? { data: { passwordChangeRequired: false } }
        : { data: { memberships: [MEMBERSHIP] } },
    ),
    POST: vi.fn(async () => ({ data: undefined, error })),
  } as unknown as ApiClient;
  renderInRouter(client, {
    pathname: "/login/organization",
    state: afterRegistration ? PASSKEY_REGISTERED_STATE : null,
  });
}

const refusal = (
  message: string,
  requirement: "passkey" | "second_factor" = "passkey",
  reason: "not_enrolled" | "not_verified" = "not_enrolled",
) => ({
  error: {
    code: "MFA_ENROLMENT_REQUIRED",
    message,
    details: [
      { field: "requirement", code: "MFA_REQUIREMENT", message: requirement },
      { field: "reason", code: "MFA_DENIAL_REASON", message: reason },
    ],
    correlationId: "c",
  },
});

const NO_PASSKEY = "register a passkey before continuing (required for your role)";
const REGISTRATION_URL = `/login/passkey?returnTo=${encodeURIComponent("/login/organization")}&enrolment=required&requirement=passkey`;

describe("OrganizationSelect MFA refusal", () => {
  it("sends a passkey-required role to passkey registration, returning to organization selection", async () => {
    renderWithSelectError(refusal(NO_PASSKEY));

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    await vi.waitFor(() =>
      expect(screen.getByTestId("at").textContent).toContain(REGISTRATION_URL),
    );
    expect(await screen.findByText("Passkey registration screen")).toBeTruthy();
    expect(screen.queryByText(/Unavailable/)).toBeNull();
  });

  it("shows a sign-in-again action, and no redirect loop, after an enrollment return could not prove the factor", async () => {
    renderWithSelectError(refusal(NO_PASSKEY), true);

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    expect(await screen.findByText(/sign-in factor is ready/i)).toBeTruthy();
    const link = screen.getByRole("link", { name: /sign in again/i });
    expect(link.getAttribute("href")).toBe("/login?factor=passkey");
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login\/organization /);
  });

  it("sends a user who has a passkey but did not prove it this session back to sign in, without redirecting", async () => {
    renderWithSelectError(
      refusal(
        "sign in again with your passkey before continuing (required for your role)",
        "passkey",
        "not_verified",
      ),
    );

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    const link = await screen.findByRole("link", { name: /sign in again/i });
    expect(link.getAttribute("href")).toBe("/login?factor=passkey");
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login\/organization /);
  });

  it("sends a normal staff role with no factor to authenticator or passkey setup", async () => {
    renderWithSelectError(
      refusal(
        "enrol an authenticator app or passkey before continuing (required for your role)",
        "second_factor",
        "not_enrolled",
      ),
    );

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    expect(await screen.findByText("Authenticator setup screen")).toBeTruthy();
    expect(screen.getByTestId("at").textContent).toContain(
      `/login/security?returnTo=${encodeURIComponent("/login/organization")}&enrolment=required&requirement=second_factor`,
    );
  });

  it("keeps the generic message and does not redirect for any other 403 code", async () => {
    renderWithSelectError({ error: { code: "FORBIDDEN", message: "no", correlationId: "c" } });

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    expect(await screen.findByText(/contact your administrator/i)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login\/organization /);
  });

  it("keeps the generic message when the request itself fails", async () => {
    const client = {
      GET: vi.fn(async (path: string) =>
        path.endsWith("/credential-status")
          ? { data: { passwordChangeRequired: false } }
          : { data: { memberships: [MEMBERSHIP] } },
      ),
      POST: vi.fn(async () => {
        throw new Error("network down");
      }),
    } as unknown as ApiClient;
    renderInRouter(client);

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    expect(await screen.findByText(/contact your administrator/i)).toBeTruthy();
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login\/organization /);
  });
});

// On a live tenant host a single membership is bound without a click, so the refusal arrives from the load effect.
describe("OrganizationSelect MFA refusal on a tenant host with one membership", () => {
  function renderTenantHostRefused(afterRegistration: boolean): void {
    const client = {
      GET: vi.fn(async (path: string) => {
        if (path.endsWith("/credential-status")) return { data: { passwordChangeRequired: false } };
        if (path === "/api/v1/public/tenant") return { data: { status: "active" } };
        return { data: { memberships: [MEMBERSHIP] } };
      }),
      // The wire envelope is `{ error: { code, message } }`; the client hands back that whole body as `error`.
      POST: vi.fn(async () => ({ data: undefined, error: refusal(NO_PASSKEY) })),
    } as unknown as ApiClient;
    renderInRouter(client, {
      pathname: "/login/organization",
      state: afterRegistration ? PASSKEY_REGISTERED_STATE : null,
    });
  }

  it("redirects to registration without a click on the first refusal", async () => {
    renderTenantHostRefused(false);

    expect(await screen.findByText("Passkey registration screen")).toBeTruthy();
    expect(screen.getByTestId("at").textContent).toContain(REGISTRATION_URL);
  });

  it("shows the error page with the register link, not a bare picker or a redirect, after coming back", async () => {
    renderTenantHostRefused(true);

    expect(await screen.findByText(/sign-in factor is ready/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /sign in again/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cedar Ridge Hospice/ })).toBeNull();
    expect(screen.getByTestId("at").textContent).toMatch(/^\/login\/organization /);
  });
});

describe("OrganizationSelect finishing a notification link", () => {
  const assign = vi.fn();
  beforeEach(() => {
    window.sessionStorage.clear();
    assign.mockClear();
    vi.stubGlobal("location", { ...window.location, assign });
  });
  afterEach(() => vi.unstubAllGlobals());

  function renderSelectSucceeding(): void {
    const client = {
      GET: vi.fn(async (path: string) =>
        path.endsWith("/credential-status")
          ? { data: { passwordChangeRequired: false } }
          : { data: { memberships: [MEMBERSHIP] } },
      ),
      POST: vi.fn(async () => ({ data: {}, error: undefined })),
    } as unknown as ApiClient;
    renderInRouter(client);
  }

  it("loads the rebuilt /n/<id> when a link was stashed before sign-in", async () => {
    rememberPendingNotificationLink("/n/abc-123");
    renderSelectSucceeding();

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/n/abc-123"));
  });

  it("loads the home page when nothing was stashed", async () => {
    renderSelectSucceeding();

    fireEvent.click(await screen.findByRole("button", { name: /Cedar Ridge Hospice/ }));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
  });
});
