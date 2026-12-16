/**
 * M36 global search - reuse of the candidates a round fetched beyond its channel cut (query-service.ts `nextWindow`).
 *
 * The SQL steps, the database and the tenancy wrapper are replaced by an in-memory world that implements the same contract as the
 * statement (visible rows, millisecond keyset order, one extra row for the cap) and the re-select; the service itself, the term
 * and tag derivation and the page logic are the real ones. Two things are proven here:
 *   1. OLD vs NEW differential (`carryUnusedCandidates: false` is the behaviour before the reuse): over seeded random corpora the
 *      results, order, nextCursor, scanned, scanCapped and refine are identical byte for byte, and the reuse saves statements.
 *   2. Fail closed: a carried candidate is only ever a candidate. Every decision is taken at the later round (authority asked
 *      again, re-select at that time), and anything that changed in between drops the hit.
 * The same properties against the real statement and Postgres are in the live global-search suite.
 */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AuthorityCandidate,
  ChannelAuthority,
  GlobalSearchInput,
  GlobalSearchResult,
} from "../src/modules/36-messaging/global-search/query-service";
import { createGlobalSearchService } from "../src/modules/36-messaging/global-search/query-service";
import { createLegacyTestSearchKeyProvider } from "../src/modules/36-messaging/global-search/search-key-provider";

interface Msg {
  id: string;
  channelId: string;
  ms: number;
  indexed: boolean;
  deleted: boolean;
  /** A redaction row exists (the re-select drops it). */
  redacted: boolean;
  hasWord: boolean;
}
interface Chan {
  id: string;
  kind: string;
  subjectId: string | null;
  archived: boolean;
  source: string | null;
  member: boolean;
}
interface World {
  chans: Map<string, Chan>;
  msgs: Msg[];
  denied: Set<string>;
  /** The injected redaction marker predicate (`isRedactedOrPending`). */
  marked: Set<string>;
}

const h = vi.hoisted(() => ({ world: undefined as unknown, statements: 0 }));
const world = (): World => h.world as World;

vi.mock("@chartwarden/tenancy", () => ({
  withOrgContext: async (_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [] }) }),
}));
vi.mock("@chartwarden/audit", () => ({ auditPhiRead: async () => undefined }));
vi.mock("../src/modules/36-messaging/message-search-service-db", () => ({
  searchTimeoutToError: (error: unknown) => error,
}));
vi.mock("../src/modules/36-messaging/messaging-message-hydration", () => ({
  hydrateMessages: async (
    _tx: unknown,
    _ctx: unknown,
    rows: ReadonlyArray<{ id: string; channelId: string }>,
  ) => rows.map((row) => ({ messageId: row.id, channelId: row.channelId })),
}));
vi.mock("../src/modules/36-messaging/messaging-route-service-db", () => ({
  effectivelyVisibleChannels: async () => [],
  isActiveMessagingUser: async () => true,
}));
vi.mock("../src/modules/36-messaging/global-search/query-sql", () => {
  const visible = (w: World, channelId: string) => {
    const chan = w.chans.get(channelId);
    return !!chan && (chan.member || chan.kind === "announcement");
  };
  const candidateOf = (w: World, m: Msg) => {
    const chan = w.chans.get(m.channelId) as Chan;
    return {
      id: m.id,
      channelId: m.channelId,
      status: "sent",
      createdAtIso: new Date(m.ms).toISOString(),
      kind: chan.kind,
      subjectId: chan.subjectId,
      isArchived: chan.archived,
      memberSource: chan.member ? chan.source : null,
    };
  };
  return {
    selectQueryChannels: async () =>
      [...world().chans.values()]
        .filter((c) => c.member || c.kind === "announcement")
        .map((c) => c.id),
    // The statement contract: visible, indexed, not deleted; (ms DESC, id DESC); strictly after the keyset position; cap + 1.
    selectCandidates: async (
      _tx: unknown,
      _org: string,
      _user: string,
      _queries: unknown,
      after: { createdAtIso: string; id: string } | null,
    ) => {
      h.statements += 1;
      const w = world();
      const afterMs = after ? Date.parse(after.createdAtIso) : 0;
      return w.msgs
        .filter((m) => m.indexed && !m.deleted && visible(w, m.channelId))
        .sort((a, b) => b.ms - a.ms || (a.id < b.id ? 1 : -1))
        .filter((m) => !after || m.ms < afterMs || (m.ms === afterMs && m.id < after.id))
        .slice(0, 501)
        .map((m) => candidateOf(w, m));
    },
    reselectSurvivors: async (
      _tx: unknown,
      _org: string,
      _user: string,
      ids: readonly string[],
    ) => {
      const w = world();
      const out = new Map<string, unknown>();
      for (const m of w.msgs) {
        if (!ids.includes(m.id) || m.deleted || m.redacted || !visible(w, m.channelId)) continue;
        const chan = w.chans.get(m.channelId) as Chan;
        out.set(m.id, {
          id: m.id,
          channelId: m.channelId,
          kind: chan.kind,
          subjectId: chan.subjectId,
          isArchived: chan.archived,
          memberSource: chan.member ? chan.source : null,
          bodySha256: `sha-${m.id}`,
        });
      }
      return out;
    },
  };
});

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-0000000000bb";
const BASE_MS = Date.UTC(2026, 8, 1);
const cid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const mid = (i: number) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const subj = (i: number) => `00000000-0000-4000-a000-${String(i).padStart(12, "0")}`;

