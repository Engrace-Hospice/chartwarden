// GAP-050 — the M33 `cron-parser`-over-IANA-TZ adapter (`LIVE_CRON`, 33-reporting/wiring.ts).
//
// Before this, `CronPort.nextRunAfter` was a fail-closed stub: every schedule create / update / resume
// threw `M33InfraPortUnbound` (a 5xx), so no tenant could ever create a scheduled report and the §4.8
// `report.scheduled_run` cron had nothing to fire. The in-memory slice's deterministic stub cron made the
// route suite pass throughout — `reporting-inject.test.ts` creates and resumes schedules happily — which is
// exactly why nothing caught it. These tests run the PRODUCTION adapter.
//
// The interesting half is not "does cron-parser parse cron"; it is the two inputs cron-parser accepts that
// it should not, both of which the adapter rejects itself (see `LIVE_CRON`'s doc comment), and the
// strictly-after contract `cronFires` silently depends on to derive its second fire.
import { describe, expect, it } from "vitest";

import {
  CronExpressionInvalidError,
  CronTooFrequentError,
  assertCronCadence,
} from "../src/modules/33-reporting/routes/write-service";
import { LIVE_CRON } from "../src/modules/33-reporting/wiring";

const at = (iso: string) => new Date(iso);

/** The `cronFires` helper (write-service-drizzle.ts) verbatim: the second fire is derived FROM the first. */
const twoFires = (expression: string, tz: string, now: Date) => {
  const first = LIVE_CRON.nextRunAfter(expression, tz, now);
  const second = LIVE_CRON.nextRunAfter(expression, tz, first);
  return { first, second };
};

describe("GAP-050 M33 cron adapter — tenant-timezone evaluation", () => {
  it("evaluates the expression in the TENANT's zone, not the server's", () => {
    // 09:00 in New York is 14:00Z while EST is in effect — the whole reason report_schedule stores
    // tenant_timezone. A UTC-naive parse would have returned 09:00Z.
    const next = LIVE_CRON.nextRunAfter(
      "0 9 * * *",
      "America/New_York",
      at("2026-01-15T12:00:00.000Z"),
    );
    expect(next.toISOString()).toBe("2026-01-15T14:00:00.000Z");
  });

  it("holds the tenant's WALL CLOCK across a DST transition (the UTC instant moves, 09:00 local does not)", () => {
    // 2026-03-08 is US spring-forward. "Every day at 09:00" must stay 09:00 in New York on both sides:
    // 14:00Z under EST, 13:00Z under EDT. A fixed UTC offset would drift the report an hour twice a year.
    const { first, second } = twoFires(
      "0 9 * * *",
      "America/New_York",
      at("2026-03-07T12:00:00.000Z"),
    );
    expect(first.toISOString()).toBe("2026-03-07T14:00:00.000Z"); // EST
    expect(second.toISOString()).toBe("2026-03-08T13:00:00.000Z"); // EDT — one hour earlier in UTC
    const localHour = (d: Date) =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "2-digit",
        hour12: false,
      }).format(d);
    expect(localHour(first)).toBe(localHour(second));
  });

  it("returns the fire STRICTLY after `after`, so the cadence check's second fire is a real next fire", () => {
    // `cronFires` derives the second fire by calling back in with the first. If `next()` were
    // inclusive of its currentDate this would return the SAME instant twice, the gap would be 0, and
    // every schedule would trip CRON_TOO_FREQUENT — including hourly ones.
    const onBoundary = at("2026-06-01T10:00:00.000Z");
    expect(LIVE_CRON.nextRunAfter("0 * * * *", "UTC", onBoundary).toISOString()).toBe(
      "2026-06-01T11:00:00.000Z",
    );
  });
});

describe("GAP-050 M33 cron adapter — the §2.3 five-minute cadence floor", () => {
  it("feeds a passing pair for a 5-minute cron (the exact boundary)", () => {
    const { first, second } = twoFires("*/5 * * * *", "UTC", at("2026-06-01T10:02:00.000Z"));
    expect(second.getTime() - first.getTime()).toBe(5 * 60_000);
    expect(() => assertCronCadence(first, second)).not.toThrow();
  });

  it("feeds a failing pair for a per-minute cron", () => {
    const { first, second } = twoFires("* * * * *", "UTC", at("2026-06-01T10:00:30.000Z"));
    expect(second.getTime() - first.getTime()).toBe(60_000);
    expect(() => assertCronCadence(first, second)).toThrow(CronTooFrequentError);
  });

  it("catches a 6-field seconds expression, which cron-parser accepts happily", () => {
    // `*/10 * * * * *` is every 10 SECONDS. cron-parser parses 6-field expressions without complaint,
    // so the floor — not the parser — is what stops a tenant scheduling a report six times a minute.
    const { first, second } = twoFires("*/10 * * * * *", "UTC", at("2026-06-01T10:00:00.000Z"));
    expect(second.getTime() - first.getTime()).toBe(10_000);
    expect(() => assertCronCadence(first, second)).toThrow(CronTooFrequentError);
  });
});

