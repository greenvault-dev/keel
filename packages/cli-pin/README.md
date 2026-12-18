# @keel-kit/cli-pin

## Purpose

Installs, verifies, resolves and prunes exactly one pinned agent CLI version per backend pin file. The tarball's integrity is checked before a byte is extracted, every installed file is hashed, installs stage and swap under a file lock so concurrent installers converge, and nothing falls back to another version or to `PATH`. The `keel-pin` bin does the same in an image build or a pin bump.

It pins CLIs shipped as native binaries in npm packages: the pinned entry must be an executable file inside the tarball. A CLI whose bin is a Node script shipped `0644` (most JavaScript CLIs) is refused as a `mismatch` on the entry whose message says so, and cli-pin does not run a script through a pinned Node. Versions are exactly `x.y.z`, so a prerelease of the tool cannot be pinned.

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
| `@keel-kit/cli-pin` | node | `PLATFORMS`, `Platform`, `currentPlatform`, `Pin`, `PlatformPin`, `PinUpstream`, `PinRef` and `PinSchema`, `PinFailures`, `readPin`, `CacheOptions`, `LockOptions`, `InstallOptions`, `resolvePinned`, `ensurePinned`, `installPinned`, `Installed`, `verifyArtifacts`, `PruneEntry`, `PRUNE_ENTRY_KINDS`, `PinKey`, `planPrune`, `PruneOptions`, `PruneResult`, `prunePins`, `HashReleaseOptions`, `PlatformTarget`, `hashRelease`, `defaultCacheRoot`, `defaultLockRoot`, `DEFAULT_STALL_MS`, `DEFAULT_MAX_TARBALL_BYTES` |
| bin `keel-pin` | node | `keel-pin ensure\|verify\|path\|prune\|hash --from <backend> [options]`; the options are under **Bin** |

A backend package ships `pin.json` beside its `package.json` (listed in its `files`), lists `@keel-kit/cli-pin` in its `dependencies`, and exports `pin: PinRef` and an `ensureEngine`:

```ts
import { ensurePinned, type CacheOptions, type PinRef } from "@keel-kit/cli-pin";

export const pin: PinRef = { pinFile: new URL("../pin.json", import.meta.url) };
export const ensureEngine = (o: CacheOptions) => ensurePinned(pin, o);

const engine = await ensureEngine({ logger }); // throws an InvariantError for a missing or malformed pin.json
if (!engine.ok) return engine; // a failed install, mismatch, unsupported_platform or contended
spawn(engine.value.bin, args);
```

**The pin.** `tool` (one lower-case path segment), `version` (exactly `x.y.z`), `registry`, an optional `upstream` (`tag`, `commit`), `platforms` (a record per pinned platform: an exact npm `spec`, the `entry` binary, the tarball's `tarballIntegrity` as npm's sha512 SRI, its optional `tarballSize` in bytes, and `files`, every regular file of the package with its first path segment removed, to its sha256), `unverifiedPlatforms` (published upstream, not pinned; no record), and `artifacts` (files the backend ships beside the pin, such as a vendored schema, to their sha256). The npm naming is data: a spec's version is the pin's, or the pin's with a `-<suffix>` (one package per platform, or one package name with platform versions). Paths cannot be empty or contain a `.` or `..` segment, a leading or trailing `/`, an empty segment, a backslash, a NUL or a drive prefix (`C:`), so nothing in a pin can point outside the cache or the backend package. The registry is https, or plain http only on a loopback host (a local mirror: `localhost`, 127.0.0.0/8 or `::1`, as http-guard's `isLoopbackHost` reads it, `*.localhost` names refused); the same holds for the tarball URL a version document names. A missing or malformed pin file is a packaging bug: `readPin`, and every entry point through it, throws an `InvariantError` rather than returning a failure. A pin file missing from an installed backend usually means `pin.json` is not in the backend's `files`; the message says so.

