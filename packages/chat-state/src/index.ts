import type {
  AgentCommand,
  AgentRequest,
  AnswerDecision,
  DecidedBy,
  Decision,
  Delivery,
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
} from "@keel-kit/agent-contract/transcript";
import type { DispatchRequest } from "@keel-kit/agent-contract/wire";
import type { Cancel, Clock, FetchLike, IdSource, Json } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import type { LogFeed, LogRow } from "@keel-kit/event-log/feed";
import type { Result } from "@keel-kit/result";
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
      refusal?: Label;
    }
  | { kind: "notice"; key: string; notice: Notice }
  | { kind: "boundary"; key: string }
  | { kind: "turn"; key: string; outcome: "completed" | "interrupted" | "failed"; error?: string }
  | { kind: "product"; key: string; type: string; data: Json };
export interface ToolView {
  title: Label;
  subject?: string;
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
  standsInFor?(state: Json): string | undefined;
} // requestKey whose row it replaces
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
  withdraw(clientId: string): Promise<TransportResult>;
  interrupt(): Promise<TransportResult>;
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
  type Offered,
  type SendCommand,
} from "@keel-kit/agent-contract";
import { applyEvents, emptyTranscript } from "@keel-kit/agent-contract/transcript";
import { DispatchRequestSchema, SettledSchema } from "@keel-kit/agent-contract/wire";
import { askRequest } from "@keel-kit/ask";
import { answerSend, askEventTypes, openAsks } from "@keel-kit/ask/suspend";
import { encodeBase64url } from "@keel-kit/base";
import { type CopyNamespace, defineCopy, msg } from "@keel-kit/copy";
import type { Logger } from "@keel-kit/log";
import { createRedactor, REDACTED, redactUrl } from "@keel-kit/log/redact";
import { defineFailures, err, type FailureOf, type Failures, ok } from "@keel-kit/result";
import { z } from "zod";

