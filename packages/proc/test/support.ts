// Shared by the process tests: a minimal environment, the system clock, and a record of every group a test
// starts, so each test stops exactly what it started and nothing else.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { type Clock, systemClock } from "@keel-kit/base";
import { afterEach } from "vitest";
import { type Child, killGroup, type SpawnGroupOptions, spawnGroup } from "../src/index.ts";

export const clock: Clock = systemClock();
export const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin" };
/** Above the highest pid Linux or macOS hands out, so no group with this id can exist. */
export const NO_SUCH_PGID = 4_194_305;

const started = new Set<number>();
const pids = new Set<number>();
const dirs: string[] = [];

// Registered first, so it runs after every test file's own afterEach (which stops supervisors and owners).
afterEach(async () => {
  for (const pgid of started) await killGroup(pgid, { graceMs: 0, clock });
  started.clear();
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  pids.clear();
  for (const d of dirs.splice(0)) {
    try {
      // A supervisor that is still exiting may write its last lines while the tree goes.
      rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    } catch {
      // Left for TMPDIR's own cleanup.
    }
  }
});

/** A scratch directory under TMPDIR, removed after the test. */
export function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** Marks pids to SIGKILL after the test, so a test that finds them alive leaves nothing behind. */
export function reap(...more: number[]): void {
  for (const p of more) if (p > 1) pids.add(p);
}

/** The first n lines a stream prints, as numbers (pids a shell printed with `echo $!`). */
export function printedPids(stream: Readable | null, n: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    if (stream === null) {
      reject(new Error("no stream"));
      return;
    }
    let text = "";
    const onData = (c: Buffer | string): void => {
      text += String(c);
      const lines = text.split("\n").filter((l) => l.trim() !== "");
      if (text.endsWith("\n") && lines.length >= n) {
        stream.off("data", onData);
        const found = lines.slice(0, n).map(Number);
        reap(...found);
        resolve(found);
      }
    };
    stream.on("data", onData);
  });
}

/** spawnGroup for tests: the group is stopped after the test. */
export function start(cmd: string, args: string[], o?: Partial<SpawnGroupOptions>): Child {
  const r = spawnGroup(cmd, args, { env, ...o });
  if (!r.ok) throw new Error(r.error.message);
  started.add(r.value.pgid);
  return r.value;
}

export async function readAll(stream: Readable | null): Promise<string> {
  if (stream === null) return "";
  let text = "";
  for await (const chunk of stream) text += String(chunk);
  return text;
}

/** True while a process with this pid exists (signal 0 delivers nothing). */
export function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Polls check until it holds or ms pass. A stopped process can stay visible to `kill(pid, 0)` for a moment
 * as a zombie until its new parent reaps it, so tests wait for it to go rather than look once.
 */
export async function until(check: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  return check();
}
