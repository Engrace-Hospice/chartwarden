/**
 * Doors from a command to the rest of the machine and the network that no file rule sees (CW-CM-02 hardening).
 *
 *   - A container started with the host's root, a system directory, a home directory, a credential directory under it (`~/.ssh`, `~/.aws`, …) or
 *     the docker socket mounted, or with its isolation dropped (`--privileged`, the host's pid, ipc, uts or user namespace, an added capability, an
 *     unconfined seccomp or AppArmor profile, a host device), is no longer a private container: `docker run -v ~/.ssh:/h alpine cat /h/id_rsa` reads a
 *     secret through a path the file rules never resolve (they resolve the mounts of the REPO, `container-run.ts`). The repo's own private containers
 *     (a named volume, the working directory, `/tmp` scratch, `--network host` as the object-store runbook uses it) are untouched.
 *   - A bash `/dev/tcp/HOST/PORT` or `/dev/udp/HOST/PORT` redirect is a raw socket with no program name for the `nc` and `curl` rules to match.
 *
 * Both answer ask; the Codex guard turns an ask into a deny. Pure.
 */

/** Docker-compatible engines, and the compose v1 binary. */
const ENGINE = /^(?:docker|podman|nerdctl|docker-compose)$/;

/** Global options of the engine CLIs that take a value (the next word). */
const GLOBAL_VALUE_OPTIONS = new Set([
  "-H",
  "--host",
  "--context",
  "-c",
  "--config",
  "-l",
  "--log-level",
  "--tlscacert",
  "--tlscert",
  "--tlskey",
]);

/** Global options of `docker compose` that take a value. */
const COMPOSE_VALUE_OPTIONS = new Set([
  "-f",
  "--file",
  "-p",
  "--project-name",
  "--profile",
  "--env-file",
  "--project-directory",
  "--ansi",
  "--progress",
]);

/** The first word that is not an option or an option's value: the subcommand of a CLI. */
function firstCommand(
  args: readonly string[],
  valueOptions: ReadonlySet<string>,
): { sub: string; rest: readonly string[] } | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (valueOptions.has(a)) i++;
    else if (!a.startsWith("-")) return { sub: a, rest: args.slice(i + 1) };
  }
  return null;
}

/** The subcommand of an engine CLI: `run`, `create`, `exec`, behind `container` or `compose` groups and the compose v1 binary. */
function engineCommand(
  prog: string,
  args: readonly string[],
): { sub: string; rest: readonly string[] } | null {
  if (prog === "docker-compose") return firstCommand(args, COMPOSE_VALUE_OPTIONS);
  const found = firstCommand(args, GLOBAL_VALUE_OPTIONS);
  if (found?.sub === "container") return firstCommand(found.rest, GLOBAL_VALUE_OPTIONS);
  if (found?.sub === "compose") return firstCommand(found.rest, COMPOSE_VALUE_OPTIONS);
  return found;
}

/** A bind-mount source that is the host's root or a system directory, a home directory itself, or the docker socket. */
const EXPOSING_SOURCE =
  /^(?:\/|\/(?:Users|home|root|etc|private|Volumes|Library|System|usr|bin|sbin|proc|sys|dev|var|run|private\/var|var\/run|var\/lib\/docker)|\/(?:Users|home)\/[^/]+|~|\$HOME|\$\{HOME\})\/?$|(?:^|\/)(?:docker|podman)\.sock$/;
/** A credential directory, wherever the home directory is spelled (`~/.ssh`, `$HOME/.aws/`, `/Users/me/.config/gh`). */
const CREDENTIAL_DIRECTORY =
  /(?:^|\/)\.(?:ssh|aws|gnupg|kube|docker|azure|password-store|terraform\.d)(?:\/|$)|(?:^|\/)\.config\/(?:gh|gcloud|git|doctl|op)(?:\/|$)/;
const SOCKET_SOURCE = /(?:^|\/)(?:docker|podman)\.sock$/;

const exposes = (source: string): boolean =>
  EXPOSING_SOURCE.test(source) || CREDENTIAL_DIRECTORY.test(source);

/** The host source of a `-v SRC:DST[:opts]` / `--volume` value. */
const volumeSource = (value: string): string => value.split(":")[0] ?? "";

/** The host source of a `--mount type=bind,source=SRC,target=DST` value (a named volume has no path). */
function mountSource(value: string): string {
  const field = value.split(",").find((f) => /^(?:source|src)=/.test(f));
  return field === undefined ? "" : field.slice(field.indexOf("=") + 1);
}

