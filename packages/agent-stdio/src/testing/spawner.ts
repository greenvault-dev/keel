import { type Json, jsonEqual } from "@keel-kit/base";
import { invariant } from "@keel-kit/result";
import type { ChildLike, Spawner, SpawnRequest } from "../index.ts";
import { readJsonLines } from "../index.ts";

export type RecordedLine =
  | { dir: "in" | "out"; value: Json }
  | { dir: "stderr"; text: string }
  | { dir: "exit"; code: number | null; signal?: string };
export interface ReplayDialect {
  /** Match an outbound slot and remember recorded-to-live ids. */
  match(recorded: Json, actual: unknown, ids: Map<string, string>): boolean;
  remap(value: Json, ids: ReadonlyMap<string, string>): Json;
}
const exact: ReplayDialect = { match: jsonEqual, remap: (value) => value };
export function createReplayChild(
  lines: readonly RecordedLine[],
  dialect: ReplayDialect = exact,
): ChildLike {
  const ids = new Map<string, string>();
  const stdout = new Set<(s: string) => void>(),
    stderr = new Set<(s: string) => void>();
  const exits = new Set<(code: number | null, signal: string | null) => void>();
  const errors = new Set<(e: Error) => void>();
  let exit: { code: number | null; signal: string | null } | undefined;
  let index = 0,
    ended = false;
  function finish(code: number | null, signal: string | null): void {
    if (exit) return;
    exit = { code, signal };
    for (const cb of exits) cb(code, signal);
  }
  function pump(): void {
    while (!exit) {
      const slot = lines[index];
      if (!slot || slot.dir === "out") {
        if (ended) finish(0, null);
        return;
      }
      if (slot.dir === "exit") {
        finish(slot.code, slot.signal ?? null);
        return;
      }
      const listeners = slot.dir === "stderr" ? stderr : stdout;
      if (!listeners.size) return;
      index++;
      const text =
        slot.dir === "stderr" ? slot.text : JSON.stringify(dialect.remap(slot.value, ids)) + "\n";
      for (const cb of listeners) cb(text);
    }
  }
  function subscribe(listeners: Set<(s: string) => void>) {
    return {
      onData(cb: (s: string) => void) {
        listeners.add(cb);
        queueMicrotask(pump);
        return () => {
          listeners.delete(cb);
        };
      },
    };
  }
  let receive: ((text: string) => void) | undefined;
  readJsonLines(
    {
      onData(cb) {
        receive = cb;
        return () => {};
      },
    },
    (v) => {
      pump();
      const slot = lines[index];
      invariant(
        !exit && slot?.dir === "out" && dialect.match(slot.value, v, ids),
        `unexpected write at replay slot ${index}`,
      );
      index++;
      queueMicrotask(pump);
    },
    () => {
      invariant(false, "malformed replay write");
    },
  );
  return {
    stdout: subscribe(stdout),
    stderr: subscribe(stderr),
    stdin: {
      write(text) {
        if (ended || exit) {
          for (const cb of errors) cb(new Error("pipe closed"));
          return false;
        }
        receive?.(text);
        return true;
      },
      end() {
        ended = true;
        queueMicrotask(pump);
      },
    },
    onGone(cb) {
      errors.add(cb);
    },
    onExit(cb) {
      if (exit) cb(exit.code, exit.signal);
      else exits.add(cb);
    },
    kill(signal = "SIGTERM") {
      finish(null, signal);
    },
  };
}
export function createReplaySpawner(
  pick: (request: SpawnRequest) => { lines: readonly RecordedLine[]; dialect?: ReplayDialect },
): Spawner {
  return {
    spawn(r) {
      const { lines, dialect } = pick(r);
      return Promise.resolve(createReplayChild(lines, dialect));
    },
  };
}
