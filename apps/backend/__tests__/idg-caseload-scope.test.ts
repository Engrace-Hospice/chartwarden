// apps/backend/__tests__/idg-caseload-scope.test.ts — GAP-127 / GAP-128 (M14).
//
// GAP-128: the packet reads and the patient idg-history carry a per-patient caseload scope on top of the
// meeting's location scope. GAP-127: an action item may be moved only by its assignee or a coordinator, and an
// adjourned meeting's action items cannot be removed. Pure guard + in-memory service, no HTTP in front.
import { describe, expect, it } from "vitest";
import { createInMemoryIdgBackend } from "../src/modules/14-idg/index";
import {
  IDG_GLASS_PATIENT_ATTRIBUTE,
  assertIdgPatientInScope,
  filterIdgPatientsInScope,
  filterNullableIdgPatientsInScope,
  patientScopeFactsOf,
  resolveIdgPatientIdsInScope,
} from "../src/modules/14-idg/routes/caseload-scope";
import { glassPatientIdOf, idgGlassTarget } from "../src/modules/14-idg/routes/glass-scope";

const ORG = "org_a";
const P_ON = "11111111-1111-4111-8111-111111111111";
const P_OFF = "22222222-2222-4222-8222-222222222222";
const facts = (over: Partial<Parameters<typeof assertIdgPatientInScope>[0]> = {}) => ({
  userId: "user_rn",
  roles: ["rn_case_manager"],
  sessionPatientId: null,
  ...over,
});
const caseload = async () => [P_ON];

