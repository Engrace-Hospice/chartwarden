// #1480: @fontsource 6 ships WOFF2 only. A downgrade to 5.x would put legacy `.woff` files back into
// every SPA build.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APPS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps");

const fontDeps = ["web", "admin", "portal"].flatMap((app) => {
  const manifest = join(APPS, app, "package.json");
  const { dependencies } = JSON.parse(readFileSync(manifest, "utf8")) as {
    dependencies: Record<string, string>;
  };
  return Object.keys(dependencies)
    .filter((name) => name.startsWith("@fontsource"))
    .map((name) => ({ app, name, manifest }));
});

describe("self-hosted fonts", () => {
  it("finds the font packages of all three SPAs", () => {
    expect(new Set(fontDeps.map((d) => d.app))).toEqual(new Set(["web", "admin", "portal"]));
  });

  it.each(fontDeps)("$app: $name references WOFF2 files only", ({ name, manifest }) => {
    const root = dirname(createRequire(manifest).resolve(`${name}/package.json`));
    const stylesheets = readdirSync(root).filter((file) => file.endsWith(".css"));

    const legacy = stylesheets.filter((file) =>
      /\.woff(?!2)/.test(readFileSync(join(root, file), "utf8")),
    );

    expect(stylesheets.length).toBeGreaterThan(0);
    expect(legacy).toEqual([]);
  });
});
