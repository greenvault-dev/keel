import type { AgentBackend, AgentSession } from "@keel-kit/agent-contract";
import type { MessagesClient, MessagesRequest } from "@keel-kit/agent-contract/messages";
import type { BackendFactory } from "@keel-kit/agent-contract/testing";
import {
  type RecordedStream,
  recordedMessagesClient,
} from "@keel-kit/agent-contract/testing/messages-client";
import { type Json, sleep } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { type ConversationStore, createMessagesBackend } from "./index.ts";
import { memoryConversationStore } from "./testing/conversation-store.ts";
export const conversationStoreContract: Contract<ConversationStore> =
  defineContract<ConversationStore>("conversation-store", [
    {
      name: "missing handles and ordered verbatim rows",
      async run(store, ctx) {
        ctx.equal(await store.load("test"), undefined);
        const message = { role: "user", content: "  exact\n" };
        await store.append("test", [message]);
        await store.append("test", [null]);
        ctx.equal(await store.load("test"), [message, null]);
      },
    },
  ]);
export function describeConversationStoreConformance(
  make: () => ConversationStore | Promise<ConversationStore>,
  api: TestApi,
): void {
  runContract(conversationStoreContract, make, api);
}
/**
 * The backend together with a host that allows every tool. The contract's roles for tools that run unasked
 * need one, because this backend decides about no tool itself.
 */
function withAllowingHost(backend: AgentBackend): AgentBackend {
  return {
    ...backend,
    start(spec, deps) {
      const session: AgentSession = backend.start(spec, {
        ...deps,
        emit(b) {
          if (b.type === "request_open") {
            const { requestKey } = b.request;
            session.dispatch({
              op: "respond",
              requestKey,
              decision: { kind: "allow", scope: "once" },
            });
          } else if (b.type !== "request_closed") deps.emit(b);
        },
      });
      return session;
    },
  };
}
/** The blocks of one type in all the messages of a request. */
function blocksIn({ messages }: MessagesRequest, type: string): Json[] {
  const contents = messages.map((m) =>
    m && typeof m === "object" ? Reflect.get(m, "content") : m,
  );
  return contents
    .flat()
    .filter((b): b is Json => !!b && typeof b === "object" && Reflect.get(b, "type") === type);
}
export const conformance: BackendFactory = async (role) => {
  const store = memoryConversationStore(),
    clock = fakeClock(),
    ids = sequentialIds("msg-");
  await store.append("prior", []);
  const ask = role === "question" || role === "answer_validation",
    permission = role.startsWith("permission_"),
    unasked = ["tool_auto", "inproc_tool", "recover_call", "per_turn_input"].includes(role),
    stopped = role === "interrupt_mid_turn" || role === "interrupt_waiting";
  const fixtures: RecordedStream[] = [];
  for (let i = 0; i < 3; i++) {
    if (ask || permission || unasked) {
      const use = {
        type: "tool_use" as const,
        id: "use-" + i,
        name: ask
          ? "ask"
          : role === "tool_auto" || permission
            ? "mcp__test__echo"
            : "mcp__conformance__echo",
        input: ask
          ? { questions: [{ question: "Choose?", options: [{ label: "A" }, { label: "B" }] }] }
          : { text: "hello" },
      };
      fixtures.push({
        chunks: [
          { ...use, index: 0 },
          {
            type: "done",
            message: { role: "assistant", content: [use] },
            usage: { inputTokens: 3 },
            stopReason: "tool_use",
          },
        ],
      });
    }
    if (role === "auth_required")
      fixtures.push({
        chunks: [{ type: "error", error: { kind: "auth", message: "unavailable" } }],
      });
    else
      fixtures.push({
        chunks: [
          { type: "text_delta", index: 0, text: "reply" },
          {
            type: "done",
            message: { role: "assistant", content: "reply" },
            usage: { outputTokens: 1 },
            stopReason: role === "notice_after_turn_end" ? "max_tokens" : "end_turn",
          },
        ],
      });
  }
  const recorded = recordedMessagesClient(fixtures);
  const client: MessagesClient = {
    async *stream(req, signal) {
      const first = blocksIn(req, "text").length === 1;
      // The answer that is stopped never ends by itself, whether the stop comes before its request or after it.
      if (stopped && first)
        yield* recordedMessagesClient([{ untilAbort: true, chunks: [] }]).stream(req, signal);
      else {
        // The first answer takes a moment, so that the second message comes while it is written.
        if (role === "send_mid_turn" && first) await sleep(1, { clock, signal });
        yield* recorded.stream(req, signal);
      }
    },
  };
  const backend = createMessagesBackend({
    client,
    ids,
    store,
    ask: {
      tool: "ask",
      limits: {
        questions: 2,
        optionsMin: 2,
        optionsMax: 4,
        header: 20,
        question: 40,
        label: 20,
        preview: 20,
      },
    },
    models: ["test"],
    maxTokens: 32,
    maxToolRounds: 2,
    systemPrompt: "",
  });
  return {
    clock,
    toolResults: () => recorded.requests.flatMap((req) => blocksIn(req, "tool_result")),
    backend: unasked ? withAllowingHost(backend) : backend,
    spec: {
      cwd: ".",
      tools: "inherit",
      settingSources: "inherit",
      plugins: "inherit",
      env: "inherit",
      writeFence: "none",
      mcp: {
        strict: {
          test: {
            transport: "inproc",
            tools: [
              {
                name: "echo",
                description: "echo",
                inputSchema: {},
                async run(content) {
                  return { content };
                },
              },
            ],
          },
        },
      },
      ...(role === "fork" || role === "resume" ? { resume: "prior", fork: role === "fork" } : {}),
      ...(role === "mint_handle" ? { handle: "new" } : {}),
    },
  };
};
