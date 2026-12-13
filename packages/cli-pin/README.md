# @keel-kit/cli-pin

## Purpose

Installs, verifies, resolves and prunes exactly one pinned agent CLI version per backend pin file. The tarball's integrity is checked before a byte is extracted, every installed file is hashed, installs stage and swap under a file lock so concurrent installers converge, and nothing falls back to another version or to `PATH`. The `keel-pin` bin does the same in an image build or a pin bump.

## Install

```sh
pnpm add @keel-kit/cli-pin
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log`, `@keel-kit/file-store`, `@keel-kit/file-lock`,
`@keel-kit/http-guard` (its loopback check; it brings its own peer `@keel-kit/env`) and `zod`.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/cli-pin` | node | `PLATFORMS`, `Platform`, `currentPlatform`, `Pin`, `PlatformPin`, `PinUpstream`, `PinRef` and `PinSchema`, `PinFailures`, `readPin`, `CacheOptions`, `LockOptions`, `InstallOptions`, `resolvePinned`, `ensurePinned`, `installPinned`, `Installed`, `verifyArtifacts`, `PruneEntry`, `PRUNE_ENTRY_KINDS`, `PinKey`, `planPrune`, `PruneOptions`, `prunePins`, `HashReleaseOptions`, `PlatformTarget`, `hashRelease`, `defaultCacheRoot`, `defaultLockRoot`, `DEFAULT_STALL_MS`, `DEFAULT_MAX_TARBALL_BYTES` |
| bin `keel-pin` | node | `keel-pin ensure\|verify\|path\|prune\|hash --from <backend> [options]`; the options are under **Bin** |

A backend package ships `pin.json` beside its `package.json` and exports `pin: PinRef` and an `ensureEngine`:

```ts
import { ensurePinned, type CacheOptions, type PinRef } from "@keel-kit/cli-pin";

export const pin: PinRef = { pinFile: new URL("../pin.json", import.meta.url) };
export const ensureEngine = (o: CacheOptions) => ensurePinned(pin, o);

