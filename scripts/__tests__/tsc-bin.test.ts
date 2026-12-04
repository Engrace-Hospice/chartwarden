import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";
import { resolveTscBin } from "../tsc-bin";

// TypeScript 7 compiles (`tsc -b`) but has no stable JS API, so the repo runs two TypeScripts:
// `typescript` (native) for the compiler and `@typescript/typescript6` for AST scanners.
describe("TypeScript toolchain split", () => {
  it("resolves the native compiler, whatever node_modules/.bin/tsc links to", () => {
    const output = execFileSync(resolveTscBin(), ["--version"], { encoding: "utf8" });
    const major = Number(/Version (\d+)\./.exec(output)?.[1]);

    expect(major).toBeGreaterThanOrEqual(7);
  });

  it("keeps the compiler JS API available to the AST scanners on TypeScript 6", () => {
    const source = ts.createSourceFile("x.ts", "const a = 1;", ts.ScriptTarget.Latest, true);

    expect(ts.version).toMatch(/^6\./);
    expect(source.statements).toHaveLength(1);
  });

  it("loads the patched openapi-typescript, which crashes on TypeScript 7's stub API unpatched", async () => {
    const generator = await import("openapi-typescript");

    expect(typeof generator.default).toBe("function");
  });

  // dependency-cruiser 18.9 supports TypeScript <7 or >=7.1, not 7.0.x. Unpatched it cruises zero
  // modules and `arch:boundaries` still prints "no dependency violations found". The patch is keyed
  // to an exact version (package.json pins it), so a bump that loses the patch fails here.
  it("lets dependency-cruiser parse TypeScript, so arch:boundaries cannot pass on zero modules", async () => {
    const { cruise } = await import("dependency-cruiser");
    const dir = mkdtempSync(join(tmpdir(), "chartwarden-depcruise-"));
    try {
      writeFileSync(join(dir, "a.ts"), 'import { b } from "./b";\nexport const a = b;\n');
      writeFileSync(join(dir, "b.ts"), "export const b = 1;\n");

      const result = await cruise([dir], {});

      // Zero modules unpatched; patched, a.ts is parsed and its import of b.ts is an edge.
      expect(result.output).toMatchObject({
        modules: expect.arrayContaining([
          expect.objectContaining({
            source: expect.stringMatching(/a\.ts$/),
            dependencies: [expect.objectContaining({ resolved: expect.stringMatching(/b\.ts$/) })],
          }),
        ]),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
