// CW-AC-46 — the signer-licence verdict and the seam read, without a database. The live proof (the real roster as the app role,
// the audit rows, tenant isolation, the amendment and SFV paths, the CW-MON-01 rule) is `m10-hope-signer-licence.live.test.ts`.
import type { DbClient } from "@chartwarden/db";
import { ChartWardenError } from "@chartwarden/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSeamsForTest, registerSeam } from "../src/bootstrap/index";
import {
  HopeSignerLicenceRefusal,
  LICENCE_KIND_OF_DISCIPLINE,
  type SignerLicence,
  auditLicenceRefusals,
  readSignerLicence,
  signerLicenceRefusal,
} from "../src/modules/10-hope/hope-signer-licence";

const ORG = "11111111-1111-4111-8111-111111111111";
const MEMBERSHIP = "33333333-3333-4333-8333-333333333333";
const licence = (...heldKinds: string[]): SignerLicence => ({
  membershipId: MEMBERSHIP,
  asOf: "2026-11-27",
  heldKinds,
});
const verdict = (
  held: SignerLicence,
  authorDiscipline: string | null,
  rfaKind = "01_admission",
): HopeSignerLicenceRefusal | null =>
  signerLicenceRefusal(held, { authorDiscipline, rfaKind }, "timepoint_sign");

describe("which licence signs which discipline", () => {
  it("maps exactly the five HOPE author disciplines (LVN is the state title of LPN)", () => {
    expect(LICENCE_KIND_OF_DISCIPLINE).toEqual({
      RN: "rn",
      NP: "np",
      MD: "md",
      LPN: "lpn",
      LVN: "lpn",
    });
  });

  it.each(["RN", "NP", "MD", "LPN", "LVN"])(
    "a %s record signs on the licence kind that covers it, and only on that one",
    (discipline) => {
      const kind = (LICENCE_KIND_OF_DISCIPLINE as Record<string, string>)[discipline] as string;
      expect(verdict(licence(kind), discipline)).toBeNull();
      expect(
        verdict(licence("chha", "msw", "chaplain", "volunteer", "pa"), discipline),
      ).toMatchObject({ code: "M10_SIGNER_LICENCE_WRONG_DISCIPLINE" });
    },
  );
});

