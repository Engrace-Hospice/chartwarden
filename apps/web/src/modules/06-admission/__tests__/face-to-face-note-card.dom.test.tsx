// The face-to-face note card: start a linked note, link a seeded draft, or open the linked one.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { ElectionCertificationApi, SignedVisitNote } from "../election-certification-api";
import { F2fNoteCard } from "../face-to-face-note-card";

vi.mock("../../../shell/session", () => ({ useSession: () => ({ membershipId: "m-1" }) }));

const DRAFT: SignedVisitNote = {
  id: "n-1",
  encounterType: "face_to_face",
  discipline: "md",
  serviceDate: "2026-12-01",
  status: "draft",
  authoredByUserId: "m-1",
  signedAt: null,
  faceToFaceEncounterId: null,
  admissionId: "a-1",
};

function mount(notes: SignedVisitNote[]) {
  const api = {
    faceToFaceNotesOn: vi.fn().mockResolvedValue(notes),
    startFaceToFaceNote: vi.fn().mockResolvedValue("n-2"),
    linkFaceToFaceNote: vi.fn().mockResolvedValue(undefined),
  };
  render(
    <MemoryRouter>
      <F2fNoteCard
        api={api as unknown as ElectionCertificationApi}
        faceToFaceId="f-1"
        patientId="p-1"
        admissionId="a-1"
        performerRole="hospice_np"
        encounterDate="2026-12-01"
        encounterLocation="telehealth"
      />
    </MemoryRouter>,
  );
  return api;
}

describe("F2F note card", () => {
  it("starts an NP note already linked to this face-to-face", async () => {
    const api = mount([]);
    await userEvent.click(await screen.findByRole("button", { name: "Start face-to-face note" }));
    expect(api.startFaceToFaceNote).toHaveBeenCalledWith({
      patientId: "p-1",
      admissionId: "a-1",
      faceToFaceId: "f-1",
      discipline: "np",
      serviceDate: "2026-12-01",
    });
  });

  it("links the clinician's own unlinked draft instead of offering a second note", async () => {
    const api = mount([DRAFT]);
    await userEvent.click(await screen.findByRole("button", { name: "Link to this face-to-face" }));
    expect(api.linkFaceToFaceNote).toHaveBeenCalledWith("n-1", "f-1");
    expect(screen.queryByRole("button", { name: "Start face-to-face note" })).toBeNull();
  });

  it("opens the linked note and offers nothing else", async () => {
    mount([{ ...DRAFT, faceToFaceEncounterId: "f-1", status: "signed", visitModality: "video" }]);
    expect(await screen.findByRole("button", { name: "Open note" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link to this face-to-face" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start face-to-face note" })).toBeNull();
  });

  it("offers a new note when the signed one records another modality", async () => {
    mount([
      { ...DRAFT, faceToFaceEncounterId: "f-1", status: "signed", visitModality: "in_person" },
    ]);
    expect(await screen.findByRole("button", { name: "Start face-to-face note" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open note" })).toBeTruthy();
  });

  it("ignores a draft from another admission", async () => {
    mount([{ ...DRAFT, admissionId: "a-2" }]);
    expect(await screen.findByRole("button", { name: "Start face-to-face note" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link to this face-to-face" })).toBeNull();
  });

  it("ignores another clinician's draft", async () => {
    mount([{ ...DRAFT, authoredByUserId: "m-2" }]);
    expect(await screen.findByRole("button", { name: "Start face-to-face note" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link to this face-to-face" })).toBeNull();
  });
});
