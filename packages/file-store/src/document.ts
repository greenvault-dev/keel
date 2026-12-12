// JSON documents stored as {v, data}: validated by a zod schema, upgraded by stored version,
// serialized in-process on a KeyedLane and compare-and-swapped across processes.
import { open } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { type Clock, createKeyedLane, type Json, type KeyedLane } from "@keel-kit/base";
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
  errorCode,
  type FileFailure,
  type FileStat,
  nodeAtomicFs,
  quarantine,
  replaceFile,
} from "./atomic.ts";

export const DocFailures: Failures<{
  corrupt: { quarantinedTo: string | null };
  too_new: { stored: number; known: number };
  conflict: {};
  io: { code: string };
}> = defineFailures({
  corrupt: z.object({ quarantinedTo: z.string().nullable() }),
  too_new: z.object({ stored: z.number(), known: z.number() }),
  conflict: z.object({}),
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
  /** Names quarantined files and tells when an abandoned cas gate has gone stale. */
  clock: Pick<Clock, "now">;
}

/**
 * A cas gate older than this was left by a process that died while holding it. A live holder keeps
 * it only for a stat and a rename.
 */
const CAS_GATE_STALE_MS = 10_000;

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

export function jsonDocument<T>(o: JsonDocumentOptions<T>): JsonDocument<T> {
  invariant(
    Number.isSafeInteger(o.version) && o.version >= 1,
    "jsonDocument: version is a whole number of at least 1",
  );
  for (const key of Object.keys(o.upgrade ?? {})) {
    const from = Number(key);
    invariant(
      Number.isSafeInteger(from) && from >= 1 && from < o.version,
      `jsonDocument: upgrade key ${key} is not a version below ${String(o.version)}`,
    );
  }
  const path = o.path;
  const fs = o.fs ?? nodeAtomicFs;
  const lane = o.lane ?? sharedLane;
  const key = resolve(path);
  const mode = o.mode ?? DEFAULT_FILE_MODE;

  // The cas gate: a file created exclusively beside the document and held across the revision check
  // and the rename (or the quarantine), so no other cas writer can replace the file in between. A
  // writer that finds it held gets conflict and never waits.
  // Narrow local workaround: file-lock owns keel's cross-process lock, but file-store may not depend
  // on it, and this gate has to go through the AtomicFs seam.
  const gatePath = join(dirname(path), `.${basename(path)}.cas-gate`);

  async function createGate(): Promise<boolean> {
    try {
      await fs.writeFile(gatePath, "", DEFAULT_FILE_MODE, false);
      return true;
    } catch (thrown) {
      if (errorCode(thrown) === "EEXIST") return false;
      throw thrown;
    }
  }

  /** True when this call now holds the gate, false when another writer does; throws on file trouble. */
  async function takeGate(): Promise<boolean> {
    if (await createGate()) return true;
    const held = await fs.stat(gatePath);
    // A gate that is not stale belongs to a live writer; one that vanished meanwhile is free.
    if (held !== undefined && o.clock.now() - held.mtimeMs <= CAS_GATE_STALE_MS) return false;
    if (held !== undefined) await fs.unlink(gatePath);
    return createGate();
  }

  async function dropGate(): Promise<void> {
    // A gate that cannot be removed goes stale and is reclaimed; the write itself has landed.
    await fs.unlink(gatePath).catch(() => undefined);
  }

  async function moveAside(revision: string, reason: string, cause: unknown): Promise<DocFailure> {
    let quarantinedTo: string | null = null;
    const gated = o.crossProcess === "cas";
    try {
      // Only the file that was read is moved. With cas the check and the move hold the gate, so a
      // file another cas writer has put in place since stays; a held gate leaves the file for a
      // later call.
      if (!gated || (await takeGate())) {
        try {
          if (revisionOf(await fs.stat(path)) === revision) {
            quarantinedTo = await quarantine(path, o.clock, fs);
          }
        } finally {
          if (gated) await dropGate();
        }
      }
    } catch (thrown) {
      if (isInvariantError(thrown)) throw thrown;
      // The file could not be checked or moved: it stays, and quarantinedTo says so.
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
      const code = errorCode(thrown);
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
    const verdict: { staged?: Staged; gated?: boolean } = {};
    let written: Result<boolean, FileFailure>;
    try {
      written = await replaceFile(
        path,
        encoded.text,
        { mode, fsync: o.fsync === true },
        fs,
        async (temp) => {
          verdict.staged = await stage(expected, temp, () => {
            verdict.gated = true;
          });
          return verdict.staged.kind === "go";
        },
      );
    } finally {
      // Held from before the revision check until after the rename.
      if (verdict.gated === true) await dropGate();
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
   * Runs with the temp staged: the cas check under the gate, and the revision the file will have.
   * gated is called once the gate is held; the caller drops it after the rename.
   */
  async function stage(
    expected: string | undefined,
    temp: string,
    gated: () => void,
  ): Promise<Staged> {
    try {
      if (o.crossProcess === "cas") {
        if (!(await takeGate())) return { kind: "conflict" };
        gated();
        if (revisionOf(await fs.stat(path)) !== expected) return { kind: "conflict" };
      }
      // rename keeps the inode, size and mtime, so the temp's stat is the new file's revision.
      const s = await fs.stat(temp);
      // Something outside this package removed the temp: the rename could not land.
      if (s === undefined) return { kind: "failed", failure: ioDocFailure("ENOENT", undefined) };
      return { kind: "go", revision: revisionFrom(s) };
    } catch (thrown) {
      if (isInvariantError(thrown)) throw thrown;
      return { kind: "failed", failure: ioDocFailure(errorCode(thrown), thrown) };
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
