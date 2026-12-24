import { describe, expect, it, vi } from "vitest";
import { buildDrizzleM23ReadService } from "../routes/read-service-drizzle";
import { makeFakeDb } from "./_billing-repo-fakes";

const actor = {
  organizationId: "org-1",
  userId: "user-1",
  roles: [],
  providerEntityIds: ["provider-1"],
};

describe("M23 assembly patient selector owner readers", () => {
  it("lists only active-admission patients with active primary Medicare FFS coverage", async () => {
    const admissionPageOne = Array.from({ length: 100 }, (_, index) => ({
      admissionId: `admission-${String(index).padStart(3, "0")}`,
      patientId: index === 0 ? "patient-1" : `other-${index}`,
    }));
    const directory = {
      listActiveAdmissionPatientPage: vi
        .fn()
        .mockResolvedValueOnce({ entries: admissionPageOne, nextCursor: "admission-099" })
        .mockResolvedValueOnce({
          entries: [{ admissionId: "admission-100", patientId: "patient-2" }],
          nextCursor: null,
        }),
      activeMedicareFfsPatientsForOrg: vi
        .fn()
        .mockResolvedValueOnce([
          { patientId: "patient-1", firstName: "Fable", lastName: "Willow", mrn: "JH-1001" },
        ])
        .mockResolvedValueOnce([
          { patientId: "patient-2", firstName: "Ada", lastName: "Able", mrn: "JH-1002" },
        ]),
      coveragesForPatient: vi.fn(async () => []),
    };
    const service = buildDrizzleM23ReadService(makeFakeDb() as never, {
      now: () => new Date("2026-10-29T12:00:00.000Z"),
      assemblyDirectory: directory as never,
    });

    const patients = await service.listAssemblyPatients(
      actor as never,
      "provider-1",
      undefined,
      25,
    );

    expect(directory.listActiveAdmissionPatientPage).toHaveBeenNthCalledWith(
      1,
      { orgId: "org-1", providerEntityId: "provider-1" },
      { afterAdmissionId: undefined, limit: 100 },
    );
    expect(directory.listActiveAdmissionPatientPage).toHaveBeenNthCalledWith(
      2,
      { orgId: "org-1", providerEntityId: "provider-1" },
      { afterAdmissionId: "admission-099", limit: 100 },
    );
    expect(directory.activeMedicareFfsPatientsForOrg).toHaveBeenNthCalledWith(1, {
      organizationId: "org-1",
      patientIds: ["patient-1", ...Array.from({ length: 99 }, (_, index) => `other-${index + 1}`)],
      asOf: "2026-10-29",
    });
    expect(directory.activeMedicareFfsPatientsForOrg).toHaveBeenNthCalledWith(2, {
      organizationId: "org-1",
      patientIds: ["patient-2"],
      asOf: "2026-10-29",
    });
    expect(patients).toEqual([
      { patientId: "patient-2", firstName: "Ada", lastName: "Able", mrn: "JH-1002" },
      { patientId: "patient-1", firstName: "Fable", lastName: "Willow", mrn: "JH-1001" },
    ]);
  });

  it("returns payers only for a patient with an active admission at the requested provider", async () => {
    const directory = {
      listActiveAdmissionPatientPage: vi.fn(async (scope: { providerEntityId?: string }) =>
        scope.providerEntityId === "provider-1"
          ? {
              entries: [{ admissionId: "admission-1", patientId: "patient-1" }],
              nextCursor: null,
            }
          : { entries: [], nextCursor: null },
      ),
      activeMedicareFfsPatientsForOrg: vi.fn(async () => [
        { patientId: "patient-1", firstName: "Fable", lastName: "Willow", mrn: "JH-1001" },
      ]),
      coveragesForPatient: vi.fn(async () => [
        {
          id: "coverage-1",
          patientId: "patient-1",
          payerId: "payer-1",
          rank: 1,
          coverageKind: "medicare_ffs",
          subscriberId: "must-not-be-projected",
          groupNumber: null,
          current: true,
          effectiveFrom: "2026-01-01",
          effectiveTo: null,
        },
      ]),
    };
    const service = buildDrizzleM23ReadService(makeFakeDb() as never, {
      assemblyDirectory: directory as never,
    });

    const coverages = await service.listAssemblyPatientPayers(
      actor as never,
      "provider-1",
      "patient-1",
    );
    const wrongProvider = await service.listAssemblyPatientPayers(
      actor as never,
      "provider-2",
      "patient-1",
    );

    expect(coverages).toEqual([
      {
        id: "coverage-1",
        coverageKind: "medicare_ffs",
        rank: 1,
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
      },
    ]);
    expect(wrongProvider).toEqual([]);
    expect(directory.listActiveAdmissionPatientPage).toHaveBeenNthCalledWith(
      2,
      { orgId: "org-1", providerEntityId: "provider-2" },
      { patientId: "patient-1", limit: 1 },
    );
    expect(directory.coveragesForPatient).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the owner readers are not composed", async () => {
    const service = buildDrizzleM23ReadService(makeFakeDb() as never);
    await expect(
      service.listAssemblyPatients(actor as never, "provider-1", undefined, 25),
    ).rejects.toMatchObject({ code: "M23_ASSEMBLY_DIRECTORY_UNAVAILABLE", statusCode: 503 });
  });
});
