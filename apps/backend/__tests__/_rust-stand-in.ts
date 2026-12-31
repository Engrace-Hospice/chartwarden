// apps/backend/__tests__/_rust-stand-in.ts — the Rust end of the Bun→Rust bridge, for the live suite that turns the
// bridge ON (m02-rust-bridge-on.live.test.ts, CW-AC-07). Test-only; production code never imports it.
//
// WHAT THIS IS. The Rust service lives in the separate `chartwarden-rust` repository, so this repository's CI cannot build
// it. This file is a faithful TypeScript port of the two things the Bun side has to satisfy:
//
//   1. the assertion verifier (`cw-actor`, `Verifier::verify`): same check order, same refusals, same limits (30 s
//      lifetime, 5 s skew, 4096 bytes, single-use `jti`, unknown header and claim fields refused, sweep class fenced to
//      GET /api/v1/me/permissions, exactly one header);
//   2. the permission read (`cw-server` `resolve` + `cw-tenancy` `OrgTx` + `cw-authz` `load_grants`): its own pool connected
//      as the NOBYPASSRLS `chartwarden_app`, one READ ONLY transaction with `app.org_id` / `app.user_id` set, the same two
//      SQL statements and the same reserved-role and `superadmin` rules as chartwarden-rust's superadmin-parity change. It does
//      NOT reuse Bun's store or Bun's reserved-role rule, so a difference in what the two sides answer shows up here; the one
//      thing it takes from Bun is the superadmin catalog (see `answersFromCatalog`).
//
// WHAT IT IS NOT. It does not prove the Rust code: that is enforced in `chartwarden-rust` (cw-actor, cw-tenancy,
// cw-server suites). It proves the Bun half and the wire contract. Set CW_RUST_SERVER_BIN to run the SAME suite against a
// real `cw-server` binary instead: this file then fronts it as a recording proxy. In that mode the HTTP status recorded for each
// request is the real server's; `verdict` (the parsed claims and this port's opinion) is still this file's, so use `accepted()`
// to ask whether the server took an assertion.
//
// KNOWN LIMITS of the port (none can make Bun's signer fail it today): Node's Ed25519 `verify` is not `verify_strict`
// (small-order and non-canonical R), the replay cache has no capacity limit, and the refusal reasons for a few malformed
// shapes are the ones cw-actor gives, not asserted by any test.
import { type KeyObject, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { type IncomingMessage, type ServerResponse, createServer, request } from "node:http";
import type { Server, Socket } from "node:net";
import { Readable } from "node:stream";
import { effectivePermissionKeys } from "@chartwarden/auth";
import { Pool } from "pg";

export const ASSERTION_HEADER_NAME = "x-cw-actor-assertion";
const PERMISSIONS_PATH = "/api/v1/me/permissions";
const MAX_LIFETIME_SECS = 30;
const SKEW_SECS = 5;
const MAX_ASSERTION_LEN = 4096;
const SWEEP_CLASS = "parity-sweep";
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Planted in an error body, to prove no Rust-side content reaches a client. */
export const RUST_SECRET_MARKER = "rust-side-secret-marker-7d41";

export interface ActorKey {
  readonly kid: string;
  /** `kid=<base64url PKCS#8 DER>`: the CW_ACTOR_SIGNING_KEY[_FILE] value. */
  readonly signingKeyEnv: string;
  /** `kid=<base64url 32-byte public key>`: the CW_ACTOR_PUBLIC_KEYS entry. */
  readonly publicKeyEnv: string;
  readonly publicKey: KeyObject;
}

export function generateActorKey(kid = "k1"): ActorKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  return {
    kid,
    signingKeyEnv: `${kid}=${pkcs8.toString("base64url")}`,
    publicKeyEnv: `${kid}=${spki.subarray(spki.length - 32).toString("base64url")}`,
    publicKey: createPublicKey({ key: spki, format: "der", type: "spki" }),
  };
}

