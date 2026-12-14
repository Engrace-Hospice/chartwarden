/**
 * ChartWarden — syntax scan for symmetric-cipher primitives (read by scripts/check-cipher-primitive.ts, ADR-0117).
 *
 * Parses one file with the TypeScript compiler API (syntax only, no type checker, no program) and reports every
 * REFERENCE to a cipher primitive, whatever name it is bound to:
 *   - `createCipheriv` / `createDecipheriv`, the legacy `createCipher` / `createDecipher`, and the `Cipheriv` /
 *     `Decipheriv` classes, taken from `crypto` / `node:crypto` by a named, aliased or `default` import, a namespace
 *     import, `require()` (under any name `createRequire` was bound to, or `module.require`, `import.meta.require`,
 *     `require.call`), `await import()`, `process.getBuiltinModule()`, a destructuring (computed, nested under
 *     `default`, or a `...rest`), a re-export, or an alias of the module object (`const c = crypto; c.createCipheriv`,
 *     `ok ? crypto : other`, `export const c = crypto`);
 *   - the same names read with a string key (`crypto["createCipheriv"]`, a key folded from `const k = "createCipheriv"`,
 *     `"create" + "Cipheriv"` or a template); a key that cannot be folded on a crypto object is `dynamic-member`, and so
 *     is a module specifier that cannot be folded in a `require` / `import()` call (`dynamic-module`);
 *   - WebCrypto `subtle.encrypt` / `decrypt` / `wrapKey` / `unwrapKey` on `crypto.subtle`, a binding or destructuring of
 *     it, or anything whose receiver is named `subtle`; and a `subtle` object stored where this scan cannot follow it (a
 *     class field, an object property, an argument, a return value): `subtle-escape`;
 *   - the module object passed around as a bare value (`helper(crypto)`, `{ crypto }`, `export default crypto`,
 *     `import("node:crypto").then(…)`), which would hide the primitives from the rules above: `module-escape`;
 *   - a third-party cipher library (`cipher-library:<name>`), and the JWE functions of `jose`.
 * A reference is flagged, not only a call: `const f = crypto.createCipheriv` and `.bind` count as uses too.
 * Type-only imports and exports, and type positions (`crypto.KeyObject`, `typeof crypto`), are ignored.
 *
 * WHAT IT CANNOT SEE (named so nobody mistakes the gate for a proof): a module name or key built at run time in a way a
 * `const` string, `+` or a template cannot fold (`require(String.fromCharCode(…))`, a name read from a file or the
 * network), `eval` / `new Function`, `process.binding`, a SubtleCrypto reached through a call (`getSubtle().encrypt`),
 * a primitive reached through code that is not scanned (a dependency, generated code, a Rust or Python sibling, an inline
 * `bun -e` in YAML or package.json), and files this gate does not read (declaration files, extensionless scripts, `.vue`).
 * It reads names, not types, and it stops after MAX_ALIAS_PASSES alias rounds (`alias-limit`, fails closed).
 */
import ts from "@typescript/typescript6";

/** One reference to a cipher primitive: which rule it broke and where. */
export interface PrimitiveHit {
  readonly rule: string;
  readonly line: number;
}

