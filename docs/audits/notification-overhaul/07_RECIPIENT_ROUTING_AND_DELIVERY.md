# Recipient Routing and Delivery

## Recipient resolution

M36 supports resolver families such as care team, on-call, discipline, role set, tenant admins and payload-supplied user ids. The rule seed names a resolver and arguments; it does not guarantee a nonempty audience. The final delivery audience is revalidated under organization scope for active membership/user state before a new alert insert. Portal recipients have a distinct membership path for allowlisted portal events. A duplicate correlation returns before new rows are added, so recipients are not dynamically refreshed for an already-persisted alert.

The RN rule uses an organization `role_set` (`don`, `clinical_lead`, `org_admin`) with no unit or provider-entity argument. It is not an on-duty resolver. The code comments explain this as nearest available platform roles; roles for charge nurse/admissions/facilities/medical director are not represented in that audience. Active org membership is revalidated at persistence; whether each recipient can act on a particular unit is separate from notification visibility.

## Channel planning and execution

The in-app floor is added for every resolved recipient. Out-of-band routes depend on a rule override or preferences, policy, verified endpoint and event class. Quiet-hours, vacation forwarding and eligible snooze rules affect non-designated routes. Designated events are a separate hard-coded set: urgent message, ack request/reassignment/escalation and emergency sent. `systemLocked` is not synonymous with designated and does not alone prove quiet-hours bypass.

Transports include Web Push, FCM v1, APNs, Twilio SMS/voice and Postmark email. They bind only when runtime configuration is valid; otherwise the deny transport settles as not configured. Voice has a database/runtime guard for critical field-safety only. Push payload sanitizers use generic text and opaque links. Native FCM/APNs transports settle on provider acceptance; that is not proof that the OS displayed it or a person saw it. The inspected push requests contain no collapse/replacement identifier, so unique hourly alert rows may become separate OS cards if the client presents each send.

## State meanings

`planned`/`pending` means a delivery row is queued for dispatch; vendor accepted/sent, delivered, failed, skipped, read and acknowledged are separate states. Provider message ids and callbacks are transport evidence, not clinical completion. A successful in-app alert row does not prove the source obligation was acted upon.

## Missing proof

No real endpoint, push device, provider callback or operational configuration was inspected. No notification was sent. Per-rule resolver reachability, resource authorization, provider-entity/location scope, offboarding cleanup and delivery failure recovery require targeted tests or runtime evidence.
