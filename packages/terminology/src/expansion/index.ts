// @chartwarden/terminology — value-set expansion engine (M38-T07, §7.5).
// Materialized expansion + the B-tree membership lookup + the §2.5 freshness invariant.

export {
  type ExpansionRow,
  type SystemVersionLoad,
  type ValueSetMemberRow,
  computeExpansion,
  expansionIncludesAsOf,
  isExpansionStale,
  isMemberAtAsOf,
  memberRowAtAsOf,
  staleIncludedSystems,
  toExpansionMember,
} from "./expansion";
