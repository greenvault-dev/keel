import { systemClock } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { expect, it } from "vitest";
import {
  buildChildEnv,
  createCorrelator,
  readJsonLines,
  tailBuffer,
  toSettled,
  writeJsonLine,
} from "../src/index.ts";
import { nodeChildFs, nodeSpawner, spawnerChildFs } from "../src/node.ts";
import { createReplayChild } from "../src/testing/spawner.ts";
import { describeSpawnerConformance } from "../src/testing.ts";

describeSpawnerConformance(() => nodeSpawner, vitestApi);
it("frames split UTF-8 and drops the unfinished last line", async () => {
  const child = await nodeSpawner.spawn({
    command: process.execPath,
    args: [
      "-e",
      `process.stdout.write(Buffer.from([34,195]));setImmediate(()=>process.stdout.write(Buffer.from([169,34,10,120,10,49])))`,
    ],
    env: {},
    cwd: process.cwd(),
  });
  const seen: unknown[] = [];
  readJsonLines(
    child.stdout,
    (v) => seen.push(v),
    (s) => seen.push("bad:" + s),
  );
  await new Promise<void>((resolve) => child.onExit(() => resolve()));
  expect(seen).toEqual(["é", "bad:x"]);
  const tail = tailBuffer(3);
  tail.push("xé");
  tail.push("ab");
  expect(tail.text()).toBe("ab");
  expect(
    buildChildEnv({ from: { A: "1", B: "2" }, pass: ["A"], set: { C: "3" }, drop: ["A"] }),
  ).toEqual({ C: "3" });
});
it("reads as the child", async () => {
  const fs = spawnerChildFs(nodeSpawner, { clock: systemClock, timeoutMs: 3000 });
  expect(await fs.readText("no-such-file")).toBeUndefined();
  const dir = import.meta.dirname;
  expect(await fs.list(dir)).toEqual(await nodeChildFs.list(dir));
  await expect(fs.list(dir + "/no-such-folder")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readText(import.meta.filename)).toBe(
    await nodeChildFs.readText(import.meta.filename),
  );
});
it("rejects stale answers and settles on timeout or close", async () => {
  const clock = fakeClock();
  let id = 0;
  const make = () => createCorrelator({ clock, ids: { next: () => String(++id) } });
  const first = make(),
    second = make(),
    a = first.open(1, "a"),
    b = second.open(2, "a");
  expect(second.resolve(a.key, 1)).toBe(false);
  await clock.advance(1);
  expect(toSettled(await a.settled)).toMatchObject({ reason: "timeout" });
  const again = first.open(1, "a");
  expect(() => first.open(1, "a")).toThrow("duplicate pending request id");
  expect(first.resolve(a.key, 1)).toBe(false);
  expect(first.fail(a.key, "late")).toBe(false);
  expect(first.resolve(again.key, 2)).toBe(true);
  expect(await again.settled).toEqual({ ok: true, value: 2 });
  second.closeAll();
  expect(toSettled(await b.settled)).toMatchObject({ reason: "not_running" });
  expect(clock.pending()).toBe(0);
});
it("replays past a send slot with the live id", async () => {
  const child = createReplayChild(
    [
      { dir: "out", value: "old" },
      { dir: "in", value: "old" },
    ],
    {
      match(recorded, actual, ids) {
        if (typeof recorded !== "string" || typeof actual !== "string") return false;
        ids.set(recorded, actual);
        return true;
      },
      remap: (v, ids) => (typeof v === "string" ? (ids.get(v) ?? null) : null),
    },
  );
  const seen: unknown[] = [];
  readJsonLines(child.stdout, (v) => seen.push(v));
  await Promise.resolve();
  expect(seen).toEqual([]);
  expect(writeJsonLine(child.stdin, "new")).toBe(true);
  await Promise.resolve();
  expect(seen).toEqual(["new"]);
});
