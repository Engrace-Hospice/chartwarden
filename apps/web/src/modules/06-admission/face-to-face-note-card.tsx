// apps/web/src/modules/06-admission — the face-to-face visit note in the F2F rail: the performing physician or
// NP starts a note already linked to this face-to-face, or links a draft seeded from the scheduled visit, then
// signs it in the chart and accepts it in the attestation form below. The server checks every link.
import { Button, InlineAlert, LoadingSpinner } from "@chartwarden/ui";
import type { JSX } from "react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSession } from "../../shell/session";
import { stateLabel } from "./admission-status";
import type { ElectionCertificationApi, SignedVisitNote } from "./election-certification-api";

export function F2fNoteCard({
  api,
  faceToFaceId,
  patientId,
  admissionId,
  performerRole,
  encounterDate,
  encounterLocation,
}: {
  api: ElectionCertificationApi;
  faceToFaceId: string;
  patientId: string;
  admissionId: string;
  performerRole: string;
  encounterDate: string;
  encounterLocation: string | null;
}): JSX.Element {
  // The attestation only accepts a note signed with the modality the face-to-face recorded.
  const modality = encounterLocation === "telehealth" ? "video" : "in_person";
  const navigate = useNavigate();
  const membershipId = useSession()?.membershipId ?? null;
  const [notes, setNotes] = useState<SignedVisitNote[] | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const rows = await api.faceToFaceNotesOn(patientId, encounterDate);
      setNotes(rows.filter((n) => n.status !== "voided"));
    } catch {
      setNotes(null);
    }
  }, [api, patientId, encounterDate]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = (noteId: string, compose: boolean) =>
    navigate(`/patients/${patientId}/encounters/${noteId}${compose ? "/compose" : ""}`);

  async function run(action: () => Promise<void>, failure: string): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      setSaving(false);
    }
  }

  const start = () =>
    run(async () => {
      const id = await api.startFaceToFaceNote({
        patientId,
        admissionId,
        faceToFaceId,
        discipline: performerRole === "hospice_np" ? "np" : "md",
        serviceDate: encounterDate,
      });
      open(id, true);
    }, "Could not start the face-to-face note.");

  const link = (noteId: string) =>
    run(async () => {
      await api.linkFaceToFaceNote(noteId, faceToFaceId);
      await load();
    }, "Could not link the note to this face-to-face.");

  const linked = notes?.filter((n) => n.faceToFaceEncounterId === faceToFaceId) ?? [];
  // A note already signed with another modality can never attest, so it does not block a new one.
  const usable = linked.some((n) => n.status === "draft" || n.visitModality === modality);
  const linkable =
    notes?.filter(
      (n) =>
        !usable &&
        n.status === "draft" &&
        n.authoredByUserId === membershipId &&
        // The server links only within the note's admission; a same-day note of another one is not offered.
        n.admissionId === admissionId,
    ) ?? [];

  return (
    <section className="wx-drawer-card">
      <h3>Visit note</h3>
      {error ? <InlineAlert>{error}</InlineAlert> : null}
      {notes === undefined ? (
        <LoadingSpinner />
      ) : notes === null ? (
        <p className="wx-action-hint">Visit notes could not be loaded.</p>
      ) : (
        <>
          <p className="wx-action-hint">
            Sign the note with visit modality {modality === "video" ? "Video" : "In person"}.
          </p>
          {linked.map((n) => (
            <div key={n.id} className="wx-action-row">
              <span>Linked note: {stateLabel(n.status)}</span>
              <Button tone="secondary" onClick={() => open(n.id, n.status === "draft")}>
                Open note
              </Button>
            </div>
          ))}
          {linkable.map((n) => (
            <div key={n.id} className="wx-action-row">
              <span>Draft {n.discipline.toUpperCase()} face-to-face note</span>
              <Button tone="secondary" loading={saving} onClick={() => void link(n.id)}>
                Link to this face-to-face
              </Button>
            </div>
          ))}
          {!usable && linkable.length === 0 ? (
            <div className="wx-action-row is-end">
              <Button tone="secondary" loading={saving} onClick={() => void start()}>
                Start face-to-face note
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
