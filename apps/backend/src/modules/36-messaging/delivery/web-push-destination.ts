// apps/backend/src/modules/36-messaging/delivery/web-push-destination.ts — where a web push endpoint may point.
//
// A browser push subscription names a URL that the delivery worker later sends to, and a signed-in user chooses it. A push
// service is a PUBLIC host, so the shared destination policy (`@chartwarden/shared/net`, the one M28's JWKS fetch and M29's
// outbound dial use) applies with loopback and private ranges refused, at two points:
//
//   · `webPushTargetRefusal` — registration: judge the host as typed (a literal address, `localhost`, a well-known
//     metadata name, a non-https url). It does not resolve the name: DNS can change after registration, and a lookup here
//     would give the registrant an oracle for what the platform's resolver sees. The send below is the control.
//   · `createWebPushFetch` — delivery: resolve once, check every answer, dial the checked address, never follow a redirect,
//     never read a body (`@chartwarden/shared/net/pinned-fetch`).
import {
  type DestinationPolicy,
  type DestinationRefusal,
  classifyHostname,
  hostOfUrl,
} from "@chartwarden/shared/net";
import {
  type PinnedFetchRefusal,
  createPinnedHttpsFetch,
} from "@chartwarden/shared/net/pinned-fetch";

/** A push service is a public host: no loopback, no private ranges, never link-local or metadata. */
export const WEB_PUSH_DESTINATION_POLICY: DestinationPolicy = {
  allowLoopback: false,
  allowPrivate: false,
};

/** The endpoint url inside a registration target: the `endpoint` of a serialized `PushSubscription`, or the bare url. */
function endpointOf(target: string): string | null {
  const text = target.trim();
  if (!text.startsWith("{")) return text;
  try {
    const endpoint = (JSON.parse(text) as { endpoint?: unknown } | null)?.endpoint;
    return typeof endpoint === "string" ? endpoint : null;
  } catch {
    return null;
  }
}

/** Registration-time check. null = acceptable; otherwise a fixed refusal label (never echoes the target). */
export function webPushTargetRefusal(target: string): PinnedFetchRefusal | null {
  const endpoint = endpointOf(target);
  if (endpoint === null) return "destination_invalid_url";
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "destination_invalid_url";
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return "destination_invalid_url";
  }
  return classifyHostname(hostOfUrl(url), WEB_PUSH_DESTINATION_POLICY);
}

/** The sender the web push transport uses in production; every refusal is logged as a fixed label plus the host. */
export function createWebPushFetch(log: (line: string) => void) {
  return createPinnedHttpsFetch({
    policy: WEB_PUSH_DESTINATION_POLICY,
    onRefused: (refusal: DestinationRefusal, host: string) =>
      log(`[m36:delivery] web push destination refused (${refusal}): ${host}`),
  });
}
