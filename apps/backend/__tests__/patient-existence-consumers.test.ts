// apps/backend/__tests__/patient-existence-consumers.test.ts — CW-AC-54 follow-up (#1205): the callers that only needed to know "is there such a
// patient?" now ask M5's id-only `PatientReader.existenceById` instead of loading the full identity, and an erased patient is no patient to them.
// No DB: the seam is faked at the registry (M36) or injected (M39); the M5 half (the real store, the eraser, RLS, the marker) is
// m5-patient-wristband.live.test.ts.
import { ConsentRouteError } from "@chartwarden/consent";
import type { DbClient } from "@chartwarden/db";
import { type PatientExistence, type PatientReader, isLivePatient } from "@chartwarden/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetSeamsForTest, getSeam, registerSeam } from "../src/bootstrap/seams/registry";
import { patientBelongsToOrganizationOver } from "../src/modules/34-saas-tenant-platform/index";
import { buildOnCallDirectoryDeps } from "../src/modules/36-messaging/index";
import { createDbConsentRouteService } from "../src/modules/39-consent/index";

const ORG = "77777777-7777-4777-8777-777777777777";
const PATIENT = "11111111-1111-4111-8111-111111111111";

const LIVE: PatientExistence = { merged: false, destroyed: false };
const ERASED: PatientExistence = { merged: false, destroyed: true };
const MERGED_AWAY: PatientExistence = { merged: true, destroyed: false };

afterEach(() => __resetSeamsForTest());

describe("isLivePatient", () => {
  it("is true for a patient that is there and not erased", () => {
    expect(isLivePatient(LIVE)).toBe(true);
  });

  it("is false for an absent patient and for another tenant's (both answer null)", () => {
    expect(isLivePatient(null)).toBe(false);
  });

  it("is false for a patient M5's eraser destroyed: the tombstone row is still there, the patient is not", () => {
    expect(isLivePatient(ERASED)).toBe(false);
  });

  it("is true for a merged-away id: the survivor is the live chart, as findById always resolved it", () => {
    expect(isLivePatient(MERGED_AWAY)).toBe(true);
  });
});

describe("M36 on-call routes: patientExists", () => {
  const existsFor = (answer: PatientExistence | null) => {
    const existenceById = vi.fn(async () => answer);
    // Only the id-only read is registered: a call to the full-identity read would not even resolve.
    registerSeam("PatientReader", { existenceById } as unknown as PatientReader);
    const deps = buildOnCallDirectoryDeps({ db: {} as DbClient });
    return { existenceById, patientExists: deps.patientExists };
  };

  it("asks M5's id-only read by organisation and id", async () => {
    const { existenceById, patientExists } = existsFor(LIVE);
    await expect(patientExists(ORG, PATIENT)).resolves.toBe(true);
    expect(existenceById).toHaveBeenCalledWith({ organizationId: ORG, id: PATIENT });
  });

  it("answers no for an absent patient and for an erased one, yes for a merged-away id", async () => {
    await expect(existsFor(null).patientExists(ORG, PATIENT)).resolves.toBe(false);
    await expect(existsFor(ERASED).patientExists(ORG, PATIENT)).resolves.toBe(false);
    await expect(existsFor(MERGED_AWAY).patientExists(ORG, PATIENT)).resolves.toBe(true);
  });

  it("fails closed when no reader is registered: the seam lookup throws, never 'exists'", async () => {
    const deps = buildOnCallDirectoryDeps({ db: {} as DbClient });
    await expect(deps.patientExists(ORG, PATIENT)).rejects.toThrow();
  });
});

describe("M34 support-session grant: patientBelongsToOrganization", () => {
  const belongsFor = (answer: PatientExistence | null) => {
    const existenceById = vi.fn(async () => answer);
    return {
      existenceById,
      belongs: patientBelongsToOrganizationOver(() => ({ existenceById })),
    };
  };

  it("asks M5's id-only read by organisation and id", async () => {
    const { existenceById, belongs } = belongsFor(LIVE);
    await expect(belongs(ORG, PATIENT)).resolves.toBe(true);
    expect(existenceById).toHaveBeenCalledWith({ organizationId: ORG, id: PATIENT });
  });

  it("refuses an absent patient and an erased one, and still accepts a merged-away id", async () => {
    await expect(belongsFor(null).belongs(ORG, PATIENT)).resolves.toBe(false);
    await expect(belongsFor(ERASED).belongs(ORG, PATIENT)).resolves.toBe(false);
    await expect(belongsFor(MERGED_AWAY).belongs(ORG, PATIENT)).resolves.toBe(true);
  });

  it("refuses when the reader fails: a failure is never read as 'belongs'", async () => {
    const belongs = patientBelongsToOrganizationOver(() => ({
      existenceById: async () => {
        throw new Error("patient read failed");
      },
    }));
    await expect(belongs(ORG, PATIENT)).rejects.toThrow("patient read failed");
  });

  it("is resolved per call, so the reader M5 registers is the one consulted", async () => {
    const existenceById = vi.fn(async () => LIVE);
    registerSeam("PatientReader", { existenceById } as unknown as PatientReader);
    const belongs = patientBelongsToOrganizationOver(() => getSeam("PatientReader"));
    await expect(belongs(ORG, PATIENT)).resolves.toBe(true);
    expect(existenceById).toHaveBeenCalledTimes(1);
  });
});

describe("M39 consent draft: the patient must be there and not erased", () => {
  const draftInput = {
    patientId: PATIENT,
    typeKey: "portal_access",
    grantorKind: "patient_self",
    captureMethod: "electronic_portal_signature",
    scopeDescriptor: { portal: true },
    createdById: "33333333-3333-4333-8333-333333333333",
  } as const;
  const serviceOver = (answer: PatientExistence | null) =>
    createDbConsentRouteService({} as DbClient, {
      patientReader: { existenceById: async () => answer },
    });
  // `createDraft` returns an Awaitable: run it inside a promise so a throw, sync or async, comes back as the value.
  const refusal = (attempt: () => unknown) =>
    Promise.resolve()
      .then(attempt)
      .then(
        () => null,
        (error: unknown) => error,
      );

  it("refuses an absent patient and an erased one with the same not_found, before any write", async () => {
    for (const answer of [null, ERASED]) {
      const failure = await refusal(() => serviceOver(answer).createDraft(ORG, draftInput));
      expect(failure).toBeInstanceOf(ConsentRouteError);
      expect(failure).toMatchObject({ code: "not_found" });
      expect((failure as Error).message).toBe("patient not found");
    }
  });

  it("does not refuse a live patient or a merged-away id (the draft goes on to its own database write, which this fake db cannot take)", async () => {
    for (const answer of [LIVE, MERGED_AWAY]) {
      const failure = await refusal(() => serviceOver(answer).createDraft(ORG, draftInput));
      expect(failure).not.toBeNull(); // the empty db cannot write
      expect((failure as Error).message).not.toBe("patient not found");
    }
  });
});
