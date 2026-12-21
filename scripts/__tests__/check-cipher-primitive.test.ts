import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CIPHER_PRIMITIVE_ALLOWLIST,
  type CipherScan,
  SEAL_MODULE_PATH,
  findViolations,
  isTestPath,
  scanCipherPrimitives,
} from "../check-cipher-primitive";
import { CIPHER_PRIMITIVE_BASELINE } from "../cipher-primitive-baseline";
import {
  CIPHER_LIBRARIES,
  PRIMITIVE_HINT,
  relativeImports,
  scanSource,
} from "../lib/cipher-primitive-scan";

const rulesOf = (source: string, fileName = "sample.ts"): string[] =>
  scanSource(fileName, source).map((hit) => hit.rule);

describe("scanSource: a primitive is found however it is reached", () => {
  const detected: ReadonlyArray<readonly [string, string, string]> = [
    ["a named import", `import { createCipheriv } from "node:crypto";`, "createCipheriv"],
    [
      "a named import from bare crypto",
      `import { createDecipheriv } from "crypto";`,
      "createDecipheriv",
    ],
    [
      "an aliased import",
      `import { createCipheriv as make } from "node:crypto";\nmake("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    ["the legacy createCipher", `import { createCipher } from "node:crypto";`, "createCipher"],
    [
      "the legacy createDecipher",
      `import { createDecipher } from "node:crypto";`,
      "createDecipher",
    ],
    [
      "a namespace import",
      `import * as c from "node:crypto";\nc.createDecipheriv("aes-256-gcm", k, n);`,
      "createDecipheriv",
    ],
    [
      "a default import",
      `import crypto from "node:crypto";\ncrypto.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a string-keyed access",
      `import crypto from "node:crypto";\ncrypto["createCipheriv"]("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a key folded from a const",
      `import crypto from "node:crypto";\nconst key = "createCipheriv";\ncrypto[key]("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a key folded from a concatenation",
      `import crypto from "node:crypto";\ncrypto["create" + "Cipheriv"]("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a key folded from a template",
      `import crypto from "node:crypto";\ncrypto[\`create\${"Cipher"}iv\`]("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a destructuring of the module",
      `import crypto from "node:crypto";\nconst { createCipheriv: seal } = crypto;`,
      "createCipheriv",
    ],
    [
      "an alias of an alias",
      `import crypto from "node:crypto";\nconst a = crypto;\nconst b = a;\nb.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a reassigned alias",
      `import crypto from "node:crypto";\nlet c;\nc = crypto;\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a bare function reference",
      `import crypto from "node:crypto";\nconst f = crypto.createCipheriv;`,
      "createCipheriv",
    ],
    [
      "a bound function reference",
      `import crypto from "node:crypto";\nconst f = crypto.createCipheriv.bind(crypto);`,
      "createCipheriv",
    ],
    [
      "a require destructuring",
      `const { createCipheriv } = require("node:crypto");`,
      "createCipheriv",
    ],
    [
      "a require member",
      `require("crypto").createDecipheriv("aes-256-gcm", k, n);`,
      "createDecipheriv",
    ],
    [
      "a required module alias",
      `const c = require("node:crypto");\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a dynamic import destructuring",
      `const { createCipheriv } = await import("node:crypto");`,
      "createCipheriv",
    ],
    [
      "a dynamic import member",
      `(await import("node:crypto")).createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a getBuiltinModule member",
      `process.getBuiltinModule("node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a createRequire member",
      `import { createRequire } from "node:module";\ncreateRequire(import.meta.url)("node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "an import-equals",
      `import c = require("node:crypto");\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    ["a named re-export", `export { createCipheriv } from "node:crypto";`, "createCipheriv"],
    ["a star re-export", `export * from "node:crypto";`, "module-escape"],
    [
      "the module passed as an argument",
      `import crypto from "node:crypto";\nhelper(crypto);`,
      "module-escape",
    ],
    [
      "the module placed in an object",
      `import * as crypto from "node:crypto";\nconst bag = { crypto };`,
      "module-escape",
    ],
    [
      "the module exported as default",
      `import crypto from "node:crypto";\nexport default crypto;`,
      "module-escape",
    ],
    [
      "a promise chain on a dynamic import",
      `import("node:crypto").then((c) => c.createCipheriv("aes-256-gcm", k, n));`,
      "module-escape",
    ],
    [
      "a computed key that cannot be folded",
      `import crypto from "node:crypto";\ncrypto[name]("aes-256-gcm", k, n);`,
      "dynamic-member",
    ],
    [
      "WebCrypto subtle.encrypt",
      `crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);`,
      "subtle.encrypt",
    ],
    [
      "WebCrypto subtle.decrypt",
      `globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);`,
      "subtle.decrypt",
    ],
    [
      "WebCrypto subtle.wrapKey",
      `crypto.subtle.wrapKey("raw", key, wrapping, "AES-KW");`,
      "subtle.wrapKey",
    ],
    [
      "WebCrypto subtle.unwrapKey",
      `crypto.subtle.unwrapKey("raw", data, wrapping, "AES-KW", "AES-GCM", false, ["encrypt"]);`,
      "subtle.unwrapKey",
    ],
    [
      "a subtle destructured from the module",
      `import crypto from "node:crypto";\nconst { subtle } = crypto;\nsubtle.encrypt(alg, key, data);`,
      "subtle.encrypt",
    ],
    [
      "a subtle held in a variable",
      `const s = crypto.subtle;\ns.decrypt(alg, key, data);`,
      "subtle.decrypt",
    ],
    [
      "a subtle from webcrypto",
      `import { webcrypto } from "node:crypto";\nwebcrypto.subtle.encrypt(alg, key, data);`,
      "subtle.encrypt",
    ],
    [
      "a subtle read with a string key",
      `crypto["subtle"]["encrypt"](alg, key, data);`,
      "subtle.encrypt",
    ],
    ["a cipher library import", `import CryptoJS from "crypto-js";`, "cipher-library:crypto-js"],
    [
      "a cipher library subpath import",
      `import { gcm } from "@noble/ciphers/aes";`,
      "cipher-library:@noble/ciphers",
    ],
    [
      "a cipher library require",
      `const forge = require("node-forge");`,
      "cipher-library:node-forge",
    ],
    [
      "a sumo libsodium import",
      `import _sodium from "libsodium-wrappers-sumo";`,
      "cipher-library:libsodium-wrappers-sumo",
    ],
    ["an openpgp import", `import * as openpgp from "openpgp";`, "cipher-library:openpgp"],
    ["an sjcl import", `import sjcl from "sjcl";`, "cipher-library:sjcl"],
    [
      "a browserify-aes import",
      `import aes from "browserify-aes";`,
      "cipher-library:browserify-aes",
    ],
    [
      "a webcrypto polyfill import",
      `import { Crypto } from "@peculiar/webcrypto";`,
      "cipher-library:@peculiar/webcrypto",
    ],
    ["a jose JWE function", `import { CompactEncrypt } from "jose";`, "cipher-library:jose"],
    [
      "a jose JWE function from a subpath",
      `import { compactDecrypt as open } from "jose/jwe/compact/decrypt";\nimport { jwtDecrypt } from "jose";`,
      "cipher-library:jose",
    ],
    [
      "a default-as import of the module",
      `import { default as c } from "node:crypto";\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a default key destructured from a dynamic import",
      `const { default: c } = await import("node:crypto");\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a member read through .default",
      `import c from "node:crypto";\nc.default.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a primitive destructured below .default",
      `const { default: { createCipheriv } } = await import("node:crypto");`,
      "createCipheriv",
    ],
    [
      "a computed destructuring key folded from a const",
      `import crypto from "node:crypto";\nconst k = "createCipheriv";\nconst { [k]: make } = crypto;`,
      "createCipheriv",
    ],
    [
      "a computed destructuring key that cannot be folded",
      `import crypto from "node:crypto";\nconst { [name]: make } = crypto;`,
      "dynamic-member",
    ],
    [
      "a rest binding of the module",
      `import crypto from "node:crypto";\nconst { randomBytes, ...rest } = crypto;\nrest.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a createRequire function bound to another name",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nload("node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a createRequire imported under another name",
      `import { createRequire as cr } from "node:module";\ncr(import.meta.url)("crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "createRequire reached through the module namespace",
      `import Module from "node:module";\nModule.createRequire(import.meta.url)("crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "module.require",
      `module.require("node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "import.meta.require",
      `import.meta.require("node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "process.mainModule.require",
      `process.mainModule.require("node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "require.call",
      `require.call(null, "node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "getBuiltinModule read with a string key",
      `process["getBuiltinModule"]("node:crypto").createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a module specifier folded from a const",
      `const m = "node:crypto";\nconst c = await import(m);\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "a module specifier that cannot be folded",
      `const c = require(pick());\nc.createCipheriv("aes-256-gcm", k, n);\n// crypto`,
      "dynamic-module",
    ],
    [
      "the module chosen by a conditional",
      `import crypto from "node:crypto";\nconst c = ok ? crypto : other;\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "the module aliased by a logical expression",
      `import crypto from "node:crypto";\nconst c = maybe ?? crypto;\nc.createCipheriv("aes-256-gcm", k, n);`,
      "createCipheriv",
    ],
    [
      "the module exported under another name",
      `import crypto from "node:crypto";\nexport const nodeCrypto = crypto;`,
      "module-escape",
    ],
    [
      "the module exported by an export clause",
      `import crypto from "node:crypto";\nconst c = crypto;\nexport { c };`,
      "module-escape",
    ],
    [
      "the module stored on a class field",
      `import crypto from "node:crypto";\nclass Holder { c = crypto; }`,
      "module-escape",
    ],
    [
      "the module assigned to a member",
      `import crypto from "node:crypto";\nholder.c = crypto;`,
      "module-escape",
    ],
    [
      "a constant bound twice keeps both values",
      `import crypto from "node:crypto";\nconst k = "randomBytes";\nfunction f() { const k = "createCipheriv"; return crypto[k]("aes-256-gcm", a, b); }`,
      "createCipheriv",
    ],
    [
      "a subtle method destructured",
      `const { encrypt } = crypto.subtle;\nencrypt(alg, key, data);`,
      "subtle.encrypt",
    ],
    [
      "a subtle destructured with a computed key",
      `const { ["decrypt"]: open } = crypto.subtle;`,
      "subtle.decrypt",
    ],
    [
      "a subtle read through a folded string key",
      `crypto["sub" + "tle"].encrypt(alg, key, data);`,
      "subtle.encrypt",
    ],
    [
      "a subtle read through a const key",
      `const p = "subtle";\ncrypto[p].encrypt(alg, key, data);`,
      "subtle.encrypt",
    ],
    [
      "a subtle chosen by a conditional",
      `const s = ok ? crypto.subtle : other;\ns.encrypt(alg, key, data);`,
      "subtle.encrypt",
    ],
    ["a subtle stored on a class field", `class Holder { s = crypto.subtle; }`, "subtle-escape"],
    ["a subtle stored in an object", `const bag = { s: crypto.subtle };`, "subtle-escape"],
    ["a subtle passed as an argument", `use(crypto.subtle);`, "subtle-escape"],
    [
      "a subtle returned from a function",
      `const get = () => { return crypto.subtle; };`,
      "subtle-escape",
    ],
    ["a subtle held in an exported variable", `export const s = crypto.subtle;`, "subtle-escape"],
  ];

  it.each(detected)("flags %s", (_label, source, rule) => {
    // Arrange: the source above. Act:
    const rules = rulesOf(source);

    // Assert
    expect(rules).toContain(rule);
  });

  it("reports the line the reference is on", () => {
    // Arrange
    const source = `import crypto from "node:crypto";\n\nconst unrelated = 1;\ncrypto.createCipheriv("aes-256-gcm", k, n);\n`;

    // Act
    const hits = scanSource("sample.ts", source);

    // Assert
    expect(hits).toEqual([{ rule: "createCipheriv", line: 4 }]);
  });

  it("reads JavaScript and CommonJS files by their extension", () => {
    // Arrange
    const source = `const c = require("crypto");\nc.createCipheriv("aes-256-gcm", k, n);`;

    // Act / Assert
    expect(rulesOf(source, "legacy.cjs")).toEqual(["createCipheriv"]);
    expect(rulesOf(source, "legacy.js")).toEqual(["createCipheriv"]);
  });

  it("reads TSX files", () => {
    // Arrange
    const source = `import { createCipheriv } from "node:crypto";\nexport const View = () => <div />;`;

    // Act / Assert
    expect(rulesOf(source, "view.tsx")).toEqual(["createCipheriv"]);
  });
});

describe("scanSource: ordinary crypto use and look-alikes are left alone", () => {
  const clean: ReadonlyArray<readonly [string, string]> = [
    [
      "hashing and randomness from the module",
      `import { createHash, randomBytes, createHmac } from "node:crypto";\ncreateHash("sha256");\nrandomBytes(12);`,
    ],
    [
      "a namespace used only for non-cipher members",
      `import crypto from "node:crypto";\ncrypto.randomUUID();\ncrypto.timingSafeEqual(a, b);`,
    ],
    [
      "a module alias assigned to another binding",
      `import crypto from "node:crypto";\nconst alias = crypto;\nalias.randomBytes(8);`,
    ],
    ["subtle.digest", `await crypto.subtle.digest("SHA-256", data);`],
    [
      "subtle.sign and verify",
      `await crypto.subtle.sign("HMAC", key, data);\nawait crypto.subtle.verify("HMAC", key, sig, data);`,
    ],
    ["a local function that shares the name", `function createCipheriv() {}\ncreateCipheriv();`],
    [
      "a method of an unrelated object",
      `const widget = makeWidget();\nwidget.createCipheriv();\nwidget.encrypt();`,
    ],
    [
      "a comment that names a primitive",
      `// createCipheriv is banned here\n/* crypto.subtle.encrypt */\nexport const x = 1;`,
    ],
    [
      "a string that names a primitive",
      `export const note = "createCipheriv";\nexport const code = "crypto.subtle.encrypt";`,
    ],
    [
      "a type-only import of a cipher class",
      `import type { Cipheriv } from "node:crypto";\nexport type C = Cipheriv;`,
    ],
    [
      "a type-only named import",
      `import { type Decipheriv, randomBytes } from "node:crypto";\nrandomBytes(4);`,
    ],
    ["a type-only re-export", `export type { Cipheriv } from "node:crypto";`],
    ["typeof the module", `import crypto from "node:crypto";\nexport type Crypto = typeof crypto;`],
    ["a different package that shares a prefix", `import { x } from "crypto-js-not-a-cipher";`],
    [
      "a type named through the module (qualified name)",
      `import crypto from "node:crypto";\nexport function f(key: crypto.KeyObject): crypto.CipherGCM | undefined { return undefined; }`,
    ],
    [
      "typeof a cipher function in a type position",
      `import crypto from "node:crypto";\nexport type Make = typeof crypto.createCipheriv;`,
    ],
    [
      "typeof the module in an expression",
      `import crypto from "node:crypto";\nexport const kind = typeof crypto;`,
    ],
    [
      "a module alias reassigned to a variable",
      `import crypto from "node:crypto";\nlet c: typeof crypto;\nc = crypto;\nc.randomBytes(8);`,
    ],
    [
      "jose signing",
      `import { SignJWT, jwtVerify } from "jose";\nexport const sign = () => new SignJWT({});`,
    ],
    [
      "subtle used for digest and sign through an alias",
      `const s = crypto.subtle;\nawait s.digest("SHA-256", data);\nawait s.sign("HMAC", key, data);`,
    ],
    [
      "a subtle that is only tested for presence",
      `if (!globalThis.crypto?.subtle) return null;\nconst s = typeof crypto !== "undefined" ? crypto.subtle : undefined;\nif (s === undefined) throw new Error("none");\nif (s) await s.digest("SHA-256", data);\nconst ok = s && s.digest;`,
    ],
    [
      "a module that is only tested for presence",
      `import crypto from "node:crypto";\nif (!crypto) throw new Error("none");\nconst same = crypto === other;`,
    ],
    [
      "a dynamic import of an unrelated module",
      `const mod = await import("./local-module");\nexport const x = mod.default;`,
    ],
    ["a require of another builtin", `const fs = require("node:fs");\nfs.readFileSync("x");`],
    ["require.resolve", `const where = require.resolve("node:crypto");\nexport const w = where;`],
  ];

  it.each(clean)("does not flag %s", (_label, source) => {
    // Arrange: the source above. Act:
    const hits = scanSource("sample.ts", source);

    // Assert
    expect(hits).toEqual([]);
  });
});

describe("relativeImports", () => {
  it("lists relative imports, re-exports, requires and dynamic imports, not package specifiers", () => {
    // Arrange
    const source = [
      `import a from "./a";`,
      `export { b } from "../b";`,
      `const c = require("./c");`,
      `const d = await import("./d");`,
      `import e from "node:crypto";`,
      `import f from "@chartwarden/shared";`,
    ].join("\n");

    // Act
    const found = relativeImports("sample.ts", source);

    // Assert
    expect(found).toEqual(["./a", "../b", "./c", "./d"]);
  });
});

describe("isTestPath", () => {
  it.each([
    ["packages/shared/__tests__/seal-envelope.test.ts", true],
    ["apps/backend/__tests__/_crypto-label-oracle.ts", true],
    ["apps/web/src/Foo.test.tsx", true],
    ["apps/backend/src/foo.test.mts", true],
    ["apps/backend/src/__tests__ish/cipher.ts", false],
    ["apps/backend/src/my__tests__/cipher.ts", false],
    ["apps/backend/src/cipher.testing.ts", false],
    ["apps/backend/src/cipher-test.ts", false],
    ["apps/backend/src/tests/cipher.ts", false],
    ["apps/backend/src/__tests__.ts", false],
  ])("treats %s as test=%s", (path, expected) => {
    expect(isTestPath(path)).toBe(expected);
  });
});

function scanOf(overrides: Partial<CipherScan> = {}): CipherScan {
  return {
    uses: new Map(),
    hiddenTestImports: [],
    unscannable: new Map(),
    sealModuleFound: true,
    ...overrides,
  };
}
const useAt = (file: string): CipherScan["uses"] =>
  new Map([[file, [{ rule: "createCipheriv", line: 7 }]]]);

describe("findViolations", () => {
  it("fails a new file that uses a primitive and says where", () => {
    // Arrange
    const scan = scanOf({ uses: useAt("apps/backend/src/new-cipher.ts") });

    // Act
    const violations = findViolations(scan, {}, {});

    // Assert
    expect(violations).toEqual([
      {
        kind: "new-use",
        file: "apps/backend/src/new-cipher.ts",
        hits: [{ rule: "createCipheriv", line: 7 }],
      },
    ]);
  });

  it("passes a baselined file", () => {
    // Arrange
    const file = "apps/backend/src/old-cipher.ts";
    const baseline = { [file]: "pending migration" };

    // Act
    const violations = findViolations(scanOf({ uses: useAt(file) }), baseline, {});

    // Assert
    expect(violations).toEqual([]);
  });

  it("fails a baseline entry whose file no longer uses a primitive", () => {
    // Arrange
    const baseline = { "apps/backend/src/migrated.ts": "pending migration" };

    // Act
    const violations = findViolations(scanOf(), baseline, {});

    // Assert
    expect(violations).toEqual([{ kind: "stale-baseline", file: "apps/backend/src/migrated.ts" }]);
  });

  it("passes an allowlisted file", () => {
    // Arrange
    const file = "apps/backend/src/kek.ts";
    const allowlist = { [file]: "platform key wrap" };

    // Act
    const violations = findViolations(scanOf({ uses: useAt(file) }), {}, allowlist);

    // Assert
    expect(violations).toEqual([]);
  });

  it("fails an allowlist entry whose file no longer uses a primitive", () => {
    // Arrange
    const allowlist = { "apps/backend/src/kek.ts": "platform key wrap" };

    // Act
    const violations = findViolations(scanOf(), {}, allowlist);

    // Assert
    expect(violations).toEqual([{ kind: "stale-allowlist", file: "apps/backend/src/kek.ts" }]);
  });

  it("fails an entry with an empty reason in either list", () => {
    // Arrange
    const baseline = { "a.ts": "  " };
    const allowlist = { "b.ts": "" };
    const scan = scanOf({ uses: new Map([...useAt("a.ts"), ...useAt("b.ts")]) });

    // Act
    const violations = findViolations(scan, baseline, allowlist);

    // Assert
    expect(violations).toEqual([
      { kind: "without-reason", file: "a.ts", list: "baseline" },
      { kind: "without-reason", file: "b.ts", list: "allowlist" },
    ]);
  });

  it("fails a file that is in both lists", () => {
    // Arrange
    const file = "apps/backend/src/both.ts";

    // Act
    const violations = findViolations(
      scanOf({ uses: useAt(file) }),
      { [file]: "pending" },
      { [file]: "fixed by an RFC" },
    );

    // Assert
    expect(violations).toEqual([{ kind: "baseline-allowlist-overlap", file }]);
  });

  it("fails a production file that imports a test-path file that uses a primitive", () => {
    // Arrange
    const scan = scanOf({
      hiddenTestImports: [{ file: "src/prod.ts", imported: "src/__tests__/cipher.ts" }],
    });

    // Act
    const violations = findViolations(scan, {}, {});

    // Assert
    expect(violations).toEqual([
      { kind: "hidden-test-import", file: "src/prod.ts", imported: "src/__tests__/cipher.ts" },
    ]);
  });

  it("fails a file the parser could not read", () => {
    // Arrange
    const scan = scanOf({
      unscannable: new Map([["src/deep.ts", "Maximum call stack size exceeded"]]),
    });

    // Act
    const violations = findViolations(scan, {}, {});

    // Assert
    expect(violations).toEqual([
      { kind: "unscannable", file: "src/deep.ts", reason: "Maximum call stack size exceeded" },
    ]);
  });

  it("fails when the seal module is missing from the scanned tree", () => {
    // Arrange / Act
    const violations = findViolations(scanOf({ sealModuleFound: false }), {}, {});

    // Assert
    expect(violations).toEqual([{ kind: "seal-module-missing" }]);
  });
});

describe("scanCipherPrimitives on a throwaway tree", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** A throwaway tree; `git: true` makes it a git work tree (nothing is added, so only ignore rules apply). */
  function tree(files: Readonly<Record<string, string>>, options: { git?: boolean } = {}): string {
    const root = mkdtempSync(join(tmpdir(), "cipher-gate-"));
    roots.push(root);
    if (options.git) execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  }
  const CIPHER = `import { createCipheriv } from "node:crypto";\nexport const seal = () => createCipheriv("aes-256-gcm", k, n);\n`;
  const SEAL = { [SEAL_MODULE_PATH]: CIPHER };

  it("exempts the seal module", () => {
    // Arrange
    const root = tree(SEAL);

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect(scan.sealModuleFound).toBe(true);
    expect([...scan.uses.keys()]).toEqual([]);
    expect(findViolations(scan, {}, {})).toEqual([]);
  });

  it("does not exempt another file of the seal module's package", () => {
    // Arrange
    const root = tree({ ...SEAL, "packages/shared/src/crypto/other.ts": CIPHER });

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect([...scan.uses.keys()]).toEqual(["packages/shared/src/crypto/other.ts"]);
  });

  it("reports a new non-test file with its line", () => {
    // Arrange
    const root = tree({ ...SEAL, "apps/backend/src/new-cipher.ts": CIPHER });

    // Act
    const violations = findViolations(scanCipherPrimitives(root), {}, {});

    // Assert
    expect(violations).toEqual([
      {
        kind: "new-use",
        file: "apps/backend/src/new-cipher.ts",
        hits: [{ rule: "createCipheriv", line: 1 }],
      },
    ]);
  });

  it("finds an aliased use in a file the baseline does not name", () => {
    // Arrange
    const aliased = `import { createCipheriv as mk } from "node:crypto";\nmk("aes-256-gcm", k, n);\n`;
    const root = tree({ ...SEAL, "packages/x/src/aliased.ts": aliased });

    // Act
    const violations = findViolations(scanCipherPrimitives(root), {}, {});

    // Assert
    expect(violations.map((violation) => violation.kind)).toEqual(["new-use"]);
  });

  it("ignores test files, files under __tests__, declaration files and node_modules", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/src/foo.test.ts": CIPHER,
      "apps/backend/__tests__/helper.ts": CIPHER,
      "apps/backend/src/types.d.ts": CIPHER,
      "node_modules/pkg/index.js": CIPHER,
    });

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect([...scan.uses.keys()]).toEqual([]);
  });

  const BUILD_LIKE_DIRS = [
    "coverage",
    "build",
    "dist",
    "target",
    "venv",
    ".venv",
    ".turbo",
    "graphify-out",
  ] as const;

  it.each([
    ["a plain directory tree", false],
    ["a git work tree", true],
  ])(
    "reads a source directory that only shares its name with a build output (%s)",
    (_label, git) => {
      // Arrange
      const files = Object.fromEntries(
        BUILD_LIKE_DIRS.map((dir) => [`apps/backend/src/${dir}/cipher.ts`, CIPHER]),
      );
      const root = tree({ ...SEAL, ...files }, { git });

      // Act
      const scan = scanCipherPrimitives(root);

      // Assert
      expect([...scan.uses.keys()].sort()).toEqual(
        BUILD_LIKE_DIRS.map((dir) => `apps/backend/src/${dir}/cipher.ts`).sort(),
      );
    },
  );

  it("leaves out what .gitignore names, and nothing else, in a git work tree", () => {
    // Arrange
    const root = tree(
      {
        ...SEAL,
        ".gitignore": "/packages/x/dist/\nnode_modules/\n",
        "packages/x/dist/out.js": CIPHER,
        "node_modules/pkg/index.js": CIPHER,
        "packages/x/src/kept.ts": CIPHER,
      },
      { git: true },
    );

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect([...scan.uses.keys()]).toEqual(["packages/x/src/kept.ts"]);
  });

  it("skips a dangling symlink instead of crashing", () => {
    // Arrange
    const root = tree(
      { ...SEAL, "apps/backend/src/real.ts": "export const x = 1;\n" },
      { git: true },
    );
    symlinkSync("does-not-exist.ts", join(root, "apps/backend/src/dangling.ts"));

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect([...scan.uses.keys()]).toEqual([]);
    expect([...scan.unscannable.keys()]).toEqual([]);
  });

  it("parses a file whose crypto import is spelled with escapes", () => {
    // Arrange
    const spelled =
      'import { createCipheriv } from "\\x63rypto";\ncreateCipheriv("aes-256-gcm", k, n);\n';
    const root = tree({ ...SEAL, "apps/backend/src/escaped.ts": spelled });

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect([...scan.uses.keys()]).toEqual(["apps/backend/src/escaped.ts"]);
  });

  it("fails a file the parser cannot walk instead of passing it", () => {
    // Arrange
    const nesting = 60_000;
    const deep = `// crypto\nexport const x = ${"[".repeat(nesting)}${"]".repeat(nesting)};\n`;
    const root = tree({ ...SEAL, "apps/backend/src/deep.ts": deep });

    // Act
    const violations = findViolations(scanCipherPrimitives(root), {}, {});

    // Assert
    expect(violations.map((violation) => violation.kind)).toEqual(["unscannable"]);
  });

  it("scans a non-test file whose path only looks like a test path", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/src/__tests__ish/cipher.ts": CIPHER,
      "apps/backend/src/cipher.testing.ts": CIPHER,
      "apps/backend/src/tests/cipher.ts": CIPHER,
    });

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect([...scan.uses.keys()].sort()).toEqual([
      "apps/backend/src/__tests__ish/cipher.ts",
      "apps/backend/src/cipher.testing.ts",
      "apps/backend/src/tests/cipher.ts",
    ]);
  });

  it("fails a production file that imports a primitive-using file from __tests__", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/__tests__/cipher-helper.ts": CIPHER,
      "apps/backend/src/prod.ts": `import { seal } from "../__tests__/cipher-helper";\nexport const x = seal;\n`,
    });

    // Act
    const violations = findViolations(scanCipherPrimitives(root), {}, {});

    // Assert
    expect(violations).toEqual([
      {
        kind: "hidden-test-import",
        file: "apps/backend/src/prod.ts",
        imported: "apps/backend/__tests__/cipher-helper.ts",
      },
    ]);
  });

  it("lets a test import a primitive-using test helper", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/__tests__/cipher-helper.ts": CIPHER,
      "apps/backend/__tests__/uses-helper.test.ts": `import { seal } from "./cipher-helper";\nseal();\n`,
    });

    // Act
    const violations = findViolations(scanCipherPrimitives(root), {}, {});

    // Assert
    expect(violations).toEqual([]);
  });

  it("does not mistake a production file that imports a clean __tests__ helper", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/__tests__/clean-helper.ts": `export const x = 1;\n`,
      "apps/backend/src/prod.ts": `import { x } from "../__tests__/clean-helper";\nexport const y = x;\n`,
    });

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect(scan.hiddenTestImports).toEqual([]);
  });

  it("follows a barrel that re-exports a primitive-using test helper", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/__tests__/cipher-helper.ts": CIPHER,
      "apps/backend/__tests__/barrel.ts": `export * from "./cipher-helper";\n`,
      "apps/backend/src/prod.ts": `import { seal } from "../__tests__/barrel";\nexport const x = seal;\n`,
    });

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect(scan.hiddenTestImports).toEqual([
      { file: "apps/backend/src/prod.ts", imported: "apps/backend/__tests__/barrel.ts" },
    ]);
  });

  it("follows import-equals, require and import() into a test helper", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/__tests__/cipher-helper.ts": CIPHER,
      "apps/backend/src/equals.ts": `import h = require("../__tests__/cipher-helper");\nexport const x = h;\n`,
      "apps/backend/src/required.ts": `const h = require("../__tests__/cipher-helper");\nexport const x = h;\n`,
      "apps/backend/src/lazy.ts": `export const x = () => import("../__tests__/cipher-helper");\n`,
    });

    // Act
    const files = scanCipherPrimitives(root).hiddenTestImports.map((entry) => entry.file);

    // Assert
    expect(files.sort()).toEqual([
      "apps/backend/src/equals.ts",
      "apps/backend/src/lazy.ts",
      "apps/backend/src/required.ts",
    ]);
  });

  it("reports every primitive-using test helper a file imports, not the first one", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/__tests__/one.ts": CIPHER,
      "apps/backend/__tests__/two.ts": CIPHER,
      "apps/backend/__tests__/clean.ts": `export const y = 1;\n`,
      "apps/backend/src/prod.ts": [
        `import { y } from "../__tests__/clean";`,
        `import { seal as a } from "../__tests__/one";`,
        `import { seal as b } from "../__tests__/two";`,
        `export const z = [y, a, b];`,
      ].join("\n"),
    });

    // Act
    const imported = scanCipherPrimitives(root).hiddenTestImports.map((entry) => entry.imported);

    // Assert
    expect(imported.sort()).toEqual([
      "apps/backend/__tests__/one.ts",
      "apps/backend/__tests__/two.ts",
    ]);
  });

  it("terminates on an import cycle between test helpers", () => {
    // Arrange
    const root = tree({
      ...SEAL,
      "apps/backend/__tests__/a.ts": `import "./b";\nexport const a = 1;\n`,
      "apps/backend/__tests__/b.ts": `import "./a";\nexport const b = 1;\n`,
      "apps/backend/src/prod.ts": `import { a } from "../__tests__/a";\nexport const x = a;\n`,
    });

    // Act
    const scan = scanCipherPrimitives(root);

    // Assert
    expect(scan.hiddenTestImports).toEqual([]);
  });
});