export interface VerifiedClaims {
  iss: string;
  aud: string;
  sub: string;
  org: string;
  sid: string;
  cls: string;
  mth: string;
  pth: string;
  rid: string;
  jti: string;
  iat: number;
  exp: number;
}

const CLAIM_NAMES = [
  "iss",
  "aud",
  "sub",
  "org",
  "sid",
  "cls",
  "mth",
  "pth",
  "rid",
  "jti",
  "iat",
  "exp",
] as const;

export type Verdict =
  | { readonly ok: true; readonly claims: VerifiedClaims }
  | { readonly ok: false; readonly reason: string };

const reject = (reason: string): Verdict => ({ ok: false, reason });

/** `URL_SAFE_NO_PAD`: no padding, no `+` or `/`, no stray characters, canonical trailing bits (it must round-trip). */
function decodeStrict(s: string): Buffer | null {
  const b = Buffer.from(s, "base64url");
  return b.toString("base64url") === s ? b : null;
}

/**
 * `cw-authz` `role_confers_key`, as chartwarden-rust PR #17 (superadmin parity; merged as 868b0de, same tree as the head 94c3943 that was hand-run) has it: the reserved data
 * `reserved_platform_roles.json` (`ai_safety_owner`, generated from upstream 9e0899a) plus `superadmin` reserved in code
 * (`SUPERADMIN_ROLE_KEY`), so a tenant-owned role keyed `superadmin` confers nothing, as on Bun. Before that change the keys
 * were `ai_safety_owner` alone and such a row conferred its stored keys on Rust (the divergence #1243 pinned).
 */
const RUST_RESERVED = {
  prefix: "platform_",
  keys: ["ai_safety_owner", "superadmin"],
  category: "platform_staff",
};
function rustRoleConfersKey(organizationId: string | null, key: string, category: string): boolean {
  if (organizationId === null) return true;
  const reserved =
    key.startsWith(RUST_RESERVED.prefix) ||
    RUST_RESERVED.keys.includes(key) ||
    category === RUST_RESERVED.category;
  return !reserved;
}

/**
 * `cw-authz` `answers_from_catalog`: the one platform-owned `superadmin` row takes the code catalog and its stored rows are not
 * read. Rust holds that catalog as a snapshot (`superadmin_catalog.json`, generated from upstream and checked by
 * `verify:m02-superadmin`). The stand-in has no copy of it, so it takes Bun's own catalog: in stand-in mode the superadmin case
 * proves the bridge serves what Rust answers, NOT that Rust's snapshot equals Bun's catalog. Only a real cw-server shows that
 * (CW_RUST_SERVER_BIN), which is why that run is a recorded prerequisite and a snapshot that goes stale fails it.
 */
const answersFromCatalog = (key: string, organizationId: string | null): boolean =>
  key === "superadmin" && organizationId === null;

