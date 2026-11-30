/**
 * The `gh` commands that change who can reach the repository, what runs on this machine, or that merge and commit WITHOUT `gh pr merge` or
 * `git push` (CW-CM-02 hardening). The project's permission rules ask a human about `gh pr merge *`, `gh secret *` and `git push *`; they match
 * the TEXT of those commands, and `gh api` reaches the same actions by another route: `gh api -X PUT repos/o/r/pulls/1/merge` merges (main
 * auto-deploys), `gh api -X PUT repos/o/r/contents/f` commits to the default branch, a GraphQL `mergePullRequest` or `createCommitOnBranch`
 * does the same, and `gh api -X PATCH repos/o/r -f private=false` or `gh repo edit --visibility public` publishes the repository. This module is
 * the missing half: the same actions, asked about whatever way they are spelled. The answer is an ask (a human decides; the Codex guard turns
 * it into a deny), like the permission rules it completes. Pure; the text of one `gh` command is the only input.
 *
 * What stays allowed: reads (an explicit or implied GET, `gh api repos/o/r/rulesets` among them: the operator runbook reads that), and the
 * everyday writes (issue and PR comments and bodies, labels, issue dependencies, a GraphQL `addComment`). The routes below are the
 * administrative ones; a route this list does not name is not asked about, and an endpoint held in a variable is not placed.
 */

/** The reason an ask gives: the action, in the words of the rule it completes. */
export const GH_ADMIN_REASON = (what: string): string =>
  `\`${what}\` changes who can reach the repository or what runs in it, or merges or commits without \`gh pr merge\` / \`git push\` (the project's permission rules ask a human about those). A human decides.`;

/** Options of `gh api` that take a value (the next word, or attached with `=`). */
const API_VALUE_OPTIONS = new Set([
  "-X",
  "--method",
  "-f",
  "--raw-field",
  "-F",
  "--field",
  "-H",
  "--header",
  "--hostname",
  "--input",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--cache",
  "-p",
  "--preview",
]);

interface ApiCall {
  readonly method: string;
  readonly endpoint: string;
  readonly fields: readonly string[];
  /** `--input FILE`: the request body comes from a file the guard does not read. */
  readonly hasInput: boolean;
}

function splitOnce(text: string, sep: string): [string, string | undefined] {
  const at = text.indexOf(sep);
  return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

/** The method, endpoint and `key=value` fields of a `gh api` command (`args` are the words after `api`). */
function parseApi(args: readonly string[]): ApiCall {
  let method = "";
  let endpoint = "";
  let hasInput = false;
  const fields: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    const [name, attached] = a.startsWith("--") ? splitOnce(a, "=") : [a.slice(0, 2), a.slice(2)];
    const value = (): string =>
      attached !== undefined && attached !== "" ? attached : (args[++i] ?? "");
    if (!a.startsWith("-")) endpoint = endpoint === "" ? a : endpoint;
    else if (name === "-X" || name === "--method") method = value().toUpperCase();
    else if (name === "-f" || name === "--raw-field" || name === "-F" || name === "--field") {
      fields.push(value());
    } else if (name === "--input") {
      hasInput = true;
      value();
    } else if (API_VALUE_OPTIONS.has(name)) value();
  }
  const implied = fields.length > 0 || hasInput ? "POST" : "GET";
  return { method: method === "" ? implied : method, endpoint, fields, hasInput };
}

/** Administrative REST routes: a write to one is asked about. `$VAR` stands for `owner/repo` in the runbooks, so nothing is anchored on two segments. */
const ADMIN_ENDPOINTS: readonly RegExp[] = [
  /(?:^|\/)pulls\/[^/]+\/merge$/,
  /(?:^|\/)merges$/,
  /(?:^|\/)git\/refs(?:\/|$)/,
  /(?:^|\/)contents(?:\/|$)/,
  /(?:^|\/)branches\/[^/]+\/(?:protection|rename)(?:\/|$)/,
  /(?:^|\/)(?:rulesets|collaborators|invitations|keys|hooks|environments|deployments|dispatches|releases|transfer|pages|autolinks)(?:\/|$)/,
  /(?:^|\/)statuses\//,
  /(?:^|\/)actions\/(?:secrets|variables|permissions|runners|oidc|required_workflows|cache)/,
  /(?:^|\/)(?:dependabot|codespaces)\/secrets/,
  /(?:^|\/)(?:vulnerability-alerts|automated-security-fixes|private-vulnerability-reporting)/,
  /^user\/(?:keys|gpg_keys|ssh_signing_keys|repos|emails|blocks|memberships|installations)/,
  /^(?:orgs|authorizations|applications|gists)(?:\/|$)/,
  /^repos\/[^/]+(?:\/[^/]+)?$/,
];

