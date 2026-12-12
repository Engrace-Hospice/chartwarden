// apps/backend/__tests__/supplies-row-scope.test.ts — M21 state changes act only on rows the actor may act on.
// A supply request / comfort-kit dispatch belongs to a serving Location and to the member who raised it. The
// actor-facing state changes (cancel, confirm received, return, caregiver signature, deploy at patient) are
// open to: a holder of an org-wide role, an actor assigned to the row's Location, and the member who raised
// the request / dispatched the kit. Everyone else is refused and nothing is written or published.
// A new request is anchored to ONE admission, and its patient must be that admission's patient.
// Driven over a scripted fake transaction (the M25 write-scope.test.ts pattern): the fake serves one row
// whatever the predicate, so the rule has to be decided from the loaded row.
import { ForbiddenError } from "@chartwarden/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SupplyStateError } from "../src/modules/21-supplies/lifecycle/index";
import type { M21ReadService } from "../src/modules/21-supplies/routes/read-service";
import type { M21WriteService } from "../src/modules/21-supplies/routes/write-service";
import { buildDrizzleM21WriteService } from "../src/modules/21-supplies/routes/write-service-drizzle";

const ORG = "00000000-0000-4000-8000-000000000001";
const LOC_A = "00000000-0000-4000-8000-0000000000a1";
const LOC_B = "00000000-0000-4000-8000-0000000000b2";
const REQUESTER = "00000000-0000-4000-8000-0000000000c1";
const OTHER_MEMBER = "00000000-0000-4000-8000-0000000000c2";
const PATIENT = "00000000-0000-4000-8000-0000000000d1";
const OTHER_PATIENT = "00000000-0000-4000-8000-0000000000d2";
const ADMISSION = "00000000-0000-4000-8000-0000000000e1";
const ID = "00000000-0000-4000-8000-0000000000f1";
const AT = "2030-01-01T00:00:00.000Z";

const mocks = vi.hoisted(() => ({
  admission: { patientId: "", providerEntityId: "", locationId: "" as string | null },
}));

let row: Record<string, unknown>;
let writes: string[];
let published: string[];

function chain(resolve: () => unknown[], onWrite?: () => void) {
  const node: Record<string, unknown> = {};
  for (const m of [
    "from",
    "where",
    "limit",
    "for",
    "returning",
    "orderBy",
    "leftJoin",
    "innerJoin",
  ]) {
    node[m] = () => node;
  }
  node.set = () => {
    onWrite?.();
    return node;
  };
  node.values = () => {
    onWrite?.();
    return node;
  };
  // biome-ignore lint/suspicious/noThenProperty: a drizzle query chain is awaitable; the stub mirrors that
  node.then = (ok: (v: unknown[]) => unknown, bad: (e: unknown) => unknown) =>
    Promise.resolve().then(resolve).then(ok, bad);
  return node;
}

const fakeTx = {
  select: () => chain(() => [row]),
  insert: () =>
    chain(
      () => [{ id: ID }],
      () => writes.push("insert"),
    ),
  update: () =>
    chain(
      () => [{ id: ID }],
      () => writes.push("update"),
    ),
  execute: async () => ({ rows: [] }),
};

vi.mock("@chartwarden/tenancy", () => ({
  withOrgContext: (_db: unknown, _ctx: unknown, fn: (tx: unknown) => unknown) => fn(fakeTx),
  getRequestContext: () => undefined,
}));

vi.mock("../src/modules/21-supplies/seams/index", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAdmissionStatusReader: () => ({
    getAdmissionSummary: async () => ({
      patientId: mocks.admission.patientId,
      providerEntityId: mocks.admission.providerEntityId,
    }),
    getAdmissionSiting: async () => ({ locationId: mocks.admission.locationId }),
  }),
}));

const service = (): M21WriteService =>
  buildDrizzleM21WriteService({} as never, {} as M21ReadService, {
    outbox: {
      async publish(_tx: unknown, e: { eventName: string }) {
        published.push(e.eventName);
      },
    } as never,
  });

const actorWith = (over: { roles?: string[]; locationIds?: string[]; membershipId?: string }) => ({
  organizationId: ORG,
  userId: "u1",
  membershipId: over.membershipId ?? OTHER_MEMBER,
  roles: over.roles ?? ["registered_nurse"],
  locationIds: over.locationIds ?? [],
  sessionClass: "staff",
  actorKind: "user",
  stepUpRecent: true,
});

