// @chartwarden/portal — Module 31 Patient/Family Portal PWA. The domain-contract re-exports (M31-T01) plus the
// §5.1 screen registry (M31-T08): the caregiver/bereaved surface built against the module's generated client.

export type { PortalAppProps } from "./app";
export { PortalApp } from "./app";
export * from "./domain";
export type { PortalScreenMeta } from "./screens/manifest";
export { PORTAL_SCREEN_MANIFEST } from "./screens/manifest";
export type { PortalScreen } from "./screens/registry";
export { createPortalRegistry, portalScreens } from "./screens/registry";
