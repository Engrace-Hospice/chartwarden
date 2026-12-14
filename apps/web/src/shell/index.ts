// apps/web/src/shell — M1 app-shell barrel (ADR-0030).

export type { ActorContextResponse, RouteGuardOutcome } from "./actor-session";
export { canSeeScreen, guardChromedRoute, isScreenDenied, toSession } from "./actor-session";
export type { AppShellProps } from "./app";
export { AppShell } from "./app";
export type { GlobalResponseSignal } from "./global-response-signal";
export {
  handleObservedResponse,
  mayCarryTenantRefusal,
  onSessionExpired,
  setGlobalResponseSignal,
  signalForStatus,
  tenantSignalFromResponse,
} from "./global-response-signal";
export { AppLayout, HomeScreen } from "./layout";
export type { WebScreen, WebScreenDescriptor, WebScreenModule } from "./screen-registry";
export { createScreenRegistry } from "./screen-registry";
export type {
  ActorSessionProviderProps,
  Session,
  SessionProviderProps,
  SessionState,
  SessionStatus,
} from "./session";
export { ActorSessionProvider, SessionProvider, useSession, useSessionState } from "./session";
export {
  Forbidden,
  Maintenance,
  NotFound,
  Offline,
  ServerError,
  SessionExpired,
  Suspended,
  TenantUnavailable,
  systemScreens,
} from "./system-pages";
