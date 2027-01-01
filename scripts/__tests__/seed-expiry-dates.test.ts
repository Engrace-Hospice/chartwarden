import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SEED_DIR = join(import.meta.dirname, "../db");

// A literal expiry in a seed breaks `db:seed:all` (and the E2E job) on the day it passes.
describe("demo seed expiry dates", () => {
  it("are computed from the run date, never written as a literal", () => {
    const offenders = readdirSync(SEED_DIR)
      .filter((name) => name.startsWith("seed") && name.endsWith(".ts"))
      .flatMap((name) =>
        readFileSync(join(SEED_DIR, name), "utf8")
          .split("\n")
          .flatMap((line, i) =>
            /\b(expiresAt|validUntil)\s*:.*["']\d{4}-\d{2}-\d{2}/.test(line)
              ? [`${name}:${i + 1}`]
              : [],
          ),
      );

    expect(offenders).toEqual([]);
  });
});
