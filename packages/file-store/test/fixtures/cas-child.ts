// One process of the two-process cas test. It increments a counter document, driven by stdin lines:
// it prints "loaded" and waits for a line before its first update; when that update reaches the
// rename onto the document it prints "ready" and waits for a line; it prints "first:<outcome>";
// after a failed first update it waits for a line, retries once and prints "retry:<outcome>".
import { createInterface } from "node:readline";
import { z } from "zod";
import { type AtomicFs, jsonDocument, nodeAtomicFs } from "../../src/index.ts";

const path = process.argv[2];
if (path === undefined) throw new Error("usage: cas-child <path>");
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

let holdRename = true;
const fs: AtomicFs = {
  ...nodeAtomicFs,
  async rename(a, b) {
    if (holdRename && b === path) {
      holdRename = false;
      say("ready");
      await lines.next();
    }
    return nodeAtomicFs.rename(a, b);
  },
};

const doc = jsonDocument({
  path,
  schema: z.object({ n: z.number() }),
  version: 1,
  crossProcess: "cas",
  fs,
  clock: { now: () => 0 },
});
const bump = (c: { n: number } | undefined): { n: number } => ({ n: (c?.n ?? 0) + 1 });

say("loaded");
await lines.next();
const first = await doc.update(bump);
holdRename = false;
say(`first:${first.ok ? "ok" : first.error.kind}`);
if (!first.ok) {
  await lines.next();
  const retry = await doc.update(bump);
  say(`retry:${retry.ok ? "ok" : retry.error.kind}`);
}
input.close();
