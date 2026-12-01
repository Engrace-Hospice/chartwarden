// @chartwarden/mdm — the resolution & merge-redirect engine (M40-T04, spec §2.1, §7.1–7.2).
// Pure, DB-agnostic core: the transparent merge-redirect chase (§7.2) + the canonical+overlay
// join (§2.3). The DB-backed `MdmEntityProvider` (T05) composes these over per-kind Drizzle
// queries; the unit tests drive them over an in-memory row set.

export {
  type CanonicalRedirectRow,
  type CanonicalRowLoader,
  MAX_REDIRECT_DEPTH,
  type MergeRedirect,
  MergeRedirectError,
  type ResolvedStatus,
  followMerge,
  resolveRedirect,
} from "./follow-merge";

export { type ResolvedEntity, joinOverlay } from "./overlay-join";
