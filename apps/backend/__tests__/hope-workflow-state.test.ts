// M10 HOPE — `buildWorkflowState` UNIT TESTS (the per-admission workflow state the workflow screen reads).
//
// The builder is a pure fold of an admission's schedules, assessments and symptom follow-up visits (SFVs) into the
// timepoint / SFV / summary views, shared by the in-memory and the Drizzle route services. It pins:
//   • THE STATUS a timepoint reads, one case per transition it distinguishes: no schedule (not initialized; the discharge
//     assessment is not applicable), upcoming → open → late → expired against the schedule's three instants (strictly past
//     each boundary), a schedule's own settled status winning over the clock, and a signed assessment completing it.
//   • THE ATTENTION layered on that status (due soon / due inside the policy's 72h / 24h, overdue, window expired).
//   • WHICH ROW WINS — the earliest schedule per kind, the newest signed assessment, a draft only as the working id.
//   • THE SFV VIEWS — the triggering kind, the completion, and the order (most urgent first, then earliest due).
//   • THE SUMMARY counts, next deadline and highest severity, and the patient fallback chain.
//   • THE MISSING-INPUT PATH — nothing recorded at all reads as an uninitialized workflow, never a thrown error.
// Synthetic ids and instants only.
import { describe, expect, it } from "vitest";
import {
  type HopeAssessmentView,
  type HopeScheduleView,
  type HopeSfvView,
  buildWorkflowState,
} from "../src/modules/10-hope/routes/workflow-state";

const ADMISSION = "00000000-0000-4000-8000-0000000000a1";
const PATIENT = "00000000-0000-4000-8000-0000000000b1";

// One schedule's three instants. The normal window is 5 days; the late deadline is 10 days after it closes.
const OPENS = "2026-11-01T00:00:00.000Z";
const CLOSES = "2026-11-06T00:00:00.000Z";
const LATE = "2026-11-16T00:00:00.000Z";

const schedule = (over: Partial<HopeScheduleView> = {}): HopeScheduleView => ({
  id: "sched-admission",
  patientId: PATIENT,
  admissionId: ADMISSION,
  rfaKind: "01_admission",
  status: "open",
  windowOpensAt: OPENS,
  windowClosesAt: CLOSES,
  lateDeadlineAt: LATE,
  generatedBy: "auto_admission",
  completedByAssessmentId: null,
  ...over,
});

const assessment = (over: Partial<HopeAssessmentView> = {}): HopeAssessmentView => ({
  id: "asmt-1",
  patientId: PATIENT,
  admissionId: ADMISSION,
  rfaKind: "01_admission",
  status: "signed",
  targetDate: "2026-11-02",
  authorDiscipline: "rn",
  j2051MaxSeverity: null,
  j2051TriggerFired: false,
  wasLate: false,
  signedAt: "2026-11-02T15:00:00.000Z",
  signedBy: "user-1",
  correctsAssessmentId: null,
  supersededByAssessmentId: null,
  snapshot: null,
  regulatory: { specVersionId: null, isc: null },
  version: 1,
  ...over,
});

const sfv = (over: Partial<HopeSfvView> = {}): HopeSfvView => ({
  id: "sfv-1",
  patientId: PATIENT,
  admissionId: ADMISSION,
  triggeringAssessmentId: "asmt-1",
  status: "open",
  triggeredAt: "2026-11-02T15:00:00.000Z",
  dueAt: "2026-11-04T15:00:00.000Z",
  completingAssessmentId: null,
  ...over,
});

/** The admission-assessment timepoint of a state with only that schedule, read at `nowIso`. */
const admissionAt = (nowIso: string, over: Partial<HopeScheduleView> = {}) =>
  buildWorkflowState({
    admissionId: ADMISSION,
    nowIso,
    schedules: [schedule(over)],
    assessments: [],
    sfvs: [],
  }).admissionAssessment;

