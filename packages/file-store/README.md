# @keel-kit/file-store

## Purpose

Small-data storage for apps without a database. `writeFileAtomic` replaces a file so that readers see the whole
old file or the whole new one, behind an injectable fs seam that tests use to fail any step. `jsonDocument`
stores a typed JSON document as `{v, data}`: validated by a zod schema, upgraded by stored version, serialized
within the process, compare-and-swapped across processes, and moved aside when corrupt. `./ndjson` keeps
crash-tolerant append-only line files. Every entry is Node only.

## Install

```sh
pnpm add @keel-kit/file-store @keel-kit/base @keel-kit/file-lock @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # only for the contract in @keel-kit/file-store/testing
```

Pin exact versions in applications; inside keel, `@keel-kit/base`, `@keel-kit/file-lock`, `@keel-kit/result`
and `zod` are caret peers. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/file-store` | node | `@keel-kit/base`, `@keel-kit/file-lock`, `@keel-kit/result`, `zod` |
| `@keel-kit/file-store/ndjson` | node | `@keel-kit/base`, `@keel-kit/result`, `zod` |
| `@keel-kit/file-store/testing` | node | `@keel-kit/base`, `@keel-kit/contract-kit` (optional peer) |
| `@keel-kit/file-store/testing/atomic-fs` | node | nothing beyond the root |

## API

```ts
interface FileStat { mtimeMs: number; size: number; ino: number }
interface AtomicFs {
  writeFile(p: string, d: string | Uint8Array, mode: number, fsync: boolean): Promise<void>; // exclusive create
  chmod(p: string, m: number): Promise<void>;
  rename(a: string, b: string): Promise<void>;
  unlink(p: string): Promise<void>;                  // a missing file is no error
  mkdir(d: string, m?: number): Promise<void>;       // parents included; an existing directory is kept as is
  stat(p: string): Promise<FileStat | undefined>;    // undefined when missing
}
const nodeAtomicFs: AtomicFs;
interface AtomicWriteOptions { mode?: number /* 0o600 */; fsync?: boolean /* false */; mkdir?: boolean /* true */;
  dirMode?: number /* 0o700 */; beforeRename?(): void | Promise<void> }
const FileFailures: Failures<{ io: { step: "write" | "chmod" | "rename" | "mkdir"; code: string; path: string } }>;
function writeFileAtomic(path, data, o?: AtomicWriteOptions, fs?: AtomicFs): Promise<Result<void, FileFailure>>;
function writeFileAtomicSync(path, data, o?: AtomicWriteOptions): Result<void, FileFailure>;
function createFileAtomicSync(path, data, o?: Omit<AtomicWriteOptions, "beforeRename">):
  Result<"created" | "exists", FileFailure>;   // create unless present, never overwrites
function quarantine(path: string, clock: Pick<Clock, "now">, fs?: AtomicFs): Promise<string | null>;

const DocFailures: Failures<{ corrupt: { quarantinedTo: string | null }; too_new: { stored: number; known: number };
  conflict: { holder?: LockHolderInfo /* from @keel-kit/file-lock */ }; io: { code: string } }>;
const CROSS_PROCESS: readonly ["cas", "single_process"];
interface JsonDocument<T> {
  read(): Promise<Result<{ value: T; revision: string } | null, DocFailure>>;       // null = missing
  update(fn: (current: T | undefined) => T | undefined, o?: { retries: number /* 0 */ }):
    Promise<Result<{ changed: boolean; value?: T; revision?: string }, DocFailure>>;  // value, revision iff changed
  replace(value: T): Promise<Result<{ changed: boolean; value?: T; revision?: string }, DocFailure>>;
}
function jsonDocument<T>(o: { path: string; schema: z.ZodType<T>; version: number;
  upgrade?: Readonly<Record<number, (old: Json) => Json>>; mode?: number; fsync?: boolean;
  crossProcess: "cas" | "single_process"; lane?: KeyedLane; fs?: AtomicFs; clock: Pick<Clock, "now"> }): JsonDocument<T>;

// @keel-kit/file-store/ndjson
type JsonCompatible<T>;   // T when JSON.stringify writes every T as the JSON it reads back as, else never
function appendLines<T>(path: string, values: readonly T[] & NoInfer<readonly JsonCompatible<T>[]>,
  o: { fsync: boolean; mode?: number }): Promise<Result<{ end: number }, FileFailure>>;
