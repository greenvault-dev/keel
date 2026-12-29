// The data shapes of the vocabulary: parts, tools, questions, requests, decisions, settings and commands.
// Each type is written out (isolatedDeclarations) and its schema is annotated with it.
import type { Json } from "@keel-kit/base";
import { nameProblem, unstorableTextAt } from "@keel-kit/event-log";
import { z } from "zod";
import {
  type AllowScope,
  AllowScopeSchema,
  type ImageMediaType,
  ImageMediaTypeSchema,
  type NoticeKind,
  NoticeKindSchema,
  type Offered,
  OfferedSchema,
  type RequestKind,
  RequestKindSchema,
  type Risk,
  RiskSchema,
  type ToolFamily,
  ToolFamilySchema,
} from "./sets.ts";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * `v` with every property whose value is undefined left out, at any depth, as JSON leaves it out. A
 * plain object is copied only where something is left out, keeping a `__proto__` key as an own property;
 * anything else (an array's undefined element, a function, a class instance) stays as it is.
 */
function withoutUndefined(v: unknown): unknown {
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x: unknown) => {
      const y = withoutUndefined(x);
      if (y !== x) changed = true;
      return y;
    });
    return changed ? out : v;
  }
  if (!isPlainObject(v)) return v;
  let changed = false;
  const kept: [string, unknown][] = [];
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined) {
      changed = true;
      continue;
    }
    const y = withoutUndefined(x);
    if (y !== x) changed = true;
    kept.push([k, y]);
  }
  return changed ? Object.fromEntries(kept) : v;
}

/**
 * The schema of a value that enters from the caller's code: an optional field set to undefined reads as
 * absent, so `{ resume: savedHandle }` with nothing saved is a spec without resume, under every
 * TypeScript setting. The parsed copy leaves such fields out. Not exported from the root.
 */
export function absentUndefined<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return z.preprocess(withoutUndefined, schema);
}

/**
 * event-log's storable-text rule on every string and property name of what `schema` passes, so it can be
 * written to the log as it is. Not exported from the root.
 */
export function storableText<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return schema.superRefine((v, ctx) => {
    const path = unstorableTextAt(v);
    if (path !== undefined)
      ctx.addIssue({
        code: "custom",
        path,
        message: `${showPath(path) || "the value"} holds U+0000 or a lone surrogate, which the event log cannot store`,
      });
  });
}

/** A surrogate without its other half. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;
const escape = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;

/**
 * A path for a message, as `a.b.0`, with U+0000 and each lone surrogate in a property name written as an
 * escape (`\u0000`, `\ud800`), so a message that names a property the log cannot store can itself be
 * logged and shown. Not exported from the root.
 */
export function showPath(path: readonly PropertyKey[]): string {
  return path
    .map((p) =>
      typeof p === "string"
        ? p.replaceAll("\u0000", escape).replace(LONE_SURROGATE, escape)
        : String(p),
    )
    .join(".");
}

/** Any JSON value. Json itself is base's; zod 4 supplies the schema. Not exported from the root. */
export const JsonSchema: z.ZodType<Json> = z.json();
/**
 * A record keyed by identifiers (server names, question ids, variable names). zod drops an own `__proto__`
 * key without a word, so the parsed copy and the caller's object would disagree; this refuses it instead.
 * Not exported from the root.
 */
export function idRecord<V>(value: z.ZodType<V>): z.ZodType<Record<string, V>> {
  return z
    .unknown()
    .superRefine((v, ctx) => {
      if (typeof v === "object" && v !== null && Object.hasOwn(v, "__proto__"))
        ctx.addIssue({ code: "custom", message: "the key __proto__ is not allowed" });
    })
    .pipe(z.record(z.string(), value));
}

