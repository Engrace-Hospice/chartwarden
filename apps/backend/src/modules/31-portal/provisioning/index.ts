// apps/backend/src/modules/31-portal/provisioning/index.ts — GAP-092. The portal provisioning services
// (notification preferences, encrypted upload staging, account + grant provisioning) behind ONE factory, so the
// composition root builds them once and every route reads them off `PortalRouteDeps.provisioning`.
import type { DbClient } from "@chartwarden/db";
import type { M31EventEmitter } from "../events";
import type { PortalPhiCipher } from "../portal-crypto";
import {
  type PortalInvitations,
  type PortalInvitationsDeps,
  createPortalInvitations,
} from "./invitations";
import { type PortalPreferences, createPortalPreferences } from "./preferences";
import type {
  PortalConsentPort,
  PortalInvitationDeliveryPort,
  PortalInviteeUserPort,
  PortalPatientSitePort,
  PortalUploadIntakePort,
} from "./types";
import { type PortalUploads, createPortalUploads } from "./uploads";

export interface PortalProvisioning {
  readonly preferences: PortalPreferences;
  readonly uploads: PortalUploads;
  readonly invitations: PortalInvitations;
}

export interface PortalProvisioningDeps {
  readonly db: DbClient;
  /** The tenant-DEK cipher over the account contact columns + the staged upload bytes. */
  readonly cipher: PortalPhiCipher;
  readonly users: PortalInviteeUserPort;
  readonly consent: PortalConsentPort;
  readonly site: PortalPatientSitePort;
  /** Unbound ⇒ the issue response carries the link for the admin to hand over. */
  readonly delivery?: PortalInvitationDeliveryPort;
  /** Unbound ⇒ `upload-complete` refuses 503 and keeps the staged bytes. */
  readonly uploadIntake?: PortalUploadIntakePort;
  /** Strip location and descriptive metadata from a staged image (default ON; `imageMetadataStripEnabled(process.env)` at the root). */
  readonly stripImageMetadata?: boolean;
  /** GAP-158 - the M5 caregiver -> user link the invitation accept stamps (see `PortalInvitationsDeps`). */
  readonly caregiverLink?: PortalInvitationsDeps["caregiverLink"];
  /** GAP-159 - same-tx m31 outbox emits from the invitation issue / accept. */
  readonly events?: M31EventEmitter;
  readonly now?: () => Date;
}

export function createPortalProvisioning(deps: PortalProvisioningDeps): PortalProvisioning {
  return {
    preferences: createPortalPreferences(deps.db),
    uploads: createPortalUploads({
      db: deps.db,
      cipher: deps.cipher,
      intake: deps.uploadIntake,
      ...(deps.stripImageMetadata === undefined
        ? {}
        : { stripImageMetadata: deps.stripImageMetadata }),
      now: deps.now,
    }),
    invitations: createPortalInvitations({
      db: deps.db,
      cipher: deps.cipher,
      users: deps.users,
      consent: deps.consent,
      site: deps.site,
      delivery: deps.delivery,
      caregiverLink: deps.caregiverLink,
      events: deps.events,
      now: deps.now,
    }),
  };
}

export {
  type PortalInvitations,
  createPortalInvitations,
  hashInvitationToken,
  mintInvitationToken,
  overlayForProposedScope,
} from "./invitations";
export { type PortalPreferences, createPortalPreferences, toPreferencesView } from "./preferences";
export * from "./types";
export { type PortalUploads, createPortalUploads } from "./uploads";
