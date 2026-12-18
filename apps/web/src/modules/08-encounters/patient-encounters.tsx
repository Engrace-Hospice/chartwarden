import type { DataTableColumn } from "@chartwarden/ui";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingSpinner,
  Modal,
  PatientWorkspaceLayout,
  RightDetailPanel,
  StatusPill,
  t,
  useApiClient,
} from "@chartwarden/ui";

// apps/web/src/modules/08-encounters — patient encounters / visits (M8 §5.2, Track B / ADR-0030).

// Spec: docs/design/screens/clinical/CHARTWARDEN_UI_ENCOUNTERS.md — "Use Patient Workspace."

// The per-patient list reached from the patient chart "Encounters / Visits" tab: a Patient Workspace

// (banner + shared module rail) over an encounters table | a right rail with the selected encounter's

// discipline, service date, and §2.2 lifecycle status. The server owns the authoritative status

// (ADR-0030, no frontend authz). Reads GET /api/v1/encounters?patientId (+ the patient summary for the

// banner). Rows label by encounter TYPE + discipline, never fabricated note text — the note body lives

// on the encounter read (/patients/:id/encounters/:encounterId).

import type { CSSProperties, JSX } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Link, useNavigate, useParams } from "react-router-dom";
import { ChartModuleRail } from "../../shell/chart-module-rail";
import {
  type ChartPatient,
  ChartPatientBanner,
  PatientSummaryPanel,
  fmtDate,
  useChartIdentity,
} from "../../shell/patient-context";
import { useSession } from "../../shell/session";

import { ENCOUNTER_TONE, stateLabel } from "./encounter-status";
import {
  type EncounterDiscipline,
  type EncounterType,
  type VisitReasonChoice,
  disciplinesForRoles,
  encounterTypesForDisciplines,
  legalDisciplinesFor,
  loadVisitReasons,
} from "./encounters-api";

interface EncounterRow {
  id: string;

  patientId: string;

  encounterType: string;

  discipline: string;

  serviceDate: string;

  status: string;

  isF2f: boolean;

  signedAt: string | null;

  cosignedAt: string | null;
}

interface PatientAdmissionOption {
  readonly id: string;
  readonly state: string;
  readonly admissionAt: string | null;
  readonly dischargedAt: string | null;
}

type AdmissionLoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly items: readonly PatientAdmissionOption[] };

const ADMISSION_IN_PROGRESS = new Set([
  "referred",
  "pending",
  "notice_of_rights_acknowledged",
  "on_hold",
]);

function admissionDate(value: string | null): string {
  return value ? fmtDate(value.slice(0, 10)) : "Date not recorded";
}

function shortAdmissionReference(id: string): string {
  return id.slice(0, 5).toUpperCase();
}

type EncounterCreateField = "admissionId" | "encounterType" | "discipline" | "serviceDate";

type EncounterCreateFieldErrors = Partial<Record<EncounterCreateField, string>>;

function validationDetails(error: unknown): Array<{ field?: string; message?: string }> {
  const body = error as {
    details?: unknown;
    error?: {
      details?: unknown;
    };
  } | null;

  const raw = body?.error?.details ?? body?.details;
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((detail) => {
    if (typeof detail !== "object" || detail === null) return [];
    const row = detail as { field?: unknown; message?: unknown };
    return [
      {
        field: typeof row.field === "string" ? row.field : undefined,
        message: typeof row.message === "string" ? row.message : undefined,
      },
    ];
  });
}

function createFieldFromPath(path: string | undefined): EncounterCreateField | null {
  if (!path) return null;

  const normalized = path
    .replace(/^body\./, "")
    .replace(/^data\./, "")
    .split(".")
    .at(-1);

  if (
    normalized === "admissionId" ||
    normalized === "encounterType" ||
    normalized === "discipline" ||
    normalized === "serviceDate"
  ) {
    return normalized;
  }

  return null;
}

function createFieldErrors(error: unknown): EncounterCreateFieldErrors {
  const result: EncounterCreateFieldErrors = {};

  for (const detail of validationDetails(error)) {
    const field = createFieldFromPath(detail.field);
    if (field && detail.message && !result[field]) {
      result[field] = detail.message;
    }
  }

  return result;
}

function createErrorMessage(error: unknown, fallback: string): string {
  const body = error as {
    message?: string;
    title?: string;
    detail?: string;
    error?: {
      message?: string;
      title?: string;
      detail?: string;
    };
  } | null;

  return (
    body?.error?.detail ??
    body?.error?.message ??
    body?.error?.title ??
    body?.detail ??
    body?.message ??
    body?.title ??
    fallback
  );
}

