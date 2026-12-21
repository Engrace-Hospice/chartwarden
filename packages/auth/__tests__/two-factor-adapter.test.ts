// packages/auth/__tests__/two-factor-adapter.test.ts — ADR-0034 §1 encrypting adapter decorator, over the 2FA key set and
// the ring envelope (ADR-0034 §3). Infra-free: an in-memory table stands in for the Drizzle adapter, so we can assert the
// security-critical transform (seal on write, open on read, twoFactor-only, user-bound) and the re-seal on a successful
// verification, including its compare-and-set. The real composition over Better Auth is verified in the live-PG lane.
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import {
  type TwoFactorEncryptionConfig,
  type TwoFactorResealEvent,
  withTwoFactorEncryption,
} from "../src/identity/two-factor-adapter";
import { seal as sealLegacy } from "../src/identity/two-factor-crypto";
import {
  TWO_FACTOR_ACTIVE_KEY_ENV,
  TWO_FACTOR_RETIRED_KEYS_ENV,
  type TwoFactorKeySet,
  type TwoFactorSealScheme,
  loadTwoFactorKeySet,
} from "../src/identity/two-factor-key-set";
import {
  TwoFactorOpenError,
  classifyTwoFactorValue,
  sealTwoFactorValue,
} from "../src/identity/two-factor-ring-seal";

const KEY_A = Buffer.alloc(32, 0xa1);
const KEY_B = Buffer.alloc(32, 0xb2);
const USER = "11111111-1111-4111-8111-111111110001";
const OTHER_USER = "22222222-2222-4222-8222-222222220002";

