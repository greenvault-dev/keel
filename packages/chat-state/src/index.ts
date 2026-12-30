import type {
  AgentCommand,
  AgentRequest,
  AnswerDecision,
  DecidedBy,
  Decision,
  Delivery,
  Ending,
  Notice,
  Part,
  Settings,
  Settled,
  ToolCall,
  ToolFamily,
} from "@keel-kit/agent-contract";
import type {
  Transcript,
  TranscriptItem,
  TranscriptRequest,
  TranscriptTurn,
} from "@keel-kit/agent-contract/transcript";
import type { DispatchRequest } from "@keel-kit/agent-contract/wire";
import type { Cancel, Clock, FetchLike, IdSource, Json } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import type { LogFeed, LogRow } from "@keel-kit/event-log/feed";
import type { Result } from "@keel-kit/result";
/** What came of a question, or of the step it was about, in one word or two for the line with its name. */
export interface Outcome {
  word: Label;
  /** Why, or what was answered: the person's own words, or the app's words for the person. */
  reason?: Label;
}
export const CHAT_ROW_KINDS = [
  "prompt",
  "text",
  "chain",
  "request",
  "notice",
  "boundary",
  "turn",
  "product",
] as const;
export type Author =
  | { role: "person"; id: string }
  | { role: "assistant" }
  | { role: "subagent"; agentId: string };
export type ChatRow =
  | {
      kind: "prompt";
      key: string;
      author: Author;
      parts: readonly Part[];
      delivery: Delivery | "sending" | "send_failed";
      failure?: Label;
    }
  | { kind: "text"; key: string; author: Author; text: string; streaming: boolean }
  | { kind: "chain"; key: string; steps: readonly ChainStep[]; running: boolean; waiting: boolean } // key = first step's itemId
  | {
      kind: "request";
      key: string;
      via: "session" | "ask";
      request: AgentRequest;
      state: "open" | "answered" | "cancelled" | "expired";
      decision?: Decision;
      by?: DecidedBy;
      /** Decided by the policy after the person had seen the question, because the mode changed meanwhile. */
      byNewMode?: true;
      /** The last answer was not accepted, and the request is still open. */
      refusal?: Label;
      /** What came of it, once it is closed. */
      outcome?: Outcome;
    }
  | { kind: "notice"; key: string; notice: Notice }
  | { kind: "boundary"; key: string }
  | {
      kind: "turn";
      key: string;
      outcome: "completed" | "interrupted" | "failed";
      /** How it ended, when it did not complete. */
      ending?: Ending;
      error?: string;
      /** The last answer can go on, with `ChatStore.continue`. */
      continues?: true;
    }
  | {
      kind: "product";
      key: string;
      type: string;
      data: Json;
      /** The key of the request whose card it replaces. */
      standsInFor?: string;
    };
export interface ToolView {
  title: Label;
  body: ToolBody;
} // TOOL_VIEW_BODIES: code | ansi | markdown | pairs | none
export interface ToolPresenters {
  byFamily: Record<ToolFamily, ToolPresenter>;
  byName?: Record<string, ToolPresenter>;
}
export interface ProductFold {
  prefix: string;
  key(r: LogRow): string;
  fold(prev: Json | undefined, r: LogRow): Json | undefined;
  row?(key: string, state: Json): ChatRow | undefined;
  /** The requestKey whose row it replaces. */
  standsInFor?(state: Json): string | undefined;
  /** The turn that made it. Without one it belongs to the last turn that had started when its event came. */
  turnId?(state: Json): string | undefined;
}
export const TransportFailures: Failures<{
  unauthorized: {};
  forbidden: {};
  offline: {};
  rejected: {};
  invalid: {};
}> = defineFailures({
  unauthorized: z.object({}),
  forbidden: z.object({}),
  offline: z.object({}),
  rejected: z.object({}),
  invalid: z.object({}),
});
export type TransportFailure = FailureOf<typeof TransportFailures>;
export type TransportResult = Result<Settled, TransportFailure>;
export interface ChatTransport {
  dispatch(req: DispatchRequest): Promise<TransportResult>;
} // never rejects
// 200 Settled; ErrorBody 400 invalid, 401 unauthorized, 403 forbidden, 409 or network failure offline
export interface ChatState {
  key: string;
  mode: "live" | "read-only";
  rows: readonly ChatRow[];
  /** New outgoing prompts in this store, excluding retries and feed replay. */
  localSendCount?: number;
  transcript: Transcript;
  settings: Settings;
  pendingSettings?: Settings;
  /** Position in the log of the last change of mode, one that waits for the next answer included. */
  modeSince?: number;
  offers?: Transcript["offers"];
  connection: "connecting" | "live" | "resyncing" | "offline";
  busy: boolean;
  draft: Draft;
  auth: "ok" | "expired";
}
export interface ChatStore {
  getState(): ChatState;
  subscribe(cb: () => void): Cancel;
  send(parts?: readonly Part[]): Promise<TransportResult>;
  retry(clientId: string): Promise<TransportResult>;
  /** Takes back a message that waits or that could not be sent. Its text returns to the draft. */
  withdraw(clientId: string): Promise<TransportResult>;
  interrupt(): Promise<TransportResult>;
  /**
   * Goes on with the last answer by an ordinary message with this text, such as the word `continue` of `chatCopy`.
   * However often it is asked for, one message is sent. A list passes the `continues` of its thread as `clientId`,
   * so that a chat which has not read its log yet can go on as well.
   */
  continue(text: string, clientId?: string): Promise<TransportResult>;
  configure(s: Settings): Promise<TransportResult>;
  respond(requestKey: string, d: Decision): Promise<TransportResult>; // checkDecision first; a request_closed seen first wins
  answerAsk(askId: string, d: AnswerDecision): Promise<TransportResult>;
  // dispatches ask.answerSend's send (meta {askId, askAnswer, actor?}); the server's ask askCloser tap writes ask.closed when the prompt lands
  setDraft(d: Draft): void;
  dispose(): void;
}
export const FormFailures: Failures<{ unsupported_schema: { path: string } }> = defineFailures({
  unsupported_schema: z.object({ path: z.string() }),
});
export type FormFailure = FailureOf<typeof FormFailures>;
export const SubmitFailures: Failures<{ invalid_fields: { fields: string[] } }> = defineFailures({
  invalid_fields: z.object({ fields: z.array(z.string()) }),
});
export type SubmitFailure = FailureOf<typeof SubmitFailures>;

import {
  agentEventTypes,
  checkDecision,
  ImageMediaTypeSchema,
  isStepsCall,
  joinAnswer,
  type Offered,
  PartSchema,
  type SendCommand,
} from "@keel-kit/agent-contract";
import { applyEvents, emptyTranscript, endingOf } from "@keel-kit/agent-contract/transcript";
import { DispatchRequestSchema, SettledSchema } from "@keel-kit/agent-contract/wire";
import { askRequest } from "@keel-kit/ask";
import { answerSend, askEventTypes, openAsks } from "@keel-kit/ask/suspend";
import { encodeBase64url, jsonEqual } from "@keel-kit/base";
import { msg } from "@keel-kit/copy";
import type { Logger } from "@keel-kit/log";
import { createRedactor, REDACTED, redactUrl } from "@keel-kit/log/redact";
import { defineFailures, err, type FailureOf, type Failures, ok } from "@keel-kit/result";
import { z } from "zod";
import { chatCopy } from "./copy.ts";
import { continueId, isContinue } from "./threads.ts";

