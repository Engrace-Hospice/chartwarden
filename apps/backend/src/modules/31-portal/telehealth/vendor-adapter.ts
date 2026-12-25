// apps/backend/src/modules/31-portal/telehealth/vendor-adapter.ts - binds the Daily.co `TelehealthProvider`
// (`@chartwarden/telehealth-client`) to the route-facing `TelehealthAdapterPort` (GAP-051).
//
// CONFIG-DRIVEN. The adapter is bound when the three secrets are present AND nothing forbids talking to the
// endpoint (`./vendor-authorization`); otherwise the factory returns `undefined` and the routes keep their
// fail-closed NOOP (join/start-recording/stop/end 503, webhooks 401):
//   TELEHEALTH_DAILY_API_KEY          Daily.co REST bearer key (held inside the adapter, never logged)
//   TELEHEALTH_DAILY_WEBHOOK_SECRET   HMAC base for the inbound webhook signature (D13)
//   TELEHEALTH_ROOM_NAME_SECRET       keys the opaque `tlh_<hmac(visitId)>` room name (D1, PHI-free)
//   TELEHEALTH_DAILY_ENDPOINT         optional REST base (default https://api.daily.co/v1)
//   TELEHEALTH_PRODUCTION_PHI_ENABLED `true` is the deployment key wherever PHI may be present
//   TELEHEALTH_SYNTHETIC_ONLY         `true` declares a development/test run that holds no PHI
// EVERY CALL THAT OPENS MEDIA (room, participant token, recording start) re-checks the authorization and then the
// platform switch; flipping the switch needs no restart. Ending a room and stopping a recording are not gated by
// either, so what was opened can be closed. Neither one ends a visit or recording already running by itself.
// These are PLATFORM-level settings: one Daily.co account fronts every tenant, and the vendor only ever sees the
// opaque room name, so a per-tenant key vault would add isolation the vendor boundary does not need. Rotating
// TELEHEALTH_ROOM_NAME_SECRET re-mints rooms.
import { DailyCoTelehealthProvider } from "@chartwarden/telehealth-client";
import type { TelehealthAdapterPort } from "../routes/index";
import {
  type VendorDenialCode,
  endpointDenial,
  readBundledRegister,
  vendorDenial,
} from "./vendor-authorization";

/** Participant-token lifetime handed to the vendor (the adapter clamps to its [30 min, 2 h] platform bounds). */
export const TELEHEALTH_PARTICIPANT_TOKEN_TTL_SECONDS = 3_600;
/** Platform-global `feature_flag` (no tenant row is read). Absent, false, killed or unreadable = off. */
export const TELEHEALTH_VENDOR_PLATFORM_FLAG_KEY = "telehealth.vendor_media_platform_enabled";
const DEFAULT_DAILY_ENDPOINT = "https://api.daily.co/v1";
const DAILY_REGISTER_ID = "daily-co";

type EnvLike = Readonly<Record<string, string | undefined>>;
type MediaOperation = "mintRoom" | "mintParticipantToken" | "startRecording";
type RefusalCode = VendorDenialCode | "PLATFORM_SWITCH_OFF" | "PLATFORM_SWITCH_UNREADABLE";

export interface TelehealthGateDeps {
  /** Reads {@link TELEHEALTH_VENDOR_PLATFORM_FLAG_KEY}; a rejection refuses the call. */
  readonly platformSwitchEnabled: () => Promise<boolean>;
  /** Receives ids and codes only. */
  readonly log: (fields: Readonly<Record<string, string>>, message: string) => void;
  readonly now?: () => string;
  readonly readRegister?: () => string;
}

export class TelehealthVendorNotAuthorizedError extends Error {
  readonly code = "TELEHEALTH_VENDOR_NOT_AUTHORIZED";
  constructor(readonly reason: RefusalCode) {
    super(`telehealth vendor use is not authorized (${reason})`);
    this.name = "TelehealthVendorNotAuthorizedError";
  }
}

