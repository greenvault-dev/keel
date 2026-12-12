// Builds contract subjects on real directories: one scratch root per file system, one fresh directory
// per case, all removed afterwards.
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { fakeProbe } from "../../src/testing/probe.ts";
import type { FileLockSubject } from "../../src/testing.ts";

/** Before any real file time, so a time the file system sets itself reads as young. */
export const CLOCK_START = 1_700_000_000_000;

export interface Scratch {
  readonly root: string;
  subject(): FileLockSubject;
  remove(): void;
}

/** A scratch root under `parent` (default os.tmpdir()). */
export function scratch(parent: string = tmpdir()): Scratch {
  const root = mkdtempSync(join(parent, "keel-file-lock-"));
  const locked: string[] = [];
  return {
    root,
    subject(): FileLockSubject {
      const dir = mkdtempSync(join(root, "case-"));
      const probe = fakeProbe();
      const clock = fakeClock({ now: CLOCK_START });
      // A directory this user may not write to: EACCES, unless the process runs as root.
      const closed = mkdtempSync(join(root, "closed-"));
      chmodSync(closed, 0o500);
      locked.push(closed);
      return {
        dir,
        probe,
        clock,
        options: (path) => ({ path, liveness: { mode: "pid" }, ...probe, clock }),
        unusable: { EACCES: join(closed, "lock") },
      };
    },
    remove(): void {
      for (const dir of locked) if (existsSync(dir)) chmodSync(dir, 0o700);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A tmpfs to run on, where the platform has one (Linux /dev/shm); undefined elsewhere. */
export function tmpfsParent(): string | undefined {
  const shm = "/dev/shm";
  if (!existsSync(shm)) return undefined;
  try {
    const probe = mkdtempSync(join(shm, "keel-file-lock-probe-"));
    rmSync(probe, { recursive: true });
    return shm;
  } catch {
    return undefined;
  }
}
