# Staff Mobile UX Audit

## Repository finding

There is no native staff mobile application under `apps/` in the audited checkout. `packages/mobile-offline` contains offline domain support, not a mobile notification-center implementation. The repository includes APNs and FCM v1 transport adapters under `packages/messaging/src/dispatch/native-push-transports.ts` and production binding code under M36 delivery. This proves a server transport path exists, not that an app receives or presents pushes.

## Unverified mobile behavior

No code was found here to establish app icon badges, notification channels/categories, foreground/background handling, cold-start navigation, token rotation/removal, notification replacement/collapse, offline sync, cross-device read sync, accessibility, or native preferences. FCM/APNs transport has generic payload and finite TTL; provider acceptance is not display or human receipt. No collapse/replacement identifier was found in the inspected request construction, so repeated distinct alerts could accumulate OS cards if a consuming app displays every send.

## Audit disposition

Mobile UX is **incomplete/unverified**, not absent from the product as a whole. The architecture ADR and `docs/mobile/` describe a separate React Native/Expo app, but documentation does not prove implementation. Follow-up requires the actual mobile repository, synthetic account/device, and a non-delivering test transport or provider sandbox; none was accessed here.