/** GraphQL mutations that merge, commit, delete, publish or reconfigure: a human decides. */
const DANGEROUS_MUTATION =
  /\b(?:merge\w*|enablePullRequestAutoMerge|createCommitOnBranch|(?:create|update|delete)Ref|delete\w+|archive\w+|unarchive\w+|transfer\w+|\w*Ruleset\w*|\w*BranchProtectionRule\w*|\w*DeployKey\w*|\w*Secret\w*|\w*Collaborator\w*|(?:create|update)(?:Repository|Environment|Deployment|CommitStatus|Release)\w*)\b|\b(?:addPullRequestReview|submitPullRequestReview)\b[\s\S]*\bAPPROVE\b/;

/** A query that is only a shell expansion (`"$Q"`, `"$(cat q.graphql)"`): its text is not on the command line. */
const QUERY_FROM_EXPANSION = /^\$(?:\w+|\{[^}]*\}|\([\s\S]*\))$/;

function graphqlReason(fields: readonly string[]): string | null {
  const query = fields.find((f) => f.startsWith("query="));
  if (query === undefined) return null;
  const text = query.slice("query=".length);
  if (text.startsWith("@")) return "gh api graphql (the query is read from a file)";
  if (QUERY_FROM_EXPANSION.test(text)) return "gh api graphql (the query comes from an expansion)";
  // String literals are blanked first: a comment body that says "merged" or "deleted" is no mutation of that name.
  const code = text.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return /\bmutation\b/i.test(code) && DANGEROUS_MUTATION.test(code)
    ? "gh api graphql (a mutation that merges, commits, deletes or reconfigures)"
    : null;
}

function apiReason(args: readonly string[]): string | null {
  const { method, endpoint, fields, hasInput } = parseApi(args);
  const path = endpoint.replace(/^\/+/, "").replace(/\?.*$/, "").replace(/\/+$/, "").toLowerCase();
  if (path === "graphql") {
    return hasInput ? "gh api graphql (the request is read from a file)" : graphqlReason(fields);
  }
  if (method === "GET" || method === "HEAD") return null;
  if (ADMIN_ENDPOINTS.some((re) => re.test(path))) return `gh api -X ${method} ${endpoint}`;
  const approves =
    /(?:^|\/)pulls\/[^/]+\/reviews$/.test(path) && fields.some((f) => /^event=approve$/i.test(f));
  return approves ? "gh api (approving a pull request)" : null;
}

/** Subcommands that always ask: group → verbs (an empty set means every verb). */
const ALWAYS_ASK: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "repo",
    new Set(["delete", "archive", "unarchive", "rename", "transfer", "create", "deploy-key"]),
  ],
  ["ssh-key", new Set(["add", "delete"])],
  ["gpg-key", new Set(["add", "delete"])],
  ["gist", new Set(["create", "edit", "delete", "rename"])],
  ["release", new Set(["create", "delete", "upload", "edit", "delete-asset"])],
  ["run", new Set(["delete"])],
  ["workflow", new Set(["disable"])],
  ["auth", new Set(["login", "logout", "refresh", "switch", "setup-git"])],
  ["extension", new Set(["install", "upgrade", "remove", "create"])],
  ["alias", new Set(["set", "import", "delete"])],
  ["variable", new Set(["set", "delete"])],
  ["issue", new Set(["delete"])],
  ["codespace", new Set()],
]);

/** `gh config set KEY`: these keys name a program gh runs. */
const PROGRAM_CONFIG_KEYS = new Set(["editor", "pager", "browser", "http_unix_socket"]);

/** The non-option words of `gh`'s arguments, `-R OWNER/REPO` (a value option anywhere) dropped. */
function wordsOf(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-R" || a === "--repo") i++;
    else if (!a.startsWith("-")) out.push(a);
  }
  return out;
}

const GROUP_ALIASES: ReadonlyMap<string, string> = new Map([
  ["extensions", "extension"],
  ["ext", "extension"],
  ["cs", "codespace"],
]);

/**
 * Why a `gh` command asks, or null. `args` are the words after `gh`.
 * `gh pr merge` and `gh secret` are not judged here: the project's permission rules ask about them (`permission-asks.ts` covers their spellings).
 */
export function ghAdminReason(args: readonly string[]): string | null {
  const [rawGroup, verb, third] = wordsOf(args);
  if (rawGroup === undefined) return null;
  const group = GROUP_ALIASES.get(rawGroup) ?? rawGroup;
  if (group === "api") return apiReason(args.slice(args.indexOf("api") + 1));
  const verbs = ALWAYS_ASK.get(group);
  if (verbs !== undefined && (verbs.size === 0 || (verb !== undefined && verbs.has(verb)))) {
    return `gh ${group}${verb === undefined ? "" : ` ${verb}`}`;
  }
  const editsAccess =
    group === "repo" &&
    verb === "edit" &&
    args.some((a) => /^--(?:visibility|default-branch)(?:=|$)/.test(a));
  if (editsAccess) return "gh repo edit (visibility or default branch)";
  if (
    group === "config" &&
    verb === "set" &&
    third !== undefined &&
    PROGRAM_CONFIG_KEYS.has(third)
  ) {
    return `gh config set ${third}`;
  }
  if (group === "pr" && verb === "review" && args.some((a) => a === "--approve" || a === "-a")) {
    return "gh pr review --approve";
  }
  return null;
}
