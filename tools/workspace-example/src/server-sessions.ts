import {
  agentEventTypes,
  type InprocTool,
  type InprocToolContext,
  SettingsSchema,
  stepsTool,
} from "@keel-kit/agent-contract";
import { scriptedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import {
  applyEvents,
  emptyTranscript,
  endingOf,
  type Transcript,
} from "@keel-kit/agent-contract/transcript";
import { DispatchRequestSchema } from "@keel-kit/agent-contract/wire";
import { createMessagesBackend } from "@keel-kit/agent-messages";
import { createSessionManager, endUnfinished } from "@keel-kit/agent-sessions";
import { createDispatchHandler, DispatchAuthFailures } from "@keel-kit/agent-sessions/http";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { type Json, jsonEqual, sleep, systemClock, systemIds, systemRandom } from "@keel-kit/base";
import { isContinue, threadFacts } from "@keel-kit/chat-state/threads";
import {
  applyOnce,
  audienceSlide,
  callIds,
  changeOutput,
  DocumentOutputSchema,
  type DocumentState,
  documentStatus,
  draftRevision,
  type Origin,
  type OriginQuery,
  operationFor,
  presentationOf,
  type Revision,
  resolveVersion,
  revisionNumber,
  savedRevisions,
  slideFieldId,
  type Task,
  TaskStartedSchema,
  workbookTable,
} from "@keel-kit/documents";
import {
  composeVersionOf,
  createEventLog,
  createSink,
  defineEventTypes,
  type EventLog,
  type Write,
} from "@keel-kit/event-log";
import { sqliteLogStore } from "@keel-kit/event-log-sqlite";
import { sseResponse } from "@keel-kit/log-stream/server";
import { err, ok } from "@keel-kit/result";
import { createWriteGate, transaction } from "@keel-kit/sqlite-kit";
import { z } from "zod";
import { assistant, changeSet, stillNeeded } from "./assistant.ts";
import { unfit } from "./figures.ts";
import { author, fixtures } from "./fixture.ts";
import { correcting } from "./job.ts";
import { counting, createLimits, MODEL } from "./limit.ts";
import { sources } from "./logs.ts";
import { answersIn, type Conversation, messageSchema, standard, textOf } from "./protocol.ts";
import { isGoOn, requestOf } from "./request.ts";
import {
  approvedRevisionId,
  forbidden,
  prefix,
  type Repository,
  unavailable,
} from "./server-store.ts";
import {
  ChangedSchema,
  ChangesSchema,
  DRAFT,
  FAILED,
  HeldBack,
  insteadNote,
  LookSchema,
  LookUpSchema,
  MOVED,
  OutcomeSchema,
  SEND_TOOL,
  SendSchema,
  type Sent,
  SentSchema,
  StartSchema,
  slideTools,
  UNDONE,
  UNSAVED,
  WAITS,
  workbookTools,
} from "./tools.ts";

const outputTypes = defineEventTypes({
  prefix: "document.",
  version: 1,
  types: { "document.output": DocumentOutputSchema },
});
const taskTypes = defineEventTypes({
  prefix: "task.",
  version: 1,
  types: { "task.started": TaskStartedSchema },
});
const page = { limit: 200, maxBytes: 1_000_000 };
const handleSchema = z.object({
  handle: z.string(),
  settings: SettingsSchema.exactOptional(),
  provisional: z.literal(true).exactOptional(),
});
// The shape zod itself gives to data that JSON can hold.
const JsonSchema: z.ZodType<Json> = z.json();

/** What a task that was to send its report has made of that. */
function sentIn({ items }: Transcript): { sent?: string | null } {
  const all = [...items.values()];
  const done = all.findLast(
    ({ tool, status }) => tool?.name === SEND_TOOL && status === "completed",
  );
  const to = SendSchema.safeParse(done?.tool?.input).data?.to;
  if (to !== undefined) return { sent: to };
  const wanted = all.some(({ kind, content }) => {
    const request = kind === "prompt" ? requestOf(textOf(content)) : undefined;
    return request?.kind === "send" || (request?.kind === "check" && request.send);
  });
  return wanted ? { sent: null } : {};
}
const numberOf = (state: DocumentState, revision: Revision | undefined) =>
  revision ? revisionNumber(state, revision.id) : null;
/** Follows each conversation from where it was read last, because every tab asks for its state every second. */
function transcripts(log: EventLog) {
  const known = new Map<string, Transcript>();
  return async (key: string) => {
    let t = known.get(key) ?? emptyTranscript();
    for (;;) {
      const rows = await log.read(key, t.head, page);
      t = applyEvents(t, rows.entries);
      known.set(key, t);
      if (!rows.more) return t;
    }
  };
}

async function pause(ms: number, signal: AbortSignal) {
  const waited = await sleep(ms, { clock: systemClock, signal });
  if (!waited.ok) throw new Error("It was stopped.");
}

/** Whether a task may read this. One that a person opened reads what the person can read. */
const mayRead = ({ documentIds, reads: listed = [], startedBy }: Task, id: string) =>
  !startedBy || documentIds.includes(id) || listed.some((source) => source.id === id);
export interface SessionOptions {
  /** A browser host must let the requesting tab store its pending edits before an automatic send. */
  prepareDraft?(
    this: void,
    tabId: string,
    documentId: string,
    signal: AbortSignal,
  ): Promise<boolean>;
  /** Passes while the assistant reads and edits, so an author can type in the meantime and the chat says what goes on. */
  thinkingMs?: number;
  /** Passes between an effect of a tool and the note of its result. Set it to end the process in that moment and see
   * that nothing happens twice. */
  holdMs?: number;
}
// The host keeps the document for rebasing. Even a recovered tool call returns only the outcome for a slide.
const outcome = (state: DocumentState, applied: string[], suggested: string[]) =>
  JSON.stringify({
    applied,
    suggested,
    ...(!presentationOf(state.draft) && { report: state.draft }),
  });

export async function connectSessions(
  store: Repository,
  { thinkingMs = 3000, holdMs = 0, prepareDraft }: SessionOptions = {},
) {
  const { db } = store;
  const records = sqliteLogStore({
    db,
    prefix,
    clock: systemClock,
    gate: createWriteGate(db, systemClock),
    versionOf: composeVersionOf(agentEventTypes, outputTypes, taskTypes),
  });
  const log = createEventLog({
    reader: records,
    writer: records,
    clock: systemClock,
    maxQueued: 256,
    readPage: page,
  });
  await log.start();
  async function publish() {
    for (const {
      id,
      value: { key, body },
    } of store.outbox()) {
      const result = await log.write(key, [{ op: "upsert", key: id, body }]);
      if (result.status === "landed") store.drop("outbox", id);
    }
  }
  const transcript = transcripts(log);
  // The list has the newest first, and the first fixture belongs at the top.
  for (const seed of fixtures().toReversed()) {
    const key = seed.task.sessionKey;
    if (store.taskFor(key)) continue;
    // Each result stands above the answer that made it, as it does when a tool makes it.
    const writes: Write[] = [];
    for (const body of seed.events) {
      const { state, task } = seed;
      if (body.type === "item_open" && body.kind === "text") {
        const { turnId } = body;
        const made =
          state.revisions.find((r) => r.origins.some((o) => o.turnId === turnId)) ??
          state.changes.find((c) => c.origin?.turnId === turnId);
        const event = made && store.output(task, state, made.id);
        if (event) writes.push({ op: "upsert", key: event.id, body: event.body });
      }
      writes.push({ op: "append", body });
    }
    const result = await log.write(key, writes, { producer: { id: "initial", batch: 1 } });
    if (result.status === "scope_gone") throw new Error("Missing session");
    transaction(db, () => store.insert(seed));
  }
  const sinkFor = (key: string) => createSink(log, key, { route: agentLogRoute() });

  /** Keeps what a task that a chat started has made of its reports, once this turn is over. */
  async function settle(task: Task, turnId: string) {
    const t = await transcript(task.sessionKey);
    const [clientId = ""] = t.turns.get(turnId)?.clientIds ?? [];
    const itemId = t.byClientId.get(clientId);
    if (!itemId) return;
    store.keep(task, { sessionKey: task.sessionKey, turnId, itemId }, isContinue(clientId));
  }
  const everyTask = () => store.library().tasks;
  // Whatever the last process left open ends first. Then the results that it could not keep are kept, and what it had
  // not told the chats yet follows.
  await endUnfinished({ log, keys: everyTask().map((task) => task.sessionKey), sinkFor });
  for (const task of everyTask()) {
    const { lastTurn } = await transcript(task.sessionKey);
    if (task.startedBy && lastTurn) await settle(task, lastTurn.turnId);
  }
  await publish();
  const limits = createLimits({
    db,
    clock: systemClock,
    isOn: () => store.settings().limit,
    raised: {
      get: (key) => store.read("limit", key, z.number()),
      put: (key, micros) => store.put("limit", key, micros),
    },
  });

  function access(key: string) {
    return !store.settings().hideSource && !!store.taskFor(key);
  }
  async function resolve({ documentId, revisionId, origin }: OriginQuery) {
    const { sessionKey, turnId, itemId } = origin;
    if (!access(sessionKey) || !store.taskFor(sessionKey)?.documentIds.includes(documentId))
      return unavailable();
    const doc = store.current(documentId);
    const revision = doc && resolveVersion(doc, revisionId)?.saved;
    const matches = (o: Origin | undefined) => jsonEqual(o, origin);
    if (
      !revision ||
      !(
        revision.origins.some(matches) ||
        doc?.changes.some((c) => matches(c.origin) && c.base === revisionId)
      )
    )
      return unavailable();
    const t = await transcript(sessionKey);
    const prompt = t.items.get(itemId);
    const turn = t.turns.get(turnId);
    if (
      !access(sessionKey) ||
      prompt?.kind !== "prompt" ||
      !prompt.clientId ||
      prompt.turnId !== turnId ||
      !turn?.clientIds.includes(prompt.clientId)
    )
      return unavailable();
    const text = textOf(prompt.content);
    return text ? ok({ origin, text }) : unavailable();
  }

  /** What the list of tasks says about the conversations. */
  async function threads(): Promise<Conversation[]> {
    if (store.settings().hideSource) return [];
    const all = everyTask().map(async ({ sessionKey: key, title, documentIds, startedBy }) => {
      const t = await transcript(key);
      const facts = threadFacts(t);
      // What waits for an answer of the person: in Full nothing does, and in Read nothing is sent at all.
      const { mode = standard.modes.start } = t.settings;
      const row: Conversation = {
        ...facts,
        phase: manager.phase(key),
        ...(facts.steps?.title && correcting(facts.steps.current) && { correcting: true }),
        key,
        title,
        updatedAt: [...t.turns.values()].at(-1)?.at ?? 0,
        answers: answersIn(t),
        documentId: documentIds[0] ?? "",
        asks: !!startedBy && mode === standard.modes.start,
        ...(startedBy && sentIn(t)),
        ...(store.settings().limit && {
          // The next step would not have fitted, so the limit is reached whatever is left of it.
          used: facts.ending === "limit" ? 1 : await limits.used(key),
        }),
      };
      return row;
    });
    return Promise.all(all);
  }

  /** The report as the assistant of a conversation read it last. It writes its changes against that. */
  const reads = new Map<string, DocumentState>();
  interface Call extends InprocToolContext {
    key: string;
    documentId: string;
    /** What the task may do, as it stands now. */
    task: Task;
    /** The IDs of the one effect that this call has. */
    ids: ReturnType<typeof callIds>;
  }
  type Work = (call: Call, input: Json) => Promise<Json> | Json;
  /** What a call has done already, as the store has it. */
  type Recorded = (call: Pick<Call, "documentId" | "ids">) => Json | undefined;
  /** The same guard for every tool. What a task may touch follows from its facts, whatever the assistant asks for. One
   * with an effect has `recorded`, which finds the effect again after a restart and keeps it from happening twice. */
  function tool(
    key: string,
    spec: Omit<InprocTool, "run" | "recover" | "inputSchema"> & { input: z.ZodType },
    run: Work,
    recorded: Recorded = () => undefined,
  ): InprocTool {
    const { input: schema, ...rest } = spec;
    return {
      ...rest,
      inputSchema: JsonSchema.parse(z.toJSONSchema(schema)),
      async run(input, ctx) {
        const context = messageSchema.safeParse(ctx.context);
        if (!context.success || !ctx.callId || !schema.safeParse(input).success)
          return { content: "This call is incomplete.", isError: true };
        const task = access(key) ? store.taskFor(key) : undefined;
        if (!task) return { content: "The report is out of reach.", isError: true };
        const ids = callIds(key, ctx.callId);
        const { documentId } = context.data;
        try {
          return {
            content:
              recorded({ documentId, ids }) ??
              (await run({ ...ctx, key, documentId, task, ids }, input)),
          };
        } catch (cause) {
          // A stop is no failure. The call stays open, and `recover` says later what became of it.
          if (ctx.signal.aborted) throw cause;
          return {
            content:
              cause instanceof HeldBack
                ? cause.message
                : FAILED + (cause instanceof Error ? cause.message : ""),
            isError: true,
          };
        }
      },
      async recover({ callId, context }) {
        // The store is the only witness, and it writes the effect and its record together.
        const ids = callIds(key, callId);
        const about = messageSchema.safeParse(context).data;
        const documentIds = [about?.documentId ?? [], store.taskFor(key)?.documentIds ?? []].flat();
        for (const documentId of documentIds) {
          const content = recorded({ documentId, ids });
          if (content !== undefined) return { content };
        }
        return { content: UNDONE, isError: true };
      },
    };
  }
  /** The report of the call, if the task may change it. */
  function own({ task, documentId }: Call): DocumentState {
    const state = task.documentIds.includes(documentId) ? store.current(documentId) : undefined;
    if (!state) throw new Error("This task may not change the report.");
    return state;
  }
  /** The turn and the message it answers, so that what a call did stands with its answer. */
  function originOf({ key, turnId, promptId }: Call): Origin {
    if (!turnId || !promptId) throw new Error("This backend does not say which turn is running.");
    return { sessionKey: key, turnId, itemId: promptId };
  }
  /** After an effect, before anybody hears of it. */
  async function landed(signal: AbortSignal) {
    if (holdMs) await sleep(holdMs, { clock: systemClock, signal });
    await publish();
  }

  const changed = ({
    documentId,
    ids: { changeId },
  }: Parameters<Recorded>[0]): string | undefined => {
    const state = store.current(documentId);
    const made = state && changeOutput(state, changeId);
    if (!made) return undefined;
    const applied = made.kind === "edited" ? made.applied.map((group) => group.title) : [];
    const all = state.changes.find(({ id }) => id === changeId)?.groups ?? [];
    const suggested = all.map(({ title }) => title).filter((title) => !applied.includes(title));
    return outcome(state, applied, suggested);
  };
  const change =
    (kind: "apply" | "propose"): Work =>
    async (call, input) => {
      own(call);
      const { key, documentId, ids, signal } = call;
      await pause((2 * thinkingMs) / 3, signal);
      const { changes } = ChangesSchema.parse(input);
      const now = own(call);
      const source = reads.get(key) ?? now;
      const deck = presentationOf(source.draft);
      if (deck) {
        const { selection } = messageSchema.parse(call.context);
        const selected = deck.slides.find((slide) => slide.id === selection);
        const [requested] = changes;
        if (
          !selected ||
          changes.length !== 1 ||
          !requested?.edits?.length ||
          requested.add ||
          requested.needs ||
          requested.restsOn
        )
          throw new Error("Select one slide to edit.");
        const allowed = [slideFieldId(selected.id, "title"), slideFieldId(selected.id, "body")];
        if (!requested.edits.every(({ place }) => allowed.includes(place)))
          throw new Error("Only the selected slide's title and takeaway can change.");
      }
      const wanted = changeSet(source, ids.changeId, changes);
      if (!wanted) throw new Error("The report has other words there. Read it again.");
      const { set, waits } = stillNeeded(now, source.draft, { ...wanted, origin: originOf(call) });
      if (!set.groups.length) {
        reads.delete(key);
        return outcome(now, [], waits);
      }
      const since = store.since(key, documentId);
      const operation = operationFor(
        now,
        ids.operationId,
        kind === "apply" ? { kind, change: set, ...(since && { since }) } : { kind, change: set },
      );
      const result = await applyOnce(store.forAssistant, operation);
      if (!result.ok) throw new Error(result.error.message);
      reads.delete(key);
      await landed(signal);
      const made = changed({ documentId, ids });
      if (made === undefined) throw new Error("The change is not in the report.");
      const { suggested, ...rest } = (deck ? OutcomeSchema : ChangedSchema).parse(JSON.parse(made));
      return JSON.stringify({ ...rest, suggested: [...suggested, ...waits] });
    };

  const sent: Recorded = ({ documentId, ids }) => {
    const record = store.read("sent", ids.operationId, SentSchema);
    const state = store.current(documentId);
    const content = record && state && savedRevisions(state)[record.revision - 1]?.report;
    return record && JSON.stringify({ ...record, content });
  };
  /** Sends a saved revision and nothing else, so that everybody can tell later what went out. The revision and the
   * record of it are written together. */
  async function send(call: Call, input: Json) {
    const { key, task, ids } = call;
    const { to, report, version } = SendSchema.parse(input);
    // Auto stores typing as the author answers. In Full the host has to ask the initiating tab itself.
    own(call);
    if (version === DRAFT && prepareDraft && (await transcript(key)).settings.mode === "full") {
      const { tabId } = messageSchema.parse(call.context);
      if (!tabId || !(await prepareDraft(tabId, call.documentId, call.signal)))
        throw new HeldBack(UNSAVED);
    }
    // Read the queue after the tab answers. A new message may have arrived while saving.
    const { items } = await transcript(key);
    for (const { delivery } of items.values()) if (delivery === "queued") throw new HeldBack(WAITS);
    transaction(db, () => {
      call.signal.throwIfAborted();
      if (!access(key) || store.settings().readonly) throw new HeldBack(UNSAVED);
      let state = own(call);
      if (state.title !== report) throw new Error("There is no report with this title.");
      const read = reads.get(key);
      const doubts = version === DRAFT ? unfit(state.draft) : [];
      // The author may have typed on while the question was open.
      if (read && doubts.length && !jsonEqual(doubts, unfit(read.draft))) throw new HeldBack(MOVED);
      if (version === DRAFT && !draftRevision(state)) {
        const revisionId = systemIds.next();
        const save = { kind: "save", revisionId, at: systemClock.now() } as const;
        const result = store.apply(operationFor(state, ids.operationId, save), "assistant");
        if (!result.ok) throw new Error(result.error.message);
        state = result.value;
        store.queue(task, state, revisionId);
      }
      const revision = version === DRAFT ? numberOf(state, draftRevision(state)) : Number(version);
      if (!revision || !savedRevisions(state)[revision - 1])
        throw new Error("There is no such revision.");
      const open = documentStatus(state).pending;
      const record: Sent = { to, report, revision, ...(open > 0 && { open }) };
      store.put("sent", ids.operationId, SentSchema.parse(record));
    });
    await landed(call.signal);
    return sent(call) ?? "";
  }

  const begun: Recorded = ({ ids }) => {
    const task = store.startedBy(ids.operationId);
    return task && JSON.stringify({ taskId: task.id, title: task.title });
  };
  async function start(call: Call, input: Json) {
    const { task, documentId, ids } = call;
    own(call);
    if (task.startedBy) throw new Error("A task that a chat started cannot start another one.");
    const { title, request, reads: wanted = [] } = StartSchema.parse(input);
    // It hands on no more than this conversation may read itself.
    const handed = wanted.map((id) => {
      const source = sources[id];
      if (!source || !mayRead(task, id)) throw new Error("This task may not read that source.");
      return { id, title: source.title };
    });
    const made = store.start({
      operationId: ids.operationId,
      title,
      request,
      documentId,
      reads: handed,
      startedBy: originOf(call),
    });
    if (!made.ok) throw new Error(made.error.message);
    await landed(call.signal);
    await launch({ id: made.value.id, tabId: messageSchema.parse(call.context).tabId });
    return begun(call) ?? "";
  }
  function toolsFor(key: string): InprocTool[] {
    const currentTask = store.taskFor(key);
    const firstDocument = currentTask?.documentIds[0];
    const draft = firstDocument && store.current(firstDocument)?.draft;
    const book = !!draft && !!workbookTable(draft);
    const deck = !!draft && !!presentationOf(draft);
    const names = deck
      ? slideTools
      : book
        ? workbookTools
        : { read: "read_report", edit: "edit_report", suggest: "suggest_changes" };
    const common = [
      stepsTool(),
      tool(
        key,
        {
          name: names.read,
          description: deck
            ? "Read the selected slide's public content"
            : "Read the draft or a saved revision, with the ID of every place in it",
          family: "read",
          input: deck ? z.strictObject({}) : LookSchema,
        },
        async ({ task, documentId, signal, context }, input) => {
          const state = mayRead(task, documentId) ? store.current(documentId) : undefined;
          if (!state) throw new Error("This task may not read the report.");
          reads.set(key, state);
          await pause(thinkingMs / 3, signal);
          const { selection } = messageSchema.parse(context);
          const presentation = presentationOf(state.draft);
          if (presentation) {
            const slide = presentation.slides.find((item) => item.id === selection);
            if (!slide) throw new Error("Select a slide first.");
            return JSON.stringify(audienceSlide(slide));
          }
          const { version = DRAFT } = LookSchema.parse(input);
          const id = version === "approved" ? approvedRevisionId(state) : undefined;
          const approved = id ? revisionNumber(state, id) : undefined;
          const saved = savedRevisions(state);
          const number =
            version === "approved" ? approved : version === DRAFT ? undefined : Number(version);
          const revision = number ? saved[number - 1] : undefined;
          return JSON.stringify({
            title: state.title,
            selection,
            report: revision?.report ?? state.draft,
            newest: saved.length,
            approved,
          });
        },
      ),
      tool(
        key,
        {
          name: names.edit,
          description: "Change the draft. The author can undo it",
          input: ChangesSchema,
        },
        change("apply"),
        changed,
      ),
      tool(
        key,
        {
          name: names.suggest,
          description:
            "Suggest changes that wait for the author, when the author asks for suggestions",
          input: ChangesSchema,
        },
        change("propose"),
        changed,
      ),
    ];
    // No logs, delivery or delegation in a workbook or presentation conversation.
    if (book || deck) return common;
    return [
      ...common,
      tool(
        key,
        {
          name: "read_source",
          description: "Read a source, such as the logs of the teams",
          family: "read",
          input: LookUpSchema,
        },
        async ({ task, signal }, input) => {
          const { source: id } = LookUpSchema.parse(input);
          const source = mayRead(task, id) ? sources[id] : undefined;
          if (!source) throw new Error("This task may not read that source.");
          await pause(thinkingMs, signal);
          return JSON.stringify(source);
        },
      ),
      tool(
        key,
        {
          name: "send_report",
          description:
            "Send a revision to someone. Unsaved changes in the draft become a revision first",
          // Sending cannot be taken back, so the chat asks for it in Auto.
          askFirst: true,
          input: SendSchema,
        },
        send,
        sent,
      ),
      // A task that a chat started gets no way to start more.
      ...(currentTask?.startedBy
        ? []
        : [
            tool(
              key,
              {
                name: "start_task",
                description:
                  "Hand a longer job to a task of its own, which works on the same report beside this chat",
                input: StartSchema,
              },
              start,
              begun,
            ),
          ]),
    ];
  }

  const conversation = (handle: string) => store.read("messages", handle, z.array(JsonSchema));
  const backend = createMessagesBackend({
    client: counting(
      scriptedMessagesClient(assistant, { clock: systemClock, ids: systemIds, wordMs: 40 }),
    ),
    meter: limits.meter,
    store: {
      load: async (handle) => conversation(handle),
      append: async (handle, rows) =>
        store.put("messages", handle, [...(conversation(handle) ?? []), ...rows]),
    },
    ids: systemIds,
    models: [MODEL],
    maxTokens: 1000,
    // A longer job takes about fifteen, and more when the author changes figures meanwhile.
    maxToolRounds: 40,
    systemPrompt: "",
  });
  const manager = createSessionManager({
    backend,
    ...standard,
    clock: systemClock,
    random: systemRandom,
    ids: systemIds,
    store: {
      async load(key) {
        const record = store.read("session", key, handleSchema);
        return record && conversation(record.handle) && record;
      },
      async save(key, record) {
        store.put("session", key, record);
      },
    },
    sinkFor,
    specFor: (key) => ({
      cwd: "workspace",
      tools: "inherit",
      settingSources: "inherit",
      plugins: "inherit",
      mcp: { strict: { report: { transport: "inproc", tools: toolsFor(key) } } },
      writeFence: "none",
      env: "inherit",
    }),
    async turnFor(key, { clientId, meta, content }) {
      // After an answer that was cut off, a new message does not mean that the old job goes on.
      const t = await transcript(key);
      const text = textOf(content);
      const ending = endingOf(t);
      const cut = ending !== undefined && !isContinue(clientId);
      const task = store.taskFor(key);
      // A message in the middle of an answer belongs to its work, and so does the first one of a started task.
      if (task && t.openTurn === undefined && !(task.startedBy && !t.lastTurn)) {
        const again = isContinue(clientId) || isGoOn(text);
        const other = requestOf(text).kind === "check";
        store.begins(task, again ? "again" : other ? "new" : "between");
      }
      return {
        context: { ...meta, key },
        ...(cut && { systemPromptAppend: insteadNote(text) }),
      };
    },
    taps: [
      async (key, bodies) => {
        const task = store.taskFor(key);
        if (!task?.startedBy) return;
        for (const body of bodies) if (body.type === "turn_ended") await settle(task, body.turnId);
        await publish();
      },
    ],
    requestTimeoutMs: {},
    idleStopMs: 300_000,
    readyTimeoutMs: 15_000,
    restart: { baseMs: 250, maxMs: 2000, jitter: "none", maxAttempts: 2 },
    maxQueued: 4,
    coalesce: { windowMs: 30, maxBytes: 4096 },
  });

  /** Sends every new task its first message. One that was on its way when the process ended goes out again, unless the
   * conversation has it. */
  async function launch(starting?: { id: string; tabId: string | undefined }) {
    // At startup every pending task is recovered. A live handoff carries its own tab only, never persisted by the task.
    for (const { id, value } of store.first()) {
      if (starting && id !== starting.id) continue;
      const task = everyTask().find((item) => item.id === id);
      const { items, byClientId } = await transcript(task?.sessionKey ?? "");
      const known = items.get(byClientId.get(value.clientId) ?? "");
      const lost = known?.delivery === "withdrawn" || known?.delivery === "failed";
      if (!task || (known && !lost)) {
        store.drop("first", id);
        continue;
      }
      // The log accepts an ID once.
      const clientId = lost ? systemIds.next() : value.clientId;
      if (lost) store.put("first", id, { ...value, clientId });
      const { status } = await manager.dispatch(task.sessionKey, {
        op: "send",
        clientId,
        content: [{ type: "text", text: value.request }],
        meta: { documentId: value.documentId, ...(starting?.tabId && { tabId: starting.tabId }) },
      });
      if (status === "ok") store.drop("first", id);
    }
  }
  await launch();

  const handler = createDispatchHandler(manager, {
    async authorize(request) {
      const { key, command } = DispatchRequestSchema.parse(await request.clone().json());
      // A message names the report it is about. Only one of the same task will do.
      const target = command.op === "send" ? messageSchema.safeParse(command.meta).data : undefined;
      const allowed =
        access(key) &&
        !store.settings().readonly &&
        (command.op !== "send" ||
          (target && store.taskFor(key)?.documentIds.includes(target.documentId)));
      return allowed
        ? ok({ key, principal: author })
        : err(DispatchAuthFailures.make("forbidden", "Conversation unavailable."));
    },
  });
  async function dispatch(request: Request) {
    const { command, key } =
      DispatchRequestSchema.safeParse(
        await request
          .clone()
          .json()
          .catch(() => null),
      ).data ?? {};
    // A message that is in the log already is a retry, also after a restart.
    if (key && command?.op === "send" && access(key)) {
      const { byClientId } = await transcript(key);
      if (byClientId.has(command.clientId))
        return Response.json({ status: "refused", reason: "rejected" });
    }
    const response = await handler(request);
    if (key && command?.op === "send" && response.ok) store.nameAfter(key, textOf(command.content));
    return response;
  }
  async function stream(key: string, request: Request) {
    if (!access(key)) return new Response(null, { status: 403 });
    return sseResponse({
      log,
      scope: key,
      request,
      clock: systemClock,
      authorize: async () => ok(),
      revalidate: async () => access(key),
      maxReplay: 10000,
      replayPage: page,
      keepAliveMs: 2000,
      writeTimeoutMs: 10000,
    });
  }
  /** Gives a task more room. The person who raises it lets it go on. */
  async function raise(key: string) {
    if (!access(key)) return unavailable();
    if (store.settings().readonly) return forbidden();
    await limits.raise(key);
    return ok();
  }
  return {
    dispatch,
    raise,
    stream,
    resolve,
    publish,
    threads,
    async close() {
      await manager.shutdown(3000);
      await log.stop();
    },
  };
}
