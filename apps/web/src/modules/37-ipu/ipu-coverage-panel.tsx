// M37 — a coverage alert lands on this focused workflow: select an RN/NP for an existing shift or create a shift that covers the flagged hour.
import {
  Button,
  InlineAlert,
  Modal,
  SelectField,
  TextField,
  localInputToIso,
  toLocalInput,
  useApiClient,
} from "@chartwarden/ui";
import type { CSSProperties, JSX } from "react";
import { useEffect, useMemo, useState } from "react";

interface CoverageUnit {
  readonly id: string;
  readonly displayName: string;
  readonly isActive: boolean;
  readonly rnCoverageHorizonHours: number;
}

interface StaffCandidate {
  readonly membershipId: string;
  readonly displayName: string;
  readonly discipline: string | null;
}

interface ShiftAssignment {
  readonly id: string;
  readonly membershipId: string;
  readonly role: string;
  readonly state: string;
}

interface UnitShift {
  readonly id: string;
  readonly unitId: string;
  readonly shiftStartAt: string;
  readonly shiftEndAt: string;
  readonly displayLabel: string | null;
  readonly assignments: readonly ShiftAssignment[];
}

interface PendingConfirmation {
  readonly shiftId: string;
  readonly assignmentId: string;
}

interface CoveragePanelProps {
  readonly open: boolean;
  readonly unit: CoverageUnit | null;
  readonly hourStartAt: string | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

const RN_ROLES = new Set(["rn", "charge_rn", "np_in_rn_role"]);
const RN_DISCIPLINES = new Set(["rn", "np"]);
const CREATE_SHIFT = "__create_shift__";
const panelStyle: CSSProperties = {
  display: "grid",
  gap: "1rem",
  padding: "1.25rem",
};
const sectionStyle: CSSProperties = {
  display: "grid",
  gap: "0.65rem",
  padding: "1rem",
  border: "1px solid var(--color-outline-variant)",
  borderRadius: "0.75rem",
  background: "var(--color-surface-container-low)",
};
const copyStyle: CSSProperties = {
  margin: 0,
  color: "var(--color-on-surface-variant)",
  fontSize: "0.85rem",
  lineHeight: 1.5,
};
const rowStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(13rem, 1fr))",
  gap: "0.75rem",
};
const footerStyle: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: "0.6rem",
  paddingTop: "0.25rem",
};

function targetHour(value: string | null): Date {
  const parsed = value ? new Date(value) : new Date();
  const instant = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return new Date(Math.floor(instant.getTime() / 3_600_000) * 3_600_000);
}

