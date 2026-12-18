// apps/web/src/modules/08-encounters — §2.2 vitals capture for the visit-note composer.
// The server remains responsible for validating clinical envelopes and clinically-not-indicated semantics. Weight and height ride along
// with the vitals set (the body-measure fields), because the vitals capture is where the server stores them.
import { Button, InlineAlert, TextField, useApiClient } from "@chartwarden/ui";
import type { CSSProperties, JSX } from "react";
import { useEffect, useState } from "react";
import { type PanelStatusListener, useReportPanelStatus } from "../../shell/panel-status";
import { TRANSPORT_MESSAGE, readableValidation } from "./compose-text";
import { eyebrow, hairline } from "./encounter-compose-styles";
import { type VitalsListView, captureVitals } from "./encounters-api";
import {
  BodyMeasureFields,
  EMPTY_BODY_MEASURES,
  bodyMeasureErrors,
  bodyMeasurePayload,
  computeBmi,
  useWeightHistory,
} from "./findings";
import { useIsMounted } from "./use-is-mounted";

const FIELDS = [
  ["bpSystolic", "BP systolic", "mmHg"],
  ["bpDiastolic", "BP diastolic", "mmHg"],
  ["heartRate", "Heart rate", "bpm"],
  ["respiratoryRate", "Respiratory rate", "breaths/min"],
  ["temperature", "Temperature", "°F"],
  ["spo2", "SpO₂", "%"],
  ["painScore", "Pain score", "0–10"],
] as const;

/** A stored weight with a number and no unit (a legacy row) is left out of the note, the history and the BMI: the author must re-enter it. */
const WEIGHT_UNIT_MISSING =
  "A weight recorded earlier on this visit has no unit, so it is left out of the note and BMI. Record it again with its unit.";

export const BODY_MEASURE_ERROR = "Correct the weight or height before recording.";
const FIELD_ERRORS_SUMMARY =
  "Some entries were not accepted. Correct the marked fields and record again.";

type VitalsRow = VitalsListView["vitals"][number];

interface SavedVitalsSummary {
  readonly id: string;
  readonly capturedAt: string;
  readonly readings: readonly string[];
  readonly local: boolean;
}

function summaryFromRow(row: VitalsRow): SavedVitalsSummary {
  const readings: string[] = [];
  if (row.bpSystolic !== null || row.bpDiastolic !== null) {
    readings.push(`Blood pressure: ${row.bpSystolic ?? "—"}/${row.bpDiastolic ?? "—"} mmHg`);
  }
  if (row.heartRate !== null) readings.push(`Heart rate: ${row.heartRate} bpm`);
  if (row.respiratoryRate !== null) readings.push(`Respiratory rate: ${row.respiratoryRate}/min`);
  if (row.temperature !== null) {
    readings.push(`Temperature: ${row.temperature} °${row.temperatureUnit === "c" ? "C" : "F"}`);
  }
  if (row.spo2 !== null) readings.push(`SpO₂: ${row.spo2}%`);
  if (row.painScore !== null) readings.push(`Pain score: ${row.painScore}`);
  if (row.weight !== null) readings.push(`Weight: ${row.weight} ${row.weightUnit ?? ""}`.trim());
  if (row.height !== null) readings.push(`Height: ${row.height} ${row.heightUnit ?? ""}`.trim());
  if (row.bmi !== null) readings.push(`BMI: ${row.bmi} kg/m²`);
  if (row.bloodGlucose !== null) {
    readings.push(`Blood glucose: ${row.bloodGlucose} ${row.bloodGlucoseUnit ?? ""}`.trim());
  }
  return { id: row.id, capturedAt: row.capturedAt, readings, local: false };
}

