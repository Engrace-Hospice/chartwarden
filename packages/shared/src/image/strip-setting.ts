// The setting behind the image metadata stripper. ON unless the value is exactly `false`: a typo, a blank or `FALSE` keeps it on.
// Production refuses `false` at boot (apps/backend/src/bootstrap/env.ts mirrors the name; `env-validation.test.ts` pins them together).

export const IMAGE_METADATA_STRIP_ENABLED_ENV = "IMAGE_METADATA_STRIP_ENABLED";

export function imageMetadataStripEnabled(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return env[IMAGE_METADATA_STRIP_ENABLED_ENV] !== "false";
}
