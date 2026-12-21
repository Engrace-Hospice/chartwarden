// @chartwarden/messaging — D9 tenant-offboarding destruction (M36-T10, spec §7.8 / §11 D9).
export {
  type MessagingEraseResult,
  type MessagingEraseStore,
  eraseTenantMessaging,
} from "./eraseFn";
export {
  DekDestroyedError,
  type InMemoryMessagingEraseStore,
  type MessagingEraseSeed,
  type SeedCrossTenantRow,
  type SeedMessage,
  type SeedStructuralRow,
  createInMemoryMessagingEraseStore,
} from "./in-memory-erase-store";