/** `cw-actor` `Verifier`, check for check. Holds the single-use `jti` cache. */
export function createStrictVerifier(keys: ReadonlyMap<string, KeyObject>) {
  const seen = new Map<string, number>();
  return (token: string | null, method: string, path: string, nowSecs: number): Verdict => {
    if (token === null || token === "") return reject("missing");
    if (token.length > MAX_ASSERTION_LEN) return reject("too_long");
    const parts = token.split(".");
    if (parts.length !== 3) return reject("malformed");
    const [h64, p64, s64] = parts as [string, string, string];
    const headerRaw = decodeStrict(h64);
    if (headerRaw === null) return reject("malformed");
    let header: Record<string, unknown>;
    try {
      header = JSON.parse(headerRaw.toString("utf8"));
    } catch {
      return reject("unsupported_header");
    }
    if (
      typeof header !== "object" ||
      header === null ||
      Array.isArray(header) ||
      Object.keys(header).some((f) => !["alg", "kid", "typ"].includes(f)) ||
      typeof header.alg !== "string" ||
      typeof header.kid !== "string" ||
      header.alg !== "EdDSA" ||
      (header.typ !== undefined && header.typ !== "JWT")
    ) {
      return reject("unsupported_header");
    }
    const key = keys.get(header.kid);
    if (!key) return reject("unknown_key");
    const sig = decodeStrict(s64);
    if (sig === null || sig.length !== 64) return reject("malformed");
    if (!verify(null, Buffer.from(`${h64}.${p64}`), key, sig)) return reject("bad_signature");

    const payloadRaw = decodeStrict(p64);
    if (payloadRaw === null) return reject("malformed");
    let c: Record<string, unknown>;
    try {
      c = JSON.parse(payloadRaw.toString("utf8"));
    } catch {
      return reject("bad_claims");
    }
    const shapeOk =
      typeof c === "object" &&
      c !== null &&
      Object.keys(c).length === CLAIM_NAMES.length &&
      CLAIM_NAMES.every((n) => n in c) &&
      CLAIM_NAMES.every((n) =>
        n === "iat" || n === "exp" ? Number.isInteger(c[n]) : typeof c[n] === "string",
      );
    if (!shapeOk) return reject("bad_claims");
    const claims = c as unknown as VerifiedClaims;
    if (claims.iss !== "cw-bun") return reject("wrong_issuer");
    if (claims.aud !== "cw-rust") return reject("wrong_audience");
    if (claims.mth !== method) return reject("wrong_method");
    if (claims.pth !== path) return reject("wrong_path");
    if (!CANONICAL_UUID.test(claims.sub) || !CANONICAL_UUID.test(claims.org))
      return reject("bad_identity");
    if (claims.cls === SWEEP_CLASS && !(method === "GET" && path === PERMISSIONS_PATH))
      return reject("sweep_not_allowed");
    if (!claims.sid || !claims.cls || !claims.rid) return reject("bad_identity");
    if (claims.jti.length !== 22 || decodeStrict(claims.jti)?.length !== 16)
      return reject("bad_nonce");
    if (claims.exp <= claims.iat || claims.exp - claims.iat > MAX_LIFETIME_SECS)
      return reject("bad_lifetime");
    if (claims.iat > nowSecs + SKEW_SECS) return reject("not_yet_valid");
    if (nowSecs > claims.exp + SKEW_SECS) return reject("expired");
    const prev = seen.get(claims.jti);
    if (prev !== undefined && prev >= nowSecs) return reject("replayed");
    seen.set(claims.jti, claims.exp + SKEW_SECS);
    return { ok: true, claims };
  };
}

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  /** Lower-cased header names exactly as received (duplicates repeated). */
  readonly headerNames: readonly string[];
  /** The assertion value Rust saw (null when absent or sent more than once). */
  readonly assertion: string | null;
  readonly verdict: Verdict;
  /** What Rust answered (in proxy mode, what the real server answered). */
  status: number | null;
}

/** True when the server took the assertion: in proxy mode that is the REAL server's 200, in stand-in mode the port's verdict AND a 200. */
export const accepted = (r: RecordedRequest): boolean => r.verdict.ok && r.status === 200;

export type StandInBehaviour =
  | "normal"
  /** 500 with an error body that carries RUST_SECRET_MARKER. */
  | "error500"
  /** 401 for everything, as a server holding a different public key would answer. */
  | "reject"
  | "hang"
  | "reset"
  | "garbage"
  | "wrong-content-type"
  | "extra-field"
  | "duplicate-keys"
  | "huge-body"
  /** A valid 200 that holds one permission key Bun would not answer. */
  | "diverge";

export const DIVERGENT_KEY = "rust.only.permission";

export interface StandIn {
  readonly socketPath: string;
  readonly requests: RecordedRequest[];
  behaviour: StandInBehaviour;
  close(): Promise<void>;
}

interface GrantRow {
  role_id: string;
  role_key: string;
  role_organization_id: string | null;
  role_category: string;
  enabled: boolean;
  expires_at: Date | null;
}

