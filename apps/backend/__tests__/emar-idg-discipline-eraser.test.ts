// The M13 eMAR, M14 IDG and M15 discipline-plan record erasers: orchestration over their in-memory stores (what is
// counted on the destruction certificate, what boundary reaches the store, what order the steps run in). The Drizzle
// stores of all three are proven on real Postgres in m13-m14-eraser.live.test.ts.
import { describe, expect, it, vi } from "vitest";
import {
  createDrizzleEmarEraseStore,
  createEmarEraser,
  createInMemoryEmarEraseStore,
  eraseEmarRecord,
} from "../src/modules/13-emar/erasers/emar-eraser";
import {
  createDrizzleIdgEraseStore,
  createIdgEraser,
  createInMemoryIdgEraseStore,
  eraseIdgRecord,
} from "../src/modules/14-idg/erasers/idg-eraser";
import {
  createDisciplinePlanEraser,
  createInMemoryDisciplinePlanEraseStore,
  eraseDisciplinePlanRecord,
} from "../src/modules/15-discipline-care-plans/erasers/discipline-plan-eraser";

const ORG = "11111111-1111-4111-8111-111111111111";
const PATIENT = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-03-01T00:00:00.000Z";
const CERT_BOUNDARY = "2025-01-01T00:00:00.000Z";

describe("M13 emar_record eraser", () => {
  const counts = {
    administrations: 1,
    prnAdministrations: 2,
    witnesses: 3,
    barcodeScans: 4,
    scheduledDoses: 5,
    missedDoses: 6,
    comfortKitDeployments: 7,
    comfortKitDrawdowns: 8,
    reconciliationWorksheets: 9,
    reconciliationDecisions: 10,
    offlineQueueRows: 11,
    partitionsDropped: 100,
  };

  it("totals every deleted-row count and leaves partitionsDropped out of the tally", async () => {
    const { store, locked } = createInMemoryEmarEraseStore({ counts });
    const eraser = createEmarEraser(store);
    expect(await eraser.erase({ orgId: ORG }, PATIENT)).toEqual({ erased: 66 });
    expect(locked).toEqual([PATIENT]);
    expect(await eraser.erase({ orgId: ORG }, PATIENT)).toEqual({ erased: 0 });
  });

  it("locks before erasing and passes the certificate boundary, or else now", async () => {
    const calls: string[] = [];
    const { store } = createInMemoryEmarEraseStore();
    const spied = {
      lockPatient: async () => void calls.push("lock"),
      eraseEmarSubtree: async (org: string, patient: string, boundary: string) => {
        calls.push(`erase ${org} ${patient} ${boundary}`);
        return store.eraseEmarSubtree(org, patient, boundary);
      },
    };
    await eraseEmarRecord(ORG, PATIENT, spied, { now: () => NOW });
    await eraseEmarRecord(ORG, PATIENT, spied, { now: () => NOW, retentionAsOf: CERT_BOUNDARY });
    expect(calls).toEqual([
      "lock",
      `erase ${ORG} ${PATIENT} ${NOW}`,
      "lock",
      `erase ${ORG} ${PATIENT} ${CERT_BOUNDARY}`,
    ]);
  });

  it("refuses an unreadable retention boundary before opening a transaction", async () => {
    const transaction = vi.fn();
    const store = createDrizzleEmarEraseStore({ transaction } as never);
    await expect(store.eraseEmarSubtree(ORG, PATIENT, "not-a-date")).rejects.toThrow(
      "M13_ERASER_BAD_RETENTION_BOUNDARY",
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe("M14 idg_record eraser", () => {
  it("totals deleted rows only: redacted minutes are not counted as erased", async () => {
    const { store, locked } = createInMemoryIdgEraseStore({
      counts: {
        packets: 1,
        decisions: 2,
        actionItems: 3,
        agendaItems: 4,
        disciplineNotes: 5,
        minutesRedacted: 100,
      },
    });
    const eraser = createIdgEraser(store);
    expect(await eraser.erase({ orgId: ORG }, PATIENT)).toEqual({ erased: 15 });
    expect(locked).toEqual([PATIENT]);
    expect(await eraser.erase({ orgId: ORG }, PATIENT)).toEqual({ erased: 0 });
  });

  it("uses the certificate boundary over the clock", async () => {
    const { store } = createInMemoryIdgEraseStore();
    const spy = vi.spyOn(store, "erasePatientRecords");
    await eraseIdgRecord(ORG, PATIENT, store, { now: () => NOW });
    await eraseIdgRecord(ORG, PATIENT, store, { now: () => NOW, retentionAsOf: CERT_BOUNDARY });
    expect(spy.mock.calls.map((call) => call[2])).toEqual([NOW, CERT_BOUNDARY]);
  });

  it("refuses an unreadable retention boundary before opening a transaction", async () => {
    const transaction = vi.fn();
    const store = createDrizzleIdgEraseStore({ transaction } as never);
    await expect(store.erasePatientRecords(ORG, PATIENT, "")).rejects.toThrow(
      "M14_ERASER_BAD_RETENTION_BOUNDARY",
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe("M15 discipline_plan_record eraser", () => {
  const counts = {
    goals: 1,
    interventions: 2,
    assessments: 3,
    signatures: 4,
    versions: 5,
    supervisoryVisits: 6,
    volunteerAssignments: 7,
    plansTombstoned: 100,
  };

  it("totals deleted rows only and reports the scrubbed payloads separately", async () => {
    const { store, locked } = createInMemoryDisciplinePlanEraseStore({ counts, scrubbed: 9 });
    const first = await eraseDisciplinePlanRecord(ORG, PATIENT, store, { now: () => NOW });
    expect(first).toEqual({ erased: 28, scrubbed: 9, counts });
    expect(locked).toEqual([PATIENT]);
    expect(await createDisciplinePlanEraser(store).erase({ orgId: ORG }, PATIENT)).toEqual({
      erased: 0,
    });
  });

  it("hands the certificate boundary, or else now, to one atomic store call", async () => {
    const { store } = createInMemoryDisciplinePlanEraseStore();
    const spy = vi.spyOn(store, "erasePatient");
    await eraseDisciplinePlanRecord(ORG, PATIENT, store, { now: () => NOW });
    await eraseDisciplinePlanRecord(ORG, PATIENT, store, {
      now: () => NOW,
      retentionAsOf: CERT_BOUNDARY,
    });
    expect(spy.mock.calls).toEqual([
      [ORG, PATIENT, NOW],
      [ORG, PATIENT, CERT_BOUNDARY],
    ]);
  });

  it("surfaces a failed erase", async () => {
    const run = eraseDisciplinePlanRecord(ORG, PATIENT, {
      erasePatient: async () => {
        throw new Error("permission denied");
      },
    });
    await expect(run).rejects.toThrow("permission denied");
  });
});