// The schedules a tenant can actually submit (`scheduledReportCreate.cronExpression` only admits digits and
// `* / , - space`) — `0 6 * * *` is the one every M33 suite uses. The expected instants were computed with
// cron-parser 4.9.0 and are pinned here unchanged under 5.x, so the common shapes did not move. That is
// NOT every shape: the block after this table pins the few that 5.x reads differently.
describe("GAP-050 M33 cron adapter — common schedules keep their next-run times across cron-parser 5", () => {
  const NY = "America/New_York";
  it.each([
    // [label, expression, tz, after, first fire, second fire]
    [
      "daily 06:00",
      "0 6 * * *",
      NY,
      "2026-01-15T12:00:00.000Z",
      "2026-01-16T11:00:00.000Z",
      "2026-01-17T11:00:00.000Z",
    ],
    [
      "weekdays 09:00 (Fri → Mon)",
      "0 9 * * 1-5",
      NY,
      "2026-01-16T15:00:00.000Z",
      "2026-01-19T14:00:00.000Z",
      "2026-01-20T14:00:00.000Z",
    ],
    [
      "1st of the month",
      "0 9 1 * *",
      NY,
      "2026-01-15T12:00:00.000Z",
      "2026-02-01T14:00:00.000Z",
      "2026-03-01T14:00:00.000Z",
    ],
    [
      "1st and 15th (list)",
      "0 9 1,15 * *",
      NY,
      "2026-01-15T14:00:00.000Z",
      "2026-02-01T14:00:00.000Z",
      "2026-02-15T14:00:00.000Z",
    ],
    [
      "day-of-month range 15-31",
      "0 9 15-31 * *",
      "UTC",
      "2026-02-20T12:00:00.000Z",
      "2026-02-21T09:00:00.000Z",
      "2026-02-22T09:00:00.000Z",
    ],
    [
      "day-of-month range OR day-of-week (1-7 or Monday)",
      "0 9 1-7 * 1",
      NY,
      "2026-01-08T15:00:00.000Z",
      "2026-01-12T14:00:00.000Z",
      "2026-01-19T14:00:00.000Z",
    ],
    [
      "31st skips the 30-day months",
      "0 6 31 * *",
      NY,
      "2026-01-31T12:00:00.000Z",
      "2026-03-31T10:00:00.000Z",
      "2026-05-31T10:00:00.000Z",
    ],
    [
      "Feb 29 waits for the leap year",
      "0 6 29 2 *",
      NY,
      "2026-03-01T00:00:00.000Z",
      "2028-02-29T11:00:00.000Z",
      "2032-02-29T11:00:00.000Z",
    ],
    [
      "quarterly 03:00 on the 1st",
      "0 3 1 1,4,7,10 *",
      NY,
      "2026-04-01T12:00:00.000Z",
      "2026-07-01T07:00:00.000Z",
      "2026-10-01T07:00:00.000Z",
    ],
    [
      "02:30 across the spring-forward gap",
      "30 2 * * *",
      NY,
      "2026-03-07T12:00:00.000Z",
      "2026-03-08T07:30:00.000Z",
      "2026-03-09T06:30:00.000Z",
    ],
  ] as const)("%s", (_label, expression, tz, after, first, second) => {
    const fires = twoFires(expression, tz, at(after));
    expect(fires.first.toISOString()).toBe(first);
    expect(fires.second.toISOString()).toBe(second);
  });
});

