// The composition root binds the dedicated HOPE /sign limiter where it has to be (CW-AC-46 follow-up). Bound is not computing, and a lost
// binding is silent: the limiter is a REQUIRED dependency of the route, so a mount cannot omit it, but a mount that hands over a no-op, one
// bucket instead of two, or a limiter placed after the step-up still compiles and passes every route test (those build their own limiter).
// This pins, on a line-comment-, whitespace- and trailing-comma-free normal form of the sources (so a formatter cannot break it): the root
// hands `mountHopeRoutes` BOTH buckets (per signer, per record under the `:id` the scope guard resolved) through `allRouteRateLimits`; the
// module hands the limiter to the routes; and the route runs it after the scope and discipline guards and before the step-up. The BEHAVIOUR
// (answers within the limit, the 429 before the service, the audit rows stopping at the cap) is proven in hope-routes.test.ts and
// m10-hope-signer-licence.live.test.ts, which this file does not duplicate.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** A `//` comment to end of line: one on its own line, or one after whitespace (the `//` of `https://` has no whitespace before it). */
const LINE_COMMENT = /(^|\s)\/\/[^\n]*/g;

function normalized(source: string): string {
  return source
    .replace(LINE_COMMENT, "$1")
    .replace(/\s+/g, "")
    .replace(/,([)\]}])/g, "$1");
}

const read = (relative: string): string =>
  normalized(readFileSync(join(__dirname, "..", relative), "utf8"));

describe("the HOPE /sign limiter is wired at the composition root", () => {
  it("hands mountHopeRoutes a per-signer bucket and a per-record bucket, chained, over the real constants", () => {
    expect(read("src/index.ts")).toMatch(
      /mountHopeRoutes\([^;]*?allRouteRateLimits\(createRouteRateLimit\(\{store:rateLimitStore\?\?createInMemoryRateLimitStore\(\),limit:HOPE_SIGN_ROUTE_RATE_LIMIT,keyPrefix:"m10-sign"\}\),createRouteRateLimit\(\{store:rateLimitStore\?\?createInMemoryRateLimitStore\(\),limit:HOPE_SIGN_RECORD_ROUTE_RATE_LIMIT,keyPrefix:"m10-sign-record",scopeOf:\(request\)=>hopeRecordScopeOf\(request\.params\)\}\)\)\)/,
    );
  });

  it("keeps the SFV completion limiter as the fifth argument, ahead of the sign limiter", () => {
    expect(read("src/index.ts")).toMatch(
      /mountHopeRoutes\([^;]*?limit:HOPE_SFV_COMPLETION_ROUTE_RATE_LIMIT,keyPrefix:"m10-sfv-completion"\}\),allRouteRateLimits\(/,
    );
  });

  it("the module hands the sign limiter to the routes", () => {
    expect(read("src/modules/10-hope/index.ts")).toContain(
      "_registerM10Routes(app,{service:backend,sfvCompletionRateLimit,signRateLimit});",
    );
  });

  it("the sign route runs it after the scope and discipline guards and before the step-up, which stays last", () => {
    expect(read("src/modules/10-hope/routes/hope-routes.ts")).toContain(
      '"/api/v1/hope/assessments/:id/sign",{preHandler:[SIGN,REJECT_AI,SCOPE("hope.timepoint.sign"),ABAC_SIGN,deps.signRateLimit,STEP_UP_SIGN]}',
    );
  });
});
