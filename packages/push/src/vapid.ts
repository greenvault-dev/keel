/// <reference types="node" />
// VAPID keys: from configuration, from the key file, generated and persisted 0600, or ephemeral.

import { createECDH, randomBytes } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { errorCode } from "@keel-kit/base";
import { Secret } from "@keel-kit/env";
import { processEnvSource } from "@keel-kit/env/node";
import { type FileFailure, FileFailures, writeFileAtomicSync } from "@keel-kit/file-store";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import { generateVAPIDKeys } from "web-push";
import { isVapidPrivateKey, isVapidPublicKey, isVapidSubject, type VapidSettings } from "./env.ts";
import type { KeyFileSeam, KeyPair } from "./key-file.ts";

export type { KeyFileSeam, KeyPair } from "./key-file.ts";

/**
 * Where the keys came from. config: configured; store: read from the key file; generated: made now and
 * persisted; ephemeral: made now but not persisted (every restart invalidates every subscription);
 * disabled: neither configured nor a key file, push is off (logged as a warning).
 */
export const VAPID_SOURCES = ["config", "store", "generated", "ephemeral", "disabled"] as const;
export type VapidSource = (typeof VAPID_SOURCES)[number];

/** The keys a transport signs with. The private key never leaves its Secret unless sent. */
export interface Vapid {
  publicKey: string;
  privateKey: Secret;
  subject: string;
}

const KEY_FILE_MODE = 0o600;
const KEY_DIR_MODE = 0o700;

/**
 * The key file on the local disk: env's bounded secret-file reader, file-store's atomic 0600 write, and a
 * create that stages a temp file and hard-links it into place (the link fails when the file exists). On a
 * file system without hard links it falls back to an exclusive create of the file itself.
 */
export function nodeKeyFile(): KeyFileSeam {
  const source = processEnvSource();
  return {
    read: (path) => source.readFile(path),
    write: (path, text) => writeFileAtomicSync(path, text, { mode: KEY_FILE_MODE }),
    create: (path, text) => createExclusive(path, text),
  };
}

function createExclusive(path: string, text: string): Result<"created" | "exists", FileFailure> {
  const io = (step: FileFailure["step"], e: unknown): Result<never, FileFailure> =>
    err(
      FileFailures.make("io", `${step} failed`, { step, code: errorCode(e) ?? "unknown", path }, e),
    );
  try {
    mkdirSync(dirname(path), { recursive: true, mode: KEY_DIR_MODE });
  } catch (e) {
    return io("mkdir", e);
  }
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    try {
      writeFileSync(temp, text, { flag: "wx", mode: KEY_FILE_MODE });
      chmodSync(temp, KEY_FILE_MODE);
    } catch (e) {
      return io("write", e);
    }
    try {
      linkSync(temp, path);
      return ok("created");
    } catch (e) {
      const code = errorCode(e);
      if (code === "EEXIST") return ok("exists");
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") return io("rename", e);
    }
    try {
      writeFileSync(path, text, { flag: "wx", mode: KEY_FILE_MODE });
      return ok("created");
    } catch (e) {
      return errorCode(e) === "EEXIST" ? ok("exists") : io("write", e);
    }
  } finally {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Litter, not a second failure.
    }
  }
}

export interface ResolveVapidOptions extends VapidSettings {
  fs?: KeyFileSeam;
  generate?: () => KeyPair;
  logger?: Logger;
}

/**
 * Resolves the keys in order: configured, the key file, a generated pair persisted to the key file, a
 * generated pair kept in memory when it cannot be persisted, and disabled (a warning) when neither keys nor
 * a key file are given. A bad subject, a malformed configured key, or a configured public key that is not
 * the private key's throws: a partial or broken configuration never disables push silently. A key file
 * that is corrupt or holds a mismatched pair is replaced with a new pair (logged); a file that exists but
 * cannot be read is never overwritten. When several processes create the file at once, every one of them
 * ends up with the pair on disk.
 */
