// apps/backend/src/bootstrap/plugins/read-audit.ts — PHI read-audit coverage gate (M4 §2.5).
//
// "Read-audit completeness" (M4 spec §2.5): EVERY PHI read route must either emit a read event
// (auditPhiRead/auditListRead) or carry an explicit, justified waiver — a missing read trail is a
// caught omission, never a silent gap. The declaration contract has existed (declareReadAudit /
// assertReadAuditDeclared) but nothing enforced it, so the obligation was dormant (audit finding #4).
//
// This plugin does TWO things:
//   1. COVERAGE (fail-closed boot gate): an `onRoute` hook refuses to register any GOVERNED PHI read
//      route (a GET/HEAD under an enforced path prefix) that lacks `config.auditRead` — an emission
//      config or a `{ none: <justification> }` waiver. The server cannot boot while a PHI read route
//      is undeclared. Keyed off the actually-registered routes, so it can never drift from a stale list.
//   2. EMISSION: a `preSerialization` hook (plus an `onSend` fallback for Buffer/stream/string replies) writes the actual read event for every successful (2xx)
//      response whose route carries an EMISSION config — `auditPhiRead` for a single chart open or
//      `auditListRead` (count + filter) for a list — through `withOrgContext` so the row is org-scoped
//      under RLS, exactly like every other audit write. Emission is best-effort: a failure is logged,
//      never fatal, so an audit hiccup can't take a read offline. Requires a DB client; without one
//      (slice/tests) only coverage runs.
// Write routes are out of scope — the M4 write-audit triggers (generateAuditTrigger) cover mutations.
import {
  type AuditContext,
  type RouteReadAudit,
  type RouteReadAuditEmit,
  auditListRead,
  auditPhiRead,
  declareReadAudit,
  routeReadAuditMode,
} from "@chartwarden/audit";
import type { DbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

declare module "fastify" {
  interface FastifyContextConfig {
    /**
     * PHI read-audit intent for this route (§2.5). REQUIRED on any GET/HEAD under an enforced PHI
     * prefix: an emission config (`{ resourceKind, patientIdParam?, fields? }`) or a justified
     * waiver (`{ none: "<why no PHI is surfaced>" }`).
     */
    auditRead?: RouteReadAudit;
  }
}

/** Thrown at route registration when a governed PHI read route omits its `config.auditRead` (§2.5). */
export class ReadAuditCoverageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReadAuditCoverageError";
  }
}

/** Normalize a route's method(s) to an array (Fastify allows a single method or a list). */
function methodsOf(method: string | string[]): string[] {
  return Array.isArray(method) ? method : [method];
}

/**
 * Is this a PHI read route the coverage rule governs? A read is GET or HEAD; "governed" means its
 * URL sits under one of the enforced PHI prefixes. Pure, so the predicate is unit-testable.
 */
export function isGovernedReadRoute(
  method: string | string[],
  url: string,
  prefixes: readonly string[],
): boolean {
  const isRead = methodsOf(method).some((m) => m === "GET" || m === "HEAD");
  if (!isRead) return false;
  return prefixes.some((p) => url === p || url.startsWith(`${p}/`) || url.startsWith(`${p}?`));
}

/** The emission config for a route, or `null` when the route is absent/waived (no event to emit). */
function emissionConfig(value: RouteReadAudit | undefined): RouteReadAuditEmit | null {
  if (!value || "none" in value) return null;
  return value;
}

/**
 * Read a dot path out of a response payload, e.g. `"data.0.patientId"` — numeric segments index
 * arrays (JS indexes them by string key, so no special case is needed). Returns the value only when
 * it is a non-empty string; anything else (missing, wrong type, empty) reads as "not found".
 */
function atPath(payload: unknown, path: string): string | undefined {
  let cur: unknown = payload;
  for (const segment of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[segment];
  }
  return typeof cur === "string" && cur.length > 0 ? cur : undefined;
}

/**
 * The patient this read touched, for the §164.528 accounting join: route param first, then query
 * param, then the response payload. A route whose config names none of the three emits an event
 * with no patient attribution — correct for a read that genuinely has no single patient (an
 * org-wide queue), and the reason a patient-scoped route must name one of them.
 */
function patientIdOfRequest(
  cfg: RouteReadAuditEmit,
  params: Record<string, string>,
  query: unknown,
  body: unknown,
  payload: unknown,
  attributes: Record<string, unknown>,
): string | undefined {
  const fromParam = cfg.patientIdParam ? params[cfg.patientIdParam] : undefined;
  if (fromParam) return fromParam;
  const fromQuery = cfg.patientIdQueryParam
    ? (query as Record<string, unknown> | undefined)?.[cfg.patientIdQueryParam]
    : undefined;
  if (typeof fromQuery === "string" && fromQuery.length > 0) return fromQuery;
  const fromContext = cfg.patientIdContextAttribute
    ? attributes[cfg.patientIdContextAttribute]
    : undefined;
  if (typeof fromContext === "string" && fromContext.length > 0) return fromContext;
  if (cfg.patientIdBodyPath) {
    const fromBody = atPath(body, cfg.patientIdBodyPath);
    if (fromBody) return fromBody;
  }
  const paths = cfg.patientIdPayloadPath;
  for (const path of typeof paths === "string" ? [paths] : (paths ?? [])) {
    const found = atPath(payload, path);
    if (found) return found;
  }
  return undefined;
}