const CRYPTO_MODULES: ReadonlySet<string> = new Set(["crypto", "node:crypto"]);
const MODULE_MODULES: ReadonlySet<string> = new Set(["module", "node:module"]);
const PRIMITIVE_NAMES: ReadonlySet<string> = new Set([
  "createCipheriv",
  "createDecipheriv",
  "createCipher",
  "createDecipher",
  "Cipheriv",
  "Decipheriv",
]);
const SUBTLE_METHODS: ReadonlySet<string> = new Set(["encrypt", "decrypt", "wrapKey", "unwrapKey"]);
const PROMISE_METHODS: ReadonlySet<string> = new Set(["then", "catch", "finally"]);
/** The JWE half of `jose` (its signing half is not encryption and stays allowed). */
const JOSE_ENCRYPTION_EXPORTS: ReadonlySet<string> = new Set([
  "CompactEncrypt",
  "compactDecrypt",
  "FlattenedEncrypt",
  "flattenedDecrypt",
  "GeneralEncrypt",
  "generalDecrypt",
  "EncryptJWT",
  "jwtDecrypt",
]);
/** Third-party packages whose job is symmetric encryption; importing one counts as a cipher use, like a hand-rolled cipher. */
export const CIPHER_LIBRARIES: readonly string[] = [
  "crypto-js",
  "node-forge",
  "@noble/ciphers",
  "tweetnacl",
  "libsodium",
  "libsodium-wrappers",
  "libsodium-wrappers-sumo",
  "sodium-native",
  "aes-js",
  "browserify-aes",
  "crypto-browserify",
  "openpgp",
  "sjcl",
  "@peculiar/webcrypto",
  "@stablelib/aes",
  "@stablelib/chacha20poly1305",
  "@stablelib/xchacha20poly1305",
];

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
/**
 * Text that could contain a primitive: a file without any of it is not parsed. It names every cipher library and
 * the escape forms (`crypto`, `\x63rypto`) that could spell a word it looks for, so an escaped name still gets
 * parsed.
 */
export const PRIMITIVE_HINT: RegExp = new RegExp(
  ["crypto", "ipher", "subtle", "jose", "\\\\[ux]", ...CIPHER_LIBRARIES.map(escapeRegExp)].join(
    "|",
  ),
);

/** The most candidate strings one folded key may carry before it counts as unknowable. */
const MAX_FOLDED = 16;
/** Alias-collection rounds before the scan gives up (a hostile alias chain) and reports `alias-limit`. */
const MAX_ALIAS_PASSES = 256;

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function parse(fileName: string, text: string): ts.SourceFile {
  const kind = fileName.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : fileName.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : /\.[cm]?js$/.test(fileName)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true, kind);
}

function literalOf(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined;
}

/** A wrapper that does not change what the expression underneath is: `(x)`, `await x`, `x as T`, `x!`, `x satisfies T`, `<T>x`. */
function isTransparent(
  node: ts.Node,
): node is ts.Expression & { readonly expression: ts.Expression } {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  );
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (isTransparent(current)) current = current.expression;
  return current;
}

const isLogicalOperator = (kind: ts.SyntaxKind): boolean =>
  kind === ts.SyntaxKind.BarBarToken ||
  kind === ts.SyntaxKind.QuestionQuestionToken ||
  kind === ts.SyntaxKind.AmpersandAmpersandToken;

/** The expressions a value may come from: both arms of `a ? b : c`, both sides of `||` / `??` / `&&`, the end of a comma list. */
function choices(expression: ts.Expression): ts.Expression[] {
  const inner = unwrap(expression);
  if (ts.isConditionalExpression(inner))
    return [...choices(inner.whenTrue), ...choices(inner.whenFalse)];
  if (ts.isBinaryExpression(inner)) {
    const kind = inner.operatorToken.kind;
    if (isLogicalOperator(kind)) return [...choices(inner.left), ...choices(inner.right)];
    if (kind === ts.SyntaxKind.CommaToken) return choices(inner.right);
  }
  return [inner];
}

const libraryOf = (specifier: string): string | undefined =>
  CIPHER_LIBRARIES.find((name) => specifier === name || specifier.startsWith(`${name}/`));

const isJose = (specifier: string): boolean =>
  specifier === "jose" || specifier.startsWith("jose/");

interface Aliases {
  /** Identifiers bound to the crypto module object. */
  readonly modules: Set<string>;
  /** Identifiers bound to a SubtleCrypto. */
  readonly subtles: Set<string>;
  /** Identifiers bound to a `require` function (`const r = createRequire(…)`). */
  readonly requirers: Set<string>;
  /** Local names `createRequire` was imported under. */
  readonly factories: Set<string>;
  /** Every string a variable of this file was given, so `crypto[k]` can be folded (a name bound twice keeps both). */
  readonly constants: Map<string, Set<string>>;
}