const engine = await ensureEngine({ logger });
if (!engine.ok) return engine; // a failed install, mismatch, unsupported_platform or contended
spawn(engine.value.bin, args);
```

**The pin.** `tool` (one lower-case path segment), `version` (exactly `x.y.z`), `registry`, an optional `upstream` (`tag`, `commit`), `platforms` (a record per pinned platform: an exact npm `spec`, the `entry` binary, the tarball's `tarballIntegrity` as npm's sha512 SRI, its optional `tarballSize` in bytes, and `files`, every regular file of the package with its first path segment removed, to its sha256), `unverifiedPlatforms` (published upstream, not pinned; no record), and `artifacts` (files the backend ships beside the pin, such as a vendored schema, to their sha256). The npm naming is data: a spec's version is the pin's, or the pin's with a `-<suffix>` (one package per platform, or one package name with platform versions). Paths cannot be empty or contain a `.` or `..` segment, a leading or trailing `/`, an empty segment, a backslash, a NUL or a drive prefix (`C:`), so nothing in a pin can point outside the cache or the backend package. The registry is https, or plain http only on a loopback host (a local mirror: `localhost`, 127.0.0.0/8 or `::1`, as http-guard's `isLoopbackHost` reads it, `*.localhost` names refused); the same holds for the tarball URL a version document names. A malformed pin file is a packaging bug: `readPin` throws an `InvariantError`.

**The cache.** `<cacheRoot>/<tool>/<version>/<platform>/` holds the package's files. The default root is `<cache>/cli-pin` from base's `./paths`; an image build passes its own (`--cache /opt/agent-cli`). The root is normalised, so `/opt/agent-cli/` lays out like `/opt/agent-cli`. The cache may be shared by every app of a machine. Every folder an install creates is set to `0755` and every file to `0755` or `0644`, whatever the umask, so a tree installed by one user runs for another.

**Resolve.** `resolvePinned(ref, o)` is synchronous, never reaches the network and hashes every file of the install on every call: `missing`, the first `mismatch` (a changed, absent or extra file, a link, a non-executable entry), or `unsupported_platform`. Measured on an M1 Pro with a warm page cache: Codex 0.177.4 (43 files, 378 MB) about 185 ms and Claude Code 2.1.346 (4 files, 319 MB) about 150 ms on macOS; Codex on linux-arm64 (45 files, 411 MB) about 210 ms in a container.

**Install.** `installPinned(ref, o)` takes the install lock, returns a matching install as it is (also one a concurrent installer just finished), reads the version document, refuses a registry whose `dist.integrity` states sha512 hashes none of which is the pin's (an SRI list such as `sha512-… sha1-…` is read entry by entry; one without sha512 states nothing checkable), streams the tarball to the stage while hashing it, refuses it once it grows past `tarballSize` (or `DEFAULT_MAX_TARBALL_BYTES`, 1 GiB, an estimate, when the pin records no size), and compares the SRI before anything is extracted. `signal` ends the install at any point, and a request or body read that delivers nothing for `stallMs` (`DEFAULT_STALL_MS`, 60 s, an estimate) ends it too: both are `install_failed`, and the lock is released. It then extracts with base's `./tar`, hashing each file as it is written, refuses any file the pin does not list, and renames the verified folder into place. A failure removes the stage and any folder it created, so the cache is as it was. A mismatched install is never overwritten unless `force`, which moves it aside with file-store's `quarantine` (`<platform>.corrupt-<ms>`). `ensurePinned` installs only when the install is `missing`.

**Hostile tarballs** fail with `install_failed` and write nothing outside the stage: links, devices, fifos, sparse members, absolute or `..` paths, backslashes, a member outside the package folder, the same path twice, and a file where a folder is.

**Locks.** Locks are state: `<state>/cli-pin/locks/<keySegment(real cacheRoot)>/<tool>@<version>@<platform>` by default (`lock.root` overrides it). The cache root is keyed by its real path, so every spelling of one root (a trailing `/`, a link to it) shares one lock. Installers wait for each other (`lock.pollMs`; `lock.signal` bounds the wait alone), or give `contended` at once with `lock.wait: false`. Install and prune judge lock age on the caller's `clock`. Installers that share a cache root but not the lock folder (two containers on one volume, each with its own home) still converge: each stages its own copy, and the second rename finds the first tree and keeps it once it verifies. They download twice.

**Prune.** `planPrune(entries, keep)` is pure: of the tools named in `keep`, it removes version folders (plain `x.y.z` directories) that are not kept, and inside kept versions the stages and quarantined trees left behind. Links, files, other names and other tools stay. `prunePins({ pins, ...o })` removes nothing, and returns the failure, while any kept pin does not resolve; it skips whatever an installer holds the lock of. On a shared cache, pass every pin anyone keeps. Run it where the installers share the lock folder: a stage from an installer outside it looks like a leftover.

**Bump.** `hashRelease({ ref, version?, add? })` fetches every platform's package of a release (each spec's version rewritten, the npm name and suffix kept) and returns the new `platforms`, each with its `tarballSize`, refusing bytes that disagree with the registry and an entry that is not an executable file. It takes `signal`, `stallMs` and `clock` like an install. `keel-pin hash --from <backend> --version x.y.z` prints the whole pin with them; nothing is written.

**Bin.** `--from` is a package name resolved from the working folder (its `pin.json` sits beside `package.json` and must be in its `files`), or a path to the backend's folder or pin file; `prune` takes it more than once. An option given to a command it does not apply to is a usage error, never ignored.

| Option | Commands | Meaning |
|---|---|---|
| `--cache <dir>` | ensure, verify, path, prune | the cache root (default `<cache>/cli-pin`) |
| `--platform <p>` | ensure, verify, path, prune | the platform key (default this host) |
| `--force` | ensure | quarantine a mismatched install and install again |
| `--no-wait` | ensure | `contended` at once when another installer holds the lock |
| `--wait-ms <n>` | ensure | wait at most n ms for the lock, then `contended` |
| `--version <x.y.z>` | hash | the release to hash; a bumped pin drops the old `upstream` and says so on stderr, and warns that `artifacts` keep their old hashes |
| `--add <p>=<spec>,<entry>` | hash | also hash platform p (repeatable); it leaves `unverifiedPlatforms` |
| `--upstream-tag <t>`, `--upstream-commit <c>` | hash | the printed pin's `upstream` |

Exit codes: 0 done, 1 a pin failure, 2 usage, a `--from` that cannot be read, or a missing or malformed pin file.

`Platform` here is an OS-and-architecture key (`linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`), not a package entry's platform. There is no musl key: Codex's linux packages are already musl, and Claude Code's linux packages need glibc, so Claude Code on Alpine is not supported.

## Seams

None owned. The fetch seam is base's; the cache root, lock root, platform, clock and logger are passed in through `CacheOptions`.

## Testing

Tests run against a fake registry on base's fake fetch serving small gzipped fixture tarballs built with base's `./testing/tar`, each in a temporary cache. They check that a bad tarball integrity aborts before extraction (the served tarball is hostile, and the failure is the integrity mismatch), that a mismatched, absent or extra file leaves the cache untouched, that concurrent installers converge on one download (also with the root spelled differently or reached through a link), that a cancelled or stalled install and an oversized tarball fail without holding the lock, that a mismatch is never overwritten without force, that every hostile member is refused by the package reader itself, on install and on hashRelease, and that prune keeps everything while any pin is missing and skips locked versions. `test/fixtures/pins/` holds real records of Claude Code 2.1.346 and Codex 0.177.4 for linux-x64, linux-arm64 and darwin-arm64, produced by `hashRelease` against the public registry; a test checks that they, and every backend's `pin.json`, parse with those three records. Refresh them at each pin bump.

## Lessons

- One CLI version per backend release: a fallback to another version, or to whatever is on `PATH`, hides the mismatch it should report.
- Check the tarball's integrity before extraction, and hash every file, companions included: a binary that loads its neighbours is only as trusted as they are.
- Stage beside the target and rename the folder: a reader sees no tree or a whole one, never half of one.
- The npm naming difference between CLIs is data in the pin, not a second installer script.
- Never reinstall over a mismatch silently; move it aside so a person can see what changed.
- Prune only what is plainly yours (`x.y.z` folders of the tools you keep), never through a link, and nothing while the kept install is broken.
- An installer never cleans up a stage it did not create: an installer outside its lock may be writing it.