const OPERATIONS: ReadonlyArray<{
  name: string;
  run: (svc: M21WriteService, actor: ReturnType<typeof actorWith>) => Promise<unknown>;
}> = [
  {
    name: "cancelSupplyRequest",
    run: (svc, actor) =>
      svc.cancelSupplyRequest(actor, ID, { reason: "no longer needed" } as never),
  },
  {
    name: "confirmReceived",
    run: (svc, actor) =>
      svc.confirmReceived(actor, ID, { actor: "caregiver", confirmedAt: AT } as never),
  },
  {
    name: "returnSupplyRequest",
    run: (svc, actor) => svc.returnSupplyRequest(actor, ID, {} as never),
  },
  {
    name: "captureCaregiverSignature",
    run: (svc, actor) =>
      svc.captureCaregiverSignature(actor, ID, { captureMethod: "declined" } as never),
  },
  {
    name: "markDeployedAtPatient",
    run: (svc, actor) => svc.markDeployedAtPatient(actor, ID, { deployedAt: AT } as never),
  },
];

beforeEach(() => {
  writes = [];
  published = [];
  row = {
    id: ID,
    organizationId: ORG,
    locationId: LOC_A,
    patientId: PATIENT,
    admissionId: ADMISSION,
    requestedByMembershipId: REQUESTER,
    dispatchedByMembershipId: REQUESTER,
    supplyRequestId: ID,
    status: "requested",
    dispatchStatus: "dispatched",
    kind: "supply",
    data: {},
    updatedAt: new Date(AT),
    deliveredAt: null,
  };
  mocks.admission = { patientId: PATIENT, providerEntityId: ORG, locationId: LOC_A };
});

describe.each(OPERATIONS)("$name acts only on a row the actor may act on", ({ run }) => {
  it("refuses an actor assigned to a different Location who did not raise the row", async () => {
    await expect(run(service(), actorWith({ locationIds: [LOC_B] }))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(writes).toEqual([]);
    expect(published).toEqual([]);
  });

  it("refuses an actor with no Location assignment who did not raise the row", async () => {
    await expect(run(service(), actorWith({ locationIds: [] }))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(writes).toEqual([]);
    expect(published).toEqual([]);
  });

  it.each([
    ["an actor assigned to the row's Location", { locationIds: [LOC_A] }],
    [
      "the member who raised the row, from another Location",
      { membershipId: REQUESTER, locationIds: [LOC_B] },
    ],
    ["a holder of an org-wide role", { roles: ["director_of_nursing"], locationIds: [] }],
  ])("does not refuse %s on scope", async (_label, over) => {
    const outcome = await run(service(), actorWith(over)).then(
      () => null,
      (error: unknown) => error,
    );
    expect(outcome).not.toBeInstanceOf(ForbiddenError);
  });
});

describe("createSupplyRequest binds the patient to the admission", () => {
  const input = (patientId: string) =>
    ({
      patientId,
      admissionId: ADMISSION,
      locationId: LOC_A,
      deliveryAddress: { line1: "1 Test Way", city: "Testville", state: "ZZ", postalCode: "00000" },
      kindPayload: { kind: "supply", items: [] },
    }) as never;

  it("refuses a patient that is not the admission's patient and writes nothing", async () => {
    const outcome = await service()
      .createSupplyRequest(actorWith({ locationIds: [LOC_A] }) as never, input(OTHER_PATIENT))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(outcome).toBeInstanceOf(SupplyStateError);
    expect((outcome as SupplyStateError).code).toBe("M21_PATIENT_ADMISSION_MISMATCH");
    expect(writes).toEqual([]);
    expect(published).toEqual([]);
  });

  it.each([
    ["the admission's own patient", PATIENT],
    ["the admission's own patient written in upper case", PATIENT.toUpperCase()],
  ])("does not raise the mismatch for %s", async (_label, patientId) => {
    const outcome = await service()
      .createSupplyRequest(actorWith({ locationIds: [LOC_A] }) as never, input(patientId))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((outcome as { code?: string } | null)?.code).not.toBe("M21_PATIENT_ADMISSION_MISMATCH");
  });
});