/**
 * {@link patientIdOfRequest}, with a uuid in ONE spelling. The accounting join compares `context.patientId` as text, and the uuid
 * format check accepts upper case, so a request that spelled the id in capitals would otherwise read the patient and leave no
 * trace in that patient's access history.
 */
function resolvePatientId(...args: Parameters<typeof patientIdOfRequest>): string | undefined {
  const id = patientIdOfRequest(...args);
  return id !== undefined && UUID_RE.test(id) ? id.toLowerCase() : id;
}

/** Every distinct patient id a multi-patient read disclosed: the array at `path`, each element's `key` (see `patientIdsPayload`). */
function disclosedPatientIds(cfg: RouteReadAuditEmit, payload: unknown): string[] {
  const spec = cfg.patientIdsPayload;
  if (!spec) return [];
  let cur: unknown = payload;
  for (const segment of spec.path.split(".")) {
    if (cur === null || typeof cur !== "object") return [];
    cur = (cur as Record<string, unknown>)[segment];
  }
  if (!Array.isArray(cur)) return [];
  const ids = cur
    .map((row) =>
      row && typeof row === "object" ? (row as Record<string, unknown>)[spec.key] : undefined,
    )
    .filter((v): v is string => typeof v === "string" && v.length > 0);
  return [...new Set(ids)];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OMITTED_FILTER_VALUE = "[omitted]";

/** Query keys that carry a typed search term on every list route. Their value is content, so no route can opt back in. */
const SEARCH_TERM_FILTER_KEYS = ["q", "search"] as const;

/**
 * The query as recorded on a list-read audit row: a search term's value (`q`, `search`) and any key the route
 * `omit`s keep their name but lose their value, so the row still shows the filter was used.
 */
export function listAuditFilter(
  query: unknown,
  omit: readonly string[] | undefined,
): Record<string, unknown> | undefined {
  if (!query || typeof query !== "object") return undefined;
  const filter = { ...(query as Record<string, unknown>) };
  for (const key of [...SEARCH_TERM_FILTER_KEYS, ...(omit ?? [])])
    if (key in filter) filter[key] = OMITTED_FILTER_VALUE;
  return filter;
}

/** Row count for a list read — an `items` array (cursor-page convention), a bare array, or the first array property. */
function rowCount(payload: unknown): number {
  if (Array.isArray(payload)) return payload.length;
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.items)) return obj.items.length;
    for (const v of Object.values(obj)) if (Array.isArray(v)) return v.length;
  }
  return 0;
}

/**
 * Install the read-audit coverage gate (+ emission when a DB client is present). Add BEFORE the module
 * routes are registered: the `onRoute` coverage hook only sees routes registered after it. `enforcedPrefixes`
 * is the set of PHI path prefixes under coverage; `db` enables the `preSerialization` emission hook.
 */
