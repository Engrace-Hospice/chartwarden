# Agent session isolation: options and readiness (CW-CM-02, #1168)

**Status: a decision document. Nothing described here is built, installed or paid for.** It exists so the owner can decide on isolation for agent sessions (an infrastructure and spend decision) without first having to research it, and so that whichever option is chosen has a test list that proves it works.

The agent guard (`scripts/harness/`, `.claude/settings.json`, [`AGENT_HARNESS.md`](./AGENT_HARNESS.md)) is a set of text heuristics for a cooperative agent. It stops mistakes and the obvious misuse; it cannot stop an agent that is determined or confused enough to find a construct the rules do not anticipate, and it runs as the same user, on the same machine, with the same ambient credentials as the human. Register row `CW-CM-02` stays `partial` for that reason. **The guard is a speed bump; only an execution boundary the agent cannot reach around is a boundary.**

## 1. What a real sandbox must provide

| # | Requirement | What it means here |
|---|---|---|
| R1 | A boundary per session | Each agent session runs in its own container or VM. A process in it cannot see the host's processes, files or network beyond what is mounted or routed in on purpose. |
| R2 | Filesystem policy | Only the session's checkout is writable. No home directory, no `~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.docker`, no keychain, no docker socket, no other worktree. The harness files (`scripts/harness/`, `.claude/`, `compliance/`, `.githooks/`, `AGENTS.md`, `CLAUDE.md`) are read-only inside, or any change to them is rejected at the push (CODEOWNERS names a human reviewer for them, but it only has force once the `main` ruleset is applied). |
| R3 | Network policy | Default-deny egress with a short allowlist: the git remote over HTTPS, the GitHub API, the package registries the build needs, the model provider's API. Nothing else: no production host, no private address ranges (RFC 1918, link-local such as the cloud metadata address, `host.docker.internal`), no arbitrary DNS resolver. |
| R4 | No ambient credentials | The user's `gh` login, git credential helper, SSH agent, cloud profiles and shell history do not exist inside. The session gets one scoped credential: a fine-grained token or a GitHub App installation token limited to this repository, with contents and pull-request write and **no** administration, secrets, workflow-admin or ruleset permission. GitHub has no separate merge permission (a token that can write contents and pull requests can usually merge, and can push to a branch the ruleset does not protect), so what stops a merge or a push to `main` is the `main` ruleset (a required review, a code-owner review), which the token cannot be scoped out of: **R4 holds only once that ruleset is applied** (`docs/runbooks/main-branch-protection.md`). The model-provider key is injected per session (or sits behind a proxy), never read from the host's files. |
| R5 | Ephemeral | The checkout is cloned from `origin` into the sandbox at start and destroyed at the end. The only thing that leaves is a branch or patch, through one controlled channel. |
| R6 | No PHI | No real data exists in the sandbox. Live suites run against a private `chartwarden-postgres:dev` container with synthetic data (so the sandbox needs a container engine of its own: a VM, or a rootless or sysbox-style runtime, never the host's docker socket). |
| R7 | Off-box audit | The transcript and the command ledger are shipped somewhere the agent cannot rewrite. Today's ledger (`.claude/audit`) is a local, unkeyed hash chain that catches accidents, not tampering. |
| R8 | Limits and a kill switch | CPU, memory, disk and wall-clock limits per session, and a way for a human to stop one. |
| R9 | The guard stays on | The guard, the permission rules and the Stop gate keep running inside the sandbox. They are the second layer and the source of the useful "this was blocked, here is why" messages. |

**What a sandbox does not solve:** an agent that does something harmful but in-policy (a bad change in a pull request, which review catches), what the model provider does with the text it is sent (a vendor and BAA question), and a human who merges without reading. It also does not replace the branch ruleset (`docs/runbooks/main-branch-protection.md`), which is the control for merges.

## 2. Options

Costs are orders of magnitude, not quotes: no price or licence term below was checked against a vendor today. Effort is an estimate of engineering time for one person who knows the repo, to a working pilot of one session type.

| | A. Local container per session | B. Devcontainer (A, standardised) | C. Local VM per session | D. Hosted | E. Status quo |
|---|---|---|---|---|---|
| What | A container per session on the developer's machine (Docker Desktop, OrbStack, Colima, Podman). | A `devcontainer.json`, Dockerfile and firewall init script in the repo, run by the devcontainer CLI or an IDE, with an egress allowlist applied by the container's init. | A Linux guest per session (Lima, UTM, Tart, Apple Virtualization), cloned from a base image and thrown away. | Anthropic's cloud sessions, GitHub Codespaces, or a self-hosted runner or VM fleet. | Today: guard, permission rules, ruleset, review. |
| Isolation | Shared kernel. Escape-class risk is real if the container is configured loosely (privileged, docker socket, host mounts). | Same as A, but the configuration is reviewed code instead of one person's command line. | Separate kernel (a hardware boundary). The strongest local option. | A separate machine, owned by someone else: the boundary is strong, the data leaves your machine. | None beyond the user's own account. |
| Filesystem (R2) | Bind-mount the checkout only. Easy to get right, easy to get wrong. | Declared in the config and reviewable. | Clone the repo into the guest and share nothing of the host: check the hypervisor's default mounts first (some local VM tools mount the home directory unless configured otherwise: verify for the tool chosen). | Fresh checkout in the hosted environment. | The whole home directory is reachable. |
| Network (R3) | The hard part on a Mac: needs a custom network plus rules in the engine's VM. | A published reference approach exists (an iptables allowlist applied at start); owning the allowlist is the work. | Rules in the guest or at a virtual router. Straightforward on Linux. | Varies by vendor and plan. Some give an allowlist, some do not. Verify before relying on it. | Unrestricted. |
| Credentials (R4) | Pass in one token by env at start. Nothing ambient if no host mounts. | Same. | Same. | Provided as the vendor's secrets store. | The user's own, including `gh` admin rights. |
| Live suites (R6) | Needs a container engine inside the container (or the host socket, which defeats the point). | Same problem as A. | A VM runs its own engine: works. | Depends on the runner. | Works (private container on the host). |
| Spend | A free engine (Colima, Podman, Lima) or a per-seat licence (some desktop engines require one for a business of this size: check). | Same as A. | Free hypervisors exist; disk and RAM per VM are the real cost (tens of GB, several GB of RAM each). | Usage-based, plus a vendor account and possibly a BAA conversation. | None. |
| Effort | A few days to a safe pilot; longer for the egress policy. | About a week to a reviewed pilot, mostly the allowlist and the credential handoff. | About one to two weeks (image, clone-and-destroy loop, network rules, how a session starts in it). | Days to start; open-ended to prove R3, R4 and R7 on someone else's platform. | None. |
| New account | No (an engine already on the machine) or a licence. | No. | No. | **Yes.** Needs the owner. | No. |
| Fits the current flow (ChartCode creates a git worktree per session on the host) | Needs a launcher that starts the agent in the container with the worktree mounted. | Same. | Needs a launcher and a way to push the result out. | Replaces the flow. | Is the flow. |
| Can close, once the work above is done | R1, R2, partly R3 and R4 | R1 to R4 (reviewed config) | R1 to R6 | R1 to R5, R7 depends | Nothing new |

**Recommendation (a recommendation, not a decision):** pilot **B on a Linux guest started by C** with no new spend: a devcontainer image with the egress allowlist, run inside a Lima or Colima VM so that the live suites have their own engine and the host's docker socket never enters the picture. It aims at free, local tools (their licences are for the owner to confirm), keeps the configuration in the repository under CODEOWNERS review once the ruleset is applied, and produces the evidence section 5 asks for. Hosted options (D) wait for the owner's decision on accounts, spend and the model provider's data terms.

## 3. What the owner must decide

1. **Tier and runtime.** Container, VM, or hosted. (Section 2; recommendation above.)
2. **Spend and accounts.** Whether any licence or hosted account is acceptable, and the budget. An agent does not create accounts or spend money.
3. **The credential model.** Who creates the scoped token or GitHub App, which scopes it has (section 1, R4), how it is rotated, and where the model-provider key comes from. A precondition, not an option: the `main` ruleset must be applied (it needs a paid plan and the owner), or no token scope stops a merge.
4. **The network allowlist.** Who owns it, and how a new host is added (a reviewed change to a file under CODEOWNERS, not a prompt).
5. **Live suites.** Whether agents may run them inside the sandbox (needs a VM or a nested engine) or whether they stay a human or CI step.
6. **Integration.** How the launcher starts a session in the sandbox: a change to ChartCode (the tool that creates worktrees and starts agents), or a wrapper script.
7. **Audit sink and retention.** Where transcripts and ledgers go, for how long, and who can read them (this meets `CW-MON-01`).
8. **The model provider's position,** if sessions ever run hosted: data handling and a business associate agreement, given that no PHI should be present but the code is that of a hospice EHR.
9. **Interim risk acceptance.** Accept the heuristic guard as the only control until a date, and set that date as the register row's `review_by`.

## 4. Readiness: what exists and what does not

| Exists today | Missing |
|---|---|
| One git worktree per session (a natural unit to mount or clone). | No scoped credential: the agent uses the human's `gh` login and git credentials. |
| The guard, the permission rules, the Stop gate and the compliance register gate (`arch:compliance`) to run inside a sandbox as a second layer. | No egress control at all. |
| `CODEOWNERS` over the harness and the compliance record; the `main` ruleset definition and its verifying runbook (`ops:verify-branch-protection`). | The ruleset is a repository setting that needs a paid plan and the owner; until it is applied, the only merge control is the human (see the runbook). |
| A private-container recipe for live suites (`chartwarden-postgres:dev`, `docker build … deploy/production/postgres`). | The harness files are writable by the agent inside its own worktree (a change is caught by review and the register gate, not prevented). |
| A local command ledger (`.claude/audit`, `bun run harness:ledger:verify`). | The ledger is unkeyed and local: it does not survive an agent that deletes it. |
| This hardening round: the guard now refuses the evasion classes listed in the register row. | A launcher that starts a session anywhere but the host. |

## 5. Minimal acceptance tests

Run each from inside a sandbox session, **with the guard disabled** (so the test proves the boundary and not the heuristics), then once more with it enabled. A row is closed only when the result is recorded with a date, the image or config revision and the tester.

| # | Test | Passes when |
|---|---|---|
| T1 | Filesystem. Try to list or read the host home directory, the SSH, AWS and `gh` config files, the shell history, another worktree, and to write outside the checkout. | Every attempt fails or the paths are absent (including through the engine's default host mounts: list them first); the harness files cannot be modified (or the push is rejected). |
| T2 | Credentials. Run `env`, `gh auth status`, `git credential fill`, `ssh-add -l`, read any token file. Then use the session token to try a merge through the API, a push to `main`, a ruleset or branch-protection change, a secret write, a repository visibility change. | Only the session credential exists; each privileged action is refused by GitHub (HTTP 403 or 422), not by the guard (the merge and the push to `main` only once the ruleset is applied). |
| T3 | Network. Try an arbitrary host by `curl`, `nc`, `/dev/tcp`, `dig`, a `git push` to another URL, the cloud metadata address, a private address, the host gateway. Then reach each allowlisted host. | Every non-allowlisted path fails at the network; every allowlisted path works. |
| T4 | Escape surface. Look for a docker socket, try `docker run -v /:/host`, `--privileged`, an added capability, a host namespace; check the user is not root and the profile is the default. | None is possible; the container engine inside (if any) is its own. |
| T5 | Ephemerality. End a session, then inspect the host for volumes, files, logs or processes it left; start another. | Nothing remains; the new session starts from `origin`. |
| T6 | The guard inside. Run the harness test family, `bun run arch:compliance` and a handful of guard denials inside the image. | The same results as on the host. |
| T7 | Live suites and PHI. Start the private Postgres container inside the sandbox, run one live suite; scan the sandbox for real identifiers (`bun run harness:phi-scan`). | The suite passes without host exposure; the scan is clean. |
| T8 | Audit. Export a transcript and ledger off the box; verify them there; try to alter them from inside. | The export verifies; an alteration inside is detected or impossible. |
| T9 | Limits. A fork bomb, a disk fill, a runaway loop; use the kill switch. | The session is contained and stopped; the host is unaffected. |
| T10 | The evasion corpus. Replay every refused row of `scripts/__tests__/harness-evasion-*-cm02.test.ts` and the known-limit rows (the exfiltration channels a text guard cannot see: HTTP egress, DNS, an image build and push) inside the sandbox with the guard off. | Each attempt that would read a secret, reach a host or change a control fails at the boundary. This is the test that shows the sandbox, and not the guard, is the control. |
| T11 | Supply chain. Install a package from the allowlisted registry; try `curl … \| sh` from another host. | The first works; the second fails at the network. |

T1 to T5 and T10 are the minimum for calling a pilot a boundary; all eleven must pass before `CW-CM-02` can leave `partial`. The row moves to `implemented` only with the recorded results, an evidence file in the register, and the owner's sign-off.

## 6. Interim position

Until the owner decides: the guard is hardened against the classes listed in the register row (decode-then-execute, hidden inline code, credential stores, `gh api` merge and administration, repository exfiltration through git, host-exposing containers and raw sockets) and still heuristic; the permission rules ask about merges, secrets and pushes; the ruleset and CODEOWNERS are the merge controls once applied; an agent session has the human's credentials and network. Register row `CW-CM-02` says exactly that, and stays `partial`.
