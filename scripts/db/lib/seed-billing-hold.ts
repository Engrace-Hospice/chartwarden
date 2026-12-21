/** A synthetic billing seed may omit a claim only for this explicit tenant configuration hold. */
export function isClearinghouseNotChosenBillingBlock(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const error = (value as { error?: unknown }).error;
  if (typeof error !== "object" || error === null || !("code" in error) || !("details" in error))
    return false;
  const body = error as { code?: unknown; details?: unknown };
  return (
    body.code === "CLAIMS_BILLING_ADDON_REQUIRED" &&
    Array.isArray(body.details) &&
    body.details.some(
      (detail) =>
        typeof detail === "object" &&
        detail !== null &&
        "code" in detail &&
        (detail as { code?: unknown }).code === "clearinghouse_not_chosen",
    )
  );
}

export class ClearinghouseChoiceNotConfigured extends Error {
  constructor() {
    super("synthetic tenant has no active clearinghouse choice");
    this.name = "ClearinghouseChoiceNotConfigured";
  }
}