export { chatCopy };
export interface ModeWords {
  name: Label;
  hint?: Label;
}
/** One entry of the mode control. */
export interface ChatMode extends ModeWords {
  id: string;
}
export interface ChatModes {
  current: string;
  /** Chosen, but not in force yet. */
  pending?: string;
  /** A permission request from before the last change of mode is still open. */
  openQuestion?: true;
  /** In display order. A current mode the session does not offer comes last. */
  modes: readonly ChatMode[];
}
export interface ModeOptions {
  /** The modes of a chat whose session has not started. */
  before?: { ids: readonly string[]; start: string };
  /** An app's own words by mode id. They win over the words in chatCopy. */
  labels?: Readonly<Record<string, ModeWords>>;
}
const asks = { name: msg(chatCopy, "modeAsk"), hint: msg(chatCopy, "modeAskHint") },
  full = { name: msg(chatCopy, "modeFull"), hint: msg(chatCopy, "modeFullHint") };
const modeWords: Readonly<Record<string, ModeWords>> = {
  read: { name: msg(chatCopy, "modeRead"), hint: msg(chatCopy, "modeReadHint") },
  auto: { name: msg(chatCopy, "modeAuto"), hint: msg(chatCopy, "modeAutoHint") },
  full,
  bypassPermissions: full,
  "full-access": full,
  default: asks,
  "read-only": asks,
  acceptEdits: { name: msg(chatCopy, "modeEdits"), hint: msg(chatCopy, "modeEditsHint") },
  plan: { name: msg(chatCopy, "modePlan"), hint: msg(chatCopy, "modePlanHint") },
  custom: { name: msg(chatCopy, "modeCustom"), hint: msg(chatCopy, "modeCustomHint") },
};
/**
 * The mode control of a chat: what its session offers, else `before` until a session has started. Undefined with
 * fewer than two modes, and while a session does not say which one it is in: a guess could name a stricter mode
 * than the one in force.
 */
export function chatModes(state: ChatState, o: ModeOptions = {}): ChatModes | undefined {
  const before = state.transcript.handle === undefined ? o.before : undefined;
  const ids = state.offers?.modes ?? before?.ids ?? [];
  const current = state.settings.mode ?? before?.start;
  if (ids.length < 2 || current === undefined) return undefined;
  const pending = state.pendingSettings?.mode;
  const { modeSince = 0 } = state;
  const openQuestion = [...state.transcript.requests.values()].some(
    (r) => r.state === "open" && !r.unasked && r.request.kind === "permission" && r.seq < modeSince,
  );
  return {
    current,
    ...(pending !== undefined && pending !== current ? { pending } : {}),
    ...(openQuestion ? { openQuestion } : {}),
    modes: (ids.includes(current) ? ids : [...ids, current]).map((id) => {
      const words = [o.labels, modeWords].find((table) => table && Object.hasOwn(table, id))?.[id];
      return { id, ...(words ?? { name: { data: id } }) };
    }),
  };
}
export const TOOL_VIEW_BODIES = ["code", "ansi", "markdown", "pairs", "none"] as const;
export type ToolBody =
  | { kind: "code" | "ansi" | "markdown"; text: string }
  | { kind: "pairs"; pairs: readonly [string, Json][] }
  | { kind: "none" };
export type ToolPresenter = (call: ToolCall, item: TranscriptItem) => ToolView;

const redactor = createRedactor();
function clean(text: string) {
  return redactor
    .text(text)
    .replace(/https?:\/\/[^\s"']+/gi, (url) => {
      const safe = redactUrl(url);
      return safe + (url.includes("?") || url.includes("#") ? " " + REDACTED : "");
    })
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, "�");
}
const jsonValue = z.json();
function safeJson(value: unknown): Json {
  return jsonValue.parse(
    JSON.parse(
      JSON.stringify(redactor.value(value), (_, v: unknown) =>
        typeof v === "string" ? clean(v) : v,
      ),
    ),
  );
}

/** One fact of a step in the app's words, such as To: Mira. */
export interface ToolFact {
  /** The input field it tells. A field that no fact and no sentence tells is listed under More. */
  field?: string;
  label: Label;
  value: Label;
  /** What stood there before. The chat shows both, the old one first. */
  was?: Label;
}
export interface ToolPhrasing {
  /** What the step does, such as "Send the report to Mira". */
  activity: Label;
  /** The same while it runs, such as "Sending the report to Mira…". */
  running?: Label;
  permission: Label;
  /** What else an approval does, as a second line of the question. */
  permissionHint?: Label;
  /** What the step did, such as "Sent the report to Mira". */
  outcome: Label;
  /** What a person has to know before allowing it, and may look up afterwards. */
  facts?: readonly ToolFact[];
}
export interface ToolFormat {
  name: string;
  server?: string;
  family: ToolFamily;
  describe(input: Readonly<Record<string, Json>>): ToolPhrasing | undefined;
  /** Reads the answer of a call that came back as an error. For one that held back on purpose, say what came of it and
   * why, such as "Not sent". Anything else stays a failure. */
  heldBack?(answer: string): Outcome | undefined;
}
/** Bind a trusted formatter to an exact set of validated string arguments. */
export function toolFormat<K extends string>(spec: {
  name: string;
  server?: string;
  family: ToolFamily;
  fields: Record<K, (value: string) => boolean>;
  phrase: (values: Readonly<Record<K, string>>) => ToolPhrasing;
  heldBack?: ToolFormat["heldBack"];
}): ToolFormat {
  function matches(input: Readonly<Record<string, Json>>): input is Record<K, string> {
    if (Object.keys(input).length !== Object.keys(spec.fields).length) return false;
    for (const key in spec.fields) {
      const value = input[key];
      if (!Object.hasOwn(input, key) || typeof value !== "string" || !spec.fields[key](value))
        return false;
    }
    return true;
  }
  return {
    name: spec.name,
    family: spec.family,
    ...(spec.server !== undefined && { server: spec.server }),
    ...(spec.heldBack && { heldBack: spec.heldBack }),
    describe(input) {
      return matches(input) ? spec.phrase(input) : undefined;
    },
  };
}
export interface ToolDescription {
  phrasing?: ToolPhrasing;
  /** What the step does. */
  title: Label;
  /** The same while it runs. */
  running?: Label;
  /** The same once it has gone well. */
  done: Label;
  /** The same as a question, for the title of its permission request. */
  question: Label;
  /** The tool's own name behind its server's. */
  tool: string;
  /** The app has given it words or a title. Without them, show `tool` as well. */
  described: boolean;
  /** What a person should see at once, in order. */
  facts: readonly ToolFact[];
  /** Every field of the input that neither the title nor a fact tells. Never leave them out. */
  more: readonly ToolFact[];
  /** The plan a person is asked to approve, as Markdown. It is in none of the facts. */
  plan?: string;
  /** Something in the input was taken out before it is shown. */
  redacted: boolean;
  /** Nobody has said what this tool does. Show everything at once. */
  uncertain: boolean;
}
/** The tool with which Claude leaves plan mode. The person approves the plan on its request. */
const planTool = "ExitPlanMode";
/** A value as a person writes it: words without quotes, a list with commas. */
function plain(value: Json): Label {
  if (typeof value === "boolean") return msg(chatCopy, value ? "yes" : "no");
  if (typeof value === "string" && value !== "") return { data: value };
  if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string"))
    return { data: value.join(", ") };
  return { data: JSON.stringify(value, null, 2) };
}
/** Whether the value stands in the sentence as a word of its own. */
function says(sentence: Label, value: string) {
  const texts = "data" in sentence ? [sentence.data] : Object.values(sentence.args ?? {});
  return texts.some((text) => {
    const at = value.length > 1 ? String(text).indexOf(value) : -1;
    const around = String(text).charAt(at - 1) + String(text).charAt(at + value.length);
    return at >= 0 && !/[\p{L}\p{N}]/u.test(around);
  });
}
function factOf([field, value]: readonly [string, Json]): ToolFact {
  return { field, label: { data: spoken(field) }, value: plain(value) };
}
/** The texts an engine's own editing tool replaces, as old and new. */
function replaced({ old_string: was, new_string: value }: Readonly<Record<string, Json>>) {
  return typeof was === "string" && typeof value === "string"
    ? [
        {
          field: "old_string",
          label: msg(chatCopy, "changed"),
          value: { data: value },
          was: { data: was },
        },
      ]
    : [];
}
/** A tool's name without the marks an engine puts before it. */
function bareName({ name, server }: ToolCall) {
  const mark = "mcp__" + server + "__";
  return clean(server !== undefined && name.startsWith(mark) ? name.slice(mark.length) : name);
}
/** `send_order` and `sendOrder` read "Send order". */
function spoken(name: string) {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => (/^[A-Z\d]{2,}$/.test(w) ? w : w.toLowerCase()))
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
const targets = {
  shell: [["runCommand", "command"]],
  read: [
    ["readPath", "file_path"],
    ["readPath", "path"],
  ],
  write: [
    ["writePath", "file_path"],
    ["writePath", "path"],
    ["writePath", "notebook_path"],
  ],
  search: [
    ["searchFor", "query"],
    ["searchFor", "pattern"],
  ],
  web: [
    ["visitUrl", "url"],
    ["searchFor", "query"],
  ],
  agent: [],
  mcp: [],
  other: [],
} as const satisfies Record<
  ToolFamily,
  readonly (readonly [keyof typeof chatCopy.messages, string])[]
