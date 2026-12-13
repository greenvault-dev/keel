import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKeyedLane, type Json } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { systemProbe, tryAcquire } from "@keel-kit/file-lock";
import { InvariantError, isInvariantError } from "@keel-kit/result";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type AtomicFs,
  type CrossProcess,
  DocFailures,
  type JsonDocumentOptions,
  jsonDocument,
  nodeAtomicFs,
} from "../src/index.ts";
import { faultyFs } from "../src/testing/atomic-fs.ts";
import { inspect, list, removeScratch, scratchDir } from "./support/disk.ts";

afterAll(removeScratch);

const Counter = z.object({ n: z.number(), tags: z.array(z.string()).default([]) });
type Counter = z.output<typeof Counter>;

function counterDoc(
  path: string,
  extra: Partial<JsonDocumentOptions<Counter>> & { crossProcess?: CrossProcess } = {},
) {
  return jsonDocument<Counter>({
    path,
    schema: Counter,
    version: 1,
    crossProcess: "cas",
    clock: fakeClock({ now: 5 }),
    ...extra,
  });
}

const step = (old: Json): Json => old;

const bump = (c: Counter | undefined): Counter => ({ n: (c?.n ?? 0) + 1, tags: c?.tags ?? [] });

async function thrownBy(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("jsonDocument", () => {
  it("reads null for a missing file, then writes {v, data} at 0o600 under a 0o700 directory", async () => {
    const dir = scratchDir();
    const path = join(dir, "state", "doc.json");
    const doc = counterDoc(path);
    expect(await doc.read()).toEqual({ ok: true, value: null });
    const written = await doc.update(bump);
    expect(written.ok && written.value.changed).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ v: 1, data: { n: 1, tags: [] } });
    expect((await inspect(path))?.mode).toBe(0o600);
    expect(statSync(join(dir, "state")).mode & 0o777).toBe(0o700);
    const read = await doc.read();
    expect(read.ok && read.value).toEqual({
      value: { n: 1, tags: [] },
      revision: written.ok ? written.value.revision : "",
    });
  });

  it("an update that returns an equal value reports no change and writes nothing", async () => {
    const path = join(scratchDir(), "doc.json");
    const doc = counterDoc(path);
    await doc.replace({ n: 1, tags: ["a"] });
    const before = statSync(path);
    const result = await doc.update((c) => (c === undefined ? c : { tags: [...c.tags], n: c.n }));
    expect(result).toEqual({ ok: true, value: { changed: false } });
    const after = statSync(path);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  });

  it("an update that returns undefined writes nothing", async () => {
    const dir = scratchDir();
    const doc = counterDoc(join(dir, "doc.json"));
    expect(await doc.update(() => undefined)).toEqual({ ok: true, value: { changed: false } });
    expect(await list(dir)).toEqual([]);
  });

  it("serializes concurrent updates in one process", async () => {
    const path = join(scratchDir(), "doc.json");
    const doc = counterDoc(path, { crossProcess: "single_process" });
    const other = counterDoc(path, { crossProcess: "single_process" });
    await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? doc : other).update(bump)));
    const read = await doc.read();
    expect(read.ok && read.value?.value.n).toBe(10);
  });

  it("an older version runs the upgrade chain on read and is written at the current version", async () => {
    const path = join(scratchDir(), "doc.json");
    writeFileSync(path, JSON.stringify({ v: 1, data: { count: 4 } }));
    const doc = counterDoc(path, {
      version: 3,
      upgrade: {
        1: (old): Json => ({ total: z.object({ count: z.number() }).parse(old).count }),
        2: (old): Json => ({
          n: z.object({ total: z.number() }).parse(old).total,
          tags: ["upgraded"],
        }),
      },
    });
    const read = await doc.read();
    expect(read.ok && read.value?.value).toEqual({ n: 4, tags: ["upgraded"] });
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(1);
    await doc.update(bump);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      v: 3,
      data: { n: 5, tags: ["upgraded"] },
    });
  });

  it("an upgrade step that rejects old data quarantines it as corrupt", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    writeFileSync(path, JSON.stringify({ v: 1, data: { wrong: true } }));
    const doc = counterDoc(path, {
      version: 2,
      upgrade: { 1: (old): Json => ({ n: z.object({ count: z.number() }).parse(old).count }) },
    });
    const read = await doc.read();
    expect(read.ok ? null : read.error).toMatchObject({
      kind: "corrupt",
      quarantinedTo: `${path}.corrupt-5`,
    });
    expect(await list(dir)).toEqual(["doc.json.corrupt-5"]);
    const updated = await doc.update(bump);
    expect(updated.ok && updated.value.value).toEqual({ n: 1, tags: [] });
  });

  it("an upgrade step that fails an invariant is still a bug", async () => {
    const path = join(scratchDir(), "doc.json");
    writeFileSync(path, JSON.stringify({ v: 1, data: {} }));
    const doc = counterDoc(path, {
      version: 2,
      upgrade: {
        1: () => {
          throw new InvariantError("upgrade bug");
        },
      },
    });
    expect(isInvariantError(await thrownBy(doc.read()))).toBe(true);
  });

  it("a stored version below the first upgrade step is a bug met at read", async () => {
    const path = join(scratchDir(), "doc.json");
    writeFileSync(path, JSON.stringify({ v: 1, data: {} }));
    const doc = counterDoc(path, { version: 3, upgrade: { 2: (old) => old } });
    expect(isInvariantError(await thrownBy(doc.read()))).toBe(true);
  });

  it("an upgrade chain with a gap is a bug as soon as the document is built", () => {
    for (const upgrade of [{ 1: step }, { 1: step, 3: step }]) {
      let thrown: unknown;
      try {
        counterDoc("unused.json", { version: 4, upgrade });
      } catch (e) {
        thrown = e;
      }
      expect(isInvariantError(thrown)).toBe(true);
    }
    // Dropping the oldest steps leaves an unbroken chain.
    expect(() =>
      counterDoc("unused.json", { version: 4, upgrade: { 2: step, 3: step } }),
    ).not.toThrow();
  });

  it("an upgrade key outside the known versions is a bug", () => {
    let thrown: unknown;
    try {
      counterDoc("unused.json", { version: 2, upgrade: { 2: (old) => old } });
    } catch (e) {
      thrown = e;
    }
    expect(isInvariantError(thrown)).toBe(true);
  });

  it("a newer version gives too_new and the file is never overwritten", async () => {
    const path = join(scratchDir(), "doc.json");
    const text = JSON.stringify({ v: 9, data: { anything: true } });
    writeFileSync(path, text);
    const doc = counterDoc(path, { version: 2, upgrade: { 1: (old) => old } });
    const read = await doc.read();
    expect(read.ok ? null : read.error).toMatchObject({ kind: "too_new", stored: 9, known: 2 });
    const updated = await doc.update(bump);
    expect(updated.ok ? null : updated.error.kind).toBe("too_new");
    const replaced = await doc.replace({ n: 1, tags: [] });
    expect(replaced.ok ? null : replaced.error.kind).toBe("too_new");
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("corrupt JSON is quarantined once", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    writeFileSync(path, "{torn");
    const doc = counterDoc(path);
    const [first, second] = await Promise.all([doc.read(), doc.read()]);
    expect(first.ok ? null : first.error).toMatchObject({
      kind: "corrupt",
      quarantinedTo: `${path}.corrupt-5`,
    });
    expect(second).toEqual({ ok: true, value: null });
    expect(await list(dir)).toEqual(["doc.json.corrupt-5"]);
    expect((await doc.update(bump)).ok).toBe(true);
    expect(await list(dir)).toEqual(["doc.json", "doc.json.corrupt-5"]);
  });

  it("a document that fails its schema is quarantined as corrupt", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    writeFileSync(path, JSON.stringify({ v: 1, data: { n: "one" } }));
    const updated = await counterDoc(path).update(bump);
    expect(updated.ok ? null : updated.error.kind).toBe("corrupt");
    expect(await list(dir)).toEqual(["doc.json.corrupt-5"]);
  });

  it("a value that does not read back through the schema is a bug", async () => {
    const doc = counterDoc(join(scratchDir(), "doc.json"));
    const thrown = await thrownBy(doc.replace({ n: Number.NaN, tags: [] }));
    expect(isInvariantError(thrown)).toBe(true);
  });

  it("a failed step returns io and leaves the old document", async () => {
    const path = join(scratchDir(), "doc.json");
    await counterDoc(path).replace({ n: 1, tags: [] });
    const doc = counterDoc(path, { fs: faultyFs({ failAt: "rename" }) });
    const updated = await doc.update(bump);
    expect(updated.ok ? null : updated.error).toMatchObject({ kind: "io", code: "EIO" });
    const read = await doc.read();
    expect(read.ok && read.value?.value.n).toBe(1);
  });

  it("a staged temp removed from outside returns io and leaves the old document", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    await counterDoc(path).replace({ n: 1, tags: [] });
    const fs: AtomicFs = {
      ...nodeAtomicFs,
      async chmod(p, m) {
        await nodeAtomicFs.chmod(p, m);
        await nodeAtomicFs.unlink(p);
      },
    };
    const updated = await counterDoc(path, { fs }).update(bump);
    expect(updated.ok ? null : updated.error).toMatchObject({ kind: "io", code: "ENOENT" });
    expect(await list(dir)).toEqual(["doc.json"]);
    const read = await counterDoc(path).read();
    expect(read.ok && read.value?.value.n).toBe(1);
  });
});

