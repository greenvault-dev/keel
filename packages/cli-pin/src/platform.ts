// The OS-and-architecture keys a pin records, and the key of the running host.

/** The OS-and-architecture keys a pin may hold a record for. Not to be confused with a package entry's platform. */
export const PLATFORMS = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"] as const;
export type Platform = (typeof PLATFORMS)[number];

const isPlatform = (key: string): key is Platform => PLATFORMS.some((p) => p === key);

/**
 * The key of a host from its `process.platform` and `process.arch` (the running process by default), or
 * undefined when keel pins nothing for it (Windows, 32-bit, other architectures).
 */
export function currentPlatform(
  host: { readonly platform: string; readonly arch: string } = process,
): Platform | undefined {
  const key = `${host.platform}-${host.arch}`;
  return isPlatform(key) ? key : undefined;
}
