import {
  type AgentEventBody,
  type AnswerDecision,
  AnswerDecisionSchema,
  type AskLimits,
  checkDecision,
  type DecidedBy,
  DecidedBySchema,
  type InprocTool,
  type Question,
  QuestionSchema,
  type SendCommand,
  SendCommandSchema,
} from "@keel-kit/agent-contract";
import type { IdSource, Json } from "@keel-kit/base";
import { defineEventTypes, type EventTypeRegistry, type Sink } from "@keel-kit/event-log";
import type { LogRow } from "@keel-kit/event-log/feed";
import type { Logger } from "@keel-kit/log";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import {
  answerForModel,
  askInputJsonSchema,
  askRequest,
  parseAsk,
  type RefusalTexts,
  refusalMessage,
} from "./index.ts";

interface Posted {
  type: "ask.posted";
  askId: string;
  questions: Question[];
  allowOther: boolean;
  title?: string;
}
interface Closed {
  type: "ask.closed";
  askId: string;
  how: "answered" | "cancelled" | "superseded";
  decision?: AnswerDecision;
  by: DecidedBy;
  actor?: string;
}
export type AskEventBody = Posted | Closed;
export interface OpenAsk extends Omit<Posted, "type"> {
  postedSeq: number;
}
const id = z.string().min(1);
type AskSchemas = { "ask.posted": z.ZodType<Posted>; "ask.closed": z.ZodType<Closed> };
export const askEventTypes: EventTypeRegistry<AskSchemas> = defineEventTypes<AskSchemas>({
  prefix: "ask.",
  version: 1,
  types: {
    "ask.posted": z.object({
      type: z.literal("ask.posted"),
      askId: id,
      questions: z
        .array(QuestionSchema)
        .min(1)
        .refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length),
      allowOther: z.boolean(),
      title: z.string().exactOptional(),
    }),
    "ask.closed": z.object({
      type: z.literal("ask.closed"),
      askId: id,
      how: z.enum(["answered", "cancelled", "superseded"]),
      decision: AnswerDecisionSchema.exactOptional(),
      by: DecidedBySchema,
      actor: z.string().exactOptional(),
    }),
  },
});

interface Destination {
  sinkFor(key: string): Sink<AskEventBody>;
}
export interface SuspendingAskOptions extends Destination {
  name: string;
  description: string;
  limits: AskLimits;
  texts: RefusalTexts;
  note: string;
  ids: IdSource;
  keyOf(ctx: { context?: Record<string, Json> }): string;
  allowOther?: boolean;
  title?: string;
}
export function suspendingAskTool(o: SuspendingAskOptions): InprocTool {
  const allowOther = o.allowOther ?? true;
  const limits = allowOther
    ? o.limits
    : { ...o.limits, optionsMin: Math.max(1, o.limits.optionsMin) };
  return {
    name: o.name,
    description: o.description,
    inputSchema: askInputJsonSchema(limits),
    async run(input, ctx) {
      const parsed = parseAsk(input, limits);
      if (!parsed.ok) return { isError: true, content: refusalMessage(parsed.error, o.texts) };
      const failed = { isError: true, content: "Could not post the question" };
      if (ctx.signal.aborted) return failed;
      try {
        const result = await o.sinkFor(o.keyOf(ctx)).write([
          {
            type: "ask.posted",
            askId: o.ids.next(),
            questions: parsed.value.map((q) => ({ ...q, allowOther })),
            allowOther,
            ...(o.title === undefined ? {} : { title: o.title }),
          },
        ]);
        return result.status === "landed" ? { content: o.note } : failed;
      } catch {
        return failed;
      }
    },
  };
}

export function openAsks(rows: readonly LogRow<unknown>[]): ReadonlyMap<string, OpenAsk> {
  const open = new Map<string, OpenAsk>();
  for (const row of rows) {
    const event = askEventTypes.parseStoredBody(row.body, row.v);
    if (!event.ok) continue;
    const b = event.value;
    if (b.type === "ask.closed") open.delete(b.askId);
    else {
      open.clear();
      const { type: _, ...ask } = b;
      open.set(b.askId, { ...ask, postedSeq: row.seq });
    }
  }
  return open;
}

export const AnswerFailures: Failures<{ unknown_ask: {}; invalid_answer: { reason: string } }> =
  defineFailures({
    unknown_ask: z.object({}),
    invalid_answer: z.object({ reason: z.string() }),
  });
export type AnswerFailure = FailureOf<typeof AnswerFailures>;
export function answerSend(
  ask: OpenAsk | undefined,
  d: AnswerDecision,
  o: { clientId: string; actor?: string; frame(answer: Json): string },
): Result<{ send: SendCommand }, AnswerFailure> {
  if (!ask) return err(AnswerFailures.make("unknown_ask", "Question is no longer open"));
  const invalid = (reason: string) =>
    err(AnswerFailures.make("invalid_answer", "Invalid answer", { reason }));
  const checked = checkDecision(
    askRequest(ask.askId, ask.questions, { allowOther: ask.allowOther }),
    d,
  );
  if (!checked.ok) return invalid(checked.error.kind);
  if (checked.value.kind !== "answer") return invalid("wrong_kind");
  const send = SendCommandSchema.safeParse({
    op: "send",
    clientId: o.clientId,
    content: [{ type: "text", text: o.frame(answerForModel(ask.questions, checked.value)) }],
    meta: {
      askId: ask.askId,
      askAnswer: checked.value,
      ...(o.actor === undefined ? {} : { actor: o.actor }),
    },
  });
  return send.success ? ok({ send: send.data }) : invalid("invalid_send");
}

export function askCloser(
  o: Destination & { logger?: Logger },
): (key: string, bodies: readonly AgentEventBody[]) => Promise<void> {
  return async (key, bodies) => {
    for (const b of bodies) {
      if (b.type !== "item_open" || b.kind !== "prompt" || !b.meta) continue;
      const { askId, askAnswer, actor } = b.meta;
      if (typeof askId !== "string" || !askId) continue;
      const decision = AnswerDecisionSchema.safeParse(askAnswer);
      if (!decision.success) continue;
      try {
        const result = await o.sinkFor(key).write([
          {
            type: "ask.closed",
            askId,
            decision: decision.data,
            by: "person",
            how: "answered",
            ...(typeof actor === "string" ? { actor } : {}),
          },
        ]);
        if (result.status !== "landed")
          o.logger?.warn("ask.close_failed", { key, askId, status: result.status });
      } catch (error) {
        o.logger?.error("ask.close_failed", { key, askId, err: error });
        throw error;
      }
    }
  };
}