function aliasSize(aliases: Aliases): number {
  let total =
    aliases.modules.size + aliases.subtles.size + aliases.requirers.size + aliases.factories.size;
  for (const values of aliases.constants.values()) total += values.size;
  return total;
}

function addValues(aliases: Aliases, name: string, values: readonly string[]): void {
  const known = aliases.constants.get(name) ?? new Set<string>();
  for (const value of values) known.add(value);
  aliases.constants.set(name, known);
}

function product(left: readonly string[], right: readonly string[]): string[] | undefined {
  if (left.length * right.length > MAX_FOLDED) return undefined;
  return left.flatMap((a) => right.map((b) => a + b));
}

/** Every string `node` may evaluate to (a literal, a `+` / template of foldable parts, a `?:` of foldable arms, a known variable), or undefined. */
function foldKeys(aliases: Aliases, node: ts.Expression): string[] | undefined {
  const inner = unwrap(node);
  const literal = literalOf(inner);
  if (literal !== undefined) return [literal];
  if (ts.isIdentifier(inner)) {
    const values = aliases.constants.get(inner.text);
    return values !== undefined && values.size > 0 ? [...values] : undefined;
  }
  if (ts.isConditionalExpression(inner)) {
    const whenTrue = foldKeys(aliases, inner.whenTrue);
    const whenFalse = foldKeys(aliases, inner.whenFalse);
    if (whenTrue === undefined || whenFalse === undefined) return undefined;
    const both = [...new Set([...whenTrue, ...whenFalse])];
    return both.length <= MAX_FOLDED ? both : undefined;
  }
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = foldKeys(aliases, inner.left);
    const right = foldKeys(aliases, inner.right);
    return left !== undefined && right !== undefined ? product(left, right) : undefined;
  }
  if (ts.isTemplateExpression(inner)) {
    let folded: string[] | undefined = [inner.head.text];
    for (const span of inner.templateSpans) {
      const part = foldKeys(aliases, span.expression);
      folded = folded !== undefined && part !== undefined ? product(folded, part) : undefined;
      if (folded === undefined) return undefined;
      folded = folded.map((text) => text + span.literal.text);
    }
    return folded;
  }
  return undefined;
}

type Member = ts.PropertyAccessExpression | ts.ElementAccessExpression;
const isMember = (node: ts.Node): node is Member =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** The names a member access may read: `a.b` is [b], `a["b"]` / `a[k]` the folded keys, undefined when unknowable. */
function memberNames(aliases: Aliases, node: Member): string[] | undefined {
  return ts.isPropertyAccessExpression(node)
    ? [node.name.text]
    : foldKeys(aliases, node.argumentExpression);
}

const memberHas = (aliases: Aliases, node: ts.Expression, name: string): boolean => {
  const inner = unwrap(node);
  return isMember(inner) && (memberNames(aliases, inner)?.includes(name) ?? false);
};

/** `require`, anything bound from `createRequire(…)`, `module.require`, `import.meta.require`, `process.mainModule.require`. */
function isRequirerExpression(aliases: Aliases, expression: ts.Expression): boolean {
  return choices(expression).some((inner) => {
    if (ts.isIdentifier(inner))
      return inner.text === "require" || aliases.requirers.has(inner.text);
    if (isMember(inner)) return memberNames(aliases, inner)?.includes("require") ?? false;
    if (!ts.isCallExpression(inner)) return false;
    const callee = unwrap(inner.expression);
    if (ts.isIdentifier(callee))
      return callee.text === "createRequire" || aliases.factories.has(callee.text);
    return memberHas(aliases, callee, "createRequire");
  });
}

interface LoadCall {
  /** What the module specifier may be; undefined when it cannot be folded. */
  readonly specs: readonly string[] | undefined;
}

