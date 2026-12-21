#!/usr/bin/env bun
/**
 * ChartWarden — cipher primitive gate (ADR-0117)
 * ---------------------------------------------------------------------------
 * Symmetric encryption at rest goes through ONE module: `sealEnvelope` / `openEnvelope` in
 * `packages/shared/src/crypto/seal-envelope.ts` (AES-256-GCM, random 96-bit nonce, 128-bit tag, a required
 * authenticated context). This gate stops a new hand-rolled cipher appearing next to it.
 *
 * WHAT IT CHECKS. Every non-test JS/TS file in the repo is parsed (TypeScript compiler API, syntax only; the rules
 * and what they cannot see are in `scripts/lib/cipher-primitive-scan.ts`). A file that references `createCipheriv` /
 * `createDecipheriv` / the legacy `createCipher` / `createDecipher`, WebCrypto `subtle.encrypt` / `decrypt` /
 * `wrapKey` / `unwrapKey`, a cipher library, or the crypto module as a bare value, under ANY alias, fails unless it is
 *   - the seal module itself (exempt);
 *   - in `CIPHER_PRIMITIVE_ALLOWLIST` below, WITH a reason: a use the seal module is not meant to replace
 *     (the platform key-wrapping key, a wire format fixed by an RFC); or
 *   - in `scripts/cipher-primitive-baseline.ts`, WITH a reason: a cipher that predates the seal module and is
 *     waiting for its migration.
 * The baseline is a ratchet. A new file fails; an entry whose file no longer uses a primitive (or no longer
 * exists) fails as stale until it is deleted, so the list only shrinks. An allowlist entry is held to the same
 * rule. Both lists record FILES: a listed file that adds a second cipher stays green until it migrates.
 *
 * WHICH FILES. The files git tracks plus the untracked ones it does not ignore (`git ls-files --cached --others
 * --exclude-standard`), so a directory that merely SHARES A NAME with a build output (`src/coverage/`, `src/build/`)
 * is read. Where there is no `.git`, or git fails, it walks the tree and skips only `node_modules` and `.git`. Read:
 * `.js .jsx .ts .tsx .mjs .cjs .mts .cts`. Not read: declaration files, extensionless scripts, `.vue`, and code
 * inside a string (`bun -e` in a workflow or package.json).
 *
 * TEST FILES are not scanned for the rule: a file whose basename has `.test.` before its extension, or any
 * file under a `__tests__` directory. A production file cannot hide there: a non-test file that imports, re-exports
 * or requires (by relative path, `import x = require`, `import.meta.require` included) a test-path file that uses a
 * primitive, directly or through other test-path files, fails as `hidden-test-import`. A bare package specifier
 * that points into another package's `__tests__`, and a specifier built at run time, are not followed.
 *
 * A file the parser cannot walk (a nesting deep enough to overflow it) fails as `unscannable`, never passes.
 *
 * Run:  bun run arch:cipher-primitive   (in `arch:fitness`);  add `--list` to print every file that uses one.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CIPHER_PRIMITIVE_BASELINE } from "./cipher-primitive-baseline";
import {
  PRIMITIVE_HINT,
  type PrimitiveHit,
  relativeImports,
  scanSource,
} from "./lib/cipher-primitive-scan";
import { walkFiles } from "./lib/gate-scan";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The one module allowed to call the primitives (repo-relative). A gate that cannot find it fails. */
export const SEAL_MODULE_PATH = "packages/shared/src/crypto/seal-envelope.ts";

/**
 * Uses the seal module is not meant to replace. Each needs a REASON. Not a migration target: an entry goes
 * only when the use itself goes away (an entry whose file no longer uses a primitive fails as stale).
 */