describe("scanSource: limits that fail closed", () => {
  it("reports alias-limit when an alias chain is longer than the scan will follow", () => {
    // Arrange: a1 = a2, a2 = a3, ... aN = crypto, written in the order that needs one pass per link.
    const links = 300;
    const chain = Array.from({ length: links }, (_unused, index) =>
      index === links - 1 ? `const a${index} = crypto;` : `const a${index} = a${index + 1};`,
    );
    const source = [`import crypto from "node:crypto";`, ...chain].join("\n");

    // Act
    const rules = rulesOf(source);

    // Assert
    expect(rules).toContain("alias-limit");
  });

  it("still follows a long but reasonable alias chain", () => {
    // Arrange
    const links = 40;
    const chain = Array.from({ length: links }, (_unused, index) =>
      index === links - 1 ? `const a${index} = crypto;` : `const a${index} = a${index + 1};`,
    );
    const source = [
      `import crypto from "node:crypto";`,
      ...chain,
      `a0.createCipheriv("aes-256-gcm", k, n);`,
    ].join("\n");

    // Act
    const rules = rulesOf(source);

    // Assert
    expect(rules).toEqual(["createCipheriv"]);
  });
});

describe("the real repository", () => {
  it("is clean, and the lists name exactly the files that use a primitive", () => {
    // Arrange / Act
    const scan = scanCipherPrimitives();

    // Assert
    expect(findViolations(scan)).toEqual([]);
    expect([...scan.uses.keys()].sort()).toEqual(
      [
        ...Object.keys(CIPHER_PRIMITIVE_BASELINE),
        ...Object.keys(CIPHER_PRIMITIVE_ALLOWLIST),
      ].sort(),
    );
    expect(scan.sealModuleFound).toBe(true);
  }, 120_000);

  it("keeps the two documented allowlisted uses", () => {
    expect(Object.keys(CIPHER_PRIMITIVE_ALLOWLIST).sort()).toEqual([
      "apps/backend/src/bootstrap/tenant-kek.ts",
      "packages/messaging/src/dispatch/web-push-transport.ts",
    ]);
  });

  it("never grows the baseline past the ciphers that existed when the gate landed", () => {
    // A ratchet: a new cipher goes through the seal module, not onto this list. Lower the ceiling as entries go.
    const BASELINE_CEILING = 29;

    expect(Object.keys(CIPHER_PRIMITIVE_BASELINE).length).toBeLessThanOrEqual(BASELINE_CEILING);
  });

  it("prefilters on text that every cipher library name and every escape form contains", () => {
    for (const library of CIPHER_LIBRARIES) expect(PRIMITIVE_HINT.test(library)).toBe(true);
    expect(PRIMITIVE_HINT.test('import "\\x63rypto"')).toBe(true);
    expect(PRIMITIVE_HINT.test('import "\\u0063rypto"')).toBe(true);
    expect(PRIMITIVE_HINT.test("export const x = 1;")).toBe(false);
  });
});