>;
/** The files one step writes, where it lists a change for each. */
function filesOf(family: ToolFamily, { changes }: Readonly<Record<string, Json>>): string[] {
  if (family !== "write" || !Array.isArray(changes)) return [];
  const paths = changes.flatMap((c) =>
    c && typeof c === "object" && !Array.isArray(c) && typeof c.path === "string" ? [c.path] : [],
  );
  return paths.length === changes.length ? [...new Set(paths)] : [];
}
/** The one argument that says what a tool of this family works on, with its words. */
function targetOf(family: ToolFamily, record: Readonly<Record<string, Json>>) {
  for (const [key, field] of targets[family]) {
    const value = record[field];
    if (typeof value === "string" && value.trim())
      return { key, field, target: JSON.stringify(value) };
  }
  return undefined;
}
const formatOf = (call: ToolCall, formats: readonly ToolFormat[]) =>
  formats.find((f) => f.server === call.server && f.name === call.name && f.family === call.family);
const answerOf = ({ toolOutput, output }: TranscriptItem) =>
  toolOutput || (typeof output === "string" ? output : "");
/** What came of a call that did nothing on purpose, in the words of its format. */
export function heldBack(
  item: TranscriptItem,
  formats: readonly ToolFormat[] = [],
): Outcome | undefined {
  if (item.status !== "failed" || !item.tool) return undefined;
  return formatOf(item.tool, formats)?.heldBack?.(answerOf(item));
}
// Never derive an action from a generated title, description or justification.
// Promote one known argument and keep every other key beside it, even for known tools.
export function describeTool(call: ToolCall, formats: readonly ToolFormat[] = []): ToolDescription {
  const input = safeJson(call.input);
  const redacted = JSON.stringify(input) !== JSON.stringify(call.input);
  const name = bareName(call),
    server = call.server === undefined ? undefined : clean(call.server);
  const record = input && typeof input === "object" && !Array.isArray(input) ? input : undefined;
  const entries = Object.entries(record ?? {});
  // Without a record to list, the whole input is one fact. No input at all needs none.
  const all =
    record || input === null
      ? entries.map(factOf)
      : [{ label: msg(chatCopy, "inputValue"), value: plain(input) }];
  const base = {
    tool: server === undefined ? name : server + " / " + name,
    redacted,
    described: true,
    uncertain: false,
    more: [],
  };
  /** What is left of the input beside these fields. */
  const without = (...told: (string | undefined)[]) =>
    all.filter((fact) => !("field" in fact) || !told.includes(fact.field));
  const { family } = call;
  if (record) {
    const phrasing = formatOf(call, formats)?.describe(record);
    if (phrasing) {
      const {
        facts = [],
        activity: title,
        permission: question,
        running,
        outcome: done,
      } = phrasing;
      return {
        ...base,
        title,
        question,
        done,
        ...(running && { running }),
        phrasing,
        facts,
        // A value that stands in the question itself has been told.
        more: without(
          ...facts.map((fact) => fact.field),
          ...entries
            .filter(([, v]) => typeof v === "string" && says(question, v))
            .map(([key]) => key),
        ),
      };
    }
  }

  const plan = record?.plan;
  if (
    call.name === planTool &&
    call.server === undefined &&
    typeof plan === "string" &&
    plan.trim()
  ) {
    const title = msg(chatCopy, "planMade"),
      running = msg(chatCopy, "planNow"),
      question = msg(chatCopy, "planStart"),
      done = msg(chatCopy, "planDone");
    return {
      ...base,
      title,
      running,
      question,
      done,
      phrasing: {
        activity: title,
        running,
        permission: question,
        permissionHint: msg(chatCopy, "planLeaves"),
        outcome: done,
      },
      plan,
      facts: without("plan"),
    };
  }

  if (call.title !== undefined) {
    const title = clean(call.title);
    return {
      ...base,
      title: { data: title },
      question: msg(chatCopy, "allowTool", { tool: title }),
      done: { data: title },
      facts: all,
    };
  }
  const known = record && targetOf(family, record);
  if (known) {
    const { key, field, target } = known;
    const edits = family === "write" ? replaced(record) : [];
    return {
      ...base,
      title: msg(chatCopy, key, { target }),
      running: msg(chatCopy, `${key}Now`, { target }),
      question: msg(chatCopy, `${key}Ask`, { target }),
      done: msg(chatCopy, `${key}Done`, { target }),
      described: false,
      facts: [...edits, ...without(field, ...(edits.length ? ["old_string", "new_string"] : []))],
      more: all.filter((fact) => "field" in fact && fact.field === field),
    };
  }
  const files = record ? filesOf(family, record) : [];
  if (files.length) {
    const n = files.length;
    return {
      ...base,
      title: msg(chatCopy, "writeFiles", { n }),
      running: msg(chatCopy, "writeFilesNow", { n }),
      question: msg(chatCopy, "writeFilesAsk", { n }),
      done: msg(chatCopy, "writeFilesDone", { n }),
      described: false,
      facts: [
        ...files.map((path) => ({ label: msg(chatCopy, "file"), value: { data: path } })),
        ...without("changes"),
      ],
      more: all.filter((fact) => "field" in fact && fact.field === "changes"),
    };
  }
  // The person should see who offers a tool that nobody has given a title.
  const said = spoken(name) + (server === undefined ? "" : " · " + server);
  return {
    ...base,
    title: { data: said },
    question: msg(chatCopy, "allowTool", { tool: said }),
    done: { data: said },
    described: false,
    facts: all,
    uncertain: true,
  };
}