const messages = {
  toolName: "Tool",
  inputValue: "Input",
  details: "Details",
  redactedInput: "Input (redacted)",
  uncertain: "Check the tool and parameters before allowing this action.",
  unknownAction: "Action and scope unavailable",
  toolDone: "Completed",
  toolFailed: "Failed",
  denied: "Denied",
  allowedOnce: "Allowed once",
  allowedSession: "Allowed for the session",
  allowedByMode: "Allowed by the new mode",
  deniedByMode: "Denied by the new mode",
  runCommand: "Run {target} with {tool}",
  readPath: "Read {target} with {tool}",
  writePath: "Write to {target} with {tool}",
  searchFor: "Search for {target} with {tool}",
  visitUrl: "Open {target} with {tool}",
  invoke: "Call {tool}",
  planMade: "Work out a plan",
  planStart: "Carry out this plan?",
  planLeaves: "The chat then leaves Plan.",
  planAllow: "Carry out",
  planAllowed: "Carried out",
  planDone: "Plan",
  retrying: "Retrying",
  rate_limited: "Rate limit reached",
  storage_loss: "Changes could not be saved",
  safety: "Safety stop",
  mode_not_offered: "The mode set for this chat is not available here. It now uses another one.",
  notice: "Session notice",
  conversation: "Conversation",
  threads: "Conversations",
  rename: "Rename",
  remove: "Delete",
  confirm: "Confirm deletion",
  save: "Save",
  image: "Image",
  attach: "Attach images",
  imageError: "Could not attach image",
  queued: "Queued",
  withdrawn: "Withdrawn",
  connecting: "Connecting",
  resyncing: "Syncing",
  live: "Connected",
  completed: "Reply complete",
  interrupted: "Stopped",
  turnError: "Reply failed",
  steps: "Activity",
  running: "Working",
  thinking: "Thinking",
  answered: "Answered",
  cancelled: "Cancelled",
  requestExpired: "Request expired",
  feedback: "Feedback for denial (optional)",
  answer: "Answer",
  submit: "Submit",
  own: "Other",
  previous: "Back",
  next: "Next",
  unsupported: "Unsupported form",
  invalid: "Check this field",
  choose: "Choose…",
  yes: "Yes",
  no: "No",
  missing: "Content unavailable",
  guarded: "Review carefully",
  decision: "Decision required",
  readOnly: "Read only",
  shell: "Run command",
  read: "Read",
  write: "Write",
  search: "Search",
  web: "Browse",
  mcp: "External tool",
  agent: "Delegate",
  other: "Tool",
  sending: "Sending",
  failed: "Could not send",
  retry: "Retry",
  withdraw: "Withdraw",
  waiting: "Needs your input",
  refused: "Request declined",
  allow_once: "Allow once",
  allow_session: "Allow for session",
  deny: "Deny",
  cancel: "Cancel",
  send: "Send",
  interrupt: "Stop",
  draft: "Write a message",
  offline: "Offline",
  expired: "Sign in again",
  mode: "Mode",
  modeNow: "Mode: {name}",
  modeNext: "From the next answer",
  modeQuestion: "The open question still counts",
  modeError: "Could not change the mode",
  modeRead: "Read",
  modeReadHint: "Looks things up and answers. Changes nothing.",
  modeAuto: "Auto",
  modeAutoHint: "Works on its own. Asks before risky steps.",
  modeFull: "Full",
  modeFullHint: "Works on its own and hardly ever asks.",
  modeAsk: "Ask",
  modeAskHint: "Asks before it changes anything.",
  modeEdits: "Edits",
  modeEditsHint: "Changes files. Asks before most commands.",
  modePlan: "Plan",
  modePlanHint: "Reads and works out a plan. Changes nothing.",
  modeCustom: "Custom",
  modeCustomHint: "Uses the rules in your own settings.",
} as const;
export const chatCopy: CopyNamespace<"chat", typeof messages> = defineCopy({
  id: "chat",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      toolName: "Werkzeug",
      inputValue: "Eingabe",
      details: "Details",
      redactedInput: "Eingabe (bereinigt)",
      uncertain: "Vor der Freigabe Werkzeug und Parameter prüfen.",
      unknownAction: "Aktion und Umfang unbekannt",
      toolDone: "Abgeschlossen",
      toolFailed: "Fehlgeschlagen",
      denied: "Abgelehnt",
      allowedOnce: "Einmal erlaubt",
      allowedSession: "Für die Sitzung erlaubt",
      allowedByMode: "Vom neuen Modus erlaubt",
      deniedByMode: "Vom neuen Modus abgelehnt",
      runCommand: "{target} mit {tool} ausführen",
      readPath: "{target} mit {tool} lesen",
      writePath: "Mit {tool} nach {target} schreiben",
      searchFor: "Mit {tool} nach {target} suchen",
      visitUrl: "{target} mit {tool} öffnen",
      invoke: "{tool} aufrufen",
      planMade: "Plan ausarbeiten",
      planStart: "Diesen Plan ausführen?",
      planLeaves: "Die Unterhaltung verlässt danach den Modus Planen.",
      planAllow: "Ausführen",
      planAllowed: "Wird ausgeführt",
      planDone: "Plan",
      retrying: "Erneuter Versuch",
      rate_limited: "Anfragelimit erreicht",
      storage_loss: "Änderungen konnten nicht gespeichert werden",
      safety: "Sicherheitsstopp",
      mode_not_offered:
        "Der eingestellte Modus ist hier nicht verfügbar. Diese Unterhaltung nutzt jetzt einen anderen.",
      notice: "Sitzungshinweis",
      conversation: "Unterhaltung",
      threads: "Unterhaltungen",
      rename: "Umbenennen",
      remove: "Löschen",
      confirm: "Löschen bestätigen",
      save: "Speichern",
      image: "Bild",
      attach: "Bilder anhängen",
      imageError: "Bild konnte nicht angehängt werden",
      queued: "In Warteschlange",
      withdrawn: "Zurückgezogen",
      connecting: "Verbindung wird hergestellt",
      resyncing: "Synchronisierung läuft",
      live: "Verbunden",
      completed: "Antwort abgeschlossen",
      interrupted: "Angehalten",
      turnError: "Antwort fehlgeschlagen",
      steps: "Aktivität",
      running: "In Arbeit",
      thinking: "Überlegung",
      answered: "Beantwortet",
      cancelled: "Abgebrochen",
      requestExpired: "Anfrage abgelaufen",
      feedback: "Begründung bei Ablehnung (optional)",
      answer: "Antworten",
      submit: "Absenden",
      own: "Andere Antwort",
      previous: "Zurück",
      next: "Weiter",
      unsupported: "Nicht unterstütztes Formular",
      invalid: "Eingabe prüfen",
      choose: "Auswählen…",
      yes: "Ja",
      no: "Nein",
      missing: "Inhalt nicht verfügbar",
      guarded: "Sorgfältig prüfen",
      decision: "Entscheidung erforderlich",
      readOnly: "Schreibgeschützt",
      shell: "Befehl ausführen",
      read: "Lesen",
      write: "Schreiben",
      search: "Suchen",
      web: "Im Web suchen",
      mcp: "Externes Werkzeug",
      agent: "Delegieren",
      other: "Werkzeug",
      sending: "Wird gesendet",
      failed: "Senden fehlgeschlagen",
      retry: "Erneut versuchen",
      withdraw: "Zurückziehen",
      waiting: "Eingabe erforderlich",
      refused: "Anfrage abgelehnt",
      allow_once: "Einmal erlauben",
      allow_session: "Für Sitzung erlauben",
      deny: "Ablehnen",
      cancel: "Abbrechen",
      send: "Senden",
      interrupt: "Anhalten",
      draft: "Nachricht schreiben",
      offline: "Offline",
      expired: "Erneut anmelden",
      mode: "Modus",
      modeNow: "Modus: {name}",
      modeNext: "Ab der nächsten Antwort",
      modeQuestion: "Die offene Frage gilt weiter",
      modeError: "Modus nicht geändert",
      modeRead: "Lesen",
      modeReadHint: "Schlägt nach und antwortet. Ändert nichts.",
      modeAuto: "Auto",
      modeAutoHint: "Arbeitet selbstständig. Fragt vor riskanten Schritten.",
      modeFull: "Voll",
      modeFullHint: "Arbeitet selbstständig und fragt fast nie.",
      modeAsk: "Fragen",
      modeAskHint: "Fragt vor jeder Änderung.",
      modeEdits: "Bearbeiten",
      modeEditsHint: "Ändert Dateien. Fragt vor den meisten Befehlen.",
      modePlan: "Planen",
      modePlanHint: "Liest und arbeitet einen Plan aus. Ändert nichts.",
      modeCustom: "Eigene",
      modeCustomHint: "Nutzt die Regeln aus den eigenen Einstellungen.",
    },
  },
});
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

