import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  truncateSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { errorCode } from "@keel-kit/base";
import {
  type Entry,
  type Head,
  indexEntry,
  indexedLogStore,
  isEpoch,
  type LogStore,
  type PrunedKey,
  type ScopeState,
  type StoreConfig,
  type TypedBody,
  type WriteOptions,
} from "@keel-kit/event-log";
import {
  type LockHandle,
  type LockHolderInfo,
  LockHolderInfoSchema,
  type LockOptions,
  tryAcquire,
} from "@keel-kit/file-lock";
import { writeFileAtomicSync } from "@keel-kit/file-store";
import type { Logger } from "@keel-kit/log";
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

export interface FileLogOptions<B extends TypedBody> extends StoreConfig<B> {
  dir: string;
  fsync: boolean;
  compact: { supersededRatio: number; minBytes: number };
  writerLock: Omit<LockOptions, "path"> | "in_process_only";
  logger?: Logger;
}
export const FileLogFailures: Failures<{
  locked: { holder?: LockHolderInfo };
  unusable: { path: string; code: string };
}> = defineFailures({
  locked: z.object({ holder: LockHolderInfoSchema.exactOptional() }),
  unusable: z.object({ path: z.string(), code: z.string() }),
});
export type FileLogFailure = FailureOf<typeof FileLogFailures>;
interface Frame<B> {
  head: Head;
  entries: readonly Entry<B>[];
  producer?: WriteOptions["producer"];
  snapshot?: { pruned: [string, PrunedKey][]; producers: [string, number][] };
}
const hash = (scope: string) => createHash("sha256").update(scope).digest("hex");
const writers = new Set<string>();
const locked = (holder?: LockHolderInfo) =>
  err(FileLogFailures.make("locked", "writer already active", holder ? { holder } : {}));
const unusable = (path: string, code: string) =>
  err(FileLogFailures.make("unusable", "journal unavailable", { path, code }));

// One newline commits one entire batch, including the producer watermark. The head is a cache.
function recover<B extends TypedBody>(path: string) {
  const bytes = readFileSync(path);
  const end = bytes.lastIndexOf(10) + 1;
  invariant(end > 0, "missing journal snapshot");
  const rows = new Map<number, Entry<B>>(),
    byKey = new Map<string, number>();
  let state: ScopeState<B> | undefined,
    count = 0;
  for (const line of bytes
    .subarray(0, end - 1)
    .toString()
    .split("\n")) {
    const { snapshot, head, entries, producer }: Frame<B> = JSON.parse(line);
    invariant(
      typeof head.epoch === "string" &&
        isEpoch(head.epoch) &&
        Number.isSafeInteger(head.seq) &&
        head.seq >= 0 &&
        Number.isSafeInteger(head.floor) &&
        head.floor >= 0 &&
        head.floor <= head.seq &&
        typeof head.gone === "boolean" &&
        Array.isArray(entries),
      "invalid journal head",
    );
    if (snapshot) {
      invariant(!state, "unexpected snapshot");
      state = {
        ...head,
        rows,
        byKey,
        pruned: new Map(snapshot.pruned),
        producers: new Map(snapshot.producers),
      };
    } else {
      invariant(
        state &&
          state.epoch === head.epoch &&
          !state.gone &&
          state.seq + entries.length === head.seq &&
          head.floor === state.floor &&
          !head.gone,
        "journal discontinuity",
      );
      state.seq = head.seq;
    }
    if (producer) state.producers.set(producer.id, producer.batch);
    let previous = snapshot ? 0 : head.seq - entries.length;
    for (const e of entries) {
      invariant(
        Number.isSafeInteger(e.seq) &&
          e.seq > previous &&
          e.seq <= head.seq &&
          typeof e.body.type === "string",
        "invalid journal entry",
      );
      previous = e.seq;
      indexEntry(state, e);
      count++;
    }
    invariant(rows.size === head.size, "journal size mismatch");
  }
  invariant(state, "empty journal");
  if (end < bytes.length) truncateSync(path, end);
  return { state, count, bytes: end };
}

