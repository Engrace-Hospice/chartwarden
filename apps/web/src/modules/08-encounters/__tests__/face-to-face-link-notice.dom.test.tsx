// The note screen's own face-to-face link: reachable while the visit-note gate blocks the certification screen.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FaceToFaceLinkNotice } from "../face-to-face-link-notice";

const POST = vi.fn();
vi.mock("@chartwarden/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chartwarden/ui")>()),
  useApiClient: () => ({ POST }),
}));

const NOTE = {
  id: "n-1",
  encounterType: "face_to_face",
  status: "draft",
  faceToFaceEncounterId: null,
};

describe("face-to-face link notice", () => {
  beforeEach(() => POST.mockReset());

  it("links the draft without naming a face-to-face, then says so", async () => {
    POST.mockResolvedValue({ data: {} });
    render(<FaceToFaceLinkNotice note={NOTE} />);
    await userEvent.click(screen.getByRole("button", { name: "Link to face-to-face" }));
    expect(POST).toHaveBeenCalledWith("/api/v1/encounters/{encounterId}/face-to-face-link", {
      params: { path: { encounterId: "n-1" } },
      body: {},
    });
    expect(await screen.findByText("Linked to the face-to-face.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    ["CONFLICT", /no single open face-to-face/i],
    ["NOT_FOUND", /no single open face-to-face/i],
    ["FORBIDDEN", /only the note's author or a supervisor/i],
    ["INTERNAL_ERROR", /try again/i],
  ])("says why it failed (%s)", async (code, message) => {
    POST.mockResolvedValue({ error: { error: { code } } });
    render(<FaceToFaceLinkNotice note={NOTE} />);
    await userEvent.click(screen.getByRole("button", { name: "Link to face-to-face" }));
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it.each([
    { ...NOTE, faceToFaceEncounterId: "f-1" },
    { ...NOTE, status: "signed" },
    { ...NOTE, encounterType: "routine_visit" },
  ])("shows nothing when there is nothing to link (%o)", (note) => {
    const { container } = render(<FaceToFaceLinkNotice note={note} />);
    expect(container.innerHTML).toBe("");
  });
});
