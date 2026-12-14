// @chartwarden/messaging — resolution & fan-out engine (M36-T04, spec §2.1).
//
// The pure, DB-agnostic core dispatch path: recipient resolution (dynamic at emit time),
// per-recipient channel selection (routing map / quiet hours / vacation), the fan-out planner
// that turns an alert into `notification_delivery` rows, and the outcome roll-up. The DB-backed
// AlertEmitter/MessagingProvider seams (M36-T06) and BullMQ dispatchers (M36-T08) compose these
// over Drizzle + the source-of-truth seams; nothing here touches a DB, a clock, or a vendor.

export {
  type AlertContext,
  type FanOutInput,
  type FanOutPolicy,
  type FanOutResult,
  type PlannedDelivery,
  type PolicyTrailEntry,
  planFanOut,
  planFanOutDetailed,
} from "./fan-out";
export {
  type ChannelDecision,
  DESIGNATED_EVENT_TYPES,
  PLATFORM_CHANNEL_FLOOR,
  type PolicyAckClass,
  type PolicyInput,
  type PolicyReason,
  SNOOZABLE_EVENT_TYPES,
  SUPERVISOR_PAGE_EVENT_TYPES,
  type ShiftState,
  decideChannels,
  designatedClassOf,
  isSnoozableEvent,
} from "./notification-policy";
export {
  type DeliveryRollupRow,
  type DeliverySettlement,
  computeOutcome,
  isTerminalDeliveryStatus,
  rollUpAlertOutcome,
} from "./outcome";
export {
  FLOOR_CHANNEL,
  type QuietHoursConfig,
  type QuietHoursRange,
  type RecipientPreferences,
  type RoutingMap,
  isVacationActive,
  isWithinQuietHours,
  localWallClock,
  preferredOutOfBandChannels,
  severityAtLeast,
  suppressedByQuietHours,
} from "./preferences";
export {
  type RecipientResolverFn,
  type RecipientSourcePorts,
  type ResolverArgs,
  UnknownRecipientResolverError,
  createRecipientResolverRegistry,
  resolveRecipients,
} from "./recipients";
