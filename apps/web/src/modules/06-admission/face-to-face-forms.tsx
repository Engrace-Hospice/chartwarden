// apps/web/src/modules/06-admission — the two FY2027 face-to-face write forms the F2F rail hosts:
//   · Record completion (R-F2F-05, 42 CFR 418.22(a)(4)(ii)): encounter date + modality; a telehealth
//     encounter also asks its eligibility and encounter facts (`face-to-face-telehealth-fields.tsx`).
//   · Attest (R-F2F-06, § 418.22(b)(4)): "Link signed visit note" (an M8 note signed by the performer on the
//     encounter date) or "Write attestation" (≥ 100 characters).
// Kit fields + Button only; the server enforces every rule — the client only shapes the request and
// explains a refusal.
import { Button, LoadingSpinner, SelectField, TextAreaField, TextField } from "@chartwarden/ui";
import type { FormEvent, JSX } from "react";
import { useEffect, useState } from "react";
import { useSession } from "../../shell/session";
import { stateLabel } from "./admission-status";
import {
  type ElectionCertificationApi,
  type F2fEncounterLocation,
  FaceToFaceWriteError,
  type SignedVisitNote,
} from "./election-certification-api";
import { formatDetailDate } from "./election-certification-detail-ui";
import {
  EMPTY_TELEHEALTH_ANSWERS,
  TelehealthEvidenceFields,
  toTelehealthEligibility,
} from "./face-to-face-telehealth-fields";

/** The R-F2F-05 telehealth sunset (§ 418.22(a)(4)(ii) "through December 31, 2027"); server-enforced. */
export const TELEHEALTH_F2F_ALLOWED_THROUGH = "2027-12-31";

/** Mirrors the server's `TEXT_MINIMUMS.f2fAttestation`. */
export const F2F_ATTESTATION_MIN_CHARS = 100;

export const F2F_LOCATION_LABEL: Record<F2fEncounterLocation, string> = {
  patient_home: "Patient home (in person)",
  alf: "Assisted living facility (in person)",
  snf: "Skilled nursing facility (in person)",
  ipu: "Inpatient unit (in person)",
  hospital: "Hospital (in person)",
  telehealth: "Telehealth (audio + video)",
};

const LOCATION_OPTIONS = [
  { value: "", label: "Select how the encounter took place" },
  ...(Object.keys(F2F_LOCATION_LABEL) as F2fEncounterLocation[]).map((value) => ({
    value,
    label: F2F_LOCATION_LABEL[value],
  })),
];

/** Readable messages for the server's F2F refusal codes. */
const ERROR_MESSAGE: Record<string, string> = {
  F2F_TELEHEALTH_NOT_PERMITTED:
    "Telehealth is not permitted for this face-to-face (42 CFR 418.22(a)(4)(ii)). Record an in-person encounter.",
  F2F_TELEHEALTH_ATTESTATION_REQUIRED:
    "Answer the three telehealth eligibility questions before recording a telehealth encounter.",
  F2F_TELEHEALTH_EVIDENCE_REQUIRED:
    "Some telehealth information is missing or invalid. Check every telehealth field, and that your profile has a name and the admission has a hospice provider.",
  F2F_ATTESTATION_NOTE_INVALID:
    "That note cannot serve as the attestation. It must be a signed face-to-face note linked to this encounter, by the performer, for this patient and date, with the matching visit modality, clinical findings and attestation.",
  F2F_ATTESTATION_NOTE_STALE:
    "The note changed after it was shown. Review its addenda, then select it and attest again.",
  F2F_ATTESTATION_SOURCE_REQUIRED: "Provide either a linked signed note or a written attestation.",
  F2F_ATTESTATION_TOO_SHORT: `A written attestation must be at least ${F2F_ATTESTATION_MIN_CHARS} characters.`,
  F2F_INVALID_PERFORMER:
    "Only the clinician who performed the encounter can attest it, or record it as telehealth.",
  F2F_OUTSIDE_WINDOW: "The encounter date is outside the 30-day window before the benefit period.",
  F2F_ENCOUNTER_DATE_INVALID: "The encounter date cannot be in the future or implausibly old.",
  VERSION_MISMATCH: "This face-to-face changed since it was loaded. Close and reopen it.",
};

export function f2fErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof FaceToFaceWriteError) || !err.code) return fallback;
  // This refusal's server message names the missing or invalid item.
  if (err.code === "F2F_TELEHEALTH_EVIDENCE_REQUIRED" && err.detail) return err.detail;
  return ERROR_MESSAGE[err.code] || fallback;
}

