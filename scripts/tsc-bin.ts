// The path of TypeScript 7's `tsc` launcher, resolved from the `typescript` package itself.
//
// Do not spawn a bare `tsc`. The compiler-API scripts and tests import `@typescript/typescript6`,
// which depends on typescript@6, and that copy ships a `tsc` bin too: under bun 1.3.5 it won the
// `node_modules/.bin/tsc` link, so a bare `tsc` silently ran TypeScript 6. Resolving the package
// directory ignores the `.bin` link, so `tsc -b` always runs the native compiler.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export function resolveTscBin(): string {
  const manifest = createRequire(import.meta.url).resolve("typescript/package.json");
  return join(dirname(manifest), "bin", "tsc");
}
