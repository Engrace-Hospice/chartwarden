// CW-TX-01 live: handshake the committed edge TLS policy against a REAL nginx, in private containers on loopback only.
//
// `arch:tls-policy` proves the committed files say the documented thing; this proves nginx, loaded with those exact files,
// does it on the wire: TLS 1.3 by default, TLS 1.2 fallback with only the documented suites, TLS 1.1 / 1.0 and every other
// TLS 1.2 suite refused, the legacy-host http and https redirects are 308 to https, and the SPA nginx emits HSTS on every
// response (404 included).
//
// A refusal only proves something if the probe COULD have connected. So every "refused" assertion is paired with a control:
// a deliberately permissive nginx (TLS 1.0 to 1.3, every suite, security level 0, throwaway certificates) that the same probe,
// with the same options, must connect to. If the probe cannot speak TLS 1.0 on this machine the control fails loudly instead
// of every negative assertion passing for the wrong reason.
//
// Reading the TLS 1.1 / 1.0 refusals: the policy's suites are all AEAD, which TLS 1.1 and earlier cannot negotiate, so those
// refusals are the effect of `ssl_protocols` and `ssl_ciphers` together; the `ssl_protocols` line on its own is held by
// `arch:tls-policy`.
//
// Key exchange (`ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1`): the last describe block proves the pinned image's nginx
// runs on OpenSSL 3.5+ (the hybrid group needs it, and the suite FAILS rather than skips if the image is ever older), that
// `nginx -t` accepts the committed policy while an unknown group name makes it refuse (what a host on an older OpenSSL does),
// that classical-only clients still connect over X25519 / prime256v1, and that an OpenSSL 3.5 `s_client`, installed with
// `apk add openssl` INSIDE the container (the image ships no CLI; this needs network), negotiates X25519MLKEM768. OpenSSL 3.5's
// DEFAULT group list already contains the hybrid group, so each hybrid/classical claim is paired with a control that would
// differ if the committed line were not in effect: an explicit classical-only server refuses a hybrid-only client, and a
// client offering only secp384r1 (an OpenSSL default the explicit list drops) is refused by the policy and accepted by the
// permissive nginx.
//
// Needs docker and the `openssl` CLI. Probes 127.0.0.1 ports of its own containers only; never an external host. The
// certificates are generated per run in a temp directory and removed afterwards; nothing here is a secret.
// Run: `bun run test:tls-edge:live` (CI job "TLS edge live"). Skipped unless CHARTWARDEN_TLS_LIVE=1, which the script sets.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentedCipherSuites } from "../check-tls-policy";

const LIVE = process.env.CHARTWARDEN_TLS_LIVE === "1";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");
const DEPLOY = join(ROOT, "deploy", "production");

/** nginx 1.29 on Alpine's OpenSSL 3: the same major line as the web image. Pinned by digest like compose.yml's images. */
const IMAGE =
  "nginx:1.29-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de";
const READY_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 10_000;
const LEGACY_REDIRECTS = [
  { from: "wardenx.chartwarden.cloud", to: "https://app.chartwarden.cloud" },
  { from: "be082026.wardenx.chartwarden.cloud", to: "https://api.chartwarden.cloud" },
  { from: "storage.wardenx.chartwarden.cloud", to: "https://storage.chartwarden.cloud" },
];

type CertKind = "rsa" | "ec";
/** TLS 1.2 suites the policy must refuse: ECDHE + AEAD but unlisted, CBC, and no forward secrecy. */
const DENIED_SUITES: Readonly<Record<CertKind, readonly string[]>> = {
  rsa: [
    "ECDHE-RSA-AES128-GCM-SHA256",
    "ECDHE-RSA-AES256-SHA384",
    "AES256-GCM-SHA384",
    "AES128-SHA",
  ],
  ec: ["ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-ECDSA-AES256-SHA384"],
};

type ProbeResult =
  | {
      readonly ok: true;
      readonly protocol: string;
      readonly cipher: string;
      /** The key-exchange group the handshake used, as the client reports it (e.g. X25519). */
      readonly group: string;
    }
  | { readonly ok: false; readonly error: string };
interface Mount {
  readonly host: string;
  readonly container: string;
}
interface Cert {
  readonly cert: string;
  readonly key: string;
}