export const CIPHER_PRIMITIVE_ALLOWLIST: Readonly<Record<string, string>> = {
  "apps/backend/src/bootstrap/tenant-kek.ts":
    "wraps the per-tenant data keys under the platform KEK (ADR-0045); the seal module's keys come from it, so it cannot depend on it.",
  "packages/messaging/src/dispatch/web-push-transport.ts":
    "Web Push payload encryption is aes-128-gcm in the RFC 8291 / RFC 8188 wire format, fixed by the push services; it is a transport, not encryption at rest.",
};

/** Skipped by the no-git fallback walk only; the git listing already leaves out what `.gitignore` names. */
const FALLBACK_SKIP_DIRS = ["node_modules", ".git"];
const GIT_LIST_MAX_BUFFER = 256 * 1024 * 1024;
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
/** Text that could import a test-path file (`\u`/`\x` escapes could spell the path); only those files have their imports read. */
const TEST_IMPORT_HINT = /__tests__|\.test|\\[ux]/;

export interface HiddenTestImport {
  /** The non-test file. */
  readonly file: string;
  /** The test-path file it imports. */
  readonly imported: string;
}

export interface CipherScan {
  /** Non-test, non-exempt files that use a primitive, with where. */
  readonly uses: ReadonlyMap<string, readonly PrimitiveHit[]>;
  /** Non-test files that import a test-path file which, itself or through other test-path files, uses a primitive. */
  readonly hiddenTestImports: readonly HiddenTestImport[];
  /** Files the parser could not walk: `file → reason`. */
  readonly unscannable: ReadonlyMap<string, string>;
  /** Did the seal module exist in the scanned tree? */
  readonly sealModuleFound: boolean;
}

export type Violation =
  | { readonly kind: "new-use"; readonly file: string; readonly hits: readonly PrimitiveHit[] }
  | { readonly kind: "stale-baseline"; readonly file: string }
  | { readonly kind: "stale-allowlist"; readonly file: string }
  | {
      readonly kind: "without-reason";
      readonly file: string;
      readonly list: "baseline" | "allowlist";
    }
  | { readonly kind: "baseline-allowlist-overlap"; readonly file: string }
  | { readonly kind: "hidden-test-import"; readonly file: string; readonly imported: string }
  | { readonly kind: "unscannable"; readonly file: string; readonly reason: string }
  | { readonly kind: "seal-module-missing" };

/** Is this repo-relative path a test file (exempt from the rule)? */
export function isTestPath(path: string): boolean {
  return TEST_FILE.test(posix.basename(path)) || path.split("/").includes("__tests__");
}

const toPosix = (path: string): string => path.split(sep).join("/");
const withoutExtension = (path: string): string => path.replace(/\.[cm]?[jt]sx?$/, "");
const isSourceName = (name: string): boolean =>
  SOURCE_FILE.test(name) && !DECLARATION_FILE.test(name);
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Tracked plus untracked-and-not-ignored paths, or undefined when there is no usable git here. */
function gitFiles(root: string): string[] | undefined {
  if (!existsSync(join(root, ".git"))) return undefined;
  try {
    const listing = execFileSync(
      "git",
      ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { encoding: "utf8", maxBuffer: GIT_LIST_MAX_BUFFER, stdio: ["ignore", "pipe", "ignore"] },
    );
    return listing.split("\0").filter((path) => path.length > 0);
  } catch {
    return undefined; // git missing or broken: the fallback walk reads a superset, so this fails closed.
  }
}

/** A listed path that is gone (deleted but still tracked), a dangling symlink or a submodule is not a file to read. */
function isReadableFile(root: string, file: string): boolean {
  try {
    return statSync(join(root, file)).isFile();
  } catch {
    return false;
  }
}

function sourceFiles(root: string): string[] {
  const listed = gitFiles(root);
  if (listed !== undefined) {
    return listed.filter((file) => isSourceName(file) && isReadableFile(root, file)).map(toPosix);
  }
  return walkFiles(".", { base: root, skipDirs: FALLBACK_SKIP_DIRS, include: isSourceName }).map(
    toPosix,
  );
}