function dateTimeLabel(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function errorMessage(value: unknown, status?: number): string {
  if (value && typeof value === "object" && "error" in value) {
    const envelope = (value as { error?: { message?: unknown } }).error;
    if (typeof envelope?.message === "string") return envelope.message;
  }
  if (status === 403) return "You do not have permission to change staffing for this unit.";
  return "The coverage change could not be saved. Check the entries and try again.";
}

export function IpuCoveragePanel({
  open,
  unit,
  hourStartAt,
  onClose,
  onSaved,
}: CoveragePanelProps): JSX.Element | null {
  const client = useApiClient();
  const hour = useMemo(() => targetHour(hourStartAt), [hourStartAt]);
  const hourEnd = useMemo(() => new Date(hour.getTime() + 60 * 60_000), [hour]);
  const [shifts, setShifts] = useState<readonly UnitShift[]>([]);
  const [staff, setStaff] = useState<readonly StaffCandidate[]>([]);
  const [coverage, setCoverage] = useState<boolean | null>(null);
  const [selectedShiftId, setSelectedShiftId] = useState(CREATE_SHIFT);
  const [selectedMembershipId, setSelectedMembershipId] = useState("");
  const [shiftStart, setShiftStart] = useState("");
  const [shiftEnd, setShiftEnd] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);

  useEffect(() => {
    if (!open || !unit) return;
    let active = true;
    const start = new Date(hour);
    const end = new Date(start.getTime() + 8 * 60 * 60_000);
    setLoading(true);
    setLoadError(null);
    setError(null);
    setSuccess(null);
    setPendingConfirmation(null);
    setSelectedShiftId(CREATE_SHIFT);
    setSelectedMembershipId("");
    setShiftStart(toLocalInput(start));
    setShiftEnd(toLocalInput(end));

    void Promise.all([
      client.GET("/api/v1/ipu-shifts"),
      client.GET("/api/v1/scheduling/staff"),
      client.GET("/api/v1/ipu-units/{id}/rn-coverage", { params: { path: { id: unit.id } } }),
    ])
      .then(([shiftResponse, staffResponse, coverageResponse]) => {
        if (!active) return;
        if (shiftResponse.error || !shiftResponse.data) {
          setLoadError(errorMessage(shiftResponse.error, shiftResponse.response?.status));
        } else {
          const allShifts = (shiftResponse.data.items ?? []) as UnitShift[];
          const relevant = allShifts
            .filter((shift) => {
              const startAt = Date.parse(shift.shiftStartAt);
              const endAt = Date.parse(shift.shiftEndAt);
              return (
                shift.unitId === unit.id &&
                Number.isFinite(startAt) &&
                Number.isFinite(endAt) &&
                startAt < hourEnd.getTime() &&
                endAt > hour.getTime()
              );
            })
            .sort((a, b) => Date.parse(a.shiftStartAt) - Date.parse(b.shiftStartAt));
          setShifts(relevant);
          setSelectedShiftId(relevant[0]?.id ?? CREATE_SHIFT);
        }
        if (staffResponse.error || !staffResponse.data) {
          setLoadError(
            (current) =>
              current ?? errorMessage(staffResponse.error, staffResponse.response?.status),
          );
        } else {
          const candidates = (staffResponse.data as StaffCandidate[]).filter(
            (candidate) =>
              candidate.discipline !== null && RN_DISCIPLINES.has(candidate.discipline),
          );
          setStaff(candidates);
          setSelectedMembershipId(candidates[0]?.membershipId ?? "");
        }
        if (!coverageResponse.error && coverageResponse.data) {
          const match = coverageResponse.data.items.find(
            (item) => Date.parse(item.hourStartAt) === hour.getTime(),
          );
          setCoverage(match?.isCovered ?? null);
        } else {
          setCoverage(null);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoading(false);
        setLoadError(
          "Shifts and staff could not be loaded. Retry by closing and reopening this panel.",
        );
      });

    return () => {
      active = false;
    };
  }, [client, hour, hourEnd, open, unit]);

  const staffById = useMemo(
    () => new Map(staff.map((person) => [person.membershipId, person])),
    [staff],
  );
  const currentShift = shifts.find((shift) => shift.id === selectedShiftId);
  const createNewShift = selectedShiftId === CREATE_SHIFT || currentShift === undefined;
  const selectedStaff = staffById.get(selectedMembershipId);
  const existingAssignment = currentShift?.assignments.find(
    (assignment) =>
      assignment.membershipId === selectedMembershipId &&
      RN_ROLES.has(assignment.role) &&
      assignment.state !== "cancelled",
  );

  async function submit(): Promise<void> {
    if (!unit || !selectedStaff) return;
    setBusy(true);
    setError(null);
    try {
      let shiftId = pendingConfirmation?.shiftId ?? currentShift?.id;
      if (!shiftId && createNewShift) {
        const startIso = localInputToIso(shiftStart);
        const endIso = localInputToIso(shiftEnd);
        const startMs = Date.parse(startIso);
        const endMs = Date.parse(endIso);
        if (
          !startIso ||
          !endIso ||
          !Number.isFinite(startMs) ||
          !Number.isFinite(endMs) ||
          endMs <= startMs
        ) {
          setError("Enter a valid shift start and end; the end must be after the start.");
          return;
        }
        if (startMs >= hourEnd.getTime() || endMs <= hour.getTime()) {
          setError("The shift must overlap the uncovered hour shown above.");
          return;
        }
        const created = await client.POST("/api/v1/ipu-shifts", {
          body: {
            unitId: unit.id,
            shiftStartAt: startIso,
            shiftEndAt: endIso,
            displayLabel: "RN coverage",
          },
        });
        if (created.error || !created.data) {
          setError(errorMessage(created.error, created.response?.status));
          return;
        }
        shiftId = created.data.id;
        const savedShift = created.data as UnitShift;
        setShifts((current) => [...current, savedShift]);
        setSelectedShiftId(created.data.id);
      }

      if (!shiftId) {
        setError("Choose a shift or create one for the uncovered hour.");
        return;
      }

      const assignment = pendingConfirmation
        ? { id: pendingConfirmation.assignmentId }
        : existingAssignment
          ? { id: existingAssignment.id }
          : await (async () => {
              const assigned = await client.POST("/api/v1/ipu-shifts/{id}/staff", {
                params: { path: { id: shiftId } },
                body: {
                  membershipId: selectedStaff.membershipId,
                  role: selectedStaff.discipline === "np" ? "np_in_rn_role" : "rn",
                },
              });
              if (assigned.error || !assigned.data) {
                setError(errorMessage(assigned.error, assigned.response?.status));
                return null;
              }
              return assigned.data;
            })();
      if (!assignment) return;

      setPendingConfirmation({ shiftId, assignmentId: assignment.id });
      const confirmed = await client.POST("/api/v1/ipu-shifts/{id}/staff/confirm", {
        params: { path: { id: shiftId } },
        body: { assignmentId: assignment.id },
      });
      if (confirmed.error || !confirmed.data) {
        setError(
          `The shift and RN were saved, but confirmation failed. Retry to finish: ${errorMessage(confirmed.error, confirmed.response?.status)}`,
        );
        return;
      }
      setPendingConfirmation(null);
      setSuccess(
        "RN assignment confirmed. The coverage board refreshes automatically within five minutes.",
      );
      onSaved();
    } catch {
      setError("Connection interrupted. Retry to finish the RN assignment.");
    } finally {
      setBusy(false);
    }
  }

  if (!unit) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      ariaLabel={`Manage RN coverage for ${unit.displayName}`}
      width="42rem"
    >
      <div style={panelStyle}>
        <header>
          <h2 style={{ margin: 0, fontSize: "1.2rem" }}>Restore RN coverage</h2>
          <p style={{ ...copyStyle, marginTop: "0.35rem" }}>
            <strong>{unit.displayName}</strong> · uncovered hour:{" "}
            {dateTimeLabel(hour.toISOString())}
          </p>
          <p style={{ ...copyStyle, marginTop: "0.5rem" }}>
            Confirm an RN or NP on a shift that covers this hour, or create a shift and assign them.
            Staff names are selected from your directory.
          </p>
        </header>

        {coverage === true ? (
          <InlineAlert tone="success">
            An RN is now recorded for this hour. The alert may take a few minutes to clear.
          </InlineAlert>
        ) : coverage === false ? (
          <InlineAlert tone="warning">
            No confirmed RN assignment currently covers this hour.
          </InlineAlert>
        ) : null}
        {loadError ? <InlineAlert tone="error">{loadError}</InlineAlert> : null}
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        {success ? <InlineAlert tone="success">{success}</InlineAlert> : null}

        {!success ? (
          <div style={sectionStyle}>
            <SelectField
              label="Shift covering this hour"
              value={selectedShiftId}
              disabled={loading || busy || loadError !== null}
              onChange={(event) => setSelectedShiftId(event.target.value)}
              options={[
                { value: CREATE_SHIFT, label: "Create a new shift" },
                ...shifts.map((shift) => ({
                  value: shift.id,
                  label: `${shift.displayLabel ?? "Scheduled shift"} · ${dateTimeLabel(shift.shiftStartAt)}–${new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(new Date(shift.shiftEndAt))}`,
                })),
              ]}
            />
            {createNewShift ? (
              <div style={rowStyle}>
                <TextField
                  label="Shift starts"
                  type="datetime-local"
                  value={shiftStart}
                  disabled={loading || busy || loadError !== null}
                  onChange={(event) => setShiftStart(event.target.value)}
                />
                <TextField
                  label="Shift ends"
                  type="datetime-local"
                  value={shiftEnd}
                  disabled={loading || busy || loadError !== null}
                  onChange={(event) => setShiftEnd(event.target.value)}
                />
              </div>
            ) : null}
            {currentShift?.assignments.some(
              (assignment) => RN_ROLES.has(assignment.role) && assignment.state === "confirmed",
            ) ? (
              <InlineAlert tone="success">
                {currentShift.assignments
                  .filter(
                    (assignment) =>
                      RN_ROLES.has(assignment.role) && assignment.state === "confirmed",
                  )
                  .map((assignment) => staffById.get(assignment.membershipId)?.displayName ?? "RN")
                  .join(", ")}{" "}
                already confirmed on this shift.
              </InlineAlert>
            ) : null}
            <SelectField
              label="RN or NP"
              value={selectedMembershipId}
              disabled={loading || busy || loadError !== null || staff.length === 0}
              onChange={(event) => setSelectedMembershipId(event.target.value)}
              options={[
                {
                  value: "",
                  label: staff.length === 0 ? "No RN or NP available" : "Select staff member…",
                },
                ...staff.map((person) => ({
                  value: person.membershipId,
                  label: `${person.displayName} · ${person.discipline === "np" ? "NP" : "RN"}`,
                })),
              ]}
            />
            {loading ? <p style={copyStyle}>Loading shifts and staff…</p> : null}
            {!loading && !loadError && staff.length === 0 ? (
              <p style={copyStyle}>
                No active RN or NP appears in the staff directory. Ask the roster administrator to
                add an eligible clinician before assigning coverage.
              </p>
            ) : null}
            {!loading && shifts.length === 0 ? (
              <p style={copyStyle}>
                No scheduled shift overlaps this hour. Create one and enter its start and end.
              </p>
            ) : null}
          </div>
        ) : null}

        <footer style={footerStyle}>
          {success ? (
            <Button onClick={onClose}>Close</Button>
          ) : (
            <>
              <Button tone="tertiary" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                onClick={() => void submit()}
                disabled={
                  loading ||
                  busy ||
                  loadError !== null ||
                  staff.length === 0 ||
                  !selectedMembershipId ||
                  coverage === true ||
                  existingAssignment?.state === "confirmed"
                }
              >
                {busy
                  ? "Saving…"
                  : pendingConfirmation
                    ? "Retry confirmation"
                    : "Confirm RN assignment"}
              </Button>
            </>
          )}
        </footer>
      </div>
    </Modal>
  );
}
