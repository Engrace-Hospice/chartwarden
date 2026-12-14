// @chartwarden/shared — the per-module setting that chooses the format NEW values are sealed in while a module moves from its own
// hand-rolled cipher to the ring value (ring-value-seal.ts, ADR-0117). `legacy` (the default) keeps writing the module's old format,
// `ring` writes the ring value; reads open both, whatever the setting says. Each module owns its variable name, so a module is
// switched on by itself and never by another module's setting.
//
// A typo REFUSES, it is not read as `legacy`: a value that quietly fell back would leave a rollout half done with no sign of it. The
// message names the variable and never echoes what was set.

export type RingSealScheme = "legacy" | "ring";

const MESSAGE = (name: string): string => `${name} must be 'legacy' or 'ring'`;

/** The scheme named by `env[name]`: unset or blank is `legacy`; anything but `legacy` or `ring` (case and outer blanks ignored) refuses. */
export function ringSealSchemeFromEnv(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(MESSAGE(name));
}

/** A scheme a constructor was handed: absent is `legacy`, anything but the two exact names refuses (a typed caller cannot get here by accident). */
export function checkedRingSealScheme(name: string, scheme: unknown): RingSealScheme {
  if (scheme === undefined) return "legacy";
  if (scheme === "legacy" || scheme === "ring") return scheme;
  throw new Error(MESSAGE(name));
}