type LineEvent = { kind: "value"; value: Json; offset: number; end: number }
  | { kind: "malformed"; raw: string; offset: number; end: number } | { kind: "torn_tail"; offset: number }
  | { kind: "read_failed"; code: string; offset: number };                        // always the last event
function readLines(path: string, o?: { from?: number }): AsyncIterable<LineEvent>;
function truncateAt(path: string, offset: number): Promise<Result<void, FileFailure>>;
```

### Atomic writes

`writeFileAtomic` creates a temp file beside the target (a rename across file systems is not atomic) with
exclusive create, writes it, fsyncs it when asked, sets its exact mode, runs `beforeRename`, and renames it over
the target; with `fsync` it then fsyncs the directory too, best effort. Any failed step returns `io` with that step,
the platform's error code and the target file's path (for a failed `mkdir` too, not the directory), and leaves
the old file as it was with no temp behind. With `nodeAtomicFs`, a file where a directory of the path should be
fails `mkdir` with `ENOTDIR`, whether it is the target's own directory or one above it.

- **Modes are never widened.** The default mode is `0o600` and created directories are `0o700`, so a secret
  file stays private even when the caller names no mode. The temp is created with the mode (the umask can only
  narrow it) and set to the exact mode before the rename, so an overwrite never shows a wider file for an
  instant. The new file takes the mode given, not the mode of the file it replaces: overwriting a `0o644`
  file without a `mode` leaves it `0o600`, so pass `mode: 0o644` for a file other users read. Existing
  directories keep their mode.
- **createFileAtomicSync** creates a file only when none is there, for a value that must be made once, such as
  a generated key. It stages the temp the same way and hard-links it into place; the link fails when the path
  exists, so of two creators one gets `created` and the other `exists`, and the file is never overwritten. On a
  file system without hard links it falls back to an exclusive create of the file itself, which a concurrent
  reader may see half-written. A failed link is reported as the `rename` step.
- **beforeRename** runs with the temp fully staged. A throw aborts the write, removes the temp, and reaches the
  caller as it was thrown. In `writeFileAtomicSync` a `beforeRename` that returns a promise is a bug and throws
  an `InvariantError`.
- **quarantine** moves an unreadable file to `<path>.corrupt-<ms>`, adding `-1`, `-2` when that name is taken in
  the same millisecond, and returns the new path; `null` when the file could not be moved. Quarantined copies
  are kept for a person to inspect and are never pruned; deleting them is up to the app or the person.
- **A killed writer leaves its temp.** A process that dies between creating the temp and the rename (killed,
  or a crash) cannot remove it: `.<name>.<pid>-<n>-<random>.tmp` stays beside the target with a full or partial
  copy of what was being written. Nothing reads these files, so a temp whose pid no longer runs on this host
  can be deleted. The package never deletes them itself, because in a directory shared between hosts the pid
  in the name may belong to a live writer on another host.

```ts
const saved = await writeFileAtomic(join(stateDir, "token"), token, { mode: 0o600, fsync: true });
if (!saved.ok) log.warn("token not saved", { step: saved.error.step, code: saved.error.code });
```

### Documents

```ts
const Settings = z.object({ theme: z.enum(["light", "dark"]), fontSize: z.number() });
const settings = jsonDocument({
  path: join(configDir, "settings.json"),
  schema: Settings,
  version: 2,
  upgrade: { 1: (old) => ({ ...z.object({ theme: z.string() }).parse(old), fontSize: 14 }) },
  crossProcess: "cas",
  clock: systemClock(),
});