describe("buildWorkflowState — nothing recorded (the missing-input path)", () => {
  const state = buildWorkflowState({
    admissionId: ADMISSION,
    nowIso: "2026-11-03T00:00:00.000Z",
    schedules: [],
    assessments: [],
    sfvs: [],
  });

  it("reads the three expected timepoints as an uninitialized workflow with a repair action", () => {
    for (const timepoint of [state.admissionAssessment, state.huv1, state.huv2]) {
      expect(timepoint).toMatchObject({
        status: "workflow_not_initialized",
        scheduleId: null,
        windowStart: null,
        windowEnd: null,
        lateDeadline: null,
        completedAt: null,
        assessmentId: null,
        attention: { state: "workflow_issue", severity: "warn", action: "REPAIR_WORKFLOW" },
      });
    }
  });

  it("reads the discharge assessment as not applicable with nothing to do", () => {
    expect(state.dischargeAssessment).toMatchObject({
      kind: "05_discharge",
      status: "not_applicable",
      attention: { state: "none", severity: "none", action: "NONE" },
    });
  });

  it("returns null admission facts, no patient and no SFVs", () => {
    expect(state).toMatchObject({
      admissionId: ADMISSION,
      patientId: null,
      admissionStatus: null,
      admissionAt: null,
      activatedAt: null,
      dischargedAt: null,
      sfvs: [],
    });
  });

  it("summarises three workflow issues and nothing else", () => {
    expect(state.summary).toEqual({
      actionableCount: 0,
      overdueCount: 0,
      completedCount: 0,
      nextDeadline: null,
      highestSeverity: "warn",
      dueSoonCount: 0,
      workflowIssueCount: 3,
    });
  });

  it("names each timepoint's kind", () => {
    expect([
      state.admissionAssessment.kind,
      state.huv1.kind,
      state.huv2.kind,
      state.dischargeAssessment.kind,
    ]).toEqual(["01_admission", "02_huv1", "03_huv2", "05_discharge"]);
  });
});

describe("buildWorkflowState — a timepoint's status follows the clock against its schedule", () => {
  it("is upcoming before the window opens, with the open time as its deadline", () => {
    const timepoint = admissionAt("2026-10-31T23:59:59.999Z");

    expect(timepoint.status).toBe("upcoming");
    expect(timepoint.attention).toMatchObject({
      state: "upcoming",
      severity: "info",
      deadline: OPENS,
    });
  });

  it("is open from the instant the window opens", () => {
    expect(admissionAt(OPENS).status).toBe("open");
  });

  it("is open, with no attention, while the window has more than 72 hours left", () => {
    const timepoint = admissionAt("2026-11-02T00:00:00.000Z");

    expect(timepoint.status).toBe("open");
    expect(timepoint.attention).toMatchObject({ state: "none", severity: "none", action: "NONE" });
  });

  it("is due soon inside 72 hours of the window closing, and due inside 24 hours", () => {
    expect(admissionAt("2026-11-03T00:00:00.000Z").attention).toMatchObject({
      state: "due_soon",
      severity: "warn",
      action: "COMPLETE_ADMISSION_RFA",
      deadline: CLOSES,
    });
    expect(admissionAt("2026-11-05T00:00:00.000Z").attention).toMatchObject({
      state: "due",
      severity: "warn",
      deadline: CLOSES,
    });
    expect(admissionAt("2026-11-02T23:59:59.999Z").attention.state).toBe("none");
  });

  it("is still open at the instant the window closes (the boundary is strict)", () => {
    const timepoint = admissionAt(CLOSES);

    expect(timepoint.status).toBe("open");
    expect(timepoint.attention.state).toBe("due");
  });

  it("is late once the window has closed, with a critical overdue attention pointing at the late deadline", () => {
    const timepoint = admissionAt("2026-11-06T00:00:00.001Z");

    expect(timepoint.status).toBe("late");
    expect(timepoint.attention).toMatchObject({
      state: "overdue",
      severity: "critical",
      action: "COMPLETE_ADMISSION_RFA",
      deadline: LATE,
    });
  });

  it("is still late at the instant of the late deadline (the boundary is strict)", () => {
    expect(admissionAt(LATE).status).toBe("late");
  });

  it("is expired once the late deadline has passed, with no action left", () => {
    const timepoint = admissionAt("2026-11-16T00:00:00.001Z");

    expect(timepoint.status).toBe("expired");
    expect(timepoint.attention).toMatchObject({
      state: "window_expired",
      severity: "critical",
      action: "NONE",
      deadline: LATE,
    });
  });

  it.each(["completed", "expired", "skipped"] as const)(
    "reports a schedule that is already %s as that status whatever the clock says",
    (status) => {
      expect(admissionAt("2026-10-01T00:00:00.000Z", { status }).status).toBe(status);
      expect(admissionAt("2027-01-01T00:00:00.000Z", { status }).status).toBe(status);
    },
  );

  it("exposes the schedule's id and instants on the timepoint", () => {
    expect(admissionAt("2026-11-02T00:00:00.000Z")).toMatchObject({
      scheduleId: "sched-admission",
      windowStart: OPENS,
      windowEnd: CLOSES,
      lateDeadline: LATE,
    });
  });

  it("derives the discharge assessment from its schedule once there is one", () => {
    const state = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-11-02T00:00:00.000Z",
      schedules: [schedule({ id: "sched-discharge", rfaKind: "05_discharge" })],
      assessments: [],
      sfvs: [],
    });

    expect(state.dischargeAssessment).toMatchObject({
      status: "open",
      scheduleId: "sched-discharge",
    });
  });
});