/** The path of the first own `__proto__` key in `v`, at any depth, or undefined when it has none. */
function protoKeyPath(v: unknown, path: PropertyKey[] = []): PropertyKey[] | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  if (!Array.isArray(v) && Object.hasOwn(v, "__proto__")) return [...path, "__proto__"];
  for (const [k, x] of Object.entries(v)) {
    const found = protoKeyPath(x, [...path, Array.isArray(v) ? Number(k) : k]);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * A JSON object keyed by string, as meta, context and enrich data are. These are the caller's own records,
 * kept verbatim, so a `__proto__` key at any depth is refused rather than dropped (zod's record and json
 * schemas drop it without a word). Not exported from the root.
 */
export const JsonRecordSchema: z.ZodType<Record<string, Json>> = z
  .unknown()
  .superRefine((v, ctx) => {
    const path = protoKeyPath(v);
    if (path !== undefined)
      ctx.addIssue({ code: "custom", path, message: "the key __proto__ is not allowed" });
  })
  .pipe(z.record(z.string(), JsonSchema));

const count = z.number().int().nonnegative();

/**
 * Token counts of a turn or a model step. `inputTokens` excludes cache reads and cache writes, which are
 * counted on their own; reasoning tokens are part of `outputTokens`. `contextTokens` is the size of the
 * context window in use after the step. A count the backend does not report is absent, never 0.
 */
export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextTokens?: number;
}
export const UsageSchema: z.ZodType<Usage> = z.object({
  inputTokens: count.exactOptional(),
  outputTokens: count.exactOptional(),
  cacheReadTokens: count.exactOptional(),
  cacheWriteTokens: count.exactOptional(),
  contextTokens: count.exactOptional(),
});

/** Sum reported token counts. The context size is a snapshot, so keep its last report. */
export function addUsage(total: Usage, step: Usage): Usage {
  const next = { ...total };
  for (const key of [
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
  ] as const) {
    const n = step[key];
    if (n !== undefined) next[key] = (total[key] ?? 0) + n;
  }
  if (step.contextTokens !== undefined) next.contextTokens = step.contextTokens;
  return next;
}

/** One piece of message content. Images travel inline as base64 (standard alphabet, padded), never empty. */
export type Part =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: ImageMediaType; data: string };
const textPart = z.object({ type: z.literal("text"), text: z.string() });
const imagePart = z.object({
  type: z.literal("image"),
  mediaType: ImageMediaTypeSchema,
  data: z.base64().min(1),
});
export const PartSchema: z.ZodType<Part> = z.discriminatedUnion("type", [textPart, imagePart]);

/** A tool as a catalog lists it. */
export interface ToolRef {
  name: string;
  family: ToolFamily;
}
export const ToolRefSchema: z.ZodType<ToolRef> = z.object({
  name: z.string().min(1),
  family: ToolFamilySchema,
});

/** Picks tools by exact name, by family, or every tool of one MCP server. */
export type ToolSelector = { name: string } | { family: ToolFamily } | { mcpServer: string };
export const ToolSelectorSchema: z.ZodType<ToolSelector> = z.union([
  z.strictObject({ name: z.string().min(1) }),
  z.strictObject({ family: ToolFamilySchema }),
  z.strictObject({ mcpServer: z.string().min(1) }),
]);

/** One call of a tool. `server` names the MCP server of an `mcp` tool. */
export interface ToolCall {
  name: string;
  family: ToolFamily;
  input: Json;
  server?: string;
  /** What the app calls its tool, for a person to read. Never words of the model or of a connected server. */
  title?: string;
}
export const ToolCallSchema: z.ZodType<ToolCall> = z.object({
  name: z.string().min(1),
  family: ToolFamilySchema,
  input: JsonSchema,
  server: z.string().exactOptional(),
  title: z.string().min(1).exactOptional(),
});

/** One option of a question. */
export interface QuestionOption {
  label: string;
  description?: string;
  preview?: string;
}
export const QuestionOptionSchema: z.ZodType<QuestionOption> = z.object({
  label: z.string().min(1),
  description: z.string().exactOptional(),
  preview: z.string().exactOptional(),
});

/**
 * One question to a person. `id` is the backend's native id or the question's index, never its text. A
 * question takes at least one option or own words, so a question without options needs `allowOther`.
 */
export interface Question {
  id: string;
  prompt: string;
  header?: string;
  multiSelect: boolean;
  allowOther: boolean;
  options: readonly QuestionOption[];
}
export const QuestionSchema: z.ZodType<Question> = z
  .object({
    id: z
      .string()
      .min(1)
      .refine((id) => id !== "__proto__", "the question id __proto__ is not allowed"),
    prompt: z.string(),
    header: z.string().exactOptional(),
    multiSelect: z.boolean(),
    allowOther: z.boolean(),
    options: z.array(QuestionOptionSchema),
  })
  .refine((q) => q.options.length > 0 || q.allowOther, {
    path: ["options"],
    message: "a question without options must allow own words (allowOther)",
  });

/**
 * Bounds of an ask tool: the number of questions, the number of options per question, and the longest
 * header, question, label and preview in characters.
 */