function summaryFromSubmission(
  id: string,
  capturedAt: string,
  body: Readonly<Record<string, number | string>>,
): SavedVitalsSummary {
  const value = (key: string): number | string | undefined => body[key];
  const systolic = value("bpSystolic");
  const diastolic = value("bpDiastolic");
  const readings: string[] = [];
  if (systolic !== undefined || diastolic !== undefined) {
    readings.push(`Blood pressure: ${systolic ?? "—"}/${diastolic ?? "—"} mmHg`);
  }
  if (value("heartRate") !== undefined) readings.push(`Heart rate: ${value("heartRate")} bpm`);
  if (value("respiratoryRate") !== undefined) {
    readings.push(`Respiratory rate: ${value("respiratoryRate")}/min`);
  }
  if (value("temperature") !== undefined) {
    readings.push(
      `Temperature: ${value("temperature")} °${value("temperatureUnit") === "c" ? "C" : "F"}`,
    );
  }
  if (value("spo2") !== undefined) readings.push(`SpO₂: ${value("spo2")}%`);
  if (value("painScore") !== undefined) readings.push(`Pain score: ${value("painScore")}`);
  if (value("weight") !== undefined)
    readings.push(`Weight: ${value("weight")} ${value("weightUnit")}`);
  if (value("height") !== undefined)
    readings.push(`Height: ${value("height")} ${value("heightUnit")}`);
  const bmi = computeBmi({
    weight: String(value("weight") ?? ""),
    weightUnit: value("weightUnit") === "kg" ? "kg" : "lb",
    height: String(value("height") ?? ""),
    heightUnit: value("heightUnit") === "cm" ? "cm" : "in",
  });
  if (bmi) readings.push(`BMI: ${bmi} kg/m²`);
  return { id, capturedAt, readings, local: true };
}

function formatCaptureDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/** A unit is chosen beside its value and is the same finding: the server's refusal of the unit shows on the value's field. */
const VALUE_FIELD_OF: Readonly<Record<string, string>> = {
  weightUnit: "weight",
  heightUnit: "height",
  temperatureUnit: "temperature",
};
const FIELD_KEYS: ReadonlySet<string> = new Set([
  ...FIELDS.map(([key]) => key),
  "weight",
  "height",
]);

