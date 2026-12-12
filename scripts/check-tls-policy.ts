#!/usr/bin/env bun
/**
 * ChartWarden - transmission-security policy gate (CW-TX-01), `bun run arch:tls-policy`.
 * ---------------------------------------------------------------------------
 * SECURITY_HARDENING §4.3 documents the edge TLS policy (TLS 1.2 as the floor with a strict suite list, HSTS on every
 * customer-facing endpoint) and nothing asserted it: production's TLS came from certbot's options file on the host, which
 * the repo never saw. The policy now lives in ONE committed file, deploy/production/nginx/chartwarden-tls.conf, and this
 * gate keeps it, the documentation and every committed TLS server in step:
 *  1. the snippet offers exactly TLSv1.2 + TLSv1.3 (so TLS 1.1 and earlier are refused) and `ssl_ciphers` equals the list
 *     documented in §4.3, every suite of which is ECDHE (forward secrecy) with an AEAD cipher; `ssl_ecdh_curve` is exactly
 *     the documented hybrid-first group list (X25519MLKEM768:X25519:prime256v1), so a classical-only or hybrid-only list
 *     fails; session tickets are off;
 *  2. every `server` that terminates TLS (`listen ... ssl` or port 443) in any committed *.conf under deploy/ includes the
 *     snippet, and none of those files sets `ssl_protocols` / `ssl_ciphers` / `ssl_ecdh_curve` itself or includes certbot's
 *     options file (the repo cannot see that file);
 *  3. a `return 30x <scheme>://...` redirect in those files goes to https:// and is a 308 (the legacy-host file's documented
 *     choice: a redirected POST/PUT keeps its method and body; a temporary redirect would need a deliberate exception here);
 *  4. both HSTS emitters, the SPA's nginx snippet and the API's security plugin, carry max-age of at least one year and
 *     includeSubDomains (`preload` stays a deliberate, separate decision: see web-security-headers.conf);
 *  5. bootstrap-vps.sh installs the snippet;
 *  6. the OpenSSL version and SHA-256 pinned in the host-nginx build runbook's embedded build script equal the ones the
 *     runbook's prose, README "TLS policy" and the hardening/integrations docs name (a bumped pin cannot leave prose stale).
 * What this CANNOT prove: what the live edge (certbot's host nginx, or Pangolin/Traefik) is running. That is the operator
 * step in deploy/production/README.md ("TLS policy"), checked with a scan of the real host, and it stays in the register row.
 * `bun run test:tls-edge:live` handshakes against a real nginx loaded with these exact files.
 *
 * Run:  bun run arch:tls-policy   (in `arch:fitness`)
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOY_DIR = "deploy";
const TLS_SNIPPET_PATH = "deploy/production/nginx/chartwarden-tls.conf";
const HARDENING_DOC_PATH = "docs/architecture/CHARTWARDEN_SECURITY_HARDENING_v0_2.md";
const WEB_HEADERS_PATH = "deploy/production/web-security-headers.conf";
const BACKEND_SECURITY_PATH = "apps/backend/src/bootstrap/plugins/security.ts";
const BOOTSTRAP_PATH = "deploy/production/bootstrap-vps.sh";
/** The host-nginx build route: the runbook embeds the build script that pins OpenSSL; the other docs may name the same version. */
const BUILD_RUNBOOK_PATH = "docs/runbooks/host-nginx-openssl-35.md";
/** The hardening doc is the third doc checked; it is already `hardeningDoc`. */
const BUILD_ROUTE_DOC_PATHS = [
  "deploy/production/README.md",
  "docs/architecture/CHARTWARDEN_INTEGRATIONS_v0_1.md",
];

