// M25 write paths apply the actor's provider-entity scope, like the reads and `createAppeal` do. Two provider
// entities in one tenant: an actor scoped to entity A is refused (as a missing row) on every denial / appeal /
// advice write aimed at an entity B row, and nothing is written or published. Driven over a scripted fake
// transaction (the appeal-payer-guard.test.ts pattern); the fake serves one row whatever the predicate, so
// the scope has to be decided from the loaded row.
import { NotFoundError } from "@chartwarden/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { M25WriteActor } from "../actor";
import type { M25WriteService, WriteOutboxPort } from "../write-service";
import { buildDrizzleM25WriteService } from "../write-service-drizzle";

const ORG = "00000000-0000-4000-8000-000000000001";
const PE_A = "00000000-0000-4000-8000-0000000000a1";
const PE_B = "00000000-0000-4000-8000-0000000000b2";
const ID = "00000000-0000-4000-8000-0000000000c3";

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
      () => [{ id: ID, version: 2 }],
      () => writes.push("insert"),
    ),
  update: () =>
    chain(
      () => [{ id: ID, version: 2 }],
      () => writes.push("update"),
    ),
};

vi.mock("@chartwarden/tenancy", () => ({
  withOrgContext: (_db: unknown, _ctx: unknown, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));

const outbox: WriteOutboxPort = {
  async publish(_tx, e) {
    published.push(e.eventName);
  },
};

const actorWith = (scope: readonly string[] | undefined): M25WriteActor => ({
  organizationId: ORG,
  userId: "u1",
  roles: ["billing_specialist"],
  membershipId: "00000000-0000-4000-8000-000000000099",
  stepUpRecent: true,
  providerEntityScope: scope,
});

const service = (): M25WriteService => buildDrizzleM25WriteService({} as never, outbox);

const reason = { reason: "x".repeat(40) };
const submit = { appealNarrative: "narrative", attachedDocumentIds: [] };
const decide = {
  outcome: "favorable" as const,
  decidedAt: "2026-01-02T00:00:00.000Z",
  reason: "r",
};

interface WriteCase {
  readonly name: string;
  readonly facts: Record<string, unknown>;
  readonly run: (svc: M25WriteService, actor: M25WriteActor) => Promise<unknown>;
}

const denialFacts = (state: string) => ({ state, claimId: "claim-1" });
const appealFacts = (state: string) => ({
  state,
  tier: "redetermination",
  denialCaseId: ID,
  claimId: "claim-1",
  tierDeadlineAt: new Date("2020-01-01T00:00:00.000Z"),
});

const WRITES: readonly WriteCase[] = [
  {
    name: "replayAdvice",
    facts: { status: "failed" },
    run: (s, a) => s.replayAdvice(a, ID),
  },
  {
    name: "assignDenial",
    facts: denialFacts("open"),
    run: (s, a) => s.assignDenial(a, ID, { assigneeMembershipId: a.membershipId }, 1),
  },
  { name: "startDenial", facts: denialFacts("open"), run: (s, a) => s.startDenial(a, ID, 1) },
  {
    name: "escalateDenial",
    facts: denialFacts("open"),
    run: (s, a) => s.escalateDenial(a, ID, reason, 1),
  },
  {
    name: "resolveDenial",
    facts: denialFacts("in_progress"),
    run: (s, a) => s.resolveDenial(a, ID, reason, 1),
  },
  { name: "closeDenial", facts: denialFacts("resolved"), run: (s, a) => s.closeDenial(a, ID, 1) },
  {
    name: "closeWriteOffDenial",
    facts: denialFacts("resolved"),
    run: (s, a) => s.closeWriteOffDenial(a, ID, reason, 1),
  },
  {
    name: "reopenDenial",
    facts: denialFacts("closed"),
    run: (s, a) => s.reopenDenial(a, ID, reason, 1),
  },
  {
    name: "attachAppealDocument",
    facts: appealFacts("draft"),
    run: (s, a) => s.attachAppealDocument(a, ID, ID, 1),
  },
  {
    name: "submitAppeal",
    facts: appealFacts("draft"),
    run: (s, a) => s.submitAppeal(a, ID, submit, 1),
  },
  {
    name: "submitAppealLateGoodCause",
    facts: appealFacts("draft"),
    run: (s, a) =>
      s.submitAppealLateGoodCause(a, ID, { ...submit, goodCauseJustification: "j" }, 1),
  },
  { name: "ackAppeal", facts: appealFacts("submitted"), run: (s, a) => s.ackAppeal(a, ID, 1) },
  {
    name: "decideAppeal",
    facts: appealFacts("under_review"),
    run: (s, a) => s.decideAppeal(a, ID, decide, 1),
  },
  {
    name: "withdrawAppeal",
    facts: appealFacts("draft"),
    run: (s, a) => s.withdrawAppeal(a, ID, reason, 1),
  },
  { name: "closeAppeal", facts: appealFacts("decided"), run: (s, a) => s.closeAppeal(a, ID, 1) },
];

const fail = (): never => {
  throw new Error("expected the call to be refused");
};

beforeEach(() => {
  writes = [];
  published = [];
});

describe("M25 writes apply the provider-entity scope", () => {
  describe.each(WRITES)("$name", ({ facts, run }) => {
    const aim = (providerEntityId: string) => {
      row = { version: 1, providerEntityId, ...facts };
    };

    it("treats a row of another provider entity as absent and writes nothing", async () => {
      aim(PE_B);
      const err = await run(service(), actorWith([PE_A])).then(fail, (e: unknown) => e);
      expect(err).toBeInstanceOf(NotFoundError);
      expect(writes).toEqual([]);
      expect(published).toEqual([]);
    });

    it("treats every row as absent for an actor whose scope is empty", async () => {
      aim(PE_A);
      const err = await run(service(), actorWith([])).then(fail, (e: unknown) => e);
      expect(err).toBeInstanceOf(NotFoundError);
      expect(writes).toEqual([]);
    });

    it("does not refuse a row inside the scope as absent", async () => {
      aim(PE_A);
      const err = await run(service(), actorWith([PE_A])).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).not.toBeInstanceOf(NotFoundError);
    });

    it("does not refuse an unrestricted actor as absent", async () => {
      aim(PE_B);
      const err = await run(service(), actorWith(undefined)).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).not.toBeInstanceOf(NotFoundError);
    });
  });

  it("reports an out-of-scope denial with no claim as absent, not as a state conflict", async () => {
    row = { state: "open", version: 1, providerEntityId: PE_B, claimId: null };
    const err = await service()
      .createAppeal(actorWith([PE_A]), ID, {})
      .then(fail, (e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(writes).toEqual([]);
  });

  it("completes a start inside the scope and records the write", async () => {
    row = { state: "open", version: 1, providerEntityId: PE_A, claimId: "claim-1" };
    const result = await service().startDenial(actorWith([PE_A]), ID, 1);
    expect(result).toEqual({ id: ID, version: 2 });
    expect(writes).toEqual(["update"]);
  });
});