const sentence = (message: string): string => {
  const text = message.trim();
  return text === ""
    ? text
    : `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
};

/**
 * A 422's field errors placed on the fields they name (the first message per field), and the first one that names no field of this
 * panel as a sentence for the alert. The server names a field as it names it in the request (`weight`, `heightUnit`).
 */
function problemsOf(details: unknown): {
  readonly fields: Readonly<Record<string, string>>;
  readonly unplaced: string | null;
} {
  const items = Array.isArray(details) ? details : details === undefined ? [] : [details];
  const fields: Record<string, string> = {};
  let unplaced: string | null = null;
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const { field, message } = item as { field?: unknown; message?: unknown };
    if (typeof field !== "string" || typeof message !== "string") continue;
    const shownOn = VALUE_FIELD_OF[field] ?? field;
    if (FIELD_KEYS.has(shownOn)) fields[shownOn] ??= sentence(message);
    else unplaced ??= readableValidation(item, message);
  }
  return { fields, unplaced };
}

export interface VitalsPanelProps {
  readonly encounterId: string;
  /** The note cannot take a write right now (finalized, being edited, or busy): every control is read-only. */
  readonly disabled: boolean;
  /** Called after the vitals were recorded, so the note preview can be refreshed. */
  readonly onSaved: () => void;
  /** Told whether the form holds unsaved input and whether the capture is in flight (see `useReportPanelStatus`). */
  readonly onStatusChange?: PanelStatusListener;
  /** The form's heading level: 3 when it sits inside a section (whose own heading is an h2), 2 when it stands alone. */
  readonly headingLevel?: 2 | 3;
}

export function VitalsPanel({
  encounterId,
  disabled,
  onSaved,
  onStatusChange,
  headingLevel = 2,
}: VitalsPanelProps): JSX.Element {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const client = useApiClient();
  const mounted = useIsMounted();
  const [busy, setBusy] = useState(false);
  const [savedCaptures, setSavedCaptures] = useState<readonly SavedVitalsSummary[]>([]);
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "error">("loading");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [measures, setMeasures] = useState(EMPTY_BODY_MEASURES);
  const {
    weightHistory,
    error: weightHistoryError,
    reload: rereadWeight,
  } = useWeightHistory(encounterId);
  const [error, setError] = useState<string | null>(null);
  // The server's refusals, by field: shown beside the field until that field is edited again.
  const [serverErrors, setServerErrors] = useState<Readonly<Record<string, string>>>({});

  // biome-ignore lint/correctness/useExhaustiveDependencies: historyAttempt triggers an explicit re-read after a capture or retry.
  useEffect(() => {
    let active = true;
    setHistoryState("loading");
    void client
      .GET("/api/v1/encounters/{encounterId}/vitals", {
        params: { path: { encounterId } },
      })
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError || !data) {
          setHistoryState("error");
          return;
        }
        const fromServer = data.vitals.map(summaryFromRow);
        const serverIds = new Set(fromServer.map((row) => row.id));
        setSavedCaptures((held) => [
          ...fromServer,
          ...held.filter((row) => row.local && !serverIds.has(row.id)),
        ]);
        setHistoryState("ready");
      })
      .catch(() => {
        if (active) setHistoryState("error");
      });
    return () => {
      active = false;
    };
  }, [client, encounterId, historyAttempt]);

  const reloadHistory = (): void => setHistoryAttempt((attempt) => attempt + 1);
  const clearServerError = (...keys: readonly string[]): void =>
    setServerErrors((held) =>
      Object.fromEntries(Object.entries(held).filter(([k]) => !keys.includes(k))),
    );

  const dirty =
    Object.values(values).some((raw) => raw.trim() !== "") ||
    JSON.stringify(measures) !== JSON.stringify(EMPTY_BODY_MEASURES);
  useReportPanelStatus(onStatusChange, { dirty, saving: busy });

  /** Clear everything typed and any refusal shown for it. */
  function discard(): void {
    setValues({});
    setMeasures(EMPTY_BODY_MEASURES);
    setServerErrors({});
    setError(null);
  }

  async function submit(): Promise<void> {
    setError(null);
    setServerErrors({});
    if (Object.keys(bodyMeasureErrors(measures)).length > 0) {
      setError(BODY_MEASURE_ERROR);
      return;
    }

    const body: Record<string, number | string> = { ...bodyMeasurePayload(measures) };

    for (const [key] of FIELDS) {
      const raw = values[key];

      if (raw !== undefined && raw.trim() !== "" && !Number.isNaN(Number(raw))) {
        body[key] = Number(raw);
      }
    }
    // The panel labels temperature °F; say so, or the note would state a bare number with no unit.
    if (body.temperature !== undefined) body.temperatureUnit = "f";
    if (Object.keys(body).length === 0) {
      setError("Enter at least one measurement before recording vitals.");
      return;
    }
    setBusy(true);

    try {
      const res = await captureVitals(
        client,
        encounterId,
        body as Parameters<typeof captureVitals>[2],
      );
      if (res.ok) {
        const saved = summaryFromSubmission(res.value.vitalsId, new Date().toISOString(), body);
        setSavedCaptures((held) => [saved, ...held.filter((row) => row.id !== saved.id)]);
        reloadHistory();
        // The panel stays mounted (hidden) after it is closed: start the next set empty.
        setValues({});
        setMeasures(EMPTY_BODY_MEASURES);
        setServerErrors({});
        // A weight with no unit was left out of the note; the one just recorded may have replaced it, so ask the same read again.
        if (weightHistory?.weightUnitMissing === true) rereadWeight();
        onSaved();
      } else if (mounted.current) {
        const { fields, unplaced } = problemsOf(res.details);
        if (Object.keys(fields).length > 0) {
          setServerErrors(fields);
          setError(unplaced ?? FIELD_ERRORS_SUMMARY);
        } else {
          setError(readableValidation(res.details, res.message));
        }
      }
    } catch {
      // A dropped connection is a failure like any other: say so and give the form back, never leave it on "Recording…".
      if (mounted.current) setError(TRANSPORT_MESSAGE);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <section style={vitalsPanel}>
      <header style={vitalsHeader}>
        <div>
          <div style={eyebrow}>Quick capture</div>
          <Heading style={vitalsTitle}>Visit vitals</Heading>
          <p style={vitalsDescription}>
            Record the measurements available for this visit. Leave unavailable fields blank.
          </p>
        </div>
      </header>

      <section style={vitalsHistory} aria-labelledby="wx-saved-vitals-heading">
        <div style={historyHeader}>
          <div>
            <h3 id="wx-saved-vitals-heading" style={historyTitle}>
              Saved for this visit
            </h3>
            <p style={historyDescription}>Recorded measurements stay visible here.</p>
          </div>
          {historyState === "error" ? (
            <Button tone="tertiary" onClick={reloadHistory} disabled={busy}>
              Retry
            </Button>
          ) : null}
        </div>

        {historyState === "loading" ? (
          <p style={historyEmpty}>
            {savedCaptures.length > 0
              ? "Refreshing saved measurements…"
              : "Loading saved measurements…"}
          </p>
        ) : null}
        {historyState === "error" ? (
          <InlineAlert tone="warning">
            Saved measurements could not be loaded. Any new capture will still appear here after it
            is recorded; retry to refresh this list.
          </InlineAlert>
        ) : null}
        {historyState === "ready" && savedCaptures.length === 0 ? (
          <p style={historyEmpty}>No vitals have been recorded for this visit yet.</p>
        ) : null}
        {savedCaptures.length > 0 ? (
          <>
            <ol style={historyList}>
              {(showAllHistory ? savedCaptures : savedCaptures.slice(0, 3)).map((capture) => (
                <li key={capture.id} style={historyItem}>
                  <div style={historyItemHeader}>
                    <strong>{formatCaptureDate(capture.capturedAt)}</strong>
                    {capture.local ? <span style={savedBadge}>Just recorded</span> : null}
                  </div>
                  <ul style={readingList}>
                    {capture.readings.map((reading) => (
                      <li key={reading}>{reading}</li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
            {savedCaptures.length > 3 ? (
              <Button tone="tertiary" onClick={() => setShowAllHistory((shown) => !shown)}>
                {showAllHistory ? "Show latest 3" : `Show all ${savedCaptures.length} captures`}
              </Button>
            ) : null}
          </>
        ) : null}
      </section>

      <div style={newCaptureHeading}>
        <h3 style={historyTitle}>New capture</h3>
        <p style={historyDescription}>Enter only measurements taken for this visit.</p>
      </div>

      <h4 style={vitalsGroupHeading}>Vital signs</h4>
      <div style={vitalsGrid}>
        {FIELDS.map(([key, label, unit]) => (
          <div key={key} style={vitalField}>
            <TextField
              label={label}
              value={values[key] ?? ""}
              disabled={busy || disabled}
              error={serverErrors[key]}
              onChange={(e) => {
                clearServerError(key);
                setValues((current) => ({
                  ...current,
                  [key]: e.target.value,
                }));
              }}
            />
            <span style={vitalUnit}>{unit}</span>
          </div>
        ))}
      </div>

      <div style={vitalsMeasures}>
        <h4 style={vitalsGroupHeading}>Weight and height</h4>
        <BodyMeasureFields
          values={measures}
          onChange={(next) => {
            clearServerError("weight", "height");
            setMeasures(next);
          }}
          disabled={busy || disabled}
          weightHistory={weightHistory}
          serverErrors={{ weight: serverErrors.weight, height: serverErrors.height }}
        />
        {weightHistory?.weightUnitMissing === true ? (
          <InlineAlert tone="warning">{WEIGHT_UNIT_MISSING}</InlineAlert>
        ) : null}
        {weightHistoryError ? (
          <p className="wx-form-hint">{`The last visit's weight is not shown: ${weightHistoryError}`}</p>
        ) : null}
      </div>

      {error ? (
        <div style={vitalsAlert}>
          <InlineAlert tone="error">{error}</InlineAlert>
        </div>
      ) : null}

      <footer style={vitalsFooter}>
        <span style={vitalsFooterHint}>Clinical validation is applied by the server.</span>

        <span style={vitalsActions}>
          {dirty ? (
            <Button tone="secondary" onClick={discard} disabled={busy || disabled}>
              Discard entries
            </Button>
          ) : null}
          <Button onClick={() => void submit()} disabled={busy || disabled}>
            {busy ? "Recording…" : "Record vitals"}
          </Button>
        </span>
      </footer>
    </section>
  );
}

