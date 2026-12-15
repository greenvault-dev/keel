import type { Settled } from "@keel-kit/agent-contract";
import type { Cancel, Clock, IdSource, Json } from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

export interface TextSink {
  write(text: string): boolean;
  end(): void;
}
export interface TextSource {
  onData(cb: (text: string) => void): Cancel;
}
export interface ChildLike {
  readonly pid?: number;
  stdin: TextSink;
  stdout: TextSource;
  stderr: TextSource;
  onExit(cb: (code: number | null, signal: string | null) => void): void;
  onGone(cb: (e: Error) => void): void;
  kill(s?: "SIGTERM" | "SIGKILL"): void;
  /** Group owners can wait for descendants even after the leader exits. */
  stopGroup?(options: StopOptions): Promise<void>;
}
export interface SpawnRequest {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  extraFds?: { fd: number; data: string }[];
}
export interface Spawner {
  spawn(request: SpawnRequest): Promise<ChildLike>;
}
export interface ChildFs {
  readText(path: string): Promise<string | undefined>;
  list(dir: string): Promise<{ name: string; mtimeMs: number }[]>;
}
export interface ConfigDirs {
  fresh(key: string): Promise<{ path: string; remove(): Promise<void> }>;
  sessionsStore: string;
  resolveHome(): string;
}

export function wrapSpawner(
  inner: Spawner,
  wrap: (r: SpawnRequest) => SpawnRequest | Promise<SpawnRequest>,
): Spawner {
  return {
    async spawn(r) {
      return inner.spawn(await wrap(r));
    },
  };
}
interface StopOptions {
  graceMs: number;
  clock: Clock;
}
export async function stopChild(child: ChildLike, o: StopOptions): Promise<void> {
  if (child.stopGroup) return child.stopGroup(o);
  await new Promise<void>((resolve) => {
    const cancel = o.clock.setTimeout(() => child.kill("SIGKILL"), o.graceMs);
    let done = false;
    child.onExit(() => {
      done = true;
      cancel();
      resolve();
    });
    if (!done) child.kill("SIGTERM");
  });
}
export function buildChildEnv(o: {
  from: Readonly<Record<string, string | undefined>>;
  pass: readonly string[];
  set?: Readonly<Record<string, string>>;
  drop?: readonly string[];
}): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(o.from).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && o.pass.includes(entry[0]),
    ),
  );
  const result = { ...env, ...o.set };
  for (const k of o.drop ?? []) delete result[k];
  return result;
}
/** Only complete lines count. Cancelling discards the uncommitted suffix. */
export function readJsonLines(
  src: TextSource,
  onValue: (v: unknown) => void,
  onMalformed?: (raw: string) => void,
): Cancel {
  let partial = "";
  return src.onData((chunk) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) {
      const raw = line.replace(/\r$/, "");
      if (!raw.trim()) continue;
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        onMalformed?.(raw);
        continue;
      }
      onValue(value);
    }
  });
}
export function writeJsonLine(sink: TextSink, value: unknown): boolean {
  try {
    const json = JSON.stringify(value);
    return json !== undefined && sink.write(json + "\n");
  } catch {
    return false;
  }
}
export function tailBuffer(limitBytes: number): { push(c: string): void; text(): string } {
  invariant(Number.isSafeInteger(limitBytes) && limitBytes >= 0, "invalid tail byte limit");
  const encoder = new TextEncoder();
  let bytes = new Uint8Array(0);
  return {
    push(chunk) {
      const incoming = encoder.encode(chunk);
      const keep = Math.min(bytes.length, Math.max(0, limitBytes - incoming.length));
      const next = new Uint8Array(keep + Math.min(incoming.length, limitBytes));
      next.set(bytes.subarray(bytes.length - keep));
      next.set(incoming.subarray(Math.max(0, incoming.length - limitBytes)), keep);
      bytes = next;
    },
    text() {
      let start = 0;
      while (((bytes[start] ?? 0) & 192) === 128) start++;
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(start));
    },
  };
}
export const CorrelatorFailures: Failures<{ timeout: {}; not_running: {}; remote_error: {} }> =
  defineFailures({ timeout: z.object({}), not_running: z.object({}), remote_error: z.object({}) });
export type CorrelatorFailure = FailureOf<typeof CorrelatorFailures>;
type Reply<T> = Result<T, CorrelatorFailure>;
export interface Correlator<T = Json> {
  readonly generation: string;
  readonly size: number;
  open(timeoutMs: number, id?: string): { key: string; id: string; settled: Promise<Reply<T>> };
  resolve(key: string, v: T): boolean;
  fail(key: string, message: string): boolean;
  closeAll(): void;
}
export function createCorrelator<T = Json>({
  clock,
  ids,
}: {
  clock: Clock;
  ids: IdSource;
}): Correlator<T> {
  const generation = ids.next();
  const pending = new Map<string, (r: Reply<T>) => void>();
  const active = new Set<string>();
  let sequence = 0;
  function finish(key: string, r: Reply<T>): boolean {
    const done = pending.get(key);
    if (!done) return false;
    pending.delete(key);
    done(r);
    return true;
  }
  return {
    generation,
    get size() {
      return pending.size;
    },
    open(timeoutMs, id = ids.next()) {
      invariant(!active.has(id), "duplicate pending request id");
      const key = JSON.stringify([generation, id, ++sequence]);
      const settled = new Promise<Reply<T>>((resolve) => {
        const cancel = clock.setTimeout(
          () => finish(key, err(CorrelatorFailures.make("timeout", "request timed out"))),
          timeoutMs,
        );
        active.add(id);
        pending.set(key, (r) => {
          active.delete(id);
          cancel();
          resolve(r);
        });
      });
      return { key, id, settled };
    },
    resolve: (key, v) => finish(key, ok(v)),
    fail: (key, message) => finish(key, err(CorrelatorFailures.make("remote_error", message))),
    closeAll() {
      for (const key of pending.keys())
        finish(key, err(CorrelatorFailures.make("not_running", "child stopped")));
    },
  };
}
export function toSettled<T>(r: Reply<T>): Settled<T> {
  if (r.ok) return { status: "ok", data: r.value };
  const { kind, message } = r.error;
  return kind === "remote_error"
    ? { status: "error", message }
    : { status: "refused", reason: kind, message };
}