describe("per-patient caseload scope (GAP-128)", () => {
  it("admits an on-caseload patient and 404s an off-caseload one", async () => {
    await expect(assertIdgPatientInScope(facts(), ORG, P_ON, caseload)).resolves.toBeUndefined();
    await expect(assertIdgPatientInScope(facts(), ORG, P_OFF, caseload)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("admits an org-wide role and the session-pinned patient without a caseload lookup", async () => {
    const boom = async () => {
      throw new Error("must not be called");
    };
    await expect(
      assertIdgPatientInScope(facts({ roles: ["medical_director"] }), ORG, P_OFF, boom),
    ).resolves.toBeUndefined();
    await expect(
      assertIdgPatientInScope(facts({ sessionPatientId: P_OFF }), ORG, P_OFF, boom),
    ).resolves.toBeUndefined();
  });

  it("fails closed when the caseload cannot be resolved", async () => {
    const down = async () => {
      throw new Error("seam unbound");
    };
    await expect(assertIdgPatientInScope(facts(), ORG, P_ON, down)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(await filterIdgPatientsInScope(facts(), ORG, [{ patientId: P_ON }], down)).toEqual([]);
  });

  it("filters a packet list down to the caseload", async () => {
    const rows = [{ patientId: P_ON }, { patientId: P_OFF }];
    expect(await filterIdgPatientsInScope(facts(), ORG, rows, caseload)).toEqual([
      { patientId: P_ON },
    ]);
  });

  it("keeps meeting-level rows, filters nullable patient rows, and fails closed when the seam is unavailable", async () => {
    const rows = [{ patientId: null }, { patientId: P_ON }, { patientId: P_OFF }];
    expect(await filterNullableIdgPatientsInScope(facts(), ORG, rows, caseload)).toEqual([
      { patientId: null },
      { patientId: P_ON },
    ]);
    const down = async () => {
      throw new Error("CaseloadProvider unavailable");
    };
    expect(await resolveIdgPatientIdsInScope(facts(), ORG, down)).toEqual([]);
    expect(await filterNullableIdgPatientsInScope(facts(), ORG, rows, down)).toEqual([
      { patientId: null },
    ]);
  });
});

// CW-AC-03 stage 8 — what a meeting read keeps once a break-glass grant opened it. A meeting spans patients and a glass
// names exactly one, so the read is narrowed to that patient: `patientScopeFactsOf` turns the glassed patient into the
// only scope every per-patient filter sees, and a meeting-level row (no patient) is dropped too. Which routes a glass
// opens is break-glass-stage-scope.test.ts; the same proof against Postgres is s11-adversarial-stages.live.test.ts.
describe("an IDG meeting read narrowed to one glassed patient (CW-AC-03)", () => {
  const P_THIRD = "44444444-4444-4444-8444-444444444444";
  const wideCaseload = async () => [P_ON, P_OFF, P_THIRD];
  const requestOf = (attributes: Record<string, unknown>) =>
    ({ context: { userId: "user_rn", roles: ["rn_case_manager"], attributes } }) as never;
  const glassFacts = patientScopeFactsOf(requestOf({ [IDG_GLASS_PATIENT_ATTRIBUTE]: P_ON }));

  it("is the ordinary session scope when no glass narrowed the request", () => {
    const ordinary = patientScopeFactsOf(requestOf({}));
    expect(ordinary).toMatchObject({
      userId: "user_rn",
      roles: ["rn_case_manager"],
      sessionPatientId: null,
    });
    expect(ordinary.patientOnly).toBeUndefined();
  });

  it("is the one glassed patient: no user caseload, no org-wide role, meeting-level rows dropped", () => {
    expect(glassFacts).toEqual({
      userId: null,
      roles: [],
      sessionPatientId: P_ON,
      patientOnly: true,
    });
  });

  it("falls back to the ordinary scope, never a wider one, for an attribute that is not a patient id", () => {
    const facts = patientScopeFactsOf(requestOf({ [IDG_GLASS_PATIENT_ATTRIBUTE]: "" }));
    expect(facts.patientOnly).toBeUndefined();
    expect(facts.sessionPatientId).toBeNull();
  });

  it("keeps only the glassed patient's rows, in order, whatever the caseload covers", async () => {
    const rows = [
      { patientId: P_OFF, text: "other" },
      { patientId: P_ON, text: "glassed" },
      { patientId: P_THIRD, text: "third" },
      { patientId: P_ON, text: "glassed again" },
    ];
    const kept = await filterIdgPatientsInScope(glassFacts, ORG, rows, wideCaseload);
    expect(kept.map((r) => r.text)).toEqual(["glassed", "glassed again"]);
  });

  it("drops meeting-level rows and every other patient from a nullable-patient list", async () => {
    const rows = [
      { patientId: null, text: "meeting-level" },
      { patientId: P_OFF, text: "other" },
      { patientId: P_ON, text: "glassed" },
    ];
    const kept = await filterNullableIdgPatientsInScope(glassFacts, ORG, rows, wideCaseload);
    expect(kept.map((r) => r.text)).toEqual(["glassed"]);
  });

  it("resolves the SQL-list form to exactly the glassed patient and admits no other one by id", async () => {
    await expect(resolveIdgPatientIdsInScope(glassFacts, ORG, wideCaseload)).resolves.toEqual([
      P_ON,
    ]);
    await expect(
      assertIdgPatientInScope(glassFacts, ORG, P_ON, wideCaseload),
    ).resolves.toBeUndefined();
    await expect(
      assertIdgPatientInScope(glassFacts, ORG, P_OFF, wideCaseload),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("reads the glassed patient from the query or the path params, and only a uuid", () => {
    expect(glassPatientIdOf({ query: { patientId: P_ON } }, "query")).toBe(P_ON);
    expect(glassPatientIdOf({ params: { patientId: P_ON } }, "params")).toBe(P_ON);
    expect(glassPatientIdOf({ query: { patientId: P_ON } }, "params")).toBeNull();
    expect(glassPatientIdOf({ params: { patientId: P_ON } }, "query")).toBeNull();
  });

  it.each([
    ["absent", {}],
    ["empty", { patientId: "" }],
    ["not a uuid", { patientId: "x' OR 1=1" }],
    ["repeated", { patientId: [P_ON, P_OFF] }],
    ["an object", { patientId: { id: P_ON } }],
  ])("names nobody when the query patientId is %s", (_name, query) => {
    expect(glassPatientIdOf({ query }, "query")).toBeNull();
  });

  it("builds a meeting target that carries the glassed patient only when one was named", () => {
    expect(idgGlassTarget({ id: "m1" }, P_ON)).toEqual({ id: "m1", glassPatientId: P_ON });
    expect(idgGlassTarget({ id: "m1" }, null)).toEqual({ id: "m1" });
    expect(idgGlassTarget(undefined, P_ON)).toEqual({ glassPatientId: P_ON });
  });
});

describe("action-item assignee and adjourn guards (GAP-127)", () => {
  const MEETING = "33333333-3333-4333-8333-333333333333";
  const ASSIGNEE = "m_assignee";
  const seed = (status: "live" | "adjourned") =>
    createInMemoryIdgBackend({
      meetings: [
        {
          id: MEETING,
          organizationId: ORG,
          locationId: "loc_1",
          status,
          scheduledStart: "2026-06-08T12:00:00.000Z",
          scheduledEnd: "2026-06-08T13:00:00.000Z",
        },
      ],
    });
  const newItem = (svc: ReturnType<typeof seed>) =>
    svc.createActionItem(ORG, "m_coord", MEETING, {
      patientId: P_ON,
      assignedToMembershipId: ASSIGNEE,
      dueDate: "2026-06-29T00:00:00.000Z",
    });

  it("refuses a non-assignee non-coordinator with 403, admits the assignee and a coordinator", async () => {
    const svc = seed("live");
    const item = await newItem(svc);
    await expect(
      svc.updateActionItem(ORG, "m_other", item.id, "in_progress", false),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect((await svc.updateActionItem(ORG, ASSIGNEE, item.id, "in_progress", false)).status).toBe(
      "in_progress",
    );
    expect((await svc.updateActionItem(ORG, "m_coord", item.id, "completed", true)).status).toBe(
      "completed",
    );
  });

  it("freezes removal but preserves assignee follow-up once the meeting is adjourned", async () => {
    const svc = seed("live");
    const item = await newItem(svc);
    await svc.adjournMeeting(ORG, "m_coord", MEETING, true);
    await expect(svc.removeActionItem(ORG, "m_coord", item.id)).rejects.toMatchObject({
      code: "MEETING_ADJOURNED",
      statusCode: 409,
    });
    expect((await svc.updateActionItem(ORG, ASSIGNEE, item.id, "in_progress")).status).toBe(
      "in_progress",
    );
  });

  it("enforces If-Match on action-item update/remove (409 on a stale version, version bumps on write)", async () => {
    const svc = seed("live");
    const item = await newItem(svc);
    expect(item.version).toBe(0);
    await expect(
      svc.updateActionItem(ORG, ASSIGNEE, item.id, "in_progress", false, 7),
    ).rejects.toMatchObject({ statusCode: 409, code: "STALE_VERSION" });
    const moved = await svc.updateActionItem(ORG, ASSIGNEE, item.id, "in_progress", false, 0);
    expect(moved.version).toBe(1);
    await expect(svc.removeActionItem(ORG, "m_coord", item.id, 0)).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(svc.removeActionItem(ORG, "m_coord", item.id, 1)).resolves.toMatchObject({
      removed: true,
    });
  });

  it("enforces If-Match on attendance, agenda and recurring-policy writes", async () => {
    const svc = seed("live");
    const att = await svc.recordAttendance(ORG, "m_coord", MEETING, {
      membershipId: "m_x",
      discipline: "rn",
    } as never);
    await expect(svc.updateAttendance(ORG, "m_coord", att.id, "tardy", 3)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect((await svc.updateAttendance(ORG, "m_coord", att.id, "tardy", 0)).version).toBe(1);
    await expect(svc.removeAttendance(ORG, "m_coord", att.id, 0)).rejects.toMatchObject({
      statusCode: 409,
    });

    const agd = await svc.addAgendaItem(ORG, "m_coord", MEETING, {
      kind: "carry_forward",
    } as never);
    await expect(svc.updateAgendaItem(ORG, "m_coord", agd.id, 9)).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(svc.removeAgendaItem(ORG, "m_coord", agd.id, 9)).rejects.toMatchObject({
      statusCode: 501,
      code: "AGENDA_ITEM_REMOVAL_UNSUPPORTED",
    });
    expect((await svc.listAgenda(ORG, MEETING)).map((a) => a.id)).toContain(agd.id);

    const pol = await svc.createRecurringPolicy(ORG, "m_coord", {
      locationId: "loc_1",
      cadenceDays: 7,
    } as never);
    await expect(
      svc.updateRecurringPolicy(
        ORG,
        "m_coord",
        pol.id,
        { locationId: "loc_1", cadenceDays: 14 } as never,
        5,
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    const updated = await svc.updateRecurringPolicy(
      ORG,
      "m_coord",
      pol.id,
      { locationId: "loc_1", cadenceDays: 14 } as never,
      0,
    );
    expect(updated.version).toBe(1);
  });

  it("removes an action item while the meeting is still live", async () => {
    const svc = seed("live");
    const item = await newItem(svc);
    await expect(svc.removeActionItem(ORG, "m_coord", item.id)).resolves.toEqual({
      id: item.id,
      removed: true,
    });
  });
});
