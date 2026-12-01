// apps/backend/src/bootstrap/realtime — ADR-0054 realtime transport (M1 infra). Owner of the socket.io,
// @socket.io/redis-adapter and @socket.io/redis-emitter imports (VENDOR_ADAPTERS in both manifests).
export { realtimeClientKey } from "./client-key";
export { type RealtimeEmitterPort, createRealtimeEmitter } from "./emitter";
export {
  type RealtimeHandle,
  type RealtimeLog,
  type RealtimeOptions,
  type RealtimePrincipal,
  sessionRoom,
  startRealtimeServer,
} from "./server";
export { type RealtimeAuditEvent, createRealtimeTelemetry } from "./telemetry";
