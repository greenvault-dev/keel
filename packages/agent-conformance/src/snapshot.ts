import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type ContractSnapshot,
  ContractSnapshotSchema,
  diffSnapshot,
  formatDiff,
  formatSnapshot,
} from "@keel-kit/agent-contract/testing/snapshot";
import {
  compareSnapshot,
  type SnapshotFailure,
  SnapshotFailures,
  snapshotFlags,
} from "@keel-kit/guards/snapshot";
import { err, type Result } from "@keel-kit/result";

export * from "@keel-kit/agent-contract/testing/snapshot";
export type { SnapshotFailure };
export function checkSnapshot({
  file,
  live,
  env,
}: {
  file: URL;
  live: ContractSnapshot;
  env: Record<string, string | undefined>;
}): Result<{ written: boolean }, SnapshotFailure> {
  const path = fileURLToPath(file);
  const res = compareSnapshot({ path, actual: formatSnapshot(live), ...snapshotFlags(env) });
  if (res.ok || res.error.kind !== "drift") return res;
  try {
    const committed = ContractSnapshotSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    const diff = formatDiff(diffSnapshot(committed, live));
    return diff ? err(SnapshotFailures.make("drift", res.error.message, { path, diff })) : res;
  } catch {
    return err(
      SnapshotFailures.make("unreadable", "Invalid snapshot", { path, reason: "invalid snapshot" }),
    );
  }
}