// Shapes the tenant schema admits that cron-parser 5.x reads differently from 4.9.0. Pinned so a later bump
// shows the difference instead of hiding it. A schedule saved under 4.x in one of these shapes changes the
// next time its next_run_at is computed (resume, update): check existing report_schedule.cron_expression
// rows for them before deploying.
describe("GAP-050 M33 cron adapter — shapes cron-parser 5 reads differently from 4.9.0", () => {
  const NY = "America/New_York";
  const after = "2026-03-07T12:00:00.000Z"; // a Saturday

  // 4.9.0 treated a full-range day-of-month or day-of-week field as unrestricted, so the other field alone
  // decided (weekdays; the 1st; the 15th). 5.x treats it as restricted, so the two fields OR into "every day".
  it.each([
    ["*/1 in day-of-month with weekdays (4.9.0: Mon-Fri only)", "0 9 */1 * 1-5"],
    ["1-31 in day-of-month with weekdays (4.9.0: Mon-Fri only)", "0 9 1-31 * 1-5"],
    ["1-7 in day-of-week with the 1st (4.9.0: the 1st only)", "0 9 1 * 1-7"],
    ["0-7 in day-of-week with the 15th (4.9.0: the 15th only)", "0 9 15 * 0-7"],
  ] as const)("fires every day: %s", (_label, expression) => {
    const { first, second } = twoFires(expression, NY, at(after));
    expect(first.toISOString()).toBe("2026-03-07T14:00:00.000Z"); // Saturday 09:00 EST
    expect(second.toISOString()).toBe("2026-03-08T13:00:00.000Z"); // Sunday 09:00 EDT
  });

  // 4.9.0 accepted a duplicated token and ignored the repeat; 5.x refuses it, so it is a 422 on
  // create/update/resume rather than a schedule.
  it.each([
    ["Sunday as both 0 and 7", "0 9 * * 0,7"],
    ["a repeated minute", "0,0 9 * * *"],
    ["a repeated hour", "0 9,9 * * *"],
  ] as const)("refuses %s", (_label, expression) => {
    expect(() => LIVE_CRON.nextRunAfter(expression, NY, at(after))).toThrow(
      CronExpressionInvalidError,
    );
  });
});

describe("GAP-050 M33 cron adapter — refusals are 422s, never a 5xx", () => {
  it("REJECTS a blank expression, which cron-parser silently reads as '* * * * *'", () => {
    // The hazard this guard exists for: `resumeSchedule` computes only the FIRST fire and never asserts
    // cadence, so without this a blank cron_expression would resume as a once-a-minute report rather
    // than failing. Proven by asserting the parser's own behaviour underneath.
    expect(() => LIVE_CRON.nextRunAfter("", "UTC", at("2026-06-01T10:00:00.000Z"))).toThrow(
      CronExpressionInvalidError,
    );
    expect(() => LIVE_CRON.nextRunAfter("   ", "UTC", at("2026-06-01T10:00:00.000Z"))).toThrow(
      CronExpressionInvalidError,
    );
  });

  it("REJECTS a timezone Intl does not recognize, naming it (cron-parser reports only 'unhandled timestamp')", () => {
    let caught: unknown;
    try {
      LIVE_CRON.nextRunAfter("0 9 * * *", "Mars/Olympus_Mons", at("2026-06-01T10:00:00.000Z"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CronExpressionInvalidError);
    expect((caught as Error).message).toContain("Mars/Olympus_Mons");
    expect((caught as CronExpressionInvalidError).statusCode).toBe(422);
  });

  it("REJECTS an empty timezone (cron-parser throws deep in its evaluator, not at parse)", () => {
    expect(() => LIVE_CRON.nextRunAfter("0 9 * * *", "", at("2026-06-01T10:00:00.000Z"))).toThrow(
      CronExpressionInvalidError,
    );
  });

  it("REJECTS a malformed expression, keeping the parser's own reason in the message", () => {
    let caught: unknown;
    try {
      LIVE_CRON.nextRunAfter("0 99 * * *", "UTC", at("2026-06-01T10:00:00.000Z"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CronExpressionInvalidError);
    expect((caught as Error).message).toContain("99");
    expect((caught as CronExpressionInvalidError).code).toBe("CRON_EXPRESSION_INVALID");
  });

  it("REJECTS an expression with no future occurrence (February 30th)", () => {
    expect(() =>
      LIVE_CRON.nextRunAfter("0 9 30 2 *", "UTC", at("2026-06-01T10:00:00.000Z")),
    ).toThrow(CronExpressionInvalidError);
  });

  it("carries HTTP 422 on every refusal — a bad cadence is the caller's input error, not an outage", () => {
    for (const [expression, tz] of [
      ["", "UTC"],
      ["0 9 * * *", "Nowhere/Nothing"],
      ["nonsense", "UTC"],
    ] as const) {
      try {
        LIVE_CRON.nextRunAfter(expression, tz, at("2026-06-01T10:00:00.000Z"));
        throw new Error(`expected a refusal for '${expression}' / '${tz}'`);
      } catch (err) {
        expect(err).toBeInstanceOf(CronExpressionInvalidError);
        expect((err as CronExpressionInvalidError).statusCode).toBe(422);
      }
    }
  });
});
