import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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
      { kind: "malformed", raw: "{bad", offset: 2 },
      { kind: "malformed", raw: "�", offset: 7 },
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
});
