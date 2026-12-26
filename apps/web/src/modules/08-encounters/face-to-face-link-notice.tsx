// apps/web/src/modules/08-encounters — an unlinked face-to-face draft cannot be signed. The link sits on the note
// itself because the visit-note gate blocks the certification screen for a clinician with an overdue note; the
// server picks the face-to-face, so this needs no admission read.
import { Button, InlineAlert, useApiClient } from "@chartwarden/ui";
import type { JSX } from "react";
import { useState } from "react";

const NO_SINGLE_ROW =
  "there is no single open face-to-face for this admission and date. Ask the certification team to check it.";
const WHY: Record<string, string> = {
  NOT_FOUND: NO_SINGLE_ROW,
  CONFLICT: NO_SINGLE_ROW,
  FORBIDDEN: "only the note's author or a supervisor can link it.",
};

export function FaceToFaceLinkNotice({
  note,
}: {
  note: {
    id: string;
    encounterType: string;
    status: string;
    faceToFaceEncounterId?: string | null;
  };
}): JSX.Element | null {
  const client = useApiClient();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // No reload after linking: it would drop the composer's unsaved text.
  const [linkedId, setLinkedId] = useState<string | null>(null);

  if (note.encounterType !== "face_to_face" || note.status !== "draft") return null;
  if (note.faceToFaceEncounterId) return null;
  if (linkedId === note.id) {
    return <p className="wx-action-hint">Linked to the face-to-face.</p>;
  }

  async function link(): Promise<void> {
    setSaving(true);
    setFailure(null);
    const fail = (code?: string) => setFailure(WHY[code ?? ""] ?? "try again.");
    try {
      const { error } = await client.POST("/api/v1/encounters/{encounterId}/face-to-face-link", {
        params: { path: { encounterId: note.id } },
        body: {},
      });
      if (error) fail((error as { error?: { code?: string } }).error?.code);
      else setLinkedId(note.id);
    } catch {
      fail();
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="wx-drawer-card">
      <p className="wx-action-hint">
        This note is not linked to a face-to-face yet. It cannot be signed until it is.
      </p>
      {failure ? <InlineAlert>Could not link this note: {failure}</InlineAlert> : null}
      <div className="wx-action-row is-end">
        <Button tone="secondary" loading={saving} onClick={() => void link()}>
          Link to face-to-face
        </Button>
      </div>
    </section>
  );
}
