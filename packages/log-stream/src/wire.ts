// The wire: what a server sends a follower and what a follower asks for, versioned and closed.
import type { Json } from "@keel-kit/base";
import type { Change, Cursor, Frame, TypedBody } from "@keel-kit/event-log";
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/**
 * The wire version this package speaks. A follower names its own in every subscribe; the server answers
 * hello with the version it speaks to that follower, the lower of the two.
 */
export const WIRE_VERSION = 1;
/** The oldest follower wire version a server still serves; an older one is closed with wire_unsupported. */
export const MIN_WIRE_VERSION = 1;

/** The wire a server speaks to a follower that names `follower`: the lower of the two versions. */
export function negotiatedWire(follower: number): number {
  return Math.min(follower, WIRE_VERSION);
}

/**
 * Why the server restarted a follower: its epoch is not the scope's (`epoch`), its cursor is past the head
 * (`ahead`), below the pruned floor (`pruned`), or more than maxReplay behind (`behind`).
 */
export const RESET_REASONS: readonly ["behind", "ahead", "pruned", "epoch"] = [
  "behind",
  "ahead",
  "pruned",
  "epoch",
];
export type ResetReason = (typeof RESET_REASONS)[number];

/**
 * Why the server ended a subscription. `unavailable` is the only one a follower recovers from by
 * reconnecting: the server could not keep the subscription (too slow, scope reset, subscription limit).
 * `unauthorized` means the caller's credentials are missing or expired: the app refreshes them and follows
 * again from the cursor it holds; `forbidden` means the caller may not read the scope. `bad_scope` means
 * the scope is not one any log store can hold (event-log's nameProblem): empty, over MAX_NAME_BYTES bytes
 * in UTF-8, or holding U+0000 or a lone surrogate.
 */
export const CLOSE_REASONS: readonly [
  "unauthorized",
  "forbidden",
  "gone",
  "bad_cursor",
  "bad_scope",
  "unavailable",
  "revoked",
  "wire_unsupported",
] = [
  "unauthorized",
  "forbidden",
  "gone",
  "bad_cursor",
  "bad_scope",
  "unavailable",
  "revoked",
  "wire_unsupported",
];
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** Where a subscription starts: after a cursor, from nothing (null), or live only ("head"). */
export type From = Cursor | "head" | null;

export type ResetMessage = {
  t: "reset";
  reason: ResetReason;
  cursor: Cursor;
  replay: "full" | "none";
};

export type ServerMessage<B = TypedBody> =
  | { t: "hello"; wire: number }
  | { t: "replay"; epoch: string; changes: Change<B>[] }
  | { t: "caughtUp"; cursor: Cursor }
  | ({ t: "live" } & Frame<B>)
  | { t: "ephemeral"; body: B }
  | ResetMessage
  | { t: "closed"; reason: CloseReason };

export type ClientMessage =
  | { t: "subscribe"; sub: string; scope: string; from: From; wire: number; options?: Json }
  | { t: "unsubscribe"; sub: string };

const seq = z.number().int().nonnegative();
const cursorSchema = z.object({ epoch: z.string(), seq });
/** Bodies are checked for their type name only; their schemas belong to the registry that owns the type. */
const bodySchema = z.looseObject({ type: z.string() });
const jsonSchema: z.ZodType<Json> = z.json();

const entrySchema = z.object({
  seq,
  pos: seq,
  at: z.number(),
  v: z.number().int(),
  body: bodySchema,
  key: z.string().exactOptional(),
  rev: seq.exactOptional(),
  field: z.string().exactOptional(),
});
const changeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("entry"), entry: entrySchema }),
  z.object({
    kind: z.literal("delta"),
    key: z.string(),
    seq,
    at: z.number(),
    v: z.number().int(),
    rev: seq,
    field: z.string(),
    body: bodySchema,
  }),
]);

const serverSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hello"), wire: z.number().int() }),
  z.object({ t: z.literal("replay"), epoch: z.string(), changes: z.array(changeSchema) }),
  z.object({ t: z.literal("caughtUp"), cursor: cursorSchema }),
  z.object({
    t: z.literal("live"),
    epoch: z.string(),
    from: seq,
    head: seq,
    changes: z.array(changeSchema),
  }),
  z.object({ t: z.literal("ephemeral"), body: bodySchema }),
  z.object({
    t: z.literal("reset"),
    reason: z.enum(RESET_REASONS),
    cursor: cursorSchema,
    replay: z.enum(["full", "none"]),
  }),
  z.object({ t: z.literal("closed"), reason: z.enum(CLOSE_REASONS) }),
]);

/** The longest subscription id a server takes, in UTF-16 code units; a longer one is not answered. */
export const MAX_SUB_LENGTH = 256;

const fromSchema = z.union([cursorSchema, z.literal("head"), z.null()]);
const subSchema = z.string().min(1).max(MAX_SUB_LENGTH);
const clientSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("subscribe"),
    sub: subSchema,
    scope: z.string().min(1),
    from: fromSchema,
    wire: z.number().int(),
    options: jsonSchema.exactOptional(),
  }),
  z.object({ t: z.literal("unsubscribe"), sub: subSchema }),
]);

/** Parses one server message. A cursor's epoch is checked for its text form by whoever uses it. */
export const ServerMessageSchema: z.ZodType<ServerMessage> = serverSchema;
export const ClientMessageSchema: z.ZodType<ClientMessage> = clientSchema;

/**
 * The refusals of the stream and ingest endpoints. `malformed_json`, `invalid_body`, `body_too_large` and
 * `unavailable` carry the names http-guard gives the same refusals. `unavailable` (503) is a failure of the
 * server's own store, hub or authorize: the caller may try again. `bad_scope` (400) is a scope no log store
 * can hold, refused before authorize runs: the caller's mistake, never worth a retry.
 */
export const StreamFailures: Failures<{
  bad_cursor: {};
  bad_scope: {};
  unauthorized: {};
  forbidden: {};
  gone: {};
  body_too_large: {};
  malformed_json: {};
  invalid_body: { field?: string };
  wire_unsupported: {};
  unavailable: {};
}> = defineFailures({
  bad_cursor: z.object({}),
  bad_scope: z.object({}),
  unauthorized: z.object({}),
  forbidden: z.object({}),
  gone: z.object({}),
  body_too_large: z.object({}),
  malformed_json: z.object({}),
  invalid_body: z.object({ field: z.string().exactOptional() }),
  wire_unsupported: z.object({}),
  unavailable: z.object({}),
});
export type StreamFailure = FailureOf<typeof StreamFailures>;