/** `cw-server` `resolve`: one READ ONLY org transaction, the two `cw-authz` statements, the `cw-authz` fold. */
async function resolveAsRust(pool: Pool, org: string, user: string): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET TRANSACTION READ ONLY");
    await client.query(
      "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true), set_config('statement_timeout', '2000', true)",
      [org, user],
    );
    const raw = await client.query<GrantRow>(
      `SELECT r.id AS role_id, r.key AS role_key, r.organization_id AS role_organization_id,
              r.category::text AS role_category, r.enabled, mr.expires_at
         FROM membership m
         JOIN membership_role mr ON mr.membership_id = m.id
         JOIN role r ON r.id = mr.role_id
        WHERE m.user_id = $1 AND m.organization_id = $2 AND m.status = 'active'`,
      [user, org],
    );
    const grants = raw.rows.filter((g) =>
      rustRoleConfersKey(g.role_organization_id, g.role_key, g.role_category),
    );
    const byRole = new Map<string, string[]>();
    // the catalog-answered role's stored rows are not read at all (cw-authz `load_grants`)
    const storedIds = [
      ...new Set(
        grants
          .filter((g) => !answersFromCatalog(g.role_key, g.role_organization_id))
          .map((g) => g.role_id),
      ),
    ];
    if (storedIds.length > 0) {
      const perms = await client.query<{ role_id: string; permission_key: string }>(
        "SELECT role_id, permission_key FROM role_permission WHERE role_id = ANY($1)",
        [storedIds],
      );
      for (const p of perms.rows)
        byRole.set(p.role_id, [...(byRole.get(p.role_id) ?? []), p.permission_key]);
    }
    await client.query("COMMIT");
    const nowMs = Date.now();
    const out = new Set<string>();
    for (const g of grants) {
      if (!g.enabled) continue;
      if (g.expires_at !== null && g.expires_at.getTime() <= nowMs) continue;
      const keys = answersFromCatalog(g.role_key, g.role_organization_id)
        ? effectivePermissionKeys(g.role_key, [], g.role_organization_id)
        : (byRole.get(g.role_id) ?? []);
      for (const k of keys) out.add(k);
    }
    return [...out].sort();
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/**
 * A `fetch` that dials a Unix socket, for the in-process suite. The production client's default is Bun's `fetch(url, { unix })`,
 * which does not exist on the Node runtime vitest runs on (there the option is ignored and the call goes to TCP and fails as
 * `connect`). Passing this as the client's third argument changes only the transport; the production default is exercised
 * under Bun by `_bun-unix-probe.ts`.
 */
export function nodeUnixFetch(
  input: string,
  init: RequestInit & { unix: string },
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const url = new URL(input);
    const req = request(
      {
        socketPath: init.unix,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? "GET",
        headers: init.headers as Record<string, string>,
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers))
          if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
        resolve(
          new Response(Readable.toWeb(res) as unknown as ReadableStream, {
            status: res.statusCode ?? 502,
            headers,
          }),
        );
      },
    );
    req.on("error", reject);
    const { signal } = init;
    if (signal) {
      // Bun 1.3.5 ignores the `signal` request option on a Unix socket, and its `req.destroy(err)` on a request that has
      // no response yet emits no 'error', so a peer that never answers was never cut off (the client's timeout never
      // fired). Settle the promise ourselves, then destroy the request (which also ends a stalled response body on Node).
      const abort = () => {
        reject(signal.reason);
        req.destroy(signal.reason as Error);
      };
      if (signal.aborted) abort();
      else {
        signal.addEventListener("abort", abort, { once: true });
        req.once("close", () => signal.removeEventListener("abort", abort));
      }
    }
    req.end();
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  contentType = "application/json; charset=utf-8",
): void {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": contentType, "content-length": Buffer.byteLength(text) });
  res.end(text);
}

export interface StandInOptions {
  readonly socketPath: string;
  readonly publicKeys: ReadonlyMap<string, KeyObject>;
  /** A `chartwarden_app` connection string (NOBYPASSRLS): the stand-in's own pool, like Rust's. */
  readonly appDatabaseUrl: string;
  /** Proxy mode: forward every request to a real `cw-server` on this socket and record what it said. */
  readonly upstreamSocket?: string;
}

