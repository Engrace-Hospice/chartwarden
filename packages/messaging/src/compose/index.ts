// @chartwarden/messaging — cross-module notification composition barrel (M36-T09, spec §4.11, §3.13,
// ADR-0024). Notification composition + recipient resolution for the referral / critical-results /
// transmission-failure event families moved from M14 to M36 (SD-017); M36 composes from
// `notification_template` and resolves recipients via its own registry, never importing a producer.

export {
  type ComposedDispatchRequest,
  type CrossModuleComposerPorts,
  type CrossModuleCompositionInput,
  type CrossModuleCompositionResult,
  type InMemoryComposerOptions,
  type RecordedComposedDispatch,
  UnknownNotificationTemplateError,
  UnregisteredComposedPayloadError,
  composeAndDispatch,
  createInMemoryCrossModuleComposer,
} from "./compose-cross-module";

export {
  COMPOSITION_RESOLVER_NAMES,
  COMPOSITION_RESOLVER_ROLE_KEYS,
  type CompositionResolverPorts,
  registerCompositionResolvers,
} from "./resolvers";
export {
  type EffectiveNotificationTemplate,
  MissingTemplateVariableError,
  type NotificationTemplateRow,
  type RenderedTemplate,
  TemplateOverlayMismatchError,
  type TenantTemplateOverlayRow,
  renderTemplate,
  resolveTemplate,
} from "./template-render";
