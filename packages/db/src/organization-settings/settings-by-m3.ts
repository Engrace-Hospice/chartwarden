// @chartwarden/db — M3's organization-settings contributions (M1 Foundation §3.15.1).
//
// Same contribution pattern as `settings-by-m5.ts`: the key belongs to M3, the registry is M1's.
import { Type } from "@sinclair/typebox";
import type { ModuleSettingsContribution } from "./types";

export const M3_ORGANIZATION_SETTINGS: ModuleSettingsContribution = [
  {
    settingsKey: "breakglass_cosign_required",
    registeredByModule: "m3",
    description:
      "When true, a §7.4 break-glass invocation opens as `cosign_pending` (no access until a " +
      "second party co-signs) instead of `active`. Tenant policy — never the caller's request: " +
      "letting the invoker choose lets one permission self-issue an un-cosigned emergency grant.",
    typeBoxSchema: Type.Boolean(),
    uniqueAcrossTenants: false,
    // Default FALSE, deliberately. `cosign_pending` grants no access (the checker requires
    // status='active'), so defaulting to true would withhold emergency chart access until a
    // co-signer acts — the opposite of what break-glass exists for. A tenant that wants the
    // stricter posture opts in; the safety property fixed here is that the CALLER cannot choose.
    defaultValue: false,
    required: false,
  },
  {
    settingsKey: "breakglass_daily_invoke_cap",
    registeredByModule: "m3",
    description:
      "The most break-glass grants ONE user may open in any rolling 24 hours (CW-AC-03). The invoke " +
      "that would exceed it is refused with 429 BREAKGLASS_DAILY_CAP_REACHED and raises the " +
      "`access.break_glass_cap_reached` alert. Every grant counts, whatever became of it (revoked, " +
      "expired, still pending a co-signature), so revoking does not hand the quota back. Tenant " +
      "policy, changed only through the audited, step-up-gated PUT /api/v1/breakglass/policy.",
    typeBoxSchema: Type.Integer({ minimum: 1, maximum: 100 }),
    uniqueAcrossTenants: false,
    // Default 5, deliberately conservative: a covering clinician opens a handful of charts in an
    // emergency shift, and the person who needs a sixth is the one Compliance wants to hear about
    // (the refusal alerts). A tenant with a larger on-call pool raises it; it can never be switched off.
    defaultValue: 5,
    required: false,
  },
];