// A pid no process has: kill(pid, 0) reports it gone.
const DEAD_PID = 2 ** 30;

/** Takes the document's cas lock in dir as another writer would, by default a live one in this process. */
function holdLock(
  dir: string,
  as: { host?: string; pid?: number; instanceId?: string } = {},
): { release(): void } {
  const lock = tryAcquire({
    path: join(dir, ".doc.json.cas-lock"),
    liveness: { mode: "pid" },
    ...as,
    ...(as.pid === undefined ? {} : { isAlive: () => true }),
  });
  if (!lock.ok) throw new Error(`the test lock was not taken: ${lock.error.kind}`);
  return lock.value;
}

/** An fs whose first writeFile waits until release is called, after the document was read. */
function heldFs(): { fs: AtomicFs; staged: Promise<void>; release(): void } {
  const gate = Promise.withResolvers<void>();
  const staged = Promise.withResolvers<void>();
  let held = false;
  return {
    staged: staged.promise,
    release: () => gate.resolve(),
    fs: {
      ...nodeAtomicFs,
      async writeFile(p, d, mode, fsync) {
        if (!held) {
          held = true;
          staged.resolve();
          await gate.promise;
        }
        return nodeAtomicFs.writeFile(p, d, mode, fsync);
      },
    },
  };
}

