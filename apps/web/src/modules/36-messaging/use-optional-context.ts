// M36 - non-throwing reads of the API client and a tenant flag, for surfaces that must also render with no provider mounted
// (a bare row in a test or a story). Both hooks only read context and throw when no provider is mounted, so the hook order
// is identical on every render whether or not the read throws; that is why the try/catch below is safe. The one place it
// lives, so a future `useOptional*` in @chartwarden/ui is a one-line swap here.
import { type ApiClient, useApiClient, useFeatureFlag } from "@chartwarden/ui";

/** No client mounted reads as null. */
export function useOptionalApiClient(): ApiClient | null {
  try {
    // biome-ignore lint/correctness/useHookAtTopLevel: the context read runs before the missing-provider throw, so hook order never changes.
    return useApiClient();
  } catch {
    return null;
  }
}

/** A flag with no provider mounted reads as OFF (fail closed). */
export function useOptionalFeatureFlag(key: string): boolean {
  try {
    // biome-ignore lint/correctness/useHookAtTopLevel: the context read runs before the missing-provider throw, so hook order never changes.
    return useFeatureFlag(key);
  } catch {
    return false;
  }
}