interface HiddenImportInput {
  readonly root: string;
  /** Non-test file → its relative import specifiers. */
  readonly candidates: ReadonlyMap<string, readonly string[]>;
  readonly testFiles: ReadonlySet<string>;
  /** Test-path files that use a primitive. */
  readonly testUses: ReadonlySet<string>;
  readonly unscannable: Map<string, string>;
}

function stemIndex(files: ReadonlySet<string>): Map<string, string[]> {
  const byStem = new Map<string, string[]>();
  for (const path of files) {
    const stem = withoutExtension(path);
    byStem.set(stem, [...(byStem.get(stem) ?? []), path]);
  }
  return byStem;
}

function findHiddenTestImports(input: HiddenImportInput): HiddenTestImport[] {
  const byStem = stemIndex(input.testFiles);
  const resolve = (from: string, specifier: string): string[] => {
    const stem = withoutExtension(posix.join(posix.dirname(from), specifier));
    return byStem.get(stem) ?? byStem.get(posix.join(stem, "index")) ?? [];
  };
  const importsOfTest = new Map<string, string[]>();
  const testImports = (file: string): string[] => {
    const known = importsOfTest.get(file);
    if (known !== undefined) return known;
    let targets: string[] = [];
    try {
      const specifiers = relativeImports(file, readFileSync(join(input.root, file), "utf8"));
      targets = specifiers.flatMap((specifier) => resolve(file, specifier));
    } catch (error) {
      input.unscannable.set(file, messageOf(error));
    }
    importsOfTest.set(file, targets);
    return targets;
  };
  const reachesPrimitive = (start: string): boolean => {
    const seen = new Set<string>();
    const pending = [start];
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      if (input.testUses.has(file)) return true;
      pending.push(...testImports(file));
    }
    return false;
  };
  const found: HiddenTestImport[] = [];
  for (const [file, specifiers] of input.candidates) {
    const imported = new Set(specifiers.flatMap((specifier) => resolve(file, specifier)));
    for (const target of imported)
      if (reachesPrimitive(target)) found.push({ file, imported: target });
  }
  return found;
}

export function scanCipherPrimitives(root: string = REPO_ROOT): CipherScan {
  const uses = new Map<string, PrimitiveHit[]>();
  const unscannable = new Map<string, string>();
  const testFiles = new Set<string>();
  const testUses = new Set<string>();
  const candidates = new Map<string, string[]>();
  let sealModuleFound = false;
  for (const file of sourceFiles(root)) {
    const test = isTestPath(file);
    const exempt = file === SEAL_MODULE_PATH;
    if (test) testFiles.add(file);
    if (exempt) sealModuleFound = true;
    const text = readFileSync(join(root, file), "utf8");
    try {
      const hits = !exempt && PRIMITIVE_HINT.test(text) ? scanSource(file, text) : [];
      if (hits.length > 0) test ? testUses.add(file) : uses.set(file, hits);
      if (!test && TEST_IMPORT_HINT.test(text)) candidates.set(file, relativeImports(file, text));
    } catch (error) {
      unscannable.set(file, messageOf(error));
    }
  }
  const hiddenTestImports = findHiddenTestImports({
    root,
    candidates,
    testFiles,
    testUses,
    unscannable,
  });
  return { uses, hiddenTestImports, unscannable, sealModuleFound };
}