const vitalsPanel: CSSProperties = {
  overflow: "hidden",
  border: hairline,
  borderRadius: "0.9rem",
  background: "var(--color-surface)",
};

const vitalsHeader: CSSProperties = {
  padding: "0.9rem 1rem 0",
};

const vitalsHistory: CSSProperties = {
  margin: "0.85rem 1rem 0",
  padding: "0.85rem",
  border: hairline,
  borderRadius: "0.75rem",
  background: "var(--color-surface-container-low)",
};

const historyHeader: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: "0.75rem",
};

const historyTitle: CSSProperties = {
  margin: 0,
  fontSize: "0.85rem",
  fontWeight: 700,
};

const historyDescription: CSSProperties = {
  margin: "0.2rem 0 0",
  fontSize: "0.72rem",
  color: "var(--color-on-surface-variant)",
};

const historyEmpty: CSSProperties = {
  margin: "0.7rem 0 0",
  fontSize: "0.75rem",
  color: "var(--color-on-surface-variant)",
};

const historyList: CSSProperties = {
  display: "grid",
  gap: "0.55rem",
  margin: "0.75rem 0",
  padding: 0,
  listStyle: "none",
};

const historyItem: CSSProperties = {
  padding: "0.65rem 0.75rem",
  border: hairline,
  borderRadius: "0.6rem",
  background: "var(--color-surface)",
};

