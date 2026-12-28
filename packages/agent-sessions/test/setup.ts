import {
  type AgentEventBody,
  agentEventTypes,
  type SendCommand,
  type Settled,
  type ToolCall,
} from "@keel-kit/agent-contract";
import {
  type BackendScript,
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
  type ScriptedBackend,
  type TurnStep,
} from "@keel-kit/agent-contract/testing/backend";
import { type FakeClock, fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { seededRandom } from "@keel-kit/base/testing/random";
import {
  composeVersionOf,
  createEventLog,
  createSink,
  type EventLog,
  type TypedBody,
} from "@keel-kit/event-log";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import {
  createSessionManager,
  type ManagerOptions,
  type SessionManager,
  type SessionStore,
} from "../src/index.ts";
import { agentLogRoute } from "../src/log-route.ts";
import { memorySessionStore } from "../src/testing/session-store.ts";

export const tool: ToolCall = { name: "lookup", family: "read", input: null };
export const permission: TurnStep = { tool, ask: true };
export const send = (clientId: string): SendCommand => ({
  op: "send",
  clientId,
  content: [{ type: "text", text: "Hello" }],
});
/** One manager over a scripted backend, a fake clock and a real log. `seen` holds what landed. */
export interface Harness {
  manager: SessionManager;
  clock: FakeClock;
  store: SessionStore;
  backend: ScriptedBackend;
  seen: AgentEventBody[];
  log: EventLog;
  start(clientId?: string): Promise<Settled>;
  requestKey(): string;
  sinks(): number;
}
export async function setup(
  scripts: BackendScript[],
  o: Partial<ManagerOptions> = {},
): Promise<Harness> {
  const clock = fakeClock(),
    store = memorySessionStore();
  const backend = createScriptedBackend({
    scripts,
    capabilities: { ...SCRIPTED_CAPABILITIES, midTurnSend: "none", perTurn: ["context"] },
  });
  const records = memoryLogStore<TypedBody>({
    clock,
    versionOf: composeVersionOf(agentEventTypes),
  });
  const page = { limit: 100, maxBytes: 100000 };
  const log = createEventLog({
    reader: records,
    writer: records,
    clock,
    maxQueued: 10,
    readPage: page,
  });
  await log.start();
  const seen: AgentEventBody[] = [];
  let sinks = 0;
  const manager = createSessionManager({
    backend,
    policy: () => ({ verdict: "ask" }),
    clock,
    store,
    random: seededRandom(1),
    ids: sequentialIds(),
    sinkFor(key) {
      sinks++;
      return createSink(log, key, { route: agentLogRoute() });
    },
    taps: [
      (_key, bodies) => {
        seen.push(...bodies);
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
    requestTimeoutMs: { permission: 20, question: null },
    idleStopMs: 100,
    readyTimeoutMs: 50,
    restart: { baseMs: 10, maxMs: 100, jitter: "none", maxAttempts: 2 },
    maxQueued: 1,
    coalesce: { windowMs: 20, maxBytes: 100 },
    ...o,
  });
  async function start(clientId = "one") {
    const result = manager.dispatch("k", send(clientId));
    await clock.advance(0);
    return result;
  }
  function requestKey() {
    const opened = seen.findLast((b) => b.type === "request_open");
    if (!opened) throw new Error("No request");
    return opened.request.requestKey;
  }
  return { manager, clock, store, backend, seen, start, requestKey, sinks: () => sinks, log };
}