function present(call: ToolCall, item: TranscriptItem): ToolView {
  const text = clean(answerOf(item));
  const description = describeTool(call);
  const value = safeJson(item.output ?? null);
  return {
    title: description.title,
    body: text
      ? {
          kind: call.family === "shell" ? "ansi" : call.family === "web" ? "markdown" : "code",
          text,
        }
      : value && typeof value === "object"
        ? { kind: "pairs", pairs: Object.entries(value) }
        : value === null
          ? { kind: "none" }
          : { kind: "code", text: String(value) },
  };
}
export const defaultPresenters: ToolPresenters["byFamily"] = {
  shell: present,
  read: present,
  write: present,
  web: present,
  mcp: present,
  search: present,
  agent: present,
  other: present,
};
export interface ChainStep {
  item: TranscriptItem;
  view?: ToolView;
  /** Set when a decision about it needs saying: it was not allowed, or the mode changed while it waited. */
  outcome?: Outcome;
  children: ChainStep[];
  running: boolean;
  waiting: boolean;
}
export interface RowOptions {
  authorOf?(meta: Readonly<Record<string, Json>>): Author;
  presenters?: ToolPresenters;
  products?: readonly ProductFold[];
}
export interface ProductEntry {
  fold: ProductFold;
  key: string;
  state: Json;
  seq: number;
}
export type ProductState = ReadonlyMap<string, ProductEntry>;
export interface Outgoing {
  command: SendCommand;
  at: number;
  delivery: Extract<ChatRow, { kind: "prompt" }>["delivery"];
  failure?: Label;
}
export type Outbox = ReadonlyMap<string, Outgoing>;
function readAsk(state: Json | undefined) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return undefined;
  return openAsks([{ seq: 1, v: 1, at: 0, body: state }])
    .values()
    .next().value;
}
export const askProductFold: ProductFold = {
  prefix: "ask.",
  key: () => "active",
  fold(prev, r) {
    const parsed = askEventTypes.parseStoredBody(r.body, r.v);
    if (!parsed.ok) return prev;
    const event = parsed.value;
    if (event.type === "ask.closed") return readAsk(prev)?.askId === event.askId ? undefined : prev;
    return r.body;
  },
  row(_, state) {
    const a = readAsk(state);
    if (!a) return undefined;
    return {
      kind: "request",
      key: a.askId,
      via: "ask",
      state: "open",
      request: askRequest(a.askId, a.questions, {
        allowOther: a.allowOther,
        ...(a.title === undefined ? {} : { title: a.title }),
      }),
    };
  },
};
function author(meta: Readonly<Record<string, Json>> = {}, o: RowOptions): Author {
  return (
    o.authorOf?.(meta) ?? { role: "person", id: typeof meta.author === "string" ? meta.author : "" }
  );
}
/**
 * A request nobody was asked needs no card: the tool's own row shows what came of it. A refusal without such a row
 * keeps its card, so that it does not go unseen.
 */
function needsNoCard(t: Transcript, { unasked, state, decision, request }: TranscriptRequest) {
  return (
    unasked === true &&
    (state !== "answered" ||
      decision?.kind === "allow" ||
      (request.itemId !== undefined && t.items.has(request.itemId)))
  );
}
/** An app that says no can give the person its reason. Otherwise the chat has words of its own. */
function refusalOf(t: Transcript, decision?: Extract<Decision, { kind: "deny" }>): Outcome {
  if (decision?.forPerson !== undefined)
    return { word: msg(chatCopy, "notDone"), reason: { data: clean(decision.forPerson) } };
  return { word: msg(chatCopy, t.settings.mode === undefined ? "refusedStep" : "refusedByMode") };
}
type Word =
  | "requestExpired"
  | "cancelled"
  | "allowedByMode"
  | "deniedByMode"
  | "planAllowed"
  | "allowedOnce"
  | "allowedSession"
  | "denied"
  | "answered";
function say(word: Word, reason = ""): Outcome {
  return {
    word: msg(chatCopy, word),
    ...(reason.trim() && { reason: { data: clean(reason) } }),
  };
}
/** What came of a request that is closed. */
function outcomeOf(t: Transcript, r: TranscriptRequest, byNewMode = false): Outcome | undefined {
  const { request, state, decision: d, by } = r;
  if (state === "open") return undefined;
  if (state === "expired") return say("requestExpired");
  if (state === "cancelled" || d?.kind === "cancel") return say("cancelled");
  if (byNewMode && d?.kind === "allow") return say("allowedByMode");
  if (byNewMode && d?.kind === "deny") return say("deniedByMode", d.forPerson);
  switch (d?.kind) {
    case "allow":
      if (request.tool && describeTool(request.tool).plan !== undefined) return say("planAllowed");
      return say(d.scope === "once" ? "allowedOnce" : "allowedSession");
    case "deny":
      return by === "policy" ? refusalOf(t, d) : say("denied", d.message);
    case "answer":
      return say(
        "answered",
        Object.values(d.answers)
          .map((a) => joinAnswer(a.selected, a.other))
          .join(" · "),
      );
    case "submit": {
      const fields = formFields(request.schema ?? null);
      const content = z.record(z.string(), z.unknown()).safeParse(d.content);
      return say(
        "answered",
        fields.ok && content.success
          ? fields.value
              .filter(({ key }) => content.data[key] !== undefined)
              .map(({ key, title }) => {
                const name = "data" in title ? title.data : key;
                return name + ": " + String(content.data[key]);
              })
              .join(" · ")
          : "",
      );
    }
    default:
      return say("answered");
  }
}
/** Where the prompts stand that had to wait: where the assistant read them, and behind everything until then. */
function waitedPlaces(t: Transcript, closedAt?: ReadonlyMap<string, number>): Map<string, number> {
  const places = new Map<string, number>();
  /** The prompts so far that a later turn reads. */
  let ahead: { itemId: string; turn: TranscriptTurn }[] = [];
  for (const entry of t.order) {
    if (entry.type === "turn_ended") {
      const ended = t.turns.get(entry.turnId)?.seq ?? 0;
      for (const { itemId, turn } of ahead) if (turn.seq > ended) places.set(itemId, turn.seq);
      ahead = ahead.filter(({ turn }) => turn.seq > ended);
    }
    const item = entry.type === "item" ? t.items.get(entry.itemId) : undefined;
    if (item?.kind !== "prompt") continue;
    const { itemId, delivery, seq } = item;
    const read = delivery === "steered" ? closedAt?.get(itemId) : undefined;
    if (delivery === "queued") places.set(itemId, t.head + seq);
    else if (read !== undefined) places.set(itemId, read);
    else {
      const turn = t.turns.get(item.turnId ?? "");
      if (turn && turn.seq > seq) ahead.push({ itemId, turn });
    }
  }
  return places;
}
/** The position after which nothing of a turn follows, for every turn that has ended. */
function turnEnds(t: Transcript, places: ReadonlyMap<string, number>): Map<string, number> {
  const ends = new Map<string, number>();
  let position = 0;
  for (const entry of t.order) {
    if (entry.type === "notice") position = entry.seq;
    if (entry.type === "request") position = t.requests.get(entry.requestKey)?.seq ?? position;
    if (entry.type === "item") {
      const item = t.items.get(entry.itemId);
      // A question that waits while a turn runs is not part of that turn. It starts the next one.
      const next =
        item?.kind === "prompt" &&
        (item.delivery === "queued" || (t.turns.get(item.turnId ?? "")?.seq ?? 0) > item.seq);
      if (item && !next) position = Math.max(places.get(item.itemId) ?? 0, item.seq);
    }
    if (entry.type === "turn_ended") {
      const turn = t.turns.get(entry.turnId);
      if (turn?.outcome) ends.set(turn.turnId, Math.max(position, turn.seq));
    }
  }
  return ends;
}
/** How one answer ended. The rule is `endingOf`, which reads the last answer, so each is asked as if it were that. */
function turnEnding({ openTurn: _, ...t }: Transcript, lastTurn: TranscriptTurn) {
  return endingOf({ ...t, lastTurn });
}
/** A withdrawn message goes back to the draft of its author, so it leaves the conversation. An answer to a question
 * is made of the choices on its card and cannot go back there. */
