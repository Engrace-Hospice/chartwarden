import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("runtime Docker build context", () => {
  it("excludes git-ignored operator scratch space", () => {
    const dockerignore = readFileSync(join(process.cwd(), ".dockerignore"), "utf8")
      .split(/\r?\n/u)
      .map((line) => line.trim());

    expect(dockerignore).toContain("scratchpad/");
  });

  it("excludes credentials from the root and docling-worker build contexts", () => {
    const rootIgnore = readFileSync(join(process.cwd(), ".dockerignore"), "utf8")
      .split(/\r?\n/u)
      .map((line) => line.trim());
    const workerIgnore = readFileSync(
      join(process.cwd(), "services/docling-worker/.dockerignore"),
      "utf8",
    )
      .split(/\r?\n/u)
      .map((line) => line.trim());

    for (const pattern of [
      ".env",
      ".env.*",
      "**/.env",
      "**/.env.*",
      "**/.audit-archive.env",
      "**/CREDENTIALS.local.md",
    ]) {
      expect(rootIgnore, `root .dockerignore must exclude ${pattern}`).toContain(pattern);
      expect(workerIgnore, `docling-worker .dockerignore must exclude ${pattern}`).toContain(
        pattern,
      );
    }
    expect(rootIgnore).toContain("!.env.example");
  });
});