export interface AskLimits {
  questions: number;
  optionsMin: number;
  optionsMax: number;
  header: number;
  question: number;
  label: number;
  preview: number;
}
const positive = z.number().int().positive();
export const AskLimitsSchema: z.ZodType<AskLimits> = z.object({
  questions: positive,
  optionsMin: count,
  optionsMax: positive,
  header: positive,
  question: positive,
  label: positive,
  preview: positive,
});

/**
 * Something the agent waits on. `itemId` is the item that raised it (a tool call). `offered` lists the
 * decisions allowed besides an answer or a submit. `questions` belong to kind question, `schema` (a JSON
 * Schema) to kind form. `subagent` marks a request of an agent that the assistant started and that can go on
 * when the answer has ended, so the request may outlive its turn. `native` is the backend's own payload, kept
 * for its reply.
 */
export interface AgentRequest {
  requestKey: string;
  kind: RequestKind;
  itemId?: string;
  tool?: ToolCall;
  risk?: Risk;
  offered: readonly Offered[];
  questions?: readonly Question[];
  schema?: Json;
  title?: string;
  subagent?: true;
  native?: Json;
}
export const AgentRequestSchema: z.ZodType<AgentRequest> = z
  .object({
    requestKey: z.string().min(1),
    kind: RequestKindSchema,
    itemId: z.string().min(1).exactOptional(),
    tool: ToolCallSchema.exactOptional(),
    risk: RiskSchema.exactOptional(),
    offered: z.array(OfferedSchema),
    questions: z.array(QuestionSchema).exactOptional(),
    schema: JsonSchema.exactOptional(),
    title: z.string().exactOptional(),
    subagent: z.literal(true).exactOptional(),
    native: JsonSchema.exactOptional(),
  })
  .superRefine((r, ctx) => {
    if (r.kind === "question") {
      const ids = (r.questions ?? []).map((q) => q.id);
      if (ids.length === 0)
        ctx.addIssue({
          code: "custom",
          path: ["questions"],
          message: "a question request needs questions",
        });
      else if (new Set(ids).size !== ids.length)
        ctx.addIssue({ code: "custom", path: ["questions"], message: "question ids repeat" });
    }
    if (r.kind === "form" && r.schema === undefined)
      ctx.addIssue({ code: "custom", path: ["schema"], message: "a form request needs a schema" });
  });

/** The answer to one question: chosen option labels and, when the question allows it, own words. */
export interface QuestionAnswer {
  selected: readonly string[];
  other?: string;
}
export const QuestionAnswerSchema: z.ZodType<QuestionAnswer> = z.object({
  selected: z.array(z.string()),
  other: z.string().exactOptional(),
});

/** The reply to a request. `answers` is keyed by Question.id. */
export type Decision =
  | { kind: "allow"; scope: AllowScope; updatedInput?: Json }
  /** The model reads `message`. `forPerson` says why to the person, when an app decided. */
  | { kind: "deny"; message: string; forPerson?: string }
  | { kind: "cancel" }
  | { kind: "answer"; answers: Readonly<Record<string, QuestionAnswer>> }
  | { kind: "submit"; content: Json };
export type AnswerDecision = Extract<Decision, { kind: "answer" }>;
const allowDecision = z.object({
  kind: z.literal("allow"),
  scope: AllowScopeSchema,
  updatedInput: JsonSchema.exactOptional(),
});
const denyDecision = z.object({
  kind: z.literal("deny"),
  message: z.string(),
  forPerson: z.string().exactOptional(),
});
const cancelDecision = z.object({ kind: z.literal("cancel") });
const answerDecision = z.object({
  kind: z.literal("answer"),
  answers: idRecord(QuestionAnswerSchema),
});
const submitDecision = z.object({ kind: z.literal("submit"), content: JsonSchema });
export const DecisionSchema: z.ZodType<Decision> = z.discriminatedUnion("kind", [
  allowDecision,
  denyDecision,
  cancelDecision,
  answerDecision,
  submitDecision,
]);
export const AnswerDecisionSchema: z.ZodType<AnswerDecision> = answerDecision;

/** Session settings. Every value is the backend's own token, as its Offers list them. */
export interface Settings {
  model?: string;
  effort?: string;
  mode?: string;
}
export const SettingsSchema: z.ZodType<Settings> = z.object({
  model: z.string().exactOptional(),
  effort: z.string().exactOptional(),
  mode: z.string().exactOptional(),
});

