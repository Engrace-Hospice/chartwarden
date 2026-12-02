// Pins two upgrade-time facts that nothing else would notice when they drift (#1272):
//  - dependency-cruiser 18 refuses to start on any Node outside ^22||^24||>=26, and the bin's shebang
//    would pick up whatever Node the host has, so the boundary gate must run under Bun (whose
//    `process.version` is always a supported one) rather than depend on the host's Node;
//  - biome.json's `$schema` URL is versioned, and a Biome bump without `biome migrate` leaves the config
//    describing a different release than the one that runs it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const readJson = (...parts: string[]) =>
  JSON.parse(readFileSync(join(ROOT, ...parts), "utf8")) as Record<string, unknown>;

const PKG = readJson("package.json") as { scripts: Record<string, string> };

describe("the dependency-cruiser gate does not depend on the host Node", () => {
  it.each(["arch:boundaries", "arch:graph"])("`%s` runs depcruise under Bun", (name) => {
    expect(PKG.scripts[name]).toMatch(/^bun --bun depcruise /);
  });
});

describe("biome.json describes the Biome that runs it", () => {
  it("$schema names the installed Biome version", () => {
    const installed = (
      readJson("node_modules", "@biomejs", "biome", "package.json") as { version: string }
    ).version;
    const schema = (readJson("biome.json") as { $schema: string }).$schema;
    expect(schema).toBe(`https://biomejs.dev/schemas/${installed}/schema.json`);
  });
});
