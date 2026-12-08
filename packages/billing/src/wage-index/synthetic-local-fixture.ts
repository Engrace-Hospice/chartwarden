/** Reserved provenance prefix for values used only by the isolated local synthetic billing-preparation lane. */
export const SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_PREFIX = "synthetic-local-only:";
/** The only provider identity eligible for the local neutral factor; this is not a CMS CCN. */
export const SYNTHETIC_LOCAL_WAGE_INDEX_CCN = "SYN001";
/** Fixed non-CMS fixture used only to render a local draft during isolated synthetic preparation. */
export const SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL = "1.0000";
export const SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_REFERENCE =
  "synthetic-local-only: neutral factor 1.0000; not a CMS value and not for payer transmission";
export const SYNTHETIC_LOCAL_WAGE_INDEX_ENTRY_REASON =
  "Local claim-assembly demonstration only; this neutral factor is not CMS-sourced and cannot qualify a payer submission.";
