// The pin-bump step: fetch each platform's package of a release and record its integrity and file hashes.
// Nothing is written to disk; the tarball streams through the hashes and base/tar.
import { type Clock, type FetchLike, systemClock } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { DEFAULT_STALL_MS } from "./cache.ts";
import { ABSENT, type PinFailure, PinFailures, PRESENT } from "./failures.ts";
import { integrityDisagrees, sha256, sha512, sri } from "./hash.ts";
import { readPackage } from "./package-tar.ts";
import {
  isExactVersion,
  type Pin,
  type PinRef,
  type PlatformPin,
  parseSpec,
  readPin,
} from "./pin.ts";
import { PLATFORMS, type Platform } from "./platform.ts";
import {
  DEFAULT_MAX_TARBALL_BYTES,
  fetchVersion,
  openTarball,
  readFailure,
  startTransfer,
  type Transfer,
} from "./registry.ts";
import { mismatch } from "./resolve.ts";

/** Where a platform's package is, for a platform the pin has no record of yet. */
export interface PlatformTarget {
  /** An exact npm spec at the pin's current version (or at `version` when given). */
  readonly spec: string;
  readonly entry: string;
}

export interface HashReleaseOptions {
  /** The pin to bump: its registry, and each platform's spec and entry. */
  readonly ref: PinRef;
  /**
   * The release to hash, `x.y.z`. Default the pin's own version (re-hash). Each spec's version is rewritten:
   * `<old>` becomes `<new>` and `<old>-<suffix>` becomes `<new>-<suffix>`; the npm naming stays data.
   */
  readonly version?: string;
  /** Platforms to add, with their spec and entry; their specs are rewritten like the others. */
  readonly add?: Readonly<Partial<Record<Platform, PlatformTarget>>>;
  readonly fetch?: FetchLike;
  readonly logger?: Logger;
  /** Ends the hash: every request and body read. */
  readonly signal?: AbortSignal;
  /** A request or body read that delivers nothing for this long fails. Default DEFAULT_STALL_MS. */
  readonly stallMs?: number;
  /** Times a stalled download. Default the system clock. */
  readonly clock?: Clock;
}

/** The spec at another version, keeping the npm name and any `-<suffix>`. */
function respec(spec: string, from: string, to: string): string {
  const parsed = parseSpec(spec);
  invariant(parsed !== undefined, `cli-pin: ${spec} is not an exact npm spec`);
  const { name, version } = parsed;
  const suffix =
    version === from ? "" : version.startsWith(`${from}-`) ? version.slice(from.length) : undefined;
  invariant(suffix !== undefined, `cli-pin: ${spec} is not at version ${from}`);
  return `${name}@${to}${suffix}`;
}

/** How many executables a refused entry's message lists before it says how many more there are. */
const LISTED_EXECUTABLES = 20;

/**
 * An entry that is absent or not executable: a mismatch naming the platform and spec, with the package's
 * executable files to choose from, so a wrong guess does not cost another download to find the right one.
 */
function entryRefused(
  platform: Platform,
  spec: string,
  entry: string,
  mode: number | undefined,
  modes: ReadonlyMap<string, number>,
): PinFailure {
  const executables = [...modes]
    .filter(([, m]) => (m & 0o111) !== 0)
    .map(([p]) => p)
    .toSorted();
  const shown = executables.slice(0, LISTED_EXECUTABLES).join(", ");
  const more =
    executables.length > LISTED_EXECUTABLES
      ? ` and ${String(executables.length - LISTED_EXECUTABLES)} more`
      : "";
  const choice =
    executables.length === 0
      ? "the package has no executable file"
      : `the package's executable files: ${shown}${more}`;
  const [expected, found] =
    mode === undefined ? [PRESENT, ABSENT] : ["executable", "not executable"];
  const why =
    mode === undefined
      ? ""
      : "; cli-pin pins native binaries, and a script shipped without an execute bit (most JavaScript CLIs) cannot be pinned";
  return PinFailures.make(
    "mismatch",
    `${entry}: expected ${expected}, found ${found} in ${spec} for ${platform}${why}; ${choice}`,
    { file: entry, expected, found },
  );
}