export async function startRustStandIn(opts: StandInOptions): Promise<StandIn> {
  const verifier = createStrictVerifier(opts.publicKeys);
  const pool = new Pool({ connectionString: opts.appDatabaseUrl, max: 4 });
  const sockets = new Set<Socket>();
  const requests: RecordedRequest[] = [];
  const state: { behaviour: StandInBehaviour } = { behaviour: "normal" };

  const proxy = (req: IncomingMessage, res: ServerResponse, rec: RecordedRequest): void => {
    const up = request(
      {
        socketPath: opts.upstreamSocket as string,
        path: req.url ?? "/",
        method: req.method ?? "GET",
        headers: req.headers,
      },
      (ur) => {
        rec.status = ur.statusCode ?? null;
        res.writeHead(ur.statusCode ?? 502, ur.headers);
        ur.pipe(res);
      },
    );
    up.on("error", () => {
      rec.status = 502;
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    up.end();
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url ?? "/").split("?")[0] as string;
    if (path !== PERMISSIONS_PATH) {
      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Route not found" } });
      return;
    }
    const method = req.method ?? "GET";
    const headerNames: string[] = [];
    const values: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = (req.rawHeaders[i] as string).toLowerCase();
      headerNames.push(name);
      if (name === ASSERTION_HEADER_NAME) values.push(req.rawHeaders[i + 1] as string);
    }
    // `cw-server`: exactly one assertion header; a duplicate is ambiguous and refused as if empty.
    const token = values.length === 1 ? (values[0] as string) : values.length === 0 ? null : "";
    const verdict = verifier(token, method, path, Math.floor(Date.now() / 1000));
    const rec: RecordedRequest = {
      method,
      path,
      headerNames,
      assertion: token === "" ? null : token,
      verdict,
      status: null,
    };
    requests.push(rec);

    if (opts.upstreamSocket) {
      proxy(req, res, rec);
      return;
    }
    const finish = (status: number, body: unknown, contentType?: string): void => {
      rec.status = status;
      sendJson(res, status, body, contentType);
    };
    switch (state.behaviour) {
      case "hang":
        return; // accepts the connection, never answers
      case "reset":
        req.socket.destroy();
        return;
      case "reject":
        return finish(401, { error: { code: "UNAUTHORIZED", message: "Authentication required" } });
      case "error500":
        return finish(500, {
          error: { code: "INTERNAL_ERROR", message: RUST_SECRET_MARKER },
          permissions: [RUST_SECRET_MARKER],
        });
      case "garbage":
        return finish(200, "<<not json", "application/json");
      case "huge-body":
        return finish(200, `{"permissions":["${"x".repeat(70 * 1024)}"]}`);
      default:
    }
    if (!verdict.ok) {
      return finish(401, { error: { code: "UNAUTHORIZED", message: "Authentication required" } });
    }
    let permissions: string[];
    try {
      permissions = await resolveAsRust(pool, verdict.claims.org, verdict.claims.sub);
    } catch {
      return finish(500, {
        error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred" },
      });
    }
    switch (state.behaviour) {
      case "wrong-content-type":
        return finish(200, { permissions }, "text/plain");
      case "extra-field":
        return finish(200, { permissions, roles: ["admin"] });
      case "duplicate-keys":
        return finish(200, { permissions: [...permissions, ...permissions, "dup.key"] });
      case "diverge":
        return finish(200, { permissions: [...permissions, DIVERGENT_KEY] });
      default:
        return finish(200, { permissions });
    }
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.socketPath, () => resolve());
  });

  return {
    socketPath: opts.socketPath,
    requests,
    get behaviour() {
      return state.behaviour;
    },
    set behaviour(b: StandInBehaviour) {
      state.behaviour = b;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.end();
    },
  };
}
