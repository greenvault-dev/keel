import { type AgentEventBody, agentEventTypes, SettingsSchema } from "@keel-kit/agent-contract";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
} from "@keel-kit/agent-contract/testing/backend";
import { applyEvents, emptyTranscript } from "@keel-kit/agent-contract/transcript";
import { DispatchRequestSchema } from "@keel-kit/agent-contract/wire";
import { createSessionManager, denyAll } from "@keel-kit/agent-sessions";
import { createDispatchHandler, DispatchAuthFailures } from "@keel-kit/agent-sessions/http";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { systemClock, systemIds, systemRandom } from "@keel-kit/base";
import {
  ChangeSetSchema,
  DocumentOutputSchema,
  type Origin,
  type OriginQuery,
  operationFor,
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
import { author, fixtures, suggestion } from "./fixture.ts";
import { prefix, type Repository, unavailable } from "./server-store.ts";

const outputTypes = defineEventTypes({
  prefix: "document.",
  version: 1,
  types: { "document.output": DocumentOutputSchema },
});
const page = { limit: 200, maxBytes: 1_000_000 };
const pendingSchema = z.object({ key: z.string(), clientId: z.string(), change: ChangeSetSchema });
const handleSchema = z.object({
  handle: z.string(),
  settings: SettingsSchema.exactOptional(),
  provisional: z.literal(true).exactOptional(),
});

async function transcript(log: EventLog, key: string) {
  let t = emptyTranscript();
  for (;;) {
    const rows = await log.read(key, t.head, page);
    t = applyEvents(t, rows.entries);
    if (!rows.more) return t;
  }
}

export async function connectSessions(store: Repository) {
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
  for (const seed of fixtures()) {
    const key = seed.task.sessionKey;
    if (store.taskFor(key)) continue;
    // Place each historical link next to its answer, before any follow-up.
    const writes: Write[] = [];
    for (const body of seed.events) {
      writes.push({ op: "append", body });
      if (body.type !== "turn_ended") continue;
      const { state, task } = seed;
      const proposal = state.changes.find((c) => c.origin?.turnId === body.turnId);
      const revision = state.revisions.find((r) => r.origins.some((o) => o.turnId === body.turnId));
      if (!proposal && !revision) continue;
      const event = store.output(
        task,
        state,
        proposal ? "proposed" : "saved",
        proposal?.id ?? state.head,
      );
      writes.push({ op: "upsert", key: event.id, body: event.body });
    }
    const result = await log.write(key, writes, { producer: { id: "initial", batch: 1 } });
    if (result.status === "scope_gone") throw new Error("Missing session");
    transaction(db, () => store.insert(seed, true));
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
    const revision = doc?.revisions.find((r) => r.id === revisionId);
    const matches = (o: Origin | undefined) =>
      o?.sessionKey === sessionKey && o.turnId === turnId && o.itemId === itemId;
    if (
      !revision ||
      !(
        revision.origins.some(matches) ||
        doc?.changes.some((c) => matches(c.origin) && c.base === revisionId)
      )
    )
      return unavailable();
    const t = await transcript(log, sessionKey);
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
    const text = prompt.content
      ?.filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("\n");
    return text ? ok({ origin, text }) : unavailable();
  }

  // Capture on dispatch. Completion resolves the actual prompt and turn from landed events,
  // including after an interrupted process between the final log write and the document commit.
  async function complete(key: string, recover = false) {
    const pending = store.list("pending", pendingSchema).filter((r) => r.value.key === key);
    if (!pending.length) return;
    const t = await transcript(log, key);
    for (const {
      id,
      value: { clientId, change },
    } of pending) {
      const itemId = t.byClientId.get(clientId);
      const item = itemId ? t.items.get(itemId) : undefined;
      const turn = item?.turnId ? t.turns.get(item.turnId) : undefined;
      if (!recover && !turn?.outcome) continue;
      transaction(db, () => {
        if (
          item &&
          turn?.outcome === "completed" &&
          turn.clientIds.includes(clientId) &&
          access(key)
        ) {
          const state = store.current(change.documentId);
          if (state && !store.settings().readonly) {
            const origin = { sessionKey: key, turnId: turn.turnId, itemId: item.itemId };
            const operation = operationFor(state, change.id, {
              kind: "propose",
              change: { ...change, origin },
            });
            const result = store.apply(operation, "assistant");
            if (!result.ok) throw new Error(result.error.message);
          }
        }
        store.drop("pending", id);
      });
    }
    await publish();
  }
  for (const { sessionKey } of store.library().tasks) await complete(sessionKey, true);

  const history: Record<string, AgentEventBody[]> = {};
  for (const {
    id: key,
    value: { handle },
  } of store.list("session", handleSchema)) {
    const t = await transcript(log, key);
    if (t.openTurn) {
      const body: AgentEventBody = {
        type: "turn_ended",
        turnId: t.openTurn,
        outcome: "interrupted",
      };
      await log.write(key, [{ op: "append", body }]);
    }
    // The scripted backend deduplicates sends by the prompt client IDs from its history.
    history[handle] = Array.from(t.byClientId, ([clientId, itemId]) => ({
      type: "item_open",
      kind: "prompt",
      clientId,
      itemId,
    }));
  }
  const backend = createScriptedBackend({
    history,
    capabilities: { ...SCRIPTED_CAPABILITIES, midTurnSend: "none" },
    scripts: [
      {
        turns: Array.from({ length: 256 }, () => ({
          steps: [
            { wait: 3500 },
            {
              text: "I checked the captured draft against the shift figures. Choose which suggested changes to keep.",
            },
          ],
        })),
      },
    ],
  });
  const manager = createSessionManager({
    backend,
    policy: denyAll,
    clock: systemClock,
    random: systemRandom,
    ids: systemIds,
    store: {
      async load(key) {
        return store.read("session", key, handleSchema);
      },
      async save(key, record) {
        store.put("session", key, record);
      },
    },
    sinkFor: (key) => createSink(log, key, { route: agentLogRoute() }),
    taps: [
      async (key, bodies) => {
        if (bodies.some((b) => b.type === "turn_ended")) await complete(key);
      },
    ],
    specFor: () => ({
      cwd: "workspace",
      tools: "inherit",
      settingSources: "inherit",
      plugins: "inherit",
      mcp: "inherit",
      writeFence: "none",
      env: "inherit",
    }),
    requestTimeoutMs: { permission: 0, question: 0 },
    idleStopMs: 300_000,
    readyTimeoutMs: 15_000,
    restart: { baseMs: 250, maxMs: 2000, jitter: "none", maxAttempts: 2 },
    maxQueued: 4,
  });

  async function dispatch(key: string, request: Request, target: string | null = null) {
    const parsed = DispatchRequestSchema.safeParse(
      await request
        .clone()
        .json()
        .catch(() => null),
    );
    if (!parsed.success) return new Response(null, { status: 400 });
    const { command } = parsed.data;
    const documents = store.taskFor(key)?.documentIds ?? [];
    const documentId = target ?? (documents.length === 1 ? documents[0] : undefined);
    if (!documentId || !documents.includes(documentId)) return new Response(null, { status: 403 });
    const state = store.current(documentId);
    if (
      parsed.data.key !== key ||
      !state ||
      !access(key) ||
      store.settings().readonly ||
      !(command.op === "send" || command.op === "interrupt" || command.op === "withdraw")
    )
      return new Response(null, { status: 403 });
    const id = command.op === "interrupt" ? undefined : JSON.stringify([key, command.clientId]);
    if (id && command.op === "send") {
      if (store.read("pending", id, pendingSchema))
        return Response.json({ status: "refused", reason: "rejected" });
      store.put("pending", id, {
        key,
        clientId: command.clientId,
        change: suggestion(state, systemIds.next()),
      });
    }
    const route = createDispatchHandler(manager, {
      authorize: async () =>
        access(key) && !store.settings().readonly
          ? ok({ key, principal: author })
          : err(DispatchAuthFailures.make("forbidden", "Conversation unavailable.")),
    });
    const response = await route(request);
    if (id) {
      const accepted = response.ok && (await response.clone().json()).status === "ok";
      if (command.op === "send" ? !accepted : accepted) store.drop("pending", id);
    }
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
    async close() {
      await manager.shutdown(3000);
      await log.stop();
    },
  };
}