// Two lanes stand in for two processes: nothing in this process orders them.
async function race(retries: number) {
  const path = join(scratchDir(), "doc.json");
  await counterDoc(path).replace({ n: 0, tags: [] });
  const held = heldFs();
  const loser = counterDoc(path, { fs: held.fs, lane: createKeyedLane() });
  const winner = counterDoc(path, { lane: createKeyedLane() });
  const lost = loser.update(bump, { retries });
  await held.staged;
  const won = await winner.update(bump);
  held.release();
  return { path, won, lost: await lost, read: await winner.read() };
}

describe("jsonDocument with cas", () => {
  it("a write from a stale read gives conflict, and a second update succeeds", async () => {
    const { won, lost, read, path } = await race(0);
    expect(won.ok).toBe(true);
    // The file was replaced, not locked: the conflict names no holder.
    expect(lost.ok ? null : lost.error).toEqual(
      expect.objectContaining({
        kind: "conflict",
        message: "another process replaced the document",
      }),
    );
    expect(lost.ok ? null : "holder" in lost.error).toBe(false);
    expect(read.ok && read.value?.value.n).toBe(1);
    const again = await counterDoc(path).update(bump);
    expect(again.ok && again.value.value?.n).toBe(2);
  });

  it("with retries, update re-reads and lands on top of the other write", async () => {
    const { lost, read } = await race(1);
    expect(lost.ok && lost.value.value?.n).toBe(2);
    expect(read.ok && read.value?.value.n).toBe(2);
  });

  it("two writers past their reads give one write and one conflict", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    await counterDoc(path).replace({ n: 0, tags: [] });
    const atRename = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const slow: AtomicFs = {
      ...nodeAtomicFs,
      async rename(a, b) {
        if (b === path) {
          atRename.resolve();
          await gate.promise;
        }
        return nodeAtomicFs.rename(a, b);
      },
    };
    const first = counterDoc(path, { fs: slow, lane: createKeyedLane() }).update(bump);
    // first has passed its check and holds its rename; second reads the same n = 0.
    await atRename.promise;
    const second = await counterDoc(path, { lane: createKeyedLane() }).update(bump);
    gate.resolve();
    const outcomes = [await first, second].map((r) => (r.ok ? r.value.changed : r.error.kind));
    expect(outcomes).toEqual([true, "conflict"]);
    const read = await counterDoc(path).read();
    expect(read.ok && read.value?.value.n).toBe(1);
    expect(await list(dir)).toEqual(["doc.json"]);
  });

  it("a held lock leaves a corrupt file in place for a later call", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    writeFileSync(path, "{torn");
    const held = holdLock(dir);
    const read = await counterDoc(path).read();
    expect(read.ok ? null : read.error).toMatchObject({ kind: "corrupt", quarantinedTo: null });
    expect(await list(dir)).toEqual([".doc.json.cas-lock", "doc.json"]);
    held.release();
    const again = await counterDoc(path).read();
    expect(again.ok ? null : again.error).toMatchObject({
      kind: "corrupt",
      quarantinedTo: `${path}.corrupt-5`,
    });
    expect(await list(dir)).toEqual(["doc.json.corrupt-5"]);
  });

  it("a lock held by a live writer gives conflict, and one left by a dead writer is reclaimed", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    await counterDoc(path).replace({ n: 0, tags: [] });
    const live = holdLock(dir);
    const refused = await counterDoc(path).update(bump);
    // The holder tells a caller whose retries keep failing which process holds the lock.
    expect(refused.ok ? null : refused.error).toMatchObject({
      kind: "conflict",
      holder: { pid: process.pid, host: systemProbe().host },
    });
    // The holder's token releases the lock, so a refusal never carries it, nor does its wire form.
    if (!refused.ok && refused.error.kind === "conflict") {
      expect(refused.error.holder).toBeDefined();
      expect(refused.error.holder).not.toHaveProperty("token");
      expect(JSON.stringify(DocFailures.toWire(refused.error))).not.toContain("token");
    }
    live.release();
    // A writer on this host whose process is gone left its lock behind.
    holdLock(dir, { host: systemProbe().host, pid: DEAD_PID, instanceId: "gone" });
    const reclaimed = await counterDoc(path).update(bump);
    expect(reclaimed.ok && reclaimed.value.value?.n).toBe(1);
    expect(await list(dir)).toEqual(["doc.json"]);
  });

  it("a lock path that cannot be used gives io and leaves the document", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    await counterDoc(path).replace({ n: 0, tags: [] });
    writeFileSync(join(dir, ".doc.json.cas-lock"), "not a lock");
    const updated = await counterDoc(path).update(bump);
    expect(updated.ok ? null : updated.error).toMatchObject({ kind: "io", code: "ENOTDIR" });
    expect(await list(dir)).toEqual([".doc.json.cas-lock", "doc.json"]);
    const read = await counterDoc(path).read();
    expect(read.ok && read.value?.value.n).toBe(0);
  });

  it("single_process takes no lock", async () => {
    const dir = scratchDir();
    const path = join(dir, "doc.json");
    await counterDoc(path).replace({ n: 0, tags: [] });
    const held = holdLock(dir);
    const updated = await counterDoc(path, { crossProcess: "single_process" }).update(bump);
    expect(updated.ok && updated.value.value?.n).toBe(1);
    held.release();
  });

  it("single_process skips the check, so only the lane protects it", async () => {
    const path = join(scratchDir(), "doc.json");
    await counterDoc(path).replace({ n: 0, tags: [] });
    const held = heldFs();
    const blind = counterDoc(path, {
      fs: held.fs,
      lane: createKeyedLane(),
      crossProcess: "single_process",
    });
    const lost = blind.update(bump);
    await held.staged;
    await counterDoc(path, { lane: createKeyedLane() }).update(bump);
    held.release();
    expect((await lost).ok).toBe(true);
    const read = await blind.read();
    expect(read.ok && read.value?.value.n).toBe(1);
  });
});
