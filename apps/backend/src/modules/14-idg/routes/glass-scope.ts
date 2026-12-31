// apps/backend/src/modules/14-idg/routes/glass-scope.ts — CW-AC-03 stage 8: the IDG meeting read under break-glass.
//
// A meeting spans several patients and an emergency grant names exactly one, so a meeting read opens under a glass only
// as a view NARROWED to that one patient. The mechanism is the shared one (`requireAbac`'s break-glass branch asks the
// denied predicate's registered subject resolver which patient the target is about); this file only
//   1. names the patient: the route opts in by putting it on the target (`idgGlassTarget`), from the query (a list read)
//      or the path (the by-patient packet read); the resolver then confirms the meeting really includes that patient;
//   2. remembers it: when the glass, not the caller's own location scope, opened the read, the patient is flagged on the
//      request so every per-patient filter in the handler (`patientScopeFactsOf`) keeps that patient and nothing else.
// A route that does not use `glassMeetingScope` (minutes, the roster, every write) names no patient and stays shut.
import { type AbacTarget, BREAK_GLASS_ATTRIBUTE, requireAbac } from "@chartwarden/auth";
import type { PreHandler } from "@chartwarden/shared/route-kit";
import { ForbiddenError } from "@chartwarden/types";
import { GLASS_PATIENT_TARGET_KEY } from "../abac-predicates";
import { IDG_GLASS_PATIENT_ATTRIBUTE } from "./caseload-scope";

/** Where the glassed patient is named: the query string of a meeting read, or the path of the by-patient packet read. */
export type GlassPatientSource = "query" | "params";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The patient a request names for the glass: a single uuid string, else nobody (repeated, empty or malformed). */
export function glassPatientIdOf(
  request: { readonly query?: unknown; readonly params?: unknown },
  source: GlassPatientSource,
): string | null {
  const bag = source === "query" ? request.query : request.params;
  const named = bag && typeof bag === "object" ? (bag as Record<string, unknown>).patientId : null;
  return typeof named === "string" && UUID_PATTERN.test(named) ? named : null;
}

/** The meeting route's params, plus the glassed patient when one was named. */
export function idgGlassTarget(params: unknown, glassPatientId: string | null): AbacTarget {
  const base: AbacTarget = params && typeof params === "object" ? { ...params } : {};
  return glassPatientId === null ? base : { ...base, [GLASS_PATIENT_TARGET_KEY]: glassPatientId };
}

/**
 * `idg_meeting_scope`, break-glass-eligible for ONE patient. The caller's own location scope passes exactly as before
 * (no narrowing). Otherwise an active glass over the named patient, who must be on the meeting, opens a GET/HEAD and the
 * request is flagged for narrowing; anything else is the same 403 as the plain guard.
 */
export function glassMeetingScope(action: string, source: GlassPatientSource): PreHandler {
  const gate = requireAbac(action, "idg_meeting_scope", {
    getTarget: (request) => idgGlassTarget(request.params, glassPatientIdOf(request, source)),
  }) as PreHandler;
  return async (request, reply) => {
    await gate(request, reply);
    const ctx = request.context;
    if (ctx?.attributes[BREAK_GLASS_ATTRIBUTE] === undefined) return; // the caller's own scope opened it
    const patientId = glassPatientIdOf(request, source);
    // Cannot happen (a grant is per patient, and the resolver found none without one): fail closed rather than widen.
    if (patientId === null) throw new ForbiddenError("break-glass names no patient for this read");
    ctx.attributes[IDG_GLASS_PATIENT_ATTRIBUTE] = patientId;
  };
}
