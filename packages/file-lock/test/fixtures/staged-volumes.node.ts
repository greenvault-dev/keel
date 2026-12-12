// The contract on staged volumes, under node:test, for an environment that can mount them (a container).
// Run as a user other than root:
//   node --conditions=keel-source test/fixtures/staged-volumes.node.ts <tmpfs> <read-only> <full>
// <tmpfs> is a writable tmpfs, <read-only> a read-only mount, <full> a volume with no space left.
import { join } from "node:path";
import { nodeTestApi } from "@keel-kit/contract-kit/node-test";
import { describeFileLockConformance } from "../../src/testing.ts";
import { scratch } from "../support/subject.ts";

const [tmpfs, readOnly, full] = process.argv.slice(2);
if (tmpfs === undefined || readOnly === undefined || full === undefined) {
  throw new Error("usage: staged-volumes.node.ts <tmpfs> <read-only> <full>");
}

const root = scratch(tmpfs);
process.on("exit", () => root.remove());

describeFileLockConformance(
  () => {
    const s = root.subject();
    return {
      ...s,
      unusable: { ...s.unusable, EROFS: join(readOnly, "lock"), ENOSPC: join(full, "lock") },
    };
  },
  nodeTestApi,
  { label: "staged volumes" },
);
