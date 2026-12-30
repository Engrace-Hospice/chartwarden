// apps/web/src/modules/06-admission — correcting a face-to-face in the F2F rail: a privacy officer asks for
// a completed or attested record to be entered in error, a doctor approves. The record is never edited;
// a replacement shows what it replaces and why. The server enforces who may do either.
import { Button, InlineAlert, TextAreaField } from "@chartwarden/ui";
import type { FormEvent, JSX } from "react";
import { useEffect, useState } from "react";
import { useSession } from "../../shell/session";
import {
  type ElectionCertificationApi,
  type FaceToFaceDetail,
  FaceToFaceWriteError,
} from "./election-certification-api";
import { formatDetailDate } from "./election-certification-detail-ui";

/** Mirrors the server's `F2fCorrectionSchema.reason` minimum. */
const REASON_MIN_CHARS = 20;

const ERROR_MESSAGE: Record<string, string> = {
  F2F_CORRECTION_EXISTS: "A correction has already been requested for this face-to-face.",
  F2F_CORRECTION_SECOND_PERSON:
    "The approver must be someone other than the requester and the clinician who performed the encounter.",
  VERSION_MISMATCH: "This face-to-face changed since it was loaded. Close and reopen it.",
};

function message(err: unknown, fallback: string): string {
  const code = err instanceof FaceToFaceWriteError ? err.code : null;
  return (code && ERROR_MESSAGE[code]) || fallback;
}

export function F2fCorrectionCard({
  api,
  detail,
  onDone,
}: {
  api: ElectionCertificationApi;
  detail: FaceToFaceDetail;
  onDone: () => void;
}): JSX.Element | null {
  const permissions = useSession()?.permissions ?? [];
  const [reason, setReason] = useState("");
  const [createReplacement, setCreateReplacement] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replaced, setReplaced] = useState<FaceToFaceDetail | null>(null);
  const replacedId = detail.correctsFaceToFaceId ?? null;

  useEffect(() => {
    if (!replacedId) return;
    let live = true;
    api.getFaceToFace(replacedId).then(
      (row) => live && setReplaced(row),
      () => live && setError("Unable to load the record this one replaces."),
    );
    return () => {
      live = false;
    };
  }, [api, replacedId]);

  const correction = detail.correction ?? null;
  const canRequest =
    !correction &&
    (detail.state === "completed" || detail.state === "attested") &&
    permissions.includes("f2f.correct");
  const canApprove =
    correction !== null && !correction.approvedAt && permissions.includes("f2f.correct_approve");
  if (!correction && !replacedId && !canRequest) return null;

  async function run(write: () => Promise<void>, fallback: string): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      await write();
      onDone();
    } catch (err) {
      setError(message(err, fallback));
    } finally {
      setSaving(false);
    }
  }

  function request(e: FormEvent): void {
    e.preventDefault();
    void run(
      () =>
        api.requestFaceToFaceCorrection(detail.id, { reason: reason.trim(), createReplacement }),
      "Could not request the correction.",
    );
  }

  return (
    <section className="wx-drawer-card">
      <h3>Correction</h3>
      {error ? <InlineAlert>{error}</InlineAlert> : null}
      {correction ? (
        <dl className="wx-kv">
          <dt>Status</dt>
          <dd>{correction.approvedAt ? "Entered in error" : "Awaiting a doctor's approval"}</dd>
          <dt>Reason</dt>
          <dd>{correction.reason}</dd>
          <dt>Requested</dt>
          <dd className="wx-nums">{formatDetailDate(correction.requestedAt.slice(0, 10))}</dd>
          {correction.approvedAt ? (
            <>
              <dt>Approved</dt>
              <dd className="wx-nums">{formatDetailDate(correction.approvedAt.slice(0, 10))}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {replacedId && replaced?.correction ? (
        <>
          <p className="wx-action-hint">This record replaces one entered in error.</p>
          <dl className="wx-kv">
            <dt>Earlier encounter date</dt>
            <dd className="wx-nums">{formatDetailDate(replaced.encounterDate ?? null)}</dd>
            <dt>Reason</dt>
            <dd>{replaced.correction.reason}</dd>
          </dl>
        </>
      ) : null}
      {canApprove ? (
        <Button
          type="button"
          disabled={saving}
          onClick={() =>
            void run(
              () => api.approveFaceToFaceCorrection(detail.id, { ifVersion: detail.version }),
              "Could not approve the correction.",
            )
          }
        >
          Approve correction
        </Button>
      ) : null}
      {canRequest ? (
        <form className="wx-action-body is-flush" onSubmit={request}>
          <TextAreaField
            label="Reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <label>
            <input
              type="checkbox"
              checked={createReplacement}
              onChange={(e) => setCreateReplacement(e.target.checked)}
            />{" "}
            Create a replacement to fill in
          </label>
          <p className="wx-action-hint">
            Give a reason of at least {REASON_MIN_CHARS} characters. The record is not edited or
            deleted. Claims that need it are held until a replacement is attested.
          </p>
          <Button type="submit" disabled={saving || reason.trim().length < REASON_MIN_CHARS}>
            Request correction
          </Button>
        </form>
      ) : null}
    </section>
  );
}
