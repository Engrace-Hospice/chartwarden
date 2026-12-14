// @chartwarden/audit — action catalog barrel (M4-T10; M4 spec §4.6). The typed, queryable taxonomy
// of every auditable action, consolidated from each owner module's slice, with the boot-time
// namespace/uniqueness validation (§4.6.7) and the `audit_action_catalog` UPSERT projection.
export type { ActionCatalogEntry, ModuleActionCatalog } from "./types";
export { SYSTEM_ACTION_CATALOG } from "./system";
export { AUDIT_ARCHIVE_ACTIONS, M1_ACTION_CATALOG } from "./m1";
export { M2_ACTION_CATALOG } from "./m2";
export { M3_ACTION_CATALOG } from "./m3";
export { M4_ACTION_CATALOG } from "./m4";
export { M6_ACTION_CATALOG } from "./m6";
export { M7_ACTION_CATALOG } from "./m7";
export { M8_ACTION_CATALOG } from "./m8";
export { M10_ACTION_CATALOG } from "./m10";
export { M15_ACTION_CATALOG } from "./m15";
export { M17_ACTION_CATALOG } from "./m17";
export { M23_ACTION_CATALOG } from "./m23";
export { M24_ACTION_CATALOG } from "./m24";
export { M35_ACTION_CATALOG } from "./m35";
export { M36_ACTION_CATALOG } from "./m36";
export { M38_ACTION_CATALOG } from "./m38";
export { M39_ACTION_CATALOG } from "./m39";
export { M40_ACTION_CATALOG } from "./m40";
export { M5_ACTION_CATALOG } from "./m5";
export {
  type ActionCatalogViolation,
  type AuditActionCatalogRow,
  ACTION_CATALOG,
  actionCatalogRows,
  assertActionCatalogValid,
  isRegisteredAction,
  validateActionCatalog,
} from "./registry";
