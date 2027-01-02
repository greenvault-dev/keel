# @keel-kit/cli-pin

## 0.1.1

### Patch Changes

- 2bae9f4: Publish the contents of 0.1.0 under a new version. npm does not list 0.1.0 of this package.

## 0.1.0

### Minor Changes

- 5469af0: First release of cli-pin: install, verify, resolve and prune exactly one pinned agent CLI version per backend pin file. The pin schema, `resolvePinned` (synchronous, every file hashed), `ensurePinned` and `installPinned` (integrity checked before extraction, every file hashed while written, stage-and-rename under an install lock kept under state, `force` quarantines a mismatch), `verifyArtifacts`, `planPrune` and `prunePins`, `hashRelease` for pin bumps, and the `keel-pin` bin for image builds. Installs and release hashes take a `signal` and end a stalled download; a tarball is bounded by the pin's `tarballSize`; the registry and tarball are https or loopback http; install folders are `0755` whatever the umask; every spelling of one cache root shares one install lock. Loopback is http-guard's `isLoopbackHost` for a connection by name (127.0.0.0/8, `::1` and `localhost` itself), and paths are checked with base's `isSafeRelativePath`. `keel-pin --from <name>` finds the package in `node_modules` without consulting its `exports` map, so a backend need not export `./package.json`; a usage error prints its reason and a pointer to `--help`. A version document naming a tarball on plain http to another host is refused with that reason, an unreadable installed file is named by its path, a cancelled install carries the signal's reason, and a registry serving other bytes than the pin says so (force does not help) and logs `cli_pin.registry_mismatch` at warn. A bad file or artifact path in a pin names the path rule. The tarball's package folder is its first member's top folder, and a member in another top folder is refused on install and hash; a refused archive path names the member, and for a link the target it was refused for. Redirects are followed one hop at a time, each https or loopback http. A body that ends short of the pinned `tarballSize` is `install_failed` saying the transfer was cut short, and a dropped connection names its cause. `resolvePinned` also refuses an entry not readable and executable by every user and a linked tool or version folder, which `force` does not install through. A wrong `hashRelease` entry names the spec and platform and lists the package's executables, and a non-executable one says that cli-pin pins native binaries. `prunePins` returns `skipped` beside `removed`. Failures name their path and errno, `contended` names the lock and its holder, and a missing pin file points at the backend's `files`. `keel-pin` takes `--stall-ms` for ensure and hash, prints what prune skipped, and warns about a relative cache or state variable it ignores.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 2183668: Clarify that extraction removes the shared top folder of the archive even when its name differs from `package/`.
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/http-guard@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/file-lock@0.1.0
  - @keel-kit/file-store@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0
