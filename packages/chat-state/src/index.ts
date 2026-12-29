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
  | { kind: "turn"; key: string; outcome: "completed" | "interrupted" | "failed"; error?: string }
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
  joinAnswer,
  type Offered,
  PartSchema,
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
  more: "More",
  file: "File",
  changed: "Change",
  uncertain: "This app does not know this step. Check what it does before you allow it.",
  unknownAction: "Action and scope unavailable",
  toolFailed: "Failed",
  denied: "Denied",
  allowedOnce: "Allowed once",
  allowedSession: "Allowed for this chat",
  allowedByMode: "Allowed by the new mode",
  deniedByMode: "Denied by the new mode",
  runCommand: "Run {target}",
  runCommandAsk: "Run {target}?",
  runCommandNow: "Running {target}…",
  runCommandDone: "Ran {target}",
  readPath: "Read {target}",
  readPathAsk: "Read {target}?",
  readPathNow: "Reading {target}…",
  readPathDone: "Read {target}",
  writePath: "Write to {target}",
  writePathAsk: "Write to {target}?",
  writePathNow: "Writing to {target}…",
  writePathDone: "Wrote to {target}",
  writeFiles: { plural: "n", forms: { one: "Write to {n} file", other: "Write to {n} files" } },
  writeFilesAsk: {
    plural: "n",
    forms: { one: "Write to {n} file?", other: "Write to {n} files?" },
  },
  writeFilesNow: {
    plural: "n",
    forms: { one: "Writing to {n} file…", other: "Writing to {n} files…" },
  },
  writeFilesDone: { plural: "n", forms: { one: "Wrote to {n} file", other: "Wrote to {n} files" } },
  searchFor: "Search for {target}",
  searchForAsk: "Search for {target}?",
  searchForNow: "Searching for {target}…",
  searchForDone: "Searched for {target}",
  visitUrl: "Open {target}",
  visitUrlAsk: "Open {target}?",
  visitUrlNow: "Opening {target}…",
  visitUrlDone: "Opened {target}",
  allowTool: "Allow “{tool}”?",
  refusedByMode: "Not allowed in this mode",
  refusedStep: "Not allowed",
  notDone: "Not done",
  planMade: "Work out a plan",
  planNow: "Working out a plan…",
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
  steps: { plural: "n", forms: { one: "{n} step", other: "{n} steps" } },
  thinking: "Thinking…",
  thought: "Thought about it",
  answered: "Answered",
  cancelled: "Cancelled",
  requestExpired: "Request expired",
  addReason: "Add a reason",
  feedback: "Reason for denying",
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
  readOnly: "Read only",
  shell: "Run command",
  read: "Read",
  write: "Write",
  search: "Search",
  web: "Browse",
  mcp: "External tool",
  agent: "Delegate",
  other: "Tool",
  failed: "Could not send",
  retry: "Retry",
  withdraw: "Withdraw",
  waiting: "Needs your input",
  refused: "Request declined",
  allow_once: "Allow once",
  allow_session: "Allow for this chat",
  deny: "Deny",
  cancel: "Cancel",
  draft: "Write a message",
  skip: "Skip to message box",
  messageActions: "Message actions",
  copyMessage: "Copy message",
  quoteMessage: "Quote in reply",
  newQuestion: "New question",
  newAnswer: "New answer",
  newest: "Newest message",
  threadActions: "Conversation actions",
  resultActions: "Result actions",
  actionFailed: "That did not work",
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
      more: "Mehr",
      file: "Datei",
      changed: "Änderung",
      uncertain: "Diese App kennt den Schritt nicht. Bitte prüfen, bevor er erlaubt wird.",
      unknownAction: "Aktion und Umfang unbekannt",
      toolFailed: "Fehlgeschlagen",
      denied: "Abgelehnt",
      allowedOnce: "Einmal erlaubt",
      allowedSession: "In diesem Chat erlaubt",
      allowedByMode: "Vom neuen Modus erlaubt",
      deniedByMode: "Vom neuen Modus abgelehnt",
      runCommand: "{target} ausführen",
      runCommandAsk: "{target} ausführen?",
      runCommandNow: "{target} läuft…",
      runCommandDone: "{target} ausgeführt",
      readPath: "{target} lesen",
      readPathAsk: "{target} lesen?",
      readPathNow: "Liest {target}…",
      readPathDone: "{target} gelesen",
      writePath: "In {target} schreiben",
      writePathAsk: "In {target} schreiben?",
      writePathNow: "Schreibt in {target}…",
      writePathDone: "In {target} geschrieben",
      writeFiles: {
        plural: "n",
        forms: { one: "In {n} Datei schreiben", other: "In {n} Dateien schreiben" },
      },
      writeFilesAsk: {
        plural: "n",
        forms: { one: "In {n} Datei schreiben?", other: "In {n} Dateien schreiben?" },
      },
      writeFilesNow: {
        plural: "n",
        forms: { one: "Schreibt in {n} Datei…", other: "Schreibt in {n} Dateien…" },
      },
      writeFilesDone: {
        plural: "n",
        forms: { one: "In {n} Datei geschrieben", other: "In {n} Dateien geschrieben" },
      },
      searchFor: "Nach {target} suchen",
      searchForAsk: "Nach {target} suchen?",
      searchForNow: "Sucht nach {target}…",
      searchForDone: "Nach {target} gesucht",
      visitUrl: "{target} öffnen",
      visitUrlAsk: "{target} öffnen?",
      visitUrlNow: "Öffnet {target}…",
      visitUrlDone: "{target} geöffnet",
      allowTool: "„{tool}“ erlauben?",
      refusedByMode: "In diesem Modus nicht erlaubt",
      refusedStep: "Nicht erlaubt",
      notDone: "Nicht ausgeführt",
      planMade: "Plan ausarbeiten",
      planNow: "Arbeitet einen Plan aus…",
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
      steps: { plural: "n", forms: { one: "{n} Schritt", other: "{n} Schritte" } },
      thinking: "Denkt nach…",
      thought: "Nachgedacht",
      answered: "Beantwortet",
      cancelled: "Abgebrochen",
      requestExpired: "Anfrage abgelaufen",
      addReason: "Ablehnung begründen",
      feedback: "Grund für die Ablehnung",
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
      readOnly: "Schreibgeschützt",
      shell: "Befehl ausführen",
      read: "Lesen",
      write: "Schreiben",
      search: "Suchen",
      web: "Im Web suchen",
      mcp: "Externes Werkzeug",
      agent: "Delegieren",
      other: "Werkzeug",
      failed: "Senden fehlgeschlagen",
      retry: "Erneut versuchen",
      withdraw: "Zurückziehen",
      waiting: "Eingabe erforderlich",
      refused: "Anfrage abgelehnt",
      allow_once: "Einmal erlauben",
      allow_session: "In diesem Chat erlauben",
      deny: "Ablehnen",
      cancel: "Abbrechen",
      draft: "Nachricht schreiben",
      skip: "Zum Nachrichtenfeld",
      messageActions: "Nachrichtenaktionen",
      copyMessage: "Nachricht kopieren",
      quoteMessage: "In Antwort zitieren",
      newQuestion: "Neue Frage",
      newAnswer: "Neue Antwort",
      newest: "Neueste Nachricht",
      threadActions: "Unterhaltungsaktionen",
      resultActions: "Aktionen zum Ergebnis",
      actionFailed: "Das hat nicht geklappt",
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
} as const satisfies Record<ToolFamily, readonly (readonly [keyof typeof messages, string])[]>;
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
    const format = formats.find(
      (f) => f.server === call.server && f.name === call.name && f.family === family,
    );
    const phrasing = format?.describe(record);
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
  const text = clean(item.toolOutput || (typeof item.output === "string" ? item.output : ""));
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
/** The position after which nothing of a turn follows, for every turn that has ended. */
function turnEnds(t: Transcript): Map<string, number> {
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
      if (item && !next) position = item.seq;
    }
    if (entry.type === "turn_ended") {
      const turn = t.turns.get(entry.turnId);
      if (turn?.outcome) ends.set(turn.turnId, Math.max(position, turn.seq));
    }
  }
  return ends;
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
  const ends = turnEnds(t),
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
  for (const [turnId, end] of ends) {
    const turn = t.turns.get(turnId);
    if (turn?.outcome)
      ordered.push({
        seq: end + 0.5,
        row: {
          kind: "turn",
          key: "turn:" + turnId,
          outcome: turn.outcome,
          ...(turn.error === undefined ? {} : { error: turn.error }),
        },
      });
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
}> = z.object({
  text: z.string(),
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
  };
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
