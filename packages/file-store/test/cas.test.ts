import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import { removeScratch, scratchDir } from "./support/disk.ts";

afterAll(removeScratch);

const child = fileURLToPath(new URL("./fixtures/cas-child.ts", import.meta.url));

interface Worker {
  proc: ChildProcessWithoutNullStreams;
  next(): Promise<string>;
}

function start(path: string): Worker {
  // The child loads package source, so it needs the keel-source condition.
  const proc = spawn(process.execPath, ["--conditions=keel-source", child, path]);
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let stderr = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  return {
    proc,
    async next() {
      const line = await lines.next();
      if (line.done === true) throw new Error(`child ended early: ${stderr}`);
      return line.value;
    },
  };
}

function exited(w: Worker): Promise<number | null> {
  return new Promise((resolve) => {
    if (w.proc.exitCode !== null) resolve(w.proc.exitCode);
    else w.proc.once("exit", (code) => resolve(code));
  });
}

it("two processes racing with cas give one write and one conflict, and the retry succeeds", async () => {
  const path = join(scratchDir(), "doc.json");
  writeFileSync(path, JSON.stringify({ v: 1, data: { n: 0 } }), { mode: 0o600 });
  const a = start(path);
  const b = start(path);
  try {
    expect(await Promise.all([a.next(), b.next()])).toEqual(["loaded", "loaded"]);
    // a has read n = 0, passed its check and holds its rename.
    a.proc.stdin.write("go\n");
    expect(await a.next()).toBe("ready");
    // b reads the same n = 0 and races a to the rename: it must not land as well.
    b.proc.stdin.write("go\n");
    expect(await b.next()).toBe("first:conflict");
    a.proc.stdin.write("go\n");
    expect(await a.next()).toBe("first:ok");
    b.proc.stdin.write("go\n");
    expect(await b.next()).toBe("retry:ok");
    expect(await Promise.all([exited(a), exited(b)])).toEqual([0, 0]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ v: 1, data: { n: 2 } });
  } finally {
    a.proc.kill();
    b.proc.kill();
  }
});
