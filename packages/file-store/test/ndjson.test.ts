import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";
import type { Json } from "@keel-kit/base";
import { isInvariantError } from "@keel-kit/result";
import { afterAll, describe, expect, it, vi } from "vitest";
import { appendLines, type LineEvent, readLines, truncateAt } from "../src/ndjson.ts";
import { inspect, removeScratch, scratchDir } from "./support/disk.ts";

afterAll(removeScratch);

async function collect(path: string, from?: number): Promise<LineEvent[]> {
  const events: LineEvent[] = [];
  for await (const e of readLines(path, from === undefined ? {} : { from })) events.push(e);
  return events;
}

describe("ndjson", () => {
  it("appends one line per value and reads them back with offsets", async () => {
    const path = join(scratchDir(), "log.ndjson");
    const first = await appendLines(path, [{ a: 1 }, "two"], { fsync: true });
    const second = await appendLines(path, [[3]], { fsync: false });
    expect(first).toEqual({ ok: true, value: { end: 14 } });
    expect(second).toEqual({ ok: true, value: { end: 18 } });
    expect(readFileSync(path, "utf8")).toBe('{"a":1}\n"two"\n[3]\n');
    expect(await collect(path)).toEqual([
      { kind: "value", value: { a: 1 }, offset: 0, end: 8 },
      { kind: "value", value: "two", offset: 8, end: 14 },
      { kind: "value", value: [3], offset: 14, end: 18 },
    ]);
    expect(await collect(path, 8)).toHaveLength(2);
    expect((await inspect(path))?.mode).toBe(0o600);
  });

  it("readLines reports torn tails and malformed lines", async () => {
    const path = join(scratchDir(), "log.ndjson");
    writeFileSync(
      path,
      Buffer.concat([Buffer.from("1\n{bad\n"), Buffer.from([0xff, 0x0a]), Buffer.from('2\n{"a":')]),
    );
    expect(await collect(path)).toEqual([
      { kind: "value", value: 1, offset: 0, end: 2 },
      { kind: "malformed", raw: "{bad", offset: 2, end: 7 },
      { kind: "malformed", raw: "�", offset: 7, end: 9 },
      { kind: "value", value: 2, offset: 9, end: 11 },
      { kind: "torn_tail", offset: 11 },
    ]);
  });

  it("reads a line longer than one read chunk whole", async () => {
    const path = join(scratchDir(), "log.ndjson");
    const long = "x".repeat(200_000);
    await appendLines(path, [long, "after"], { fsync: false });
    const events = await collect(path);
    expect(events.map((e) => e.kind)).toEqual(["value", "value"]);
    expect(events[0]).toMatchObject({ value: long, offset: 0 });
    expect(events[1]).toMatchObject({ value: "after", offset: 200_003 });
  });

  it("a failed append cuts the file back, so it adds nothing", async () => {
    const path = join(scratchDir(), "log.ndjson");
    await appendLines(path, [1], { fsync: false });
    // A full disk: the write lands its first bytes, then fails.
    const probe = await open(path, "r");
    const proto: FileHandle = Object.getPrototypeOf(probe);
    await probe.close();
    const full = vi.spyOn(proto, "writeFile").mockImplementationOnce(async function (
      this: FileHandle,
      data: unknown,
    ) {
      await this.write(String(data).slice(0, 3));
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });
    try {
      const failed = await appendLines(path, ["a long value"], { fsync: true });
      expect(failed.ok ? null : failed.error).toMatchObject({ kind: "io", code: "ENOSPC", path });
    } finally {
      full.mockRestore();
    }
    expect(readFileSync(path, "utf8")).toBe("1\n");
    expect(await appendLines(path, [2], { fsync: false })).toEqual({ ok: true, value: { end: 4 } });
  });

  it("takes interfaces and optional fields, and refuses what JSON cannot hold", async () => {
    interface Event {
      kind: string;
      count?: number;
      tags: readonly string[];
      nested: { at: number }[];
    }
    const events: Event[] = [
      { kind: "a", tags: [], nested: [] },
      { kind: "b", count: 2, tags: ["x"], nested: [{ at: 1 }] },
    ];
    const path = join(scratchDir(), "log.ndjson");
    expect((await appendLines(path, events, { fsync: false })).ok).toBe(true);
    const json: Json[] = [null, 1, "s", [true], { a: { b: [] } }];
    expect((await appendLines(path, json, { fsync: false })).ok).toBe(true);
    // A class instance with data fields only is written as its fields and reads back as them.
    class Fields {
      x = 1;
    }
    class WithToJson {
      x = 1;
      toJSON(): { x: number } {
        return { x: this.x };
      }
    }
    const unknowns: unknown[] = [];
    expect((await appendLines(path, [new Fields()], { fsync: false })).ok).toBe(true);
    const refused = async (): Promise<void> => {
      // @ts-expect-error a function is not JSON
      await appendLines(path, [{ run: () => 1 }], { fsync: false });
      // @ts-expect-error a Date reads back as a string
      await appendLines(path, [{ at: new Date(0) }], { fsync: false });
      // @ts-expect-error an undefined line would be written as the text undefined
      await appendLines(path, [undefined], { fsync: false });
      // @ts-expect-error toJSON writes another shape than the instance's, so it would not read back
      await appendLines(path, [new WithToJson()], { fsync: false });
      // @ts-expect-error unknown may hold anything; narrow or parse to Json first
      await appendLines(path, unknowns, { fsync: false });
    };
    expect(typeof refused).toBe("function");
    expect((await collect(path)).map((e) => e.kind)).toEqual(Array(8).fill("value"));
  });

  it("a missing file has no lines", async () => {
    expect(await collect(join(scratchDir(), "none"))).toEqual([]);
  });

  it("a path that cannot be read ends with read_failed instead of rejecting", async () => {
    const dir = scratchDir();
    expect(await collect(dir)).toEqual([{ kind: "read_failed", code: "EISDIR", offset: 0 }]);
    expect(await collect(dir, 7)).toEqual([{ kind: "read_failed", code: "EISDIR", offset: 7 }]);
  });

  it("append then truncateAt recovers from a torn tail", async () => {
    const path = join(scratchDir(), "log.ndjson");
    await appendLines(path, [1, 2], { fsync: false });
    appendFileSync(path, '{"half');
    const torn = (await collect(path)).at(-1);
    expect(torn).toEqual({ kind: "torn_tail", offset: 4 });
    expect(await truncateAt(path, torn?.offset ?? -1)).toEqual({ ok: true, value: undefined });
    await appendLines(path, [3], { fsync: true });
    expect(readFileSync(path, "utf8")).toBe("1\n2\n3\n");
  });

  it("an append after a torn tail starts on a new line, so the new value survives", async () => {
    const path = join(scratchDir(), "log.ndjson");
    writeFileSync(path, '1\n{"half');
    const appended = await appendLines(path, [2], { fsync: false });
    expect(appended).toEqual({ ok: true, value: { end: 11 } });
    expect((await collect(path)).map((e) => e.kind)).toEqual(["value", "malformed", "value"]);
  });

  it("truncateAt never extends a file", async () => {
    const path = join(scratchDir(), "log.ndjson");
    await appendLines(path, [1], { fsync: false });
    expect((await truncateAt(path, 100)).ok).toBe(true);
    expect(statSync(path).size).toBe(2);
  });

  it("truncateAt on a missing file returns io", async () => {
    const result = await truncateAt(join(scratchDir(), "none"), 0);
    expect(result.ok ? null : result.error).toMatchObject({
      kind: "io",
      step: "write",
      code: "ENOENT",
    });
  });

  it("rejects bad arguments as bugs through the promise, never by a synchronous throw", async () => {
    const path = join(scratchDir(), "log.ndjson");
    // Each call must return before anything is awaited: a synchronous throw fails the test here.
    const calls: Promise<unknown>[] = [
      truncateAt(path, -1),
      appendLines(path, [Number.NaN], { fsync: false }),
    ];
    for (const call of calls) await expect(call).rejects.toSatisfy(isInvariantError);
  });

  it("refuses NaN and the infinities anywhere in a value, writing nothing", async () => {
    const path = join(scratchDir(), "log.ndjson");
    await appendLines(path, [1], { fsync: false });
    const bad: readonly (readonly [Json[], string])[] = [
      [[Number.NaN], "value 0 is NaN"],
      [[{ a: 1 }, { a: [2, Number.POSITIVE_INFINITY] }], "value 1 has NaN or an infinity at .a[1]"],
      [[{ deep: { x: Number.NEGATIVE_INFINITY } }], "at .deep.x"],
    ];
    for (const [values, message] of bad) {
      await expect(appendLines(path, values, { fsync: false })).rejects.toThrow(message);
    }
    expect(readFileSync(path, "utf8")).toBe("1\n");
  });
});