**The first pin.** `hash` reads an existing pin, so start from one with no records and add each platform: write `{"tool": "esbuild", "version": "0.25.0", "registry": "https://registry.npmjs.org/", "platforms": {}}` to `pin.json`, then run `keel-pin hash --from ./pin.json --add darwin-arm64=@esbuild/darwin-arm64@0.25.0,bin/esbuild --add linux-x64=@esbuild/linux-x64@0.25.0,bin/esbuild` and save what it prints over the file. The entry is the binary's path inside the package, without the leading `package/`. A wrong entry is a `mismatch` that names the spec and platform and lists the package's executable files, so the next try needs no unpacking by hand.

**The cache.** `<cacheRoot>/<tool>/<version>/<platform>/` holds the package's files. The default root is `<cache>/cli-pin` from base's `./paths`: `$KEEL_CACHE_HOME`, else `$XDG_CACHE_HOME/keel`, else `~/.cache/keel` (each env value only when absolute); an image build passes its own (`--cache /opt/agent-cli`). The root is normalised, so `/opt/agent-cli/` lays out like `/opt/agent-cli`. The library needs an absolute `cacheRoot`; the bin resolves a relative `--cache` against the working folder. The cache may be shared by every app of a machine. Every file in an install is pinned, so a file another program drops there (a `.DS_Store` from opening the folder in the macOS Finder) turns the install into a `mismatch` until `--force` replaces it. Every folder an install creates is set to `0755` and every file to `0755` or `0644`, whatever the umask, so a tree installed by one user runs for another.

**Resolve.** `resolvePinned(ref, o)` is synchronous, never reaches the network and hashes every file of the install on every call: `missing`, the first `mismatch` (a changed, absent, extra or unreadable file, a link, an entry not readable and executable by every user, as an install leaves it, or a tool or version folder that is a link), or `unsupported_platform`. A linked tool or version folder is not replaced by `force`: remove the link. A linked cache root is fine. Only files are pinned: folders are not compared, so an extra empty folder passes. Measured on an M1 Pro with a warm page cache: Codex 0.177.4 (43 files, 378 MB) about 185 ms and Claude Code 2.1.346 (4 files, 319 MB) about 150 ms on macOS; Codex on linux-arm64 (45 files, 411 MB) about 210 ms in a container.

**Install.** `installPinned(ref, o)` takes the install lock, returns a matching install as it is (also one a concurrent installer just finished), reads the version document, refuses a registry whose `dist.integrity` states sha512 hashes none of which is the pin's (an SRI list such as `sha512-… sha1-…` is read entry by entry; one without sha512 states nothing checkable), streams the tarball to the stage while hashing it, refuses it once it grows past `tarballSize` (or `DEFAULT_MAX_TARBALL_BYTES`, 1 GiB, an estimate, when the pin records no size), and compares the SRI before anything is extracted. `signal` ends the install at any point, and a request or body read that delivers nothing for `stallMs` (`DEFAULT_STALL_MS`, 60 s, an estimate) ends it too: both are `install_failed`, and the lock is released. A body that ends cleanly short of the pinned `tarballSize` is `install_failed` saying the transfer was cut short, not a registry mismatch, and a dropped connection names its cause. Redirects are followed one hop at a time, each held to the https-or-loopback rule. It then extracts with base's `./tar`, hashing each file as it is written, refuses any file the pin does not list, and renames the verified folder into place. A failure removes the stage and any folder it created, so the cache is as it was. A mismatched install is never overwritten unless `force`, which moves it aside with file-store's `quarantine` (`<platform>.corrupt-<ms>`). `ensurePinned` installs only when the install is `missing`. A `signal` aborted with a reason (`abort("operator cancelled")`) carries that reason into the message. Nothing is retried: a registry that answers 500 or drops the connection is `install_failed` at once, and retrying is the caller's choice.

