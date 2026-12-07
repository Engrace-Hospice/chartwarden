// @chartwarden/messaging — out-of-band dispatch + vendor-callback reconcile (M36 GAP-101; §4.4 / §4.7 / §4.9).

export {
  type ClaimedDelivery,
  type DispatchOutcome,
  type DispatchPorts,
  type ResolvedDestination,
  dispatchClaimedDelivery,
} from "./dispatch";
export {
  type ApnsOptions,
  type ApnsRequest,
  type ApnsResponse,
  type FcmOptions,
  type FcmServiceAccount,
  NATIVE_EMERGENCY_ANDROID_CHANNEL,
  NATIVE_EMERGENCY_BODY,
  NATIVE_EMERGENCY_TITLE,
  NATIVE_PUSH_BODY,
  NATIVE_PUSH_TITLE,
  NATIVE_PUSH_TYPE,
  type NativeDestination,
  type NativePushProvider,
  PUSH_TOKEN_UNREGISTERED,
  createApnsTransport,
  createFcmTransport,
  createPushRouter,
  encodeNativeDestination,
  isValidNativePushToken,
  parseFcmServiceAccount,
  parseNativeDestination,
} from "./native-push-transports";
export {
  type PostmarkAlertEmailOptions,
  createPostmarkAlertEmailTransport,
  sendPostmarkEmail,
} from "./postmark-alert-transport";
export {
  type VendorCallbackKind,
  type VendorTransition,
  canTransition,
  mapVendorStatus,
} from "./reconcile";
export {
  DELIVERY_CLAIM_LEASE_MS,
  DELIVERY_SWEEP_BATCH_LIMIT,
  DELIVERY_SWEEP_INTERVAL_MS,
  backoffDelayMs,
  hasAttemptsLeft,
  queueParametersFor,
} from "./retry";
export {
  type FakeTransportCall,
  type OutOfBandTransport,
  type OutOfBandTransportChannel,
  type OutOfBandTransports,
  TRANSPORT_NOT_CONFIGURED,
  TransportError,
  type TransportSendRequest,
  type TransportSendResult,
  createDenyTransport,
  createDenyTransports,
  createFakeTransports,
} from "./transports";
export {
  type TwilioSender,
  type TwilioSmsOptions,
  type TwilioVoiceOptions,
  createTwilioSmsTransport,
  createTwilioVoiceTransport,
  sendTwilioSms,
} from "./twilio-transports";
export type { VendorFetch } from "./vendor-http";
export {
  type WebPushOptions,
  buildVapidAuthorization,
  createWebPushTransport,
  encryptWebPushPayload,
} from "./web-push-transport";
