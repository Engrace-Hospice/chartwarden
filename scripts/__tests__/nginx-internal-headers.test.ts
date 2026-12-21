import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The system credential (`INTERNAL_SERVICE_TOKEN`, with the tenant it names in `X-Internal-Org-Id`) is for callers
// inside the deployment. Nothing the public edge forwards to the API may carry either header from a client, so every
// location that proxies to the API replaces both with an empty value (nginx then sends neither upstream).
const NGINX = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "deploy/production/nginx");
const API_UPSTREAM = "proxy_pass http://127.0.0.1:3000;";
const STRIPPED = [
  'proxy_set_header X-Internal-Service-Token "";',
  'proxy_set_header X-Internal-Org-Id "";',
];

const withoutComments = (text: string): string => text.replace(/#.*$/gm, "");

/** The brace-delimited block (or the whole file, for a snippet with no braces) around each proxy to the API. */
function apiProxyBlocks(file: string): string[] {
  const text = withoutComments(readFileSync(join(NGINX, file), "utf8"));
  const blocks: string[] = [];
  for (let at = text.indexOf(API_UPSTREAM); at !== -1; at = text.indexOf(API_UPSTREAM, at + 1)) {
    const open = text.lastIndexOf("{", at);
    const close = text.indexOf("}", at);
    blocks.push(text.slice(open + 1, close === -1 ? text.length : close));
  }
  return blocks;
}

const blocksByFile = readdirSync(NGINX)
  .filter((file) => file.endsWith(".conf"))
  .map((file): [string, string[]] => [file, apiProxyBlocks(file)])
  .filter(([, blocks]) => blocks.length > 0);

describe("deploy/production/nginx: client-supplied internal credentials never reach the API", () => {
  it("finds the API proxy locations (the check below is not vacuous)", () => {
    expect(blocksByFile.map(([file]) => file).sort()).toEqual([
      "chartwarden-backend.conf",
      "chartwarden-frontend.conf",
      "chartwarden-platform-proxy.conf",
      "chartwarden-portal.conf",
      "chartwarden-tenant.conf",
    ]);
    expect(blocksByFile.flatMap(([, blocks]) => blocks).length).toBeGreaterThanOrEqual(5);
  });

  it.each(blocksByFile)(
    "every API location in %s replaces both internal headers",
    (_file, blocks) => {
      for (const block of blocks)
        for (const directive of STRIPPED) expect(block).toContain(directive);
    },
  );
});