export async function fileLogStore<B extends TypedBody>(
  o: FileLogOptions<B>,
): Promise<Result<LogStore<B> & { close(): Promise<void> }, FileLogFailure>> {
  const { minBytes, supersededRatio } = o.compact;
  invariant(
    minBytes >= 0 && supersededRatio >= 0 && supersededRatio <= 1,
    "invalid compaction policy",
  );
  let lock: LockHandle | undefined,
    closed = false,
    failed = false,
    dir = resolve(o.dir);
  const close = async () => {
    if (!closed) {
      closed = true;
      lock?.release();
      writers.delete(dir);
    }
  };
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    dir = realpathSync(dir);
    if (writers.has(dir)) return locked();
    writers.add(dir);
    if (o.writerLock !== "in_process_only") {
      const got = tryAcquire({ ...o.writerLock, path: join(dir, "writer.lock") });
      if (!got.ok) {
        await close();
        return got.error.kind === "unusable"
          ? unusable(dir, got.error.errno)
          : locked(got.error.kind === "contended" ? got.error.holder : undefined);
      }
      lock = got.value;
    }
    const check = () =>
      invariant(!closed && !failed && !lock?.lost, "journal closed or requires recovery");
    const scopes = new Map<string, ReturnType<typeof recover<B>>>();
    function atomic(path: string, value: unknown) {
      const result = writeFileAtomicSync(path, JSON.stringify(value) + "\n", { fsync: o.fsync });
      if (!result.ok) throw result.error;
    }
    function persist(
      key: string,
      s: ScopeState<B>,
      delta?: Pick<Frame<B>, "entries" | "producer">,
    ) {
      try {
        check();
        const folder = join(dir, key),
          file = join(folder, "log.ndjson");
        const head: Head = {
          epoch: s.epoch,
          seq: s.seq,
          floor: s.floor,
          gone: s.gone,
          size: s.rows.size,
        };
        const meta = scopes.get(key);
        if (delta && meta) {
          const line = JSON.stringify({ head, ...delta }) + "\n";
          appendFileSync(file, line, { flush: o.fsync });
          meta.count += delta.entries.length;
          meta.bytes += Buffer.byteLength(line);
        }
        if (
          !delta ||
          !meta ||
          (meta.bytes >= minBytes &&
            meta.count > s.rows.size &&
            (meta.count - s.rows.size) / meta.count >= supersededRatio)
        ) {
          const snapshot: Frame<B> = {
            head,
            entries: [...s.rows.values()],
            snapshot: { pruned: [...s.pruned], producers: [...s.producers] },
          };
          atomic(file, snapshot);
          scopes.set(key, {
            state: s,
            count: s.rows.size,
            bytes: Buffer.byteLength(JSON.stringify(snapshot)) + 1,
          });
        }
        atomic(join(folder, "head.json"), head);
      } catch (error) {
        failed = true;
        o.logger?.warn("journal.write_failed");
        throw error;
      }
    }
    for (const key of readdirSync(dir)) {
      if (!/^[a-f0-9]{64}$/.test(key)) continue;
      const file = join(dir, key, "log.ndjson");
      if (!existsSync(file) && !existsSync(join(dir, key, "head.json"))) continue;
      const meta = recover<B>(file);
      scopes.set(key, meta);
      persist(key, meta.state);
    }

    const store = indexedLogStore(o, {
      check,
      load(scope, s) {
        const key = hash(scope),
          meta = scopes.get(key);
        if (meta) return meta.state;
        persist(key, s);
        return s;
      },
      commit(scope, s, append) {
        persist(hash(scope), s, append);
      },
    });
    return ok({ ...store, close });
  } catch (error) {
    await close();
    return unusable(dir, errorCode(error) ?? "invalid_journal");
  }
}
