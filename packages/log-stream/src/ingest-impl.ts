// Cross-process ingest: a producer in another process pushes numbered batches of writes and ephemerals,
// and the handler lands each through the scope's sink, once.
import {
  type BackoffPolicy,
  backoffDelay,
  type Cancel,
  type Clock,
  type FetchLike,
  type Random,
  retry,
} from "@keel-kit/base";
import {
  checkWriteBody,
  createSink,
  type EventLog,
  isStorableText,
  MAX_NAME_BYTES,
  nameProblem,
  planWrites,
  type SinkOp,
  type TypedBody,
  unstorableTextAt,
  type Write,
  type WriteOutcome,
} from "@keel-kit/event-log";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, type FailureBase, InvariantError, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { checkBodyCap, errorResponse, readJsonBody, unavailableResponse } from "./http.ts";
import type { Authorize } from "./serve.ts";
import { type StreamFailure, StreamFailures } from "./wire.ts";

/** One pushed item: a write to land, or an ephemeral to publish in the server's process. */
export type IngestItem<B> = { write: Write<B> } | { publish: B };

/** The body of one ingest POST. Batches of one producer are numbered from 1; a retry keeps its number. */
export interface IngestBatch<B = TypedBody> {
  producerId: string;
  batch: number;
  items: IngestItem<B>[];
}

/**
 * The most UTF-8 bytes of a producerId or a key on the ingest wire: event-log's MAX_NAME_BYTES, what every
 * log store holds as a name.
 */
export const MAX_INGEST_NAME_BYTES: number = MAX_NAME_BYTES;

const encoder = new TextEncoder();
const utf8 = (s: string): number => encoder.encode(s).byteLength;

const NOT_STORABLE = "may not hold U+0000 or a lone surrogate";

/** A producerId or a key: event-log's name rule (nameProblem), refused with its own words. */
const nameSchema = z.string().superRefine((s, ctx) => {
  const problem = nameProblem(s);
  if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
});

/** Bodies are checked for their type name only; their schemas belong to the registry that owns the type. */
const bodySchema = z.looseObject({ type: z.string() });
/** A written body must also be one every store can hold. */
const writtenBodySchema = bodySchema.superRefine((body, ctx) => {
  const path = unstorableTextAt(body);
  if (path !== undefined)
    ctx.addIssue({ code: "custom", path, message: `a body string ${NOT_STORABLE}` });
});
const writeSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("append"), body: writtenBodySchema }),
  z.strictObject({ op: z.literal("upsert"), key: nameSchema, body: writtenBodySchema }),
  z.strictObject({
    op: z.literal("extend"),
    key: nameSchema,
    field: z.string().min(1).refine(isStorableText, NOT_STORABLE),
    body: writtenBodySchema,
  }),
  z.strictObject({ op: z.literal("remove"), key: nameSchema }),
]);
const itemSchema = z.union([
  z.strictObject({ write: writeSchema }),
  z.strictObject({ publish: bodySchema }),
]);
const batchSchema = z.strictObject({
  producerId: nameSchema,
  batch: z.number().int().positive(),
  items: z.array(itemSchema),
});
export const IngestBatchSchema: z.ZodType<IngestBatch> = batchSchema;

/** The answer of a landed or duplicate batch. */
export interface IngestAccepted {
  status: "landed" | "duplicate";
}

/** Decides whether the caller of an ingest request may push as `producerId` into the scope. */
export type AuthorizeProducer = (a: {
  scope: string;
  producerId: string;
  request: Request;
}) => Promise<Result<void, StreamFailure>>;