const SET_A: TwoFactorKeySet = loadTwoFactorKeySet({
  [TWO_FACTOR_ACTIVE_KEY_ENV]: KEY_A.toString("base64"),
});
const SET_B_RETIRING_A: TwoFactorKeySet = loadTwoFactorKeySet({
  [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
  [TWO_FACTOR_RETIRED_KEYS_ENV]: `legacy:${KEY_A.toString("base64")}`,
});
const SET_B_ALONE: TwoFactorKeySet = loadTwoFactorKeySet({
  [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
});

type Row = Record<string, unknown>;
type Where = { field: string; value: unknown }[];

/** An in-memory `two_factor` table with the adapter surface the decorator touches, recording every call it receives. */
function memoryAdapter(initial: Row[] = []) {
  const rows: Row[] = initial.map((row) => ({ ...row }));
  const calls: {
    create: unknown[];
    update: unknown[];
    updateMany: unknown[];
    incrementOne: unknown[];
  } = { create: [], update: [], updateMany: [], incrementOne: [] };
  const matching = (where: Where | undefined) =>
    rows.find((row) => (where ?? []).every((clause) => row[clause.field] === clause.value));
  const inner = {
    id: "fake",
    async create(data: { data: Row }) {
      calls.create.push(data);
      const row: Row = { id: `row-${rows.length + 1}`, ...data.data };
      rows.push(row);
      return { ...row };
    },
    async update(data: { where?: Where; update: Row }) {
      calls.update.push(data);
      const row = matching(data.where);
      if (!row) return null;
      Object.assign(row, data.update);
      return { ...row };
    },
    async updateMany(data: { where?: Where; update: Row }) {
      calls.updateMany.push(data);
      return 1;
    },
    async findOne(data: { where?: Where }) {
      const row = matching(data.where);
      return row ? { ...row } : null;
    },
    async findMany(_data?: unknown) {
      return rows.map((row) => ({ ...row }));
    },
    async incrementOne(data: { where: Where; set?: Row }) {
      calls.incrementOne.push(data);
      const row = matching(data.where);
      if (!row) return null;
      Object.assign(row, data.set ?? {});
      return { ...row };
    },
    async count() {
      return 7;
    },
  };
  return { inner, rows, calls };
}

function decorate(
  inner: ReturnType<typeof memoryAdapter>["inner"],
  keySet: TwoFactorKeySet,
  scheme: TwoFactorSealScheme,
  events: TwoFactorResealEvent[] = [],
  refusals: TwoFactorOpenError[] = [],
) {
  const config: TwoFactorEncryptionConfig = {
    keySet: () => keySet,
    scheme,
    onReseal: (event) => events.push(event),
    onRefusal: (error) => refusals.push(error),
  };
  return withTwoFactorEncryption(inner as never, config) as unknown as typeof inner;
}

const LEGACY_ROW = (over: Row = {}): Row => ({
  id: "row-1",
  userId: USER,
  secret: sealLegacy("TOTPSECRET", KEY_A),
  backupCodes: sealLegacy("A,B,C", KEY_A),
  verified: true,
  failedVerificationCount: 2,
  lockedUntil: null,
  ...over,
});

/** What Better Auth sends after a SUCCESSFUL sign-in verification (`resetTwoFactorFailures`). */
const SUCCESS_RESET = (id = "row-1") => ({
  model: "twoFactor",
  where: [{ field: "id", value: id }],
  update: { failedVerificationCount: 0, lockedUntil: null },
});

describe("withTwoFactorEncryption — writes (legacy scheme, the default)", () => {
  it("seals secret + backupCodes in the LEGACY format on create and returns plaintext to the caller", async () => {
    const { inner, calls } = memoryAdapter();
    const a = decorate(inner, SET_A, "legacy");

    const out = await a.create({
      model: "twoFactor",
      data: { userId: USER, secret: "TOTPSECRET", backupCodes: "1,2,3" },
    } as never);

    const stored = (calls.create[0] as { data: Row }).data;
    expect(classifyTwoFactorValue(stored.secret as string)).toBe("legacy");
    expect(classifyTwoFactorValue(stored.backupCodes as string)).toBe("legacy");
    expect(stored.secret).not.toBe("TOTPSECRET");
    expect(out.secret).toBe("TOTPSECRET");
    expect(out.backupCodes).toBe("1,2,3");
  });

  it("behaves exactly as before the key ring: no user lookup, nothing refused for want of a user (the legacy format binds none)", async () => {
    const { inner, calls, rows } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "legacy");

    await a.create({ model: "twoFactor", data: { secret: "TOTPSECRET" } } as never);
    const updated = await a.update({
      model: "twoFactor",
      where: [{ field: "id", value: "row-1" }],
      update: { secret: "NEWSECRET" },
    } as never);
    const missing = await a.update({
      model: "twoFactor",
      where: [{ field: "id", value: "missing" }],
      update: { secret: "NEWSECRET" },
    } as never);
    await a.updateMany({
      model: "twoFactor",
      where: [{ field: "verified", value: false }],
      update: { secret: "NEWSECRET" },
    } as never);

    expect(classifyTwoFactorValue((calls.create[0] as { data: Row }).data.secret as string)).toBe(
      "legacy",
    );
    expect(updated?.secret).toBe("NEWSECRET");
    expect(missing).toBeNull();
    expect(calls.updateMany).toHaveLength(1);
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe("withTwoFactorEncryption — writes (ring scheme)", () => {
  it("refuses a create that names no user (nothing to bind the ciphertext to), writing nothing", async () => {
    const { inner, rows } = memoryAdapter();
    const a = decorate(inner, SET_A, "ring");

    await expect(
      a.create({ model: "twoFactor", data: { secret: "TOTPSECRET" } } as never),
    ).rejects.toThrow(/user/);
    expect(rows).toHaveLength(0);
  });

  it("seals in the ring envelope under the ACTIVE key on create", async () => {
    const { inner, calls } = memoryAdapter();
    const a = decorate(inner, SET_B_RETIRING_A, "ring");

    const out = await a.create({
      model: "twoFactor",
      data: { userId: USER, secret: "TOTPSECRET", backupCodes: "1,2,3" },
    } as never);

    const stored = (calls.create[0] as { data: Row }).data;
    expect((stored.secret as string).startsWith("k2:")).toBe(true);
    expect((stored.backupCodes as string).startsWith("k2:")).toBe(true);
    expect(out.secret).toBe("TOTPSECRET");
  });

  it("seals on update, binding the user found through the row (Better Auth updates by id)", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "ring");

    await a.update({
      model: "twoFactor",
      where: [{ field: "id", value: "row-1" }],
      update: { secret: "NEWSECRET", backupCodes: "X,Y" },
    } as never);
    const stored = (calls.update[0] as { update: Row }).update;
    expect(classifyTwoFactorValue(stored.secret as string)).toBe("ring");

    // the new value is bound to USER and opens through USER's row
    const read = await a.findOne({
      model: "twoFactor",
      where: [{ field: "id", value: "row-1" }],
    } as never);
    expect(read?.secret).toBe("NEWSECRET");
  });

  it("writes nothing, and returns null as it always did, for an update whose row (and so user) cannot be found", async () => {
    const { inner, calls } = memoryAdapter();
    const a = decorate(inner, SET_A, "ring");

    const result = await a.update({
      model: "twoFactor",
      where: [{ field: "id", value: "missing" }],
      update: { secret: "NEWSECRET" },
    } as never);

    expect(result).toBeNull();
    expect(calls.update).toHaveLength(0);
  });

  it("seals an updateMany that names its user, and refuses one that does not", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "ring");

    await a.updateMany({
      model: "twoFactor",
      where: [{ field: "userId", value: USER }],
      update: { secret: "NEWSECRET" },
    } as never);
    expect(
      classifyTwoFactorValue(
        ((calls.updateMany[0] as { update: Row }).update.secret ?? "") as string,
      ),
    ).toBe("ring");
    await expect(
      a.updateMany({
        model: "twoFactor",
        where: [{ field: "verified", value: false }],
        update: { secret: "NEWSECRET" },
      } as never),
    ).rejects.toThrow(/user/);
  });
});

describe("withTwoFactorEncryption — reads", () => {
  it("opens a LEGACY row (the format already in production) on findOne / findMany", async () => {
    const { inner } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "ring");

    const one = await a.findOne({ model: "twoFactor", where: [] } as never);
    const many = await a.findMany({ model: "twoFactor" } as never);

    expect(one?.secret).toBe("TOTPSECRET");
    expect(one?.backupCodes).toBe("A,B,C");
    expect(many[0]?.secret).toBe("TOTPSECRET");
  });

  it("opens a row sealed under a RETIRED key", async () => {
    const { inner } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_B_RETIRING_A, "legacy");

    expect((await a.findOne({ model: "twoFactor", where: [] } as never))?.secret).toBe(
      "TOTPSECRET",
    );
  });

  it("refuses a ciphertext copied to ANOTHER USER's row", async () => {
    const written = memoryAdapter();
    const a = decorate(written.inner, SET_A, "ring");
    await a.create({
      model: "twoFactor",
      data: { userId: USER, secret: "USER-ONE-SECRET" },
    } as never);
    const copied = (written.rows[0] as Row).secret;
    const other = memoryAdapter([{ id: "row-9", userId: OTHER_USER, secret: copied }]);

    await expect(
      decorate(other.inner, SET_A, "ring").findOne({ model: "twoFactor", where: [] } as never),
    ).rejects.toBeInstanceOf(TwoFactorOpenError);
  });

  it("refuses a ciphertext copied to the OTHER FIELD of the same row", async () => {
    const written = memoryAdapter();
    const a = decorate(written.inner, SET_A, "ring");
    await a.create({
      model: "twoFactor",
      data: { userId: USER, secret: "S", backupCodes: "B" },
    } as never);
    const { secret, backupCodes } = written.rows[0] as Row;
    const swapped = memoryAdapter([
      { id: "row-1", userId: USER, secret: backupCodes, backupCodes: secret },
    ]);

    await expect(
      decorate(swapped.inner, SET_A, "ring").findOne({ model: "twoFactor", where: [] } as never),
    ).rejects.toBeInstanceOf(TwoFactorOpenError);
  });

  it("refuses to read a RING row that has no user id to check it against, and still reads a legacy one (it binds none)", async () => {
    const ringValue = sealTwoFactorValue("S", {
      keySet: SET_A,
      scheme: "ring",
      userId: USER,
      field: "secret",
    });
    const noUserRing = memoryAdapter([
      LEGACY_ROW({ userId: undefined, secret: ringValue, backupCodes: undefined }),
    ]);
    const noUserLegacy = memoryAdapter([LEGACY_ROW({ userId: undefined })]);

    await expect(
      decorate(noUserRing.inner, SET_A, "ring").findOne({ model: "twoFactor", where: [] } as never),
    ).rejects.toThrow(/user/);
    expect(
      (
        await decorate(noUserLegacy.inner, SET_A, "ring").findOne({
          model: "twoFactor",
          where: [],
        } as never)
      )?.secret,
    ).toBe("TOTPSECRET");
  });

  it("passes a plain value through (a row from before ADR-0034 stays readable)", async () => {
    const { inner } = memoryAdapter([LEGACY_ROW({ secret: "plain-text-secret" })]);
    const a = decorate(inner, SET_A, "legacy");

    expect((await a.findOne({ model: "twoFactor", where: [] } as never))?.secret).toBe(
      "plain-text-secret",
    );
  });

  it("fails closed on a row sealed under a key this host no longer holds", async () => {
    const written = memoryAdapter();
    await decorate(written.inner, SET_A, "ring").create({
      model: "twoFactor",
      data: { userId: USER, secret: "S" },
    } as never);
    const reader = decorate(memoryAdapter([written.rows[0] as Row]).inner, SET_B_ALONE, "ring");

    await expect(reader.findOne({ model: "twoFactor", where: [] } as never)).rejects.toMatchObject({
      reason: "unknown_key",
    });
  });
});

