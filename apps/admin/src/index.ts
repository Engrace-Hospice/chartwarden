// @chartwarden/admin — the ChartWarden-staff Platform-Ops console SPA (M34 §5.1 shell + the M35 §5.2
// subscription-billing slice, ADR-0030). Public surface: the shell app + its registry host contract.

export type { AdminAppProps } from "./app";
export { AdminApp } from "./app";
export type { AdminScreen, AdminScreenDescriptor, AdminScreenModule } from "./shell/registry";
export { createAdminRegistry } from "./shell/registry";
