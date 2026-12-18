// Read the installed manifest before any peer loads, even when local links are broken.
import manifest from "../package.json" with { type: "json" };

export const ownVersion: string = manifest.version;

/** "@keel-kit" for "@keel-kit/consumer-check"; undefined when the name carries no scope. */
export function ownScope(): string | undefined {
  return /^(@[^/]+)\//.exec(manifest.name)?.[1];
}