/** R-F2F-05 — record the completed encounter with its modality. */
export function F2fCompletionForm({
  api,
  faceToFaceId,
  version,
  onDone,
  onError,
}: {
  api: ElectionCertificationApi;
  faceToFaceId: string;
  version: number;
  onDone: () => void;
  onError: (message: string) => void;
}): JSX.Element {
  const [encounterDate, setEncounterDate] = useState("");
  const [location, setLocation] = useState<F2fEncounterLocation | "">("");
  const [answers, setAnswers] = useState(EMPTY_TELEHEALTH_ANSWERS);
  const [saving, setSaving] = useState(false);

  const telehealth = location === "telehealth";
  const telehealthEligibility = telehealth ? toTelehealthEligibility(answers) : null;
  const ready =
    encounterDate !== "" && location !== "" && (!telehealth || telehealthEligibility !== null);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      await api.completeFaceToFace(faceToFaceId, {
        encounterDate,
        encounterLocation: location,
        ...(telehealthEligibility ? { telehealthEligibility } : {}),
        ifVersion: version,
      });
      onDone();
    } catch (err) {
      onError(f2fErrorMessage(err, "Could not record the face-to-face completion."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="wx-action-body is-flush" onSubmit={(e) => void submit(e)}>
      <TextField
        label="Encounter date"
        type="date"
        required
        value={encounterDate}
        onChange={(e) => setEncounterDate(e.target.value)}
      />
      <SelectField
        label="Modality"
        required
        value={location}
        options={LOCATION_OPTIONS}
        hint={`Telehealth is allowed for recertification through ${formatDetailDate(TELEHEALTH_F2F_ALLOWED_THROUGH)}.`}
        onChange={(e) => setLocation(e.target.value as F2fEncounterLocation | "")}
      />
      {telehealth ? <TelehealthEvidenceFields answers={answers} onChange={setAnswers} /> : null}
      <div className="wx-action-row is-end">
        <Button type="submit" disabled={!ready} loading={saving}>
          Record completion
        </Button>
      </div>
    </form>
  );
}

type AttestMethod = "note" | "narrative";

export const F2F_OVERRIDE_REASON_MIN_CHARS = 20;

/** Override an out-of-window face-to-face with a documented reason (f2f.window_override). */
export function F2fOverrideWindowForm({
  api,
  faceToFaceId,
  version,
  onDone,
  onError,
}: {
  api: ElectionCertificationApi;
  faceToFaceId: string;
  version: number;
  onDone: () => void;
  onError: (message: string) => void;
}): JSX.Element {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = reason.trim().length >= F2F_OVERRIDE_REASON_MIN_CHARS;

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      await api.overrideFaceToFaceWindow(faceToFaceId, {
        reason: reason.trim(),
        ifVersion: version,
      });
      onDone();
    } catch (err) {
      onError(f2fErrorMessage(err, "Could not override the face-to-face window."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="wx-action-body is-flush" onSubmit={(e) => void submit(e)}>
      <TextAreaField
        label="Override reason"
        value={reason}
        rows={3}
        maxLength={1000}
        onChange={(e) => setReason(e.target.value)}
      />
      <p className="wx-action-hint">
        {reason.trim().length}/{F2F_OVERRIDE_REASON_MIN_CHARS} characters minimum. The override and
        its reason are audited.
      </p>
      <div className="wx-action-row is-end">
        <Button type="submit" disabled={!ready} loading={saving}>
          Override window
        </Button>
      </div>
    </form>
  );
}

const METHOD_OPTIONS = [
  { value: "note", label: "Link signed visit note" },
  { value: "narrative", label: "Write attestation" },
];

/** R-F2F-06 — attest via a linked signed visit note, or a written narrative. */
export function F2fAttestationForm({
  api,
  faceToFaceId,
  version,
  patientId,
  encounterDate,
  encounterLocation,
  performerUserId,
  onDone,
  onError,
  onStale,
}: {
  api: ElectionCertificationApi;
  faceToFaceId: string;
  version: number;
  patientId: string | null;
  encounterDate: string | null;
  encounterLocation: F2fEncounterLocation | null;
  performerUserId: string | null;
  onDone: () => void;
  onError: (message: string) => void;
  /** The record or note moved under the form: reload both. */
  onStale: () => void;
}): JSX.Element {
  const [method, setMethod] = useState<AttestMethod>("note");
  const [notes, setNotes] = useState<SignedVisitNote[] | null | undefined>(undefined);
  const [noteId, setNoteId] = useState("");
  const [narrative, setNarrative] = useState("");
  const [saving, setSaving] = useState(false);
  const session = useSession();
  const otherPerformer = performerUserId !== null && session?.userId !== performerUserId;
  const authorMembershipId = otherPerformer ? null : (session?.membershipId ?? null);

  useEffect(() => {
    if (method !== "note" || !patientId || !encounterDate) return;
    let active = true;
    setNotes(undefined);
    api
      .signedNotesOn(patientId, {
        faceToFaceId,
        location: encounterLocation,
        serviceDate: encounterDate,
        authorMembershipId,
      })
      .then((rows) => active && setNotes(rows))
      .catch(() => active && setNotes(null));
    return () => {
      active = false;
    };
  }, [api, method, patientId, faceToFaceId, encounterLocation, encounterDate, authorMembershipId]);

  const narrativeLength = narrative.trim().length;
  // A selection counts only while the current list still offers it.
  const ready =
    method === "note"
      ? (notes?.some((n) => n.id === noteId) ?? false)
      : narrativeLength >= F2F_ATTESTATION_MIN_CHARS;

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      await api.attestFaceToFace(
        faceToFaceId,
        method === "note"
          ? {
              signedNoteEncounterId: noteId,
              signedNoteVersion: notes?.find((n) => n.id === noteId)?.noteVersion ?? 0,
              ifVersion: version,
            }
          : { attestationNarrative: narrative.trim(), ifVersion: version },
      );
      onDone();
    } catch (err) {
      // A later addendum also moves the row's version, so either refusal means: read it all again.
      // Not for a typed narrative, which reloading would discard.
      if (
        method === "note" &&
        err instanceof FaceToFaceWriteError &&
        (err.code === "F2F_ATTESTATION_NOTE_STALE" || err.code === "VERSION_MISMATCH")
      ) {
        onStale();
      }
      onError(f2fErrorMessage(err, "Could not attest the face-to-face."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="wx-action-body is-flush" onSubmit={(e) => void submit(e)}>
      <SelectField
        label="Attestation"
        value={method}
        options={METHOD_OPTIONS}
        onChange={(e) => setMethod(e.target.value as AttestMethod)}
      />
      {method === "note" && otherPerformer ? (
        <p className="wx-action-hint">
          Only the clinician who performed this encounter can attest it.
        </p>
      ) : method === "note" ? (
        <NotePicker
          notes={notes}
          encounterDate={encounterDate}
          value={noteId}
          onChange={setNoteId}
        />
      ) : (
        <>
          <TextAreaField
            label="Attestation narrative"
            value={narrative}
            rows={5}
            maxLength={4000}
            onChange={(e) => setNarrative(e.target.value)}
          />
          <p className="wx-action-hint">
            {narrativeLength}/{F2F_ATTESTATION_MIN_CHARS} characters minimum. State that you had a
            face-to-face encounter with the patient, its date and clinical findings.
          </p>
        </>
      )}
      <div className="wx-action-row is-end">
        <Button type="submit" disabled={!ready} loading={saving}>
          Attest face-to-face
        </Button>
      </div>
    </form>
  );
}

function NotePicker({
  notes,
  encounterDate,
  value,
  onChange,
}: {
  notes: SignedVisitNote[] | null | undefined;
  encounterDate: string | null;
  value: string;
  onChange: (id: string) => void;
}): JSX.Element {
  if (!encounterDate) {
    return <p className="wx-action-hint">Record the encounter date before linking a note.</p>;
  }
  if (notes === undefined) return <LoadingSpinner />;
  if (notes === null) {
    return <p className="wx-action-hint">Signed visit notes could not be loaded.</p>;
  }
  if (notes.length === 0) {
    return (
      <p className="wx-action-hint">
        No eligible note on {formatDetailDate(encounterDate)}. A note must be a signed face-to-face
        note linked to this encounter, with the matching visit modality. Write the attestation
        instead.
      </p>
    );
  }
  return (
    <SelectField
      label="Signed visit note"
      value={value}
      hint="The note must document the encounter's clinical findings (42 CFR 418.22(b)(4))."
      options={[
        { value: "", label: "Select a signed note" },
        ...notes.map((n) => ({
          value: n.id,
          label: `${stateLabel(n.encounterType)} · ${n.discipline.toUpperCase()} · signed ${formatDetailDate(n.signedAt)}${n.noteVersion ? ` · ${n.noteVersion} addend${n.noteVersion === 1 ? "um" : "a"}` : ""}`,
        })),
      ]}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