export const TLS_SNIPPET_INCLUDE = "/etc/nginx/snippets/chartwarden-tls.conf";
/** One year: the lower of the two documented values (§4.3 31536000, §9.6.2 63072000). */
export const MIN_HSTS_MAX_AGE_SECONDS = 31_536_000;
const ALLOWED_PROTOCOLS = ["TLSv1.2", "TLSv1.3"];
/** The only TLS 1.2 shape the policy allows: ECDHE key exchange (forward secrecy) with an AEAD cipher. */
const STRICT_SUITE = /^ECDHE-(ECDSA|RSA)-(AES256-GCM-SHA384|AES128-GCM-SHA256|CHACHA20-POLY1305)$/;
const CIPHER_HEADING = "**Cipher suite restrictions (TLS 1.2 fallback):**";
/**
 * Key-exchange groups, listed hybrid first: the hybrid post-quantum group (X25519 + ML-KEM-768), then X25519 and prime256v1 so a client without the hybrid group still connects. The
 * order is the committed text, not enforcement: nginx leaves the pick to the client's preference.
 * The hybrid group needs OpenSSL 3.5 or newer; an older nginx refuses the unknown name at `nginx -t` (see README "TLS policy").
 */
export const REQUIRED_KEY_EXCHANGE_GROUPS = ["X25519MLKEM768", "X25519", "prime256v1"] as const;
const GROUP_HEADING = "**Key-exchange groups (TLS 1.3; the ECDHE curve of the TLS 1.2 fallback):**";

export interface TlsPolicyInput {
  readonly tlsSnippet: string;
  readonly hardeningDoc: string;
  /** Every committed nginx file (repo-relative path -> text) except the TLS snippet itself. */
  readonly nginxConfigs: Readonly<Record<string, string>>;
  readonly webSecurityHeaders: string;
  readonly backendSecurityPlugin: string;
  readonly bootstrapScript: string;
  /** The host-nginx build runbook, whose embedded build script pins OSSL_VER and OSSL_SHA256. */
  readonly buildRunbook: string;
  /** The other docs that may name the pinned OpenSSL version (repo-relative path -> text). */
  readonly buildRouteDocs: Readonly<Record<string, string>>;
}

