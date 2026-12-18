import { readFileSync } from "node:fs";

// The scanner also runs from a copy of this folder alone. Only --version needs the package.
export function printVersion(): 0 | 2 {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    if (
      manifest &&
      typeof manifest === "object" &&
      "name" in manifest &&
      manifest.name === "@keel-kit/guards" &&
      "version" in manifest &&
      typeof manifest.version === "string"
    ) {
      console.log(manifest.version);
      return 0;
    }
  } catch {
    // No readable package in a standalone copy.
  }
  console.error("Use --version in the installed guards package.");
  return 2;
}
