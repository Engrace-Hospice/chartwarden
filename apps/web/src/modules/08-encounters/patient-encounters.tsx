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

import type { CSSProperties, JSX, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useNavigate, useParams } from "react-router-dom";
import { ChartModuleRail } from "../../shell/chart-module-rail";
import { AdmissionLookupField } from "../../shell/entity-lookups";
import {
  ChartPatientBanner,
  PatientSummaryPanel,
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
  onClose,
  onCreated,
}: {
  open: boolean;
  patientId: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}): JSX.Element | null {
  const client = useApiClient();
  const session = useSession();
  const [admissionId, setAdmissionId] = useState("");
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

      if (Object.keys(mapped).length > 0) {
        setFieldErrors(mapped);
        setFormError(null);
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
  }

  return (
    <Modal open={open} onClose={busy ? undefined : onClose} ariaLabel="New Encounter" width="34rem">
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
          <p style={modalHint}>
            Start an unscheduled encounter for the selected patient. Choose the active admission,
            visit type, discipline, reason for the visit, and service date.
          </p>
        </div>

        {formError ? (
          <div role="alert" style={formErrorStyle}>
            <strong>Encounter could not be created.</strong>
            <span>{formError}</span>
          </div>
        ) : null}

        <div style={modalField}>
          <AdmissionLookupField
            label="Active admission"
            patientId={patientId}
            state="active"
            value={admissionId}
            onChange={(value) => {
              setAdmissionId(value);
              clearFieldError("admissionId");
            }}
            required
          />
          <FieldError message={fieldErrors.admissionId} />
        </div>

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
          <Button loading={busy} onClick={() => void submit()}>
            Create Encounter
          </Button>
        </div>
      </div>
    </Modal>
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