describe("buildWorkflowState — completion", () => {
  const NOW = "2026-11-03T00:00:00.000Z";
  const stateWith = (assessments: HopeAssessmentView[], schedules = [schedule()]) =>
    buildWorkflowState({ admissionId: ADMISSION, nowIso: NOW, schedules, assessments, sfvs: [] });

  it("completes a timepoint with its signed assessment, taking the sign time and id", () => {
    const state = stateWith([assessment()]);

    expect(state.admissionAssessment).toMatchObject({
      status: "completed",
      completedAt: "2026-11-02T15:00:00.000Z",
      assessmentId: "asmt-1",
      attention: { state: "none", severity: "none" },
    });
  });

  it("completes a timepoint with no schedule at all from a signed assessment of its kind", () => {
    const state = stateWith([assessment({ rfaKind: "02_huv1", id: "asmt-huv1" })], []);

    expect(state.huv1).toMatchObject({
      status: "completed",
      assessmentId: "asmt-huv1",
      scheduleId: null,
    });
    expect(state.admissionAssessment.status).toBe("workflow_not_initialized");
  });

  it("completes the timepoint through the assessment the schedule names, over a newer signed one of the kind", () => {
    const state = stateWith(
      [
        assessment({
          id: "named",
          targetDate: "2026-11-01",
          signedAt: "2026-11-01T10:00:00.000Z",
        }),
        assessment({
          id: "newer",
          targetDate: "2026-11-02",
          signedAt: "2026-11-02T10:00:00.000Z",
        }),
      ],
      [schedule({ status: "completed", completedByAssessmentId: "named" })],
    );

    expect(state.admissionAssessment).toMatchObject({
      status: "completed",
      assessmentId: "named",
      completedAt: "2026-11-01T10:00:00.000Z",
    });
  });

  it("picks the newest signed assessment (by target date) when several are signed", () => {
    const state = stateWith([
      assessment({ id: "older", targetDate: "2026-11-01", signedAt: "2026-11-01T10:00:00.000Z" }),
      assessment({ id: "newest", targetDate: "2026-11-02", signedAt: "2026-11-02T10:00:00.000Z" }),
    ]);

    expect(state.admissionAssessment.assessmentId).toBe("newest");
  });

  it("does not complete on a draft or a superseded assessment, and keeps the draft as the working id", () => {
    const state = stateWith([
      assessment({ id: "draft-1", status: "draft", signedAt: null, signedBy: null }),
      assessment({ id: "old-signed", status: "superseded" }),
    ]);

    expect(state.admissionAssessment).toMatchObject({
      status: "open",
      completedAt: null,
      assessmentId: "draft-1",
    });
  });

  it("prefers the signed assessment's id over a draft as the working id", () => {
    const state = stateWith([
      assessment({ id: "draft-1", status: "draft", signedAt: null, signedBy: null }),
      assessment({ id: "signed-1", targetDate: "2026-10-30" }),
    ]);

    expect(state.admissionAssessment.assessmentId).toBe("signed-1");
  });

  it("matches an assessment to a timepoint by its RFA kind only", () => {
    const state = stateWith([assessment({ rfaKind: "03_huv2", id: "asmt-huv2" })]);

    expect(state.huv2.assessmentId).toBe("asmt-huv2");
    expect(state.admissionAssessment.assessmentId).toBeNull();
    expect(state.admissionAssessment.status).toBe("open");
  });

  it("uses the earliest-opening schedule when a kind has more than one", () => {
    const state = stateWith(
      [],
      [
        schedule({ id: "sched-later", windowOpensAt: "2026-11-02T00:00:00.000Z" }),
        schedule({ id: "sched-earliest", windowOpensAt: OPENS }),
      ],
    );

    expect(state.admissionAssessment.scheduleId).toBe("sched-earliest");
  });
});