const present = (value: string | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;

/**
 * Bridge a {@link DailyCoTelehealthProvider} to the route port (which addresses tokens by VISIT id). `authorize`
 * runs before every call that opens media and rejects to refuse it.
 */
export function toTelehealthAdapterPort(
  provider: DailyCoTelehealthProvider,
  authorize: (operation: MediaOperation) => Promise<void>,
): TelehealthAdapterPort {
  return {
    vendor: provider.vendor,
    mintRoom: async (input) => {
      await authorize("mintRoom");
      return provider.mintRoom(input);
    },
    mintParticipantToken: async ({ telehealthVisitId, role }) => {
      await authorize("mintParticipantToken");
      return provider.mintParticipantToken({
        vendorRoomId: provider.roomNameForVisit(telehealthVisitId),
        participantKind: role,
        ttlSeconds: TELEHEALTH_PARTICIPANT_TOKEN_TTL_SECONDS,
      });
    },
    endRoom: (vendorRoomId) => provider.endRoom(vendorRoomId),
    startRecording: async (vendorRoomId) => {
      await authorize("startRecording");
      return provider.startRecording(vendorRoomId);
    },
    stopRecording: (vendorRoomId, vendorRecordingId) =>
      provider.stopRecording(vendorRoomId, vendorRecordingId),
    verifyWebhookSignature: (headers, rawBody) => provider.verifyWebhookSignature(headers, rawBody),
  };
}

async function platformSwitchRefusal(deps: TelehealthGateDeps): Promise<RefusalCode | null> {
  try {
    return (await deps.platformSwitchEnabled()) ? null : "PLATFORM_SWITCH_OFF";
  } catch {
    return "PLATFORM_SWITCH_UNREADABLE";
  }
}

/** The Daily.co route adapter when configured for an acceptable endpoint, else `undefined`. */
export function buildDailyTelehealthAdapter(
  env: EnvLike,
  deps: TelehealthGateDeps,
): TelehealthAdapterPort | undefined {
  const apiKey = env.TELEHEALTH_DAILY_API_KEY;
  const webhookSecret = env.TELEHEALTH_DAILY_WEBHOOK_SECRET;
  const roomNameSecret = env.TELEHEALTH_ROOM_NAME_SECRET;
  if (!present(apiKey) || !present(webhookSecret) || !present(roomNameSecret)) return undefined;

  const now = deps.now ?? (() => new Date().toISOString());
  const endpoint = present(env.TELEHEALTH_DAILY_ENDPOINT)
    ? env.TELEHEALTH_DAILY_ENDPOINT
    : DEFAULT_DAILY_ENDPOINT;
  const use = { agreementIds: [DAILY_REGISTER_ID], endpoint, authorizedDomains: ["daily.co"] };
  const denial = () =>
    vendorDenial(use, env, deps.readRegister ?? readBundledRegister, new Date(now()));

  const refusedEndpoint = endpointDenial(use, env);
  if (refusedEndpoint !== null) {
    deps.log(
      { vendor: DAILY_REGISTER_ID, code: refusedEndpoint },
      "telehealth vendor left unbound",
    );
    return undefined;
  }
  // Still bound: a room or recording opened while authorized must stay closable after a restart.
  const atBoot = denial();
  if (atBoot !== null) {
    deps.log(
      { vendor: DAILY_REGISTER_ID, code: atBoot },
      "telehealth vendor will not open media until authorized",
    );
  }

  const authorize = async (operation: MediaOperation): Promise<void> => {
    const code = denial() ?? (await platformSwitchRefusal(deps));
    if (code === null) return;
    deps.log({ vendor: DAILY_REGISTER_ID, operation, code }, "telehealth vendor call refused");
    throw new TelehealthVendorNotAuthorizedError(code);
  };

  const port = toTelehealthAdapterPort(
    new DailyCoTelehealthProvider({ endpoint, apiKey, webhookSecret, roomNameSecret, now }),
    authorize,
  );
  // Binding for teardown must not start accepting the vendor's callbacks while it is unauthorized.
  return {
    ...port,
    verifyWebhookSignature: (headers, rawBody) =>
      denial() === null && port.verifyWebhookSignature(headers, rawBody),
  };
}