function splitOnce(text: string, sep: string): [string, string | undefined] {
  const at = text.indexOf(sep);
  return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

/** The host source named by a volume or mount option at `rest[i]`, or null when the word is no such option. */
function mountedSource(rest: readonly string[], i: number): string | null {
  const a = rest[i] ?? "";
  const [name, attached] = a.startsWith("--") ? splitOnce(a, "=") : [a, undefined];
  const value = attached ?? rest[i + 1] ?? "";
  if (name === "--volume" || a === "-v") return volumeSource(value);
  const short = /^-v(.+)$/.exec(a);
  if (short !== null) return volumeSource(short[1] ?? "");
  return name === "--mount" ? mountSource(value) : null;
}

/**
 * The repo's vulnerability scans run `aquasec/trivy` against local images and need the docker socket (`docker run -v /var/run/docker.sock:… aquasec/trivy
 * image …`: two dozen such commands in one session corpus). That image, as the image operand and without an `--entrypoint`, may mount the socket;
 * any other image asks, and so does a word `aquasec/trivy` that is only an argument.
 */
const SCANNER_IMAGE = /^(?:docker\.io\/)?aquasec\/trivy(?:[:@]|$)/;

/** Options of `run` and `create` that take the next word as their value (a value that is NOT listed reads as the image: the exemption then fails and asks). */
const VALUE_OPTIONS = new Set([
  "-v",
  "--volume",
  "--mount",
  "-e",
  "--env",
  "--env-file",
  "-p",
  "--publish",
  "-w",
  "--workdir",
  "-u",
  "--user",
  "--name",
  "--network",
  "--net",
  "-l",
  "--label",
  "--platform",
  "--cap-add",
  "--cap-drop",
  "--security-opt",
  "--device",
  "--pid",
  "--ipc",
  "--uts",
  "--userns",
  "-h",
  "--hostname",
  "-m",
  "--memory",
  "--cpus",
  "--restart",
  "--add-host",
  "--dns",
  "--tmpfs",
  "--log-driver",
  "--pull",
  "--entrypoint",
]);

/** The index of the image operand of a `run` or `create` (the first word that is not an option or an option's value), or the length when there is none. */
function operandIndex(rest: readonly string[], valueOptions: ReadonlySet<string>): number {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (!a.startsWith("-")) return i;
    if (valueOptions.has(a)) i++;
  }
  return rest.length;
}

/** Is this run the vulnerability scanner: `aquasec/trivy` as the image operand and no `--entrypoint` to make it run something else? */
const isScannerRun = (rest: readonly string[]): boolean =>
  SCANNER_IMAGE.test(rest[operandIndex(rest, VALUE_OPTIONS)] ?? "") &&
  !rest.some((a) => a === "--entrypoint" || a.startsWith("--entrypoint="));

/** What the options of a `run` or `create` (those before the image: what follows is the container's own command) hand the container beyond its own world. */
function exposureOf(rest: readonly string[]): string | null {
  const scanner = isScannerRun(rest);
  const end = operandIndex(rest, VALUE_OPTIONS);
  for (let i = 0; i < end; i++) {
    const a = rest[i] ?? "";
    const [name, attached] = a.startsWith("--") ? splitOnce(a, "=") : [a, undefined];
    const value = attached ?? rest[i + 1] ?? "";
    if (name === "--privileged") return "--privileged";
    if (/^--(?:pid|ipc|uts|userns)$/.test(name) && value === "host") return `${name} host`;
    if (name === "--cap-add" || name === "--device") return name;
    const unconfined = /unconfined|label[=:]disable/.test(value);
    if (name === "--security-opt" && unconfined) return "--security-opt (unconfined)";
    const source = mountedSource(rest, i);
    if (source === null || !exposes(source)) continue;
    if (scanner && SOCKET_SOURCE.test(source)) continue;
    return `a mount of ${source}`;
  }
  return null;
}

/** Options of `exec` that take the next word as their value. */
const EXEC_VALUE_OPTIONS = new Set([
  "-e",
  "--env",
  "--env-file",
  "-u",
  "--user",
  "-w",
  "--workdir",
  "--detach-keys",
]);

/** What a container command gives the container beyond its own world, or null: the option or mount to name in the reason. */
export function containerHostExposure(prog: string, args: readonly string[]): string | null {
  if (!ENGINE.test(prog)) return null;
  const found = engineCommand(prog, args);
  if (found === null) return null;
  if (found.sub === "run" || found.sub === "create") return exposureOf(found.rest);
  if (found.sub !== "exec") return null;
  // `exec --privileged` gives the command a privileged process in a running container; what follows the container name is the command's own.
  const before = found.rest.slice(0, operandIndex(found.rest, EXEC_VALUE_OPTIONS));
  return before.includes("--privileged") ? "--privileged" : null;
}

/** The reason an ask gives. */
export const HOST_EXPOSURE_REASON = (what: string): string =>
  `This container gets \`${what}\`: the host's root, home, a credential directory or the docker socket, or part of its own isolation. A path read through it is one the guard's file rules never resolve (\`-v ~/.ssh:/h … cat /h/…\`). Mount only the directory you need, or let a human decide.`;

/**
 * The host of a bash `/dev/tcp/HOST/PORT` or `/dev/udp/HOST/PORT` REDIRECT in this text, or null. Only a redirect operand opens the socket: the same
 * path in a commit message or an `echo` argument does not (`git commit -m "document /dev/tcp/HOST/PORT"` is no connection).
 */
export function deviceSocketHost(text: string): string | null {
  return /(?:<>|>>?|<|&>)\s*\/dev\/(?:tcp|udp)\/([^/\s'"]+)/.exec(text)?.[1] ?? null;
}

/** The reason an ask gives for a raw device socket. */
export const DEVICE_SOCKET_REASON = (host: string): string =>
  `Opening a raw socket to \`${host}\` through /dev/tcp or /dev/udp. Confirm nothing from the repo or the environment is sent.`;