const r = await settings.update((s) => ({ theme: "dark", fontSize: s?.fontSize ?? 14 }), { retries: 3 });
if (!r.ok) switch (r.error.kind) { case "conflict": …; case "too_new": …; case "corrupt": …; case "io": … }
```

- **Reads.** A missing file reads `null`. JSON that does not parse, an envelope that is not `{v, data}` with a
  whole `v` of at least 1, old data that an upgrade step rejects by throwing, and data that fails the schema
  after upgrading are `corrupt`: the file is moved aside with `quarantine` and the next call starts from a
  missing document. Only the file that was read is moved: with `cas` the check and the move hold the same lock
  as cas writers, so a file another cas writer has put in place since stays. When the file could not be moved
  (the lock was held or unusable, or the move failed) `quarantinedTo` is `null` and the next call tries again. A read never
  writes anything else.
- **Versions.** `upgrade[k]` turns data of version k into version k + 1; a document stored at an older version
  runs the chain on every read and is written at `version` by the next change. A step rejects old data it cannot
  handle by throwing (a zod `.parse` does), which makes the document `corrupt`; a step that throws an
  `InvariantError` is a bug and the error reaches the caller. The steps must run unbroken up to `version - 1`;
  `jsonDocument` throws an `InvariantError` when they do not (`version: 3, upgrade: { 1: … }` is missing step 2),
  and when a key is not a version below `version`. The oldest steps may be dropped (`version: 4,
  upgrade: { 2: …, 3: … }`); a file stored below the first step is then a bug met at read, and throws an
  `InvariantError` too. A newer stored version is `too_new`, and the file is never overwritten.
- **Change the schema, bump the version.** A schema change that existing files no longer pass (a new required
  field, a renamed key) without a new `version` and an upgrade step makes every existing file `corrupt`: the
  first read moves it aside and the next write starts from nothing. The data is still in the
  `<path>.corrupt-<ms>` file named by `quarantinedTo`; an app that treats `corrupt` like a missing document
  seems to lose it. Log `corrupt` with its `quarantinedTo`, and to recover, rename that file back after adding
  the version and the upgrade step.
- **Writes.** `update` runs `fn` on the current value (undefined when missing) and writes its result. `fn`
  returning `undefined`, or a value equal to the current one (key order ignored), gives `changed: false` with no
  value or revision and writes nothing. The written value must read back through the schema after a JSON round
  trip, or it is a bug and throws an `InvariantError`. `replace(value)` is `update(() => value)`.
- **Within one process**, work on one path takes turns on a `KeyedLane`. Documents that bring no lane share one,
  so two documents on the same path in one process never interleave.
- **Across processes**, `cas` takes a lock with the temp staged, stats the target, and aborts the rename with
  `conflict` when the file is not the one that was read. The lock is a real `@keel-kit/file-lock` lock beside
  the document: the directory `.<name>.cas-lock` in the document's directory, with its holder record inside,
  and file-lock's short-lived `.<name>.cas-lock.reclaim`, `.stale-<token>` and `.released-<token>` siblings
  while it is reclaimed or released. It is held from before the check until after the rename and leaves
  nothing behind, so the check and the rename are one step for every cas writer: of two writers that read the
  same revision, one lands and the other gets `conflict`. The lock is taken with `tryAcquire`: a writer that
  finds it held gets `conflict` at once and never waits, and a lock path that cannot be used (a file in its
  place, a read-only or full directory) gives `io` with file-lock's errno as the code.
- **Telling conflicts apart.** A `conflict` with a `holder` found the cas lock held: `holder` is file-lock's
  record of the process holding it (`pid`, `host`, `startedAt`), never its token. One without a `holder` found the file replaced
  since it was read. A held lock is released within a stat and a rename, so a holder that is still there after
  a pause is stuck: stopped, or a pid reused after the writer died. `{ retries }` re-reads at once, which suits
  a replaced file; a caller that keeps going after that should wait between rounds (`retry` and
  `backoffDelay` from `@keel-kit/base`) and report the `holder` after a few, instead of looping, because every
  attempt stages a full temp copy of the document before it meets the lock.
- **Liveness is by pid.** The lock is held only for a stat and a rename, so a holder that is gone is the only
  reason to take it over. A holder on this host whose process died is reclaimed at once (one whose pid a new
  process has reused holds until that process ends), and a live holder is never judged stale by a clock,
  however slow its disk, so two writers can never both pass the check. A holder on another host (a shared
  network directory) holds until it releases; a lock left behind by a writer that died there has to be
  removed by hand.
- The revision is the file's inode, size and mtime; every atomic replace makes a new inode while the old one
  still exists, so two written versions never share one. `{ retries: n }` re-reads and re-runs `fn` up to n
  times after a conflict. `single_process` takes no lock and skips the check; writers that do not use
  `jsonDocument` with `cas` are not ordered by either.
- **io** carries only the platform's code. Its `cause` holds the rest: the `FileFailure` (with `step` and
  `path`) of a failed write, file-lock's failure for a lock that cannot be used, or the node:fs error of a
  failed read.

### Line files

- `appendLines` writes one JSON line per value in a single write and returns the file's size afterwards. When
  the file ends in a torn line, the append starts on a new line, so the fragment never swallows the first new
  value; it then reads as `malformed`. The mode applies to a file the append creates.
- `values` take any type that JSON holds as it is, interfaces and optional fields included (an `undefined`
  field is left out of the line). `JsonCompatible<T>` is that check: a function, symbol, bigint, `Date`, `Map`,
  an `undefined` array element or an `undefined` value is a type error. The rule is that a value reads back as
  the value written, so any object with a method is refused, `toJSON` included: what `toJSON` returns is
  another shape than the instance. Pass the result of `toJSON()` (or a plain object) instead. A class instance
  with data fields only passes; it reads back as a plain object with those fields. `unknown` is refused,
  because it may hold anything: narrow it, or parse it with `z.json()` into `Json`. `any` switches the check
  off, as it does every type check.
- What the type cannot see is checked when `appendLines` is called: a value with `NaN`, `Infinity` or
  `-Infinity` anywhere in it (JSON writes them as `null`), a cycle or a bigint (`JSON.stringify` throws) is a
  bug. The returned promise rejects with an `InvariantError` naming the value's index and the path to the
  number (`value 1 has NaN or an infinity at .a[1]`), and nothing is written. Values inside an object with
  `toJSON` are not walked; the type refuses those objects. The walk adds about a quarter to `JSON.stringify`'s
  own time (measured), small beside the write.
- A failed append (`ENOSPC` on a full disk, a failed fsync) cuts the file back to its size before the append,
  so it adds nothing and a retry does not follow a fragment. The cut is best effort: if it fails too, the
  fragment reads as `torn_tail` or `malformed`, and the next append starts on a new line after it.
- Every failure of `appendLines` and `truncateAt` is `io` with step `"write"`, whatever call failed; the code
  tells them apart (`ENOENT` from `truncateAt` is a missing file).
- `readLines` streams events from byte offset `from`: each complete line is a `value` or `malformed` (not
  UTF-8, not JSON), both with the offset after its newline as `end`, so a reader that resumes from the last
  `end` it saw skips malformed lines too; a last line without its newline is `torn_tail`.
  A missing file has no lines. Any other read error ends the iteration with one `read_failed` event carrying
  the platform's error code and the offset before which every line was reported, so a later `readLines` with
  that offset as `from` resumes there. The iteration never rejects.
- `truncateAt` cuts the file to `offset` and fsyncs it. It never extends a file. An `offset` that is not a
  whole number of at least 0 is a bug.
- A bug found in the arguments of an async call (`appendLines`, `truncateAt`, the document's `update`)
  reaches the caller as a rejected promise with an `InvariantError`, never as a synchronous throw, so
  `.catch()` and `await` both see it; for `readLines` it is the first step of the iteration that rejects.
  `jsonDocument` itself is synchronous and throws.

```ts
for await (const e of readLines(logPath)) {
  if (e.kind === "torn_tail") await truncateAt(logPath, e.offset);
}
```

Appends and cuts on one path take turns within the process; several writer processes need a file lock.

## Seams

`AtomicFs`, listed in `keel.seams` as `atomic-fs`. It carries every step of the document write itself; the
cas lock is not part of it, because it is file-lock's real lock on node:fs beside the document (see
Documents). The clock and the lane come from `@keel-kit/base`.

```ts
// @keel-kit/file-store/testing
interface AtomicFsSubject { fs: AtomicFs; dir: string /* empty, per case */;
  inspect(path): Promise<{ data: string; mode: number } | undefined>; list(): Promise<readonly string[]> }
