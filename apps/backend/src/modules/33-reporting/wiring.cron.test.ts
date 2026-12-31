import { describe, expect, it } from "vitest";
import { M33_MAX_CRON_EXPRESSION_LENGTH } from "./routes/cron-constraints";
import { CronExpressionInvalidError } from "./routes/write-service";
import { LIVE_CRON } from "./wiring";

describe("M33 tenant cron input bounds", () => {
  it("rejects an overlong expression before invoking cron-parser", () => {
    const overlong = "*".repeat(M33_MAX_CRON_EXPRESSION_LENGTH + 1);

    expect(() => LIVE_CRON.nextRunAfter(overlong, "UTC", new Date("2026-12-23T00:00:00Z"))).toThrow(
      CronExpressionInvalidError,
    );
  });
});