function returns({ kind, delivery, meta }: TranscriptItem): boolean {
  return kind === "prompt" && delivery === "withdrawn" && meta?.askId === undefined;
}
export function deriveRows(
  t: Transcript,
  extra: {
    products: ProductState;
    outbox: Outbox;
    /** Requests the policy closed after a change of mode, by key. */
    byNewMode?: ReadonlySet<string>;
    /** Where in the log the prompts that waited were read, by item. Without it they stand where they were sent. */
    closedAt?: ReadonlyMap<string, number>;
  },
  o: RowOptions = {},
): readonly ChatRow[] {
  const hidden = new Set<string>(),
    waiting = new Set<string>();
  const ordered: { seq: number; row: ChatRow | ChainStep }[] = [];
  const places = waitedPlaces(t, extra.closedAt),
    ends = turnEnds(t, places),
    turns = [...t.turns.values()];
  for (const { seq: arrived, key, state, fold } of extra.products.values()) {
    const turnId = fold.turnId?.(state) ?? turns.findLast((turn) => turn.seq < arrived)?.turnId;
    const end = turnId === undefined ? undefined : ends.get(turnId);
    // A result often arrives after its answer has ended, sometimes after the next question.
    const seq = end !== undefined && arrived > end ? end + 0.25 : arrived;
    const row = fold.row
      ? fold.row(key, state)
      : { kind: "product" as const, key, type: fold.prefix, data: state };
    if (row) {
      const standsInFor = fold.standsInFor?.(state);
      if (standsInFor !== undefined) hidden.add(standsInFor);
      ordered.push({
        seq,
        row: row.kind === "product" && standsInFor !== undefined ? { ...row, standsInFor } : row,
      });
    }
  }
  const outcomes = new Map<string, Outcome>();
  for (const [key, r] of t.requests) {
    const byNewMode = extra.byNewMode?.has(key);
    const outcome = outcomeOf(t, r, byNewMode);
    const { itemId, tool } = r.request;
    // The row of a step that ran as asked says enough. Anything else needs a word.
    const plan = !!tool && describeTool(tool).plan !== undefined;
    if (outcome && itemId !== undefined && (r.decision?.kind !== "allow" || byNewMode || plan))
      outcomes.set(itemId, outcome);
    if (needsNoCard(t, r)) continue;
    if (r.state === "open" && r.request.itemId) waiting.add(r.request.itemId);
    if (!hidden.has(key)) {
      const { at: _, seq, turnId: __, unasked: ___, ...fields } = r;
      ordered.push({
        seq,
        row: {
          kind: "request",
          via: "session",
          key,
          ...fields,
          ...(byNewMode ? { byNewMode: true } : {}),
          ...(outcome && { outcome }),
        },
      });
    }
  }
  for (const { seq, notice } of t.notices)
    ordered.push({ seq, row: { kind: "notice", key: "notice:" + seq, notice } });
  const steps = new Map<string, ChainStep>();
  for (const item of t.items.values()) {
    const { seq, itemId: key, kind, parentId, tool } = item;
    // The assistant keeps its list of steps with this tool. That is no work of its own.
    if (isStepsCall(tool)) continue;
    if (kind === "prompt") {
      if (returns(item)) continue;
      ordered.push({
        seq: places.get(key) ?? seq,
        row: {
          kind,
          key: item.clientId ?? key,
          author: author(item.meta, o),
          parts: item.content ?? [],
          delivery: item.delivery ?? "delivered",
        },
      });
    } else if (kind === "boundary") ordered.push({ seq, row: { kind, key } });
    else if (kind === "text" && !parentId)
      ordered.push({
        seq,
        row: { kind, key, author: { role: "assistant" }, text: item.text, streaming: !item.final },
      });
    else {
      const step: ChainStep = {
        item,
        children: [],
        waiting: waiting.has(key),
        running: item.status
          ? ["pending", "running", "background"].includes(item.status)
          : !item.final,
      };
      if (tool) {
        const named = o.presenters?.byName;
        const presenter = named && Object.hasOwn(named, tool.name) ? named[tool.name] : undefined;
        step.view = (presenter ?? (o.presenters?.byFamily ?? defaultPresenters)[tool.family])(
          tool,
          item,
        );
      }
      const outcome =
        outcomes.get(key) ??
        (item.status === "denied" ? { word: msg(chatCopy, "refusedStep") } : undefined);
      if (outcome) step.outcome = outcome;
      steps.set(key, step);
    }
  }
  for (const step of steps.values()) {
    const seen = new Set([step.item.itemId]);
    let parent = step.item.parentId;
    while (parent && steps.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      const ancestor = steps.get(parent);
      if (!ancestor) break;
      ancestor.waiting ||= step.waiting;
      ancestor.running ||= step.running;
      parent = ancestor.item.parentId;
    }
    const owner = step.item.parentId && steps.get(step.item.parentId);
    if (owner && !(parent && seen.has(parent))) owner.children.push(step);
    else ordered.push({ seq: step.item.seq, row: step });
  }
  const rows: ChatRow[] = [];
  const continues = continueId(t),
    // A message of this tab that the log does not show yet asks for the next answer too.
    goesOn =
      continues !== undefined &&
      !extra.outbox.has(continues) &&
      [...extra.outbox.values()].every((e) => e.delivery === "send_failed");
  for (const [turnId, end] of ends) {
    const turn = t.turns.get(turnId);
    if (turn?.outcome) {
      const ending = turnEnding(t, turn);
      ordered.push({
        seq: end + 0.5,
        row: {
          kind: "turn",
          key: "turn:" + turnId,
          outcome: turn.outcome,
          ...(ending && { ending }),
          ...(goesOn && turnId === t.lastTurn?.turnId ? { continues: true } : {}),
          ...(turn.error === undefined ? {} : { error: turn.error }),
        },
      });
    }
  }
  let chain: ChainStep[] = [];
  for (const { row } of ordered.toSorted((a, b) => a.seq - b.seq)) {
    if ("item" in row) {
      const last = rows.at(-1);
      if (last?.kind === "chain") {
        chain.push(row);
        last.waiting ||= row.waiting;
        last.running ||= row.running;
      } else {
        chain = [row];
        rows.push({
          kind: "chain",
          key: row.item.itemId,
          steps: chain,
          waiting: row.waiting,
          running: row.running,
        });
      }
    } else rows.push(row);
  }
  for (const [key, { command, delivery, failure }] of extra.outbox)
    if (!t.byClientId.has(key))
      rows.push({
        kind: "prompt",
        key,
        author: author(command.meta, o),
        parts: command.content,
        delivery,
        ...(failure ? { failure } : {}),
      });
  return rows;
}
function transportFailure(kind: TransportFailure["kind"]): TransportResult {
  return err(TransportFailures.make(kind, kind));
}
export function httpTransport(o: { fetch: FetchLike; url: string }): ChatTransport {
  return {
    async dispatch(req) {
      const data = DispatchRequestSchema.safeParse(req);
      if (!data.success) return transportFailure("invalid");
      try {
        const r = await o.fetch(o.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(data.data),
        });
        if (r.status !== 200)
          return transportFailure(
            r.status === 400
              ? "invalid"
              : r.status === 401
                ? "unauthorized"
                : r.status === 403
                  ? "forbidden"
                  : r.status === 409
                    ? "offline"
                    : "rejected",
          );
        const parsed = SettledSchema.safeParse(await r.json().catch(() => null));
        return parsed.success ? ok(parsed.data) : transportFailure("invalid");
      } catch {
        return transportFailure("offline");
      }
    },
  };
}
/** Inline wire images use the padded standard alphabet. */
export function imagePart(
  type: string,
  bytes: Uint8Array,
): Extract<Part, { type: "image" }> | undefined {
  const media = ImageMediaTypeSchema.safeParse(type);
  if (!media.success || !bytes.length) return undefined;
  const encoded = encodeBase64url(bytes).replaceAll("-", "+").replaceAll("_", "/");
  return {
    type: "image",
    mediaType: media.data,
    data: encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "="),
  };
}
export type Draft = z.output<typeof DraftSchema>;
export const DraftSchema: z.ZodType<{
  text: string;
  attachments?: readonly Extract<Part, { type: "image" }>[];
  /** The withdrawn messages this draft already got back, by client id. The chat store writes it. */
  returned?: readonly string[];
}> = z.object({
  text: z.string(),
  returned: z.array(z.string()).exactOptional(),
  attachments: z
    .array(PartSchema)
    .transform((parts) => parts.filter((p) => p.type === "image"))
    .exactOptional(),
});
/** Keep the unsent reply and attachments when adding a multiline quote. */
export function quoteMessage(draft: Draft, text: string): Draft {
  if (!text.trim()) return draft;
  const quote = text.trimEnd().replaceAll(/^/gm, "> ");
  return { ...draft, text: quote + "\n\n" + draft.text };
}