const atomicFsContract: Contract<AtomicFsSubject>;
function describeAtomicFsConformance(make: () => AtomicFsSubject | Promise<AtomicFsSubject>, api: TestApi, o?: RunOptions): void;

// @keel-kit/file-store/testing/atomic-fs
const FAULT_STEPS: readonly ["write", "chmod", "rename"];
function faultyFs(o: { failAt: "write" | "chmod" | "rename"; base?: AtomicFs }): AtomicFs;
```

`faultyFs` fails its step on every call with an `EIO` error shaped like node:fs's (`code`, `errno`, `syscall`,
`path`) and passes everything else to `base` (default `nodeAtomicFs`). A failing write is a torn one: it creates
the file with half the data before it throws. Pass it as the `fs` of `writeFileAtomic`, `quarantine` or
`jsonDocument` to see what a crash at that step leaves.

The contract checks each seam method (exclusive create, exact chmod, rename with a new inode, unlink of a
missing file, recursive mkdir, stat of a missing file), and then, through `writeFileAtomic` with `faultyFs`
composed over the subject, that a failed write, chmod or rename each leaves the old file, its mode and no temp
behind, that the temp never grants more than the requested mode, and that a throwing `beforeRename` aborts
cleanly. A subject for real disk passes `nodeAtomicFs`, a fresh temp directory and node:fs reads.

## Testing

- `test/atomic-fs.contract.test.ts` runs the contract on `nodeAtomicFs`.
- `test/atomic.test.ts`: the sync writer's steps and modes, directory modes, `ENOTDIR` for a file in the way,
  and quarantine names.
- `test/document.test.ts`: an equal update writes nothing, the upgrade chain, a chain with a gap refused when
  the document is built, an upgrade step that rejects old data, `too_new` never overwrites, corrupt JSON is quarantined once, schema failures, a temp removed from
  outside, in-process serialization, and with two lanes standing in for two processes: a stale read, two
  writers held at the rename, a held lock that leaves a corrupt file for a later call, a lock held by a live
  writer (conflict naming the holder) and one left by a dead writer (reclaimed), a lock path that cannot be used (`io`), and
  `single_process` taking no lock.
- `test/cas.test.ts` races two real processes (`test/fixtures/cas-child.ts`, started with
  `--conditions=keel-source`) on one document: both read the same revision while the first holds its rename;
  the second gets `conflict`, the first lands, and the second's retry lands on top. The children wait on stdin
  lines, so the order is fixed without sleeps.
- `test/ndjson.test.ts`: offsets, torn tails and malformed lines, lines longer than a read chunk, a failed append
  cut back, the value types `appendLines` takes and refuses (a `toJSON` class and `unknown` included), NaN and
  the infinities refused with nothing written, bad arguments rejected through the promise rather than thrown,
  a missing file, a path that cannot be read ending in `read_failed`, and append then `truncateAt` recovery.

## Lessons

- An atomic write prevents torn files, not lost updates. Two read-modify-write callers still overwrite each
  other; a lane serializes them in one process, and a compare-and-swap at the rename orders processes.
- A compare-and-swap made of a stat and a rename is two steps: two writers can both pass the check. Hold a
  cross-process lock across both, and have a writer that finds it held report a conflict rather than wait.
- A lock held for a few file operations is judged by whether its holder lives, not by its age: an age bound
  either makes the next writer wait out a dead one or lets it take over from a live one on a slow disk.
- An upgrade function can only reject old data by throwing; treat that throw as corrupt data, not a crash, or
  one bad old file makes the document unreadable for good.
- The temp file lives in the target's directory, or the rename crosses file systems and is no longer atomic.
- Set the mode on the temp before the rename. A mode given at create is narrowed by the umask and ignored for an
  existing file, so an overwrite can briefly publish a file wider than the one it replaces.
- Default to private modes. A helper that defaults to world-readable leaks the first secret written by a caller
  who forgot the mode.
- A failed write removes its temp; a temp that cannot be removed is litter, not a second failure.
- Durability needs the file's fsync before the rename and the directory's after it.
- A stored version on every document turns a schema change into an upgrade chain instead of a parse failure,
  and a document from a newer release must never be overwritten by an older one.
- Move a corrupt file aside instead of deleting or overwriting it, and only the file that was read, checked
  under the same lock as writers: the bytes stay for a person, and the app starts clean.
- Rewriting a whole file on every append grows with the file; an append-only line file grows with the append,
  and a crash leaves at most one torn last line, which the reader reports and the caller cuts off.
- Start an append on a new line when the file ends in a torn one, or the first new value is lost with it.
- JSON writes NaN and the infinities as `null` without a word, so a line file silently changes a number.
  Refuse them before the write; the type cannot, since they are numbers.
- A function that returns a promise must not throw before it: a caller's `.catch()` never sees that throw.
  Make it `async`, so a bad argument rejects.
- A failed append can leave part of its text behind (a full disk takes the first bytes); cut the file back to
  its size before the append, or the caller's retry lands after a fragment.
- A reader that rejects on a read error makes every caller wrap its loop; a last event that carries the code
  and the offset keeps the failure in the stream, where the caller already looks.
