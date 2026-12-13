# @keel-kit/cli-pin

## Purpose

Installs, verifies, resolves and prunes exactly one pinned agent CLI version per backend pin file. The tarball's integrity is checked before extraction, every installed file is hashed, installs stage and swap under a file lock so concurrent installers converge, and nothing falls back to another version or to `PATH`. The `keel-pin` bin does the same in an image build.

## Install

```sh
pnpm add @keel-kit/cli-pin
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log`, `@keel-kit/file-store`, `@keel-kit/file-lock` and `zod`.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/cli-pin` | node | Pin and its schema, PinFailures, readPin, resolvePinned, ensurePinned, installPinned, verifyArtifacts, planPrune, prunePins, hashRelease |
| bin `keel-pin` | node | `keel-pin ensure|verify|path|prune|hash --from <backend package>` |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

None owned. fetch (base's), the cache root, the platform and the logger are passed in.

## Testing

Tests run against a fake registry on base's fake fetch serving small fixture tarballs: a bad integrity aborts before extraction, one mismatched file leaves the cache untouched, concurrent installers converge, and prune keeps everything while any pin is missing.

## Lessons

- One CLI version per backend release: a fallback to another version hides the mismatch it should report.