export interface DraftStore {
  load(key: string): Draft | undefined;
  save(key: string, draft: Draft): void;
  /** What all tabs of the author share, where `load` prefers the edits of this one. Without it `load` is read. */
  stored?(key: string): Draft | undefined;
}
/** Keep the latest local edit when the durable store is unavailable. Scope one instance per author. */
export function createDraftStore(storage?: DraftStore): DraftStore {
  const drafts = new Map<string, Draft>();
  return {
    load: (key) => structuredClone(drafts.get(key) ?? storage?.load(key)),
    save(key, draft) {
      drafts.set(key, structuredClone(draft));
      storage?.save(key, draft);
    },
    ...(storage && { stored: (key: string) => storage.load(key) }),
  };
}
const isBlank = ({ text, attachments }: Draft) => !text.trim() && !attachments?.length;
/** A message that goes back to the draft. */
interface Returning {
  id: string;
  content: readonly Part[];
}
function wordsOf(content: readonly Part[]): string {
  return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}
function joined(...texts: readonly string[]): string {
  return texts.filter(Boolean).join("\n\n");
}
export interface ChatOptions {
  key: string;
  feed: LogFeed;
  transport?: ChatTransport;
  clock: Clock;
  ids: IdSource;
  tabId?: string;
  meta(): Record<string, Json>;
  rows?: RowOptions;
  drafts?: DraftStore;
  logger?: Logger;
  frameAnswer?(this: void, value: Json): string;
  /** Runs before the answer of the person to a request goes out, for example to store what the request is about. With a
   * sentence that says why not, the answer stays here and the request stays open with that sentence. A `Refusal` takes
   * the sentence away again once it is not true any more. */
  beforeResponse?(
    this: void,
    request: AgentRequest,
    decision: Decision,
  ): Promise<Label | Refusal | undefined>;
}
/** Why an answer to a request did not go out. */
export interface Refusal {
  reason: Label;
  /** Resolves once the reason is gone. */
  until: Promise<void>;
}
export function createChatStore(o: ChatOptions): ChatStore {
  const listeners = new Set<() => void>(),
    outbox = new Map<string, Outgoing>(),
    products = new Map<string, ProductEntry>(),
    /** Why the last answer to a request did not count. */
    refused = new Map<string, Label>(),
    byNewMode = new Set<string>(),
    /** Where in the log the prompts that waited were read or withdrawn, by item. */
    closedAt = new Map<string, number>(),
    /** The messages of this tab, by client id. */
    sent = new Set<string>(),
    /** Messages that went back to the draft before the log knew of them. */
    unlogged = new Set<string>();
  const folds = o.rows?.products ?? [askProductFold];
  let disposed = false,
    localSendCount = 0,
    /** What went back to the draft and still stands at its start. */
    front = "",
    /** The log may hold a withdrawn message that nobody has looked at yet. */
    unread = true,
    t = emptyTranscript(),
    draft = o.drafts?.load(o.key) ?? { text: "" },
    connection: ChatState["connection"] = "connecting",
    auth: ChatState["auth"] = "ok",
    // The mode the log last named, and where it last became another one.
    lastMode: string | undefined,
    modeSince: number | undefined,
    // Settings the person chose, until the log shows what became of them.
    chosen: { settings: Settings; accepted: boolean; superseded: boolean } | undefined;
  function snapshot(): ChatState {
    const rows = deriveRows(t, { products, outbox, byNewMode, closedAt }, o.rows);
    for (const row of rows)
      if (row.kind === "request" && row.state === "open") {
        const refusal = refused.get(row.key);
        if (refusal) row.refusal = refusal;
      }
    return {
      key: o.key,
      mode: o.transport ? "live" : "read-only",
      rows,
      localSendCount,
      transcript: t,
      settings: t.settings,
      ...(t.pendingSettings || chosen
        ? { pendingSettings: { ...t.pendingSettings, ...chosen?.settings } }
        : {}),
      ...(modeSince === undefined ? {} : { modeSince }),
      offers: t.offers,
      connection,
      busy: t.openTurn !== undefined || [...outbox.values()].some((e) => e.delivery === "sending"),
      draft,
      auth,
    };
  }
  let state = snapshot();
  function emit(next = snapshot()) {
    if (disposed) return;
    state = next;
    for (const cb of listeners) cb();
  }
  /** Every edit of the person keeps the note of what the draft got back. */
  function edit(next: Draft) {
    const { returned: _, ...rest } = next;
    draft = { ...rest, ...(draft.returned?.length && { returned: draft.returned }) };
    o.drafts?.save(o.key, draft);
  }
  function giveBack(messages: readonly Returning[]) {
    const kept = o.drafts?.stored ? o.drafts.stored(o.key) : o.drafts?.load(o.key);
    // With nothing typed here, what another tab wrote meanwhile goes on.
    const here = kept && isBlank(draft) ? kept : draft;
    const held = new Set([...(draft.returned ?? []), ...(here.returned ?? [])]);
    const added = messages.filter(({ id, content }) => {
      if (held.has(id)) return false;
      if (!kept?.returned?.includes(id)) return true;
      // Another tab got it back. If it stands there no more, it was sent again or deleted.
      const words = wordsOf(content);
      return words ? kept.text.includes(words) : !!kept.attachments?.length;
    });
    // What came back in several goes keeps its order, and stays ahead of what was typed since.
    if (!here.text.startsWith(front)) front = "";
    const typed = front ? here.text.slice(front.length).replace(/^\n\n/, "") : here.text;
    front = joined(front, ...added.map((m) => wordsOf(m.content)));
    const images = added.flatMap((m) => m.content.filter((part) => part.type === "image"));
    draft = {
      ...here,
      ...(added.length > 0 && { text: joined(front, typed) }),
      ...(images.length > 0 && { attachments: [...images, ...(here.attachments ?? [])] }),
      returned: [...held, ...messages.map(({ id }) => id).filter((id) => !held.has(id))],
    };
    if (added.length) o.drafts?.save(o.key, draft);
  }
  /**
   * Gives the person back what they wrote and nobody read, once the whole log is here. A message counts as dealt with
   * when a later one of theirs is in the log, except for one that this tab sent before it had read the log. So an old
   * log on another device brings nothing back.
   */
  function takeBack() {
    if (!unread || !o.transport || connection !== "live") return;
    unread = false;
    const me = author(o.meta(), o.rows ?? {});
    const mine = [...t.items.values()].filter(
      (item) =>
        item.kind === "prompt" &&
        !isContinue(item.clientId) &&
        jsonEqual(author(item.meta, o.rows ?? {}), me),
    );
    const lastSent = Math.max(
      0,
      ...mine
        .filter((item) => item.delivery !== "withdrawn" && !sent.has(item.clientId ?? ""))
        .map((item) => item.seq),
    );
    const back = mine
      .filter((item) => returns(item) && (closedAt.get(item.itemId) ?? item.seq) > lastSent)
      .map(
        (item): Returning => ({ id: item.clientId ?? item.itemId, content: item.content ?? [] }),
      );
    const known = new Set(back.map(({ id }) => id));
    // Only what the log can bring again needs a note.
    if (draft.returned) {
      const returned = draft.returned.filter((id) => known.has(id) || unlogged.has(id));
      draft = { ...draft, returned };
    }
    if (back.some(({ id }) => !draft.returned?.includes(id))) giveBack(back);
  }
  const stop = o.feed.subscribe({
    onReset() {
      t = emptyTranscript();
      lastMode = modeSince = undefined;
      products.clear();
      refused.clear();
      byNewMode.clear();
      closedAt.clear();
      unread = true;
      connection = "resyncing";
      emit();
    },
    onPhase(p) {
      connection = p === "replaying" ? "resyncing" : p;
      takeBack();
      emit({ ...state, connection, draft });
    },
    onRows(rows) {
      const { head } = t;
      t = applyEvents(t, rows);
      for (const row of rows) {
        if (row.seq <= head) continue;
        const type = eventType(row);
        if (!type) continue;
        if (type === "settings" || type === "session_ready") {
          const mode = modeIn(row);
          if (mode !== undefined && lastMode !== undefined && mode !== lastMode)
            modeSince = row.seq;
          lastMode = mode ?? lastMode;
          if (chosen?.accepted) chosen = undefined;
          else if (chosen) chosen.superseded = true;
        }
        if (type === "item_open") unread = true;
        if (type === "item_final") {
          const item = t.items.get(finalItem(row));
          const waited = item?.delivery === "steered" || item?.delivery === "withdrawn";
          if (waited && !closedAt.has(item.itemId)) closedAt.set(item.itemId, row.seq);
          if (waited) unread = true;
        }
        const asked = type === "request_closed" ? t.requests.get(closedKey(row)) : undefined;
        if (
          asked?.state === "answered" &&
          asked.by === "policy" &&
          !asked.unasked &&
          modeSince !== undefined &&
          asked.seq < modeSince
        )
          byNewMode.add(asked.request.requestKey);
        for (const fold of folds)
          if (type.startsWith(fold.prefix)) {
            const key = fold.key(row),
              id = JSON.stringify([fold.prefix, key]),
              prev = products.get(id);
            const value = fold.fold(prev?.state, row);
            if (value === undefined) products.delete(id);
            else products.set(id, { key, fold, state: value, seq: prev?.seq ?? row.seq });
          }
      }
      for (const id of outbox.keys()) if (t.byClientId.has(id)) outbox.delete(id);
      for (const id of refused.keys()) if (t.requests.get(id)?.state !== "open") refused.delete(id);
      takeBack();
      emit();
    },
  });
  async function dispatch(command: AgentCommand): Promise<TransportResult> {
    if (!o.transport || disposed) return transportFailure("forbidden");
    const input = DispatchRequestSchema.safeParse({ key: o.key, tabId: o.tabId, command });
    if (!input.success) return transportFailure("invalid");
    const result = await o.transport.dispatch(input.data).catch(() => transportFailure("offline"));
    if (!result.ok) {
      o.logger?.warn("chat.dispatch", { kind: result.error.kind });
      if (result.error.kind === "unauthorized") {
        auth = "expired";
        emit({ ...state, auth });
      }
    }
    return result;
  }
  async function send(command: SendCommand, clear = false): Promise<TransportResult> {
    if (!o.transport || disposed) return transportFailure("forbidden");
    const { clientId } = command;
    if (!command.content.length) return transportFailure("invalid");
    if (clear) edit({ text: "" });
    sent.add(clientId);
    const entry: Outgoing = { command, at: o.clock.now(), delivery: "sending" };
    if (!outbox.has(clientId)) localSendCount++;
    outbox.set(clientId, entry);
    emit();
    const result = await dispatch(command);
    if (outbox.get(clientId) === entry) {
      if (result.ok && result.value.status === "ok")
        entry.delivery = result.value.delivery ?? "delivered";
      else {
        entry.delivery = "send_failed";
        entry.failure = msg(chatCopy, "failed");
      }
      emit();
    }
    return result;
  }
  return {
    getState: () => state,
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      disposed = true;
      stop();
      listeners.clear();
    },
    setDraft(d) {
      if (disposed) return;
      edit(d);
      emit({ ...state, draft });
    },
    send(parts) {
      const content = parts ?? [
        ...(draft.text ? [{ type: "text" as const, text: draft.text }] : []),
        ...(draft.attachments ?? []),
      ];
      return send(
        { op: "send", clientId: o.ids.next(), content, meta: o.meta() },
        parts === undefined,
      );
    },
    async retry(clientId) {
      const entry = outbox.get(clientId);
      return entry?.delivery === "send_failed" ? send(entry.command) : transportFailure("invalid");
    },
    async withdraw(clientId) {
      const result: TransportResult =
        outbox.get(clientId)?.delivery === "send_failed"
          ? ok({ status: "ok", delivery: "withdrawn" })
          : await dispatch({ op: "withdraw", clientId });
      // What the log has comes back from there.
      const entry = outbox.get(clientId);
      if (result.ok && result.value.status === "ok" && entry) {
        outbox.delete(clientId);
        const { content, meta } = entry.command;
        if (!isContinue(clientId) && meta?.askId === undefined) {
          unlogged.add(clientId);
          giveBack([{ id: clientId, content }]);
        }
        emit();
      }
      return result;
    },
    interrupt: () => dispatch({ op: "interrupt" }),
    async continue(text, clientId = continueId(t)) {
      const waits = clientId !== undefined && outbox.get(clientId);
      if (clientId === undefined || t.byClientId.has(clientId)) return transportFailure("rejected");
      if (waits && waits.delivery !== "send_failed") return transportFailure("rejected");
      return send({ op: "send", clientId, content: [{ type: "text", text }], meta: o.meta() });
    },
    async configure(settings) {
      const choice = {
        settings: { ...chosen?.settings, ...settings },
        accepted: false,
        superseded: false,
      };
      chosen = choice;
      emit();
      const result = await dispatch({ op: "configure", settings });
      choice.accepted = result.ok && result.value.status === "ok";
      if (chosen === choice && (!choice.accepted || choice.superseded)) {
        chosen = undefined;
        emit();
      }
      return result;
    },
    async respond(requestKey, d) {
      const entry = t.requests.get(requestKey);
      if (entry?.state !== "open") return transportFailure("rejected");
      const checked = checkDecision(entry.request, d);
      if (!checked.ok) return transportFailure("invalid");
      const said = await o.beforeResponse?.(entry.request, checked.value);
      const { reason, until } = said && "reason" in said ? said : { reason: said };
      const r = reason
        ? transportFailure("rejected")
        : await dispatch({ op: "respond", requestKey, decision: checked.value });
      if (t.requests.get(requestKey) === entry && (!r.ok || r.value.status !== "ok")) {
        // Offline, nobody has declined anything.
        const word = !r.ok && r.error.kind === "offline" ? "failed" : "refused";
        refused.set(requestKey, reason ?? msg(chatCopy, word));
        emit();
        void until?.then(() => {
          // A later answer may have been refused for a reason of its own.
          if (disposed || refused.get(requestKey) !== reason) return;
          refused.delete(requestKey);
          emit();
        });
      }
      return r;
    },
    async answerAsk(askId, d) {
      const ask = readAsk([...products.values()].find((e) => e.fold === askProductFold)?.state);
      if (!ask || ask.askId !== askId) return transportFailure("rejected");
      const meta = o.meta(),
        actor = meta.actor ?? meta.author;
      const result = answerSend(ask, d, {
        clientId: o.ids.next(),
        ...(typeof actor === "string" ? { actor } : {}),
        frame: o.frameAnswer ?? ((value) => JSON.stringify(value)),
      });
      return result.ok
        ? send({ ...result.value.send, meta: { ...meta, ...result.value.send.meta } })
        : transportFailure("invalid");
    },
  };
}
function eventType(row: LogRow): string | undefined {
  const b = row.body;
  return b && typeof b === "object" && !Array.isArray(b) && typeof b.type === "string"
    ? b.type
    : undefined;
}
/** The item a row completes, or an empty string. */
function finalItem(row: LogRow): string {
  const parsed = agentEventTypes.parseStoredBody(row.body, row.v);
  return parsed.ok && parsed.value.type === "item_final" ? parsed.value.itemId : "";
}
/** The key of the request a row closes, or an empty string. */
function closedKey(row: LogRow): string {
  const parsed = agentEventTypes.parseStoredBody(row.body, row.v);
  return parsed.ok && parsed.value.type === "request_closed" ? parsed.value.requestKey : "";
}
/** The mode a row puts in force or lets wait for the next answer. */
function modeIn(row: LogRow): string | undefined {
  const parsed = agentEventTypes.parseStoredBody(row.body, row.v);
  if (!parsed.ok) return undefined;
  const event = parsed.value;
  if (event.type === "settings") return event.pending?.mode ?? event.settings.mode;
  return event.type === "session_ready" ? event.settings.mode : undefined;
}
export interface PermissionChoice {
  id: Offered;
  label: Label;
  decision(feedback?: string): Decision;
}
export function permissionChoices(r: AgentRequest): readonly PermissionChoice[] {
  const plan = r.tool !== undefined && describeTool(r.tool).plan !== undefined;
  return [...new Set(r.offered)]
    .map(
      (id): PermissionChoice => ({
        id,
        label: msg(chatCopy, plan && id === "allow_once" ? "planAllow" : id),
        decision: (message = "") =>
          id === "deny"
            ? { kind: "deny", message }
            : id === "cancel"
              ? { kind: "cancel" }
              : { kind: "allow", scope: id === "allow_once" ? "once" : "session" },
      }),
    )
    .filter((c) => checkDecision(r, c.decision()).ok);
}
export const FORM_FIELD_KINDS = ["text", "multiline", "number", "boolean", "choice"] as const;
export interface FormField {
  key: string;
  title: Label;
  kind: (typeof FORM_FIELD_KINDS)[number];
  required: boolean;
  choices?: string[];
  integer?: boolean;
}
export type SubmitDecision = Extract<Decision, { kind: "submit" }>;
const fieldSchema = z.strictObject({
  type: z.enum(["string", "number", "integer", "boolean"]),
  title: z.string().optional(),
  description: z.string().optional(),
  format: z.literal("multiline").optional(),
  enum: z.array(z.string()).min(1).optional(),
});
const invalid = (path: string) =>
  err(FormFailures.make("unsupported_schema", "Unsupported schema", { path }));
