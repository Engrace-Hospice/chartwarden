/**
 * Commands that PRINT a stored credential or decrypt a secret into the transcript (CW-CM-02 hardening). The file rules judge a path an agent
 * names (`~/.aws/credentials`, `.env`); a credential store is the same secret reached through a program instead: `git credential fill`
 * answers with the stored password, `aws configure get aws_secret_access_key` prints the key, `op read`, `pass show`, `vault kv get`, `sops -d`
 * and `gpg --export-secret-keys` print what they guard (`gpg -d FILE` and `age -d FILE` decrypt a file the command names and are everyday:
 * the file is judged by the path rules). Same class and same answer as `gh auth token` and `security find-generic-password` (a deny: "ask the
 * human for any value you truly need"). The repo uses none of these programs (checked when this was written: no `op`, `pass`, `vault`, `sops`,
 * `age`, `doppler`, `aws configure`, `git credential` in the scripts, workflows or runbooks), so no routine command is refused.
 *
 * For a secret-manager CLI only an information word passes (`--version`, `status`, `help`): the list of what prints a secret is open-ended
 * (`vault` alone has dozens of paths that do), and an unlisted verb that prints is the worse mistake. Pure; the text of a command is the only input.
 */

/** The reason a deny gives: the credential would land in the transcript. */
export const CREDENTIAL_STORE_REASON = (what: string): string =>
  `\`${what}\` prints a stored credential or decrypts a secret, which puts it in the transcript. Agents do not read secrets; ask the human for any value you truly need.`;

const INFO_WORDS = new Set(["--version", "-v", "-version", "version", "help", "-h", "--help"]);

/** Secret-manager CLIs: the first word (after options) that is NOT an information word is a read, a login or a decrypt. */
const SECRET_MANAGER_INFO: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["vault", new Set([...INFO_WORDS, "status"])],
  ["bw", new Set([...INFO_WORDS, "status", "lock", "logout"])],
  ["lpass", new Set([...INFO_WORDS, "status", "logout", "ls"])],
  ["keyring", INFO_WORDS],
  ["secret-tool", INFO_WORDS],
  ["pass", new Set([...INFO_WORDS, "ls", "list", "find", "search", "init"])],
  ["gopass", new Set([...INFO_WORDS, "ls", "list", "find", "search", "init"])],
]);

/** `doppler` verbs that print or inject a secret (`doppler setup` only picks a project and stays allowed: `harness-runners-wave9.test.ts`). */
const DOPPLER_READS = new Set(["secrets", "run", "configure", "login"]);

/** `op` verbs that print or inject a secret; `op item get` and `op document get` read one. */
const OP_READ_VERBS = new Set(["read", "inject", "run", "signin"]);

/** The words of an argument list that are not options (a value of an option such as `--profile prod` counts as a word). */
const words = (args: readonly string[]): string[] => args.filter((a) => !a.startsWith("-"));

const hasAny = (args: readonly string[], ...names: string[]): boolean =>
  args.some((a) => names.includes(a));

/** `aws configure get region` and `output` are routine; a key that is or names a secret is not. */
const SECRET_SETTING = /secret|token|key|credential|password/i;

function awsReason(args: readonly string[]): string | null {
  const w = words(args);
  const at = w.indexOf("configure");
  if (at < 0 || w[at + 1] !== "get") return null;
  // Any word after `get` that names a secret setting counts (a profile name may sit before or after it); no setting at all reads as a secret.
  const named = w.slice(at + 2);
  return named.length === 0 || named.some((word) => SECRET_SETTING.test(word))
    ? "aws configure get"
    : null;
}

/**
 * `gpg --export-secret-keys` prints private key material. `gpg -d FILE` is NOT refused: it decrypts a file the command names, and the file is
 * judged by the path rules (a store such as `~/.password-store/x.gpg` is a protected path); `gpg -d f` is an everyday command
 * (`harness-writers.test.ts` pins it).
 */
function gpgReason(args: readonly string[]): string | null {
  if (args.some((a) => a === "-o" || a === "--output" || a.startsWith("--output="))) return null;
  return hasAny(args, "--export-secret-keys", "--export-secret-subkeys")
    ? "gpg --export-secret-keys"
    : null;
}

function sopsReason(args: readonly string[]): string | null {
  const decrypting = hasAny(args, "-d", "--decrypt", "decrypt", "exec-env", "exec-file");
  return decrypting ? "sops (decrypt)" : null;
}

function opReason(args: readonly string[]): string | null {
  const [first, second] = words(args);
  if (first !== undefined && OP_READ_VERBS.has(first)) return `op ${first}`;
  if ((first === "item" || first === "document") && second === "get") return `op ${first} get`;
  return null;
}

/**
 * The credential store a non-git command reads, or null: what to name in the reason. `prog` is the program word as the classifier folds it
 * (lower case, base name), `args` its arguments.
 */
export function storedCredentialReason(prog: string, args: readonly string[]): string | null {
  if (prog === "aws") return awsReason(args);
  if (prog === "gpg" || prog === "gpg2") return gpgReason(args);
  if (prog === "sops") return sopsReason(args);
  if (prog === "op") return opReason(args);
  const [first] = words(args);
  if (prog === "doppler") return first !== undefined && DOPPLER_READS.has(first) ? "doppler" : null;
  const info = SECRET_MANAGER_INFO.get(prog);
  if (info === undefined) return null;
  const verb = first ?? args[0];
  return verb !== undefined && !info.has(verb) ? prog : null;
}

/** git's credential commands: `git credential fill` and `git credential-<helper> get` answer with the stored password. */
export function gitCredentialReason(sub: string, rest: readonly string[]): string | null {
  if (sub === "credential") return "git credential";
  if (!sub.startsWith("credential-")) return null;
  // `credential-store --file F get` reads the file F, which the path rules judge; without `--file` it reads the default store.
  if (sub === "credential-store" && rest.some((a) => a === "--file" || a.startsWith("--file="))) {
    return null;
  }
  return hasAny(rest, "get", "store", "erase") ? `git ${sub}` : null;
}