const stripComments = (conf: string): string => conf.replace(/(^|\s)#.*$/gm, "$1");

/** Arguments of every `name ...;` directive in `text` (one string per occurrence). */
function directives(text: string, name: string): string[] {
  const re = new RegExp(`(?:^|[;{}])\\s*${name}\\s+([^;]+);`, "gm");
  return [...text.matchAll(re)].map((m) => (m[1] ?? "").trim());
}

/** The body of every `server { ... }` block (brace-matched; the committed files carry no braces in strings). */
function serverBlocks(conf: string): string[] {
  const blocks: string[] = [];
  for (const open of conf.matchAll(/\bserver\s*\{/g)) {
    const start = (open.index ?? 0) + open[0].length;
    let depth = 1;
    let end = start;
    while (end < conf.length && depth > 0) {
      const ch = conf[end++];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    blocks.push(conf.slice(start, end - 1));
  }
  return blocks;
}

const terminatesTls = (listenArgs: string): boolean =>
  /\b(ssl|quic)\b/.test(listenArgs) || /(^|[:\s])443(\s|$)/.test(listenArgs);

/** The bare `- NAME` bullets under a §4.3 heading (blank lines before the first bullet are skipped; the list ends at the first other line). */
function bulletsUnder(doc: string, heading: string, bullet: RegExp): string[] {
  const start = doc.indexOf(heading);
  if (start < 0) return [];
  const names: string[] = [];
  for (const line of doc.slice(start).split("\n").slice(1)) {
    const name = line.match(bullet)?.[1];
    if (name !== undefined) names.push(name);
    else if (line.trim() !== "" || names.length > 0) break;
  }
  return names;
}

/** The bullet list under §4.3's "Cipher suite restrictions" heading. */
export const documentedCipherSuites = (doc: string): string[] =>
  bulletsUnder(doc, CIPHER_HEADING, /^-\s+([A-Z0-9-]+)\s*$/);

/** The bullet list under §4.3's "Key-exchange groups" heading, in the order the document lists them. */
export const documentedKeyExchangeGroups = (doc: string): string[] =>
  bulletsUnder(doc, GROUP_HEADING, /^-\s+([A-Za-z0-9]+)\s*$/);

function snippetProblems(snippetText: string, doc: string): string[] {
  const problems: string[] = [];
  const snippet = stripComments(snippetText);

  const protocols = directives(snippet, "ssl_protocols");
  if (protocols.length !== 1) {
    problems.push(
      `${TLS_SNIPPET_PATH}: must set ssl_protocols exactly once (found ${protocols.length})`,
    );
  } else {
    const offered = (protocols[0] ?? "").split(/\s+/).sort().join(" ");
    if (offered !== [...ALLOWED_PROTOCOLS].sort().join(" "))
      problems.push(
        `${TLS_SNIPPET_PATH}: ssl_protocols is "${protocols[0]}", must be exactly "${ALLOWED_PROTOCOLS.join(" ")}" (TLS 1.1 and earlier are prohibited, §4.1; TLS 1.3 is the preferred protocol)`,
      );
  }

  const cipherLists = directives(snippet, "ssl_ciphers");
  const documented = documentedCipherSuites(doc);
  if (documented.length === 0)
    problems.push(`${HARDENING_DOC_PATH}: no cipher list found under "${CIPHER_HEADING}"`);
  if (cipherLists.length !== 1) {
    problems.push(
      `${TLS_SNIPPET_PATH}: must set ssl_ciphers exactly once (found ${cipherLists.length})`,
    );
  } else {
    const suites = (cipherLists[0] ?? "").split(":");
    for (const suite of suites)
      if (!STRICT_SUITE.test(suite))
        problems.push(
          `${TLS_SNIPPET_PATH}: suite ${suite} is not ECDHE + AEAD (forward secrecy and authenticated encryption)`,
        );
    if (documented.length > 0 && [...suites].sort().join(" ") !== [...documented].sort().join(" "))
      problems.push(
        `${TLS_SNIPPET_PATH}: ssl_ciphers (${suites.join(", ")}) differs from the list documented in ${HARDENING_DOC_PATH} §4.3 (${documented.join(", ")}); change both together`,
      );
  }

  problems.push(...keyExchangeGroupProblems(snippet, doc));

  if (!directives(snippet, "ssl_session_tickets").includes("off"))
    problems.push(`${TLS_SNIPPET_PATH}: ssl_session_tickets must be off`);
  return problems;
}

/** `ssl_ecdh_curve` must be the exact required list, and §4.3 must document the same list in the same order. */
function keyExchangeGroupProblems(snippet: string, doc: string): string[] {
  const problems: string[] = [];
  const required = REQUIRED_KEY_EXCHANGE_GROUPS.join(":");
  const documented = documentedKeyExchangeGroups(doc);
  if (documented.length === 0)
    problems.push(`${HARDENING_DOC_PATH}: no group list found under "${GROUP_HEADING}"`);

  const lists = directives(snippet, "ssl_ecdh_curve");
  if (lists.length !== 1) {
    problems.push(
      `${TLS_SNIPPET_PATH}: must set ssl_ecdh_curve exactly once (found ${lists.length})`,
    );
    return problems;
  }
  const configured = lists[0] ?? "";
  if (configured !== required)
    problems.push(
      `${TLS_SNIPPET_PATH}: ssl_ecdh_curve is "${configured}", must be exactly "${required}" (the hybrid post-quantum group first, then X25519 and prime256v1 as the classical fallback: a classical-only list leaves recorded traffic open to harvest-now-decrypt-later, and the hybrid group alone would lock out clients that lack it)`,
    );
  if (documented.length > 0 && configured !== documented.join(":"))
    problems.push(
      `${TLS_SNIPPET_PATH}: ssl_ecdh_curve (${configured}) differs from the list documented in ${HARDENING_DOC_PATH} §4.3 (${documented.join(":")}); change both together`,
    );
  return problems;
}

function nginxConfigProblems(path: string, text: string): string[] {
  const problems: string[] = [];
  const conf = stripComments(text);
  for (const name of ["ssl_protocols", "ssl_ciphers", "ssl_ecdh_curve"])
    if (directives(conf, name).length > 0)
      problems.push(`${path}: sets ${name}; the TLS policy lives only in ${TLS_SNIPPET_PATH}`);
  if (conf.includes("options-ssl-nginx.conf"))
    problems.push(
      `${path}: includes certbot's options-ssl-nginx.conf, which the repo cannot see; include ${TLS_SNIPPET_INCLUDE} instead`,
    );

  for (const block of serverBlocks(conf)) {
    const name = directives(block, "server_name")[0] ?? "(unnamed)";
    if (
      directives(block, "listen").some(terminatesTls) &&
      !directives(block, "include").includes(TLS_SNIPPET_INCLUDE)
    )
      problems.push(
        `${path}: server ${name} terminates TLS without \`include ${TLS_SNIPPET_INCLUDE};\``,
      );

    for (const ret of directives(block, "return")) {
      const redirect = ret.match(/^(30\d)\s+(\S+)/);
      if (redirect === null || !/^[a-z]+:\/\//i.test(redirect[2] ?? "")) continue; // relative redirects stay on the scheme
      const [, code, target] = redirect;
      if (!(target ?? "").toLowerCase().startsWith("https://"))
        problems.push(`${path}: server ${name} redirects to ${target}, which is not https://`);
      else if (code !== "308")
        problems.push(
          `${path}: server ${name} redirects with ${code}; use 308 so a redirected POST/PUT keeps its method and body`,
        );
    }
  }
  return problems;
}

export function hstsProblems(label: string, text: string): string[] {
  const value = text.match(/Strict-Transport-Security["']?\s*,?\s*["']([^"']+)["']/i)?.[1];
  if (value === undefined) return [`${label}: no Strict-Transport-Security header found`];
  const problems: string[] = [];
  const maxAge = Number(value.match(/max-age=(\d+)/i)?.[1] ?? 0);
  if (maxAge < MIN_HSTS_MAX_AGE_SECONDS)
    problems.push(
      `${label}: HSTS max-age ${maxAge} is under ${MIN_HSTS_MAX_AGE_SECONDS} (one year)`,
    );
  if (!/includeSubDomains/i.test(value)) problems.push(`${label}: HSTS lacks includeSubDomains`);
  return problems;
}

/**
 * The OpenSSL the host-nginx build route pins (`OSSL_VER` / `OSSL_SHA256` in the runbook's embedded build script) must be the
 * one every prose mention names: an `OpenSSL <series>.N` in the runbook or the other docs (Ubuntu's own packaged OpenSSL,
 * "ships OpenSSL ...", is not the pin), the full checksum and its abbreviated `xxxxxxxx...xxxxxxx` form in the runbook.
 */
export function opensslPinProblems(
  runbook: string,
  otherDocs: Readonly<Record<string, string>>,
): string[] {
  const version = runbook.match(/^OSSL_VER=(\d+\.\d+\.\d+)$/m)?.[1];
  const sha = runbook.match(/^OSSL_SHA256=([0-9a-f]{64})$/m)?.[1];
  if (version === undefined || sha === undefined)
    return [
      `${BUILD_RUNBOOK_PATH}: the embedded build script must pin OSSL_VER=<x.y.z> and a 64-digit hex OSSL_SHA256`,
    ];
  const pinned = `the build script in ${BUILD_RUNBOOK_PATH} pins`;
  const series = version.replace(/\.\d+$/, "").replaceAll(".", "\\.");
  // "OpenSSL 3.5.N", "openssl-3.5.N", "openssl_built=3.5.N" (not Ubuntu's own: "ships OpenSSL 3.5.5", "packaged OpenSSL 3.5.5"; wrapped lines too)
  const mention = new RegExp(
    `(?<!ships\\s)(?<!packaged\\s)openssl[\\s_=-]*(?:built|latest)?=?\\s*(${series}\\.\\d+)\\b`,
    "gi",
  );
  const problems: string[] = [];
  for (const [path, text] of Object.entries({ [BUILD_RUNBOOK_PATH]: runbook, ...otherDocs }))
    for (const [, named] of text.matchAll(mention))
      if (named !== version)
        problems.push(`${path}: names OpenSSL ${named}, but ${pinned} OSSL_VER=${version}`);
  for (const [named] of runbook.matchAll(/\b[0-9a-f]{64}\b/g))
    if (named !== sha)
      problems.push(
        `${BUILD_RUNBOOK_PATH}: names sha256 ${named}, but ${pinned} OSSL_SHA256=${sha}`,
      );
  // The runbook abbreviates the pin as 8 digits, "...", 7 digits (the nginx source tarball's checksum in it is abbreviated 8 and 6, so it is not the pin).
  for (const [short, head, tail] of runbook.matchAll(/\b([0-9a-f]{8})\.\.\.([0-9a-f]{7})\b/g))
    if (!sha.startsWith(head ?? "") || !sha.endsWith(tail ?? ""))
      problems.push(
        `${BUILD_RUNBOOK_PATH}: abbreviated checksum ${short} does not match OSSL_SHA256=${sha} (${pinned} it)`,
      );
  return problems;
}

export function tlsPolicyProblems(input: TlsPolicyInput): string[] {
  const problems = [
    ...opensslPinProblems(input.buildRunbook, {
      [HARDENING_DOC_PATH]: input.hardeningDoc,
      ...input.buildRouteDocs,
    }),
    ...snippetProblems(input.tlsSnippet, input.hardeningDoc),
    ...Object.entries(input.nginxConfigs).flatMap(([path, text]) =>
      nginxConfigProblems(path, text),
    ),
    ...hstsProblems(WEB_HEADERS_PATH, stripComments(input.webSecurityHeaders)),
    ...hstsProblems(BACKEND_SECURITY_PATH, input.backendSecurityPlugin),
  ];
  const installsSnippet =
    /^\s*install\b.*"\$SOURCE_DIR\/nginx\/chartwarden-tls\.conf".*\/etc\/nginx\/snippets\/chartwarden-tls\.conf/m;
  if (!installsSnippet.test(input.bootstrapScript))
    problems.push(
      `${BOOTSTRAP_PATH}: does not install ${TLS_SNIPPET_PATH} to /etc/nginx/snippets/`,
    );
  return problems;
}

/** The committed files the policy is asserted over (a test mutates a copy of this to plant a violation). */
export function loadTlsPolicyInput(): TlsPolicyInput {
  const read = (path: string): string => readFileSync(join(REPO_ROOT, path), "utf8");
  // Every committed *.conf under deploy/ (not only deploy/production/nginx/), so a vhost filed elsewhere cannot escape the gate.
  const nginxFiles = readdirSync(join(REPO_ROOT, DEPLOY_DIR), { recursive: true })
    .map((f) => `${DEPLOY_DIR}/${String(f).split(sep).join("/")}`)
    .filter((p) => p.endsWith(".conf") && p !== TLS_SNIPPET_PATH);
  return {
    tlsSnippet: read(TLS_SNIPPET_PATH),
    hardeningDoc: read(HARDENING_DOC_PATH),
    nginxConfigs: Object.fromEntries(nginxFiles.map((p) => [p, read(p)])),
    webSecurityHeaders: read(WEB_HEADERS_PATH),
    backendSecurityPlugin: read(BACKEND_SECURITY_PATH),
    bootstrapScript: read(BOOTSTRAP_PATH),
    buildRunbook: read(BUILD_RUNBOOK_PATH),
    buildRouteDocs: Object.fromEntries(BUILD_ROUTE_DOC_PATHS.map((p) => [p, read(p)])),
  };
}

if (import.meta.main) {
  const failures = tlsPolicyProblems(loadTlsPolicyInput());
  if (failures.length > 0) {
    console.error("arch:tls-policy FAILED:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    "arch:tls-policy OK: the TLS snippet matches the documented policy, every committed TLS server includes it, redirects go to https with 308, both HSTS emitters carry at least one year with includeSubDomains, and the pinned OpenSSL version and checksum agree across the build route docs.",
  );
}
