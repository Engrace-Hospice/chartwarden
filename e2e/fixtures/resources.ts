// Runtime discovery for seeded, non-patient resources used by the #852 dynamic route walk.
// IDs come from authenticated product APIs in the current tenant; none are copied from seed constants.
import type { Page } from "@playwright/test";

interface IdRow {
  readonly id?: unknown;
}

async function getJson(page: Page, path: string): Promise<unknown> {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
    return response.json();
  }, path);
}

function firstId(value: unknown, key: "items" | "orders", source: string): string {
  const rows = (value as Record<string, unknown> | null)?.[key];
  const id = Array.isArray(rows) ? (rows[0] as IdRow | undefined)?.id : undefined;
  if (typeof id !== "string" || !id) {
    throw new Error(`e2e fixtures: ${source} returned no seeded resource id`);
  }
  return id;
}

/**
 * The demo tenant is an unconfigured Medicaid tenant on purpose (billing.spec.ts header): assembly is refused
 * with clearinghouse_not_chosen and no claim exists. The claim screens are then walked on this well-formed
 * id, which scans their "claim not found" state instead of failing discovery.
 */
const NO_CLAIM_ID = "00000000-0000-4000-8000-000000000000";

function firstIdOrNone(value: unknown): string {
  const rows = (value as Record<string, unknown> | null)?.items;
  if (!Array.isArray(rows)) {
    throw new Error("discoverSeededResourceIds: the Medicaid claims response has no items list");
  }
  const id = (rows[0] as IdRow | undefined)?.id;
  return typeof id === "string" && id ? id : NO_CLAIM_ID;
}

export interface SeededResourceIds {
  readonly admissionId: string;
  readonly medicaidClaimId: string;
  readonly medicationOrderId: string;
}

/** Resolve one seeded resource of each supported kind through the signed-in browser session. */
export async function discoverSeededResourceIds(
  page: Page,
  patientId: string,
): Promise<SeededResourceIds> {
  const [admissions, medicaidClaims, medicationOrders] = await Promise.all([
    getJson(page, `/api/v1/patients/${encodeURIComponent(patientId)}/admissions`),
    getJson(page, "/api/v1/medicaid-claims?limit=1"),
    getJson(page, "/api/v1/medication-orders"),
  ]);
  return {
    admissionId: firstId(admissions, "items", "patient admissions"),
    medicaidClaimId: firstIdOrNone(medicaidClaims),
    medicationOrderId: firstId(medicationOrders, "orders", "medication orders"),
  };
}