function FieldError({ message }: { message?: string }): JSX.Element | null {
  if (!message) return null;

  return (
    <span role="alert" style={fieldErrorStyle}>
      {message}
    </span>
  );
}

export function PatientEncounters(): JSX.Element {
  const client = useApiClient();

  const navigate = useNavigate();

  const session = useSession();

  const { patientId } = useParams<{ patientId: string }>();

  const [items, setItems] = useState<EncounterRow[]>([]);

  const [status, setStatus] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);

  const [error, setError] = useState<string | null>(null);

  const [prnOpen, setPrnOpen] = useState(false);

  const load = useCallback(async () => {
    if (!patientId) return;

    setLoading(true);

    setError(null);

    const eRes = await client.GET("/api/v1/encounters", { params: { query: { patientId } } });

    if (eRes.error) {
      setError("Could not load encounters for this patient.");

      setLoading(false);

      return;
    }

    setItems((eRes.data?.encounters ?? []) as EncounterRow[]);

    setLoading(false);
  }, [client, patientId]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => {
    const visible = status ? items.filter((e) => e.status === status) : items;

    return [...visible].sort((a, b) => Date.parse(b.serviceDate) - Date.parse(a.serviceDate));
  }, [items, status]);

  const selected = rows.find((e) => e.id === selectedId) ?? null;

  // The shared chart banner, so every tab shows the same identity header.
  const identity = useChartIdentity(patientId);
  const banner = <ChartPatientBanner patientId={patientId} identity={identity} />;
  const rail = patientId ? <PatientSummaryPanel identity={identity} /> : undefined;

  return (
    <PatientWorkspaceLayout banner={banner} rail={rail}>
      <div className="wx-patient-encounters">
        <ChartModuleRail patientId={patientId ?? ""} current="encounters" />

        <div className={`wx-encounters-layout${selected ? " has-selection" : ""}`}>
          <section className="wx-encounters-content" aria-label="Encounters and visits">
            <header className="wx-encounters-heading">
              <div>
                <h1
                  style={{
                    margin: 0,
                    fontFamily: t.fontDisplay,
                    fontWeight: 500,
                    fontSize: "1.375rem",
                    color: t.onSurface,
                  }}
                >
                  Encounters / Visits
                </h1>
                <p className="wx-encounters-intro">
                  Review visits and open an encounter to see its details.
                </p>
              </div>

              {session?.permissions?.includes("encounter.author") ? (
                <Button size="sm" onClick={() => setPrnOpen(true)}>
                  New Encounter
                </Button>
              ) : null}
            </header>

            <div className="wx-encounters-toolbar">
              <label className="wx-filter-field">
                <span>Status</span>
                <select
                  className="wx-select"
                  aria-label="Encounter status"
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value);
                    setSelectedId(null);
                  }}
                >
                  <option value="">All</option>
                  <option value="draft">Draft</option>
                  <option value="finalized">Finalized</option>
                  <option value="signed">Signed</option>
                  <option value="cosign_pending">Cosign Pending</option>
                  <option value="cosigned">Cosigned</option>
                  <option value="voided">Voided</option>
                </select>
              </label>

              {status ? (
                <Button
                  size="sm"
                  tone="tertiary"
                  onClick={() => {
                    setStatus("");
                    setSelectedId(null);
                  }}
                >
                  Clear filter
                </Button>
              ) : null}

              <span className="wx-encounters-count">
                {rows.length} {rows.length === 1 ? "encounter" : "encounters"}
              </span>
            </div>

            <section className="wx-encounters-results" aria-label="Encounter list">
              {error ? (
                <EmptyState title="Encounters unavailable" description={error} />
              ) : loading && items.length === 0 ? (
                <div className="wx-encounters-loading">
                  <LoadingSpinner />
                </div>
              ) : rows.length === 0 ? (
                <EmptyState
                  title={status ? "No matching encounters" : "No encounters yet"}
                  description={
                    status
                      ? "Try another status filter to find an encounter."
                      : "Encounters for this patient will appear here. Use New Encounter to create the first one."
                  }
                />
              ) : (
                <div className="wx-encounters-table">
                  <DataTable
                    ariaLabel="Patient encounters"
                    caption="Encounters recorded for the selected patient"
                    rows={rows}
                    columns={ENCOUNTER_COLUMNS}
                    getRowId={(encounter) => encounter.id}
                    selectedRowId={selectedId}
                    onRowSelect={(encounter) => setSelectedId(encounter.id)}
                  />
                </div>
              )}
            </section>
          </section>

          {selected ? (
            <div className="wx-encounters-detail-overlay">
              <button
                type="button"
                className="wx-encounters-detail-backdrop"
                onClick={() => setSelectedId(null)}
                aria-label="Close encounter details"
                tabIndex={-1}
              />
              <RightDetailPanel
                title={`${stateLabel(selected.encounterType)} · ${stateLabel(selected.discipline)}`}
                onClose={() => setSelectedId(null)}
              >
                <div className="wx-encounters-detail-body">
                  <div className="wx-encounters-detail-status">
                    <span className="wx-encounters-detail-label">Lifecycle status</span>
                    <StatusPill
                      label={stateLabel(selected.status)}
                      tone={ENCOUNTER_TONE[selected.status] ?? "neutral"}
                    />
                  </div>

                  <dl style={detailGrid}>
                    <dt style={dt}>Service date</dt>
                    <dd style={dd} className="tabular-nums">
                      {selected.serviceDate.slice(0, 10)}
                    </dd>

                    <dt style={dt}>Face-to-face</dt>
                    <dd style={dd}>{selected.isF2f ? "Yes" : "No"}</dd>

                    {selected.signedAt ? (
                      <>
                        <dt style={dt}>Signed</dt>
                        <dd style={dd} className="tabular-nums">
                          {selected.signedAt.slice(0, 16).replace("T", " ")}
                        </dd>
                      </>
                    ) : null}
                  </dl>

                  <Button
                    type="button"
                    onClick={() => navigate(`/patients/${patientId}/encounters/${selected.id}`)}
                    style={{ marginTop: "1rem", width: "100%" }}
                  >
                    Open encounter
                  </Button>
                  {/* #91 — a draft has somewhere to be finished: the HearthNote composer (template menu +
                      per-section free text). Offered only on `draft`, because the composer's writes are
                      refused on any other status by `checkMutableForEdit`. */}
                  {selected.status === "draft" &&
                  session?.permissions?.includes("encounter.author") ? (
                    <Button
                      type="button"
                      tone="secondary"
                      onClick={() =>
                        navigate(`/patients/${patientId}/encounters/${selected.id}/compose`)
                      }
                      style={{ marginTop: "0.5rem", width: "100%" }}
                    >
                      Compose note
                    </Button>
                  ) : null}
                </div>
              </RightDetailPanel>
            </div>
          ) : null}
        </div>
      </div>

      <PrnEncounterModal
        open={prnOpen}
        patientId={patientId ?? ""}
        patient={identity?.patient ?? null}
        onClose={() => setPrnOpen(false)}
        onCreated={(id) => {
          setPrnOpen(false);

          navigate(`/patients/${patientId}/encounters/${id}`);
        }}
      />
    </PatientWorkspaceLayout>
  );
}

