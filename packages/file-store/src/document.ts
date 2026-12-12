// JSON documents stored as {v, data}: validated by a zod schema, upgraded by stored version,
// serialized in-process on a KeyedLane and compare-and-swapped across processes under a file-lock.
import { open } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { type Clock, createKeyedLane, errorCode, type Json, type KeyedLane } from "@keel-kit/base";
import {
  type LockFailure,
  type LockHandle,
  type LockHolder,
  LockHolderSchema,
  type LockOptions,
  tryAcquire,
} from "@keel-kit/file-lock";
import {
  assertNever,
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  InvariantError,
  invariant,
  isInvariantError,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import {
  type AtomicFs,
  DEFAULT_FILE_MODE,
  type FileFailure,
  type FileStat,
  nodeAtomicFs,
  quarantine,
  replaceFile,
} from "./atomic.ts";

/**
 * conflict carries the cas lock's holder when the lock was held (as file-lock read it), and none when
 * another process replaced the file since it was read. io carries the platform's code; its cause is
 * the FileFailure (step and path) of a failed write, file-lock's failure for an unusable lock, or the
 * node:fs error of a failed read.
 */
export const DocFailures: Failures<{
  corrupt: { quarantinedTo: string | null };
  too_new: { stored: number; known: number };
  conflict: { holder?: LockHolder };
  io: { code: string };
}> = defineFailures({
  corrupt: z.object({ quarantinedTo: z.string().nullable() }),
  too_new: z.object({ stored: z.number(), known: z.number() }),
  conflict: z.object({ holder: LockHolderSchema.exactOptional() }),
  io: z.object({ code: z.string() }),
});
export type DocFailure = FailureOf<typeof DocFailures>;

export const CROSS_PROCESS = ["cas", "single_process"] as const;
export type CrossProcess = (typeof CROSS_PROCESS)[number];

/** A document as read: its value and the revision of the file it came from. */
export interface DocumentRead<T> {
  value: T;
  revision: string;
}

/** The outcome of a write: value and revision are set iff changed. */
export interface DocumentChange<T> {
  changed: boolean;
  value?: T;
  revision?: string;
}

export interface UpdateOptions {
  /** How often a cas conflict re-reads and re-runs fn before update returns conflict. Default 0. */
  retries: number;
}

export interface JsonDocument<T> {
  /** The current value, or null when the file is missing. */
  read(): Promise<Result<DocumentRead<T> | null, DocFailure>>;
  /** Runs fn on the current value (undefined when missing) and writes its result. */
  update(
    fn: (current: T | undefined) => T | undefined,
    o?: UpdateOptions,
  ): Promise<Result<DocumentChange<T>, DocFailure>>;
  /** update(() => value). */
  replace(value: T): Promise<Result<DocumentChange<T>, DocFailure>>;
}

export interface JsonDocumentOptions<T> {
  path: string;
  schema: z.ZodType<T>;
  /** The version this code writes, a whole number of at least 1. */
  version: number;
  /** upgrade[k] turns the data of a version-k document into version k + 1. */
  upgrade?: Readonly<Record<number, (old: Json) => Json>>;
  /** The file's mode. Default 0o600. Created directories are 0o700. */
  mode?: number;
  fsync?: boolean;
  /** cas checks before each rename that no other process replaced the file since it was read. */
  crossProcess: CrossProcess;
  /** Serializes work on one path in this process. Default: one lane shared by every document. */
  lane?: KeyedLane;
  fs?: AtomicFs;
  /** Names quarantined files. */
  clock: Pick<Clock, "now">;
}

// One lane for every document that brings none, so two documents on one path in one process
// still take turns. Idle keys are dropped, so it holds nothing between writes.
const sharedLane: KeyedLane = createKeyedLane();

const Envelope = z.object({ v: z.number(), data: z.json() });

/** What the staging hook found just before the rename. */
type Staged =
  | { kind: "go"; revision: string }
  | { kind: "conflict" }
  | { kind: "failed"; failure: DocFailure };

/**
 * A revision names one written version of the file. Every atomic replace makes a new inode while
 * the old one is still alive, so two versions never share one.
 */
function revisionFrom(s: FileStat): string {
  return `${String(s.ino)}:${String(s.size)}:${String(s.mtimeMs)}`;
}
function revisionOf(s: FileStat | undefined): string | undefined {
  return s === undefined ? undefined : revisionFrom(s);
}

/** JSON text with object keys sorted, so equal values compare equal whatever their key order. */
function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(v).toSorted()) sorted[k] = Reflect.get(v, k);
    return sorted;
  });
}

function ioDocFailure(code: string, cause: unknown): DocFailure {
  return DocFailures.make("io", `document file io failed (${code})`, { code }, cause);
}

