import { ApiClientProvider, ToastProvider, createApiClient } from "@chartwarden/ui";
// #821: the MAC credential upsert keeps its Idempotency-Key only after a thrown fetch.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { SessionProvider } from "../../../shell/session";
import { MacCredentials } from "../mac-credentials";
import { type Script, scriptedFetch } from "./idempotency-test-utils";

const PE = "77777777-7777-4777-8777-777777777777";

const SESSION = {
  userId: "u",
  organizationId: "org-1",
  membershipId: "m-1",
  roles: ["org_admin"],
  permissions: ["billing.mac_credential.read", "billing.mac_credential.manage"],
  isAdmin: false,
};

function getBody(path: string): unknown {
  if (path === "/api/v1/provider-entities")
    return {
      items: [{ id: PE, legalName: "Engrace Hospice", ccn: "381588", status: "active", npi: null }],
      nextCursor: null,
    };
  return { items: [], nextCursor: null, hasMore: false };
}

function mount(script: Script, validationMessage?: string): string[] {
  const { keys, fetchStub } = scriptedFetch(script, getBody, () => ({
    error: {
      code: "VALIDATION_FAILED",
      message: "request validation failed",
      ...(validationMessage
        ? { details: [{ field: "baaRecordRef", message: validationMessage }] }
        : {}),
    },
  }));
  render(
    <ApiClientProvider client={createApiClient({ baseUrl: "http://localhost", fetch: fetchStub })}>
      <SessionProvider session={SESSION}>
        <ToastProvider>
          <MemoryRouter>
            <MacCredentials />
          </MemoryRouter>
        </ToastProvider>
      </SessionProvider>
    </ApiClientProvider>,
  );
  return keys;
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function fillForm(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Add credential" }));
  const dialog = await screen.findByRole("dialog", { name: "MAC credential upsert" });
  const box = within(dialog).getByRole("combobox", { name: /Provider entity/ });
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: "Eng" } });
  fireEvent.click(await screen.findByRole("option", { name: /Engrace Hospice/ }));
  type("Submitter id", "SUB1");
  type("Trading partner id", "TP1");
  type("Client id", "client-1");
  type("Client secret (write-only)", "s3cret");
}

/** Open the attestation ceremony and wait for the single write to land and the ceremony to close. */
const sign = async (expected: number, keys: string[]) => {
  fireEvent.click(screen.getByRole("button", { name: "Save with step-up" }));
  const affirm = screen.getByRole("checkbox") as HTMLInputElement;
  if (!affirm.checked) fireEvent.click(affirm);
  fireEvent.click(screen.getByRole("button", { name: "Sign & save" }));
  await waitFor(() => expect(keys.length).toBe(expected));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Sign & save" })).toBeNull());
};

afterEach(() => cleanup());

describe("MAC credential Idempotency-Key (#821)", () => {
  it("shows the current HH&H contractor for the historical J6 enum value", async () => {
    mount([]);
    const options = await screen.findAllByRole("option", { name: "HH&H · J6 (Wellpoint)" });
    expect(options.length).toBe(2);
    expect(options.every((option) => option.getAttribute("value") === "ngs_j6")).toBe(true);
  });

  it("reuses the key when the first save threw", async () => {
    const keys = mount(["throw"]);
    await fillForm();
    await sign(1, keys);
    await sign(2, keys);
    expect(keys[1]).toBe(keys[0]);
  });

  it("shows only Medicare provider routing in the synthetic onboarding lane", async () => {
    const requests: string[] = [];
    const fetchStub = async (input: RequestInfo | URL): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push(new URL(url, "http://localhost").pathname);
      return new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    render(
      <ApiClientProvider
        client={createApiClient({ baseUrl: "http://localhost", fetch: fetchStub })}
      >
        <SessionProvider
          session={{
            ...SESSION,
            organizationStage: "onboarding",
            syntheticBillingPreparation: true,
          }}
        >
          <ToastProvider>
            <MemoryRouter>
              <MacCredentials />
            </MemoryRouter>
          </ToastProvider>
        </SessionProvider>
      </ApiClientProvider>,
    );

    expect(
      (await screen.findAllByRole("heading", { name: "Medicare provider routing" })).length,
    ).toBe(2);
    expect(
      screen.getByText(/MAC credentials, Claim\.MD payer routing and enrollment settings/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save routing with step-up" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credential" })).toBeNull();
    expect(screen.queryByText("Claim.MD Medicare payer route & enrollment")).toBeNull();
    expect(requests).toEqual([]);
  });

  it("mints a new key after an HTTP error answer", async () => {
    const keys = mount([422]);
    await fillForm();
    await sign(1, keys);
    await sign(2, keys);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("mints a new key after a field edit following a thrown save", async () => {
    const keys = mount(["throw"]);
    await fillForm();
    await sign(1, keys);
    type("Submitter id", "SUB2");
    await sign(2, keys);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("shows the server's first field detail for a 422", async () => {
    const message = "BAA reference must not contain a patient identifier.";
    const keys = mount([422], message);
    await fillForm();
    await sign(1, keys);
    expect(await screen.findByText(message)).toBeTruthy();
  });
});