const run = (cmd: string, ...args: string[]): string =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function mintCert(dir: string, kind: CertKind): Cert {
  const cert = join(dir, `${kind}.crt`);
  const key = join(dir, `${kind}.key`);
  const names = [...LEGACY_REDIRECTS.map((r) => r.from), "probe.example.test"];
  const keyArgs =
    kind === "rsa"
      ? ["-newkey", "rsa:2048"]
      : ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"];
  run(
    "openssl",
    ...["req", "-x509", "-nodes", "-days", "1", "-subj", "/CN=wardenx.chartwarden.cloud"],
    ...["-addext", `subjectAltName=${names.map((n) => `DNS:${n}`).join(",")}`],
    ...keyArgs,
    ...["-keyout", key, "-out", cert],
  );
  return { cert, key };
}

/** Handshake with explicit protocol bounds and TLS 1.2 suites; resolves instead of throwing so refusals can be asserted. */
function probe(opts: {
  port: number;
  min: tls.SecureVersion;
  max: tls.SecureVersion;
  ciphers?: string;
  /** Key-exchange groups the client offers (Node's `ecdhCurve`); Node 22 cannot offer the hybrid group. */
  ecdhCurve?: string;
  ca: string[];
}): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: "127.0.0.1",
      port: opts.port,
      servername: "wardenx.chartwarden.cloud",
      minVersion: opts.min,
      maxVersion: opts.max,
      ...(opts.ciphers === undefined ? {} : { ciphers: opts.ciphers }),
      ...(opts.ecdhCurve === undefined ? {} : { ecdhCurve: opts.ecdhCurve }),
      ca: opts.ca,
    });
    socket.setTimeout(PROBE_TIMEOUT_MS, () => {
      socket.destroy();
      resolve({ ok: false, error: "probe timed out" });
    });
    socket.once("secureConnect", () => {
      const ephemeral = socket.getEphemeralKeyInfo() as { name?: string } | null;
      resolve({
        ok: true,
        protocol: socket.getProtocol() ?? "",
        cipher: socket.getCipher().name,
        group: ephemeral?.name ?? "",
      });
      socket.end();
    });
    socket.once("error", (err) => resolve({ ok: false, error: err.message }));
  });
}

interface Reply {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
}

function get(opts: { port: number; host: string; path: string; ca?: string[] }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const settle = (res: http.IncomingMessage): void => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, headers: res.headers });
    };
    const common = {
      host: "127.0.0.1",
      port: opts.port,
      path: opts.path,
      headers: { Host: opts.host },
    };
    const req =
      opts.ca === undefined
        ? http.get(common, settle)
        : https.get({ ...common, servername: opts.host, ca: opts.ca }, settle);
    req.setTimeout(PROBE_TIMEOUT_MS, () => req.destroy(new Error("request timed out")));
    req.once("error", reject);
  });
}

const containerName = (label: string): string => `cw-tls-live-${process.pid}-${label}`;
const INSTALL_TIMEOUT_MS = 120_000;
const EDGE_HOST = "wardenx.chartwarden.cloud";
/** Where the legacy-host mounts put the certificate inside the rsa edge container (self-signed, so it is its own CA). */
const EDGE_CERT_IN_CONTAINER = `/etc/letsencrypt/live/${EDGE_HOST}/fullchain.pem`;
const CLASSICAL_CERT_IN_CONTAINER = "/certs/ec.crt";

interface ExecResult {
  readonly status: number;
  /** stdout and stderr together: nginx and openssl print their verdicts on stderr. */
  readonly output: string;
}

/** `docker exec` into one of this suite's containers; stdin is closed at once so `s_client` exits after the handshake. */
function execIn(container: string, ...args: string[]): ExecResult {
  const r = spawnSync("docker", ["exec", container, ...args], {
    encoding: "utf8",
    input: "",
    timeout: INSTALL_TIMEOUT_MS,
  });
  return { status: r.status ?? -1, output: `${r.stdout}${r.stderr}` };
}

/** True for OpenSSL 3.5 or newer, the first release that knows X25519MLKEM768. */
function isOpenssl35OrNewer(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > 3 || (major === 3 && minor >= 5);
}

