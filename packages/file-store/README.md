# @keel-kit/file-store

## Purpose

Small-data storage for apps without a database. `writeFileAtomic` replaces a file so that readers see the whole
old file or the whole new one, behind an injectable fs seam that tests use to fail any step. `jsonDocument`
stores a typed JSON document as `{v, data}`: validated by a zod schema, upgraded by stored version, serialized
within the process, compare-and-swapped across processes, and moved aside when corrupt. `./ndjson` keeps
crash-tolerant append-only line files. Every entry is Node only.

## Install

```sh
pnpm add @keel-kit/file-store @keel-kit/base @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # only for the contract in @keel-kit/file-store/testing
```

Pin exact versions in applications; inside keel, `@keel-kit/base`, `@keel-kit/result` and `zod` are caret
peers. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/file-store` | node | `@keel-kit/base`, `@keel-kit/result`, `zod` |
| `@keel-kit/file-store/ndjson` | node | `@keel-kit/base`, `@keel-kit/result`, `zod` |
| `@keel-kit/file-store/testing` | node | `@keel-kit/contract-kit` (optional peer) |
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
function quarantine(path: string, clock: Pick<Clock, "now">, fs?: AtomicFs): Promise<string | null>;

const DocFailures: Failures<{ corrupt: { quarantinedTo: string | null }; too_new: { stored: number; known: number };
  conflict: {}; io: { code: string } }>;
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
function appendLines(path: string, values: readonly Json[], o: { fsync: boolean; mode?: number }):
  Promise<Result<{ end: number }, FileFailure>>;
type LineEvent = { kind: "value"; value: Json; offset: number; end: number }
  | { kind: "malformed"; raw: string; offset: number } | { kind: "torn_tail"; offset: number };
function readLines(path: string, o?: { from?: number }): AsyncIterable<LineEvent>;
function truncateAt(path: string, offset: number): Promise<Result<void, FileFailure>>;
```

### Atomic writes

`writeFileAtomic` creates a temp file beside the target (a rename across file systems is not atomic) with
exclusive create, writes it, fsyncs it when asked, sets its exact mode, runs `beforeRename`, and renames it over
the target; with `fsync` it then fsyncs the directory too, best effort. Any failed step returns `io` with that step,
the platform's error code and the target file's path (for a failed `mkdir` too, not the directory), and leaves
the old file as it was with no temp behind.

- **Modes are never widened.** The default mode is `0o600` and created directories are `0o700`, so a secret
  file stays private even when the caller names no mode. The temp is created with the mode (the umask can only
  narrow it) and set to the exact mode before the rename, so an overwrite never shows a wider file for an
  instant. Existing directories keep their mode.
- **beforeRename** runs with the temp fully staged. A throw aborts the write, removes the temp, and reaches the
  caller as it was thrown. In `writeFileAtomicSync` a `beforeRename` that returns a promise is a bug and throws
  an `InvariantError`.
- **quarantine** moves an unreadable file to `<path>.corrupt-<ms>`, adding `-1`, `-2` when that name is taken in
  the same millisecond, and returns the new path; `null` when the file could not be moved.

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
  missing document. Only the file that was read is moved: with `cas` the check and the move hold the same gate
  as cas writers, so a file another cas writer has put in place since stays. When the file could not be moved
  (the gate was held, or the move failed) `quarantinedTo` is `null` and the next call tries again. A read never
  writes anything else.
- **Versions.** `upgrade[k]` turns data of version k into version k + 1; a document stored at an older version
  runs the chain on every read and is written at `version` by the next change. A step rejects old data it cannot
  handle by throwing (a zod `.parse` does), which makes the document `corrupt`; a step that throws an
  `InvariantError` is a bug and the error reaches the caller. A gap in the chain is a bug and throws an
  `InvariantError`, and so does an upgrade key that is not a version below `version`. A newer stored
  version is `too_new`, and the file is never overwritten.