/** `require("x")`, `import("x")`, `process.getBuiltinModule("x")`, `require.call(null, "x")`, `createRequire(…)("x")`: what it loads. */
function loadCall(aliases: Aliases, expression: ts.Expression): LoadCall | undefined {
  const call = unwrap(expression);
  if (!ts.isCallExpression(call)) return undefined;
  const callee = unwrap(call.expression);
  let specifier: ts.Expression | undefined;
  if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequirerExpression(aliases, callee)) {
    specifier = call.arguments[0];
  } else if (memberHas(aliases, callee, "getBuiltinModule")) {
    specifier = call.arguments[0];
  } else if (isMember(callee) && isRequirerExpression(aliases, callee.expression)) {
    const method = memberNames(aliases, callee);
    const argument = call.arguments[1];
    if (method?.includes("call")) specifier = argument;
    else if (
      method?.includes("apply") &&
      argument !== undefined &&
      ts.isArrayLiteralExpression(argument)
    ) {
      specifier = argument.elements[0];
    } else return undefined;
  } else {
    return undefined;
  }
  return { specs: specifier === undefined ? [] : foldKeys(aliases, specifier) };
}

function isModuleExpression(aliases: Aliases, expression: ts.Expression): boolean {
  return choices(expression).some((inner) => {
    const loaded = loadCall(aliases, inner);
    if (loaded !== undefined)
      return loaded.specs?.some((spec) => CRYPTO_MODULES.has(spec)) ?? false;
    if (ts.isIdentifier(inner)) return aliases.modules.has(inner.text);
    return (
      isMember(inner) &&
      memberHas(aliases, inner, "default") &&
      isModuleExpression(aliases, inner.expression)
    );
  });
}

function isSubtleExpression(aliases: Aliases, expression: ts.Expression): boolean {
  return choices(expression).some((inner) => {
    if (ts.isIdentifier(inner)) return inner.text === "subtle" || aliases.subtles.has(inner.text);
    return isMember(inner) && (memberNames(aliases, inner)?.includes("subtle") ?? false);
  });
}

/** The keys one binding element reads: `{ a }` is [a], `{ a: b }` [a], `{ ["a"]: b }` / `{ [k]: b }` the folded keys, undefined when unknowable. */
function elementKeys(aliases: Aliases, element: ts.BindingElement): string[] | undefined {
  const key = element.propertyName ?? element.name;
  if (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key))
    return [key.text];
  return ts.isComputedPropertyName(key) ? foldKeys(aliases, key.expression) : undefined;
}

function bindImport(node: ts.ImportDeclaration, aliases: Aliases): void {
  const clause = node.importClause;
  const specifier = literalOf(node.moduleSpecifier);
  if (clause === undefined || clause.isTypeOnly || specifier === undefined) return;
  const named = clause.namedBindings;
  if (MODULE_MODULES.has(specifier) && named && ts.isNamedImports(named)) {
    for (const element of named.elements) {
      if ((element.propertyName ?? element.name).text === "createRequire")
        aliases.factories.add(element.name.text);
    }
  }
  if (!CRYPTO_MODULES.has(specifier)) return;
  if (clause.name) aliases.modules.add(clause.name.text);
  if (named && ts.isNamespaceImport(named)) aliases.modules.add(named.name.text);
  if (named && ts.isNamedImports(named)) {
    for (const element of named.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (!element.isTypeOnly && imported === "default") aliases.modules.add(element.name.text);
      if (!element.isTypeOnly && imported === "subtle") aliases.subtles.add(element.name.text);
    }
  }
}

/** Record what `name` now holds: the strings it may be, and whether it is the crypto module, a SubtleCrypto or a require function. */
function bindValue(aliases: Aliases, name: string, value: ts.Expression): void {
  const folded = foldKeys(aliases, value);
  if (folded !== undefined) addValues(aliases, name, folded);
  if (isModuleExpression(aliases, value)) aliases.modules.add(name);
  if (isSubtleExpression(aliases, value)) aliases.subtles.add(name);
  if (isRequirerExpression(aliases, value)) aliases.requirers.add(name);
}