describe("requireSignerLicence", () => {
  it("refuses a signer with no active licence as NOT_ACTIVE (403) and names what was required", () => {
    const refusal = verdict(licence(), "RN");
    expect(refusal).toBeInstanceOf(HopeSignerLicenceRefusal);
    expect(refusal).toBeInstanceOf(ChartWardenError);
    expect(refusal).toMatchObject({
      code: "M10_SIGNER_LICENCE_NOT_ACTIVE",
      statusCode: 403,
      detail: {
        operation: "timepoint_sign",
        reason: "no_active_licence",
        rfaKind: "01_admission",
        requiredDiscipline: "RN",
        heldKinds: [],
        asOf: "2026-11-27",
      },
    });
    expect(refusal?.message).toContain("active RN licence on 2026-11-27");
    expect(refusal?.message).toContain("NEW Idempotency-Key");
  });

  it("refuses a licence held in another discipline only as WRONG_DISCIPLINE (403), listing the kinds held", () => {
    expect(verdict(licence("np", "rn"), "MD")).toMatchObject({
      code: "M10_SIGNER_LICENCE_WRONG_DISCIPLINE",
      statusCode: 403,
      detail: { reason: "wrong_discipline", requiredDiscipline: "MD", heldKinds: ["np", "rn"] },
    });
  });

  it("an RN licence does not cover an LPN record and an lpn licence does not cover an RN record", () => {
    expect(verdict(licence("rn"), "LPN", "04_sfv")?.code).toBe(
      "M10_SIGNER_LICENCE_WRONG_DISCIPLINE",
    );
    expect(verdict(licence("lpn"), "RN")?.code).toBe("M10_SIGNER_LICENCE_WRONG_DISCIPLINE");
  });

  it("a record with no frozen discipline matches no licence: refused, never waved through", () => {
    expect(verdict(licence("rn", "np", "md", "lpn"), null)).toMatchObject({
      code: "M10_SIGNER_LICENCE_WRONG_DISCIPLINE",
      detail: { requiredDiscipline: null },
    });
    expect(verdict(licence(), null)).toMatchObject({ code: "M10_SIGNER_LICENCE_NOT_ACTIVE" });
  });

  it("a discipline outside the HOPE set matches no licence", () => {
    expect(verdict(licence("rn"), "PA")?.code).toBe("M10_SIGNER_LICENCE_WRONG_DISCIPLINE");
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "a discipline named like an Object.prototype member (%s) matches no licence",
    (discipline) => {
      expect(verdict(licence("rn", "np", "md", "lpn"), discipline)?.code).toBe(
        "M10_SIGNER_LICENCE_WRONG_DISCIPLINE",
      );
    },
  );
});

describe("auditLicenceRefusals", () => {
  const caller = { organizationId: ORG, membershipId: MEMBERSHIP };
  const resource = { kind: "hope_assessment" as const, id: ORG };
  const error = vi.spyOn(console, "error");
  afterEach(() => error.mockReset());

  it("passes a successful signature through untouched and audits nothing", async () => {
    error.mockImplementation(() => undefined);
    await expect(
      auditLicenceRefusals({} as never, caller, resource, Promise.resolve("signed")),
    ).resolves.toBe("signed");
    expect(error).not.toHaveBeenCalled();
  });

  it("rethrows any other failure unchanged and audits nothing", async () => {
    error.mockImplementation(() => undefined);
    const stale = new ChartWardenError("CONFLICT", "stale", 409);
    await expect(
      auditLicenceRefusals({} as never, caller, resource, Promise.reject(stale)),
    ).rejects.toBe(stale);
    expect(error).not.toHaveBeenCalled();
  });

  it("a refusal stays the same 403 when its audit cannot be written, and the log says the trail missed it (ids and class only)", async () => {
    error.mockImplementation(() => undefined);
    const refusal = verdict(licence(), "RN") as HopeSignerLicenceRefusal;
    // A db with no `transaction`: the audit transaction cannot even start.
    const outcome = await auditLicenceRefusals(
      {} as never,
      caller,
      resource,
      Promise.reject(refusal),
    ).catch((e: unknown) => e);

    expect(outcome).toBe(refusal);
    const logged = error.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("audit NOT written");
    expect(logged).toContain(MEMBERSHIP);
    expect(logged).not.toContain("licence on 2026"); // the message text is not copied into the log
  });
});

/**
 * A db whose tenant transaction answers the one read `serviceDateForOrganization` makes: the `organization.settings` of the org
 * (`undefined`: no organization row). `events` records when the transaction opened and closed, so a test can prove it ended
 * before the seam read began (two pool connections at once is the self-starvation the licence module avoids).
 */
const dbWithSettings = (
  settings: Record<string, unknown> | null | undefined,
  events: string[] = [],
): DbClient => {
  const tx = {
    execute: async () => [],
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => (settings === undefined ? [] : [{ settings }]) }),
      }),
    }),
  };
  return {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      events.push("zone-read:open");
      try {
        return await fn(tx);
      } finally {
        events.push("zone-read:closed");
      }
    },
  } as unknown as DbClient;
};
const dbInZone = (timeZone: string): DbClient => dbWithSettings({ org_timezone: timeZone });

