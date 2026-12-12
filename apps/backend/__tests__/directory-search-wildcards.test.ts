// A directory search takes the caller's text as a contains-match, so `%` and `_` in it must match themselves, not any text.
// The query builders here are opaque to a fake database, so this pins the SOURCE: in each file below every contains-pattern
// (`%${...}%`) is built from `escapeLike(...)`, and the file imports the shared helper.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "..", "..", "..");
const SEARCH_FILES = [
  "apps/backend/src/modules/02-identity/membership-repository.ts",
  "apps/backend/src/modules/36-messaging/messaging-route-service-db.ts",
  "apps/backend/src/modules/19-oncall/routes/read-service-drizzle.ts",
];
/** `%${expression}%` inside a template literal; the expressions in these files contain no `}`. */
const CONTAINS_PATTERN = /`%\$\{([^}]*)\}%`/g;

describe("directory searches treat wildcard characters as text", () => {
  for (const file of SEARCH_FILES) {
    const source = readFileSync(join(REPO_ROOT, file), "utf8");
    const expressions = [...source.matchAll(CONTAINS_PATTERN)].map((m) => m[1] ?? "");

    it(`${file}: every contains-pattern is built from escapeLike`, () => {
      expect(expressions.length).toBeGreaterThan(0);
      for (const expression of expressions) {
        expect(expression, `unescaped pattern expression \`${expression}\``).toMatch(
          /^escapeLike\(/,
        );
      }
    });

    it(`${file}: uses the shared helper`, () => {
      expect(source).toContain('import { escapeLike } from "@chartwarden/shared/like";');
    });
  }
});
