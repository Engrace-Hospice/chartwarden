// apps/backend/src/modules/34-saas-tenant-platform/local-provisioning.ts — `tenant.provision` WITHOUT the external
// provision gateway, for a single-VPS deployment (opt-in via M34_LOCAL_PROVISIONING_ENABLED; bootstrap/env.ts).
//
// The gateway client (provision-gateway.ts) bundles four jobs behind one HTTP service: wrap a DEK, ensure tenant storage
// prefixes, deliver the first-admin invitation, and destroy a tenant's storage scope. The composition root already has
// local answers for the first two (the M34_TENANT_KEK ring and the S3 tenant-storage provisioner). This file supplies the
// third: an in-process `InvitationDeliveryPort` over the M36 transactional-email transport, plus the pure gate that decides
// whether the capability may open. Storage destruction and DEK rotation stay gateway-only and are not touched here.
//
// The raw invitation token exists only in `invitationUrl`, and `invitationUrl` goes only to the transport. There is no
// "show the link" or "log the link" path: a failed or unbound transport fails the job step, and the worker's transaction
// rolls the invitation row back so the retry mints a fresh token.
import type { InvitationDeliveryPort } from "./invitation-token";
import { type M34QueueName, M34_QUEUES } from "./jobs/index";

/** What this adapter sends through (M36's `TransactionalEmailTransport`, structurally: M34 takes no edge on M36). */
export interface LocalInvitationTransport {
  send(message: { to: string; subject: string; text: string }): Promise<unknown>;
}

export type M34LocalProvisioningErrorCode =
  | "M34_LOCAL_INVITATION_INVALID"
  | "M34_LOCAL_INVITATION_SEND_FAILED"
  | "M34_LOCAL_ACCEPT_URL_INVALID"
  | "M34_LOCAL_PROVISIONING_GATEWAY_CONFLICT";

/** A typed failure that carries a CODE, never the recipient, the link or the provider's own message. */
export class M34LocalProvisioningError extends Error {
  readonly code: M34LocalProvisioningErrorCode;
  constructor(code: M34LocalProvisioningErrorCode) {
    super(code);
    this.name = "M34LocalProvisioningError";
    this.code = code;
  }
}

export const LOCAL_INVITATION_SUBJECT = "You have been invited to set up an administrator account";

// A deliberately plain address shape: one `@`, no whitespace, no angle brackets. A CR/LF in `to` must never reach a
// provider as a header.
const RECIPIENT_SHAPE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

function isHttpsUrlWithoutCredentials(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

export function createLocalInvitationDelivery(input: {
  readonly transport: LocalInvitationTransport;
  readonly acceptBaseUrl: string;
  readonly acceptBaseUrlFor?: InvitationDeliveryPort["acceptBaseUrlFor"];
}): InvitationDeliveryPort {
  if (!isHttpsUrlWithoutCredentials(input.acceptBaseUrl)) {
    throw new M34LocalProvisioningError("M34_LOCAL_ACCEPT_URL_INVALID");
  }
  return {
    acceptBaseUrl: input.acceptBaseUrl,
    ...(input.acceptBaseUrlFor ? { acceptBaseUrlFor: input.acceptBaseUrlFor } : {}),
    async send({ to, invitationUrl, expiresAt }) {
      if (
        !RECIPIENT_SHAPE.test(to) ||
        !isHttpsUrlWithoutCredentials(invitationUrl) ||
        Number.isNaN(expiresAt.getTime())
      ) {
        throw new M34LocalProvisioningError("M34_LOCAL_INVITATION_INVALID");
      }
      try {
        await input.transport.send({
          to,
          subject: LOCAL_INVITATION_SUBJECT,
          text: `You have been invited to set up an administrator account.\n\nOpen the link below to accept. It can be used once and expires ${expiresAt.toUTCString()}:\n\n${invitationUrl}\n\nIf you weren't expecting this, you can ignore this email.`,
        });
      } catch {
        // The provider's own error can echo the recipient or the body (which holds the link): none of it is kept.
        throw new M34LocalProvisioningError("M34_LOCAL_INVITATION_SEND_FAILED");
      }
    },
  };
}

/** Every prerequisite the composition root resolves for local provisioning; `true` = present and usable. */
export interface LocalProvisioningPrerequisites {
  readonly redisConnection: boolean;
  readonly platformDatabase: boolean;
  /** The M34_TENANT_KEK ring (also what wraps the tenant's first DEK). */
  readonly tenantKekRing: boolean;
  /** OBJECT_STORE_* resolved to an S3 tenant-storage provisioner. */
  readonly objectStorage: boolean;
  /** The M36 provider is really bound (all three POSTMARK_* values), never a console or no-op transport. */
  readonly emailProviderBound: boolean;
  readonly acceptBaseUrl: boolean;
}

export type LocalProvisioningDecision =
  | { readonly kind: "off" }
  | { readonly kind: "bound" }
  | {
      readonly kind: "unbound";
      readonly missing: readonly (keyof LocalProvisioningPrerequisites)[];
    };

/**
 * The gate for `enableM34JobCapability("tenant.provision")` on the local path. Off unless the switch is on; on, it opens
 * only with every prerequisite, and it throws when an external gateway is also configured (the gateway and the local
 * path would otherwise both claim the same invitation, and the boot should say so rather than pick one silently).
 */
export function resolveLocalProvisioning(input: {
  readonly enabled: boolean;
  readonly gatewayConfigured: boolean;
  readonly prerequisites: LocalProvisioningPrerequisites;
}): LocalProvisioningDecision {
  if (!input.enabled) return { kind: "off" };
  if (input.gatewayConfigured) {
    throw new M34LocalProvisioningError("M34_LOCAL_PROVISIONING_GATEWAY_CONFLICT");
  }
  const missing = (
    Object.keys(input.prerequisites) as (keyof LocalProvisioningPrerequisites)[]
  ).filter((name) => !input.prerequisites[name]);
  return missing.length === 0 ? { kind: "bound" } : { kind: "unbound", missing };
}

/**
 * The job capabilities the composition root opens for the provision/key-lifecycle queues. With an external gateway the
 * set is exactly what it was before local provisioning existed. The local path adds `tenant.provision` and nothing else:
 * `tenant.dek_rotate` and `tenant.shred` (storage destruction) still need the gateway, so they stay unbound without one.
 */
export function m34ProvisionJobCapabilities(input: {
  readonly queueBound: boolean;
  readonly platformDbBound: boolean;
  readonly tenantStorageBound: boolean;
  readonly destructionDbBound: boolean;
  readonly gatewayBound: boolean;
  readonly localProvisioning: LocalProvisioningDecision;
}): readonly M34QueueName[] {
  const capabilities: M34QueueName[] = [];
  const gatewayProvision =
    input.queueBound && input.platformDbBound && input.gatewayBound && input.tenantStorageBound;
  if (gatewayProvision || input.localProvisioning.kind === "bound") {
    capabilities.push(M34_QUEUES.provision);
  }
  if (input.queueBound && input.platformDbBound && input.gatewayBound) {
    capabilities.push(M34_QUEUES.dekRotate);
    if (input.destructionDbBound) capabilities.push(M34_QUEUES.shred);
  }
  return capabilities;
}
