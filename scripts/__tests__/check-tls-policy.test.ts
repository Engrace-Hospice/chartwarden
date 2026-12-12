// CW-TX-01 - arch:tls-policy goes GREEN on the committed files and RED on each planted violation of the documented policy.
import { describe, expect, it } from "vitest";
import {
  type TlsPolicyInput,
  documentedKeyExchangeGroups,
  hstsProblems,
  loadTlsPolicyInput,
  opensslPinProblems,
  tlsPolicyProblems,
} from "../check-tls-policy";

const real = loadTlsPolicyInput();
const LEGACY = "deploy/production/nginx/chartwarden-legacy-redirects.conf";

type TextField =
  | "tlsSnippet"
  | "hardeningDoc"
  | "webSecurityHeaders"
  | "backendSecurityPlugin"
  | "bootstrapScript"
  | "buildRunbook";

/** A copy of the real input with `from` replaced by `to` in one field; fails loudly if `from` is not there. */
function mutate(field: TextField, from: string | RegExp, to: string): TlsPolicyInput {
  const before = real[field];
  const after = before.replace(from, to);
  expect(after, `${field} does not contain ${String(from)}`).not.toBe(before);
  return { ...real, [field]: after };
}

/** A copy with one extra committed nginx file. */
const withNginx = (path: string, text: string): TlsPolicyInput => ({
  ...real,
  nginxConfigs: { ...real.nginxConfigs, [path]: text },
});

const problems = (input: TlsPolicyInput): string => tlsPolicyProblems(input).join("\n");