export interface IngestOptions {
  log: EventLog;
  scope: string;
  request: Request;
  authorize: Authorize;
  /**
   * Binds the batch's producerId to the authenticated caller. The store numbers batches per producer, so
   * a caller that may push as another producer can claim its batch numbers and turn its writes into
   * duplicates: refuse a producerId the caller does not own (for example one not derived from its session).
   */
  authorizeProducer: AuthorizeProducer;
  /**
   * The versionOf the log's store was given (composeVersionOf of the app's registries): each write's type
   * is checked before anything is applied, so a type the log refuses answers 400 and nothing is published.
   */
  versionOf(body: TypedBody): number;
  /** A finite whole number from 0, or InvariantError. */
  maxBodyBytes: number;
  logger?: Logger;
}

/** Why the batch is refused before anything is applied: the invalid_body field and message, or undefined. */
function refusedWrites(
  items: readonly IngestItem<TypedBody>[],
  versionOf: (b: TypedBody) => number,
): { field: string; message: string } | undefined {
  for (const [i, item] of items.entries()) {
    if (!("write" in item) || item.write.op === "remove") continue;
    try {
      checkWriteBody(item.write.body, versionOf);
    } catch {
      return {
        field: `items.${i}.write.body.type`,
        message: "the batch holds a body type the log refuses",
      };
    }
  }
  // event-log's writer rules, run on nothing stored: what no stored entry can make valid is refused here
  // (an extend whose body lacks its field as text, an upsert then an extend of a field that holds no text).
  const at: number[] = [];
  const writes: Write[] = [];
  for (const [i, item] of items.entries())
    if ("write" in item) {
      at.push(i);
      writes.push(item.write);
    }
  const plan = (ws: readonly Write[]): string | undefined => {
    try {
      planWrites({
        writes: ws,
        held: () => undefined,
        pruned: () => undefined,
        seq: 0,
        at: 0,
        versionOf,
      });
      return undefined;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  for (const [j, w] of writes.entries()) {
    const message = plan([w]);
    if (message !== undefined) return { field: `items.${at[j]}.write`, message };
  }
  const message = plan(writes);
  return message === undefined ? undefined : { field: "items", message };
}

/**
 * Lands one pushed batch. Order: authorize (401 or 403), the size cap (413 body_too_large, also without a
 * Content-Length), JSON (400 malformed_json), the batch schema (400 invalid_body with the field), the
 * producer's owner (authorizeProducer: 401 or 403), every write's type (400 invalid_body for a reserved or
 * unregistered type, before anything is published), then `createSink(log, scope).apply(ops, { producer })`:
 * writes as their ops, ephemerals as publish ops, so a retried batch is a duplicate and publishes nothing
 * again. 200 for landed or duplicate, 410 gone for a dropped scope. An authorize or store that throws
 * answers 503 unavailable, which the pusher retries.
 */
export async function ingestResponse(o: IngestOptions): Promise<Response> {
  checkBodyCap(o.maxBodyBytes);
  const { log, scope, request } = o;
  const logger = (o.logger ?? noopLogger).child({ scope });
  const guarded = async (
    what: string,
    fn: () => Promise<Result<void, StreamFailure>>,
  ): Promise<Response | undefined> => {
    try {
      const r = await fn();
      return r.ok ? undefined : errorResponse(r.error);
    } catch (e) {
      logger.error("log_stream.ingest_authorize_failed", { what, err: e });
      return unavailableResponse();
    }
  };
  const refused = await guarded("authorize", () => o.authorize({ scope, request }));
  if (refused !== undefined) return refused;
  // http-guard's readJson owns the capped read, the parse and the field path of a schema misfit.
  const read = await readJsonBody(request, o.maxBodyBytes, batchSchema, "an ingest batch");
  if (!read.ok) return errorResponse(read.error);
  const { producerId, batch, items } = read.value;
  const notOwner = await guarded("authorizeProducer", () =>
    o.authorizeProducer({ scope, producerId, request }),
  );
  if (notOwner !== undefined) return notOwner;
  const refusal = refusedWrites(items, (b) => o.versionOf(b));
  if (refusal !== undefined)
    return errorResponse(
      StreamFailures.make("invalid_body", refusal.message, { field: refusal.field }),
    );
  const ops: SinkOp<TypedBody>[] = items.map((i) =>
    "write" in i ? i.write : { op: "publish", body: i.publish },
  );
  let outcome: WriteOutcome;
  try {
    outcome = await createSink(log, scope).apply(ops, { producer: { id: producerId, batch } });
  } catch (e) {
    // The writes were checked above against everything a batch decides on its own; what is thrown now is
    // the server's own failure, or a stored entry that refuses the batch (see the README).
    logger.error("log_stream.ingest_apply_failed", { err: e });
    return unavailableResponse();
  }
  if (outcome.status === "scope_gone")
    return errorResponse(StreamFailures.make("gone", "the scope was dropped"));
  const accepted: IngestAccepted = { status: outcome.status };
  return Response.json(accepted, { status: 200, headers: { "cache-control": "no-store" } });
}

export interface PusherOptions {
  /** The ingest endpoint of the scope. */
  url: string;
  scope: string;
  /** Unique per pusher instance (a turn or session id): batch numbers start at 1. */
  producerId: string;
  fetch: FetchLike;
  headers?(): Record<string, string>;
  clock: Clock;
  random: Random;
  backoff: BackoffPolicy;
  /** How long the first item of a batch waits for others. */
  batchMs: number;
  /** After this long without a POST, an empty batch tells the server the producer is alive. */
  quietMs: number;
  /** The most UTF-8 bytes of items one POST carries (always at least one item). */
  maxBatchBytes: number;
  /** Past this many buffered bytes, the oldest ephemerals are dropped; writes never are. */
  maxBufferBytes: number;
  /**
   * Items dropped, with why: ephemerals past maxBufferBytes (`overflow`), a batch the server refused as
   * malformed (`refused`: 400, 413 or another 4xx it will never take), everything once the scope is gone
   * (`gone`), or what was still unsent when stop() ended or was pushed after it (`stopped`).
   */
  onDropped?(n: number, why: DropReason): void;
  logger?: Logger;
}

export const DROP_REASONS: readonly ["overflow", "refused", "gone", "stopped"] = [
  "overflow",
  "refused",
  "gone",
  "stopped",
];
export type DropReason = (typeof DROP_REASONS)[number];

export interface Pusher<B> {
  push(i: IngestItem<B>): void;
  /**
   * Sends everything buffered and resolves once it was answered, or once a batch spent its retries (it
   * stays first, with its number, for a later round).
   */
  flush(): Promise<void>;
  /**
   * Flushes, then stops every timer. Whatever is still unsent then (a batch whose retries were spent and
   * everything behind it) is reported through onDropped as `stopped`, writes included; later pushes are
   * dropped the same way. Bound it with withTimeout at shutdown; the report follows when the flush ends.
   */
  stop(): Promise<void>;
}

interface Buffered<B> {
  readonly item: IngestItem<B>;
  readonly bytes: number;
}

interface SendFailure extends FailureBase<"unreachable" | "server_error" | "unauthorized"> {
  readonly retryAfterMs?: number;
}

type Answer = "accepted" | "refused" | "gone";

/** Retry-After in seconds as ms; undefined when absent or not a whole number. */
function retryAfterMs(response: Response): number | undefined {
  const v = response.headers.get("retry-after");
  return v !== null && /^[0-9]{1,6}$/.test(v) ? Number(v) * 1_000 : undefined;
}

/** Statuses worth sending the same batch again for: the caller's token may be refreshed (401, 403), or the server is busy or failing. */
function retryable(status: number): boolean {
  return status === 401 || status === 403 || status === 408 || status === 429 || status >= 500;
}

/**
 * Pushes items to another process's ingest endpoint in numbered batches: one POST in flight, each sent
 * through base retry under `backoff` with its number kept. Network failures, 401 and 403 (headers() may
 * hand a fresh token), 408, 429 and 5xx are retried, honouring Retry-After; 410 stops the pusher; a batch
 * refused as malformed (another 4xx) is dropped and reported. A batch whose retries are spent stays first
 * and is sent again in a later round, after the policy's curve continued past its attempts (capped at
 * maxMs), so a server that keeps failing is not hit every batchMs. Items of one batch land through the
 * sink: its writes as one frame, then its ephemerals, except ephemerals pushed before the batch's first
 * write, which go out first. Writes are dropped only when the server refuses them for good,
 * the scope is gone, or stop() ends with them unsent, and always through onDropped.
 */
export function createPusher<B>(o: PusherOptions): Pusher<B> {
  for (const [name, v] of [
    ["batchMs", o.batchMs],
    ["maxBatchBytes", o.maxBatchBytes],
    ["maxBufferBytes", o.maxBufferBytes],
  ] as const)
    if (!(v >= 0) || !Number.isFinite(v))
      throw new InvariantError(`${name} ${v} must be finite and from 0`);
  if (!(o.quietMs > 0))
    throw new InvariantError(`quietMs ${o.quietMs} must be positive (Infinity: never)`);
  const logger = (o.logger ?? noopLogger).child({ scope: o.scope, producerId: o.producerId });
  const buffer: Buffered<B>[] = [];
  /** Ephemerals in the buffer, so a buffer of writes only is not scanned on every push. */
  let ephemerals = 0;
  const isEphemeral = (b: Buffered<B>): boolean => "publish" in b.item;
  let bufferBytes = 0;
  let lastBatch = 0;
  /** A taken batch not yet answered; it keeps its number until it is. */
  let held: { batch: number; items: Buffered<B>[] } | undefined;
  let inflight: Promise<void> | undefined;
  let tick: Cancel | undefined;
  let quiet: Cancel | undefined;
  let stopped = false;
  let gone = false;
  /** The batch whose retries the last pump spent, if any. */
  let spent: number | undefined;
  /** Rounds in a row whose retries were spent; reset once a batch is answered. */
  let spentRounds = 0;
  const { maxAttempts, ...unbounded } = o.backoff;
  /**
   * The wait before the next round: batchMs, or after spent rounds the policy's curve continued past its
   * own attempts (up to maxMs), so a server that keeps failing is not hit again every batchMs.
   */
  const roundDelay = (): number =>
    spentRounds === 0
      ? o.batchMs
      : Math.max(
          o.batchMs,
          backoffDelay(unbounded, (maxAttempts ?? 1) + spentRounds - 1, o.random) ?? 0,
        );

  const dropped = (n: number, why: DropReason): void => {
    if (n === 0) return;
    logger.warn("log_stream.ingest_dropped", { n, why });
    try {
      o.onDropped?.(n, why);
    } catch (e) {
      logger.error("log_stream.on_dropped_failed", { err: e });
    }
  };

  const armQuiet = (): void => {
    quiet?.();
    quiet = undefined;
    if (stopped || gone) return;
    quiet = o.clock.setTimeout(() => {
      quiet = undefined;
      if (buffer.length === 0 && held === undefined && inflight === undefined) {
        held = { batch: ++lastBatch, items: [] };
        void pump();
      }
    }, o.quietMs);
  };

  const post = async (
    batch: number,
    items: readonly Buffered<B>[],
  ): Promise<Result<Answer, SendFailure>> => {
    const body: IngestBatch<B> = {
      producerId: o.producerId,
      batch,
      items: items.map((b) => b.item),
    };
    let response: Response;
    try {
      response = await o.fetch(o.url, {
        method: "POST",
        headers: { ...o.headers?.(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (e) {
      logger.debug("log_stream.ingest_unreachable", { err: e });
      return err({ kind: "unreachable", message: "the ingest endpoint did not answer" });
    }
    await response.body?.cancel().catch(() => {});
    if (response.ok) return ok("accepted");
    if (response.status === 410) return ok("gone");
    if (retryable(response.status)) {
      const after = retryAfterMs(response);
      return err({
        kind: response.status === 401 || response.status === 403 ? "unauthorized" : "server_error",
        message: `the ingest endpoint answered ${response.status}`,
        ...(after === undefined ? {} : { retryAfterMs: after }),
      });
    }
    logger.warn("log_stream.ingest_refused", { status: response.status, batch });
    return ok("refused");
  };

  const take = (): void => {
    if (held !== undefined || buffer.length === 0) return;
    const items: Buffered<B>[] = [];
    let bytes = 0;
    while (buffer.length > 0) {
      const next = buffer[0];
      if (next === undefined || (items.length > 0 && bytes + next.bytes > o.maxBatchBytes)) break;
      buffer.shift();
      if (isEphemeral(next)) ephemerals -= 1;
      bufferBytes -= next.bytes;
      bytes += next.bytes;
      items.push(next);
    }
    held = { batch: ++lastBatch, items };
  };

  const pump = (): Promise<void> => {
    if (inflight !== undefined) return inflight;
    tick?.();
    tick = undefined;
    inflight = (async () => {
      for (take(); held !== undefined && !gone; take()) {
        const { batch, items } = held;
        const r = await retry(() => post(batch, items), {
          policy: o.backoff,
          clock: o.clock,
          random: o.random,
          shouldRetry: (f) => (f.retryAfterMs === undefined ? true : { delayMs: f.retryAfterMs }),
        });
        if (!r.ok) {
          // Retries spent: the batch stays first, with its number, for the next tick.
          logger.warn("log_stream.ingest_retry_spent", { batch });
          spent = batch;
          spentRounds += 1;
          return;
        }
        spentRounds = 0;
        held = undefined;
        if (r.value === "refused") dropped(items.length, "refused");
        if (r.value === "gone") {
          gone = true;
          dropped(items.length + buffer.length, "gone");
          buffer.length = 0;
          ephemerals = 0;
          bufferBytes = 0;
        }
      }
    })().finally(() => {
      inflight = undefined;
      armQuiet();
      if (!gone && (held !== undefined || buffer.length > 0)) schedule();
    });
    return inflight;
  };

  const schedule = (): void => {
    if (tick !== undefined || inflight !== undefined || stopped || gone) return;
    tick = o.clock.setTimeout(() => {
      tick = undefined;
      void pump();
    }, roundDelay());
  };

  const busy = (): boolean =>
    !gone && (inflight !== undefined || held !== undefined || buffer.length > 0);
  const flush = async (): Promise<void> => {
    for (;;) {
      if (!busy()) return;
      spent = undefined;
      await pump();
      // A batch whose retries were spent is still held: return instead of spinning.
      if (spent !== undefined) return;
    }
  };

  armQuiet();

  return {
    push(i) {
      if (stopped || gone) return dropped(1, stopped ? "stopped" : "gone");
      const bytes = utf8(JSON.stringify(i));
      const entry: Buffered<B> = { item: i, bytes };
      buffer.push(entry);
      bufferBytes += bytes;
      if (isEphemeral(entry)) ephemerals += 1;
      let lost = 0;
      while (bufferBytes > o.maxBufferBytes && ephemerals > 0) {
        const at = buffer.findIndex(isEphemeral);
        if (at === -1) break;
        const [lostItem] = buffer.splice(at, 1);
        bufferBytes -= lostItem?.bytes ?? 0;
        ephemerals -= 1;
        lost += 1;
      }
      dropped(lost, "overflow");
      schedule();
    },
    flush,
    async stop() {
      if (stopped) return;
      await flush();
      if (stopped) return;
      stopped = true;
      tick?.();
      quiet?.();
      tick = undefined;
      quiet = undefined;
      if (gone) return;
      // Retries spent: report what will never be sent instead of losing it silently.
      const unsent = (held?.items.length ?? 0) + buffer.length;
      held = undefined;
      buffer.length = 0;
      ephemerals = 0;
      bufferBytes = 0;
      dropped(unsent, "stopped");
    },
  };
}