describe("buildWorkflowState — symptom follow-up visits", () => {
  const NOW = "2026-11-03T00:00:00.000Z";
  const stateWith = (sfvs: HopeSfvView[], assessments: HopeAssessmentView[] = [assessment()]) =>
    buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: NOW,
      schedules: [schedule()],
      assessments,
      sfvs,
    });

  it("names the kind of the assessment that triggered it, or null when that assessment is unknown", () => {
    const state = stateWith([
      sfv({ id: "known" }),
      sfv({ id: "orphan", triggeringAssessmentId: "missing", dueAt: "2026-11-09T00:00:00.000Z" }),
    ]);

    expect(state.sfvs.find((s) => s.id === "known")?.triggeringRfaKind).toBe("01_admission");
    expect(state.sfvs.find((s) => s.id === "orphan")?.triggeringRfaKind).toBeNull();
  });

  it("completes with the completing assessment's sign time, or null when that assessment is unknown", () => {
    const completing = assessment({
      id: "sfv-asmt",
      rfaKind: "04_sfv",
      signedAt: "2026-11-02T18:00:00.000Z",
    });
    const state = stateWith(
      [
        sfv({ id: "done", status: "completed", completingAssessmentId: "sfv-asmt" }),
        sfv({ id: "dangling", status: "completed", completingAssessmentId: "gone" }),
        sfv({ id: "pending", dueAt: "2026-11-09T00:00:00.000Z" }),
      ],
      [assessment(), completing],
    );
    const byId = (id: string) => state.sfvs.find((s) => s.id === id);

    expect(byId("done")).toMatchObject({
      completedAt: "2026-11-02T18:00:00.000Z",
      completingAssessmentId: "sfv-asmt",
      attention: { state: "none" },
    });
    expect(byId("dangling")?.completedAt).toBeNull();
    expect(byId("pending")).toMatchObject({ completedAt: null, completingAssessmentId: null });
  });

  it("carries the attention its status earns: open is due soon, overdue is critical, missed is critical", () => {
    const state = stateWith([
      sfv({ id: "open-soon", status: "open", dueAt: "2026-11-04T00:00:00.000Z" }),
      sfv({ id: "late", status: "overdue", dueAt: "2026-11-02T00:00:00.000Z" }),
      sfv({ id: "gone", status: "missed", dueAt: "2026-11-01T00:00:00.000Z" }),
    ]);
    const attention = (id: string) => state.sfvs.find((s) => s.id === id)?.attention;

    expect(attention("open-soon")).toMatchObject({
      state: "due_soon",
      severity: "warn",
      action: "OPEN_SFV",
    });
    expect(attention("late")).toMatchObject({
      state: "overdue",
      severity: "critical",
      action: "OPEN_SFV",
    });
    expect(attention("gone")).toMatchObject({
      state: "missed",
      severity: "critical",
      action: "NONE",
    });
  });

  it("orders the most urgent attention first, then the earliest due", () => {
    const state = stateWith([
      sfv({ id: "calm", status: "open", dueAt: "2026-12-30T00:00:00.000Z" }),
      sfv({ id: "overdue-late-due", status: "overdue", dueAt: "2026-11-02T12:00:00.000Z" }),
      sfv({ id: "missed", status: "missed", dueAt: "2026-11-02T00:00:00.000Z" }),
      sfv({ id: "overdue-early-due", status: "overdue", dueAt: "2026-11-01T12:00:00.000Z" }),
      sfv({ id: "soon", status: "open", dueAt: "2026-11-04T00:00:00.000Z" }),
    ]);

    expect(state.sfvs.map((s) => s.id)).toEqual([
      "missed",
      "overdue-early-due",
      "overdue-late-due",
      "soon",
      "calm",
    ]);
  });
});