/** A lock that is held by another writer is a conflict; one that cannot be used is io. */
function lockDocFailure(failure: LockFailure): DocFailure {
  switch (failure.kind) {
    case "contended":
      return DocFailures.make(
        "conflict",
        "another writer holds the document's cas lock",
        failure.holder === undefined ? {} : { holder: failure.holder },
        failure,
      );
    case "unusable":
      return ioDocFailure(failure.errno, failure);
    case "aborted":
      throw new InvariantError("jsonDocument: tryAcquire never waits, so it cannot abort");
    default:
      return assertNever(failure, "LockFailure");
  }
}

export function jsonDocument<T>(o: JsonDocumentOptions<T>): JsonDocument<T> {
  invariant(
    Number.isSafeInteger(o.version) && o.version >= 1,
    "jsonDocument: version is a whole number of at least 1",
  );
  const steps = Object.keys(o.upgrade ?? {});
  for (const key of steps) {
    const from = Number(key);
    invariant(
      Number.isSafeInteger(from) && from >= 1 && from < o.version,
      `jsonDocument: upgrade key ${key} is not a version below ${String(o.version)}`,
    );
  }
  // The steps must run unbroken up to version - 1: a key that cannot reach version is a gap. Dropping
  // the oldest steps is fine; a file stored below the first one is a gap met at read.
  for (let v = o.version - steps.length; v < o.version; v++) {
    invariant(
      o.upgrade?.[v] !== undefined,
      `jsonDocument: no upgrade from version ${String(v)}; the steps must run unbroken to ${String(o.version)}`,
    );
  }
  const path = o.path;
  const fs = o.fs ?? nodeAtomicFs;
  const lane = o.lane ?? sharedLane;
  const key = resolve(path);
  const mode = o.mode ?? DEFAULT_FILE_MODE;

  // The cas lock: file-lock's lock directory beside the document, held across the revision check and
  // the rename (or the quarantine), so no other cas writer can replace the file in between. tryAcquire
  // never waits: a writer that finds it held gets conflict at once. Pid liveness, because the lock is
  // held only for a stat and a rename: a holder that died on this host is reclaimed at once, and a live
  // holder is never judged stale by a clock, however slow its disk.
  const lockOptions: LockOptions = {
    path: join(dirname(key), `.${basename(key)}.cas-lock`),
    liveness: { mode: "pid" },
  };

  /** fn's result under the lock, or undefined when the lock is not to be had. Release never throws. */
  async function underLock<R>(fn: () => Promise<R>): Promise<{ value: R } | undefined> {
    const lock = tryAcquire(lockOptions);
    if (!lock.ok) return undefined;
    try {
      return { value: await fn() };
    } finally {
      lock.value.release();
    }
  }

  async function moveAside(revision: string, reason: string, cause: unknown): Promise<DocFailure> {
    // Only the file that was read is moved. With cas the check and the move hold the lock, so a file
    // another cas writer has put in place since stays; a held or unusable lock leaves the file for a
    // later call.
    const moveIfRead = async (): Promise<string | null> => {
      try {
        return revisionOf(await fs.stat(path)) === revision
          ? await quarantine(path, o.clock, fs)
          : null;
      } catch (thrown) {
        if (isInvariantError(thrown)) throw thrown;
        // The file could not be checked: it stays, and quarantinedTo says so.
        return null;
      }
    };
    let quarantinedTo: string | null;
    if (o.crossProcess === "cas") {
      const moved = await underLock(moveIfRead);
      quarantinedTo = moved === undefined ? null : moved.value;
    } else {
      quarantinedTo = await moveIfRead();
    }
    return DocFailures.make("corrupt", `document ${reason}`, { quarantinedTo }, cause);
  }

  async function load(): Promise<Result<DocumentRead<T> | null, DocFailure>> {
    let text: string;
    let revision: string;
    try {
      const handle = await open(path, "r");
      try {
        const s = await handle.stat();
        revision = revisionFrom(s);
        text = await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    } catch (thrown) {
      const code = errorCode(thrown) ?? "unknown";
      if (code === "ENOENT") return ok(null);
      return err(ioDocFailure(code, thrown));
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (thrown) {
      return err(await moveAside(revision, "is not JSON", thrown));
    }
    const envelope = Envelope.safeParse(raw);
    if (!envelope.success || !Number.isSafeInteger(envelope.data.v) || envelope.data.v < 1) {
      return err(await moveAside(revision, "is not a {v, data} envelope", envelope.error));
    }
    const stored = envelope.data.v;
    if (stored > o.version) {
      return err(
        DocFailures.make("too_new", "document was written by a newer version", {
          stored,
          known: o.version,
        }),
      );
    }
    let data: Json = envelope.data.data;
    for (let v = stored; v < o.version; v++) {
      const step = o.upgrade?.[v];
      if (step === undefined) {
        throw new InvariantError(`jsonDocument: no upgrade from version ${String(v)}`);
      }
      try {
        data = step(data);
      } catch (thrown) {
        // A step rejects old data it cannot handle by throwing: that data is corrupt, not a bug.
        if (isInvariantError(thrown)) throw thrown;
        return err(
          await moveAside(revision, `cannot be upgraded from version ${String(v)}`, thrown),
        );
      }
    }
    const parsed = o.schema.safeParse(data);
    if (!parsed.success) {
      return err(await moveAside(revision, "does not match its schema", parsed.error));
    }
    return ok({ value: parsed.data, revision });
  }

  /** The value as it will read back, and the text that stores it. */
  function encode(next: T): { value: T; text: string } {
    const json = JSON.stringify(next);
    const back: unknown = json === undefined ? undefined : JSON.parse(json);
    const parsed = o.schema.safeParse(back);
    if (!parsed.success) {
      throw new InvariantError(
        "jsonDocument: the new value does not read back through the schema",
        {
          cause: parsed.error,
        },
      );
    }
    return { value: parsed.data, text: `${JSON.stringify({ v: o.version, data: back })}\n` };
  }

  async function updateOnce(
    fn: (current: T | undefined) => T | undefined,
  ): Promise<Result<DocumentChange<T>, DocFailure>> {
    const loaded = await load();
    if (!loaded.ok) return loaded;
    const current = loaded.value?.value;
    const next = fn(current);
    if (next === undefined) return ok({ changed: false });
    const encoded = encode(next);
    if (current !== undefined && canonical(current) === canonical(encoded.value)) {
      return ok({ changed: false });
    }
    const expected = loaded.value?.revision;
    const verdict: { staged?: Staged; lock?: LockHandle } = {};
    let written: Result<boolean, FileFailure>;
    try {
      written = await replaceFile(
        path,
        encoded.text,
        { mode, fsync: o.fsync === true },
        fs,
        async (temp) => {
          verdict.staged = await stage(expected, temp, (lock) => {
            verdict.lock = lock;
          });
          return verdict.staged.kind === "go";
        },
      );
    } finally {
      // Held from before the revision check until after the rename.
      verdict.lock?.release();
    }
    if (!written.ok) return err(ioDocFailure(written.error.code, written.error));
    const staged = verdict.staged;
    invariant(staged !== undefined, "jsonDocument: a staged write ran its hook");
    switch (staged.kind) {
      case "go":
        return ok({ changed: true, value: encoded.value, revision: staged.revision });
      case "conflict":
        return err(DocFailures.make("conflict", "another process replaced the document"));
      case "failed":
        return err(staged.failure);
      default:
        return assertNever(staged, "Staged");
    }
  }

  /**
   * Runs with the temp staged: the cas check under the lock, and the revision the file will have.
   * locked is handed the lock once it is held; the caller releases it after the rename.
   */
  async function stage(
    expected: string | undefined,
    temp: string,
    locked: (lock: LockHandle) => void,
  ): Promise<Staged> {
    if (o.crossProcess === "cas") {
      const lock = tryAcquire(lockOptions);
      if (!lock.ok) return { kind: "failed", failure: lockDocFailure(lock.error) };
      locked(lock.value);
    }
    try {
      if (o.crossProcess === "cas" && revisionOf(await fs.stat(path)) !== expected) {
        return { kind: "conflict" };
      }
      // rename keeps the inode, size and mtime, so the temp's stat is the new file's revision.
      const s = await fs.stat(temp);
      // Something outside this package removed the temp: the rename could not land.
      if (s === undefined) return { kind: "failed", failure: ioDocFailure("ENOENT", undefined) };
      return { kind: "go", revision: revisionFrom(s) };
    } catch (thrown) {
      if (isInvariantError(thrown)) throw thrown;
      return { kind: "failed", failure: ioDocFailure(errorCode(thrown) ?? "unknown", thrown) };
    }
  }

  const update: JsonDocument<T>["update"] = (fn, u) =>
    lane.run(key, async () => {
      const retries = u?.retries ?? 0;
      invariant(
        Number.isSafeInteger(retries) && retries >= 0,
        "jsonDocument: retries is a whole number",
      );
      for (let attempt = 0; ; attempt++) {
        const result = await updateOnce(fn);
        if (result.ok || result.error.kind !== "conflict" || attempt >= retries) return result;
      }
    });

  return {
    read: () => lane.run(key, load),
    update,
    replace: (value) => update(() => value),
  };
}
