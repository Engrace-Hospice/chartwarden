// apps/backend/__tests__/wounds-patient-exists.test.ts — WF09 / CW-AC-54: a wound is registered only for a patient that exists in the caller's own
// organisation (no DB). M5's `PatientReader` seam answers; M9 turns the answer into the refusal. What the seam must be (an M5-owned PHI seam that
// fails closed until M5 registers it), what each answer does, and that BOTH wound services ask before they write are pinned here; the database half
// (the real reader over a real `patient` table, RLS, another tenant's patient, no wound row left behind) is wounds.live.test.ts.
import { NotFoundError, type PatientReader } from "@chartwarden/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotImplementedError } from "../src/bootstrap/seams/providers";
import {
  REQUIRED_SEAMS,
  __resetSeamsForTest,
  getSeam,
  registerSeam,
  validateSeams,
} from "../src/bootstrap/seams/registry";
import {
  type WoundPatientReader,
  createInMemoryWoundService,
  seamWoundPatientReader,
  woundPatientReaderOver,
} from "../src/modules/09-assessments/index";
import { assertPatientExists } from "../src/modules/09-assessments/wounds/patient-exists";

const ORG = "77777777-7777-4777-8777-777777777777";
const PATIENT = "11111111-1111-4111-8111-111111111111";
const ACTOR = {
  organizationId: ORG,
  userId: "u1",
  membershipId: "b0000000-0000-4000-8000-000000000001",
};
const WOUND = { siteCode: "heel", laterality: "left", etiology: "pressure_injury" } as const;

const readerOf = (known: readonly string[]): WoundPatientReader => ({
  exists: async ({ patientId }) => known.includes(patientId),
});
const LIVE = { merged: false, destroyed: false };

afterEach(() => __resetSeamsForTest());

describe("assertPatientExists", () => {
  it("passes for a patient the organisation has", async () => {
    await expect(
      assertPatientExists(readerOf([PATIENT]), { organizationId: ORG, patientId: PATIENT }),
    ).resolves.toBeUndefined();
  });

  it("answers 404 for a patient it does not have", async () => {
    const refusal = await assertPatientExists(readerOf([]), {
      organizationId: ORG,
      patientId: PATIENT,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(NotFoundError);
    expect(refusal).toMatchObject({ statusCode: 404 });
  });

  it("refuses when the reader fails: the failure is never read as 'exists'", async () => {
    const broken: WoundPatientReader = {
      exists: async () => {
        throw new Error("patient read failed");
      },
    };
    await expect(
      assertPatientExists(broken, { organizationId: ORG, patientId: PATIENT }),
    ).rejects.toThrow("patient read failed");
  });
});

describe("woundPatientReaderOver / the PatientReader seam", () => {
  it("is an M5-owned PHI seam with a deny-stub", () => {
    const entry = REQUIRED_SEAMS.find((s) => s.key === "PatientReader");
    expect(entry).toMatchObject({ ownerModule: 5, phi: true });
    expect(entry?.denyStub).toBeDefined();
  });

  it("asks M5's id-only existence read by organisation and id, and never the full-identity read", async () => {
    const existenceById = vi.fn(async ({ id }: { organizationId: string; id: string }) =>
      id === PATIENT ? LIVE : null,
    );
    const findById = vi.fn();
    const reader = woundPatientReaderOver({ existenceById, findById } as unknown as PatientReader);
    await expect(reader.exists({ organizationId: ORG, patientId: PATIENT })).resolves.toBe(true);
    await expect(
      reader.exists({ organizationId: ORG, patientId: "11111111-1111-4111-8111-999999999999" }),
    ).resolves.toBe(false);
    expect(existenceById).toHaveBeenCalledWith({ organizationId: ORG, id: PATIENT });
    expect(findById).not.toHaveBeenCalled();
  });

  it("refuses an erased patient (destroyed marker), like an absent one", async () => {
    const reader = woundPatientReaderOver({
      existenceById: async () => ({ merged: false, destroyed: true }),
    });
    await expect(reader.exists({ organizationId: ORG, patientId: PATIENT })).resolves.toBe(false);
  });

  it("refuses a patient merged into another: a wound filed under a retired id would be invisible to reads keyed on the survivor", async () => {
    const reader = woundPatientReaderOver({
      existenceById: async () => ({ merged: true, destroyed: false }),
    });
    await expect(reader.exists({ organizationId: ORG, patientId: PATIENT })).resolves.toBe(false);
  });

  it("passes the id as asked, in any case: Postgres compares a uuid case-insensitively, so the reader does not", async () => {
    const existenceById = vi.fn(async () => LIVE);
    const reader = woundPatientReaderOver({ existenceById });
    const LETTERED = "AB12CD34-1111-4111-8111-ABCDEFABCDEF";
    await expect(reader.exists({ organizationId: ORG, patientId: LETTERED })).resolves.toBe(true);
    expect(existenceById).toHaveBeenCalledWith({ organizationId: ORG, id: LETTERED });
  });

  it("does not read a reader error as 'exists'", async () => {
    const reader = woundPatientReaderOver({
      existenceById: async () => {
        throw new Error("patient read failed");
      },
    });
    await expect(reader.exists({ organizationId: ORG, patientId: PATIENT })).rejects.toThrow(
      "patient read failed",
    );
  });

  it("fails closed until M5 registers it: the deny-stub throws, so no wound is registered", async () => {
    validateSeams();
    expect(() =>
      getSeam("PatientReader").existenceById({ organizationId: ORG, id: PATIENT }),
    ).toThrow(NotImplementedError);
    await expect(
      seamWoundPatientReader.exists({ organizationId: ORG, patientId: PATIENT }),
    ).rejects.toThrow(NotImplementedError);
  });

  it("is resolved per call, so the reader M5 registers is the one consulted", async () => {
    const existenceById = vi.fn(async () => null);
    registerSeam("PatientReader", { existenceById } as unknown as PatientReader);
    await expect(
      seamWoundPatientReader.exists({ organizationId: ORG, patientId: PATIENT }),
    ).resolves.toBe(false);
    expect(existenceById).toHaveBeenCalledTimes(1);
  });
});

describe("createWound asks before it writes", () => {
  it("the in-memory service refuses an unknown patient with a 404 and stores no wound", async () => {
    const backend = createInMemoryWoundService({ patients: readerOf([]) });
    await expect(backend.service.createWound(ACTOR, PATIENT, WOUND)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(backend.wounds()).toEqual([]);
  });

  it("the in-memory service registers the wound for a known patient (the control)", async () => {
    const backend = createInMemoryWoundService({ patients: readerOf([PATIENT]) });
    const wound = await backend.service.createWound(ACTOR, PATIENT, WOUND);
    expect(wound).toMatchObject({ patientId: PATIENT, status: "open" });
    expect(backend.wounds()).toHaveLength(1);
  });
});
