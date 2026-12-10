import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

// The workflows that reach the production host over SSH keep the deploy key in a per-job directory under
// RUNNER_TEMP, name it on every ssh/scp call, and remove it in a last step that runs whatever the outcome.
// This pins that behaviour: the key is never written under the runner user's home.
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface Step {
  readonly name?: string;
  readonly if?: string;
  readonly run?: string;
}
interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps: readonly Step[] }>>;
}

const CALLS_SSH = /^[ \t]*(?:ssh|scp)[ \t]+-/m;
const REQUIRED_OPTIONS = [
  // The runner user's ssh config, the system known_hosts, an agent and a shared connection never take part.
  "-F /dev/null",
  '-i "$DEPLOY_SSH_DIR/id_ed25519"',
  "IdentitiesOnly=yes",
  '"UserKnownHostsFile=$DEPLOY_SSH_DIR/known_hosts"',
  "GlobalKnownHostsFile=/dev/null",
  "StrictHostKeyChecking=yes",
  "BatchMode=yes",
  "ControlMaster=no",
  "ControlPath=none",
  "ForwardAgent=no",
];
const WRAPPED_SSH = /ssh\(\) \{ command ssh "\$\{ssh_opts\[@\]\}"/;
const WRAPPED_SCP = /scp\(\) \{ command scp "\$\{ssh_opts\[@\]\}"/;
const NOT_ALWAYS_REMOVED = "the last step does not remove the key directory under if: always()";

function sshKeyHandlingProblems(text: string, jobName: string): string[] {
  const steps = (yaml.load(text) as Workflow).jobs[jobName]?.steps ?? [];
  if (steps.length === 0) return [`no ${jobName} job`];
  const problems: string[] = [];
  for (const step of steps) {
    const run = step.run ?? "";
    const label = step.name ?? run.slice(0, 40);
    if (/~\/\.ssh|\$HOME\/\.ssh/.test(run))
      problems.push(`${label}: uses the runner user's ~/.ssh`);
    if (!CALLS_SSH.test(run)) continue;
    for (const option of REQUIRED_OPTIONS)
      if (!run.includes(option)) problems.push(`${label}: ssh/scp without ${option}`);
    if (/^[ \t]*ssh[ \t]+-/m.test(run) && !WRAPPED_SSH.test(run))
      problems.push(`${label}: ssh is not wrapped with the explicit options`);
    if (/^[ \t]*scp[ \t]+-/m.test(run) && !WRAPPED_SCP.test(run))
      problems.push(`${label}: scp is not wrapped with the explicit options`);
  }
  const configure = steps.find(
    (s) => (s.run ?? "").includes("id_ed25519") && !CALLS_SSH.test(s.run ?? ""),
  );
  if (!configure?.run?.includes('mktemp -d "$RUNNER_TEMP/deploy-ssh.XXXXXX"'))
    problems.push("the key is not written to a per-job directory under RUNNER_TEMP");
  if (!configure?.run?.includes("umask 077")) problems.push("the key is written without umask 077");
  const last = steps[steps.length - 1];
  if (!/\balways\(\)/.test(last?.if ?? "") || !/rm -rf -- "\$DEPLOY_SSH_DIR"/.test(last?.run ?? ""))
    problems.push(NOT_ALWAYS_REMOVED);
  if (!/"\$RUNNER_TEMP"\/deploy-ssh\.\?{6}\)/.test(last?.run ?? ""))
    problems.push("the cleanup step does not confine itself to the job's own directory");
  return problems;
}

const read = (file: string): string => readFileSync(join(REPO, ".github/workflows", file), "utf8");

describe("deploy key handling in the workflows that reach the production host", () => {
  it("deploy.yml keeps the key under RUNNER_TEMP, names it on every call and removes it last", () => {
    expect(sshKeyHandlingProblems(read("deploy.yml"), "deploy")).toEqual([]);
  });

  it("reseed-production.yml does the same", () => {
    expect(sshKeyHandlingProblems(read("reseed-production.yml"), "reseed")).toEqual([]);
  });

  it("rejects a key written to the runner user's ~/.ssh with no cleanup", () => {
    const legacy = [
      "jobs:",
      "  deploy:",
      "    steps:",
      "      - name: Configure SSH host verification",
      "        run: |",
      "          install -m 700 -d ~/.ssh",
      "          printf '%s' \"$KEY\" > ~/.ssh/id_ed25519",
      "      - name: Upload",
      "        run: |",
      "          scp -P 22 a b",
      "          ssh -p 22 host true",
      "",
    ].join("\n");
    const found = sshKeyHandlingProblems(legacy, "deploy");
    expect(found).toContain("Configure SSH host verification: uses the runner user's ~/.ssh");
    expect(found).toContain("Upload: ssh/scp without IdentitiesOnly=yes");
    expect(found).toContain("Upload: ssh is not wrapped with the explicit options");
    expect(found).toContain(NOT_ALWAYS_REMOVED);
  });

  it("rejects a cleanup step that is not unconditional", () => {
    const text = read("deploy.yml").replace(
      /if: \$\{\{ always\(\) \}\}\n\s+(run: \|\n\s+case)/,
      "$1",
    );
    expect(sshKeyHandlingProblems(text, "deploy")).toContain(NOT_ALWAYS_REMOVED);
  });
});