describe("arch:tls-policy", () => {
  it("passes on the committed files", () => {
    expect(tlsPolicyProblems(real)).toEqual([]);
  });

  it("scans every committed *.conf under deploy/, not only the production nginx directory, and never the snippet itself", () => {
    const scanned = Object.keys(real.nginxConfigs);
    expect(scanned).toContain("deploy/production/web-nginx.conf");
    expect(scanned).toContain(LEGACY);
    expect(scanned).toContain("deploy/clamav/clamd.conf");
    expect(scanned).not.toContain("deploy/production/nginx/chartwarden-tls.conf");
  });

  it("reads the three documented key-exchange groups, hybrid first, from SECURITY_HARDENING §4.3", () => {
    expect(documentedKeyExchangeGroups(real.hardeningDoc)).toEqual([
      "X25519MLKEM768",
      "X25519",
      "prime256v1",
    ]);
    expect(documentedKeyExchangeGroups("no heading here")).toEqual([]);
  });

  describe("the policy snippet", () => {
    it("offers TLS 1.3 only", () => {
      expect(real.tlsSnippet).toMatch(/^ssl_protocols TLSv1\.3;$/m);
    });

    it("fails when TLS 1.2 is offered again", () => {
      const input = mutate(
        "tlsSnippet",
        "ssl_protocols TLSv1.3;",
        "ssl_protocols TLSv1.2 TLSv1.3;",
      );
      expect(problems(input)).toContain('ssl_protocols is "TLSv1.2 TLSv1.3"');
    });

    it("fails when TLS 1.1 is offered", () => {
      const input = mutate(
        "tlsSnippet",
        "ssl_protocols TLSv1.3;",
        "ssl_protocols TLSv1.1 TLSv1.3;",
      );
      expect(problems(input)).toContain('ssl_protocols is "TLSv1.1 TLSv1.3"');
    });

    it("fails when TLS 1.3 is dropped", () => {
      const input = mutate("tlsSnippet", "ssl_protocols TLSv1.3;", "ssl_protocols TLSv1.2;");
      expect(problems(input)).toContain('ssl_protocols is "TLSv1.2"');
    });

    it("fails when ssl_protocols is missing", () => {
      const input = mutate("tlsSnippet", /^ssl_protocols .*\n/m, "");
      expect(problems(input)).toContain("must set ssl_protocols exactly once (found 0)");
    });

    it("fails when the snippet sets ssl_ciphers (TLS 1.3 suites are fixed; the list would only describe TLS 1.2)", () => {
      const input = mutate(
        "tlsSnippet",
        "ssl_protocols TLSv1.3;",
        "ssl_protocols TLSv1.3;\nssl_ciphers ECDHE-RSA-AES256-GCM-SHA384;",
      );
      expect(problems(input)).toContain("must not set ssl_ciphers");
    });

    it("ignores a commented-out ssl_ciphers", () => {
      const input = mutate(
        "tlsSnippet",
        "ssl_session_tickets off;",
        "ssl_session_tickets off;\n# ssl_ciphers HIGH;",
      );
      expect(tlsPolicyProblems(input)).toEqual([]);
    });

    describe("the documented edge row (SECURITY_HARDENING §4.3)", () => {
      it("fails when the row goes back to a TLS 1.2 fallback", () => {
        const input = mutate(
          "hardeningDoc",
          /(\|Internet → Edge \(Pangolin\)\s*\|)[^|]*\|/,
          "$1TLS 1.3 mandatory; TLS 1.2 fallback with strict cipher suites |",
        );
        expect(problems(input)).toContain("Internet → Edge row must say TLS 1.3 only");
      });

      it("fails when the row is missing", () => {
        const input = mutate("hardeningDoc", "|Internet → Edge (Pangolin)", "|Edge (Pangolin)");
        expect(problems(input)).toContain("no Internet → Edge row found");
      });
    });

    it("fails when session tickets are on", () => {
      const input = mutate("tlsSnippet", "ssl_session_tickets off;", "ssl_session_tickets on;");
      expect(problems(input)).toContain("ssl_session_tickets must be off");
    });

    describe("key-exchange groups (hybrid post-quantum with classical fallback)", () => {
      const GROUPS_LINE = /^ssl_ecdh_curve .*\n/m;

      it("fails when ssl_ecdh_curve is missing", () => {
        const input = mutate("tlsSnippet", GROUPS_LINE, "");
        expect(problems(input)).toContain("must set ssl_ecdh_curve exactly once (found 0)");
      });

      it("fails when ssl_ecdh_curve is set twice", () => {
        const input = mutate(
          "tlsSnippet",
          "ssl_session_tickets off;",
          "ssl_session_tickets off;\nssl_ecdh_curve X25519;",
        );
        expect(problems(input)).toContain("must set ssl_ecdh_curve exactly once (found 2)");
      });

      it("fails a classical-only list: the hybrid group must be offered", () => {
        const input = mutate(
          "tlsSnippet",
          /^ssl_ecdh_curve .*$/m,
          "ssl_ecdh_curve X25519:prime256v1;",
        );
        expect(problems(input)).toContain(
          'ssl_ecdh_curve is "X25519:prime256v1", must be exactly "X25519MLKEM768:X25519:prime256v1"',
        );
      });

      it("fails a classical-only list even when the documentation is changed to match it", () => {
        const snippet = mutate(
          "tlsSnippet",
          /^ssl_ecdh_curve .*$/m,
          "ssl_ecdh_curve X25519:prime256v1;",
        );
        const input = {
          ...snippet,
          hardeningDoc: real.hardeningDoc.replace("- X25519MLKEM768\n", ""),
        };
        expect(input.hardeningDoc).not.toBe(real.hardeningDoc);
        expect(problems(input)).toContain("must be exactly");
      });

      it("fails when the hybrid group is not offered first, or a group is added or dropped", () => {
        for (const list of [
          "X25519:X25519MLKEM768:prime256v1",
          "X25519MLKEM768:X25519:prime256v1:secp384r1",
          "X25519MLKEM768:X25519",
          "X25519MLKEM768",
        ]) {
          const input = mutate("tlsSnippet", /^ssl_ecdh_curve .*$/m, `ssl_ecdh_curve ${list};`);
          expect(problems(input), list).toContain("must be exactly");
        }
      });

      it("fails when the documented group list loses a group the snippet still offers", () => {
        const input = mutate("hardeningDoc", "- prime256v1\n", "");
        expect(problems(input)).toContain(
          "ssl_ecdh_curve (X25519MLKEM768:X25519:prime256v1) differs from the list documented",
        );
      });

      it("fails when the documentation no longer lists any group", () => {
        const input = mutate("hardeningDoc", "**Key-exchange groups (TLS 1.3):**", "**Groups:**");
        expect(problems(input)).toContain("no group list found");
      });

      it("ignores a commented-out ssl_ecdh_curve", () => {
        const input = mutate(
          "tlsSnippet",
          "ssl_session_tickets off;",
          "ssl_session_tickets off;\n# ssl_ecdh_curve X25519;",
        );
        expect(tlsPolicyProblems(input)).toEqual([]);
      });
    });

    it("ignores a commented-out directive", () => {
      const input = mutate(
        "tlsSnippet",
        "ssl_session_tickets off;",
        "ssl_session_tickets off;\n# ssl_protocols TLSv1;",
      );
      expect(tlsPolicyProblems(input)).toEqual([]);
    });
  });

  describe("committed nginx servers", () => {
    const server = (body: string): string =>
      `server {\n  server_name x.example.test;\n${body}\n}\n`;
    const INCLUDE = "include /etc/nginx/snippets/chartwarden-tls.conf;";

    it("fails a listen 443 ssl server that does not include the snippet", () => {
      const out = problems(
        withNginx("x.conf", server("listen 443 ssl;\nssl_certificate a;\nssl_certificate_key b;")),
      );
      expect(out).toContain("x.conf: server x.example.test terminates TLS without");
    });

    it("fails an IPv6 or ssl-flagged non-443 listener the same way", () => {
      expect(problems(withNginx("x.conf", server("listen [::]:443 ssl;")))).toContain(
        "terminates TLS",
      );
      expect(problems(withNginx("x.conf", server("listen 8443 ssl;")))).toContain("terminates TLS");
    });

    it("passes a TLS server that includes the snippet and a plain port-80 proxy", () => {
      const tls = withNginx("x.conf", server(`listen 443 ssl;\n${INCLUDE}`));
      expect(tlsPolicyProblems(tls)).toEqual([]);
      const plain = withNginx(
        "x.conf",
        server("listen 80;\nlocation / { proxy_pass http://127.0.0.1:3000; }"),
      );
      expect(tlsPolicyProblems(plain)).toEqual([]);
    });

    it("fails a server that sets its own protocols or ciphers", () => {
      const protocols = withNginx(
        "x.conf",
        server(`listen 443 ssl;\n${INCLUDE}\nssl_protocols TLSv1 TLSv1.2;`),
      );
      expect(problems(protocols)).toContain("sets ssl_protocols");
      const ciphers = withNginx("x.conf", server(`listen 443 ssl;\n${INCLUDE}\nssl_ciphers HIGH;`));
      expect(problems(ciphers)).toContain("sets ssl_ciphers");
    });

    it("fails a server that sets its own key-exchange groups (it would undo the hybrid group)", () => {
      const groups = withNginx(
        "x.conf",
        server(`listen 443 ssl;\n${INCLUDE}\nssl_ecdh_curve prime256v1;`),
      );
      expect(problems(groups)).toContain("sets ssl_ecdh_curve");
    });

    it("fails a server that still includes certbot's options file", () => {
      const out = problems(
        withNginx(
          "x.conf",
          server("listen 443 ssl;\ninclude /etc/letsencrypt/options-ssl-nginx.conf;"),
        ),
      );
      expect(out).toContain("certbot's options-ssl-nginx.conf");
    });

    it("the legacy-host redirect file's three 443 servers all include the snippet", () => {
      const legacy = real.nginxConfigs[LEGACY] ?? "";
      expect(legacy.match(/include \/etc\/nginx\/snippets\/chartwarden-tls\.conf;/g)).toHaveLength(
        3,
      );
      expect(legacy).not.toContain("options-ssl-nginx.conf\n");
    });
  });

  describe("redirects", () => {
    const redirect = (line: string): TlsPolicyInput =>
      withNginx("r.conf", `server {\n  server_name r.example.test;\n  listen 80;\n  ${line}\n}\n`);

    it("accepts a 308 to https and a relative redirect", () => {
      expect(
        tlsPolicyProblems(redirect("return 308 https://app.example.test$request_uri;")),
      ).toEqual([]);
      expect(tlsPolicyProblems(redirect("return 308 /portal/;"))).toEqual([]);
    });

    it("fails a redirect to plain http", () => {
      expect(problems(redirect("return 308 http://app.example.test$request_uri;"))).toContain(
        "which is not https://",
      );
    });

    it("fails a 301 or 302 to https (the documented choice is 308)", () => {
      expect(problems(redirect("return 301 https://app.example.test$request_uri;"))).toContain(
        "use 308",
      );
      expect(problems(redirect("return 302 https://app.example.test$request_uri;"))).toContain(
        "use 308",
      );
    });
  });

  describe("HSTS", () => {
    it("fails a SPA header under one year", () => {
      const input = mutate("webSecurityHeaders", "max-age=63072000", "max-age=300");
      expect(problems(input)).toContain("HSTS max-age 300 is under 31536000");
    });

    it("fails a SPA header without includeSubDomains", () => {
      const input = mutate(
        "webSecurityHeaders",
        "max-age=63072000; includeSubDomains",
        "max-age=63072000",
      );
      expect(problems(input)).toContain("HSTS lacks includeSubDomains");
    });

    it("fails a backend header under one year or missing entirely", () => {
      const short = mutate("backendSecurityPlugin", "max-age=31536000", "max-age=86400");
      expect(problems(short)).toContain("HSTS max-age 86400");
      const missing = mutate("backendSecurityPlugin", /Strict-Transport-Security/g, "X-Other");
      expect(problems(missing)).toContain("no Strict-Transport-Security header found");
    });

    it("reads both header spellings (nginx add_header and Fastify reply.header)", () => {
      const nginx =
        'add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;';
      expect(hstsProblems("a", nginx)).toEqual([]);
      const fastify =
        'reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");';
      expect(hstsProblems("b", fastify)).toEqual([]);
    });
  });

  it("bootstrap-vps.sh keeps the snippet it replaces and puts it back when the config test fails (a host on OpenSSL older than 3.5 cannot load the group list)", () => {
    const script = real.bootstrapScript;
    const keep = script.indexOf(
      'cp -p /etc/nginx/snippets/chartwarden-tls.conf "$tls_snippet_prev"',
    );
    const install = script.search(/^\s*install\b.*"\$SOURCE_DIR\/nginx\/chartwarden-tls\.conf"/m);
    const test = script.indexOf("if ! nginx -t; then");
    const restore = script.indexOf(
      'install -m 0644 "$tls_snippet_prev" /etc/nginx/snippets/chartwarden-tls.conf',
    );
    expect(keep, "snapshot of the previous snippet").toBeGreaterThan(-1);
    expect(install, "install of the new snippet").toBeGreaterThan(keep);
    expect(test, "config test").toBeGreaterThan(install);
    expect(restore, "restore on a failed config test").toBeGreaterThan(test);
    expect(script.slice(restore, restore + 800)).toContain("exit 1");
  });

  it("fails when bootstrap-vps.sh stops installing the snippet", () => {
    const input = mutate(
      "bootstrapScript",
      /^.*"\$SOURCE_DIR\/nginx\/chartwarden-tls\.conf".*$/m,
      "",
    );
    expect(problems(input)).toContain("does not install");
  });

  describe("the pinned OpenSSL version and checksum of the host-nginx build route", () => {
    const RUNBOOK = "docs/runbooks/host-nginx-openssl-35.md";
    const README = "deploy/production/README.md";
    const pin = {
      version: real.buildRunbook.match(/^OSSL_VER=(\S+)$/m)?.[1] ?? "",
      sha: real.buildRunbook.match(/^OSSL_SHA256=([0-9a-f]{64})$/m)?.[1] ?? "",
    };

    /** Values that differ from the pin, computed so the tests survive the next OpenSSL bump. */
    const stale = pin.version.replace(/\d+$/, (n) => String(Number(n) + 1));
    const flip = (hex: string): string => (hex === "a" ? "b" : "a");
    const shortSha = `${pin.sha.slice(0, 8)}...${pin.sha.slice(-7)}`;

    /** A copy with one build-route doc (not the hardening doc, which has its own field) changed. */
    function mutateRouteDoc(path: string, edit: (text: string) => string): TlsPolicyInput {
      expect(Object.keys(real.buildRouteDocs), "a doc the loader reads").toContain(path);
      const before = real.buildRouteDocs[path] ?? "";
      expect(edit(before), `${path} was not changed`).not.toBe(before);
      return { ...real, buildRouteDocs: { ...real.buildRouteDocs, [path]: edit(before) } };
    }

    it("reads a pin from the committed runbook", () => {
      expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(pin.sha).toHaveLength(64);
    });

    it("fails when the build script's version moves but the runbook prose does not, naming both places", () => {
      const input = mutate("buildRunbook", /^OSSL_VER=\S+$/m, `OSSL_VER=${stale}`);
      expect(problems(input)).toContain(
        `${RUNBOOK}: names OpenSSL ${pin.version}, but the build script in ${RUNBOOK} pins OSSL_VER=${stale}`,
      );
    });

    it("fails when the runbook prose names another patch version than the build script, however it is spelled", () => {
      const prose = mutate(
        "buildRunbook",
        `built with OpenSSL ${pin.version}`,
        `built with OpenSSL ${stale}`,
      );
      expect(problems(prose)).toContain(
        `names OpenSSL ${stale}, but the build script in ${RUNBOOK}`,
      );
      const lowercase = mutate(
        "buildRunbook",
        `openssl_built=${pin.version}`,
        `openssl_built=${stale}`,
      );
      expect(problems(lowercase)).toContain(`names OpenSSL ${stale}, but the build script`);
    });

    it("fails when the build script's checksum changes but the abbreviated prose checksum does not", () => {
      const changed = `${flip(pin.sha.slice(0, 1))}${pin.sha.slice(1)}`;
      const input = mutate("buildRunbook", /^OSSL_SHA256=[0-9a-f]{64}$/m, `OSSL_SHA256=${changed}`);
      expect(problems(input)).toContain(
        `abbreviated checksum ${shortSha} does not match OSSL_SHA256=${changed}`,
      );
    });

    it("fails when the runbook prose spells out a different full checksum than the build script pins", () => {
      const other = "b".repeat(64);
      const input = mutate("buildRunbook", /^OSSL_SHA256=/m, `sha256 ${other}\nOSSL_SHA256=`);
      expect(problems(input)).toContain(
        `names sha256 ${other}, but the build script in ${RUNBOOK} pins OSSL_SHA256=${pin.sha}`,
      );
    });

    it("fails when the abbreviated checksum in the prose no longer matches the pinned one", () => {
      const wrongTail = `${pin.sha.slice(-7, -1)}${flip(pin.sha.slice(-1))}`;
      const input = mutate("buildRunbook", shortSha, `${pin.sha.slice(0, 8)}...${wrongTail}`);
      expect(problems(input)).toContain(
        `abbreviated checksum ${pin.sha.slice(0, 8)}...${wrongTail} does not match OSSL_SHA256=${pin.sha}`,
      );
    });

    it("fails when the README, the hardening doc or the integrations doc names another patch version", () => {
      const readme = mutateRouteDoc(README, (t) => `${t}\nBuilt with OpenSSL ${stale}.\n`);
      expect(problems(readme)).toContain(
        `${README}: names OpenSSL ${stale}, but the build script in ${RUNBOOK} pins OSSL_VER=${pin.version}`,
      );
      const hardening = mutate(
        "hardeningDoc",
        /\*\*OpenSSL on the host nginx\.\*\*/,
        `**OpenSSL ${stale} on the host nginx.**`,
      );
      expect(problems(hardening)).toContain(
        `CHARTWARDEN_SECURITY_HARDENING_v0_2.md: names OpenSSL ${stale}`,
      );
      const integrations = mutateRouteDoc(
        "docs/architecture/CHARTWARDEN_INTEGRATIONS_v0_1.md",
        (t) => `${t}\nOpenSSL ${stale}\n`,
      );
      expect(problems(integrations)).toContain(
        `CHARTWARDEN_INTEGRATIONS_v0_1.md: names OpenSSL ${stale}`,
      );
    });

    it("lets a mention of the series (3.5.x) and of Ubuntu's own packaged 3.5 stand, even on a wrapped line, and fails a missing pin", () => {
      const runbook = `OSSL_VER=3.5.10\nOSSL_SHA256=${"a".repeat(64)}\nUbuntu 26.04 ships\nOpenSSL 3.5.5, the packaged OpenSSL 3.5.5 and the line 3.5.x.\n`;
      expect(opensslPinProblems(runbook, { a: "OpenSSL 3.5.x" })).toEqual([]);
      expect(opensslPinProblems("no pin here", {})).toEqual([
        `${RUNBOOK}: the embedded build script must pin OSSL_VER=<x.y.z> and a 64-digit hex OSSL_SHA256`,
      ]);
    });
  });
});
