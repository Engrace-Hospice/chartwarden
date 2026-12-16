import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// GAP-185 — the SPA is served by deploy/production/web-nginx.conf with no CSP / frame-ancestors / HSTS /
// nosniff / Referrer-Policy. nginx does NOT inherit add_header from an outer level once a location
// declares its own, so the headers must be (re)included in every location that sets one.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");
const INCLUDE = "include /etc/nginx/snippets/security-headers.conf;";

/** Split the conf into its `location ... { ... }` blocks (no nested blocks inside a location here). */
function locationBlocks(conf: string): { head: string; body: string }[] {
  return [...conf.matchAll(/^\s*location\s+([^{]+)\{([^}]*)\}/gm)].map((m) => ({
    head: (m[1] ?? "").trim(),
    body: m[2] ?? "",
  }));
}

describe("deploy/production SPA security headers (SECURITY_HARDENING §9.6)", () => {
  const snippet = read("deploy/production/web-security-headers.conf");
  const conf = read("deploy/production/web-nginx.conf");

  it("the snippet sets CSP with frame-ancestors, X-Frame-Options, nosniff, Referrer-Policy and HSTS", () => {
    expect(snippet).toMatch(/add_header Content-Security-Policy "[^"]*frame-ancestors 'none'/);
    expect(snippet).toMatch(/add_header Content-Security-Policy "[^"]*script-src 'self'/);
    expect(snippet).not.toMatch(/script-src[^;"]*'unsafe-inline'/);
    expect(snippet).toMatch(/add_header X-Frame-Options "DENY" always;/);
    expect(snippet).toMatch(/add_header X-Content-Type-Options "nosniff" always;/);
    expect(snippet).toMatch(/add_header Referrer-Policy "[^"]+" always;/);
    expect(snippet).toMatch(/add_header Strict-Transport-Security "max-age=\d+[^"]*" always;/);
  });

  it("every header is `always` (so error responses carry it too)", () => {
    for (const line of snippet.split("\n").filter((l) => l.startsWith("add_header"))) {
      expect(line.trimEnd().endsWith("always;")).toBe(true);
    }
  });

  it("the server block includes the snippet", () => {
    const serverLevel = conf.replace(/^\s*location\s+[^{]+\{[^}]*\}/gm, "");
    expect(serverLevel).toContain(INCLUDE);
  });

  it("every location that declares its own add_header re-includes the snippet (no inheritance)", () => {
    const withOwnHeaders = locationBlocks(conf).filter((b) => /\badd_header\b/.test(b.body));
    expect(withOwnHeaders.length).toBeGreaterThan(0);
    for (const block of withOwnHeaders) {
      expect(block.body, `location ${block.head}`).toContain(INCLUDE);
    }
  });

  it("the web image ships the snippet where the conf includes it from", () => {
    const dockerfile = read("Dockerfile.web");
    expect(dockerfile).toContain(
      "COPY deploy/production/web-security-headers.conf /etc/nginx/snippets/security-headers.conf",
    );
  });

  it("the real-environment build can pin img-src/frame-src/connect-src to the storage origin, and the demo default is unchanged", () => {
    const dockerfile = read("Dockerfile.web");
    expect(dockerfile).toContain('ARG CSP_STORAGE_ORIGIN=""');
    // The sed target must exist in the snippet: both directives end in ` https:;`.
    const csp = snippet.match(/Content-Security-Policy "([^"]*)"/)?.[1] ?? "";
    expect(csp).toMatch(/img-src [^;]* https:;/);
    expect(csp).toMatch(/frame-src [^;]* https:;/);
    expect(csp).toMatch(/connect-src [^;]* https:;/);
    expect(read(".github/workflows/release-tenant-web.yml")).toContain(
      "CSP_STORAGE_ORIGIN=https://storage.",
    );
  });

  // The verified upload PUTs the file straight from the browser to the presigned storage URL
  // (documents-api.ts, step 3). `connect-src 'self' wss:` blocked that PUT before it left the browser,
  // so the staff app showed "Failed to fetch" on every upload.
  it("connect-src lets the browser reach the storage origin, and the Dockerfile pin narrows it to that origin", () => {
    const csp = snippet.match(/Content-Security-Policy "([^"]*)"/)?.[1] ?? "";
    const connectSrc = (value: string): string[] =>
      (value.match(/connect-src ([^;]*);/)?.[1] ?? "").split(/\s+/);
    expect(connectSrc(csp)).toContain("https:");
    // The Dockerfile's pin: sed "s# https:;# <origin>;#g" (exact same pattern, so a drift fails here).
    expect(read("Dockerfile.web")).toContain('sed -i "s# https:;# ${CSP_STORAGE_ORIGIN};#g"');
    const pinned = csp.replaceAll(" https:;", " https://storage.example.test;");
    expect(connectSrc(pinned)).toEqual(["'self'", "wss:", "https://storage.example.test"]);
    expect(pinned).not.toContain(" https:;");
  });

  // The shared release passes the plural storage list, which pins img-src/frame-src/connect-src. The telehealth room frames
  // (https://<account>.daily.co, portal-status.ts / telehealth-embed.ts) were allowed by ` https:` before the pin, so the
  // release adds that one origin back to frame-src only.
  it("the shared release pins the plural storage origins and keeps the Daily.co room frames in frame-src only", () => {
    const dockerfile = read("Dockerfile.web");
    const csp = snippet.match(/Content-Security-Policy "([^"]*)"/)?.[1] ?? "";
    expect(dockerfile).toContain('sed -i "s# https:;# ${storage_origins};#g"');
    // The frame-src step is read from the Dockerfile itself, so a drift in its pattern fails here.
    const [, target = "", replacement = ""] =
      dockerfile.match(/sed -i "s#(frame-src[^#]*)#([^#]*)#"/) ?? [];
    expect(target).not.toBe("");
    expect(csp).toContain(target);
    const frameOrigin = "https://*.daily.co";
    const storage = ["https://storage.example.test", "https://storage-two.example.test"];
    const framed = csp.replace(target, replacement.replace("${CSP_FRAME_ORIGINS}", frameOrigin));
    const pinned = framed.replaceAll(" https:;", ` ${storage.join(" ")};`);
    const sources = (directive: string): string[] =>
      (pinned.match(new RegExp(`${directive} ([^;]*);`))?.[1] ?? "").split(/\s+/);
    expect(sources("frame-src")).toEqual(["'self'", "blob:", frameOrigin, ...storage]);
    expect(sources("img-src")).toEqual(["'self'", "data:", "blob:", ...storage]);
    expect(sources("connect-src")).toEqual(["'self'", "wss:", ...storage]);
    expect(pinned).not.toContain(" https:;");
    // The origin is the one the SPAs accept for a room, and only the shared release asks for it.
    expect(read("apps/web/src/modules/31-portal/portal-status.ts")).toContain(
      'endsWith(".daily.co")',
    );
    expect(read("apps/portal/src/screens/telehealth-embed.ts")).toContain(
      'DAILY_HOST_SUFFIX = ".daily.co"',
    );
    const release = read(".github/workflows/deploy.yml");
    expect(release).toContain(
      "CSP_STORAGE_ORIGINS=${{ steps.demo_tenant.outputs.storage_origins }}",
    );
    expect(release).toContain(`CSP_FRAME_ORIGINS=${frameOrigin}`);
    expect(read(".github/workflows/release-tenant-web.yml")).not.toContain("CSP_FRAME_ORIGINS");
  });

  // The Dockerfile's own `check_origin` shell function is run here, so the validation (not only the sed) is covered:
  // storage origins are bare https hosts, the frame list may start with one `*.` label, and nothing else gets through.
  it("check_origin accepts only https hosts, with a single leading wildcard label for frame origins", () => {
    const dockerfile = read("Dockerfile.web");
    const body = dockerfile.match(/check_origin\(\) \{ \\\n([\s\S]*?)\n\s*\}; \\\n/)?.[1] ?? "";
    expect(body).not.toBe("");
    const script = `check_origin() {\n${body.replaceAll(/\s*\\$/gm, "")}\n}\ncheck_origin "$@"`;
    const accepted = (kind: string, origin: string): boolean =>
      spawnSync("sh", ["-c", script, "sh", kind, origin], { encoding: "utf8" }).status === 0;
    for (const origin of [
      "https://storage.chartwarden.cloud",
      "https://storage.wardenx.chartwarden.cloud",
    ]) {
      expect(accepted("storage", origin), origin).toBe(true);
    }
    for (const origin of ["https://*.daily.co", "https://hospice.daily.co"]) {
      expect(accepted("frame", origin), origin).toBe(true);
    }
    const storageRejects = [
      "https://*.daily.co",
      "http://a.example.test",
      "https://example",
      "https://a.example.test/p",
    ];
    for (const origin of storageRejects) expect(accepted("storage", origin), origin).toBe(false);
    const frameRejects = [
      "https://*.co",
      "https://*",
      "https://*.*.daily.co",
      "https://**.daily.co",
      "https://a*.daily.co",
      "https://X.daily.co",
      "https://x.daily.co;x",
      "https://x.daily.co&x",
      "https://x.daily.co#x",
    ];
    for (const origin of frameRejects) expect(accepted("frame", origin), origin).toBe(false);
    // The frame list reaches frame-src through exactly one sed, and that sed targets frame-src.
    const frameSeds = dockerfile
      .split("\n")
      .filter((line) => line.includes("sed -i") && line.includes("${CSP_FRAME_ORIGINS}"));
    expect(frameSeds).toHaveLength(1);
    expect(frameSeds[0]).toContain('sed -i "s#frame-src ');
  });

  // A bare newline inside a quoted RUN script starts a new Dockerfile instruction ("unknown instruction: const") and the web
  // image then fails to build. Every line must be blank, a comment, a continuation, or begin with an instruction.
  it("Dockerfile.web has no line that the Dockerfile parser would read as an unknown instruction", () => {
    const INSTRUCTION =
      /^(FROM|ARG|RUN|COPY|ADD|ENV|WORKDIR|USER|EXPOSE|CMD|ENTRYPOINT|LABEL|HEALTHCHECK|VOLUME|SHELL|STOPSIGNAL|ONBUILD)\b/i;
    const unparsableLines = (text: string): number[] => {
      const bad: number[] = [];
      let continued = false;
      text.split("\n").forEach((line, index) => {
        const trimmed = line.trim();
        if (trimmed === "" || trimmed.startsWith("#")) return;
        if (!continued && !INSTRUCTION.test(trimmed)) bad.push(index + 1);
        continued = trimmed.endsWith("\\");
      });
      return bad;
    };
    expect(unparsableLines("RUN bun -e '\n  const raw = 1;\n'\n")).toEqual([2, 3]);
    expect(unparsableLines("RUN bun -e ' \\\n  const raw = 1; \\\n'\n")).toEqual([]);
    expect(unparsableLines(read("Dockerfile.web"))).toEqual([]);
  });

  it("smoke.sh asserts the headers on the live SPA response", () => {
    const smoke = read("deploy/production/smoke.sh");
    expect(smoke).toContain("content-security-policy:");
    expect(smoke).toContain("strict-transport-security:");
  });
});
