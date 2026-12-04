// `bun run build-storybook` has no CI job, so a preview import of a package apps/web does not declare
// broke it unnoticed (preview.tsx kept importing `@fontsource-variable/fraunces` after the app's display
// face moved to Manrope; #1271). This fails on the cause: a bare import under `.storybook/` or
// `src/stories/` whose package is not in apps/web/package.json.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "web");
const SCANNED_DIRS = [join(WEB, ".storybook"), join(WEB, "src", "stories")];
const SOURCE_FILE = /\.(?:ts|tsx)$/;
// `import ... from "x"`, `import "x"` and `import("x")`; relative and `node:` specifiers are not packages.
const IMPORT_SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(?\s*)["']([^"'\n]+)["']/g;

function sourceFiles(dir: string): readonly string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return SOURCE_FILE.test(name) ? [path] : [];
  });
}

/** `@scope/pkg/sub/path` → `@scope/pkg`; `pkg/sub` → `pkg`. Null for relative and `node:` specifiers. */
function packageName(specifier: string): string | null {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:")) {
    return null;
  }
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? null);
}

function importedPackages(file: string): readonly string[] {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(IMPORT_SPECIFIER)].flatMap((match) => {
    const name = packageName(match[1] ?? "");
    return name === null ? [] : [name];
  });
}

describe("apps/web Storybook imports", () => {
  const manifest = JSON.parse(readFileSync(join(WEB, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]);

  it("names the package behind a deep or scoped specifier", () => {
    expect(packageName("@fontsource/ibm-plex-mono/400.css")).toBe("@fontsource/ibm-plex-mono");
    expect(packageName("@fontsource-variable/manrope")).toBe("@fontsource-variable/manrope");
    expect(packageName("storybook/internal/x")).toBe("storybook");
    expect(packageName("../src/index.css")).toBeNull();
    expect(packageName("node:path")).toBeNull();
  });

  it("scans the preview, the main config and the stories", () => {
    const files = SCANNED_DIRS.flatMap(sourceFiles);
    expect(files.some((file) => file.endsWith(join(".storybook", "preview.tsx")))).toBe(true);
    expect(files.some((file) => file.endsWith(join(".storybook", "main.ts")))).toBe(true);
    expect(files.length).toBeGreaterThan(2);
  });

  it("imports only packages that apps/web declares", () => {
    const undeclared = SCANNED_DIRS.flatMap(sourceFiles).flatMap((file) =>
      importedPackages(file)
        .filter((name) => !declared.has(name))
        .map((name) => `${file.slice(WEB.length + 1)} imports ${name}`),
    );

    expect([...new Set(undeclared)]).toEqual([]);
  });
});
