import type { ApiClient } from "@chartwarden/ui";
import { ApiClientProvider } from "@chartwarden/ui";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useMemo } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../../shell/session";
import { SessionProvider } from "../../../shell/session";
import { IntakeWorkspace } from "../intake-workspace";
import type { IntakeStageAction } from "../intake-workspace-actions";
import type { ReferralView } from "../referrals-api";

// The embedded task registers its footer action from a passive effect. These tests hold that
// registration back to widen the window right after a step change, so a footer click that lands
// before the action exists is observable and must never be silently lost.
const gate = vi.hoisted(() => ({
  holding: false,
  queued: [] as Array<() => void>,
}));

vi.mock("../referral-detail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../referral-detail")>();
  type Props = NonNullable<Parameters<typeof actual.ReferralDetail>[0]>;
  return {
    ...actual,
    ReferralDetail: (props: Props) => {
      const register = props.onStageActionChange;
      const delayed = useMemo(
        () =>
          register
            ? (action: IntakeStageAction | null): void => {
                if (gate.holding) gate.queued.push(() => register(action));
                else register(action);
              }
            : undefined,
        [register],
      );
      return <actual.ReferralDetail {...props} onStageActionChange={delayed} />;
    },
  };
});

function holdRegistration(): void {
  gate.holding = true;
}

async function releaseRegistration(): Promise<void> {
  gate.holding = false;
  await act(async () => {
    for (const apply of gate.queued.splice(0)) apply();
  });
}

const session: Session = {
  userId: "11111111-1111-4111-8111-111111111111",
  organizationId: "org-1",
  displayName: "Sarah Miller",
  permissions: ["referral.read", "referral.update", "referral.accept"],
};

const referral: ReferralView = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  state: "under_review",
  status: "under_review",
  version: 4,
  patientId: null,
  patientResolutionStatus: "unresolved",
  patientNameAtReceipt: "Robert Johnson",
  patientDobAtReceipt: "1954-05-08",
  sexAssignedAtBirth: "M",
  referringDxText: "Lung cancer with rapid decline",
  icd10TerminalPrimary: null,
  source: "fax",
  referrerName: "Dana Case",
  referrerOrganization: "Mercy General Hospital",
  referrerPhone: null,
  externalReferralId: "RF-2026-00184",
  priority: "urgent",
  assignedToUserId: null,
  receivedAt: "2026-08-27T09:42:00.000Z",
  reviewedAt: null,
  qualifiedAt: null,
  declinedAt: null,
  convertedAt: null,
  convertedAdmissionId: null,
  rejectionReason: null,
  qualificationBlockers: [
    { code: "PATIENT_UNRESOLVED", message: "Confirm or create the patient before qualification." },
  ],
};

const reviewBlocked: ReferralView = {
  ...referral,
  patientId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  patientResolutionStatus: "created",
  patientDobAtReceipt: null,
  referringDxText: "",
  referrerName: null,
  referrerOrganization: null,
  qualificationBlockers: [
    {
      code: "CLINICAL_INDICATION_MISSING",
      message: "A referral reason or clinical indication is required before qualification.",
    },
    {
      code: "SOURCE_INFORMATION_MISSING",
      message: "Referral source information is required before qualification.",
    },
  ],
};

function clientFor(value: ReferralView): ApiClient {
  let current = value;
  const ok = (): unknown => ({
    data: { id: current.id, state: current.status, version: current.version },
    error: undefined,
    response: new Response(null, { status: 200 }),
  });
  return {
    GET: vi.fn(async (path: string) => ({
      data: path === "/api/v1/referrals/{id}" ? current : { items: [] },
      error: undefined,
      response: new Response(null, { status: 200 }),
    })),
    POST: vi.fn(async (path: string) => {
      if (path.endsWith("/review")) {
        current = { ...current, state: "under_review", status: "under_review" };
        current = { ...current, version: current.version + 1 };
      }
      return ok();
    }),
    PATCH: vi.fn(async (_path: string, options: { body?: Record<string, unknown> }) => {
      current = { ...current, version: current.version + 1 };
      if (typeof options.body?.patientDobAtReceipt === "string") {
        current = { ...current, patientDobAtReceipt: options.body.patientDobAtReceipt };
      }
      return ok();
    }),
  } as unknown as ApiClient;
}

function renderWorkspace(value: ReferralView, entry = `/referrals/${value.id}/intake`): ApiClient {
  const client = clientFor(value);
  render(
    <MemoryRouter initialEntries={[entry]}>
      <ApiClientProvider client={client}>
        <SessionProvider session={session}>
          <Routes>
            <Route path="/referrals/:id/intake" element={<IntakeWorkspace />} />
          </Routes>
        </SessionProvider>
      </ApiClientProvider>
    </MemoryRouter>,
  );
  return client;
}

function footerButton(name: string): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

beforeEach(() => {
  gate.holding = false;
  gate.queued.length = 0;
});

describe("IntakeWorkspace footer action right after a step change", () => {
  it("guard: keeps 'Save & continue to patient matching' disabled until its action is registered, then saves", async () => {
    const client = renderWorkspace({ ...referral, state: "received", status: "received" });
    const start = await screen.findByRole("button", { name: "Start review & continue" });
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));

    holdRegistration();
    fireEvent.click(start);
    await screen.findByRole("heading", { name: "Verify the referral information" });

    const save = footerButton("Save & continue to patient matching");
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(client.PATCH).not.toHaveBeenCalled();

    await releaseRegistration();
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
  });

  it("does not swallow 'Save & return to Match patient' after switching to the verify step", async () => {
    const client = renderWorkspace(referral);
    const resolve = await screen.findByRole("button", { name: "Resolve patient match" });
    await waitFor(() => expect((resolve as HTMLButtonElement).disabled).toBe(false));

    holdRegistration();
    fireEvent.click(screen.getByRole("button", { name: /verify information/i }));
    await screen.findByRole("heading", { name: "Verify the referral information" });
    fireEvent.change(screen.getByLabelText("Date of birth"), {
      target: { value: "1958-06-24" },
    });

    const save = footerButton("Save & return to Match patient");
    fireEvent.click(save);
    expect(client.PATCH).not.toHaveBeenCalled();
    expect(save.disabled).toBe(true);

    await releaseRegistration();
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("heading", { name: "Patient Resolution" })).toBeTruthy();
  });

  it("does not swallow 'Save & return to Match patient' on a direct ?step=verify load", async () => {
    holdRegistration();
    const client = renderWorkspace(referral, `/referrals/${referral.id}/intake?step=verify`);
    await screen.findByRole("heading", { name: "Verify the referral information" });

    const save = footerButton("Save & return to Match patient");
    fireEvent.click(save);
    expect(client.PATCH).not.toHaveBeenCalled();
    expect(save.disabled).toBe(true);

    await releaseRegistration();
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
  });

  it("guard: keeps 'Save review information' disabled until its action is registered, then saves", async () => {
    holdRegistration();
    const client = renderWorkspace(reviewBlocked);
    await screen.findByRole("heading", { name: "Complete these required items" });
    fireEvent.change(screen.getByLabelText("Referral reason or diagnosis"), {
      target: { value: "Metastatic lung cancer with rapid functional decline" },
    });
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "Mercy General Hospital" },
    });

    const save = footerButton("Save review information");
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(client.PATCH).not.toHaveBeenCalled();

    await releaseRegistration();
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
  });
});