export function findViolations(
  scan: CipherScan,
  baseline: Readonly<Record<string, string>> = CIPHER_PRIMITIVE_BASELINE,
  allowlist: Readonly<Record<string, string>> = CIPHER_PRIMITIVE_ALLOWLIST,
): Violation[] {
  const out: Violation[] = [];
  if (!scan.sealModuleFound) out.push({ kind: "seal-module-missing" });
  for (const [file, hits] of scan.uses) {
    if (!Object.hasOwn(baseline, file) && !Object.hasOwn(allowlist, file)) {
      out.push({ kind: "new-use", file, hits });
    }
  }
  for (const [file, reason] of Object.entries(baseline)) {
    if (reason.trim().length === 0) out.push({ kind: "without-reason", file, list: "baseline" });
    if (Object.hasOwn(allowlist, file)) out.push({ kind: "baseline-allowlist-overlap", file });
    else if (!scan.uses.has(file)) out.push({ kind: "stale-baseline", file });
  }
  for (const [file, reason] of Object.entries(allowlist)) {
    if (reason.trim().length === 0) out.push({ kind: "without-reason", file, list: "allowlist" });
    if (!scan.uses.has(file)) out.push({ kind: "stale-allowlist", file });
  }
  for (const { file, imported } of scan.hiddenTestImports) {
    out.push({ kind: "hidden-test-import", file, imported });
  }
  for (const [file, reason] of scan.unscannable) out.push({ kind: "unscannable", file, reason });
  return out;
}

const NEW_USE_FIX =
  "use sealEnvelope/openEnvelope from @chartwarden/shared (ADR-0117); a use it cannot cover goes in CIPHER_PRIMITIVE_ALLOWLIST with a reason.";

function explain(violation: Violation): string[] {
  switch (violation.kind) {
    case "new-use":
      return [
        ...violation.hits.map((hit) => `  ${violation.file}:${hit.line} ${hit.rule}`),
        `      ${NEW_USE_FIX}`,
      ];
    case "stale-baseline":
      return [
        `  ${violation.file} is baselined but no longer uses a primitive: delete its entry from scripts/cipher-primitive-baseline.ts.`,
      ];
    case "stale-allowlist":
      return [
        `  ${violation.file} is allowlisted but no longer uses a primitive: delete its entry from CIPHER_PRIMITIVE_ALLOWLIST.`,
      ];
    case "without-reason":
      return [`  ${violation.file} is in the ${violation.list} without a reason.`];
    case "baseline-allowlist-overlap":
      return [`  ${violation.file} is in both the baseline and the allowlist: keep one.`];
    case "hidden-test-import":
      return [
        `  ${violation.file} imports ${violation.imported}, a test-path file that uses a primitive: move that code out of the test path, under the rule.`,
      ];
    case "unscannable":
      return [
        `  ${violation.file} could not be parsed (${violation.reason}): a file the gate cannot read is a file it cannot clear.`,
      ];
    case "seal-module-missing":
      return [`  ${SEAL_MODULE_PATH} was not found: the gate exempts exactly that path.`];
  }
}

function printList(scan: CipherScan): void {
  const rows = [...scan.uses].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [file, hits] of rows) {
    const group = Object.hasOwn(CIPHER_PRIMITIVE_ALLOWLIST, file)
      ? "allowlist"
      : Object.hasOwn(CIPHER_PRIMITIVE_BASELINE, file)
        ? "baseline"
        : "NEW";
    console.log(`${group}\t${file}\t${[...new Set(hits.map((hit) => hit.rule))].join(",")}`);
  }
}

function main(): never {
  const scan = scanCipherPrimitives();
  if (process.argv.includes("--list")) {
    printList(scan);
    process.exit(0);
  }
  const violations = findViolations(scan);
  console.log(
    `Cipher primitives: ${scan.uses.size} file(s) · ${Object.keys(CIPHER_PRIMITIVE_BASELINE).length} baselined · ${Object.keys(CIPHER_PRIMITIVE_ALLOWLIST).length} allowlisted`,
  );
  if (violations.length === 0) {
    console.log(
      "✔ no cipher primitive outside the seal module, the allowlist and the shrinking baseline",
    );
    process.exit(0);
  }
  console.error(`\n✖ ${violations.length} cipher primitive violation(s):\n`);
  for (const violation of violations) {
    for (const line of explain(violation)) console.error(line);
  }
  process.exit(1);
}

if (import.meta.main) main();