const keys = createLegacyTestSearchKeyProvider(randomBytes(32));
const serve = { versions: [{ keyVersion: "legacy", tagBits: 12, headBuckets: new Set<string>() }] };
const audit = {
  organizationId: ORG,
  userId: USER,
  correlationId: "c",
  requestId: "r",
  sourceIp: "127.0.0.1",
  userAgent: "t",
};

interface Probe {
  /** Channel ids per authority call, in order. */
  authorityCalls: string[][];
  /** The exact candidate objects the authority was handed. */
  authorityInputs: AuthorityCandidate[][];
  /** Ids of the bodies the service opened. */
  opened: string[];
  /** Runs inside the authority call, with its 1-based number: the window between the statement and the re-select. */
  onAuthority?: (call: number) => void;
  throwOnCall?: number;
  /** Replaces the verdict (default: visible and not denied). */
  verdict?: (cands: readonly AuthorityCandidate[]) => readonly AuthorityCandidate[];
}
const newProbe = (): Probe => ({ authorityCalls: [], authorityInputs: [], opened: [] });

interface Variant {
  carry: boolean;
  limits?: {
    decryptBudget: number;
    decryptTimeoutMs: number;
    maxChannels: number;
    maxTotalChannels: number;
  };
}
function service(probe: Probe, variant: Variant) {
  const authority: ChannelAuthority = async (_org, _user, cands) => {
    probe.authorityCalls.push(cands.map((c) => c.channelId));
    probe.authorityInputs.push(cands.map((c) => ({ ...c })));
    const call = probe.authorityCalls.length;
    probe.onAuthority?.(call);
    if (probe.throwOnCall === call) throw new Error("authority down");
    if (probe.verdict) return probe.verdict(cands);
    const w = world();
    return cands.filter((c) => {
      const chan = w.chans.get(c.channelId);
      return !!chan && !w.denied.has(c.channelId) && (chan.member || chan.kind === "announcement");
    });
  };
  return createGlobalSearchService({
    db: {} as never,
    bodies: {
      read: async (_org: string, row: { id: string }) => {
        probe.opened.push(row.id);
        const msg = world().msgs.find((m) => m.id === row.id) as Msg;
        return {
          text: msg.hasWord ? "the zebra note" : "an unrelated note",
          sha256: `sha-${row.id}`,
        };
      },
    } as never,
    keys,
    exclusions: { currentReadOnly: async () => ({ has: () => false }) } as never,
    part2Gate: {} as never,
    cipher: {} as never,
    authority,
    isRedactedOrPending: (row) => world().marked.has(row.id),
    carryUnusedCandidates: variant.carry,
    ...(variant.limits ? { limits: variant.limits } : {}),
  });
}