export function applyReadAuditCoverage(
  app: FastifyInstance,
  opts: { enforcedPrefixes: readonly string[]; db?: DbClient },
): void {
  app.addHook("onRoute", (route) => {
    if (!isGovernedReadRoute(route.method, route.url, opts.enforcedPrefixes)) return;
    const method = methodsOf(route.method).join(",");
    const routeId = `${method} ${route.url}`;
    const mode = routeReadAuditMode(route.config?.auditRead);
    if (!mode) {
      throw new ReadAuditCoverageError(
        `PHI read route '${routeId}' must declare config.auditRead — an emission config { resourceKind, patientIdParam?, fields? } or a justified waiver { none: "…" } (§2.5 read-audit completeness)`,
      );
    }
    // Records the intent (and throws if a waiver omits its justification) so a boot-time
    // assertReadAuditDeclared() / the M4 accounting can see the mounted PHI read surface.
    declareReadAudit(routeId, mode);
  });

  // EMISSION — write the actual read event on a successful response (needs a DB client to insert).
  const db = opts.db;
  if (!db) return;
  const emitted = new WeakSet<object>();
  /**
   * Write the read event for one successful response. `payload` is the parsed object when called from
   * preSerialization; from onSend (binary/string replies, which Fastify never serializes — GAP-013) it
   * is a Buffer/stream/string and is deliberately NOT inspected, so no PHI byte can reach the audit row.
   */
  const emit = async (
    request: FastifyRequest,
    reply: FastifyReply,
    payload: unknown,
    binary: boolean,
  ): Promise<void> => {
    try {
      const cfg = emissionConfig(request.routeOptions?.config?.auditRead);
      if (!cfg) return; // non-PHI route, or a justified waiver → nothing to emit
      // A failClosed route withholds its payload when the read cannot be audited, so a skipped emit is an error there.
      const cannotEmit = (why: string): void => {
        if (cfg.failClosed) throw new Error(`failClosed read audit could not be emitted: ${why}`);
      };
      if (reply.statusCode < 200 || reply.statusCode >= 300) return; // only successful reads
      const ctx = request.context;
      const params = (request.params ?? {}) as Record<string, string>;
      const auditOrganizationId = cfg.organizationIdParam
        ? params[cfg.organizationIdParam]
        : ctx?.organizationId;
      if (!ctx || !auditOrganizationId) {
        cannotEmit("no organization to account the read against");
        return; // unauthenticated/no-org — the route denied anyway
      }
      if (binary && (cfg.list || cfg.patientIdPayloadPath || cfg.patientIdsPayload)) {
        // A non-JSON body has no rows/fields to read: such a config on this route is a coding error.
        request.log.error(
          { url: request.routeOptions?.url },
          "read-audit: list/patientIdPayloadPath config on a non-JSON response cannot be honored",
        );
        return;
      }
      const patientId = resolvePatientId(
        cfg,
        params,
        request.query,
        request.body,
        binary ? undefined : payload,
        ctx.attributes ?? {},
      );
      // The service principal's userId is the literal "system", not a uuid: audit it as no user (#680).
      const actorUserId = ctx.attributes?.actorKind === "system" ? "" : ctx.userId || "";
      const auditCtx: AuditContext = {
        organizationId: auditOrganizationId,
        userId: actorUserId || null,
        ...(ctx.attributes?.actorKind === "system" ? { actorKind: "system" as const } : {}),
        correlationId: ctx.correlationId,
        requestId: request.id,
        sourceIp: ctx.ip,
        userAgent: ctx.userAgent,
      };
      await withOrgContext(
        db,
        { organizationId: auditOrganizationId, userId: actorUserId },
        async (tx) => {
          if (cfg.list) {
            const rawListId =
              cfg.listResourceId && cfg.resourceIdParam ? params[cfg.resourceIdParam] : undefined;
            // Only a well-formed uuid ever reaches the resource_id column (a loose param schema must not fail the insert).
            const listResourceId = rawListId && UUID_RE.test(rawListId) ? rawListId : undefined;
            await auditListRead(tx, auditCtx, {
              resourceKind: cfg.resourceKind,
              count: rowCount(payload),
              ...(listResourceId ? { resourceId: listResourceId } : {}),
              // An opted-in list whose param is not a uuid keeps it here instead of as the resource id. Every other list
              // route's filter is the request query alone, exactly as before.
              filter: {
                ...listAuditFilter(request.query, cfg.filterOmit),
                ...(cfg.listResourceId &&
                cfg.resourceIdParam &&
                params[cfg.resourceIdParam] &&
                !listResourceId
                  ? { [cfg.resourceIdParam]: params[cfg.resourceIdParam] }
                  : {}),
              },
              patientId,
            });
          } else {
            // A single chart open: account it against the resource (defaults to the patient, §164.528).
            const resourceId =
              (cfg.resourceIdParam ? params[cfg.resourceIdParam] : undefined) ??
              (cfg.resourceIdPayloadPath && !binary
                ? atPath(payload, cfg.resourceIdPayloadPath)
                : undefined) ??
              patientId ??
              "";
            // A read that disclosed several patients is accounted against EACH of them (one event per patient).
            // Nothing to account against (an empty result that names no resource and no patient): an insert with an empty
            // resource id fails on the uuid cast and was only logged. There is no disclosure, so emit nothing.
            if (!resourceId && !patientId && !cfg.patientIdsPayload) {
              cannotEmit("the read names no resource and no patient");
              return;
            }
            const disclosed = binary ? [] : disclosedPatientIds(cfg, payload);
            if (!resourceId && disclosed.length === 0) {
              cannotEmit("the read disclosed no resource and no patient");
              return;
            }
            const attributed = disclosed.length > 0 ? disclosed : [patientId];
            for (const attributedPatientId of attributed) {
              const attributedResourceId =
                resourceId ||
                (cfg.resourceKind === "patient" ? attributedPatientId : undefined) ||
                "";
              await auditPhiRead(tx, auditCtx, {
                resourceKind: cfg.resourceKind,
                resourceId: attributedResourceId,
                patientId: attributedPatientId,
                fields: cfg.fields,
                severity: cfg.severity,
              });
            }
          }
        },
      );
    } catch (err) {
      const cfg = emissionConfig(request.routeOptions?.config?.auditRead);
      if (cfg?.failClosed) throw err;
      // Best-effort: a read-audit write failure is logged, never fatal (a hiccup must not 500 a read).
      request.log.error({ err }, "read-audit emission failed");
    }
  };

  app.addHook("preSerialization", async (request, reply, payload) => {
    emitted.add(request);
    await emit(request, reply, payload, false);
    return payload;
  });
  // GAP-013: Fastify skips preSerialization for Buffer/stream/string payloads, so those replies were
  // never audited. onSend sees every reply; emit here only when preSerialization did not run.
  app.addHook("onSend", async (request, reply, payload) => {
    if (!emitted.has(request)) await emit(request, reply, payload, true);
    return payload;
  });
}