describe("withTwoFactorEncryption — incrementOne", () => {
  it("swaps backup codes against the STORED ciphertext and seals the new list", async () => {
    const stored = sealLegacy("A,B,C", KEY_A);
    const { inner, calls } = memoryAdapter([LEGACY_ROW({ backupCodes: stored })]);
    const a = decorate(inner, SET_A, "legacy");

    // What Better Auth 1.7 sends: the plaintext findOne returned, and the redeemed list.
    const out = await a.incrementOne({
      model: "twoFactor",
      where: [
        { field: "id", value: "row-1" },
        { field: "backupCodes", value: "A,B,C" },
      ],
      increment: {},
      set: { backupCodes: "B,C" },
    } as never);

    const sent = calls.incrementOne[0] as { where: Where; set: Row };
    expect(sent.where).toEqual([
      { field: "id", value: "row-1" },
      { field: "backupCodes", value: stored },
    ]);
    expect(classifyTwoFactorValue(sent.set.backupCodes as string)).toBe("legacy");
    expect(out?.backupCodes).toBe("B,C");
  });

  it("seals the redeemed list in the ring envelope when the scheme is ring", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "ring");

    await a.incrementOne({
      model: "twoFactor",
      where: [
        { field: "id", value: "row-1" },
        { field: "backupCodes", value: "A,B,C" },
      ],
      increment: {},
      set: { backupCodes: "B,C" },
    } as never);

    const sent = calls.incrementOne[0] as { set: Row };
    expect(classifyTwoFactorValue(sent.set.backupCodes as string)).toBe("ring");
  });

  it("reports a refusal to open the stored list (a key that is gone) and writes nothing", async () => {
    const underB = sealTwoFactorValue("A,B,C", {
      keySet: SET_B_ALONE,
      scheme: "ring",
      userId: USER,
      field: "backup_codes",
    });
    const { inner, calls } = memoryAdapter([LEGACY_ROW({ backupCodes: underB })]);
    const refusals: TwoFactorOpenError[] = [];
    const a = decorate(inner, SET_A, "ring", [], refusals);

    await expect(
      a.incrementOne({
        model: "twoFactor",
        where: [
          { field: "id", value: "row-1" },
          { field: "backupCodes", value: "A,B,C" },
        ],
        increment: {},
        set: { backupCodes: "B,C" },
      } as never),
    ).rejects.toMatchObject({ reason: "unknown_key" });

    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.message).toContain("TWO_FACTOR_ENCRYPTION_KEY_RETIRED");
    expect(calls.incrementOne).toHaveLength(0);
  });

  it("a stale backup-code list returns null and writes nothing", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "legacy");

    const out = await a.incrementOne({
      model: "twoFactor",
      where: [
        { field: "id", value: "row-1" },
        { field: "backupCodes", value: "A,B" },
      ],
      increment: {},
      set: { backupCodes: "B" },
    } as never);

    expect(out).toBeNull();
    expect(calls.incrementOne).toHaveLength(0);
  });

  it("passes lockout counters (no secret field) and other models through unchanged", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "ring");
    const counter = {
      model: "twoFactor",
      where: [{ field: "id", value: "row-1" }],
      increment: { failedVerificationCount: 1 },
    };
    const otherModel = {
      model: "user",
      where: [{ field: "secret", value: "verbatim" }],
      increment: {},
      set: { secret: "verbatim" },
    };

    await a.incrementOne(counter as never);
    await a.incrementOne(otherModel as never);

    expect(calls.incrementOne).toEqual([counter, otherModel]);
  });
});

