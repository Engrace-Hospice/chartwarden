// apps/backend/src/bootstrap/plugins/logger.ts — PHI-safe Fastify/Pino logger config (M1 §4.6.1).
//
// The default Fastify request log line includes `req.url` VERBATIM — and patient/global search
// carries the needle in the query string (`/api/v1/patients?q=<name|MRN>`). That would persist PHI
// into application logs (and any log shipper / proxy access log downstream). This module builds the
// logger options that:
//   • log the URL PATH ONLY (query string stripped) so a `?q=…` needle never reaches the logs, and
//   • censor the auth-bearing request headers + the response Set-Cookie (Pino `redact`), and
//   • rebuild a DATABASE error from an allowlist, dropping its bound parameters (F-027 / #65).
// Request BODIES are not serialized by Fastify's default logging, so no body field is emitted to redact.
//
// The third one closes a hole in the first: `log.error({ err }, "unhandled error")` on the catch-all
// path emitted a Drizzle wrapper whose own message embeds the bound parameters, so the needle this
// module had just stripped out of `req.url` was sitting in the field beside it.
import type { FastifyRequest } from "fastify";
import { type LogFn, type Logger, stdSerializers } from "pino";
import { hasDatabaseErrorInChain, redactDatabaseError } from "../redact-database-error";

/** Auth material + cookies are censored wholesale — never logged raw (defense in depth). */
const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
] as const;

/** Strip the query string from a URL so PHI carried in `?q=…` never reaches logs/history/proxies. */
export function stripQuery(url: string): string {
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}

/**
 * Paths whose one dynamic segment is a one-time link value (invitation and password-set links). The
 * prefix is kept so the log still says which route was hit. Keep in step with the `$chartwarden_logged_uri`
 * map in deploy/production/nginx/chartwarden-log-format.conf. `/api/v1/invitations/accept` is a literal route.
 */
const LINK_SEGMENT_PATH =
  /^(\/(?:invite|tenant-invite)\/|(?:\/api\/auth)?\/reset-password\/|\/api\/v1\/invitations\/(?!accept(?:\/|$))|\/api\/v1\/public\/(?:tenant-invitations|signup-intents)\/)[^/]+/i;

const LINK_SEGMENT_PLACEHOLDER = ":token";

const PERCENT_ESCAPE_RUN = /(?:%[0-9a-f]{2})+/gi;

/** Decode each run of valid escapes on its own, so one malformed escape cannot keep the rest of the path encoded. */
function decodeEscapes(path: string): string {
  return path.replace(PERCENT_ESCAPE_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** The path as the web server's `$uri` has it: escapes decoded, repeated slashes merged, `.` and `..` resolved. */
function normalisePath(path: string): string {
  const parts = decodeEscapes(path).split("/");
  const kept: string[] = [];
  parts.forEach((part, index) => {
    const isLast = index === parts.length - 1;
    if (part === "..") {
      if (kept.length > 1) kept.pop();
      if (isLast) kept.push("");
    } else if (part === ".") {
      if (isLast) kept.push("");
    } else if (part !== "" || index === 0 || isLast) {
      kept.push(part);
    }
  });
  return kept.join("/");
}

/**
 * Replace the link segment of a request path with a placeholder. The path is normalised first, so every
 * spelling of a route (encoded, doubled slashes, dot segments) is recognised. A path with no link segment
 * is returned exactly as given.
 */
export function maskPathTokens(path: string): string {
  const normalised = normalisePath(path);
  const masked = normalised.replace(LINK_SEGMENT_PATH, `$1${LINK_SEGMENT_PLACEHOLDER}`);
  return masked === normalised ? path : masked;
}

const ROUTE_NOT_FOUND_MESSAGE = /^Route ([A-Z]+):(\S*) not found$/;

/**
 * Fastify's own not-found line carries the raw request URL in its message (query string included), so it
 * is rewritten to the same path-only, masked form the request serializer logs.
 */
function maskRouteNotFound(message: string): string {
  return message.replace(
    ROUTE_NOT_FOUND_MESSAGE,
    (_line, method: string, url: string) =>
      `Route ${method}:${maskPathTokens(stripQuery(url))} not found`,
  );
}

/**
 * Build the Pino options for the Fastify host: PHI-safe request serializer (path-only URL) + a
 * redaction denylist for auth headers/cookies. Pure (reads only `LOG_LEVEL`), so the redaction
 * behavior is unit-testable without standing up a server.
 */
export function buildLoggerOptions() {
  return {
    level: process.env.LOG_LEVEL ?? "info",
    redact: { paths: [...REDACT_PATHS], censor: "[redacted]" },
    hooks: {
      logMethod(this: Logger, args: Parameters<LogFn>, method: LogFn): void {
        const rewritten = [...args] as unknown[];
        const index = typeof rewritten[0] === "string" ? 0 : 1;
        const message = rewritten[index];
        if (typeof message === "string") rewritten[index] = maskRouteNotFound(message);
        method.apply(this, rewritten as Parameters<LogFn>);
      },
    },
    serializers: {
      /**
       * PHI-safe error serializer. A database error — or an ordinary error with one on its `cause`
       * chain — is rebuilt from `redact-database-error.ts`'s allowlist. Everything else keeps Pino's
       * standard shape exactly, so existing log consumers see no change for the ordinary case.
       */
      err(error: Error) {
        return hasDatabaseErrorInChain(error)
          ? (redactDatabaseError(error) ?? stdSerializers.err(error))
          : stdSerializers.err(error);
      },
      req(request: FastifyRequest) {
        return {
          method: request.method,
          // PHI-safe: the path only — the query string can carry a patient name/MRN (search) — and a
          // one-time link segment is replaced by a placeholder. Every log line that carries `req` goes
          // through this serializer, and the not-found message goes through the `logMethod` hook above.
          url:
            typeof request.url === "string" ? maskPathTokens(stripQuery(request.url)) : request.url,
          host: request.headers?.host,
          remoteAddress: request.ip,
        };
      },
    },
  };
}