async function chain(
  svc: ReturnType<typeof createGlobalSearchService>,
  limit: number,
  maxPages = 8,
): Promise<GlobalSearchResult[]> {
  const pages: GlobalSearchResult[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i += 1) {
    const input: GlobalSearchInput = {
      organizationId: ORG,
      userId: USER,
      query: "zebra",
      cursor,
      limit,
      serve,
      audit,
    };
    const page = await svc.search(input);
    pages.push(page);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return pages;
}

// ── corpora ─────────────────────────────────────────────────────────────────────────────────────────

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random corpus: many channels of mixed kind, some hidden/archived/redacted/deleted, a few real matches. */
function randomWorld(seed: number): World {
  const rand = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const chans = new Map<string, Chan>();
  const msgs: Msg[] = [];
  const denied = new Set<string>();
  const channelCount = [30, 50, 51, 52, 60, 100, 101, 120][int(0, 7)] as number;
  const hitDensity = [0.02, 0.1, 0.4][int(0, 2)] as number;
  let m = 0;
  for (let i = 1; i <= channelCount; i += 1) {
    const roll = rand();
    const kind =
      roll < 0.6 ? "care_team" : roll < 0.8 ? "location" : roll < 0.9 ? "dm" : "announcement";
    const chan: Chan = {
      id: cid(i),
      kind,
      subjectId: kind === "care_team" ? subj(i) : null,
      archived: rand() < 0.1,
      source: rand() < 0.5 ? "manual" : "auto",
      member: kind !== "announcement" || rand() < 0.5,
    };
    chans.set(chan.id, chan);
    if (kind === "care_team" && rand() < 0.7) denied.add(chan.id);
    const count = int(1, 9);
    for (let j = 0; j < count; j += 1) {
      m += 1;
      msgs.push({
        id: mid(m),
        channelId: chan.id,
        // Ties on the millisecond happen on purpose: the id breaks them.
        ms: BASE_MS - int(0, 4000) * 1000 - (rand() < 0.2 ? 0 : int(0, 999)),
        indexed: true,
        deleted: rand() < 0.05,
        redacted: rand() < 0.05,
        hasWord: rand() < hitDensity,
      });
    }
  }
  return {
    chans,
    msgs,
    denied,
    marked: new Set(msgs.filter(() => rand() < 0.03).map((x) => x.id)),
  };
}

/** 120 care-team channels x 4 messages, newest channel first: round 1 cuts at channel 51, round 2 inside the tail at channel 101. */
function fixedWorld(): World {
  const chans = new Map<string, Chan>();
  const msgs: Msg[] = [];
  let m = 0;
  for (let i = 1; i <= 120; i += 1) {
    chans.set(cid(i), {
      id: cid(i),
      kind: "care_team",
      subjectId: subj(i),
      archived: false,
      source: "manual",
      member: true,
    });
    for (let j = 0; j < 4; j += 1) {
      m += 1;
      msgs.push({
        id: mid(m),
        channelId: cid(i),
        ms: BASE_MS - (i * 10 + j) * 1000,
        indexed: true,
        deleted: false,
        redacted: false,
        hasWord: false,
      });
    }
  }
  // Every channel is hidden (consent denied) until a test plants a match in it: like production, most candidates are hidden.
  return { chans, msgs, denied: new Set(chans.keys()), marked: new Set() };
}
/** The message of channel `i`, copy `j` (0..3) in the fixed world. */
const fixedMsg = (i: number, j = 0) => mid((i - 1) * 4 + j + 1);
/** Make message (i, j) a real match and its channel visible. */
function plant(w: World, i: number, j = 0) {
  (w.msgs.find((x) => x.id === fixedMsg(i, j)) as Msg).hasWord = true;
  w.denied.delete(cid(i));
}
const idsOf = (pages: readonly GlobalSearchResult[]) =>
  pages.flatMap((p) => p.results.map((r) => r.messageId));

beforeEach(() => {
  h.statements = 0;
});

describe("OLD vs NEW differential (seeded random corpora)", () => {
  const limitsOf = (maxChannels: number, maxTotalChannels: number) => ({
    decryptBudget: 200,
    decryptTimeoutMs: 3000,
    maxChannels,
    maxTotalChannels,
  });
  const variants = [
    { name: "default allowances", limit: 20, limits: undefined },
    { name: "default allowances, small pages", limit: 3, limits: undefined },
    { name: "tight allowances", limit: 5, limits: limitsOf(7, 25) },
    { name: "one channel per call", limit: 50, limits: limitsOf(1, 100) },
  ];

  for (const variant of variants) {
    it(`${variant.name}: identical pages for 80 seeds, and fewer statements`, async () => {
      const limits = variant.limits ? { limits: variant.limits } : {};
      let reusedSeeds = 0;
      let multiRoundSeeds = 0;
      let oldStatements = 0;
      let newStatements = 0;
      for (let seed = 1; seed <= 80; seed += 1) {
        h.world = randomWorld(seed);
        h.statements = 0;
        const before = await chain(service(newProbe(), { carry: false, ...limits }), variant.limit);
        const statementsOld = h.statements;
        h.world = randomWorld(seed);
        h.statements = 0;
        const after = await chain(service(newProbe(), { carry: true, ...limits }), variant.limit);
        const statementsNew = h.statements;
        expect(JSON.stringify(after), `seed ${seed}`).toBe(JSON.stringify(before));
        expect(statementsNew, `seed ${seed}`).toBeLessThanOrEqual(statementsOld);
        if (statementsNew < statementsOld) reusedSeeds += 1;
        if (statementsOld > before.length) multiRoundSeeds += 1;
        oldStatements += statementsOld;
        newStatements += statementsNew;
      }
      // The corpora exercise both branches: a cut inside the tail (statement saved) and a tail used up (statement still run).
      expect(reusedSeeds).toBeGreaterThan(0);
      expect(multiRoundSeeds).toBeGreaterThan(0);
      expect(newStatements).toBeLessThan(oldStatements);
    }, 120_000);
  }

  it("a request over the reused tail returns the same cursor chain as the statement-only request", async () => {
    const run = async (carry: boolean) => {
      h.world = fixedWorld();
      plant(world(), 60);
      plant(world(), 90);
      plant(world(), 118);
      return chain(service(newProbe(), { carry }), 1);
    };
    const before = await run(false);
    const after = await run(true);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(idsOf(after)).toEqual([fixedMsg(60), fixedMsg(90), fixedMsg(118)]);
  });
});

describe("statement count", () => {
  it("a two-round request whose cut is inside the carried tail issues ONE candidate statement (old: two)", async () => {
    h.world = fixedWorld();
    plant(world(), 60);
    h.statements = 0;
    const oldPages = await chain(service(newProbe(), { carry: false }), 20);
    expect(h.statements).toBe(2);
    h.statements = 0;
    const newPages = await chain(service(newProbe(), { carry: true }), 20);
    expect(h.statements).toBe(1);
    expect(JSON.stringify(newPages)).toBe(JSON.stringify(oldPages));
    expect(idsOf(newPages)).toEqual([fixedMsg(60)]);
  });

  it("when the tail is used up before the cut, the statement runs as before", async () => {
    // Channels 61-120 are not indexed: round 1 decides 50, the tail holds channels 51-60 only, so round 2's cut is not inside it.
    const run = async (carry: boolean) => {
      h.world = fixedWorld();
      for (const m of world().msgs) if (m.channelId > cid(60)) m.indexed = false;
      plant(world(), 55);
      h.statements = 0;
      const pages = await chain(service(newProbe(), { carry }), 20);
      return { pages, statements: h.statements };
    };
    const before = await run(false);
    const after = await run(true);
    expect(idsOf(after.pages)).toEqual([fixedMsg(55)]);
    expect(JSON.stringify(after.pages)).toBe(JSON.stringify(before.pages));
    expect(after.statements).toBe(before.statements);
  });
});

describe("a carried candidate is never a decision", () => {
  it("the authority is asked about each channel once, at the round that reaches it, never at the round that fetched it", async () => {
    h.world = fixedWorld();
    const probe = newProbe();
    await chain(service(probe, { carry: true }), 20);
    expect(probe.authorityCalls).toHaveLength(2);
    expect(probe.authorityCalls[0]).toEqual(Array.from({ length: 50 }, (_, i) => cid(i + 1)));
    expect(probe.authorityCalls[1]).toEqual(Array.from({ length: 50 }, (_, i) => cid(i + 51)));
    const asked = probe.authorityCalls.flat();
    expect(new Set(asked).size).toBe(asked.length);
  });

  it("a channel the authority denies at the later round stays hidden although the earlier statement returned it", async () => {
    h.world = fixedWorld();
    plant(world(), 60);
    const probe = newProbe();
    probe.verdict = (cands) => cands.filter((c) => c.channelId !== cid(60));
    const pages = await chain(service(probe, { carry: true }), 20);
    expect(idsOf(pages)).toEqual([]);
    expect(probe.opened).not.toContain(fixedMsg(60));
  });

  it("the candidate objects handed to the authority carry only ids and kind data, no body, key or digest", async () => {
    h.world = fixedWorld();
    const probe = newProbe();
    await chain(service(probe, { carry: true }), 20);
    for (const call of probe.authorityInputs) {
      for (const c of call) {
        expect(Object.keys(c).sort()).toEqual(["channelId", "kind", "memberSource", "subjectId"]);
      }
    }
  });

  it("nothing is kept between requests: a later request starts with no tail and no verdicts", async () => {
    h.world = fixedWorld();
    plant(world(), 60);
    const svc = service(newProbe(), { carry: true });
    const first = await chain(svc, 20);
    // The world changes between the two requests: the second request must see it (a tail from the first would not).
    world().denied.add(cid(60));
    h.statements = 0;
    const second = await chain(svc, 20);
    expect(idsOf(first)).toEqual([fixedMsg(60)]);
    expect(idsOf(second)).toEqual([]);
    expect(h.statements).toBe(1);
  });
});

describe("fail closed between the rounds", () => {
  const hit = fixedMsg(60);

  async function both(arm: (probe: Probe) => void, limit = 20) {
    const run = async (carry: boolean) => {
      h.world = fixedWorld();
      plant(world(), 60);
      const probe = newProbe();
      arm(probe);
      const pages = await chain(service(probe, { carry }), limit);
      return { pages, probe };
    };
    return { before: await run(false), after: await run(true) };
  }

  it("the authority throwing on the round that uses the tail is a 503, like a fresh statement", async () => {
    for (const carry of [false, true]) {
      h.world = fixedWorld();
      plant(world(), 60);
      const probe = newProbe();
      probe.throwOnCall = 2;
      await expect(chain(service(probe, { carry }), 20), `carry ${carry}`).rejects.toMatchObject({
        code: "GLOBAL_SEARCH_UNAVAILABLE",
        statusCode: 503,
      });
      expect(probe.opened).not.toContain(hit);
    }
  });

  it("a verdict of false, or no verdict at all, never queues the row", async () => {
    const none = await both((p) => {
      p.verdict = () => [];
    });
    expect(idsOf(none.after.pages)).toEqual([]);
    expect(none.after.probe.opened).toEqual([]);
    // A verdict naming a channel that was not asked about is ignored: only the asked channels can be allowed.
    const stray = await both((p) => {
      p.verdict = () => [
        { channelId: cid(60), kind: "care_team", subjectId: subj(60), memberSource: "manual" },
      ];
    });
    // The first call (channels 1-50) names only channel 60, which was not asked: nothing is allowed there. The second call asks
    // about channel 60 and the verdict names it: allowed, exactly as with a fresh statement.
    expect(idsOf(stray.after.pages)).toEqual(idsOf(stray.before.pages));
    const channel60 = [0, 1, 2, 3].map((j) => fixedMsg(60, j));
    expect(stray.after.probe.opened.every((id) => channel60.includes(id))).toBe(true);
  });

  const changes = [
    [
      "the viewer is removed from the channel",
      (w: World) => {
        (w.chans.get(cid(60)) as Chan).member = false;
      },
    ],
    [
      "the message is deleted",
      (w: World) => {
        (w.msgs.find((m) => m.id === hit) as Msg).deleted = true;
      },
    ],
    [
      "a redaction row is added",
      (w: World) => {
        (w.msgs.find((m) => m.id === hit) as Msg).redacted = true;
      },
    ],
    [
      "the redaction marker is set",
      (w: World) => {
        w.marked.add(hit);
      },
    ],
    [
      "the consent or roster verdict flips to denied",
      (w: World) => {
        w.denied.add(cid(60));
      },
    ],
  ] as const;
  for (const [name, change] of changes) {
    for (const when of [1, 2] as const) {
      it(`${name} (${when === 1 ? "after the first statement" : "inside the later authority call"}): the row is absent, old and new alike`, async () => {
        const { before, after } = await both((p) => {
          p.onAuthority = (call) => {
            if (call === when) change(world());
          };
        });
        expect(idsOf(before.pages)).toEqual([]);
        expect(idsOf(after.pages)).toEqual([]);
        expect(after.probe.opened).not.toContain(hit);
        expect(JSON.stringify(after.pages)).toBe(JSON.stringify(before.pages));
      });
    }
  }

  const identity = [
    [
      "kind",
      (w: World) => {
        (w.chans.get(cid(60)) as Chan).kind = "location";
      },
    ],
    [
      "subject",
      (w: World) => {
        (w.chans.get(cid(60)) as Chan).subjectId = subj(999);
      },
    ],
    [
      "membership source",
      (w: World) => {
        (w.chans.get(cid(60)) as Chan).source = "auto";
      },
    ],
  ] as const;
  for (const [name, change] of identity) {
    it(`the channel's ${name} changing after the first statement drops the carried hit (a fresh statement would carry the new value)`, async () => {
      const { before, after } = await both((p) => {
        p.onAuthority = (call) => {
          if (call === 1) change(world());
        };
      });
      expect(idsOf(before.pages)).toEqual([hit]);
      expect(idsOf(after.pages)).toEqual([]);
      expect(after.probe.opened).not.toContain(hit);
    });
  }
});

describe("the accepted difference: a message that becomes a hit during the request", () => {
  it("is found by the statement-only request and missed by the reuse request, and nothing else differs", async () => {
    const late = fixedMsg(70, 1);
    const run = async (carry: boolean) => {
      h.world = fixedWorld();
      plant(world(), 60);
      world().denied.delete(cid(70)); // the channel is visible; only the message is not (yet) a match
      const target = world().msgs.find((m) => m.id === late) as Msg;
      target.indexed = false; // not a candidate when round 1 reads the index
      const probe = newProbe();
      probe.onAuthority = (call) => {
        if (call === 1) {
          target.indexed = true; // an edit adds the word while the request is running
          target.hasWord = true;
        }
      };
      return idsOf(await chain(service(probe, { carry }), 20));
    };
    const before = await run(false);
    const after = await run(true);
    expect(before).toEqual([fixedMsg(60), late]);
    expect(after).toEqual([fixedMsg(60)]);
    expect(after).toEqual(before.filter((id) => id !== late));
  });
});