describe("readSignerLicence", () => {
  const warn = vi.spyOn(console, "warn");
  beforeEach(() => {
    warn.mockImplementation(() => undefined);
    __resetSeamsForTest();
  });
  afterEach(() => {
    warn.mockReset();
    __resetSeamsForTest();
  });

  it("asks the seam for the signer in the record's org on the signing day (the org's own, here UTC), and returns the kinds sorted and de-duplicated", async () => {
    const activeCredentialsAsOf = vi.fn(async () => [
      { kind: "np", status: "active" as const },
      { kind: "rn", status: "active" as const },
      { kind: "rn", status: "active" as const },
    ]);
    registerSeam("CredentialReader", { activeCredentialsAsOf });

    const held = await readSignerLicence(
      dbInZone("UTC"),
      ORG,
      MEMBERSHIP,
      new Date("2026-11-27T23:59:59.000Z"),
    );

    expect(activeCredentialsAsOf).toHaveBeenCalledWith({
      organizationId: ORG,
      membershipId: MEMBERSHIP,
      asOf: "2026-11-27",
    });
    expect(held).toEqual({ membershipId: MEMBERSHIP, asOf: "2026-11-27", heldKinds: ["np", "rn"] });
  });

  it("does not trust a seam that lets a non-active row through (fail closed on the one field the control rests on)", async () => {
    registerSeam("CredentialReader", {
      activeCredentialsAsOf: async () =>
        [
          { kind: "rn", status: "suspended" },
          { kind: "np", status: "revoked" },
        ] as never,
    });

    const held = await readSignerLicence(
      dbInZone("UTC"),
      ORG,
      MEMBERSHIP,
      new Date("2026-11-27T00:00:00.000Z"),
    );

    expect(held.heldKinds).toEqual([]);
  });

  it("a seam that throws is a retryable 503 M10_SIGNER_LICENCE_UNVERIFIABLE; the log names ids and the error class, never the message", async () => {
    registerSeam("CredentialReader", {
      activeCredentialsAsOf: async () => {
        throw Object.assign(new Error("connection string with a secret"), {
          name: "M17DownError",
        });
      },
    });

    const failure = await readSignerLicence(dbInZone("UTC"), ORG, MEMBERSHIP, new Date()).catch(
      (e: unknown) => e,
    );

    expect(failure).toBeInstanceOf(ChartWardenError);
    expect(failure).toMatchObject({ code: "M10_SIGNER_LICENCE_UNVERIFIABLE", statusCode: 503 });
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("M17DownError");
    expect(logged).toContain(MEMBERSHIP);
    expect(logged).not.toContain("secret");
  });

  it("a seam nobody registered fails closed the same way", async () => {
    const failure = await readSignerLicence(dbInZone("UTC"), ORG, MEMBERSHIP, new Date()).catch(
      (e: unknown) => e,
    );
    expect(failure).toMatchObject({ code: "M10_SIGNER_LICENCE_UNVERIFIABLE", statusCode: 503 });
  });
});

