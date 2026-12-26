// @vitest-environment jsdom
// Correcting a face-to-face: who is offered the request and the approval, and what stays readable.
// Fixtures are synthetic.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../shell/session";
import { SessionProvider } from "../../../shell/session";
import type { ElectionCertificationApi, FaceToFaceDetail } from "../election-certification-api";
import { F2fCorrectionCard } from "../face-to-face-correction";

function session(permissions: string[]): Session {
  return {
    userId: "11111111-1111-4111-8111-111111111111",
    organizationId: "org-1",
    displayName: "Test User",
    roles: [],
    permissions,
  };
}

const PENDING = {
  reason: "Recorded against the wrong benefit period.",
  createReplacement: true,
  requestedByUserId: "22222222-2222-4222-8222-222222222222",
  requestedAt: "2026-12-01T12:00:00.000Z",
  approvedByUserId: null,
  approvedAt: null,
  replacementFaceToFaceId: null,
};

function mount(
  detail: Partial<FaceToFaceDetail>,
  permissions: string[],
  api: Partial<ElectionCertificationApi> = {},
) {
  const onDone = vi.fn();
  render(
    <SessionProvider session={session(permissions)}>
      <F2fCorrectionCard
        api={api as ElectionCertificationApi}
        detail={{ id: "f2f-1", state: "attested", version: 3, ...detail }}
        onDone={onDone}
      />
    </SessionProvider>,
  );
  return onDone;
}

describe("F2fCorrectionCard", () => {
  it("lets a holder of f2f.correct request the correction", async () => {
    const requestFaceToFaceCorrection = vi.fn().mockResolvedValue(undefined);
    const onDone = mount({}, ["f2f.correct"], { requestFaceToFaceCorrection });
    const submit = screen.getByRole("button", { name: /request correction/i });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText(/reason/i), {
      target: { value: "Recorded against the wrong benefit period." },
    });
    fireEvent.click(submit);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(requestFaceToFaceCorrection).toHaveBeenCalledWith("f2f-1", {
      reason: "Recorded against the wrong benefit period.",
      createReplacement: true,
    });
  });

  it("offers nothing without a correction permission, or on a scheduled encounter", () => {
    mount({}, ["f2f.read"]);
    mount({ state: "scheduled" }, ["f2f.correct"]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lets a holder of f2f.correct_approve approve a pending request", async () => {
    const approveFaceToFaceCorrection = vi.fn().mockResolvedValue(undefined);
    const onDone = mount({ correction: PENDING }, ["f2f.correct_approve"], {
      approveFaceToFaceCorrection,
    });
    expect(screen.getByText(PENDING.reason)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /approve correction/i }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(approveFaceToFaceCorrection).toHaveBeenCalledWith("f2f-1", { ifVersion: 3 });
  });

  it("shows a replacement the record it replaces, with the reason", async () => {
    const getFaceToFace = vi.fn().mockResolvedValue({
      id: "f2f-0",
      state: "entered_in_error",
      version: 4,
      encounterDate: "2026-11-02",
      correction: { ...PENDING, approvedAt: "2026-12-02T12:00:00.000Z" },
    });
    mount({ state: "scheduled", correctsFaceToFaceId: "f2f-0" }, [], { getFaceToFace });
    expect(await screen.findByText(PENDING.reason)).toBeTruthy();
    expect(screen.getByText(/entered in error/i)).toBeTruthy();
    expect(getFaceToFace).toHaveBeenCalledWith("f2f-0");
  });
});