export interface ToolPhrasing {
  activity: Label;
  permission: Label;
  /** What else an approval does, as a second line of the question. */
  permissionHint?: Label;
  outcome: Label;
}
export interface ToolFormat {
  name: string;
  server?: string;
  family: ToolFamily;
  describe(input: Readonly<Record<string, Json>>): ToolPhrasing | undefined;
}
/** Bind a trusted formatter to an exact set of validated string arguments. */
export function toolFormat<K extends string>(spec: {
  name: string;
  server?: string;
  family: ToolFamily;
  fields: Record<K, (value: string) => boolean>;
  phrase: (values: Readonly<Record<K, string>>) => ToolPhrasing;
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
    describe(input) {
      return matches(input) ? spec.phrase(input) : undefined;
    },
  };
}
export interface ToolDescription {
  fields: readonly { key: Label; value: Label }[];
  phrasing?: ToolPhrasing;

  title: Label;
  parameters: string;
  /** The plan a person is asked to approve, as Markdown. It is not repeated in `parameters`. */
  plan?: string;
  raw: string;
  /** Something in the input was taken out before it is shown. */
  redacted: boolean;
  uncertain: boolean;
}
/** The tool with which Claude leaves plan mode. The person approves the plan on its request. */
const planTool = "ExitPlanMode";
function listed(input: readonly (readonly [string, Json])[]) {
  return input.map(([k, v]) => k + " = " + JSON.stringify(v)).join(" · ");
}
// Never derive an action from a generated title, description or justification.
// Promote one known argument and keep every other key beside it, even for known tools.
export function describeTool(call: ToolCall, formats: readonly ToolFormat[] = []): ToolDescription {
  const input = safeJson(call.input);
  const raw = JSON.stringify(input, null, 2),
    redacted = JSON.stringify(input) !== JSON.stringify(call.input);
  const tool = [call.server, call.name]
    .filter(Boolean)
    .map((v) => JSON.stringify(clean(v ?? "")))
    .join(" / ");
  const record = input && typeof input === "object" && !Array.isArray(input) ? input : undefined;

  const entries = record ? Object.entries(record) : [];
  const fields = [
    { key: msg(chatCopy, "toolName"), value: { data: tool } },
    ...(entries.length
      ? entries.map(([key, value]) => ({
          key: { data: key },
          value: { data: JSON.stringify(value) },
        }))
      : [{ key: msg(chatCopy, "inputValue"), value: { data: JSON.stringify(input) } }]),
  ];
  const { family } = call;
  if (record) {
    const format = formats.find(
      (f) => f.server === call.server && f.name === call.name && f.family === family,
    );
    const phrasing = format?.describe(record);
    if (phrasing)
      return {
        title: phrasing.activity,
        phrasing,
        fields,
        raw,
        redacted,
        parameters: "",
        uncertain: false,
      };
  }

  const plan = record?.plan;
  if (
    call.name === planTool &&
    call.server === undefined &&
    typeof plan === "string" &&
    plan.trim()
  ) {
    const title = msg(chatCopy, "planMade");
    return {
      title,
      phrasing: {
        activity: title,
        permission: msg(chatCopy, "planStart"),
        permissionHint: msg(chatCopy, "planLeaves"),
        outcome: msg(chatCopy, "planDone"),
      },
      plan,
      parameters: listed(entries.filter(([k]) => k !== "plan")),
      fields,
      raw,
      redacted,
      uncertain: false,
    };
  }

  const spec =
    family === "shell"
      ? (["runCommand", "command"] as const)
      : family === "read" || family === "write"
        ? ([
            family === "read" ? "readPath" : "writePath",
            record?.file_path !== undefined ? "file_path" : "path",
          ] as const)
        : family === "search"
          ? (["searchFor", record?.query !== undefined ? "query" : "pattern"] as const)
          : family === "web"
            ? (["visitUrl", "url"] as const)
            : undefined;
  if (record && spec) {
    const [key, field] = spec;
    const target = record[field];
    if (typeof target === "string" && target.trim()) {
      return {
        title: msg(chatCopy, key, { tool, target: JSON.stringify(target) }),
        raw,
        redacted,
        fields,
        uncertain: false,
        parameters: Object.entries(record)
          .filter(([k]) => k !== field)
          .map(([k, v]) => JSON.stringify(k) + " = " + JSON.stringify(v))
          .join(" · "),
      };
    }
  }
  return {
    title: msg(chatCopy, "invoke", { tool }),
    parameters: entries.length ? listed(entries) : JSON.stringify(input),
    fields,
    raw,
    redacted,
    uncertain: true,
  };
}

