import { createHash } from "node:crypto";

/** Opaque credential binding for durable source attribution; the secret itself is never returned or logged. */
export function credentialAccountReference(vendor: string, credential: string): string {
  return `${vendor}:credential-sha256:${createHash("sha256").update(credential.trim()).digest("hex")}`;
}
