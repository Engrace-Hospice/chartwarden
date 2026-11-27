// apps/backend/src/modules/03-authorization/break-glass-policy.ts — the per-tenant break-glass policy (CW-AC-03).
//
// Two tenant settings govern an invoke, both registered by M3 in `settings-by-m3.ts`:
//   • `breakglass_cosign_required` — a grant opens `cosign_pending` (no access) until a second person co-signs it.
//   • `breakglass_daily_invoke_cap` — the most grants ONE user may open in any rolling 24 hours.
// Neither is ever the caller's choice. They are read server-side at invoke and changed only through the audited,
// step-up-gated `PUT /api/v1/breakglass/policy`. A malformed stored value reads as that key's REGISTERED DEFAULT: a bad cap
// reads as 5, never as "no cap"; a bad co-sign reads as its default, which is OFF (the invoke's existing fail-safe: a pending
// glass grants nothing, so a true default would withhold emergency access). The PUT validates both, so only a direct database
// write can store a malformed value.
import { organizationSettingsReader } from "@chartwarden/db";

/** The rolling window the per-user cap counts over. */
export const BREAK_GLASS_INVOKE_WINDOW_MS = 24 * 60 * 60 * 1000;

export const BREAK_GLASS_COSIGN_KEY = "breakglass_cosign_required";
export const BREAK_GLASS_CAP_KEY = "breakglass_daily_invoke_cap";

export interface BreakGlassPolicy {
  readonly cosignRequired: boolean;
  readonly dailyInvokeCap: number;
}

/** What a PUT may change; an omitted field keeps the tenant's current value. */
export type BreakGlassPolicyPatch = Partial<BreakGlassPolicy>;

export interface BreakGlassPolicyChange {
  readonly before: BreakGlassPolicy;
  readonly after: BreakGlassPolicy;
}

/** Read and (for an admin) change one organization's break-glass policy. */
export interface BreakGlassPolicyStore {
  get(organizationId: string): Promise<BreakGlassPolicy>;
  update(
    organizationId: string,
    actorUserId: string,
    patch: BreakGlassPolicyPatch,
  ): Promise<BreakGlassPolicyChange>;
}

function settingOrDefault<T>(settings: Record<string, unknown> | null, key: string): T {
  try {
    return organizationSettingsReader.get<T>(settings, key) as T;
  } catch {
    // A stored value that fails its schema must not become "no cap" or "no co-sign": fall back to the registered default.
    return organizationSettingsReader.get<T>(null, key) as T;
  }
}

/** The effective policy for a stored `organization.settings` object (absent keys read as the registered defaults). */
export function readBreakGlassPolicy(settings: Record<string, unknown> | null): BreakGlassPolicy {
  return {
    cosignRequired: settingOrDefault<boolean>(settings, BREAK_GLASS_COSIGN_KEY) === true,
    dailyInvokeCap: settingOrDefault<number>(settings, BREAK_GLASS_CAP_KEY),
  };
}

/** The settings keys a patch writes (only the fields it names). */
export function policyPatchToSettings(patch: BreakGlassPolicyPatch): Record<string, unknown> {
  return {
    ...(patch.cosignRequired === undefined
      ? {}
      : { [BREAK_GLASS_COSIGN_KEY]: patch.cosignRequired }),
    ...(patch.dailyInvokeCap === undefined ? {} : { [BREAK_GLASS_CAP_KEY]: patch.dailyInvokeCap }),
  };
}

/** In-memory policy store for the slice and unit tests (the durable one is `createDbBreakGlassPolicyStore`). */
export function createInMemoryBreakGlassPolicyStore(
  initial: Readonly<Record<string, BreakGlassPolicyPatch>> = {},
): BreakGlassPolicyStore {
  const byOrg = new Map(Object.entries(initial));
  const current = (organizationId: string): BreakGlassPolicy =>
    readBreakGlassPolicy(policyPatchToSettings(byOrg.get(organizationId) ?? {}));
  return {
    async get(organizationId) {
      return current(organizationId);
    },
    async update(organizationId, _actorUserId, patch) {
      const before = current(organizationId);
      byOrg.set(organizationId, { ...(byOrg.get(organizationId) ?? {}), ...patch });
      return { before, after: current(organizationId) };
    },
  };
}
