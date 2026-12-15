// The pin file a backend package ships: one exact CLI version, one record per platform.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { errorCode, isPlainName, isSafeRelativePath } from "@keel-kit/base";
import { isLoopbackHost } from "@keel-kit/http-guard";
import { InvariantError } from "@keel-kit/result";
import { z } from "zod";
import { PLATFORMS, type Platform } from "./platform.ts";

/** What a platform's install is: the npm package to fetch, the binary in it, and the hash of every file. */
export interface PlatformPin {
  /** An exact npm spec, `<name>@<version>`; the version is the pin's, or the pin's plus a `-<suffix>`. */
  readonly spec: string;
  /** The binary, a key of `files`. */
  readonly entry: string;
  /** npm's `dist.integrity` of the tarball: `sha512-` and the base64 digest. */
  readonly tarballIntegrity: string;
  /**
   * The tarball's size in bytes; a download past it is refused before the integrity check. Recorded by
   * hashRelease. Without it a download is bounded by DEFAULT_MAX_TARBALL_BYTES.
   */
  readonly tarballSize?: number;
  /** Every regular file of the package, its shared top folder (usually `package/`) removed, to its sha256 in hex. */
  readonly files: Readonly<Record<string, string>>;
}

/** Where the release came from, for the person bumping the pin. Not checked. */
export interface PinUpstream {
  readonly tag?: string;
  readonly commit?: string;
}

export interface Pin {
  /** One lower-case path segment: the tool's folder under the cache root. */
  readonly tool: string;
  /** Exactly `x.y.z`. */
  readonly version: string;
  /** The npm registry base URL: https, or http on a loopback host (a local mirror). */
  readonly registry: string;
  readonly upstream?: PinUpstream;
  /** A record per platform that is pinned; a platform without one is `unsupported_platform`. */
  readonly platforms: Readonly<Partial<Record<Platform, PlatformPin>>>;
  /** Platforms upstream publishes that this pin does not verify; none of them has a record. */
  readonly unverifiedPlatforms: readonly Platform[];
  /** Files the backend package ships beside the pin (a vendored schema, contract.json), to their sha256. */
  readonly artifacts: Readonly<Record<string, string>>;
}

/** Where a backend package's pin file is. */
export interface PinRef {
  readonly pinFile: URL;
}

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
/** Whether a string is an exact `x.y.z` version, the form of Pin.version and of a version folder. */
export const isExactVersion = (v: string): boolean => VERSION.test(v);

const SHA256 = /^[0-9a-f]{64}$/;
const SRI_SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;
const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

/** Whether a registry or tarball URL may be fetched: https, or http on a loopback host. */
export function isTransportUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return (
    protocol === "https:" ||
    (protocol === "http:" && isLoopbackHost(hostname, { subdomains: false }))
  );
}

/** The name and version of an exact npm spec, split at its last `@`; undefined when it is not one. */
export function parseSpec(spec: string): { name: string; version: string } | undefined {
  const at = spec.lastIndexOf("@");
  if (at <= 0) return undefined;
  const name = spec.slice(0, at);
  const version = spec.slice(at + 1);
  return NPM_NAME.test(name) ? { name, version } : undefined;
}

/** Whether an npm version is the pin's version, alone or with a `-<suffix>` (Codex's `0.177.4-linux-x64`). */
export function versionMatches(npmVersion: string, version: string): boolean {
  if (npmVersion === version) return true;
  const suffix = npmVersion.startsWith(`${version}-`) ? npmVersion.slice(version.length + 1) : "";
  return /^[0-9A-Za-z.-]+$/.test(suffix);
}

const sha256 = z.string().regex(SHA256, "a lower-case sha256 in hex");
const PATH_RULE = "a relative '/' path without '..'";
const safePath = z.string().refine(isSafeRelativePath, PATH_RULE);

/**
 * Relative paths to sha256 hashes. Keys are checked here rather than by a key schema, so a bad key reports
 * the path rule under its own name instead of a generic "invalid key".
 */
const pathHashes = z.record(z.string(), sha256).superRefine((record, ctx) => {
  for (const key of Object.keys(record)) {
    if (!isSafeRelativePath(key)) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `${PATH_RULE}, not ${JSON.stringify(key)}`,
      });
    }
  }
});

const PlatformPinSchema = z
  .strictObject({
    spec: z.string(),
    entry: safePath,
    tarballIntegrity: z.string().regex(SRI_SHA512, "a sha512 SRI string"),
    tarballSize: z.number().int().positive().exactOptional(),
    files: pathHashes,
  })
  .superRefine((p, ctx) => {
    if (parseSpec(p.spec) === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["spec"],
        message: "an exact npm spec <name>@<version>",
      });
    if (!Object.hasOwn(p.files, p.entry))
      ctx.addIssue({ code: "custom", path: ["entry"], message: "entry must be one of files" });
  });

/** The schema of a pin file. Unknown keys are refused, so a typo never passes as an empty record. */
export const PinSchema: z.ZodType<Pin> = z
  .strictObject({
    tool: z
      .string()
      .refine((t) => isPlainName(t) && t === t.toLowerCase(), "one lower-case path segment"),
    version: z.string().regex(VERSION, "an exact x.y.z version"),
    registry: z.url().refine(isTransportUrl, "an https URL, or http on a loopback host"),
    upstream: z
      .strictObject({ tag: z.string().exactOptional(), commit: z.string().exactOptional() })
      .exactOptional(),
    platforms: z.partialRecord(z.enum(PLATFORMS), PlatformPinSchema),
    unverifiedPlatforms: z.array(z.enum(PLATFORMS)).default([]),
    artifacts: pathHashes.default({}),
  })
  .superRefine((pin, ctx) => {
    // A version that is not x.y.z has its own issue; a spec cannot be told to match it.
    if (!VERSION.test(pin.version)) return;
    for (const [platform, record] of Object.entries(pin.platforms)) {
      const spec = parseSpec(record.spec);
      if (spec !== undefined && !versionMatches(spec.version, pin.version)) {
        ctx.addIssue({
          code: "custom",
          path: ["platforms", platform, "spec"],
          message: `the spec's version must be ${pin.version} or ${pin.version}-<suffix>`,
        });
      }
    }
    const seen = new Set<Platform>();
    for (const platform of pin.unverifiedPlatforms) {
      if (seen.has(platform) || pin.platforms[platform] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["unverifiedPlatforms"],
          message: `${platform} is listed twice or also has a record`,
        });
      }
      seen.add(platform);
    }
  });

/**
 * Reads and checks a backend package's pin file. A missing, unreadable or malformed file is a packaging
 * bug and throws an InvariantError naming the file and the problem.
 */
export function readPin(ref: PinRef): Pin {
  const file = fileURLToPath(ref.pinFile);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    const code = errorCode(e) ?? "unknown";
    const hint =
      code === "ENOENT"
        ? "; a backend package lists pin.json in its package.json `files`, or it is not published"
        : "";
    throw new InvariantError(`cli-pin: the pin file ${file} cannot be read (${code})${hint}`, {
      cause: e,
    });
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new InvariantError(`cli-pin: the pin file ${file} is not JSON`, { cause: e });
  }
  const parsed = PinSchema.safeParse(json);
  if (!parsed.success) {
    throw new InvariantError(
      `cli-pin: the pin file ${file} is malformed: ${z.prettifyError(parsed.error)}`,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}
