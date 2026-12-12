// Crash-tolerant append-only line files: one JSON value per line. A crash mid-append leaves at
// most a torn last line, which readLines reports and truncateAt cuts off.
import { open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createKeyedLane, errorCode, type Json, type KeyedLane } from "@keel-kit/base";
import { attempt, invariant, type Result } from "@keel-kit/result";
import { z } from "zod";
import { DEFAULT_FILE_MODE, type FileFailure, fsyncDir, ioFailure } from "./atomic.ts";

// Appends and cuts on one path take turns within the process.
const lane: KeyedLane = createKeyedLane();

const NEWLINE = 0x0a;
const CHUNK = 64 * 1024;
const JsonValue = z.json();
const utf8 = new TextDecoder("utf-8", { fatal: true });
const lossy = new TextDecoder("utf-8");

export interface AppendOptions {
  /** fsync the file after the append (and its directory when the append created it). */
  fsync: boolean;
  /** The mode of a file the append creates. Default 0o600. An existing file keeps its mode. */
  mode?: number;
}

/**
 * Appends one line per value in a single write and returns the file's size afterwards. When the
 * file ends in a torn line, the append starts on a new line, so the fragment never swallows the
 * first new value.
 */
export function appendLines(
  path: string,
  values: readonly Json[],
  o: AppendOptions,
): Promise<Result<{ end: number }, FileFailure>> {
  return lane.run(resolve(path), () =>
    attempt(
      async () => {
        const handle = await open(path, "a+", o.mode ?? DEFAULT_FILE_MODE);
        try {
          const { size } = await handle.stat();
          if (values.length > 0) {
            let text = values.map((v) => `${JSON.stringify(v)}\n`).join("");
            if (size > 0) {
              const last = new Uint8Array(1);
              await handle.read(last, 0, 1, size - 1);
              if (last[0] !== NEWLINE) text = `\n${text}`;
            }
            await handle.writeFile(text);
            if (o.fsync) {
              await handle.sync();
              if (size === 0) await fsyncDir(dirname(path));
            }
          }
          return { end: (await handle.stat()).size };
        } finally {
          await handle.close();
        }
      },
      (thrown) => ioFailure("write", path, thrown),
    ),
  );
}

/**
 * One line of a line file. Offsets are byte offsets; end is the offset after the line's newline.
 * read_failed is the last event when the file could not be read: the platform's error code, and the
 * offset every line before which was reported, where a later read can resume.
 */
export type LineEvent =
  | { kind: "value"; value: Json; offset: number; end: number }
  | { kind: "malformed"; raw: string; offset: number }
  | { kind: "torn_tail"; offset: number }
  | { kind: "read_failed"; code: string; offset: number };

export interface ReadLinesOptions {
  /** The byte offset to start at, the start of a line. Default 0. */
  from?: number;
}

function lineEvent(bytes: Uint8Array, offset: number, end: number): LineEvent {
  let raw: string;
  try {
    raw = utf8.decode(bytes);
  } catch {
    return { kind: "malformed", raw: lossy.decode(bytes), offset };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "malformed", raw, offset };
  }
  const value = JsonValue.safeParse(parsed);
  return value.success
    ? { kind: "value", value: value.data, offset, end }
    : { kind: "malformed", raw, offset };
}

function readFailed(thrown: unknown, offset: number): LineEvent {
  return { kind: "read_failed", code: errorCode(thrown) ?? "unknown", offset };
}

/**
 * Reads the lines from o.from on, in chunks. A missing file has no lines. A last line without its
 * newline is reported as torn_tail, never as a value. Any other error ends the iteration with one
 * read_failed event; the iteration itself never rejects.
 */
export async function* readLines(path: string, o: ReadLinesOptions = {}): AsyncIterable<LineEvent> {
  const from = o.from ?? 0;
  invariant(Number.isSafeInteger(from) && from >= 0, "readLines: from is a byte offset");
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch (thrown) {
    if (errorCode(thrown) !== "ENOENT") yield readFailed(thrown, from);
    return;
  }
  try {
    // pending holds the bytes of an unfinished line, which starts at pendingAt.
    let pending = new Uint8Array(0);
    let pendingAt = from;
    let position = from;
    const chunk = new Uint8Array(CHUNK);
    for (;;) {
      let bytesRead: number;
      try {
        ({ bytesRead } = await handle.read(chunk, 0, CHUNK, position));
      } catch (thrown) {
        // The unfinished line is not reported: a later read from pendingAt sees it whole.
        yield readFailed(thrown, pendingAt);
        return;
      }
      if (bytesRead === 0) break;
      position += bytesRead;
      const joined = new Uint8Array(pending.length + bytesRead);
      joined.set(pending);
      joined.set(chunk.subarray(0, bytesRead), pending.length);
      let start = 0;
      for (let nl = joined.indexOf(NEWLINE); nl !== -1; nl = joined.indexOf(NEWLINE, start)) {
        yield lineEvent(joined.subarray(start, nl), pendingAt + start, pendingAt + nl + 1);
        start = nl + 1;
      }
      pending = joined.slice(start);
      pendingAt += start;
    }
    if (pending.length > 0) yield { kind: "torn_tail", offset: pendingAt };
  } finally {
    // A descriptor that fails to close is gone either way; the events already given stand.
    await handle.close().catch(() => undefined);
  }
}

/**
 * Cuts the file to offset bytes and fsyncs it, for example at a torn tail. It never extends a
 * file: an offset at or past the end leaves it as it is.
 */
export function truncateAt(path: string, offset: number): Promise<Result<void, FileFailure>> {
  invariant(Number.isSafeInteger(offset) && offset >= 0, "truncateAt: offset is a byte offset");
  return lane.run(resolve(path), () =>
    attempt(
      async () => {
        const handle = await open(path, "r+");
        try {
          const { size } = await handle.stat();
          if (offset < size) {
            await handle.truncate(offset);
            await handle.sync();
          }
        } finally {
          await handle.close();
        }
      },
      (thrown) => ioFailure("write", path, thrown),
    ),
  );
}