// CW-AC-46 follow-up: the licence is judged on the ORGANIZATION's calendar day (org_timezone), not the UTC day. The seam below is
// M17's own rule (an ISO date window, both ends inclusive: `effective <= asOf <= expires`), so a day that is judged wrong shows up
// as a licence that signs a day early or a day late.
describe("readSignerLicence judges the signing day in the organization's timezone", () => {
  const warn = vi.spyOn(console, "warn");
  beforeEach(() => {
    warn.mockImplementation(() => undefined);
    __resetSeamsForTest();
  });
  afterEach(() => {
    warn.mockReset();
    __resetSeamsForTest();
  });

  const rosterOf = (...rows: { kind: string; effective: string; expires: string | null }[]) => {
    const activeCredentialsAsOf = vi.fn(async ({ asOf }: { asOf: string }) =>
      rows
        .filter((r) => r.effective <= asOf && (r.expires === null || r.expires >= asOf))
        .map((r) => ({ kind: r.kind, status: "active" as const })),
    );
    registerSeam("CredentialReader", { activeCredentialsAsOf });
    return activeCredentialsAsOf;
  };
  const dayOf = async (timeZone: string, instant: string) =>
    (await readSignerLicence(dbInZone(timeZone), ORG, MEMBERSHIP, new Date(instant))).asOf;

  const LAST_DAY = { kind: "rn", effective: "2026-01-01", expires: "2026-06-30" };
  const FIRST_DAY = { kind: "rn", effective: "2026-07-01", expires: null };

  describe("a timezone west of UTC (America/Los_Angeles, UTC-7 in June)", () => {
    const zone = "America/Los_Angeles";

    it("a licence's LAST day still signs in the evening of that day, when UTC is already the next day (it was refused a day early)", async () => {
      rosterOf(LAST_DAY);
      const eveningOfLastDay = new Date("2026-07-01T05:00:00.000Z"); // 22:00 on June 30 in Los Angeles
      const held = await readSignerLicence(dbInZone(zone), ORG, MEMBERSHIP, eveningOfLastDay);
      expect(held).toMatchObject({ asOf: "2026-06-30", heldKinds: ["rn"] });
    });

    it("stops at the org's midnight: the last millisecond of the last day signs, the first of the next day does not", async () => {
      const activeCredentialsAsOf = rosterOf(LAST_DAY);
      const lastMs = await readSignerLicence(
        dbInZone(zone),
        ORG,
        MEMBERSHIP,
        new Date("2026-07-01T06:59:59.999Z"),
      );
      const firstMs = await readSignerLicence(
        dbInZone(zone),
        ORG,
        MEMBERSHIP,
        new Date("2026-07-01T07:00:00.000Z"),
      );
      expect(lastMs).toMatchObject({ asOf: "2026-06-30", heldKinds: ["rn"] });
      expect(firstMs).toMatchObject({ asOf: "2026-07-01", heldKinds: [] });
      expect(activeCredentialsAsOf).toHaveBeenCalledTimes(2);
    });

    it("a licence's FIRST day does not sign on the evening before it, when UTC is already that day (it was accepted a day early)", async () => {
      rosterOf(FIRST_DAY);
      const lastMsBefore = await readSignerLicence(
        dbInZone(zone),
        ORG,
        MEMBERSHIP,
        new Date("2026-07-01T06:59:59.999Z"), // 23:59:59.999 on June 30 in Los Angeles
      );
      const firstMsOfDay = await readSignerLicence(
        dbInZone(zone),
        ORG,
        MEMBERSHIP,
        new Date("2026-07-01T07:00:00.000Z"),
      );
      expect(lastMsBefore).toMatchObject({ asOf: "2026-06-30", heldKinds: [] });
      expect(firstMsOfDay).toMatchObject({ asOf: "2026-07-01", heldKinds: ["rn"] });
    });
  });

  describe("a timezone east of UTC (Asia/Tokyo, UTC+9, no DST)", () => {
    const zone = "Asia/Tokyo";

    it("a licence's LAST day does not sign once the org's day has rolled over, though UTC is still on it (it was accepted a day late)", async () => {
      rosterOf(LAST_DAY);
      const lastMsOfLastDay = await readSignerLicence(
        dbInZone(zone),
        ORG,
        MEMBERSHIP,
        new Date("2026-06-30T14:59:59.999Z"), // 23:59:59.999 on June 30 in Tokyo
      );
      const firstMsAfter = await readSignerLicence(
        dbInZone(zone),
        ORG,
        MEMBERSHIP,
        new Date("2026-06-30T15:00:00.000Z"), // 00:00 on July 1 in Tokyo; UTC says June 30
      );
      expect(lastMsOfLastDay).toMatchObject({ asOf: "2026-06-30", heldKinds: ["rn"] });
      expect(firstMsAfter).toMatchObject({ asOf: "2026-07-01", heldKinds: [] });
    });

    it("a licence's FIRST day signs from the org's midnight, while UTC is still the day before (it was refused a day late)", async () => {
      rosterOf(FIRST_DAY);
      const held = await readSignerLicence(
        dbInZone(zone),
        ORG,
        MEMBERSHIP,
        new Date("2026-06-30T15:00:00.000Z"),
      );
      expect(held).toMatchObject({ asOf: "2026-07-01", heldKinds: ["rn"] });
    });
  });

  it.each([
    // [zone, instant, the org's day, why]
    [
      "America/New_York",
      "2026-03-08T04:59:59.999Z",
      "2026-03-07",
      "the last ms before the spring-forward day (EST)",
    ],
    [
      "America/New_York",
      "2026-03-08T05:00:00.000Z",
      "2026-03-08",
      "midnight of the 23-hour spring-forward day (EST)",
    ],
    [
      "America/New_York",
      "2026-03-09T03:59:59.999Z",
      "2026-03-08",
      "the last ms of the spring-forward day (already EDT, UTC-4)",
    ],
    [
      "America/New_York",
      "2026-03-09T04:00:00.000Z",
      "2026-03-09",
      "midnight after the spring-forward day",
    ],
    [
      "America/New_York",
      "2026-11-01T03:59:59.999Z",
      "2026-10-31",
      "the last ms before the fall-back day (EDT)",
    ],
    [
      "America/New_York",
      "2026-11-01T04:00:00.000Z",
      "2026-11-01",
      "midnight of the 25-hour fall-back day (EDT)",
    ],
    [
      "America/New_York",
      "2026-11-02T04:59:59.999Z",
      "2026-11-01",
      "the last ms of the fall-back day (now EST, UTC-5)",
    ],
    [
      "America/New_York",
      "2026-11-02T05:00:00.000Z",
      "2026-11-02",
      "midnight after the fall-back day",
    ],
    [
      "Europe/Berlin",
      "2026-10-24T21:59:59.999Z",
      "2026-10-24",
      "east of UTC, the last ms before the fall-back day (CEST, UTC+2)",
    ],
    [
      "Europe/Berlin",
      "2026-10-24T22:00:00.000Z",
      "2026-10-25",
      "east of UTC, midnight of the 25-hour fall-back day",
    ],
    [
      "Europe/Berlin",
      "2026-10-25T22:59:59.999Z",
      "2026-10-25",
      "east of UTC, the last ms of the fall-back day (now CET, UTC+1)",
    ],
    [
      "Europe/Berlin",
      "2026-10-25T23:00:00.000Z",
      "2026-10-26",
      "east of UTC, midnight after the fall-back day",
    ],
  ])("%s at %s is the day %s (%s)", async (zone, instant, expected) => {
    rosterOf();
    expect(await dayOf(zone, instant)).toBe(expected);
  });

  it("an organization that never set a timezone is judged in the platform default (America/New_York), never UTC", async () => {
    rosterOf(LAST_DAY);
    const held = await readSignerLicence(
      dbWithSettings({}),
      ORG,
      MEMBERSHIP,
      new Date("2026-07-01T02:00:00.000Z"), // 22:00 on June 30 in New York
    );
    expect(held).toMatchObject({ asOf: "2026-06-30", heldKinds: ["rn"] });
  });

  it("a stored zone Intl does not know falls back to the platform default, never to UTC", async () => {
    rosterOf(LAST_DAY);
    const held = await readSignerLicence(
      dbInZone("Mars/Olympus"),
      ORG,
      MEMBERSHIP,
      new Date("2026-07-01T02:00:00.000Z"),
    );
    expect(held).toMatchObject({ asOf: "2026-06-30", heldKinds: ["rn"] });
  });

  it("the zone read is a tenant transaction that has ENDED before the seam is asked (never two pool connections at once)", async () => {
    const events: string[] = [];
    registerSeam("CredentialReader", {
      activeCredentialsAsOf: async () => {
        events.push("seam");
        return [];
      },
    });
    await readSignerLicence(
      dbWithSettings({ org_timezone: "UTC" }, events),
      ORG,
      MEMBERSHIP,
      new Date(),
    );
    expect(events).toEqual(["zone-read:open", "zone-read:closed", "seam"]);
  });

  it("a zone that cannot be read is the same retryable 503 (nothing guessed), the seam is not asked, and the log carries ids and the class only", async () => {
    const activeCredentialsAsOf = rosterOf(LAST_DAY);
    const brokenDb = {
      transaction: async () => {
        throw Object.assign(new Error("password=hunter2 host=db.internal"), {
          name: "PoolDownError",
        });
      },
    } as unknown as DbClient;

    const failure = await readSignerLicence(brokenDb, ORG, MEMBERSHIP, new Date()).catch(
      (e: unknown) => e,
    );

    expect(failure).toMatchObject({ code: "M10_SIGNER_LICENCE_UNVERIFIABLE", statusCode: 503 });
    expect(activeCredentialsAsOf).not.toHaveBeenCalled();
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("PoolDownError");
    expect(logged).toContain(MEMBERSHIP);
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain("db.internal");
  });

  it("a stored zone that is not even IANA-shaped is the 503 too (fail closed), not a silent day guess", async () => {
    rosterOf(LAST_DAY);
    const failure = await readSignerLicence(
      dbWithSettings({ org_timezone: 42 }),
      ORG,
      MEMBERSHIP,
      new Date(),
    ).catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: "M10_SIGNER_LICENCE_UNVERIFIABLE", statusCode: 503 });
  });

  it("the verdict then reports the org's day in its message and its audit detail", async () => {
    rosterOf({ kind: "np", effective: "2026-01-01", expires: "2026-06-29" });
    const licence = await readSignerLicence(
      dbInZone("America/Los_Angeles"),
      ORG,
      MEMBERSHIP,
      new Date("2026-07-01T05:00:00.000Z"),
    );

    const refusal = verdict(licence, "NP");

    expect(refusal).toMatchObject({
      code: "M10_SIGNER_LICENCE_NOT_ACTIVE",
      detail: { asOf: "2026-06-30" },
    });
    expect(refusal?.message).toContain("active NP licence on 2026-06-30");
  });
});