/**
 * The settings values a session accepts, announced at session_ready. `modes` says how freely the assistant may
 * act: the engine's own tokens, or the ids a host set in their place, in the order to show them. The current one
 * is in `settings.mode`.
 */
export interface Offers {
  models?: readonly string[];
  efforts?: readonly string[];
  modes?: readonly string[];
}
export const OffersSchema: z.ZodType<Offers> = z.object({
  models: z.array(z.string()).exactOptional(),
  efforts: z.array(z.string()).exactOptional(),
  modes: z.array(z.string()).exactOptional(),
});

/** Something the session reports outside an item: a retry, a rate limit, a lost write, a safety stop. */
export interface Notice {
  kind: NoticeKind;
  message?: string;
  retryAfterMs?: number;
  native?: Json;
}
export const NoticeSchema: z.ZodType<Notice> = z.object({
  kind: NoticeKindSchema,
  message: z.string().exactOptional(),
  retryAfterMs: count.exactOptional(),
  native: JsonSchema.exactOptional(),
});

/** The restrictive form of a tool choice: only the allowed tools, minus the denied ones. */
export interface ToolsOnly {
  only: { allow: readonly ToolSelector[]; deny?: readonly ToolSelector[] };
}
export const ToolsOnlySchema: z.ZodType<ToolsOnly> = z.object({
  only: z.object({
    allow: z.array(ToolSelectorSchema),
    deny: z.array(ToolSelectorSchema).exactOptional(),
  }),
});
/** The tools a session may use: whatever the engine's own configuration gives, or only a chosen set. */
export type ToolsSpec = "inherit" | ToolsOnly;
export const ToolsSpecSchema: z.ZodType<ToolsSpec> = z.union([
  z.literal("inherit"),
  ToolsOnlySchema,
]);

/**
 * Input for one turn, applied when the send leaves the queue and dropped after the turn. `context` reaches
 * in-process tools as their per-turn context. Capabilities.perTurn lists the fields a backend applies.
 */
export interface TurnInput {
  systemPromptAppend?: string;
  tools?: ToolsOnly;
  context?: Record<string, Json>;
}
export const TurnInputSchema: z.ZodType<TurnInput> = z.object({
  systemPromptAppend: z.string().exactOptional(),
  tools: ToolsOnlySchema.exactOptional(),
  context: JsonRecordSchema.exactOptional(),
});

/**
 * The five commands, discriminated on `op`. A send carries at least one part, and its `meta` reaches the
 * prompt item verbatim. AgentCommandSchema and SendCommandSchema read an optional field set to undefined
 * as absent, and refuse a string holding U+0000 or a lone surrogate, which the log could not store.
 */
export type AgentCommand =
  | {
      op: "send";
      clientId: string;
      content: readonly Part[];
      meta?: Record<string, Json>;
      turn?: TurnInput;
    }
  | { op: "interrupt" }
  | { op: "withdraw"; clientId: string }
  | { op: "respond"; requestKey: string; decision: Decision }
  | { op: "configure"; settings: Settings };
export type SendCommand = Extract<AgentCommand, { op: "send" }>;
/** A clientId: a name event-log can keep as a key (non-empty, at most MAX_NAME_BYTES in UTF-8). */
const ClientIdSchema = z.string().superRefine((v, ctx) => {
  const problem = nameProblem(v);
  if (problem !== undefined)
    ctx.addIssue({ code: "custom", message: `a clientId ${problem}, as an event-log key must be` });
});
const sendCommand = z.object({
  op: z.literal("send"),
  clientId: ClientIdSchema,
  content: z.array(PartSchema).min(1),
  meta: JsonRecordSchema.exactOptional(),
  turn: TurnInputSchema.exactOptional(),
});
export const AgentCommandSchema: z.ZodType<AgentCommand> = absentUndefined(
  storableText(
    z.discriminatedUnion("op", [
      sendCommand,
      z.object({ op: z.literal("interrupt") }),
      z.object({ op: z.literal("withdraw"), clientId: ClientIdSchema }),
      z.object({
        op: z.literal("respond"),
        requestKey: z.string().min(1),
        decision: DecisionSchema,
      }),
      z.object({ op: z.literal("configure"), settings: SettingsSchema }),
    ]),
  ),
);
export const SendCommandSchema: z.ZodType<SendCommand> = absentUndefined(storableText(sendCommand));
