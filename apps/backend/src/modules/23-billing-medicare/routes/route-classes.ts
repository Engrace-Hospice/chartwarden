// apps/backend/src/modules/23-billing-medicare/routes/route-classes.ts — ADR-0110 D5: which M23 routes start NEW
// claims-billing work (gated by the add-on) and which stay open. Ordered, first match wins: the new-work exceptions
// come before the open prefix that would otherwise cover them. NOE / NOTR / transfer notices, voids, draft edits,
// validation, acknowledgments and configuration stay OPEN (CMS 5-day deadlines; finish in-flight work).
// Submitting a VOID claim (TOB 818) is exempt from the submit rule when `isVoidClaim` is bound (index.ts).
// `claims-billing-route-classes.test.ts` fails on an unclassified mutating route or a rule that matches nothing.
import { type RouteClassRule, exemptByRouteId } from "../../../bootstrap/claims-billing-gate";

/** Reads whether the org's claim is a void (TOB 818) — bound at the composition root over the database. */
export type IsVoidClaim = (organizationId: string, claimId: string) => Promise<boolean>;
/** Server-side test-lane identity check; only the assembly route may use it as a local preparation exception. */
export type IsSyntheticBillingPreparation = (
  organizationId: string,
  userId: string,
) => Promise<boolean>;

/**
 * The rules. With `isVoidClaim`, submitting a VOID claim is exempt from the gate (a void retracts a claim already sent;
 * the owner keeps voids available without the add-on). Replacements (817) stay new work.
 */
export function m23RouteClasses(
  isVoidClaim?: IsVoidClaim,
  isSyntheticBillingPreparation?: IsSyntheticBillingPreparation,
): readonly RouteClassRule[] {
  return [
    {
      cls: "new_work",
      method: "POST",
      path: "/api/v1/billing/claims/assemble",
      ...(isSyntheticBillingPreparation
        ? {
            exempt: async (request) => {
              const organizationId = request.context?.organizationId;
              const userId = request.context?.userId;
              if (typeof organizationId !== "string" || typeof userId !== "string") return false;
              return isSyntheticBillingPreparation(organizationId, userId);
            },
          }
        : {}),
    },
    {
      cls: "new_work",
      method: "POST",
      path: "/api/v1/billing/claims/:id/submit",
      ...(isVoidClaim ? { exempt: exemptByRouteId(isVoidClaim) } : {}),
    },
    { cls: "new_work", method: "POST", path: "/api/v1/billing/claims/:id/replace" },
    { cls: "new_work", method: "POST", path: "/api/v1/billing/eligibility/check" },
    { cls: "new_work", method: "POST", path: "/api/v1/billing/dde-items" },
    { cls: "new_work", method: "POST", path: "/api/v1/billing/dde-items/:id/record-submission" },
    { cls: "new_work", method: "POST", path: "/api/v1/billing/dde-items/:id/submit-via-provider" },
    { cls: "new_work", method: "POST", path: "/api/v1/billing/dde-items/:id/retry" },
    { cls: "open", method: "*", path: "/api/v1/billing/claims/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/eligibility/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/dde-items/*" },
    { cls: "open", method: "*", path: "/api/v1/claims/*" },
    { cls: "open", method: "*", path: "/api/v1/noe-records/*" },
    { cls: "open", method: "*", path: "/api/v1/notr-records/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/transfer-notices/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/clearinghouse-attempts/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/rule-configs/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/validation-overrides/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/claim-validation-summary/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/sequestration-policies/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/mac-credentials/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/edi-profiles/*" },
    // Provider and payer routing are configuration; they do not start a claim or eligibility transaction.
    { cls: "open", method: "*", path: "/api/v1/billing/medicare-provider-routing/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/claimmd-medicare-routing/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/medicare-notice-issues/*" },
    // ADR-0053 amendment 2026-11-06: choosing the clearinghouse is configuration, never new claims work.
    { cls: "open", method: "*", path: "/api/v1/tenant/clearinghouse/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/rate-tables/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/visit-charge-schedules/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/wage-indexes/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/ar-dashboard/*" },
    { cls: "open", method: "*", path: "/api/v1/billing/metrics/*" },
    { cls: "open", method: "*", path: "/api/v1/internal/billing/*" },
    { cls: "open", method: "*", path: "/api/v1/admin/billing/*" },
  ];
}

/** The rules without the void exemption (route enumeration and tests). */
export const M23_ROUTE_CLASSES: readonly RouteClassRule[] = m23RouteClasses();
