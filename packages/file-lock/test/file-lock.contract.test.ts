import { tmpdir } from "node:os";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { afterAll } from "vitest";
import { systemProbe } from "../src/index.ts";
import { fakeProbe } from "../src/testing/probe.ts";
import {
  describeFileLockConformance,
  describeProbeConformance,
  type StagedErrno,
} from "../src/testing.ts";
import { scratch, tmpfsParent } from "./support/subject.ts";

// No pid table reaches 2^30 (Linux caps pid_max at 2^22), so no process has it.
const DEAD_PID = 2 ** 30;

const asRoot = process.getuid?.() === 0;

/** The staged errnos this machine cannot produce without privileges, each with its reason. */
function skips(): { case: string; reason: string }[] {
  const reasons: Partial<Record<StagedErrno, string>> = {
    EROFS: "needs a read-only mount; run test/fixtures/staged-volumes.node.ts in a container",
    ENOSPC: "needs a full volume; run test/fixtures/staged-volumes.node.ts in a container",
  };
  if (asRoot) reasons.EACCES = "root ignores file permissions";
  const cases = Object.entries(reasons).map(([errno, reason]) => ({
    case: `${errno} gives unusable with a typed errno`,
    reason,
  }));
  if (asRoot) {
    cases.push(
      {
        case: "a record this process cannot read gives unusable EACCES, never a reclaim",
        reason: "root ignores file permissions",
      },
      {
        case: "releaseByToken on a record this process cannot read gives unusable EACCES, and the lock stays",
        reason: "root ignores file permissions",
      },
    );
  }
  return cases;
}

// os.tmpdir() lives on the system temp volume (APFS on macOS, for one).
const temp = scratch(tmpdir());
afterAll(() => temp.remove());
describeFileLockConformance(() => temp.subject(), vitestApi, {
  label: "temp directory",
  skip: skips(),
});

const shm = tmpfsParent();
if (shm !== undefined) {
  const tmpfs = scratch(shm);
  afterAll(() => tmpfs.remove());
  describeFileLockConformance(() => tmpfs.subject(), vitestApi, { label: "tmpfs", skip: skips() });
} else {
  vitestApi.skip("file-lock on tmpfs", "this platform has no /dev/shm");
}

describeProbeConformance(
  () => ({ probe: systemProbe(), deadPid: DEAD_PID, otherLivePid: 1 }),
  vitestApi,
  { label: "systemProbe" },
);

describeProbeConformance(
  () => ({ probe: fakeProbe({ alive: new Set([1000, 1]) }), deadPid: DEAD_PID, otherLivePid: 1 }),
  vitestApi,
  { label: "fakeProbe" },
);