describe("withTwoFactorEncryption — pass-through", () => {
  it("leaves non-twoFactor models untouched (no spurious encryption)", async () => {
    const { inner, calls } = memoryAdapter();
    const a = decorate(inner, SET_A, "ring");

    await a.create({ model: "user", data: { email: "e", secret: "verbatim" } } as never);

    expect((calls.create[0] as { data: Row }).data.secret).toBe("verbatim");
  });

  it("preserves pass-through methods and properties", async () => {
    const { inner } = memoryAdapter();
    const a = decorate(inner, SET_A, "ring");

    expect(await (a as unknown as { count: () => Promise<number> }).count()).toBe(7);
    expect((a as unknown as { id: string }).id).toBe("fake");
  });

  it("asks for the key set lazily, once, and only on a twoFactor operation", async () => {
    const { inner } = memoryAdapter();
    let loads = 0;
    const a = withTwoFactorEncryption(inner as never, {
      keySet: () => {
        loads += 1;
        return SET_A;
      },
      scheme: "legacy",
    }) as unknown as typeof inner;

    await a.create({ model: "user", data: { email: "e" } } as never);
    expect(loads).toBe(0);
    await a.create({ model: "twoFactor", data: { userId: USER, secret: "S" } } as never);
    await a.create({ model: "twoFactor", data: { userId: USER, secret: "S" } } as never);
    expect(loads).toBe(1);
  });
});

