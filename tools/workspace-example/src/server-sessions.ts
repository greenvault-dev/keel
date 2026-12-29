import {
  type AgentEventBody,
  agentEventTypes,
  type InprocTool,
  type InprocToolContext,
  SettingsSchema,
} from "@keel-kit/agent-contract";
import { scriptedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import { applyEvents, emptyTranscript, type Transcript } from "@keel-kit/agent-contract/transcript";
import { DispatchRequestSchema } from "@keel-kit/agent-contract/wire";
import { createMessagesBackend } from "@keel-kit/agent-messages";
import { createSessionManager } from "@keel-kit/agent-sessions";
import { createDispatchHandler, DispatchAuthFailures } from "@keel-kit/agent-sessions/http";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { type Json, jsonEqual, sleep, systemClock, systemIds, systemRandom } from "@keel-kit/base";
import {
  changeOutput,
  DocumentOutputSchema,
  type DocumentState,
  draftRevision,
  type Origin,
  type OriginQuery,
  operationFor,
  type Revision,
  resolveVersion,
  revisionNumber,
  savedRevisions,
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
import { assistant, changeSet } from "./assistant.ts";
import { unfit } from "./figures.ts";
import { author, fixtures } from "./fixture.ts";
import { answersIn, type Conversation, messageSchema, standard, textOf } from "./protocol.ts";
import { prefix, type Repository, unavailable } from "./server-store.ts";
import { ChangesSchema, DRAFT, FAILED, LookSchema, MOVED, SendSchema } from "./tools.ts";

const outputTypes = defineEventTypes({
  prefix: "document.",
  version: 1,
  types: { "document.output": DocumentOutputSchema },
});
const page = { limit: 200, maxBytes: 1_000_000 };
const callSchema = messageSchema.extend({ clientId: z.string() });
const handleSchema = z.object({
  handle: z.string(),
  settings: SettingsSchema.exactOptional(),
  provisional: z.literal(true).exactOptional(),
});
// The shape zod itself gives to data that JSON can hold.
const JsonSchema: z.ZodType<Json> = z.json();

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

/** `thinkingMs` passes while the assistant reads and edits, so an author can type in the meantime and the chat says
 * what goes on. */
export async function connectSessions(store: Repository, { thinkingMs = 3000 } = {}) {
  const { db } = store;
  const records = sqliteLogStore({
    db,
    prefix,
    clock: systemClock,
    gate: createWriteGate(db, systemClock),
    versionOf: composeVersionOf(agentEventTypes, outputTypes),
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
  await publish();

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
    const all = store.library().tasks.map(async ({ sessionKey: key, title }) => {
      const t = await transcript(key);
      const updatedAt = [...t.turns.values()].at(-1)?.at ?? 0;
      return { key, title, phase: t.phase, updatedAt, answers: answersIn(t) };
    });
    return Promise.all(all);
  }

  /** The report as the assistant last read it, by the message it answers. It writes its changes against that. */
  const reads = new Map<string, DocumentState>();
  interface Call extends InprocToolContext {
    documentId: string;
    clientId: string;
  }
  function tool(
    key: string,
    spec: Omit<InprocTool, "run" | "inputSchema"> & { input: z.ZodType },
    run: (call: Call, input: Json) => Promise<Json> | Json,
  ): InprocTool {
    const { input: schema, ...rest } = spec;
    return {
      ...rest,
      inputSchema: JsonSchema.parse(z.toJSONSchema(schema)),
      async run(input, ctx) {
        const call = callSchema.safeParse(ctx.context);
        if (!call.success || !schema.safeParse(input).success)
          return { content: "This call is incomplete.", isError: true };
        if (!access(key)) return { content: "The report is out of reach.", isError: true };
        try {
          return { content: await run({ ...ctx, ...call.data }, input) };
        } catch (cause) {
          return {
            content: FAILED + (cause instanceof Error ? cause.message : ""),
            isError: true,
          };
        }
      },
    };
  }
  const change =
    (key: string, kind: "apply" | "propose") =>
    async ({ documentId, clientId, turnId, promptId, signal }: Call, input: Json) => {
      await pause((2 * thinkingMs) / 3, signal);
      const { changes } = ChangesSchema.parse(input);
      const now = store.current(documentId);
      const set = now && changeSet(reads.get(clientId) ?? now, systemIds.next(), changes);
      if (!set) throw new Error("The report has other words there. Read it again.");
      // The turn and the message it answers, so that the result stands with its answer.
      if (!turnId || !promptId) throw new Error("This backend does not say which turn is running.");
      const origin = { sessionKey: key, turnId, itemId: promptId };
      const result = store.apply(
        operationFor(now, systemIds.next(), { kind, change: { ...set, origin } }),
        "assistant",
      );
      if (!result.ok) throw new Error(result.error.message);
      reads.delete(clientId);
      await publish();
      const checked = kind === "apply" ? store.check(documentId) : result;
      const state = checked.ok ? checked.value : result.value;
      const made = changeOutput(state, set.id);
      const applied = made?.kind === "edited" ? made.applied.map((group) => group.title) : [];
      const suggested = changes.map((c) => c.title).filter((title) => !applied.includes(title));
      return JSON.stringify({ applied, suggested, report: state.draft });
    };
  /** Sends a saved revision and nothing else, so that everybody can tell later what went out. */
  async function send({ documentId, clientId }: Call, input: Json) {
    const { to, report, version } = SendSchema.parse(input);
    let state = store.current(documentId);
    if (state?.title !== report) throw new Error("There is no report with this title.");
    const read = reads.get(clientId);
    const doubts = version === DRAFT ? unfit(state.draft) : [];
    // The author may have typed on while the question was open.
    if (read && doubts.length && !jsonEqual(doubts, unfit(read.draft))) throw new Error(MOVED);
    if (version === DRAFT && !draftRevision(state)) {
      const save = { kind: "save", revisionId: systemIds.next(), at: systemClock.now() } as const;
      const result = store.apply(operationFor(state, systemIds.next(), save), "assistant");
      if (!result.ok) throw new Error(result.error.message);
      state = result.value;
      await publish();
    }
    const revision = version === DRAFT ? numberOf(state, draftRevision(state)) : Number(version);
    if (!revision || !savedRevisions(state)[revision - 1])
      throw new Error("There is no such revision.");
    return JSON.stringify({ to, report, revision });
  }
  const toolsFor = (key: string): InprocTool[] => [
    tool(
      key,
      {
        name: "read_report",
        description: "Read the draft or a saved revision, with the ID of every place in it",
        family: "read",
        input: LookSchema,
      },
      async ({ documentId, clientId, signal }, input) => {
        const state = store.current(documentId);
        if (!state) throw new Error("This report is unavailable.");
        reads.set(clientId, state);
        await pause(thinkingMs / 3, signal);
        const { version = DRAFT } = LookSchema.parse(input);
        const revision = version === DRAFT ? undefined : savedRevisions(state)[Number(version) - 1];
        return JSON.stringify({
          title: state.title,
          report: revision?.report ?? state.draft,
          saved: numberOf(state, draftRevision(state)),
          newest: savedRevisions(state).length,
        });
      },
    ),
    tool(
      key,
      {
        name: "edit_report",
        description: "Change the draft. The author can undo it",
        input: ChangesSchema,
      },
      change(key, "apply"),
    ),
    tool(
      key,
      {
        name: "suggest_changes",
        description:
          "Suggest changes that wait for the author, when the author asks for suggestions",
        input: ChangesSchema,
      },
      change(key, "propose"),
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
    ),
  ];

  for (const { id: key } of store.list("session", handleSchema)) {
    // The process ended in the middle of an answer.
    const { openTurn: turnId } = await transcript(key);
    if (!turnId) continue;
    const body: AgentEventBody = { type: "turn_ended", turnId, outcome: "interrupted" };
    await log.write(key, [{ op: "append", body }]);
  }
  const conversation = (handle: string) => store.read("messages", handle, z.array(JsonSchema));
  const backend = createMessagesBackend({
    client: scriptedMessagesClient(assistant, {
      clock: systemClock,
      ids: systemIds,
      wordMs: 40,
    }),
    store: {
      load: async (handle) => conversation(handle),
      append: async (handle, rows) =>
        store.put("messages", handle, [...(conversation(handle) ?? []), ...rows]),
    },
    ids: systemIds,
    models: ["script"],
    maxTokens: 1000,
    maxToolRounds: 4,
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
    sinkFor: (key) => createSink(log, key, { route: agentLogRoute() }),
    specFor: (key) => ({
      cwd: "workspace",
      tools: "inherit",
      settingSources: "inherit",
      plugins: "inherit",
      mcp: { strict: { report: { transport: "inproc", tools: toolsFor(key) } } },
      writeFence: "none",
      env: "inherit",
    }),
    turnFor: (_, { clientId, meta }) => ({ context: { ...meta, clientId } }),
    requestTimeoutMs: {},
    idleStopMs: 300_000,
    readyTimeoutMs: 15_000,
    restart: { baseMs: 250, maxMs: 2000, jitter: "none", maxAttempts: 2 },
    maxQueued: 4,
    coalesce: { windowMs: 30, maxBytes: 4096 },
  });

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
  return {
    dispatch,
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
