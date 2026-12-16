import { appendFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import type { StoreConfig, TypedBody } from "@keel-kit/event-log";
import {
  applyToStore,
  describeHubConformance,
  describeLogReaderConformance,
  describeLogStoreConformance,
} from "@keel-kit/event-log/testing";
import { memoryWakeups } from "@keel-kit/event-log/testing/log-store";
import { invariant } from "@keel-kit/result";
import { afterEach, expect, it } from "vitest";
import { fileLogStore } from "../src/index.ts";

const folder = () => mkdtempSync(join(tmpdir(), "journal-"));
const handles: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close();
});
const defaults = { clock: systemClock(), versionOf: () => 1 };
async function open(cfg: StoreConfig<TypedBody>, dir = folder()) {
  const result = await fileLogStore({
    ...cfg,
    dir,
    fsync: true,
    compact: { supersededRatio: 0.5, minBytes: 0 },
    writerLock: { liveness: { mode: "pid" } },
  });
  invariant(result.ok, "open failed");
  handles.push(result.value);
  return result.value;
}
describeLogStoreConformance(() => (cfg) => open(cfg), vitestApi);
describeLogReaderConformance(
  () => async (cfg) => {
    const reader = await open(cfg);
    return { reader, apply: (scope, step) => applyToStore(reader, scope, step) };
  },
  vitestApi,
);
describeHubConformance(
  () => async (cfg) => {
    const store = await open(cfg),
      wakeups = memoryWakeups();
    return {
      store,
      wakeups,
      async remoteWrite(scope, w, o) {
        const result = await store.write(scope, w);
        if (!o?.lost && result.status === "landed") wakeups.wake(scope, result.head.seq);
        return result;
      },
      async reconnect() {
        wakeups.reconnect();
      },
      async settle() {},
    };
  },
  vitestApi,
);
it("recovers a torn append, stale head, interrupted rewrite and durable deletion", async () => {
  const dir = folder(),
    store = await open(defaults, dir);
  await expect(open(defaults, dir)).rejects.toThrow("open failed");
  const scope = "scope",
    head = await store.head(scope);
  const path = join(dir, readdirSync(dir).find((x) => x.length === 64) ?? "missing");
  const options = { producer: { id: "writer", batch: 1 } };
  const writes = [{ op: "upsert", key: "key", body: { type: "post" } }] as const;
  await store.write(scope, writes, options);
  await store.close();
  appendFileSync(join(path, "log.ndjson"), '{"head":');
  writeFileSync(join(path, "head.json"), JSON.stringify(head));
  writeFileSync(join(path, "log.ndjson.tmp"), "{");
  const reopened = await open(defaults, dir);
  expect(await reopened.head(scope)).toMatchObject({ seq: 1, epoch: head.epoch });
  expect((await reopened.write(scope, writes, options)).status).toBe("duplicate");
  expect(readFileSync(join(path, "log.ndjson"), "utf8").endsWith("\n")).toBe(true);
  await reopened.write(scope, [{ op: "upsert", key: "key", body: { type: "updated" } }]);
  await reopened.prune(scope, { seq: 3 });
  await reopened.close();
  const compacted = await open(defaults, dir);
  expect(await compacted.head(scope)).toMatchObject({ seq: 2, floor: 2, size: 0 });
  await compacted.write(scope, writes);
  expect((await compacted.read(scope, 2, { limit: 5, maxBytes: 1000 })).entries[0]).toMatchObject({
    rev: 3,
    pos: 1,
    seq: 3,
  });
  await compacted.dropScope(scope);
  await compacted.close();
  expect((await (await open(defaults, dir)).write(scope, writes)).status).toBe("scope_gone");
  expect((await (await open(defaults)).head(scope)).epoch).not.toBe(head.epoch);
});