function present(call: ToolCall, item: TranscriptItem): ToolView {
  const text = clean(item.toolOutput || (typeof item.output === "string" ? item.output : ""));
  const description = describeTool(call);
  const value = safeJson(item.output ?? null);
  return {
    title: description.title,
    subject: description.parameters,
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
export function deriveRows(
  t: Transcript,
  extra: {
    products: ProductState;
    outbox: Outbox;
    /** Requests the policy closed after a change of mode, by key. */
    byNewMode?: ReadonlySet<string>;
  },
  o: RowOptions = {},
): readonly ChatRow[] {
  const hidden = new Set<string>(),
    waiting = new Set<string>();
  const ordered: { seq: number; row: ChatRow | ChainStep }[] = [];
  for (const { seq, key, state, fold } of extra.products.values()) {
    const row = fold.row
      ? fold.row(key, state)
      : { kind: "product" as const, key, type: fold.prefix, data: state };
    if (row) {
      ordered.push({ seq, row });
      const replaced = fold.standsInFor?.(state);
      if (replaced !== undefined) hidden.add(replaced);
    }
  }
  for (const [key, r] of t.requests) {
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
          ...(extra.byNewMode?.has(key) ? { byNewMode: true } : {}),
        },
      });
    }
  }
  for (const { seq, notice } of t.notices)
    ordered.push({ seq, row: { kind: "notice", key: "notice:" + seq, notice } });
  const steps = new Map<string, ChainStep>();
  for (const item of t.items.values()) {
    const { seq, itemId: key, kind, parentId, tool } = item;
    if (kind === "prompt")
      ordered.push({
        seq,
        row: {
          kind,
          key: item.clientId ?? key,
          author: author(item.meta, o),
          parts: item.content ?? [],
          delivery: item.delivery ?? "delivered",
        },
      });
    else if (kind === "boundary") ordered.push({ seq, row: { kind, key } });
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
  // A turn stores its start seq. The order entry seats its outcome after its last item.
  let position = 0;
  for (const entry of t.order) {
    if (entry.type === "notice") position = entry.seq;
    if (entry.type === "item") position = t.items.get(entry.itemId)?.seq ?? position;
    if (entry.type === "request") position = t.requests.get(entry.requestKey)?.seq ?? position;
    if (entry.type === "turn_ended") {
      const turn = t.turns.get(entry.turnId);
      if (turn?.outcome) {
        position = Math.max(position, turn.seq);
        ordered.push({
          seq: position + 0.5,
          row: {
            kind: "turn",
            key: "turn:" + turn.turnId,
            outcome: turn.outcome,
            ...(turn.error === undefined ? {} : { error: turn.error }),
          },
        });
      }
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
export interface Draft {
  text: string;
  attachments?: readonly Extract<Part, { type: "image" }>[];
}
export interface DraftStore {
  load(key: string): Draft | undefined;
  save(key: string, draft: Draft): void;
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
}
export function createChatStore(o: ChatOptions): ChatStore {
  const listeners = new Set<() => void>(),
    outbox = new Map<string, Outgoing>(),
    products = new Map<string, ProductEntry>(),
    refused = new Set<string>(),
    byNewMode = new Set<string>();
  const folds = o.rows?.products ?? [askProductFold];
  let disposed = false,
    localSendCount = 0,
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
    const rows = deriveRows(t, { products, outbox, byNewMode }, o.rows);
    for (const row of rows)
      if (row.kind === "request" && row.state === "open" && refused.has(row.key))
        row.refusal = msg(chatCopy, "refused");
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
  const stop = o.feed.subscribe({
    onReset() {
      t = emptyTranscript();
      lastMode = modeSince = undefined;
      products.clear();
      refused.clear();
      byNewMode.clear();
      connection = "resyncing";
      emit();
    },
    onPhase(p) {
      connection = p === "replaying" ? "resyncing" : p;
      emit({ ...state, connection });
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
      for (const id of refused) if (t.requests.get(id)?.state !== "open") refused.delete(id);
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
    if (clear) {
      draft = { text: "" };
      o.drafts?.save(o.key, draft);
    }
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
      draft = d;
      o.drafts?.save(o.key, d);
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
      if (outbox.get(clientId)?.delivery === "send_failed") {
        outbox.delete(clientId);
        emit();
        return ok({ status: "ok", delivery: "withdrawn" });
      }
      const result = await dispatch({ op: "withdraw", clientId });
      if (result.ok && result.value.status === "ok" && outbox.delete(clientId)) emit();
      return result;
    },
    interrupt: () => dispatch({ op: "interrupt" }),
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
      const r = await dispatch({ op: "respond", requestKey, decision: checked.value });
      if (t.requests.get(requestKey) === entry && (!r.ok || r.value.status !== "ok")) {
        refused.add(requestKey);
        emit();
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
