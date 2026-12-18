import manifest from "../package.json" with { type: "json" };

/** All PDF sidecar commands take one socket path or a standalone version request. */
export function socketArgument(): string | undefined {
  const path = process.argv[2];
  if (path === "--version" && process.argv.length === 3) {
    console.log(manifest.version);
    return undefined;
  }
  if (!path) process.exitCode = 2;
  return path;
}