function bindPattern(
  pattern: ts.ObjectBindingPattern,
  onModule: boolean,
  onSubtle: boolean,
  aliases: Aliases,
): void {
  for (const element of pattern.elements) {
    if (!ts.isIdentifier(element.name)) continue;
    if (element.dotDotDotToken) {
      if (onModule) aliases.modules.add(element.name.text);
      if (onSubtle) aliases.subtles.add(element.name.text);
      continue;
    }
    const keys = elementKeys(aliases, element) ?? [];
    if (onModule && keys.includes("default")) aliases.modules.add(element.name.text);
    if (keys.includes("subtle")) aliases.subtles.add(element.name.text);
  }
}

function bindVariable(node: ts.VariableDeclaration, aliases: Aliases): void {
  const initializer = node.initializer;
  if (initializer === undefined) return;
  if (ts.isIdentifier(node.name)) {
    bindValue(aliases, node.name.text, initializer);
  } else if (ts.isObjectBindingPattern(node.name)) {
    bindPattern(
      node.name,
      isModuleExpression(aliases, initializer),
      isSubtleExpression(aliases, initializer),
      aliases,
    );
  }
}

function bindNode(node: ts.Node, aliases: Aliases): void {
  if (ts.isImportDeclaration(node)) {
    bindImport(node, aliases);
  } else if (ts.isVariableDeclaration(node)) {
    bindVariable(node, aliases);
  } else if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference) &&
    CRYPTO_MODULES.has(literalOf(node.moduleReference.expression) ?? "")
  ) {
    aliases.modules.add(node.name.text);
  } else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(node.left)
  ) {
    bindValue(aliases, node.left.text, node.right);
  }
}

/** Collect what each name is bound to, repeating until an alias-of-an-alias settles; `converged` is false past MAX_ALIAS_PASSES. */
function collectAliases(sourceFile: ts.SourceFile): { aliases: Aliases; converged: boolean } {
  const aliases: Aliases = {
    modules: new Set(),
    subtles: new Set(),
    requirers: new Set(),
    factories: new Set(),
    constants: new Map(),
  };
  let previous = -1;
  for (let pass = 0; pass < MAX_ALIAS_PASSES; pass++) {
    previous = aliasSize(aliases);
    walk(sourceFile, (node) => bindNode(node, aliases));
    if (aliasSize(aliases) === previous) return { aliases, converged: true };
  }
  return { aliases, converged: false };
}

type Report = (node: ts.Node, rule: string) => void;

function flagImport(node: ts.ImportDeclaration, report: Report): void {
  const specifier = literalOf(node.moduleSpecifier);
  if (specifier === undefined || node.importClause?.isTypeOnly) return;
  const library = libraryOf(specifier);
  if (library !== undefined) report(node, `cipher-library:${library}`);
  const named = node.importClause?.namedBindings;
  if (named === undefined || !ts.isNamedImports(named)) return;
  for (const element of named.elements) {
    const imported = (element.propertyName ?? element.name).text;
    if (element.isTypeOnly) continue;
    if (CRYPTO_MODULES.has(specifier) && PRIMITIVE_NAMES.has(imported)) report(element, imported);
    if (isJose(specifier) && JOSE_ENCRYPTION_EXPORTS.has(imported))
      report(element, "cipher-library:jose");
  }
}

function flagExport(node: ts.ExportDeclaration, report: Report): void {
  const specifier = literalOf(node.moduleSpecifier);
  if (specifier === undefined || node.isTypeOnly) return;
  const library = libraryOf(specifier);
  if (library !== undefined) report(node, `cipher-library:${library}`);
  if (!CRYPTO_MODULES.has(specifier)) return;
  const clause = node.exportClause;
  if (clause === undefined || ts.isNamespaceExport(clause)) {
    report(node, "module-escape");
    return;
  }
  for (const element of clause.elements) {
    const exported = (element.propertyName ?? element.name).text;
    if (!element.isTypeOnly && PRIMITIVE_NAMES.has(exported)) report(element, exported);
  }
}