describe("buildWorkflowState — the summary", () => {
  it("counts actionable, overdue, completed, due-soon and workflow-issue items across timepoints and SFVs", () => {
    const state = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-11-07T00:00:00.000Z",
      schedules: [
        // admission: window closed 11-06, before the late deadline → late (actionable, overdue)
        schedule(),
        // huv1: opens 11-01, closes 11-09 → open with 2 days left → due_soon (actionable)
        schedule({
          id: "sched-huv1",
          rfaKind: "02_huv1",
          windowClosesAt: "2026-11-09T00:00:00.000Z",
          lateDeadlineAt: "2026-11-19T00:00:00.000Z",
        }),
        // discharge: window long closed and past its late deadline → expired (overdue via window_expired, not actionable)
        schedule({
          id: "sched-discharge",
          rfaKind: "05_discharge",
          windowOpensAt: "2026-10-01T00:00:00.000Z",
          windowClosesAt: "2026-10-05T00:00:00.000Z",
          lateDeadlineAt: "2026-10-15T00:00:00.000Z",
        }),
      ],
      assessments: [assessment({ id: "huv2-signed", rfaKind: "03_huv2" })],
      sfvs: [
        sfv({ id: "sfv-open", status: "open", dueAt: "2026-11-08T00:00:00.000Z" }),
        sfv({ id: "sfv-overdue", status: "overdue", dueAt: "2026-11-05T00:00:00.000Z" }),
        sfv({ id: "sfv-missed", status: "missed", dueAt: "2026-11-04T00:00:00.000Z" }),
        sfv({
          id: "sfv-done",
          status: "completed",
          dueAt: "2026-11-04T00:00:00.000Z",
          completingAssessmentId: "huv2-signed",
        }),
      ],
    });

    expect(state.admissionAssessment.status).toBe("late");
    expect(state.huv1.status).toBe("open");
    expect(state.huv2.status).toBe("completed");
    expect(state.dischargeAssessment.status).toBe("expired");
    expect(state.summary).toMatchObject({
      // admission (late) + huv1 (open) + sfv-open + sfv-overdue
      actionableCount: 4,
      // admission (overdue) + discharge (window_expired) + sfv-overdue + sfv-missed
      overdueCount: 4,
      // huv2 + sfv-done
      completedCount: 2,
      // huv1 (due_soon) + sfv-open (due_soon, 24h out)
      dueSoonCount: 2,
      workflowIssueCount: 0,
      highestSeverity: "critical",
    });
  });

  it("takes an open window's END as the next deadline when it is earlier than an upcoming window's start and an SFV's due time", () => {
    const state = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-11-02T00:00:00.000Z",
      schedules: [
        schedule({
          id: "sched-huv1",
          rfaKind: "02_huv1",
          windowOpensAt: "2026-11-20T00:00:00.000Z",
          windowClosesAt: "2026-11-25T00:00:00.000Z",
          lateDeadlineAt: "2026-12-05T00:00:00.000Z",
        }),
        schedule(),
      ],
      assessments: [],
      sfvs: [sfv({ id: "sfv-later", status: "open", dueAt: "2026-11-30T00:00:00.000Z" })],
    });

    expect(state.huv1.status).toBe("upcoming");
    expect(state.summary.nextDeadline).toBe(CLOSES);
  });

  it("takes an upcoming window's START (not its end) as the next deadline when that is the earliest", () => {
    const upcomingStart = "2026-11-03T00:00:00.000Z";
    const state = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-11-02T00:00:00.000Z",
      schedules: [
        schedule({
          id: "sched-huv1",
          rfaKind: "02_huv1",
          windowOpensAt: upcomingStart,
          windowClosesAt: "2026-11-25T00:00:00.000Z",
          lateDeadlineAt: "2026-12-05T00:00:00.000Z",
        }),
        schedule(),
      ],
      assessments: [],
      sfvs: [sfv({ id: "sfv-later", status: "open", dueAt: "2026-11-30T00:00:00.000Z" })],
    });

    expect(state.huv1.status).toBe("upcoming");
    expect(state.summary.nextDeadline).toBe(upcomingStart);
  });

  it("lets an open SFV's due time be the next deadline when it is the earliest", () => {
    const state = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-11-02T00:00:00.000Z",
      schedules: [schedule()],
      assessments: [assessment()],
      sfvs: [sfv({ status: "open", dueAt: "2026-11-03T00:00:00.000Z" })],
    });

    expect(state.summary.nextDeadline).toBe("2026-11-03T00:00:00.000Z");
  });

  it("ignores a completed timepoint and a missed SFV when it looks for the next deadline", () => {
    const state = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-11-02T00:00:00.000Z",
      schedules: [schedule({ status: "completed" })],
      assessments: [assessment()],
      sfvs: [sfv({ status: "missed", dueAt: "2026-11-01T00:00:00.000Z" })],
    });

    expect(state.summary.nextDeadline).toBeNull();
  });

  it("reports an info-only workflow as info, and a fully settled one as none", () => {
    const upcomingOnly = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-10-01T00:00:00.000Z",
      schedules: (["01_admission", "02_huv1", "03_huv2"] as const).map((rfaKind) =>
        schedule({ id: `s-${rfaKind}`, rfaKind }),
      ),
      assessments: [],
      sfvs: [],
    });
    const settled = buildWorkflowState({
      admissionId: ADMISSION,
      nowIso: "2026-11-03T00:00:00.000Z",
      schedules: [],
      assessments: [
        assessment({ id: "a1", rfaKind: "01_admission" }),
        assessment({ id: "a2", rfaKind: "02_huv1" }),
        assessment({ id: "a3", rfaKind: "03_huv2" }),
      ],
      sfvs: [],
    });

    expect(upcomingOnly.summary.highestSeverity).toBe("info");
    expect(settled.admissionAssessment.status).toBe("completed");
    // the three signed kinds are done; only the not-applicable discharge remains
    expect(settled.summary).toMatchObject({
      completedCount: 3,
      actionableCount: 0,
      overdueCount: 0,
      highestSeverity: "none",
    });
  });

  describe("when the only open item is the admission assessment (the other timepoints are signed)", () => {
    const signedElsewhere = [
      assessment({ id: "huv1-signed", rfaKind: "02_huv1" }),
      assessment({ id: "huv2-signed", rfaKind: "03_huv2" }),
    ];
    const admissionOnly = (nowIso: string) =>
      buildWorkflowState({
        admissionId: ADMISSION,
        nowIso,
        schedules: [schedule()],
        assessments: signedElsewhere,
        sfvs: [],
      });

    it("reports warn when that item is due (nothing critical)", () => {
      const state = admissionOnly("2026-11-05T00:00:00.000Z");

      expect(state.admissionAssessment.attention.state).toBe("due");
      expect(state.summary.highestSeverity).toBe("warn");
    });

    it("reports none when that item is open with plenty of time left", () => {
      const state = admissionOnly("2026-11-02T00:00:00.000Z");

      expect(state.admissionAssessment.attention.state).toBe("none");
      expect(state.summary.highestSeverity).toBe("none");
    });
  });
});