const withOpensslCli = new Set<string>();
/** The pinned nginx image ships libssl but no `openssl` CLI: add it inside the container, then prove it can offer the hybrid group. */
function ensureOpensslCli(container: string): void {
  if (withOpensslCli.has(container)) return;
  const install = execIn(container, "apk", "add", "--no-cache", "openssl");
  expect(install.status, `apk add openssl in ${container}:\n${install.output}`).toBe(0);
  const version =
    execIn(container, "openssl", "version").output.match(/OpenSSL (\d+\.\d+\.\d+)/)?.[1] ?? "";
  expect(isOpenssl35OrNewer(version), `the client is OpenSSL "${version}", needs 3.5+`).toBe(true);
  const groups = execIn(container, "openssl", "list", "-tls-groups", "-tls1_3").output;
  expect(groups, "the openssl client does not know X25519MLKEM768").toContain("X25519MLKEM768");
  withOpensslCli.add(container);
}

/**
 * A TLS 1.3 handshake from the container's own OpenSSL 3.5 CLI to its own port 443, offering only `groups`. The server
 * certificate is verified against `caFile`; without one the handshake is not verified (the key exchange is what is read).
 */
function sClient(
  container: string,
  groups: string,
  caFile?: string,
): ExecResult & { readonly group: string } {
  const r = execIn(
    container,
    ...["openssl", "s_client", "-connect", "127.0.0.1:443", "-servername", EDGE_HOST],
    ...["-tls1_3", "-groups", groups],
    ...(caFile ? ["-CAfile", caFile, "-verify_hostname", EDGE_HOST, "-verify_return_error"] : []),
  );
  // OpenSSL 3.5 prints `Negotiated TLS1.3 group:` for the hybrid KEM groups and `Peer Temp Key:` for the classical ones.
  const group = [/Negotiated TLS1\.3 group: ([^\s<]\S*)/, /Peer Temp Key: ([^,\s]+)/]
    .map((re) => r.output.match(re)?.[1])
    .find((name) => name !== undefined);
  return { ...r, group: group ?? "" };
}

async function waitReady(label: string, name: string, port: number): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      await get({ port, host: "probe.example.test", path: "/" });
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`${label} did not answer on port ${port}:\n${run("docker", "logs", name)}`);
}

