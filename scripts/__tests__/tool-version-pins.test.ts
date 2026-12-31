import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

// Tools that CI and the production host install by name state the version they install, so a new upstream
// release changes nothing until the repo says so.
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKFLOWS = join(REPO, ".github/workflows");

interface Step {
  readonly uses?: string;
  readonly with?: { readonly version?: unknown };
}
interface Workflow {
  readonly jobs?: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

function setupUvVersions(): string[] {
  const found: string[] = [];
  for (const file of readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"))) {
    const wf = yaml.load(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
    for (const { steps = [] } of Object.values(wf.jobs ?? {}))
      for (const step of steps)
        if (step.uses?.startsWith("astral-sh/setup-uv@")) found.push(String(step.with?.version));
  }
  return found;
}

describe("tool version pins", () => {
  it("installs uv at the one version every workflow names", () => {
    const found = setupUvVersions();
    expect(found.length).toBeGreaterThan(1);
    expect(new Set(found)).toEqual(new Set(["0.9.10"]));
  });

  it("installs cosign on the production host from a named release, checked against its checksum", () => {
    const readme = readFileSync(join(REPO, "deploy/production/README.md"), "utf8");
    expect(readme).not.toContain("sigstore/cosign/releases/latest");
    expect(readme).toMatch(
      /sigstore\/cosign\/releases\/download\/v\d+\.\d+\.\d+\/cosign-linux-amd64/,
    );
    // Checked before anything is placed in /usr/local/bin, and installed only when the check passes.
    expect(readme).toMatch(
      /[0-9a-f]{64} {2}\$tmp" \| sha256sum -c - && install -m 0755 "\$tmp" \/usr\/local\/bin\/cosign/,
    );
  });
});