export function resolveVapid(o: ResolveVapidOptions): { vapid?: Vapid; source: VapidSource } {
  const logger = o.logger ?? noopLogger;
  if (!isVapidSubject(o.subject))
    throw new InvariantError(
      "resolveVapid: the subject must be a mailto: address or an https: URL",
    );
  if (o.configured !== undefined) {
    const { publicKey, privateKey } = o.configured;
    if (!isVapidPublicKey(publicKey))
      throw new InvariantError("resolveVapid: the configured public key is not 65 bytes base64url");
    if (!isVapidPrivateKey(privateKey.reveal()))
      throw new InvariantError(
        "resolveVapid: the configured private key is not 32 bytes base64url",
      );
    if (!isMatchingPair({ publicKey, privateKey: privateKey.reveal() }))
      throw new InvariantError(
        "resolveVapid: the configured public key does not belong to the private key",
      );
    return found("config", { publicKey, privateKey }, o.subject, logger);
  }
  if (o.keyFile === undefined) {
    logger.warn("push.vapid", { source: "disabled" });
    return { source: "disabled" };
  }
  const path = o.keyFile;
  const fs = o.fs ?? nodeKeyFile();
  const generate = o.generate ?? generateVAPIDKeys;
  const stored = (): KeyPair | undefined => {
    const read = fs.read(path);
    return read.ok ? parseKeyFile(read.value) : undefined;
  };
  const read = fs.read(path);
  let corrupt = false;
  if (read.ok) {
    const pair = parseKeyFile(read.value);
    if (pair !== undefined) return found("store", secretPair(pair), o.subject, logger);
    logger.warn("push.vapid_key_corrupt", { path });
    corrupt = true;
  } else if (read.error.kind !== "not_found") {
    logger.warn("push.vapid_key_unreadable", { path, kind: read.error.kind });
    return found("ephemeral", fresh(generate), o.subject, logger);
  }
  const pair = fresh(generate);
  const text = `${JSON.stringify({ publicKey: pair.publicKey, privateKey: pair.privateKey.reveal() })}\n`;
  const unwritable = (e: FileFailure): { vapid: Vapid; source: VapidSource } => {
    logger.warn("push.vapid_key_unwritable", { path, step: e.step, code: e.code });
    return found("ephemeral", pair, o.subject, logger);
  };
  if (!corrupt) {
    const created = fs.create(path, text);
    if (!created.ok) return unwritable(created.error);
    if (created.value === "created") return found("generated", pair, o.subject, logger);
    // Another process created the file first: its pair stands.
    const theirs = stored();
    if (theirs !== undefined) return found("store", secretPair(theirs), o.subject, logger);
    logger.warn("push.vapid_key_corrupt", { path });
  }
  const written = fs.write(path, text);
  if (!written.ok) return unwritable(written.error);
  // A process that replaced the file after this one wins: read back what stands.
  const standing = stored();
  if (standing !== undefined && standing.publicKey !== pair.publicKey)
    return found("store", secretPair(standing), o.subject, logger);
  return found("generated", pair, o.subject, logger);
}

/** Whether the public key is the private key's: derived on P-256 and compared. */
function isMatchingPair(k: KeyPair): boolean {
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(k.privateKey, "base64url"));
    return ecdh.getPublicKey().toString("base64url") === k.publicKey;
  } catch {
    // setPrivateKey refuses a scalar outside the curve's order.
    return false;
  }
}

const secretPair = (k: KeyPair): { publicKey: string; privateKey: Secret } => ({
  publicKey: k.publicKey,
  privateKey: new Secret(k.privateKey),
});

function fresh(generate: () => KeyPair): { publicKey: string; privateKey: Secret } {
  const k = generate();
  if (!isVapidPublicKey(k.publicKey) || !isVapidPrivateKey(k.privateKey) || !isMatchingPair(k))
    throw new InvariantError("resolveVapid: generate returned a malformed key pair");
  return secretPair(k);
}

function found(
  source: VapidSource,
  k: { publicKey: string; privateKey: Secret },
  subject: string,
  logger: Logger,
): { vapid: Vapid; source: VapidSource } {
  logger.info("push.vapid", { source });
  return { vapid: { publicKey: k.publicKey, privateKey: k.privateKey, subject }, source };
}

/** The pair in a key file, or undefined when it is not JSON, malformed, or the keys do not match. */
function parseKeyFile(text: string): KeyPair | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null) return undefined;
  const publicKey: unknown = Reflect.get(v, "publicKey");
  const privateKey: unknown = Reflect.get(v, "privateKey");
  if (typeof publicKey !== "string" || typeof privateKey !== "string") return undefined;
  if (!isVapidPublicKey(publicKey) || !isVapidPrivateKey(privateKey)) return undefined;
  if (!isMatchingPair({ publicKey, privateKey })) return undefined;
  return { publicKey, privateKey };
}