describe("withTwoFactorEncryption — re-seal on a successful verification", () => {
  it("rewrites a legacy row into the ring envelope under the active key, and reports it without identifiers", async () => {
    // Arrange
    const stored = LEGACY_ROW();
    const { inner, rows, calls } = memoryAdapter([stored]);
    const events: TwoFactorResealEvent[] = [];
    const a = decorate(inner, SET_A, "ring", events);

    // Act: Better Auth's post-verification reset
    await a.update(SUCCESS_RESET() as never);

    // Assert: both fields re-sealed, compare-and-set on the old ciphertext, plaintext unchanged
    const sent = calls.incrementOne[0] as { where: Where; set: Row };
    expect(sent.where).toEqual([
      { field: "id", value: "row-1" },
      { field: "secret", value: stored.secret },
      { field: "backupCodes", value: stored.backupCodes },
    ]);
    expect(classifyTwoFactorValue(rows[0]?.secret as string)).toBe("ring");
    expect(classifyTwoFactorValue(rows[0]?.backupCodes as string)).toBe("ring");
    const read = await a.findOne({ model: "twoFactor", where: [] } as never);
    expect(read).toMatchObject({ secret: "TOTPSECRET", backupCodes: "A,B,C" });
    expect(events).toEqual([
      { outcome: "resealed", fields: ["secret", "backup_codes"], toKeyId: "legacy" },
    ]);
    expect(JSON.stringify(events)).not.toContain(USER);
  });

  it("does nothing while the scheme is legacy (the flag is off)", async () => {
    const { inner, rows, calls } = memoryAdapter([LEGACY_ROW()]);
    const before = { ...(rows[0] as Row) };
    const a = decorate(inner, SET_A, "legacy");

    await a.update(SUCCESS_RESET() as never);

    expect(calls.incrementOne).toHaveLength(0);
    expect(rows[0]).toMatchObject({ secret: before.secret, backupCodes: before.backupCodes });
  });

  it("is idempotent: a second verification finds the row current and writes nothing", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const events: TwoFactorResealEvent[] = [];
    const a = decorate(inner, SET_A, "ring", events);

    await a.update(SUCCESS_RESET() as never);
    await a.update(SUCCESS_RESET() as never);

    expect(calls.incrementOne).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it("loses a race quietly: the compare-and-set misses when another verification already moved the row", async () => {
    // Arrange: the row changes between the decorator's read and its write
    const { inner, rows } = memoryAdapter([LEGACY_ROW()]);
    const realFindOne = inner.findOne;
    inner.findOne = async (data) => {
      const snapshot = await realFindOne(data);
      (rows[0] as Row).secret = sealLegacy("TOTPSECRET", KEY_A); // a concurrent rewrite
      return snapshot;
    };
    const events: TwoFactorResealEvent[] = [];
    const a = decorate(inner, SET_A, "ring", events);

    // Act
    await a.update(SUCCESS_RESET() as never);

    // Assert: no throw, nothing clobbered, the miss is reported
    expect(events).toEqual([
      { outcome: "conflict", fields: ["secret", "backup_codes"], toKeyId: "legacy" },
    ]);
  });

  it("never fails the sign-in: an error while re-sealing is swallowed and reported as failed", async () => {
    const { inner } = memoryAdapter([LEGACY_ROW()]);
    inner.incrementOne = async () => {
      throw new Error("connection reset");
    };
    const events: TwoFactorResealEvent[] = [];
    const a = decorate(inner, SET_A, "ring", events);

    await expect(a.update(SUCCESS_RESET() as never)).resolves.toBeDefined();

    expect(events).toEqual([
      { outcome: "failed", fields: ["secret", "backup_codes"], toKeyId: "legacy" },
    ]);
  });

  it("does not re-seal on any other update (enrolment confirm, plain counters)", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const a = decorate(inner, SET_A, "ring");

    await a.update({
      model: "twoFactor",
      where: [{ field: "id", value: "row-1" }],
      update: { verified: true },
    } as never);

    expect(calls.incrementOne).toHaveLength(0);
  });

  it("leaves a row it cannot open alone: the read-back refuses first and nothing is re-sealed", async () => {
    const { inner, calls } = memoryAdapter([LEGACY_ROW()]);
    const events: TwoFactorResealEvent[] = [];
    const a = decorate(inner, SET_B_ALONE, "ring", events);

    await expect(a.update(SUCCESS_RESET() as never)).rejects.toBeInstanceOf(TwoFactorOpenError);

    expect(calls.incrementOne).toHaveLength(0);
    expect(events).toEqual([]);
  });
});

