// The AtomicFs contract. Every implementation runs the same cases; the crash-injection fake lives
// in ./testing/atomic-fs and is composed over the subject by the failure cases.

import { join } from "node:path";
import {
  type CaseContext,
  type Contract,
  type ContractCase,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { type AtomicFs, writeFileAtomic } from "./atomic.ts";
import { FAULT_STEPS, type FaultStep, faultyFs } from "./testing/atomic-fs.ts";

/** One AtomicFs with a way to look at what it left on disk. */
export interface AtomicFsSubject {
  fs: AtomicFs;
  /** An empty directory of its own for each case. */
  dir: string;
  /** The file's contents as UTF-8 and its permission bits (mode & 0o777), or undefined if missing. */
  inspect(path: string): Promise<{ data: string; mode: number } | undefined>;
  /** The names in dir. */
  list(): Promise<readonly string[]>;
}

const PRIVATE = 0o600;

/** True when mode grants nothing beyond limit. */
const within = (mode: number, limit: number): boolean => (mode & ~limit) === 0;

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (thrown) {
    return thrown;
  }
  return undefined;
}

function codeOf(thrown: unknown): unknown {
  return typeof thrown === "object" && thrown !== null && "code" in thrown
    ? thrown.code
    : undefined;
}

/** Seeds dir/target with "old" at 0o600, through the subject's own steps. */
async function seed(s: AtomicFsSubject): Promise<string> {
  const target = join(s.dir, "target");
  await s.fs.writeFile(target, "old", PRIVATE, false);
  await s.fs.chmod(target, PRIVATE);
  return target;
}

function failedStepCase(step: FaultStep): ContractCase<AtomicFsSubject> {
  return {
    name: `a failed ${step} leaves the old file, its mode and no temp behind`,
    async run(s: AtomicFsSubject, ctx: CaseContext): Promise<void> {
      const target = await seed(s);
      const written = await writeFileAtomic(
        target,
        "a new and longer content",
        { mode: 0o644 },
        faultyFs({ failAt: step, base: s.fs }),
      );
      ctx.equal(written.ok, false, "the write failed");
      if (!written.ok) {
        ctx.equal(written.error.kind, "io", "kind");
        ctx.equal(written.error.step, step, "step");
        ctx.equal(written.error.code, "EIO", "code");
        ctx.equal(written.error.path, target, "path");
      }
      ctx.equal(await s.inspect(target), { data: "old", mode: PRIVATE }, "the old file");
      ctx.equal(await s.list(), ["target"], "no temp behind");
    },
  };
}