export function formFields(schema: Json): Result<readonly FormField[], FormFailure> {
  const parsed = z
    .strictObject({
      type: z.literal("object"),
      properties: z.record(z.string(), fieldSchema),
      required: z.array(z.string()).optional(),
      additionalProperties: z.literal(false).optional(),
      title: z.string().optional(),
      description: z.string().optional(),
    })
    .safeParse(schema);

  if (!parsed.success) return invalid(parsed.error.issues[0]?.path.join(".") || "$");
  const { required = [], properties } = parsed.data;
  if (required.some((k) => !Object.hasOwn(properties, k))) return invalid("required");
  const fields: FormField[] = [];
  for (const [key, f] of Object.entries(properties)) {
    if (((f.enum || f.format) && f.type !== "string") || (f.enum && f.format))
      return invalid("properties." + key);
    fields.push({
      key,
      title: { data: f.title ?? key },
      required: required.includes(key),
      kind: f.enum
        ? "choice"
        : f.type === "string"
          ? (f.format ?? "text")
          : f.type === "integer"
            ? "number"
            : f.type,
      ...(f.enum ? { choices: f.enum } : {}),
      integer: f.type === "integer",
    });
  }
  return ok(fields);
}
export function submitDecision(
  fields: readonly FormField[],
  v: Record<string, Json>,
): Result<SubmitDecision, SubmitFailure> {
  const bad = Object.keys(v).filter((k) => !fields.some((f) => f.key === k));
  for (const f of fields) {
    const value = Object.hasOwn(v, f.key) ? v[f.key] : undefined;
    if (
      value === undefined
        ? !f.required
        : f.kind === "boolean"
          ? typeof value === "boolean"
          : f.kind === "number"
            ? typeof value === "number" &&
              Number.isFinite(value) &&
              (!f.integer || Number.isInteger(value))
            : typeof value === "string" &&
              (!f.required || value.length > 0) &&
              (!f.choices || f.choices.includes(value))
    )
      continue;
    bad.push(f.key);
  }
  return bad.length
    ? err(SubmitFailures.make("invalid_fields", "Invalid fields", { fields: bad }))
    : ok({ kind: "submit", content: v });
}
export function drainStep(revealed: number, target: number, dtMs: number, windowMs = 250): number {
  if (target <= revealed || windowMs <= 0) return target;
  return Math.min(
    target,
    revealed + Math.ceil(((target - revealed) * Math.max(0, dtMs)) / windowMs),
  );
}
