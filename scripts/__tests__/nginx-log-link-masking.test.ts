import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { maskPathTokens } from "../../apps/backend/src/bootstrap/plugins/logger";

// Access logs name the route that was hit, never a one-time link value. The shared `chartwarden_phi_safe`
// format (host vhosts AND the web container, which installs the same file) logs a normalised path in which
// the link segment of invitation / password-set routes is the placeholder `:token`. The text checks below
// always run; the second block proves the same on a REAL nginx (nginx:stable in Docker) and is skipped when
// Docker or the image is unavailable. The container is always removed afterwards. Synthetic values only.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");
const NGINX_DIR = join(ROOT, "deploy/production/nginx");
const SEGMENT = "SYNTHLINKSEGMENT0001";

describe("chartwarden_phi_safe log format (text)", () => {
  const conf = read("deploy/production/nginx/chartwarden-log-format.conf");
  const formatBody = conf.match(/^log_format\s+chartwarden_phi_safe\s+([^;]*);/m)?.[1] ?? "";

  // The format may only log these variables. Anything that carries the raw request target or a
  // header that echoes it ($request, $request_uri, $args, $http_referer, $http_cookie ...) must be
  // added here deliberately, with its own masking.
  const ALLOWED = new Set([
    "remote_addr",
    "time_local",
    "request_method",
    "chartwarden_logged_uri",
    "server_protocol",
    "status",
    "body_bytes_sent",
    "http_user_agent",
    "request_time",
    // The negotiated TLS protocol and cipher: connection properties, no request content.
    "ssl_protocol",
    "ssl_cipher",
  ]);

  it("logs the masked path variable and no raw request target or Referer", () => {
    expect(formatBody).not.toBe("");
    const used = [...formatBody.matchAll(/\$([a-z_]+)/g)].map((m) => m[1] ?? "");
    expect(used).toContain("chartwarden_logged_uri");
    expect(used.filter((name) => !ALLOWED.has(name))).toEqual([]);
  });

  it("derives the masked path from the normalised $uri", () => {
    expect(conf).toMatch(/^map\s+\$uri\s+\$chartwarden_logged_uri\s*\{/m);
  });
});

// The web server's map and the application logger mask the same paths. The map is read out of the config
// file and applied here with the same regular expression, so a change to either side that the other does
// not follow fails this test.
describe("nginx map and the request logger agree", () => {
  const conf = read("deploy/production/nginx/chartwarden-log-format.conf");
  const entry = conf.match(/^\s*"~\*([^"]+)"\s+"([^"]+)";/m);
  const pattern = new RegExp(entry?.[1] ?? "(?!)", "i");
  const template = (entry?.[2] ?? "").replace(/\$\{(\w+)\}/g, "$<$1>");
  const nginxMask = (uri: string): string => uri.replace(pattern, template);

  const corpus = [
    `/invite/${SEGMENT}`,
    `/invite/${SEGMENT}/`,
    `/tenant-invite/${SEGMENT}`,
    `/INVITE/${SEGMENT}`,
    `/reset-password/${SEGMENT}`,
    `/api/auth/reset-password/${SEGMENT}`,
    `/api/v1/invitations/${SEGMENT}`,
    `/api/v1/invitations/acceptable`,
    `/api/v1/public/tenant-invitations/${SEGMENT}/accept`,
    `/api/v1/public/signup-intents/${SEGMENT}/verify-email`,
    `/invite/${SEGMENT}/x\ny`,
    "/api/v1/invitations/accept",
    "/api/v1/invitations/accept/",
    "/api/v1/invitations/",
    "/api/auth/reset-password",
    "/reset-password",
    "/invite",
    "/api/v1/patients",
    "/health",
  ];

  it("reads the map entry out of the config file", () => {
    expect(entry).not.toBeNull();
    expect(template).toBe("$<cw_link_prefix>:token$<cw_link_rest>");
  });

  it.each(corpus)("masks %j the same way on both sides", (path) => {
    expect(maskPathTokens(path)).toBe(nginxMask(path));
  });
});

describe("web container access log (text)", () => {
  const conf = read("deploy/production/web-nginx.conf");
  const dockerfile = read("Dockerfile.web");

  it("sets its own access_log with the shared format, never the image default", () => {
    const directives = [...conf.matchAll(/^\s*access_log\s+([^;]+);/gm)].map((m) => m[1] ?? "");
    expect(directives.length).toBeGreaterThan(0);
    for (const directive of directives) {
      expect(directive).toMatch(/\bchartwarden_phi_safe\s*$/);
    }
    expect(conf).not.toMatch(/access_log[^;]*\b(main|combined)\b/);
  });

  it("the image installs the shared log format file before default.conf is read", () => {
    const destination = "/etc/nginx/conf.d/00-chartwarden-log-format.conf";
    expect(dockerfile).toContain(
      `COPY deploy/production/nginx/chartwarden-log-format.conf ${destination}`,
    );
    // nginx reads conf.d/*.conf in name order, and the format must exist before the server block names it.
    expect(basename(destination) < "default.conf").toBe(true);
  });
});

const IMAGE = "nginx:stable";
const NAME = `cw-log-mask-test-${process.pid}`;
const docker = (...args: string[]) =>
  spawnSync("docker", args, { encoding: "utf8", timeout: 120_000 });
const dockerReady = (): boolean =>
  docker("info").status === 0 &&
  (docker("image", "inspect", IMAGE).status === 0 || docker("pull", "-q", IMAGE).status === 0);

const HAVE_DOCKER = dockerReady();
let edgeBase = "";
const HOST = "app.chartwarden.cloud";

async function hit(path: string, method = "GET", headers: Record<string, string> = {}) {
  const res = await fetch(`${edgeBase}${path}`, {
    method,
    redirect: "manual",
    headers: { host: HOST, ...headers },
  });
  await res.arrayBuffer();
  return res.status;
}

/**
 * Host-style vhost access log (a file) and web-container access log (the container's stdout), read back
 * from the container. nginx's own `error_log` (stderr) is a different sink with a fixed format that the
 * `log_format` cannot change, so it is deliberately not read here.
 */
function readLogs(): { edge: string; web: string } {
  const edge = docker("exec", NAME, "cat", "/var/log/nginx/chartwarden-frontend.access.log");
  const logs = docker("logs", NAME);
  return { edge: edge.stdout, web: logs.stdout };
}

describe.skipIf(!HAVE_DOCKER)("link segments are masked in access logs on a real nginx", () => {
  beforeAll(async () => {
    // One container: the host vhost on :80 proxies `/` to the web server on :8080 (as in production), so
    // a single request lands in both logs.
    const run = docker(
      "run",
      "-d",
      "--name",
      NAME,
      "-p",
      "127.0.0.1::80",
      "-v",
      `${NGINX_DIR}/chartwarden-maintenance.conf:/etc/nginx/snippets/chartwarden-maintenance.conf:ro`,
      "-v",
      `${NGINX_DIR}/chartwarden-log-format.conf:/etc/nginx/conf.d/00-log-format.conf:ro`,
      "-v",
      `${NGINX_DIR}/chartwarden-frontend.conf:/etc/nginx/conf.d/default.conf:ro`,
      "-v",
      `${join(ROOT, "deploy/production/web-nginx.conf")}:/etc/nginx/conf.d/web.conf:ro`,
      "-v",
      `${join(ROOT, "deploy/production/web-security-headers.conf")}:/etc/nginx/snippets/security-headers.conf:ro`,
      IMAGE,
    );
    expect(run.status, run.stderr).toBe(0);
    const port = docker("port", NAME, "80/tcp").stdout.trim().split(":").pop();
    edgeBase = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 50; i += 1) {
      try {
        await hit("/");
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const paths = [
      `/invite/${SEGMENT}?step=1`,
      `/tenant-invite/${SEGMENT}`,
      `/INVITE/${SEGMENT}`,
      `/reset-password/${SEGMENT}?callbackURL=%2Fdone`,
      `/api/v1/invitations/${SEGMENT}`,
      `/api/v1/%69nvitations/${SEGMENT}`,
      `/invite/${SEGMENT}/x%0Ay`,
      `/api/auth/reset-password/${SEGMENT}?callbackURL=%2Fdone`,
      `/api/v1/invitations/accept`,
      `/api/v1/patients`,
    ];
    for (const path of paths) {
      await hit(path, "GET", { referer: `https://${HOST}/invite/${SEGMENT}?step=1` });
    }
    await hit(`/api/v1/public/tenant-invitations/${SEGMENT}/accept`, "POST");
  }, 180_000);

  afterAll(() => {
    docker("rm", "-f", NAME);
  });

  it("the config is valid", () => {
    expect(docker("exec", NAME, "nginx", "-t").status).toBe(0);
  });

  it("the host vhost log keeps the route and drops the link segment", () => {
    const { edge } = readLogs();
    expect(edge).not.toContain(SEGMENT);
    expect(edge).toContain('"GET /invite/:token HTTP/1.1"');
    expect(edge).toContain('"GET /tenant-invite/:token HTTP/1.1"');
    expect(edge).toContain('"GET /INVITE/:token HTTP/1.1"');
    expect(edge).toContain('"GET /reset-password/:token HTTP/1.1"');
    expect(edge).toContain('"GET /api/v1/invitations/:token HTTP/1.1"');
    expect(edge).toContain('"GET /api/auth/reset-password/:token HTTP/1.1"');
    expect(edge).toContain('"POST /api/v1/public/tenant-invitations/:token/accept HTTP/1.1"');
  });

  it("an encoded spelling of the prefix is masked too", () => {
    const { edge } = readLogs();
    expect(edge).not.toContain("%69nvitations");
    expect(edge.match(/"GET \/api\/v1\/invitations\/:token HTTP\/1\.1"/g)?.length).toBe(2);
  });

  it("masks the segment when the rest of the path holds an encoded line break", () => {
    const { edge } = readLogs();
    expect(edge).toContain('"GET /invite/:token/x\\x0Ay HTTP/1.1"');
  });

  it("routes that carry no link value are logged as before", () => {
    const { edge } = readLogs();
    expect(edge).toContain('"GET /api/v1/invitations/accept HTTP/1.1"');
    expect(edge).toContain('"GET /api/v1/patients HTTP/1.1"');
  });

  it("neither log has a query string or a Referer", () => {
    const { edge, web } = readLogs();
    for (const log of [edge, web]) {
      expect(log).not.toContain("callbackURL");
      expect(log).not.toContain("step=1");
      expect(log).not.toContain("https://app.chartwarden.cloud/invite");
    }
  });

  it("the web container's own log uses the same format, not the image default", () => {
    const { web } = readLogs();
    expect(web).not.toContain(SEGMENT);
    // The image default (`main`) puts `"GET /path HTTP/1.1" <status> <bytes> "<referer>"` on one line and
    // starts with `<addr> - <user> [<time>]`; the shared format has no `- <user>` field and ends in rt=.
    const accessLines = web.split("\n").filter((line) => /"(GET|POST) \S+ HTTP\/1\.1"/.test(line));
    expect(accessLines.length).toBeGreaterThan(0);
    for (const line of accessLines) {
      expect(line).toMatch(/ - \[[^\]]+\] "/);
      expect(line).toMatch(/ rt=\d/);
    }
  });
});
