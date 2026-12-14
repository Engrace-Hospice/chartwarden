// The organization picker: a signed-in platform-ops user chooses the org that binds the session. It lists only ACTIVE
// memberships (one row each, named by its Select button) and says so when there is none; choosing one POSTs the selection
// (busy while it is in flight) and then reloads the app; a failed load or selection is one announced error.
import { ApiClientProvider, createApiClient } from "@chartwarden/ui";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationSelect } from "./organization-select";

const SELECT_PATH = "/api/v1/auth/select-organization";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const membership = (id: string, organizationName: string, status: string, isAdmin = false) => ({
  membershipId: `membership-${id}`,
  organizationId: `org-${id}`,
  organizationName,
  status,
  isAdmin,
  defaultLocationIds: [],
});

interface Selection {
  path: string;
  method: string;
  body: unknown;
}

/** Mounts the picker; `memberships` answers the list, `onSelect` the selection POST (default: accepted). */
function mount(
  memberships: unknown[],
  options: {
    listStatus?: number;
    /** Replaces the list answer (e.g. to throw, or to answer with an empty body). */
    onList?: () => Response;
    onSelect?: () => Response | Promise<Response>;
  } = {},
): { selections: Selection[] } {
  const selections: Selection[] = [];
  const client = createApiClient({
    baseUrl: "http://localhost",
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      if (req.method === "GET" && options.onList) return options.onList();
      if (req.method === "GET")
        return options.listStatus && options.listStatus >= 400
          ? json(
              { error: { code: "INTERNAL", message: "boom", correlationId: "c" } },
              options.listStatus,
            )
          : json({ memberships });
      selections.push({
        path: new URL(req.url).pathname,
        method: req.method,
        body: await req.json(),
      });
      return options.onSelect ? options.onSelect() : json({});
    },
  });
  render(
    <ApiClientProvider client={client}>
      <MemoryRouter>
        <OrganizationSelect />
      </MemoryRouter>
    </ApiClientProvider>,
  );
  return { selections };
}

const assign = vi.fn();
beforeEach(() => {
  assign.mockClear();
  vi.stubGlobal("location", { ...window.location, assign });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OrganizationSelect list", () => {
  it("lists each active organization as a row with a Select button, hiding inactive memberships", async () => {
    mount([
      membership("1", "Cedar Ridge Hospice", "active", true),
      membership("2", "Maple Hollow Hospice", "active"),
      membership("3", "Old Org", "suspended"),
    ]);

    const list = await screen.findByRole("list", { name: "Your organizations" });
    const rows = within(list).getAllByRole("listitem");

    // Marker-less lists state their role: Safari/VoiceOver drops it from a bare <ul> with list-style: none.
    expect(list.getAttribute("role")).toBe("list");
    expect(rows).toHaveLength(2);
    within(rows[0] as HTMLElement).getByText("Cedar Ridge Hospice");
    within(rows[0] as HTMLElement).getByText("Admin");
    expect(within(rows[1] as HTMLElement).queryByText("Admin")).toBeNull();
    screen.getByRole("button", { name: "Select Cedar Ridge Hospice" });
    screen.getByRole("button", { name: "Select Maple Hollow Hospice" });
    expect(screen.queryByText("Old Org")).toBeNull();
  });

  it("says there are no active organizations when every membership is inactive", async () => {
    mount([membership("3", "Old Org", "suspended")]);

    await screen.findByText("No active organizations");
    screen.getByText("Your account has no active membership. Contact your administrator.");
    expect(screen.queryByRole("list", { name: "Your organizations" })).toBeNull();
  });
});