/** The expression with the wrappers and the value-passing operators (`?:` arms, `||` / `??` operands, `&&` right side) around it climbed out of. */
function outermostValue(node: ts.Node): ts.Node {
  let top = node;
  for (;;) {
    const parent = top.parent;
    if (parent === undefined) return top;
    const passesValue =
      isTransparent(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== top) ||
      (ts.isBinaryExpression(parent) &&
        ((isLogicalOperator(parent.operatorToken.kind) &&
          (parent.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken ||
            parent.right === top)) ||
          (parent.operatorToken.kind === ts.SyntaxKind.CommaToken && parent.right === top)));
    if (!passesValue) return top;
    top = parent;
  }
}

function isExportedVariable(declaration: ts.VariableDeclaration): boolean {
  const list = declaration.parent;
  const statement = list.parent;
  return (
    ts.isVariableDeclarationList(list) &&
    ts.isVariableStatement(statement) &&
    (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ??
      false)
  );
}

const COMPARISON_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

/** The value is only tested (`!x`, `x === y`, `if (x)`, `x ? a : b`, `x && y`), so nothing of it flows on. */
function isConsumedAsTest(top: ts.Node, parent: ts.Node): boolean {
  if (ts.isPrefixUnaryExpression(parent)) return true;
  if (ts.isConditionalExpression(parent)) return parent.condition === top;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) {
    return parent.expression === top;
  }
  if (ts.isForStatement(parent)) return parent.condition === top;
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.kind;
  return (
    COMPARISON_OPERATORS.has(operator) ||
    (operator === ts.SyntaxKind.AmpersandAmpersandToken && parent.left === top)
  );
}

/**
 * Where a value flowing out of `node` ends up, for both "module object used as a bare value" and "SubtleCrypto stored
 * where it cannot be followed". Reading a member of it, aliasing it to a variable, using it as the target of an
 * assignment, or naming it in a type or `typeof` is fine; anything else (an argument, a return, an object or class
 * property, an export) lets it escape.
 */
function escapesVia(node: ts.Node): boolean {
  const top = outermostValue(node);
  const parent = top.parent;
  if (
    parent === undefined ||
    ts.isExpressionStatement(parent) ||
    ts.isTypeQueryNode(parent) ||
    ts.isTypeOfExpression(parent) ||
    ts.isQualifiedName(parent) ||
    isConsumedAsTest(top, parent)
  ) {
    return false;
  }
  if (isMember(parent)) return parent.expression !== top;
  if (ts.isVariableDeclaration(parent))
    return parent.initializer !== top || isExportedVariable(parent);
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return !(parent.left === top || (parent.right === top && ts.isIdentifier(parent.left)));
  }
  return true;
}

/** An identifier in a declaration or property-name slot, not a reference to the binding. */
function isNameSlot(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return false;
  const slots = parent as { readonly name?: ts.Node; readonly propertyName?: ts.Node };
  return slots.name === identifier || slots.propertyName === identifier;
}

function flagMember(node: Member, aliases: Aliases, report: Report): void {
  const receiver = node.expression;
  const onModule = isModuleExpression(aliases, receiver);
  const onSubtle = isSubtleExpression(aliases, receiver);
  if (!onModule && !onSubtle) return;
  const names = memberNames(aliases, node);
  if (names === undefined) {
    report(node, "dynamic-member");
    return;
  }
  for (const name of names) {
    if (onModule && PRIMITIVE_NAMES.has(name)) report(node, name);
    else if (onSubtle && SUBTLE_METHODS.has(name)) report(node, `subtle.${name}`);
    else if (onModule && PROMISE_METHODS.has(name) && ts.isCallExpression(unwrap(receiver))) {
      report(node, "module-escape");
    }
  }
}

function flagPattern(
  pattern: ts.ObjectBindingPattern,
  onModule: boolean,
  onSubtle: boolean,
  aliases: Aliases,
  report: Report,
): void {
  for (const element of pattern.elements) {
    if (element.dotDotDotToken) continue;
    const keys = elementKeys(aliases, element);
    if (keys === undefined) {
      report(element, "dynamic-member");
      continue;
    }
    for (const key of keys) {
      if (onModule && PRIMITIVE_NAMES.has(key)) report(element, key);
      if (onSubtle && SUBTLE_METHODS.has(key)) report(element, `subtle.${key}`);
    }
    if (onModule && keys.includes("default") && ts.isObjectBindingPattern(element.name)) {
      flagPattern(element.name, true, false, aliases, report);
    }
  }
}

