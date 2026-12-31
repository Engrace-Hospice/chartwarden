/**
 * An edit or replacement rewrites a claim's lines from input that cannot name a face-to-face, so the source is
 * carried over from the stored lines here and never taken from a caller. A line with no stored match stays
 * unsourced, which holds the claim (`f2f_g0679_hold`).
 */
import { G0679_HCPCS, G0679_REVENUE_CODE } from "@chartwarden/billing";

interface LineKey {
  readonly hcpcsCode?: string | null;
  readonly revenueCode: string;
  readonly serviceDateFrom: string;
}

/** The source for each of `lines`, in order; each stored G0679 line backs at most one. */
export function carryF2fSources(
  lines: readonly LineKey[],
  stored: readonly (LineKey & { readonly sourceFaceToFaceId: string | null })[],
): (string | null)[] {
  const isG0679 = (l: LineKey) =>
    l.hcpcsCode === G0679_HCPCS && l.revenueCode === G0679_REVENUE_CODE;
  const unused = stored.filter(isG0679);
  return lines.map((line) => {
    if (!isG0679(line)) return null;
    const at = unused.findIndex((s) => s.serviceDateFrom === line.serviceDateFrom);
    return at < 0 ? null : (unused.splice(at, 1)[0]?.sourceFaceToFaceId ?? null);
  });
}