describe("OrganizationSelect choosing an organization", () => {
  it("posts the selection, shows it busy and locks the other rows, then reloads the app", async () => {
    let accept: (response: Response) => void = () => {};
    const { selections } = mount(
      [
        membership("1", "Cedar Ridge Hospice", "active"),
        membership("2", "Maple Hollow Hospice", "active"),
      ],
      {
        onSelect: () =>
          new Promise<Response>((resolve) => {
            accept = resolve;
          }),
      },
    );

    fireEvent.click(await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" }));

    await waitFor(() => expect(selections).toHaveLength(1));
    expect(selections[0]).toEqual({
      path: SELECT_PATH,
      method: "POST",
      body: { organizationId: "org-1" },
    });
    const chosen = screen.getByRole("button", { name: "Select Cedar Ridge Hospice" });
    expect(chosen.getAttribute("aria-busy")).toBe("true");
    expect((chosen as HTMLButtonElement).disabled).toBe(true);
    const other = screen.getByRole("button", { name: "Select Maple Hollow Hospice" });
    expect((other as HTMLButtonElement).disabled).toBe(true);
    expect(assign).not.toHaveBeenCalled();

    accept(json({}));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(selections).toHaveLength(1);
  });
});

describe("OrganizationSelect error states", () => {
  it("shows one announced error when the organizations cannot be loaded", async () => {
    mount([], { listStatus: 500 });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Unavailable");
    expect(alert.textContent).toContain("Could not load your organizations. Please sign in again.");
    // InlineAlert is the live region: a wrapper role would announce the same error twice.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByRole("list", { name: "Your organizations" })).toBeNull();
  });

  it("replaces the list with one announced error when the selection is refused", async () => {
    mount([membership("1", "Cedar Ridge Hospice", "active")], {
      onSelect: () =>
        json({ error: { code: "FORBIDDEN", message: "no", correlationId: "c" } }, 403),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Unavailable");
    expect(alert.textContent).toContain(
      "That organization could not be selected. Contact your administrator.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByRole("list", { name: "Your organizations" })).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("OrganizationSelect says why a selection was refused", () => {
  const refuse = (code: string, message: string, status = 403, correlationId = "corr-123") => ({
    onSelect: () => json({ error: { code, message, correlationId } }, status),
  });

  async function refusedWith(options: ReturnType<typeof refuse>): Promise<HTMLElement> {
    mount([membership("1", "Cedar Ridge Hospice", "active")], options);
    fireEvent.click(await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" }));
    const alert = await screen.findByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
    return alert;
  }

  it("asks for a fresh passkey sign-in when the session has not proved one, and links to it", async () => {
    const alert = await refusedWith(
      refuse(
        "MFA_ENROLMENT_REQUIRED",
        "sign in again with your passkey before continuing (required for your role)",
      ),
    );

    expect(alert.textContent).toContain("Unavailable");
    expect(alert.textContent).toContain("Sign out and sign in again with a passkey");
    expect(screen.getByRole("link", { name: "Sign in with a passkey" }).getAttribute("href")).toBe(
      "/login",
    );
  });

  it("tells an account with no passkey to register one in the staff web app", async () => {
    const alert = await refusedWith(
      refuse(
        "MFA_ENROLMENT_REQUIRED",
        "register a passkey before continuing (required for your role)",
      ),
    );

    expect(alert.textContent).toContain("Register a passkey in the staff web app");
    expect(alert.textContent).toContain("sign in here with it");
    expect(screen.queryByRole("link", { name: "Sign in with a passkey" })).toBeNull();
  });

  it.each([
    ["TENANT_HOST_MISMATCH", "Only members of the organization at this address"],
    ["NO_ACTIVE_MEMBERSHIP", "no active membership in that organization"],
    ["ORGANIZATION_NOT_ACTIVE", "That organization is not active"],
    ["SESSION_EXPIRED", "Your session has ended. Sign in again"],
    ["UNAUTHORIZED", "Your session has ended. Sign in again"],
    ["CSRF_VALIDATION_FAILED", "The request was refused as coming from an unexpected address"],
  ])("maps %s to its own message", async (code, expected) => {
    const alert = await refusedWith(
      refuse(code, "server text", code === "UNAUTHORIZED" ? 401 : 403),
    );

    expect(alert.textContent).toContain(expected);
    expect(alert.textContent).not.toContain("could not be selected");
  });

  it("falls back to the generic sentence with the reference id", async () => {
    const alert = await refusedWith(refuse("SOMETHING_ELSE", "boom", 500, "ref-9f2"));

    expect(alert.textContent).toContain(
      "That organization could not be selected. Contact your administrator.",
    );
    expect(alert.textContent).toContain("Reference: ref-9f2");
  });

  it("stays quiet about a reference when the refusal carries none", async () => {
    mount([membership("1", "Cedar Ridge Hospice", "active")], {
      onSelect: () => json({ error: { code: "SOMETHING_ELSE", message: "boom" } }, 500),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("Reference");
  });

  it("treats a refusal with an empty body as a refusal, never as a binding", async () => {
    mount([membership("1", "Cedar Ridge Hospice", "active")], {
      onSelect: () => new Response(null, { status: 502 }),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("could not be selected");
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows an error, not a spinner, when the organizations request is rejected", async () => {
    mount([], {
      onList: () => {
        throw new TypeError("Failed to fetch");
      },
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not reach the server");
  });

  it("does not read an empty-bodied refusal of the organizations request as an empty list", async () => {
    mount([], { onList: () => new Response(null, { status: 401 }) });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load your organizations");
    expect(screen.queryByText("No active organizations")).toBeNull();
  });

  it("offers Try again after a transient failure and brings the list back", async () => {
    let calls = 0;
    mount([membership("1", "Cedar Ridge Hospice", "active")], {
      onSelect: () => {
        calls += 1;
        if (calls === 1) throw new TypeError("Failed to fetch");
        return json({});
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" }));
    await screen.findByRole("alert");
    expect(screen.queryByRole("list", { name: "Your organizations" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    const again = await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" });
    fireEvent.click(again);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
  });

  it("offers no Try again where the remedy is to sign in again", async () => {
    await refusedWith(
      refuse(
        "MFA_ENROLMENT_REQUIRED",
        "sign in again with your passkey before continuing (required for your role)",
      ),
    );

    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("recovers from a thrown request instead of leaving the spinner up", async () => {
    mount([membership("1", "Cedar Ridge Hospice", "active")], {
      onSelect: () => {
        throw new TypeError("Failed to fetch");
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Select Cedar Ridge Hospice" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not reach the server");
    expect(assign).not.toHaveBeenCalled();
  });
});
