// One chat in the browser: the real session manager over a backend, a log in memory and the store of the chat.
import {
  type AgentEventBody,
  agentEventTypes,
  type InprocTool,
  type Settings,
} from "@keel-kit/agent-contract";
import { createSessionManager, type ManagerOptions } from "@keel-kit/agent-sessions";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { type Json, systemClock, systemIds, systemRandom } from "@keel-kit/base";
import {
  type ChatStore,
  type ChatTransport,
  createChatStore,
  type ProductFold,
  type TransportResult,
} from "@keel-kit/chat-state";
import {
  type DocumentOutput,
  DocumentOutputSchema,
  type TaskStarted,
  TaskStartedSchema,
} from "@keel-kit/documents/tasks";
import {
  composeVersionOf,
  createEventLog,
  createSink,
  defineEventTypes,
} from "@keel-kit/event-log";
import { changesToRows, type LogRow } from "@keel-kit/event-log/feed";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { ok } from "@keel-kit/result";

/** The rows that an app writes beside those of the assistant. */
const products = [
  { prefix: "document.", name: "document.output", schema: DocumentOutputSchema },
  { prefix: "task.", name: "task.started", schema: TaskStartedSchema },
] as const;
const productTypes = products.map(({ prefix, name, schema }) =>
  defineEventTypes({ prefix, version: 1, types: { [name]: schema } }),
);
const folds = products.map(
  ({ prefix, schema }): ProductFold => ({
    prefix,
    key: (row) => String(row.seq),
    fold: (previous, row) => schema.safeParse(row.body).data ?? previous,
    turnId: (state) => schema.safeParse(state).data?.turnId,
  }),
);

export interface SessionOptions
  extends Pick<ManagerOptions, "backend" | "policy" | "modes" | "store" | "taps" | "turnFor"> {
  key: string;
  tools: readonly InprocTool[];
  settings?(this: void): Settings | undefined;
  /** What the log holds before the first message. */
  earlier?: readonly AgentEventBody[];
}
export interface Session {
  chat: ChatStore;
  dispatch(this: void, ...request: Parameters<ChatTransport["dispatch"]>): Promise<TransportResult>;
  /** Adds a row of the app. */
  write(this: void, body: DocumentOutput | TaskStarted): Promise<void>;
  close(this: void): Promise<void>;
}
export function runSession({
  key,
  tools,
  settings,
  earlier = [],
  ...options
}: SessionOptions): Session {
  const records = memoryLogStore({
    clock: systemClock,
    versionOf: composeVersionOf(agentEventTypes, ...productTypes),
  });
  const log = createEventLog({
    reader: records,
    writer: records,
    clock: systemClock,
    maxQueued: 256,
    readPage: { limit: 200, maxBytes: 1_000_000 },
  });
  const sinkFor = () => createSink(log, key, { route: agentLogRoute() });
  const manager = createSessionManager({
    ...options,
    sinkFor,
    specFor() {
      const chosen = settings?.();
      return {
        cwd: "/",
        ...(chosen && { settings: chosen }),
        tools: "inherit",
        settingSources: "inherit",
        plugins: "inherit",
        mcp: { strict: { [key]: { transport: "inproc", tools: [...tools] } } },
        writeFence: "none",
        env: "inherit",
      };
    },
    clock: systemClock,
    random: systemRandom,
    ids: systemIds,
    requestTimeoutMs: {},
    idleStopMs: 300_000,
    readyTimeoutMs: 5000,
    restart: { baseMs: 250, maxMs: 2000, jitter: "none", maxAttempts: 2 },
    maxQueued: 4,
    coalesce: { windowMs: 30, maxBytes: 4096 },
  });

  const feed = memoryLogFeed<Json>();
  let head = 0;
  const unsubscribe = log.subscribe(key, {
    frame({ changes }) {
      const rows: LogRow[] = JSON.parse(JSON.stringify(changesToRows(changes)));
      feed.push(rows.filter((r) => r.seq > head));
      head = Math.max(head, ...rows.map((r) => r.seq));
    },
  });
  feed.phase("replaying");
  const ready = (async () => {
    await log.start();
    await unsubscribe.ready;
    if (earlier.length) await sinkFor().write(earlier);
    feed.phase("live");
  })();
  const dispatch: ChatTransport["dispatch"] = async ({ command }) => {
    await ready;
    return ok(await manager.dispatch(key, command));
  };
  const chat = createChatStore({
    key,
    feed,
    clock: systemClock,
    ids: systemIds,
    meta: () => ({}),
    rows: { products: folds },
    transport: { dispatch },
  });
  return {
    chat,
    dispatch,
    async write(body) {
      await ready;
      await log.write(key, [{ op: "append", body }]);
    },
    async close() {
      chat.dispose();
      await manager.shutdown(0);
      unsubscribe();
      await log.stop();
    },
  };
}