describe("buildWorkflowState — the admission facts and the patient", () => {
  const base = { admissionId: ADMISSION, nowIso: "2026-11-03T00:00:00.000Z" } as const;

  it("passes the admission's own facts through", () => {
    const state = buildWorkflowState({
      ...base,
      schedules: [],
      assessments: [],
      sfvs: [],
      admission: {
        patientId: PATIENT,
        status: "active",
        admissionAt: "2026-11-01T14:00:00.000Z",
        activatedAt: "2026-11-01T15:00:00.000Z",
        dischargedAt: null,
      },
    });

    expect(state).toMatchObject({
      patientId: PATIENT,
      admissionStatus: "active",
      admissionAt: "2026-11-01T14:00:00.000Z",
      activatedAt: "2026-11-01T15:00:00.000Z",
      dischargedAt: null,
    });
  });

  it("reads null admission facts from a null admission", () => {
    const state = buildWorkflowState({
      ...base,
      schedules: [],
      assessments: [],
      sfvs: [],
      admission: null,
    });

    expect(state).toMatchObject({ patientId: null, admissionStatus: null, admissionAt: null });
  });

  it("falls back to the patient on a schedule, then an assessment, then an SFV, in that order", () => {
    const FROM_SCHEDULE = "00000000-0000-4000-8000-00000000c001";
    const FROM_ASSESSMENT = "00000000-0000-4000-8000-00000000c002";
    const FROM_SFV = "00000000-0000-4000-8000-00000000c003";
    const patientOf = (input: Partial<Parameters<typeof buildWorkflowState>[0]>) =>
      buildWorkflowState({ ...base, schedules: [], assessments: [], sfvs: [], ...input }).patientId;

    expect(
      patientOf({
        schedules: [schedule({ patientId: FROM_SCHEDULE })],
        assessments: [assessment({ patientId: FROM_ASSESSMENT })],
        sfvs: [sfv({ patientId: FROM_SFV })],
      }),
    ).toBe(FROM_SCHEDULE);
    expect(
      patientOf({
        assessments: [assessment({ patientId: FROM_ASSESSMENT })],
        sfvs: [sfv({ patientId: FROM_SFV })],
      }),
    ).toBe(FROM_ASSESSMENT);
    expect(patientOf({ sfvs: [sfv({ patientId: FROM_SFV })] })).toBe(FROM_SFV);
    expect(patientOf({})).toBeNull();
  });

  it("prefers the admission's patient over any row's", () => {
    const state = buildWorkflowState({
      ...base,
      schedules: [schedule({ patientId: "00000000-0000-4000-8000-00000000c001" })],
      assessments: [],
      sfvs: [],
      admission: { patientId: PATIENT },
    });

    expect(state.patientId).toBe(PATIENT);
  });
});