export const atomicFsContract: Contract<AtomicFsSubject> = defineContract<AtomicFsSubject>(
  "atomic-fs",
  [
    {
      name: "writeFile creates a file exclusively, no wider than its mode",
      async run(s, ctx) {
        const p = join(s.dir, "a");
        await s.fs.writeFile(p, "one", PRIVATE, true);
        const seen = await s.inspect(p);
        ctx.equal(seen?.data, "one", "data");
        ctx.equal(within(seen?.mode ?? 0o777, PRIVATE), true, "mode within 0o600");
        const again = await rejection(s.fs.writeFile(p, "two", PRIVATE, false));
        ctx.equal(codeOf(again), "EEXIST", "a second create fails");
        ctx.equal((await s.inspect(p))?.data, "one", "the first file stays");
      },
    },
    {
      name: "chmod sets the exact mode, narrower or wider",
      async run(s, ctx) {
        const p = join(s.dir, "a");
        await s.fs.writeFile(p, "x", PRIVATE, false);
        await s.fs.chmod(p, 0o640);
        ctx.equal((await s.inspect(p))?.mode, 0o640, "0o640");
        await s.fs.chmod(p, 0o400);
        ctx.equal((await s.inspect(p))?.mode, 0o400, "0o400");
      },
    },
    {
      name: "rename replaces the target, and stat sees a new inode",
      async run(s, ctx) {
        const a = join(s.dir, "a");
        const b = join(s.dir, "b");
        await s.fs.writeFile(a, "new", PRIVATE, false);
        await s.fs.writeFile(b, "old!", PRIVATE, false);
        const before = await s.fs.stat(b);
        const staged = await s.fs.stat(a);
        await s.fs.rename(a, b);
        const after = await s.fs.stat(b);
        ctx.equal((await s.inspect(b))?.data, "new", "replaced");
        ctx.equal(await s.fs.stat(a), undefined, "the source is gone");
        ctx.equal(after?.size, 3, "size");
        ctx.equal(after?.ino === before?.ino, false, "a new inode");
        ctx.equal(after, staged, "the staged file's stat moves with it");
      },
    },
    {
      name: "unlink removes a file, and a missing file is no error",
      async run(s, ctx) {
        const p = join(s.dir, "a");
        await s.fs.writeFile(p, "x", PRIVATE, false);
        await s.fs.unlink(p);
        ctx.equal(await s.fs.stat(p), undefined, "removed");
        ctx.equal(await rejection(s.fs.unlink(p)), undefined, "missing is fine");
      },
    },
    {
      name: "mkdir creates parents and accepts an existing directory",
      async run(s, ctx) {
        const deep = join(s.dir, "x", "y");
        await s.fs.mkdir(deep, 0o700);
        await s.fs.mkdir(deep, 0o755);
        await s.fs.writeFile(join(deep, "f"), "ok", PRIVATE, false);
        ctx.equal((await s.inspect(join(deep, "f")))?.data, "ok", "usable");
        ctx.equal(await s.list(), ["x"], "one tree");
      },
    },
    {
      name: "stat is undefined for a missing file",
      async run(s, ctx) {
        ctx.equal(await s.fs.stat(join(s.dir, "none")), undefined, "missing");
      },
    },
    {
      name: "writeFileAtomic replaces a file with the exact mode and leaves no temp",
      async run(s, ctx) {
        const target = await seed(s);
        const written = await writeFileAtomic(target, "new", { mode: 0o640, fsync: true }, s.fs);
        ctx.equal(written.ok, true, "written");
        ctx.equal(await s.inspect(target), { data: "new", mode: 0o640 }, "replaced");
        ctx.equal(await s.list(), ["target"], "no temp");
      },
    },
    {
      name: "writeFileAtomic creates missing directories",
      async run(s, ctx) {
        const target = join(s.dir, "a", "b", "doc");
        const written = await writeFileAtomic(target, "x", {}, s.fs);
        ctx.equal(written.ok, true, "written");
        ctx.equal(await s.inspect(target), { data: "x", mode: PRIVATE }, "the default mode");
      },
    },
    ...FAULT_STEPS.map(failedStepCase),
    {
      name: "the mode is never widened, not even while the temp is staged",
      async run(s, ctx) {
        const target = await seed(s);
        const modes: number[] = [];
        const watch = async (p: string): Promise<void> => {
          const seen = await s.inspect(p);
          if (seen !== undefined) modes.push(seen.mode);
        };
        const watched: AtomicFs = {
          ...s.fs,
          async writeFile(p, d, mode, fsync) {
            await s.fs.writeFile(p, d, mode, fsync);
            await watch(p);
          },
          async chmod(p, m) {
            await s.fs.chmod(p, m);
            await watch(p);
          },
        };
        const written = await writeFileAtomic(target, "new", {}, watched);
        ctx.equal(written.ok, true, "written");
        ctx.equal(modes.length, 2, "the temp was seen after write and chmod");
        ctx.equal(
          modes.every((m) => within(m, PRIVATE)),
          true,
          "the temp never grants more than 0o600",
        );
        ctx.equal((await s.inspect(target))?.mode, PRIVATE, "no mode named keeps 0o600");
      },
    },
    {
      name: "a throwing beforeRename leaves the old file and no temp, and its throw reaches the caller",
      async run(s, ctx) {
        const target = await seed(s);
        let staged: readonly string[] = [];
        const boom = new Error("refused");
        const thrown = await rejection(
          writeFileAtomic(
            target,
            "new",
            {
              async beforeRename() {
                staged = await s.list();
                throw boom;
              },
            },
            s.fs,
          ),
        );
        ctx.equal(thrown === boom, true, "the hook's own error");
        ctx.equal(staged.length, 2, "the temp was staged beside the target");
        ctx.equal(await s.inspect(target), { data: "old", mode: PRIVATE }, "the old file");
        ctx.equal(await s.list(), ["target"], "no temp");
      },
    },
  ],
);

export const describeAtomicFsConformance = (
  make: () => AtomicFsSubject | Promise<AtomicFsSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(atomicFsContract, make, api, o);