describe.skipIf(!LIVE)("CW-TX-01 live: edge TLS policy handshakes against real nginx", () => {
  const started: string[] = [];
  let workDir = "";
  let trust: string[] = [];
  /** container label -> (container port -> host port) */
  const ports: Record<string, Record<number, number>> = {};

  const hostPort = (label: string, containerPort: number): number =>
    ports[label]?.[containerPort] ?? 0;

  /** Start an nginx container with read-only mounts, publish the given ports on loopback, wait until it answers http. */
  async function startNginx(
    label: string,
    mounts: Mount[],
    publish: number[],
    readyPort: number,
  ): Promise<void> {
    const name = containerName(label);
    started.push(name);
    run(
      "docker",
      ...["run", "-d", "--name", name],
      ...publish.flatMap((p) => ["-p", `127.0.0.1::${p}`]),
      ...mounts.flatMap((m) => ["-v", `${m.host}:${m.container}:ro`]),
      IMAGE,
    );
    const mapped: Record<number, number> = {};
    for (const p of publish)
      mapped[p] = Number(run("docker", "port", name, `${p}/tcp`).split("\n")[0]?.split(":").pop());
    ports[label] = mapped;
    await waitReady(label, name, mapped[readyPort] ?? 0);
  }

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "cw-tls-live-"));
    const rsa = mintCert(workDir, "rsa");
    const ec = mintCert(workDir, "ec");
    trust = [readFileSync(rsa.cert, "utf8"), readFileSync(ec.cert, "utf8")];
    try {
      run("docker", "image", "inspect", IMAGE);
    } catch {
      run("docker", "pull", IMAGE);
    }

    const snippet: Mount = {
      host: join(DEPLOY, "nginx", "chartwarden-tls.conf"),
      container: "/etc/nginx/snippets/chartwarden-tls.conf",
    };
    // The committed legacy-host file, unmodified, with a throwaway certificate at the path it names.
    const legacy = (c: Cert): Mount[] => [
      snippet,
      {
        host: join(DEPLOY, "nginx", "chartwarden-legacy-redirects.conf"),
        container: "/etc/nginx/conf.d/default.conf",
      },
      { host: c.cert, container: "/etc/letsencrypt/live/wardenx.chartwarden.cloud/fullchain.pem" },
      { host: c.key, container: "/etc/letsencrypt/live/wardenx.chartwarden.cloud/privkey.pem" },
    ];
    // The control: every protocol and suite, both certificates. It exists only to prove the probe can reach what it refuses.
    const permissiveConf = join(workDir, "permissive.conf");
    writeFileSync(
      permissiveConf,
      [
        "server { listen 80; return 200 ok; }",
        "server {",
        "  listen 443 ssl;",
        "  ssl_certificate /certs/rsa.crt;",
        "  ssl_certificate_key /certs/rsa.key;",
        "  ssl_certificate /certs/ec.crt;",
        "  ssl_certificate_key /certs/ec.key;",
        "  ssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3;",
        "  ssl_ciphers ALL:@SECLEVEL=0;",
        "  return 200 ok;",
        "}",
        "",
      ].join("\n"),
    );
    // The classical-only control for the hybrid group: an EXPLICIT list without it (OpenSSL 3.5's default list includes the
    // hybrid group, so only an explicit list makes "refused" mean anything).
    const classicalConf = join(workDir, "classical.conf");
    writeFileSync(
      classicalConf,
      [
        "server { listen 80; return 200 ok; }",
        "server {",
        "  listen 443 ssl;",
        "  ssl_certificate /certs/ec.crt;",
        "  ssl_certificate_key /certs/ec.key;",
        "  ssl_protocols TLSv1.3;",
        "  ssl_ecdh_curve X25519:prime256v1;",
        "  return 200 ok;",
        "}",
        "",
      ].join("\n"),
    );

    await startNginx("rsa", legacy(rsa), [80, 443], 80);
    await startNginx("ec", legacy(ec), [80, 443], 80);
    await startNginx(
      "classical",
      [
        { host: classicalConf, container: "/etc/nginx/conf.d/default.conf" },
        { host: ec.cert, container: "/certs/ec.crt" },
        { host: ec.key, container: "/certs/ec.key" },
      ],
      [80, 443],
      80,
    );
    await startNginx(
      "permissive",
      [
        { host: permissiveConf, container: "/etc/nginx/conf.d/default.conf" },
        { host: rsa.cert, container: "/certs/rsa.crt" },
        { host: rsa.key, container: "/certs/rsa.key" },
        { host: ec.cert, container: "/certs/ec.crt" },
        { host: ec.key, container: "/certs/ec.key" },
      ],
      [80, 443],
      80,
    );
    // The SPA's own nginx exactly as Dockerfile.web wires it (the shared log format as
    // conf.d/00-chartwarden-log-format.conf, conf.d/default.conf, snippets/security-headers.conf).
    await startNginx(
      "web",
      [
        {
          host: join(DEPLOY, "nginx/chartwarden-log-format.conf"),
          container: "/etc/nginx/conf.d/00-chartwarden-log-format.conf",
        },
        { host: join(DEPLOY, "web-nginx.conf"), container: "/etc/nginx/conf.d/default.conf" },
        {
          host: join(DEPLOY, "web-security-headers.conf"),
          container: "/etc/nginx/snippets/security-headers.conf",
        },
      ],
      [8080],
      8080,
    );
  }, 240_000);

  afterAll(() => {
    for (const name of started) {
      try {
        run("docker", "rm", "-f", name);
      } catch {
        // already gone
      }
    }
    if (workDir !== "") rmSync(workDir, { recursive: true, force: true });
  });

  const documentedSuites = (kind: CertKind): string[] =>
    documentedCipherSuites(read("docs/architecture/CHARTWARDEN_SECURITY_HARDENING_v0_2.md")).filter(
      (s) => s.includes(kind === "rsa" ? "-RSA-" : "-ECDSA-"),
    );

  it("control: a permissive nginx accepts TLS 1.0 and 1.1 and every suite the policy denies, so the probe's refusals mean something", async () => {
    const port = hostPort("permissive", 443);
    for (const version of ["TLSv1", "TLSv1.1"] as const) {
      const result = await probe({
        port,
        min: version,
        max: version,
        ciphers: "ALL:@SECLEVEL=0",
        ca: trust,
      });
      expect(result, `permissive control, ${version}`).toMatchObject({
        ok: true,
        protocol: version,
      });
    }
    for (const kind of ["rsa", "ec"] as const)
      for (const suite of DENIED_SUITES[kind]) {
        const result = await probe({
          port,
          min: "TLSv1.2",
          max: "TLSv1.2",
          ciphers: `${suite}:@SECLEVEL=0`,
          ca: trust,
        });
        expect(result, `permissive control, ${suite}`).toMatchObject({ ok: true, cipher: suite });
      }
  });

  it.each(["rsa", "ec"] as const)("%s edge: negotiates TLS 1.3 by default", async (kind) => {
    const result = await probe({
      port: hostPort(kind, 443),
      min: "TLSv1.2",
      max: "TLSv1.3",
      ca: trust,
    });
    expect(result).toMatchObject({ ok: true, protocol: "TLSv1.3" });
  });

  it.each(["rsa", "ec"] as const)(
    "%s edge: the TLS 1.2 fallback works with exactly the documented suites",
    async (kind) => {
      const documented = documentedSuites(kind);
      expect(documented).toHaveLength(2);
      for (const suite of documented) {
        const result = await probe({
          port: hostPort(kind, 443),
          min: "TLSv1.2",
          max: "TLSv1.2",
          ciphers: suite,
          ca: trust,
        });
        expect(result, suite).toMatchObject({ ok: true, protocol: "TLSv1.2", cipher: suite });
      }
    },
  );

  it.each(["rsa", "ec"] as const)("%s edge: refuses TLS 1.1 and TLS 1.0", async (kind) => {
    for (const version of ["TLSv1.1", "TLSv1"] as const) {
      const result = await probe({
        port: hostPort(kind, 443),
        min: version,
        max: version,
        ciphers: "ALL:@SECLEVEL=0",
        ca: trust,
      });
      expect(result, version).toMatchObject({ ok: false });
      expect((result as { error: string }).error, version).toMatch(/alert|handshake|protocol/i);
    }
  });

  it.each(["rsa", "ec"] as const)(
    "%s edge: refuses every TLS 1.2 suite outside the documented list",
    async (kind) => {
      for (const suite of DENIED_SUITES[kind]) {
        const result = await probe({
          port: hostPort(kind, 443),
          min: "TLSv1.2",
          max: "TLSv1.2",
          ciphers: `${suite}:@SECLEVEL=0`,
          ca: trust,
        });
        expect(result, suite).toMatchObject({ ok: false });
        expect((result as { error: string }).error, suite).toMatch(/alert|handshake|cipher/i);
      }
    },
  );

  it.each(LEGACY_REDIRECTS)(
    "http on port 80 sends $from to $to with a 308 that keeps the path and query",
    async ({ from, to }) => {
      const reply = await get({
        port: hostPort("rsa", 80),
        host: from,
        path: "/fhir/Patient?_count=1",
      });
      expect(reply.status).toBe(308);
      expect(reply.headers.location).toBe(`${to}/fhir/Patient?_count=1`);
    },
  );

  it.each(LEGACY_REDIRECTS)(
    "https for $from, over a verified connection, also answers 308 to $to",
    async ({ from, to }) => {
      const reply = await get({
        port: hostPort("rsa", 443),
        host: from,
        path: "/a?b=1",
        ca: trust,
      });
      expect(reply.status).toBe(308);
      expect(reply.headers.location).toBe(`${to}/a?b=1`);
    },
  );

  it("the SPA nginx emits the committed HSTS value on 200 and 404 responses alike", async () => {
    const expected = read("deploy/production/web-security-headers.conf").match(
      /Strict-Transport-Security "([^"]+)"/,
    )?.[1];
    expect(expected).toMatch(/max-age=\d+; includeSubDomains/);
    const port = hostPort("web", 8080);
    const statuses: number[] = [];
    for (const path of ["/", "/index.html", "/portal/", "/assets/missing.js"]) {
      const reply = await get({ port, host: "app.chartwarden.cloud", path });
      statuses.push(reply.status);
      expect(reply.headers["strict-transport-security"], `${path} (${reply.status})`).toBe(
        expected,
      );
    }
    // At least one error response is in the sample: that is what `always` is for.
    expect(statuses).toContain(404);
  });

  // Order matters: the nginx checks run before `apk add openssl` upgrades the libraries inside the container.
  describe("key exchange: hybrid post-quantum X25519MLKEM768 plus classical fallback", () => {
    it("the pinned image's nginx is built with and running on OpenSSL 3.5+ (the hybrid group needs it; an older image must fail here, not skip)", () => {
      const { status, output } = execIn(containerName("rsa"), "nginx", "-V");
      expect(status, output).toBe(0);
      const built = output.match(/built with OpenSSL (\d+\.\d+\.\d+)/)?.[1] ?? "";
      // nginx prints "running with OpenSSL" only when the runtime library differs from the build; absent means the same.
      const running = output.match(/running with OpenSSL (\d+\.\d+\.\d+)/)?.[1] ?? built;
      expect(isOpenssl35OrNewer(built), `nginx -V: built with OpenSSL "${built}"`).toBe(true);
      expect(isOpenssl35OrNewer(running), `nginx -V: running with OpenSSL "${running}"`).toBe(true);
    });

    it.each(["rsa", "ec"] as const)(
      "%s edge: nginx -t accepts the committed policy with the group list loaded",
      (kind) => {
        const { status, output } = execIn(containerName(kind), "nginx", "-T");
        expect(status, output).toBe(0);
        expect(output).toContain("ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;");
      },
    );

    it("control: nginx refuses to load a group name it does not know, as a host built against OpenSSL older than 3.5 does with X25519MLKEM768", () => {
      const conf = join(workDir, "unknown-group.conf");
      writeFileSync(
        conf,
        [
          "server {",
          "  listen 443 ssl;",
          "  ssl_certificate /certs/rsa.crt;",
          "  ssl_certificate_key /certs/rsa.key;",
          "  ssl_ecdh_curve NOT_A_REAL_GROUP:X25519;",
          "}",
          "",
        ].join("\n"),
      );
      const r = spawnSync(
        "docker",
        ["run", "--rm", "-v", `${conf}:/etc/nginx/conf.d/default.conf:ro`]
          .concat(["-v", `${join(workDir, "rsa.crt")}:/certs/rsa.crt:ro`])
          .concat(["-v", `${join(workDir, "rsa.key")}:/certs/rsa.key:ro`])
          .concat([IMAGE, "nginx", "-t"]),
        { encoding: "utf8", timeout: INSTALL_TIMEOUT_MS },
      );
      const output = `${r.stdout}${r.stderr}`;
      expect(r.status, output).not.toBe(0);
      expect(output).toMatch(/SSL_CTX_set1_curves_list/);
    });

    it.each(["rsa", "ec"] as const)(
      "%s edge: a classical-only client still connects, over X25519, over prime256v1, and on the TLS 1.2 fallback",
      async (kind) => {
        const port = hostPort(kind, 443);
        for (const group of ["X25519", "prime256v1"]) {
          const result = await probe({
            port,
            min: "TLSv1.3",
            max: "TLSv1.3",
            ecdhCurve: group,
            ca: trust,
          });
          expect(result, group).toMatchObject({ ok: true, protocol: "TLSv1.3", group });
        }
        // Both groups are offered here: an ECDSA certificate (the ec edge) needs its own curve, prime256v1, in the client's list on TLS 1.2.
        const suite = documentedSuites(kind)[0] ?? "";
        const fallback = await probe({
          port,
          min: "TLSv1.2",
          max: "TLSv1.2",
          ciphers: suite,
          ecdhCurve: "X25519:prime256v1",
          ca: trust,
        });
        expect(fallback, `TLS 1.2 ${suite}`).toMatchObject({ ok: true, protocol: "TLSv1.2" });
        expect(["X25519", "prime256v1"], `TLS 1.2 ${suite}`).toContain(
          (fallback as { group: string }).group,
        );
      },
    );

    it("control: the permissive nginx (no ssl_ecdh_curve) accepts a client that offers only secp384r1, an OpenSSL default group", async () => {
      for (const [min, max] of [
        ["TLSv1.3", "TLSv1.3"],
        ["TLSv1.2", "TLSv1.2"],
      ] as const) {
        const result = await probe({
          port: hostPort("permissive", 443),
          min,
          max,
          ecdhCurve: "secp384r1",
          ca: trust,
        });
        expect(result, `permissive control, ${min}`).toMatchObject({
          ok: true,
          protocol: min,
          group: "secp384r1",
        });
      }
    });

    it.each(["rsa", "ec"] as const)(
      "%s edge: refuses a client that offers only secp384r1, a group the explicit list does not carry (proof the line is in effect)",
      async (kind) => {
        // TLS 1.2 only on the rsa edge: an ECDSA certificate is refused there for a client that omits prime256v1 whatever ssl_ecdh_curve says.
        const versions =
          kind === "rsa"
            ? ([
                ["TLSv1.3", "TLSv1.3"],
                ["TLSv1.2", "TLSv1.2"],
              ] as const)
            : ([["TLSv1.3", "TLSv1.3"]] as const);
        for (const [min, max] of versions) {
          const result = await probe({
            port: hostPort(kind, 443),
            min,
            max,
            ecdhCurve: "secp384r1",
            ca: trust,
          });
          expect(result, `${kind} ${min}`).toMatchObject({ ok: false });
          expect((result as { error: string }).error, `${kind} ${min}`).toMatch(
            /alert|handshake|group|curve|cipher/i,
          );
        }
      },
    );

    it(
      "an OpenSSL 3.5 client offering X25519MLKEM768 negotiates it on the edge, alone or with a classical fallback listed",
      () => {
        const edge = containerName("rsa");
        ensureOpensslCli(edge);
        const alone = sClient(edge, "X25519MLKEM768", EDGE_CERT_IN_CONTAINER);
        expect(alone.status, alone.output).toBe(0);
        expect(alone.group, alone.output).toBe("X25519MLKEM768");
        const withFallback = sClient(edge, "X25519MLKEM768:X25519", EDGE_CERT_IN_CONTAINER);
        expect(withFallback.status, withFallback.output).toBe(0);
        expect(withFallback.group, withFallback.output).toBe("X25519MLKEM768");
      },
      INSTALL_TIMEOUT_MS,
    );

    it(
      "the same OpenSSL 3.5 client with only X25519 still connects, so the hybrid group is not mandatory",
      () => {
        const edge = containerName("rsa");
        ensureOpensslCli(edge);
        const classical = sClient(edge, "X25519", EDGE_CERT_IN_CONTAINER);
        expect(classical.status, classical.output).toBe(0);
        expect(classical.group, classical.output).toBe("X25519");
      },
      INSTALL_TIMEOUT_MS,
    );

    it(
      "control: the permissive nginx (no ssl_ecdh_curve) already negotiates X25519MLKEM768 with a hybrid-only client, so on OpenSSL 3.5 the line pins the offer rather than adding it",
      () => {
        const permissive = containerName("permissive");
        ensureOpensslCli(permissive);
        const hybridOnly = sClient(permissive, "X25519MLKEM768");
        expect(hybridOnly.status, hybridOnly.output).toBe(0);
        expect(hybridOnly.group, hybridOnly.output).toBe("X25519MLKEM768");
      },
      INSTALL_TIMEOUT_MS,
    );

    it(
      "control: a classical-only server refuses the hybrid-only client, and serves X25519 to the same client once it offers it",
      () => {
        const classical = containerName("classical");
        ensureOpensslCli(classical);
        const hybridOnly = sClient(classical, "X25519MLKEM768", CLASSICAL_CERT_IN_CONTAINER);
        expect(hybridOnly.status, hybridOnly.output).not.toBe(0);
        expect(hybridOnly.group, hybridOnly.output).toBe("");
        const withFallback = sClient(
          classical,
          "X25519MLKEM768:X25519",
          CLASSICAL_CERT_IN_CONTAINER,
        );
        expect(withFallback.status, withFallback.output).toBe(0);
        expect(withFallback.group, withFallback.output).toBe("X25519");
      },
      INSTALL_TIMEOUT_MS,
    );
  });
});