- **Writes.** `update` runs `fn` on the current value (undefined when missing) and writes its result. `fn`
  returning `undefined`, or a value equal to the current one (key order ignored), gives `changed: false` with no
  value or revision and writes nothing. The written value must read back through the schema after a JSON round
  trip, or it is a bug and throws an `InvariantError`. `replace(value)` is `update(() => value)`.
- **Within one process**, work on one path takes turns on a `KeyedLane`. Documents that bring no lane share one,
  so two documents on the same path in one process never interleave.
- **Across processes**, `cas` takes a gate with the temp staged, stats the target, and aborts the rename with
  `conflict` when the file is not the one that was read. The gate is `.<name>.cas-gate` beside the document,
  created exclusively and removed after the rename, so the check and the rename are one step for every cas
  writer: of two writers that read the same revision, one lands and the other gets `conflict`. A writer that
  finds the gate held gets `conflict` at once and never waits. A gate older than 10 seconds by `clock` was left
  by a process that died holding it and is reclaimed; two writers reclaiming the same dead gate at the same
  instant is the one case it does not order. The revision is the file's inode, size and mtime; every atomic
  replace makes a new inode while the old one still exists, so two written versions never share one.
  `{ retries: n }` re-reads and re-runs `fn` up to n times after a conflict. `single_process` skips the gate and
  the check; writers that do not use `jsonDocument` with `cas` are not ordered by either.

### Line files

- `appendLines` writes one JSON line per value in a single write and returns the file's size afterwards. When
  the file ends in a torn line, the append starts on a new line, so the fragment never swallows the first new
  value; it then reads as `malformed`. The mode applies to a file the append creates.
- `readLines` streams events from byte offset `from`: each complete line is a `value` (with the offset after
  its newline as `end`) or `malformed` (not UTF-8, not JSON); a last line without its newline is `torn_tail`.
  A missing file has no lines. Any other read error rejects the iteration with the platform's error.
- `truncateAt` cuts the file to `offset` and fsyncs it. It never extends a file.

```ts
for await (const e of readLines(logPath)) {
  if (e.kind === "torn_tail") await truncateAt(logPath, e.offset);
}
```

Appends and cuts on one path take turns within the process; several writer processes need a file lock.

## Seams

`AtomicFs`, listed in `keel.seams` as `atomic-fs`. The clock and the lane come from `@keel-kit/base`.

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
- `test/atomic.test.ts`: the sync writer's steps and modes, directory modes, and quarantine names.
- `test/document.test.ts`: an equal update writes nothing, the upgrade chain, an upgrade step that rejects old
  data, `too_new` never overwrites, corrupt JSON is quarantined once, schema failures, a temp removed from
  outside, in-process serialization, and with two lanes standing in for two processes: a stale read, two
  writers held at the rename, a held gate, and a stale gate.
- `test/cas.test.ts` races two real processes (`test/fixtures/cas-child.ts`, started with
  `--conditions=keel-source`) on one document: both read the same revision while the first holds its rename;
  the second gets `conflict`, the first lands, and the second's retry lands on top. The children wait on stdin
  lines, so the order is fixed without sleeps.
- `test/ndjson.test.ts`: offsets, torn tails and malformed lines, lines longer than a read chunk, and append then
  `truncateAt` recovery.

## Lessons

- An atomic write prevents torn files, not lost updates. Two read-modify-write callers still overwrite each
  other; a lane serializes them in one process, and a compare-and-swap at the rename orders processes.
- A compare-and-swap made of a stat and a rename is two steps: two writers can both pass the check. Hold an
  exclusive gate across both, and have a writer that finds it held report a conflict rather than wait.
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
  under the same gate as writers: the bytes stay for a person, and the app starts clean.
- Rewriting a whole file on every append grows with the file; an append-only line file grows with the append,
  and a crash leaves at most one torn last line, which the reader reports and the caller cuts off.
- Start an append on a new line when the file ends in a torn one, or the first new value is lost with it.
