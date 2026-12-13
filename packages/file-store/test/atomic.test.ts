import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { isInvariantError } from "@keel-kit/result";
import { afterAll, describe, expect, it } from "vitest";
import {
  createFileAtomicSync,
  quarantine,
  writeFileAtomic,
  writeFileAtomicSync,
} from "../src/index.ts";
import { inspect, list, removeScratch, scratchDir } from "./support/disk.ts";

afterAll(removeScratch);

describe("createFileAtomicSync", () => {
  it("creates a missing file whole with its exact mode, and leaves an existing one alone", async () => {
    const dir = scratchDir();
    const target = join(dir, "keys", "f");
    expect(createFileAtomicSync(target, "first", { mode: 0o640 })).toEqual({
      ok: true,
      value: "created",
    });
    expect(await inspect(target)).toEqual({ data: "first", mode: 0o640 });
    expect(statSync(join(dir, "keys")).mode & 0o777).toBe(0o700);
    expect(createFileAtomicSync(target, "second")).toEqual({ ok: true, value: "exists" });
    expect(await inspect(target)).toEqual({ data: "first", mode: 0o640 });
    expect(await list(join(dir, "keys"))).toEqual(["f"]);
  });

  it("lets one of many creators win and every other see exists", async () => {
    const dir = scratchDir();
    const target = join(dir, "f");
    const outcomes = ["a", "b", "c", "d"].map((text) => createFileAtomicSync(target, text));
    expect(outcomes.map((r) => (r.ok ? r.value : r.error.kind))).toEqual([
      "created",
      "exists",
      "exists",
      "exists",
    ]);
    expect(await inspect(target)).toEqual({ data: "a", mode: 0o600 });
    expect(await list(dir)).toEqual(["f"]);
  });

  it("reports a failed mkdir with its step and the target path", () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "file"), "x");
    const target = join(dir, "file", "f");
    const created = createFileAtomicSync(target, "x");
    expect(created.ok ? null : created.error).toMatchObject({ step: "mkdir", path: target });
  });
});

describe("writeFileAtomicSync", () => {
  it("replaces a file with the exact mode and leaves no temp", async () => {
    const dir = scratchDir();
    const target = join(dir, "f");
    writeFileSync(target, "old", { mode: 0o644 });
    expect(writeFileAtomicSync(target, new TextEncoder().encode("new"), { fsync: true })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await inspect(target)).toEqual({ data: "new", mode: 0o600 });
    expect(await list(dir)).toEqual(["f"]);
  });

  it("reports a failed mkdir with its step and the target path", () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "file"), "x");
    const target = join(dir, "file", "sub", "f");
    const written = writeFileAtomicSync(target, "x");
    expect(written.ok ? null : written.error).toMatchObject({ step: "mkdir", path: target });
  });

  it("reports a failed rename and removes its temp", async () => {
    const dir = scratchDir();
    mkdirSync(join(dir, "f", "inside"), { recursive: true });
    const written = writeFileAtomicSync(join(dir, "f"), "x");
    expect(written.ok).toBe(false);
    if (!written.ok) expect(written.error.step).toBe("rename");
    expect(await list(dir)).toEqual(["f"]);
  });

  it("treats a beforeRename that returns a promise as a bug and writes nothing", async () => {
    const dir = scratchDir();
    const target = join(dir, "f");
    writeFileSync(target, "old", { mode: 0o600 });
    let thrown: unknown;
    try {
      writeFileAtomicSync(target, "new", { beforeRename: async () => undefined });
    } catch (e) {
      thrown = e;
    }
    expect(isInvariantError(thrown)).toBe(true);
    expect(await inspect(target)).toEqual({ data: "old", mode: 0o600 });
    expect(await list(dir)).toEqual(["f"]);
  });
});

describe("writeFileAtomic", () => {
  it("creates missing directories 0o700 by default, or with dirMode", async () => {
    const dir = scratchDir();
    expect((await writeFileAtomic(join(dir, "a", "b", "f"), "x")).ok).toBe(true);
    expect(statSync(join(dir, "a")).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "a", "b")).mode & 0o777).toBe(0o700);
    // The umask can only narrow dirMode; 0o710's group bit survives the usual ones.
    const dirMode = 0o710;
    expect((await writeFileAtomic(join(dir, "c", "f"), "x", { dirMode })).ok).toBe(true);
    expect(statSync(join(dir, "c")).mode & 0o777).toBe(dirMode & ~process.umask());
  });

  it("reports a failed mkdir with its step and the target path", async () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "file"), "x");
    const target = join(dir, "file", "sub", "f");
    const written = await writeFileAtomic(target, "x");
    expect(written.ok ? null : written.error).toMatchObject({ step: "mkdir", path: target });
  });

  it("a file where the target's directory should be reports ENOTDIR, as a deeper one does", async () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "file"), "x");
    for (const target of [join(dir, "file", "f"), join(dir, "file", "sub", "f")]) {
      const written = await writeFileAtomic(target, "x");
      const sync = writeFileAtomicSync(target, "x");
      for (const r of [written, sync]) {
        expect(r.ok ? null : r.error).toMatchObject({
          step: "mkdir",
          code: "ENOTDIR",
          path: target,
        });
      }
    }
  });

  it("never touches an existing directory's mode", async () => {
    const dir = scratchDir();
    mkdirSync(join(dir, "open"), { mode: 0o755 });
    const before = statSync(join(dir, "open")).mode;
    expect((await writeFileAtomic(join(dir, "open", "f"), "x")).ok).toBe(true);
    expect(statSync(join(dir, "open")).mode).toBe(before);
  });

  it("with mkdir false, a missing directory fails the write step", async () => {
    const dir = scratchDir();
    const written = await writeFileAtomic(join(dir, "none", "f"), "x", { mkdir: false });
    expect(written.ok).toBe(false);
    if (!written.ok) {
      expect(written.error.step).toBe("write");
      expect(written.error.code).toBe("ENOENT");
    }
  });
});

describe("quarantine", () => {
  it("moves a file aside under the clock's time and returns the new path", async () => {
    const dir = scratchDir();
    const target = join(dir, "doc.json");
    writeFileSync(target, "{bad");
    const clock = fakeClock({ now: 1_000 });
    expect(await quarantine(target, clock)).toBe(`${target}.corrupt-1000`);
    expect(await list(dir)).toEqual(["doc.json.corrupt-1000"]);
    expect((await inspect(`${target}.corrupt-1000`))?.data).toBe("{bad");
  });

  it("never overwrites an earlier quarantined copy from the same millisecond", async () => {
    const dir = scratchDir();
    const target = join(dir, "doc.json");
    const clock = fakeClock({ now: 7 });
    writeFileSync(target, "first");
    await quarantine(target, clock);
    writeFileSync(target, "second");
    expect(await quarantine(target, clock)).toBe(`${target}.corrupt-7-1`);
    expect((await inspect(`${target}.corrupt-7`))?.data).toBe("first");
  });

  it("returns null when there is nothing to move", async () => {
    const dir = scratchDir();
    expect(await quarantine(join(dir, "none"), fakeClock())).toBeNull();
  });
});