function flagDestructuring(node: ts.VariableDeclaration, aliases: Aliases, report: Report): void {
  if (!ts.isObjectBindingPattern(node.name) || node.initializer === undefined) return;
  const onModule = isModuleExpression(aliases, node.initializer);
  const onSubtle = isSubtleExpression(aliases, node.initializer);
  if (onModule || onSubtle) flagPattern(node.name, onModule, onSubtle, aliases, report);
}

function flagLoad(node: ts.CallExpression, aliases: Aliases, report: Report): void {
  const loaded = loadCall(aliases, node);
  if (loaded === undefined) return;
  if (loaded.specs === undefined) report(node, "dynamic-module");
  for (const specifier of loaded.specs ?? []) {
    const library = libraryOf(specifier);
    if (library !== undefined) report(node, `cipher-library:${library}`);
    if (CRYPTO_MODULES.has(specifier) && escapesVia(node)) report(node, "module-escape");
  }
}

function flagReference(node: ts.Node, aliases: Aliases, report: Report): void {
  if (ts.isCallExpression(node)) {
    flagLoad(node, aliases, report);
  } else if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  ) {
    const library = libraryOf(literalOf(node.moduleReference.expression) ?? "");
    if (library !== undefined) report(node, `cipher-library:${library}`);
  } else if (ts.isIdentifier(node) && !isNameSlot(node)) {
    if (aliases.modules.has(node.text) && escapesVia(node)) report(node, "module-escape");
    else if ((node.text === "subtle" || aliases.subtles.has(node.text)) && escapesVia(node)) {
      report(node, "subtle-escape");
    }
  } else if (isMember(node)) {
    const names = memberNames(aliases, node) ?? [];
    if (
      names.includes("default") &&
      isModuleExpression(aliases, node.expression) &&
      escapesVia(node)
    ) {
      report(node, "module-escape");
    }
    if (names.includes("subtle") && escapesVia(node)) report(node, "subtle-escape");
  }
}

function flagNode(node: ts.Node, aliases: Aliases, report: Report): void {
  if (ts.isImportDeclaration(node)) flagImport(node, report);
  else if (ts.isExportDeclaration(node)) flagExport(node, report);
  else if (ts.isVariableDeclaration(node)) flagDestructuring(node, aliases, report);
  else if (isMember(node)) flagMember(node, aliases, report);
  flagReference(node, aliases, report);
}

/** Every cipher-primitive reference in `text`, parsed as `fileName` (the extension picks TS, TSX, JS or JSX). Throws on source the parser cannot walk. */
export function scanSource(fileName: string, text: string): PrimitiveHit[] {
  const sourceFile = parse(fileName, text);
  const { aliases, converged } = collectAliases(sourceFile);
  const seen = new Set<string>();
  const hits: PrimitiveHit[] = [];
  const report: Report = (node, rule) => {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    if (!seen.has(`${rule}:${line}`)) {
      seen.add(`${rule}:${line}`);
      hits.push({ rule, line });
    }
  };
  if (!converged) report(sourceFile, "alias-limit");
  walk(sourceFile, (node) => flagNode(node, aliases, report));
  return hits;
}

function loadSpecifier(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return literalOf(node.moduleSpecifier);
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return literalOf(node.moduleReference.expression);
  }
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  const loads =
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === "require") ||
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "require");
  return loads ? literalOf(node.arguments[0]) : undefined;
}

/** The relative module specifiers a file imports, re-exports, requires or dynamically imports (for the test-path check). */
export function relativeImports(fileName: string, text: string): string[] {
  const found: string[] = [];
  walk(parse(fileName, text), (node) => {
    const specifier = loadSpecifier(node);
    if (specifier?.startsWith(".")) found.push(specifier);
  });
  return found;
}
