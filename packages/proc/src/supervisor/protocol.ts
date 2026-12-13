// What the supervisor and its callers share: the session's files under <stateDir>/sessions, the request
// and reply shapes, and the line framing on the session socket (one JSON object per line).
import { createHash } from "node:crypto";
import type { Socket } from "node:net";
import { join } from "node:path";
import type { Json } from "@keel-kit/base";
import { keySegment } from "@keel-kit/base/paths";
import { z } from "zod";
import { type Claim, claimSchema, type OwnedRecord, ownedRecordSchema } from "../claims.ts";
import { LineSplitter } from "../lines.ts";

/** A command the supervisor starts in a group of its own, under a persistent group leader. */
export interface LaunchSpec {
  /** Names the process claim in reports and logs; never the command line. */
  name: string;
  cmd: string;
  args: readonly string[];
  cwd?: string;
  /** The command's whole environment. */
  env: Record<string, string>;
  /** Where stdout and stderr go (appended, 0600). Default `<stateDir>/sessions/<session>.logs/<name>.log`. */
  logFile?: string;
}

/** A request on the session socket; Supervisor's methods are each one of these. */
export type SupervisorRequest =
  | { op: "launch"; launch: LaunchSpec }
  | { op: "claim"; claim: Claim<string> }
  | { op: "touch" }
  | { op: "hold"; type: string; resource: string }
  | { op: "disarm" }
  | { op: "cleanup" }
  | { op: "status" }
  /** Runs the handler `name` exported by the supervisor's module, in the supervisor process. */
  | { op: "call"; name: string; args?: Json };

/** The internal request the starting call sends first: closing this connection before disarm means cleanup. */
export type WireRequest = (SupervisorRequest | { op: "arm" }) & { id: number };

export type WireReply =
  | { id: number; ok: true; value: Json }
  | { id: number; ok: false; error: { kind: string; message: string; details?: Json } };

const json: z.ZodType<Json> = z.json();

const launchSchema: z.ZodType<LaunchSpec> = z.object({
  name: z.string(),
  cmd: z.string(),
  args: z.array(z.string()),
  cwd: z.string().exactOptional(),
  env: z.record(z.string(), z.string()),
  logFile: z.string().exactOptional(),
});

const requestUnion = z.discriminatedUnion("op", [
  z.object({ op: z.literal("arm") }),
  z.object({ op: z.literal("launch"), launch: launchSchema }),
  z.object({ op: z.literal("claim"), claim: claimSchema }),
  z.object({ op: z.literal("touch") }),
  z.object({ op: z.literal("hold"), type: z.string(), resource: z.string() }),
  z.object({ op: z.literal("disarm") }),
  z.object({ op: z.literal("cleanup") }),
  z.object({ op: z.literal("status") }),
  z.object({ op: z.literal("call"), name: z.string(), args: json.exactOptional() }),
]);

export const wireRequestSchema: z.ZodType<WireRequest> = requestUnion.and(
  z.object({ id: z.number() }),
);

/** Every op the supervisor answers, read from the request schema. */
const OPS: ReadonlySet<string> = new Set(requestUnion.options.map((o) => o.shape.op.value));

export const wireReplySchema: z.ZodType<WireReply> = z.union([
  z.object({ id: z.number(), ok: z.literal(true), value: json }),
  z.object({
    id: z.number(),
    ok: z.literal(false),
    error: z.object({ kind: z.string(), message: z.string(), details: json.exactOptional() }),
  }),
]);

/**
 * The `invalid` reply to a line that is not a request the supervisor takes but carries a numeric id, so the
 * caller's promise settles: an unknown op, or a known op whose fields are missing or of the wrong shape.
 * Undefined for a line that is not JSON or has no numeric id, which no caller is waiting on.
 */
export function refusal(line: string): WireReply | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const id: unknown = Reflect.get(value, "id");
  if (typeof id !== "number") return undefined;
  const op: unknown = Reflect.get(value, "op");
  const known = typeof op === "string" && OPS.has(op);
  const message = known
    ? `a "${op}" request with missing or malformed fields`
    : `unknown request op ${JSON.stringify(op ?? null)}; the ops are ${[...OPS].filter((o) => o !== "arm").join(", ")}`;
  return { id, ok: false, error: { kind: "invalid", message } };
}

/** Parses one line as T; undefined when it is not JSON or not of that shape. */
export function parseLine<T>(line: string, schema: z.ZodType<T>): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The supervisor's start configuration, written to its stdin. */
export interface SupervisorConfig {
  session: string;
  stateDir: string;
  ownerPid: number;
  ttlMs: number;
  keep: boolean;
  types: string[];
  module?: string;
  tickMs: number;
  graceMs: number;
}

export const supervisorConfigSchema: z.ZodType<SupervisorConfig> = z.object({
  session: z.string(),
  stateDir: z.string(),
  ownerPid: z.number().int().positive(),
  ttlMs: z.number().positive(),
  keep: z.boolean(),
  types: z.array(z.string()),
  module: z.string().exactOptional(),
  tickMs: z.number().positive(),
  graceMs: z.number().nonnegative(),
});

/** The longest unix socket path the platforms take (macOS sun_path is 104 bytes with its NUL). */
export const MAX_SOCKET_PATH = 103;

export interface SessionPaths {
  dir: string;
  record: string;
  lock: string;
  socket: string;
  log: string;
  logs: string;
}

/** Where sockets go when the state directory is too deep for sun_path: `/tmp/keel-<uid>`, 0700, ours. */
export function shortSocketDir(): string {
  return `/tmp/keel-${process.getuid?.() ?? "user"}`;
}

/**
 * Where a session's files live. The socket is `<dir>/<hash>.sock`, or, when that path is longer than
 * MAX_SOCKET_PATH, a socket named by a hash of the state directory and session in shortSocketDir().
 */
export function sessionPaths(stateDir: string, session: string): SessionPaths {
  const dir = join(stateDir, "sessions");
  const seg = keySegment(session);
  const hash = createHash("sha256").update(session, "utf8").digest("hex").slice(0, 16);
  const near = join(dir, `${hash}.sock`);
  const far = join(
    shortSocketDir(),
    `${createHash("sha256").update(`${stateDir}\0${session}`, "utf8").digest("hex").slice(0, 24)}.sock`,
  );
  return {
    dir,
    record: join(dir, `${seg}.json`),
    lock: join(dir, `${seg}.lock`),
    socket: Buffer.byteLength(near) <= MAX_SOCKET_PATH ? near : far,
    log: join(dir, `${seg}.log`),
    logs: join(dir, `${seg}.logs`),
  };
}

/** The session file: the ownership record and where its supervisor answers. */
export interface SessionFile<T extends string> {
  record: OwnedRecord<T>;
  supervisor: { pid: number; socket: string };
}

export const sessionFileSchema: z.ZodType<SessionFile<string>> = z.object({
  record: ownedRecordSchema,
  supervisor: z.object({ pid: z.number().int().positive(), socket: z.string() }),
});

/** Calls onLine with each complete line the socket receives; blank lines carry no message and are skipped. */
export function onLines(socket: Socket, onLine: (line: string) => void): void {
  const lines = new LineSplitter((line) => {
    if (line.trim() !== "") onLine(line);
  });
  socket.on("data", (chunk: Buffer) => {
    lines.push(chunk);
  });
}

export function writeLine(socket: Socket, value: unknown): void {
  if (!socket.destroyed) socket.write(`${JSON.stringify(value)}\n`);
}