/** Fetches one package and hashes it: the tarball's SRI and every file's sha256. */
async function hashPackage(
  platform: Platform,
  fetch: FetchLike,
  registry: string,
  spec: string,
  entry: string,
  transfer: Transfer,
): Promise<Result<PlatformPin, PinFailure>> {
  const dist = await fetchVersion(fetch, registry, spec, transfer);
  if (!dist.ok) return dist;
  const body = await openTarball(fetch, dist.value.tarball, transfer, DEFAULT_MAX_TARBALL_BYTES);
  if (!body.ok) return body;
  const whole = sha512();
  let size = 0;
  const hashed = body.value.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        whole.update(chunk);
        size += chunk.byteLength;
        controller.enqueue(chunk);
      },
    }),
  );
  // A Map, not an object: a member named `__proto__` or `constructor` is a file like any other.
  const files = new Map<string, string>();
  const modes = new Map<string, number>();
  const read = await readPackage(hashed, async (file) => {
    const hash = sha256();
    for await (const chunk of file.body) hash.update(chunk);
    files.set(file.path, hash.digest("hex"));
    modes.set(file.path, file.mode);
    return undefined;
  });
  if (!read.ok) {
    if (!transfer.signal.aborted) return read;
    return err(
      PinFailures.make(
        "install_failed",
        `the tarball of ${spec} could not be read: ${readFailure(transfer, read.error)}`,
        {},
        read.error,
      ),
    );
  }
  const integrity = sri(whole);
  if (integrityDisagrees(dist.value.integrity, integrity)) {
    return err(mismatch(`${spec} tarball`, dist.value.integrity ?? ABSENT, integrity));
  }
  const entryMode = modes.get(entry);
  if (entryMode === undefined || (entryMode & 0o111) === 0) {
    return err(entryRefused(platform, spec, entry, entryMode, modes));
  }
  const sorted = Object.fromEntries(
    [...files].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return ok({ spec, entry, tarballIntegrity: integrity, tarballSize: size, files: sorted });
}

/**
 * The pin-bump step: for every platform the pin records (and every one in `add`), fetches the release's
 * package from the pin's registry and returns the new records, in PLATFORMS order. The tarball's SRI is
 * computed from the bytes and must equal the registry's `dist.integrity`; the entry must be an executable
 * file of the package; links and other hostile members are refused as an install refuses them. The caller
 * writes the result, with the new version, into pin.json; nothing else is written.
 */
export async function hashRelease(
  o: HashReleaseOptions,
): Promise<Result<Pin["platforms"], PinFailure>> {
  const pin = readPin(o.ref);
  const version = o.version ?? pin.version;
  invariant(isExactVersion(version), "cli-pin: hashRelease needs an exact x.y.z version");
  const fetch = o.fetch ?? globalThis.fetch;
  const logger = o.logger ?? noopLogger;
  const out: Partial<Record<Platform, PlatformPin>> = {};
  for (const platform of PLATFORMS) {
    const target = o.add?.[platform] ?? pin.platforms[platform];
    if (target === undefined) continue;
    const spec = respec(target.spec, pin.version, version);
    logger.info("cli_pin.hashing", { platform, spec });
    const transfer = startTransfer({
      signal: o.signal,
      stallMs: o.stallMs ?? DEFAULT_STALL_MS,
      clock: o.clock ?? systemClock(),
    });
    let hashed: Result<PlatformPin, PinFailure>;
    try {
      hashed = await hashPackage(platform, fetch, pin.registry, spec, target.entry, transfer);
    } finally {
      transfer.end();
    }
    if (!hashed.ok) return hashed;
    out[platform] = hashed.value;
  }
  return ok(out);
}