/** Every authoring discipline — the fallback when the caller's role keys name none (e.g. an administrator). */
const ALL_DISCIPLINES: readonly EncounterDiscipline[] = [
  "rn",
  "lpn",
  "chha",
  "msw",
  "chaplain",
  "volunteer",
  "md",
  "np",
  "pt",
  "ot",
  "slp",
];

export function PrnEncounterModal({
  open,
  patientId,
  patient,
  onClose,
  onCreated,
}: {
  open: boolean;
  patientId: string;
  patient?: ChartPatient | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}): JSX.Element | null {
  const client = useApiClient();
  const session = useSession();
  const [admissionId, setAdmissionId] = useState("");
  const [admissionLoad, setAdmissionLoad] = useState<AdmissionLoadState>({ kind: "loading" });
  const admissionRequestId = useRef(0);
  const [encounterType, setEncounterType] = useState<string>("routine_visit");
  const [discipline, setDiscipline] = useState<string>("rn");
  // F-083 (#195) — offer only (type × discipline) pairs the server accepts (`ENCOUNTER_DISCIPLINE_RULES`,
  // a 422 otherwise, and no HearthNote template exists for an illegal pair), narrowed to the caller's own
  // clinical disciplines when their role keys name any. Not a check — the server decides.
  const roleDisciplines = useMemo(
    () => disciplinesForRoles(session?.roles ?? []),
    [session?.roles],
  );
  const typeOptions = useMemo(
    () =>
      encounterTypesForDisciplines(roleDisciplines.length > 0 ? roleDisciplines : ALL_DISCIPLINES),
    [roleDisciplines],
  );
  const disciplineOptions = useMemo(
    () =>
      legalDisciplinesFor(encounterType as EncounterType).filter(
        (d) => roleDisciplines.length === 0 || roleDisciplines.includes(d),
      ),
    [encounterType, roleDisciplines],
  );
  useEffect(() => {
    if (!typeOptions.includes(encounterType as EncounterType) && typeOptions[0]) {
      setEncounterType(typeOptions[0]);
    }
  }, [typeOptions, encounterType]);
  useEffect(() => {
    if (!disciplineOptions.includes(discipline as EncounterDiscipline)) {
      setDiscipline(disciplineOptions[0] ?? "");
    }
  }, [disciplineOptions, discipline]);
  const [serviceDate, setServiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<EncounterCreateFieldErrors>({});
  // The reason for the visit: chosen here when the clinician starts a visit on site with no schedule behind it, so the
  // note opens with it already recorded. The choices come from the server for the picked type × discipline.
  const [reasons, setReasons] = useState<readonly VisitReasonChoice[]>([]);
  const [reasonCode, setReasonCode] = useState("");
  const refreshAdmissions = useCallback(async () => {
    if (!open) return;
    if (!patientId) {
      setAdmissionLoad({ kind: "error" });
      return;
    }
    const requestId = ++admissionRequestId.current;
    setAdmissionLoad({ kind: "loading" });
    try {
      const { data, error } = await client.GET("/api/v1/patients/{patientId}/admissions", {
        params: { path: { patientId } },
      });
      if (requestId !== admissionRequestId.current) return;
      if (error || !data) {
        setAdmissionLoad({ kind: "error" });
        return;
      }
      const items = data.items as readonly PatientAdmissionOption[];
      const active = items.filter((item) => item.state === "active");
      const soleActiveAdmission = active.length === 1 ? (active.at(0) ?? null) : null;
      setAdmissionLoad({ kind: "ready", items });
      // A sole active admission is the safe default. Preserve an explicit choice if a refresh occurs
      // after the user returns from an admission workflow and more than one remains available.
      setAdmissionId((selected) => {
        if (soleActiveAdmission) return soleActiveAdmission.id;
        return active.some((item) => item.id === selected) ? selected : "";
      });
    } catch {
      if (requestId === admissionRequestId.current) setAdmissionLoad({ kind: "error" });
    }
  }, [client, open, patientId]);

  useEffect(() => {
    void refreshAdmissions();
    return () => {
      admissionRequestId.current += 1;
    };
  }, [refreshAdmissions]);

  useEffect(() => {
    if (!open) return;
    const refreshOnReturn = (): void => {
      void refreshAdmissions();
    };
    window.addEventListener("focus", refreshOnReturn);
    return () => window.removeEventListener("focus", refreshOnReturn);
  }, [open, refreshAdmissions]);
  useEffect(() => {
    if (!open || discipline === "") return;
    let current = true;
    setReasonCode("");
    void loadVisitReasons(client, encounterType as EncounterType, discipline as EncounterDiscipline)
      .catch(() => [] as readonly VisitReasonChoice[])
      .then((found) => {
        if (current) setReasons(found);
      });
    return () => {
      current = false;
    };
  }, [client, open, encounterType, discipline]);

  if (!open) return null;

  const activeAdmissions =
    admissionLoad.kind === "ready"
      ? admissionLoad.items.filter((item) => item.state === "active")
      : [];
  const soleActiveAdmission =
    activeAdmissions.length === 1 ? (activeAdmissions.at(0) ?? null) : null;
  const admissionCreateAllowed =
    session?.permissions?.includes("admission.create") === true &&
    patient?.status !== "deceased" &&
    patient?.status !== "merged";
  const selectedAdmission = activeAdmissions.find((item) => item.id === admissionId) ?? null;

  function clearFieldError(field: EncounterCreateField): void {
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  }

  function validate(): boolean {
    const next: EncounterCreateFieldErrors = {};

    if (!admissionId.trim()) {
      next.admissionId = "Select the active admission for this encounter.";
    }

    if (!encounterType.trim()) {
      next.encounterType = "Select an encounter type.";
    }

    if (!discipline.trim()) {
      next.discipline = "Select a discipline.";
    }

    if (!serviceDate.trim()) {
      next.serviceDate = "Service date is required.";
    }

    setFieldErrors(next);
    setFormError(null);

    return Object.keys(next).length === 0;
  }

  async function submit(): Promise<void> {
    if (!validate()) return;

    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const { data, error: err } = await client.POST("/api/v1/encounters", {
        body: {
          patientId,
          admissionId,
          encounterType,
          discipline,
          serviceDate,
          ...(reasonCode === "" ? {} : { reasonCode }),
        },
      } as never);

      setBusy(false);

      if (err || !data) {
        const mapped = createFieldErrors(err);
        const message = createErrorMessage(err, "");

        if (Object.keys(mapped).length > 0) {
          setFieldErrors(mapped);
          setFormError(null);
        } else if (/encounter service date cannot precede admission activation/i.test(message)) {
          setFieldErrors({
            serviceDate: "The service date must be on or after the admission activation date.",
          });
          setFormError(null);
        } else if (/encounter authoring is not allowed while admission/i.test(message)) {
          setFormError(
            "This admission is no longer active. The list is refreshing; choose an active admission to continue.",
          );
          refreshAdmissions();
        } else {
          setFormError(
            createErrorMessage(
              err,
              "The encounter could not be created. Review the information and try again.",
            ),
          );
        }

        return;
      }

      onCreated((data as { id: string }).id);
    } catch {
      setBusy(false);
      setFormError(
        "We couldn’t connect to create this encounter. Check your connection and try again.",
      );
    }
  }

  return (
    <Modal open={open} onClose={busy ? undefined : onClose} ariaLabel="New Encounter" width="38rem">
      <div
        style={{
          padding: "1.25rem",
          display: "flex",
          flexDirection: "column",
          gap: "1rem",
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontFamily: t.fontDisplay, fontWeight: 500 }}>New Encounter</h2>
          <p style={modalHint}>Start an unscheduled encounter for this patient.</p>
        </div>

        <section aria-label="Patient for this encounter" style={patientContextStyle}>
          <div style={patientContextInitialsStyle} aria-hidden="true">
            {patient ? `${patient.firstName[0] ?? ""}${patient.lastName[0] ?? ""}` : "…"}
          </div>
          <div style={{ minWidth: 0 }}>
            <strong style={patientContextNameStyle}>
              {patient ? `${patient.firstName} ${patient.lastName}` : "Loading patient details…"}
            </strong>
            {patient ? (
              <div style={patientContextMetaStyle}>
                <span>DOB {fmtDate(patient.dob)}</span>
                <span>{stateLabel(patient.status)}</span>
                <span>MRN {patient.mrn || "—"}</span>
              </div>
            ) : null}
          </div>
        </section>

        {formError ? (
          <div role="alert" style={formErrorStyle}>
            <strong>Encounter could not be created.</strong>
            <span>{formError}</span>
          </div>
        ) : null}

        <section style={modalField} aria-labelledby="encounter-admission-label">
          <span id="encounter-admission-label" style={modalLabel}>
            Active admission <span aria-hidden="true">*</span>
          </span>
          {admissionLoad.kind === "loading" ? (
            <div role="status" style={admissionMessageStyle}>
              <LoadingSpinner />
              <span>Checking this patient’s admissions…</span>
            </div>
          ) : null}
          {admissionLoad.kind === "error" ? (
            <div role="alert" style={admissionNoticeStyle}>
              <div>
                <strong>Admissions could not be checked.</strong>
                <span>
                  {" "}
                  We can’t safely create an encounter until the patient’s admission is verified.
                </span>
              </div>
              <Button tone="secondary" size="sm" onClick={refreshAdmissions}>
                Try again
              </Button>
            </div>
          ) : null}
          {admissionLoad.kind === "ready" && soleActiveAdmission ? (
            <div aria-live="polite" style={admissionSelectedStyle}>
              <div style={admissionSelectedHeaderStyle}>
                <span style={admissionSelectedLabelStyle}>
                  Only active admission · selected automatically
                </span>
                <StatusPill label="Active" tone="success" />
              </div>
              <strong style={admissionDateStyle}>
                {admissionDate(soleActiveAdmission.admissionAt)}
              </strong>
              <span style={admissionSecondaryStyle}>
                {soleActiveAdmission.dischargedAt
                  ? `Discharge recorded ${admissionDate(soleActiveAdmission.dischargedAt)}`
                  : "Open admission"}
                {` · Reference ${shortAdmissionReference(soleActiveAdmission.id)}`}
              </span>
            </div>
          ) : null}
          {admissionLoad.kind === "ready" && activeAdmissions.length > 1 ? (
            <fieldset style={admissionFieldsetStyle}>
              <legend style={admissionLegendStyle}>
                This patient has {activeAdmissions.length} active admissions. Choose the episode for
                this visit.
              </legend>
              <div style={admissionChoicesStyle}>
                {activeAdmissions.map((admission) => (
                  <label
                    key={admission.id}
                    style={{
                      ...admissionChoiceStyle,
                      ...(admissionId === admission.id ? admissionChoiceSelectedStyle : null),
                    }}
                  >
                    <input
                      type="radio"
                      name="encounter-admission"
                      value={admission.id}
                      checked={admissionId === admission.id}
                      onChange={() => {
                        setAdmissionId(admission.id);
                        clearFieldError("admissionId");
                      }}
                    />
                    <span style={admissionChoiceContentStyle}>
                      <span style={admissionChoiceHeadingStyle}>
                        <strong>{admissionDate(admission.admissionAt)}</strong>
                        <StatusPill label="Active" tone="success" />
                      </span>
                      <span style={admissionSecondaryStyle}>
                        {admission.dischargedAt
                          ? `Discharge recorded ${admissionDate(admission.dischargedAt)}`
                          : "Open admission"}
                        {` · Reference ${shortAdmissionReference(admission.id)}`}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {admissionLoad.kind === "ready" && activeAdmissions.length === 0 ? (
            <AdmissionUnavailableNotice
              items={admissionLoad.items}
              patientId={patientId}
              patientName={patient ? `${patient.firstName} ${patient.lastName}` : "this patient"}
              canCreateAdmission={admissionCreateAllowed}
              onRefresh={refreshAdmissions}
            />
          ) : null}
          <FieldError message={fieldErrors.admissionId} />
        </section>

        {admissionLoad.kind === "ready" && activeAdmissions.length > 0 ? (
          <>
            <label style={modalField}>
              <span style={modalLabel}>Encounter type</span>
              <select
                value={encounterType}
                onChange={(event) => {
                  setEncounterType(event.target.value);
                  clearFieldError("encounterType");
                }}
                style={{
                  ...selectStyle,
                  ...(fieldErrors.encounterType ? fieldControlErrorStyle : null),
                }}
                aria-invalid={Boolean(fieldErrors.encounterType)}
              >
                {typeOptions.map((value) => (
                  <option key={value} value={value}>
                    {stateLabel(value)}
                  </option>
                ))}
              </select>
              <FieldError message={fieldErrors.encounterType} />
            </label>

            <label style={modalField}>
              <span style={modalLabel}>Discipline</span>
              <select
                value={discipline}
                onChange={(event) => {
                  setDiscipline(event.target.value);
                  clearFieldError("discipline");
                }}
                style={{
                  ...selectStyle,
                  ...(fieldErrors.discipline ? fieldControlErrorStyle : null),
                }}
                aria-invalid={Boolean(fieldErrors.discipline)}
              >
                {disciplineOptions.map((value) => (
                  <option key={value} value={value}>
                    {stateLabel(value)}
                  </option>
                ))}
              </select>
              <FieldError message={fieldErrors.discipline} />
            </label>

            {reasons.length > 0 ? (
              <label style={modalField}>
                <span style={modalLabel}>Reason for visit</span>
                <select
                  value={reasonCode}
                  onChange={(event) => setReasonCode(event.target.value)}
                  style={selectStyle}
                >
                  <option value="">Select…</option>
                  {reasons.map((reason) => (
                    <option key={reason.code} value={reason.code}>
                      {reason.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label style={modalField}>
              <span style={modalLabel}>Service date</span>
              <input
                type="date"
                value={serviceDate}
                onChange={(event) => {
                  setServiceDate(event.target.value);
                  clearFieldError("serviceDate");
                }}
                style={{
                  ...selectStyle,
                  ...(fieldErrors.serviceDate ? fieldControlErrorStyle : null),
                }}
                aria-invalid={Boolean(fieldErrors.serviceDate)}
              />
              <FieldError message={fieldErrors.serviceDate} />
            </label>
          </>
        ) : null}

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "0.5rem",
            paddingTop: "0.25rem",
          }}
        >
          <Button tone="tertiary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {admissionLoad.kind === "ready" && activeAdmissions.length > 0 ? (
            <Button loading={busy} disabled={!selectedAdmission} onClick={() => void submit()}>
              Create Encounter
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

function AdmissionUnavailableNotice({
  items,
  patientId,
  patientName,
  canCreateAdmission,
  onRefresh,
}: {
  items: readonly PatientAdmissionOption[];
  patientId: string;
  patientName: string;
  canCreateAdmission: boolean;
  onRefresh: () => void;
}): JSX.Element {
  const inProgress = items.filter((item) => ADMISSION_IN_PROGRESS.has(item.state));
  const onlyInProgressAdmission = inProgress.length === 1 ? (inProgress.at(0) ?? null) : null;
  const latest = items[0] ?? null;
  const createAdmissionHref = `/admissions/new?patientId=${encodeURIComponent(patientId)}`;

  return (
    <div style={admissionNoticeStyle}>
      {inProgress.length > 0 ? (
        <>
          <div role="status">
            <strong>
              {onlyInProgressAdmission?.state === "on_hold"
                ? "This patient’s admission is on hold."
                : onlyInProgressAdmission
                  ? "This patient’s admission is not active yet."
                  : `This patient has ${inProgress.length} admissions in progress or on hold.`}
            </strong>
            <span>
              {" "}
              An encounter can be created after an admission is active. Continue the existing
              admission first.
            </span>
          </div>
          <div style={admissionFollowupsStyle}>
            {inProgress.map((admission) => (
              <Link
                key={admission.id}
                to={`/admissions/${admission.id}`}
                target="_blank"
                rel="noreferrer"
                style={admissionActionLinkStyle}
              >
                <span>
                  {admission.admissionAt
                    ? `Admission · ${admissionDate(admission.admissionAt)}`
                    : "Admission · date not recorded"}
                </span>
                <span style={admissionSecondaryStyle}>
                  {stateLabel(admission.state)} · Reference {shortAdmissionReference(admission.id)}
                </span>
                <strong>
                  {admission.state === "on_hold" ? "Review and resume" : "Continue admission"}
                </strong>
              </Link>
            ))}
          </div>
        </>
      ) : (
        <>
          <div role="status">
            <strong>
              {items.length === 0
                ? "No admission is on file for this patient."
                : "No active admission is available."}
            </strong>
            <span>
              {items.length === 0
                ? " An admission must be activated before an encounter can be created."
                : ` The latest admission is ${stateLabel(latest?.state ?? "").toLowerCase()}${latest ? ` · ${admissionDate(latest.admissionAt)}` : ""}. An encounter must use an active admission.`}
            </span>
          </div>
          {canCreateAdmission ? (
            <Link
              to={createAdmissionHref}
              target="_blank"
              rel="noreferrer"
              style={admissionActionLinkStyle}
            >
              <strong>Start an admission for {patientName}</strong>
              <span style={admissionSecondaryStyle}>
                The patient will be preselected. Finish and activate the admission before creating
                the encounter.
              </span>
            </Link>
          ) : (
            <span style={admissionSecondaryStyle}>
              Ask an admissions staff member to open or resume an admission for this patient.
            </span>
          )}
        </>
      )}
      <Button tone="tertiary" size="sm" onClick={onRefresh}>
        Refresh admissions
      </Button>
    </div>
  );
}

const f2fBadge: CSSProperties = {
  background: t.primaryTint,

  color: t.primary,

  borderRadius: "9999px",

  padding: "0.05rem 0.45rem",

  fontSize: "0.72rem",

  fontWeight: 600,
};

const selectStyle: CSSProperties = {
  minHeight: "2.25rem",

  padding: "0.4rem 0.6rem",

  borderRadius: t.radiusMd,

  border: "1px solid color-mix(in srgb, var(--color-outline-variant) 60%, transparent)",

  background: t.surfaceLow,

  color: t.onSurface,

  fontSize: "0.85rem",
};

const detailGrid: CSSProperties = {
  display: "grid",

  gridTemplateColumns: "auto 1fr",

  alignItems: "center",

  gap: "0.5rem 1rem",

  margin: 0,

  fontSize: "0.8rem",
};

const dt: CSSProperties = { fontWeight: 600, color: t.onSurfaceVariant };

const dd: CSSProperties = { margin: 0, color: t.onSurface };

const modalField: CSSProperties = {
  display: "flex",

  flexDirection: "column",

  gap: "0.35rem",
};

const modalLabel: CSSProperties = {
  fontSize: "0.8125rem",

  fontWeight: 650,

  color: t.onSurface,
};

const modalHint: CSSProperties = {
  margin: "0.3rem 0 0",
  color: t.onSurfaceVariant,
  fontSize: "0.78rem",
  lineHeight: 1.45,
};

const patientContextStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.75rem",
  padding: "0.75rem",
  border: `1px solid ${t.outlineVariant}`,
  borderRadius: t.radiusMd,
  background: t.surfaceLow,
};

const patientContextInitialsStyle: CSSProperties = {
  display: "grid",
  placeItems: "center",
  width: "2.5rem",
  height: "2.5rem",
  flex: "0 0 auto",
  borderRadius: "50%",
  background: t.primaryTint,
  color: t.primary,
  fontWeight: 700,
  fontSize: "0.85rem",
};

const patientContextNameStyle: CSSProperties = {
  display: "block",
  color: t.onSurface,
  fontSize: "0.92rem",
  lineHeight: 1.3,
};

const patientContextMetaStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "0.2rem 0.7rem",
  marginTop: "0.25rem",
  color: t.onSurfaceVariant,
  fontSize: "0.73rem",
};

const admissionMessageStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.65rem",
  minHeight: "2.8rem",
  color: t.onSurfaceVariant,
  fontSize: "0.8rem",
};

const admissionNoticeStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: "0.65rem",
  padding: "0.8rem",
  border: `1px solid ${t.outlineVariant}`,
  borderRadius: t.radiusMd,
  background: t.surfaceLow,
  color: t.onSurface,
  fontSize: "0.78rem",
  lineHeight: 1.45,
};

const admissionSelectedStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.25rem",
  padding: "0.75rem 0.85rem",
  border: `1px solid color-mix(in srgb, ${t.primary} 55%, ${t.outlineVariant})`,
  borderRadius: t.radiusMd,
  background: `color-mix(in srgb, ${t.primaryTint} 30%, ${t.surfaceLow})`,
};

const admissionSelectedHeaderStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "0.6rem",
};

const admissionSelectedLabelStyle: CSSProperties = {
  color: t.onSurfaceVariant,
  fontSize: "0.73rem",
  fontWeight: 600,
};

const admissionDateStyle: CSSProperties = {
  color: t.onSurface,
  fontSize: "0.88rem",
};

const admissionSecondaryStyle: CSSProperties = {
  color: t.onSurfaceVariant,
  fontSize: "0.73rem",
};

const admissionFieldsetStyle: CSSProperties = {
  minWidth: 0,
  margin: 0,
  padding: 0,
  border: 0,
};

const admissionLegendStyle: CSSProperties = {
  marginBottom: "0.55rem",
  color: t.onSurfaceVariant,
  fontSize: "0.76rem",
  lineHeight: 1.4,
};

const admissionChoicesStyle: CSSProperties = {
  display: "grid",
  gap: "0.45rem",
  maxHeight: "11rem",
  overflowY: "auto",
  padding: "0.1rem",
};

const admissionChoiceStyle: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: "0.65rem",
  padding: "0.65rem 0.75rem",
  border: `1px solid ${t.outlineVariant}`,
  borderRadius: t.radiusMd,
  background: t.surfaceLow,
  cursor: "pointer",
};

const admissionChoiceSelectedStyle: CSSProperties = {
  borderColor: t.primary,
  background: `color-mix(in srgb, ${t.primaryTint} 24%, ${t.surfaceLow})`,
};

const admissionChoiceContentStyle: CSSProperties = {
  display: "flex",
  flex: 1,
  minWidth: 0,
  flexDirection: "column",
  gap: "0.2rem",
};

const admissionChoiceHeadingStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "0.5rem",
  color: t.onSurface,
  fontSize: "0.82rem",
};

const admissionFollowupsStyle: CSSProperties = {
  display: "grid",
  gap: "0.45rem",
  width: "100%",
  maxHeight: "10rem",
  overflowY: "auto",
};

const admissionActionLinkStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.25rem",
  padding: "0.65rem 0.75rem",
  border: `1px solid ${t.outlineVariant}`,
  borderRadius: t.radiusMd,
  background: t.surface,
  color: t.primary,
  fontSize: "0.78rem",
  textDecoration: "none",
};

const formErrorStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.2rem",
  padding: "0.7rem 0.8rem",
  borderRadius: t.radiusMd,
  background: "color-mix(in srgb, var(--color-error) 10%, transparent)",
  color: t.error,
  fontSize: "0.78rem",
  lineHeight: 1.4,
};

const fieldErrorStyle: CSSProperties = {
  color: t.error,
  fontSize: "0.72rem",
  lineHeight: 1.35,
};

const fieldControlErrorStyle: CSSProperties = {
  borderColor: t.error,
};

const ENCOUNTER_COLUMNS: readonly DataTableColumn<EncounterRow>[] = [
  {
    id: "encounter",

    header: "Encounter",

    cell: (encounter) => (
      <span style={{ display: "grid", gap: "0.2rem" }}>
        <span style={{ color: t.onSurface, fontWeight: 600 }}>
          {stateLabel(encounter.encounterType)}
        </span>

        <span className="tabular-nums" style={{ color: t.onSurfaceVariant, fontSize: "0.8125rem" }}>
          {encounter.serviceDate.slice(0, 10)}
        </span>
      </span>
    ),
  },

  {
    id: "discipline",

    header: "Discipline",

    priority: "secondary",

    cell: (encounter) => stateLabel(encounter.discipline),
  },

  {
    id: "status",

    header: "Status",

    cell: (encounter) => (
      <StatusPill
        label={stateLabel(encounter.status)}
        tone={ENCOUNTER_TONE[encounter.status] ?? "neutral"}
      />
    ),
  },

  {
    id: "f2f",

    header: "F2F",

    priority: "tertiary",

    cell: (encounter) =>
      encounter.isF2f ? (
        <span style={f2fBadge}>F2F</span>
      ) : (
        <span style={{ color: t.muted }}>—</span>
      ),
  },
];