**Two kinds of mismatch.** An installed file that differs is a `mismatch` naming the file in the install; `force` replaces that tree. A registry that serves other bytes than the pin records is a `mismatch` whose `file` is `<spec> tarball` (the downloaded bytes) or `<spec> dist.integrity` (the version document's statement); its message says so, it is logged at warn as `cli_pin.registry_mismatch`, and `force` does not help: the registry or the pin is wrong.

**Hostile tarballs** fail with `install_failed` and write nothing outside the stage: links, devices, fifos, sparse members, absolute or `..` paths, backslashes, a member outside the package folder (the first member's top folder: `package/` in npm's tarballs, so `other/file` beside `package/bin/tool` is refused), the same path twice, and a file where a folder is.

**Locks.** Locks are state: `<state>/cli-pin/locks/<keySegment(real cacheRoot)>/<tool>@<version>@<platform>` by default (`lock.root` overrides it), where `<state>` is `$KEEL_STATE_HOME`, else `$XDG_STATE_HOME/keel`, else `~/.local/state/keel`. The bin takes the lock root from these variables only; set `KEEL_STATE_HOME` in an image build to keep the locks out of the home folder. Each is read only when absolute; the bin says on stderr when a cache or state variable is set relative and therefore ignored. Lock folders are not removed when a cache root is. The cache root is keyed by its real path, so every spelling of one root (a trailing `/`, a link to it) shares one lock. Installers wait for each other (`lock.pollMs`; `lock.signal` bounds the wait alone), or give `contended` at once with `lock.wait: false`; its message names the lock and, when known, the holder's pid and host. A lock root that cannot be used names its errno. Install and prune judge lock age on the caller's `clock`. Installers that share a cache root but not the lock folder (two containers on one volume, each with its own home) still converge: each stages its own copy, and the second rename finds the first tree and keeps it once it verifies. They download twice.

**Prune.** `planPrune(entries, keep)` is pure: of the tools named in `keep`, it removes version folders (plain `x.y.z` directories) that are not kept, and inside kept versions the stages and quarantined trees left behind. Links, files, other names and other tools stay. `prunePins({ pins, ...o })` removes nothing, and returns the failure, while any kept pin does not resolve; it skips whatever an installer holds the lock of and lists it in `skipped` beside `removed`, so a deferred prune is told apart from one with nothing to do; the bin prints `skipped <path>` lines. On a shared cache, pass every pin anyone keeps. Run it where the installers share the lock folder: a stage from an installer outside it looks like a leftover.

**Bump.** `hashRelease({ ref, version?, add? })` fetches every platform's package of a release (each spec's version rewritten, the npm name and suffix kept) and returns the new `platforms`, each with its `tarballSize`, refusing bytes that disagree with the registry and an entry that is not an executable file. It takes `signal`, `stallMs` and `clock` like an install. `keel-pin hash --from <backend> --version x.y.z` prints the whole pin with them; nothing is written.

`keel-pin --version` prints the installed cli-pin package version. Use `hash --version x.y.z` to select an engine release.

**Bin.** `--from` is a package name, found in `node_modules` from the working folder upwards as Node finds one (its `exports` map is not consulted, so it need not export `./package.json`; its `pin.json` sits beside `package.json` and must be in its `files`), or a path to the backend's folder or pin file, starting with `./`, `../` or `/`; `prune` takes it more than once. An option given to a command it does not apply to is a usage error, never ignored. A usage error prints its reason and a pointer to `keel-pin --help`, which prints the commands and options.

| Option | Commands | Meaning |
|---|---|---|
| `--cache <dir>` | ensure, verify, path, prune | the cache root (default `<cache>/cli-pin`) |
| `--platform <p>` | ensure, verify, path, prune | the platform key (default this host) |
| `--force` | ensure | quarantine a mismatched install and install again |
| `--no-wait` | ensure | `contended` at once when another installer holds the lock |
| `--wait-ms <n>` | ensure | wait at most n ms for the lock, then `contended` |
| `--stall-ms <n>` | ensure, hash | end a download that delivers nothing for n ms (default `DEFAULT_STALL_MS`) |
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
