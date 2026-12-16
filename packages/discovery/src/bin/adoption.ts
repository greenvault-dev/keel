import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ADOPTION_FILE,
  type AdoptionEntry,
  adoptionSchema,
} from "@keel-kit/consumer-check/adoption";
import { repositoryRoot } from "@keel-kit/consumer-check/link";
import type { PackageEntry } from "../types.ts";

function installed(name: string, cwd: string, root: string) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const path = join(dir, "node_modules", name, "package.json");
    if (existsSync(path)) {
      const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (
        manifest &&
        typeof manifest === "object" &&
        "version" in manifest &&
        typeof manifest.version === "string"
      )
        return manifest.version;
      throw new Error("Missing installed version for " + name);
    }
    if (dir === root || dir === dirname(dir)) return null;
  }
}

// A decision and the installed version can disagree. Keep both visible.
export function adoption(
  entries: readonly PackageEntry[],
  cwd: string,
): readonly {
  package: string;
  distribution: PackageEntry["distribution"];
  status: "installed" | "available" | "planned" | "declined";
  version: string | null;
  decision: AdoptionEntry | null;
}[] {
  const root = repositoryRoot(cwd);
  const path = join(root, ADOPTION_FILE);
  const choices = adoptionSchema.parse(
    existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [],
  );
  return entries
    .filter((p) => p.distribution === "package" || p.distribution === "design")
    .map((p) => {
      const decision = choices.find((e) => e.package === p.packageName);
      const version = installed(p.packageName, cwd, root);
      const status =
        version !== null
          ? "installed"
          : decision?.status === "declined" || decision?.status === "planned"
            ? decision.status
            : p.distribution === "design"
              ? "planned"
              : "available";
      return {
        package: p.packageName,
        distribution: p.distribution,
        status,
        version,
        decision: decision ?? null,
      };
    });
}