const historyItemHeader: CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: "0.5rem",
  fontSize: "0.73rem",
};

const savedBadge: CSSProperties = {
  padding: "0.12rem 0.4rem",
  borderRadius: 999,
  fontSize: "0.65rem",
  color: "var(--color-success)",
  background: "color-mix(in srgb, var(--color-success) 10%, var(--color-surface))",
};

const readingList: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "0.35rem 1rem",
  margin: "0.4rem 0 0",
  padding: 0,
  listStyle: "none",
  fontSize: "0.72rem",
  color: "var(--color-on-surface-variant)",
};

const newCaptureHeading: CSSProperties = {
  padding: "0.9rem 1rem 0",
};

const vitalsGroupHeading: CSSProperties = {
  margin: "0 1rem",
  fontSize: "0.74rem",
  fontWeight: 700,
  color: "var(--color-on-surface)",
};

const vitalsTitle: CSSProperties = {
  margin: 0,
  fontSize: "0.95rem",
  fontWeight: 700,
};

const vitalsDescription: CSSProperties = {
  margin: "0.25rem 0 0",
  fontSize: "0.75rem",
  color: "var(--color-on-surface-variant)",
};

const vitalsGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(10rem, 1fr))",
  gap: "0.75rem",
  padding: "0.9rem 1rem",
};

const vitalsMeasures: CSSProperties = {
  padding: "0 1rem 0.9rem",
};

const vitalField: CSSProperties = {
  position: "relative",
};

const vitalUnit: CSSProperties = {
  display: "block",
  marginTop: "0.18rem",
  fontSize: "0.65rem",
  color: "var(--color-on-surface-variant)",
};

const vitalsAlert: CSSProperties = {
  padding: "0 1rem 0.75rem",
};

const vitalsFooter: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "0.75rem",
  padding: "0.75rem 1rem",
  borderTop: hairline,
  background: "var(--color-surface-container-low)",
};

const vitalsFooterHint: CSSProperties = {
  fontSize: "0.7rem",
  color: "var(--color-on-surface-variant)",
};

const vitalsActions: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.5rem",
};