describe("withTwoFactorEncryption — rotation rehearsal (key A → key B → A removed)", () => {
  it("keeps old rows readable, re-seals them on verification, and fails closed once A is removed", async () => {
    // Arrange: key A active, two users enrolled in the legacy format
    const table = memoryAdapter([
      LEGACY_ROW({ id: "row-1", userId: USER }),
      LEGACY_ROW({
        id: "row-2",
        userId: OTHER_USER,
        secret: sealLegacy("OTHER-SECRET", KEY_A),
        backupCodes: sealLegacy("X,Y", KEY_A),
      }),
    ]);
    const byId = (id: string) => ({ model: "twoFactor", where: [{ field: "id", value: id }] });

    // Act 1: rotate to B (A retired), flag on. Everyone is still readable.
    const rotated = decorate(table.inner, SET_B_RETIRING_A, "ring");
    expect((await rotated.findOne(byId("row-2") as never))?.secret).toBe("OTHER-SECRET");

    // Act 2: only user one verifies, so only their row is re-sealed under B
    await rotated.update(SUCCESS_RESET("row-1") as never);
    expect(String(table.rows[0]?.secret).startsWith("k2:")).toBe(true);
    expect(classifyTwoFactorValue(table.rows[1]?.secret as string)).toBe("legacy");

    // Act 3: A is removed from the retired list
    const refusals: TwoFactorOpenError[] = [];
    const afterRemoval = decorate(table.inner, SET_B_ALONE, "ring", [], refusals);

    // Assert: user one signs in; user two's row is refused with a clear reason that carries no key material
    expect((await afterRemoval.findOne(byId("row-1") as never))?.secret).toBe("TOTPSECRET");
    expect(refusals).toHaveLength(0);
    await expect(afterRemoval.findOne(byId("row-2") as never)).rejects.toMatchObject({
      name: "TwoFactorOpenError",
      reason: "no_key_opens",
    });
    expect(refusals).toHaveLength(1);
    const refusal = refusals[0] as TwoFactorOpenError;
    expect(refusal.message).toContain("TWO_FACTOR_ENCRYPTION_KEY_RETIRED");
    expect(refusal.message).not.toContain(String(table.rows[1]?.secret));
    expect(refusal.message).not.toContain(USER);
    expect(refusal.message).not.toContain(OTHER_USER);
  });
});
