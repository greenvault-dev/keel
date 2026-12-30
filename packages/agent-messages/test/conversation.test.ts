import {
  type AgentEventBody,
  type AgentSession,
  type InprocTool,
  type TurnInput,
  UNKNOWN_OUTCOME,
} from "@keel-kit/agent-contract";
import {
  type MessagesClient,
  type MessagesRequest,
  StepMeterFailures,
} from "@keel-kit/agent-contract/messages";
import { checkEventInvariants } from "@keel-kit/agent-contract/testing";
import { recordedMessagesClient } from "@keel-kit/agent-contract/testing/messages-client";
import { applyEvents, emptyTranscript } from "@keel-kit/agent-contract/transcript";
import type { Json, JsonObject } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { err, ok } from "@keel-kit/result";
import { expect, it, vi } from "vitest";
import { type ConversationStore, createMessagesBackend } from "../src/index.ts";
import { memoryConversationStore } from "../src/testing/conversation-store.ts";

const text = (value: string) => ({ type: "text" as const, text: value });
const call = (id: string, tool = "edit") => ({
  type: "tool_use" as const,
  id,
  name: "mcp__app__" + tool,
  input: {},
});
const result = (id: string, content: Json, is_error = false) => ({
  type: "tool_result",
  tool_use_id: id,
  is_error,
  content,
});
const ask = (said: string) => ({ role: "user", content: [text(said)] });

type Step = string | ReturnType<typeof call>[];
/** A model that plays one step per request: words, or calls. `before` runs while it thinks. */
function model(steps: Step[], before: Record<number, () => unknown> = {}) {
  const requests: MessagesRequest[] = [];
  const client: MessagesClient = {
    async *stream(req, signal) {
      requests.push(req);
      await before[requests.length]?.();
      const step = steps.shift() ?? "Done";
      const content = typeof step === "string" ? [text(step)] : step;
      const chunks = typeof step === "string" ? [] : step.map((use, index) => ({ ...use, index }));
      yield* recordedMessagesClient([
        {
          chunks: [
            ...chunks,
            {
              type: "done",
              usage: {},
              stopReason: "end_turn",
              message: { role: "assistant", content },
            },
          ],
        },
      ]).stream(req, signal);
    },
  };
  return { client, requests };
}

const isRecord = (v: Json | undefined): v is JsonObject =>
  v !== null && typeof v === "object" && !Array.isArray(v);
/** What the API refuses: a call without its result in the next message, and two messages of one side in a row. */
function refused(messages: readonly Json[]): string[] {
  const rows = messages.filter(isRecord);
  const blocks = (at: number) => {
    const content = rows[at]?.["content"];
    return Array.isArray(content) ? content.filter(isRecord) : [];
  };
  return rows.flatMap((row, i) => {
    const role = row["role"];
    const problems =
      role === rows[i + 1]?.["role"] ? [`${i} and the next are of the same side`] : [];
    const uses = blocks(i).filter((b) => b["type"] === "tool_use");
    const answers = blocks(i + 1).slice(0, uses.length);
    if (
      role === "assistant" &&
      uses.some((u) => !answers.some((a) => a["tool_use_id"] === u["id"]))
    )
      problems.push(`${i} has a call without a result`);
    return problems;
  });
}

const ids = sequentialIds("id-");
interface Setup {
  client: MessagesClient;
  tools?: Pick<InprocTool, "run" | "recover">[];
  store?: ConversationStore;
  resume?: boolean;
  allow?: (tool: string) => boolean;
  meter?: () => boolean;
}
/** A session over `store`. A request the test does not allow stays open. */
async function open({ client, tools = [], store, resume, allow, meter }: Setup) {
  const events: AgentEventBody[] = [];
  const session: AgentSession = createMessagesBackend({
    client,
    store: store ?? memoryConversationStore(),
    ids,
    models: ["m"],
    maxTokens: 10,
    maxToolRounds: 2,
    systemPrompt: "",
    ...(meter && {
      meter: {
        beforeRequest: async () =>
          meter() ? ok({ ticket: "t" }) : err(StepMeterFailures.make("refused", "full")),
        afterResponse: async () => {},
      },
    }),
  }).start(
    {
      ...(resume ? { resume: "h" } : { handle: "h" }),
      cwd: ".",
      env: "inherit",
      plugins: [],
      settingSources: [],
      tools: "inherit",
      writeFence: "none",
      mcp: {
        strict: {
          app: {
            transport: "inproc",
            tools: tools.map((t, i) => ({
              name: ["edit", "next"][i] ?? "",
              description: "",
              inputSchema: {},
              ...t,
            })),
          },
        },
      },
    },
    {
      ids,
      clock: fakeClock(),
      emit(e) {
        events.push(e);
        if (e.type === "request_open" && (allow?.(e.request.tool?.name ?? "") ?? true))
          session.dispatch({
            op: "respond",
            requestKey: e.request.requestKey,
            decision: { kind: "allow", scope: "once" },
          });
      },
    },
  );
  const all = <T extends AgentEventBody["type"]>(type: T) =>
    events.filter((e): e is Extract<AgentEventBody, { type: T }> => e.type === type);
  await vi.waitFor(() => expect(all("session_ready")).toHaveLength(1));
  return {
    session,
    events,
    all,
    send: (clientId: string, turn?: TurnInput) =>
      session.dispatch({
        op: "send",
        clientId,
        content: [text(clientId)],
        ...(turn && { turn }),
      }),
    /** Waits for `count` turns to end, and checks the whole stream. */
    async ended(count = 1) {
      await vi.waitFor(() => expect(all("turn_ended")).toHaveLength(count));
      expect(checkEventInvariants(events)).toEqual([]);
      return all("turn_ended").at(-1);
    },
    /** How the prompt of a send was closed, when it waited. */
    delivery(clientId: string) {
      const itemId = all("item_open").find((e) => e.clientId === clientId)?.itemId;
      return all("item_final").find((e) => e.itemId === itemId)?.delivery;
    },
  };
}

it("keeps the result of a call when the host dies during the next one", async () => {
  const store = memoryConversationStore();
  const run = vi.fn(async () => ({ content: "Edited" }));
  const tools = [{ run }, { run }];
  const lost = await open({
    ...model([[call("a"), call("b", "next")]]),
    store,
    tools,
    allow: (tool) => tool.endsWith("edit"),
  });
  lost.send("one");
  await vi.waitFor(() => expect(lost.all("request_open")).toHaveLength(2));

  const { client, requests } = model(["Checked"]);
  const next = await open({ client, store, tools, resume: true });
  next.send("two");
  expect(await next.ended()).toMatchObject({ outcome: "completed" });
  expect(run).toHaveBeenCalledTimes(1);
  expect(requests[0]?.messages.at(-1)).toEqual({
    role: "user",
    content: [result("a", "Edited"), result("b", UNKNOWN_OUTCOME, true), text("two")],
  });
  expect(refused(requests[0]?.messages ?? [])).toEqual([]);
});

it("asks a tool for a result that landed and could not be stored", async () => {
  const memory = memoryConversationStore();
  let down = false;
  const store: ConversationStore = {
    ...memory,
    append: (handle, rows) =>
      down ? Promise.reject(new Error("store down")) : memory.append(handle, rows),
  };
  const run = vi.fn(async () => {
    down = true;
    return { content: "Edited" };
  });
  const recover = vi.fn(async () => ({ content: "Edited before" }));
  const { client, requests } = model([[call("a")]]);
  const s = await open({ client, store, tools: [{ run, recover }] });
  s.send("one");
  expect(await s.ended()).toMatchObject({ outcome: "failed" });
  down = false;
  s.send("two", { context: { key: "k" } });
  expect(await s.ended(2)).toMatchObject({ outcome: "completed" });
  expect(run).toHaveBeenCalledTimes(1);
  expect(recover).toHaveBeenCalledWith(
    expect.objectContaining({ callId: "a", context: { key: "k" } }),
  );
  expect(requests[1]?.messages).toEqual([
    ask("one"),
    { role: "assistant", content: [call("a")] },
    { role: "user", content: [result("a", "Edited before"), text("two")] },
  ]);
});

it("goes on with a conversation that ends in a message without an answer", async () => {
  const store = memoryConversationStore();
  await store.append("h", [{ role: "user", content: "one" }]);
  const { client, requests } = model([]);
  const s = await open({ client, store, resume: true });
  s.send("two");
  await s.ended();
  expect(requests[0]?.messages).toEqual([{ role: "user", content: [text("one"), text("two")] }]);
});

it("reads what waits before the next step and after the last one, in the same turn", async () => {
  const { client, requests } = model([[call("a")], "Half", "All"], {
    1: () => s.send("two"),
    2: () => {
      s.send("three");
      s.send("four");
      expect(s.session.dispatch({ op: "withdraw", clientId: "three" })).toEqual({
        status: "ok",
        delivery: "withdrawn",
      });
    },
  });
  const s = await open({ client, tools: [{ run: async () => ({ content: "Edited" }) }] });
  s.send("one");
  await s.ended();
  expect(s.all("turn_started")).toHaveLength(1);
  expect(["two", "three", "four"].map((id) => s.delivery(id))).toEqual([
    "steered",
    "withdrawn",
    "steered",
  ]);
  expect(requests[1]?.messages.at(-1)).toEqual({
    role: "user",
    content: [result("a", "Edited"), text("two")],
  });
  expect(requests[2]?.messages.slice(-2)).toEqual([
    { role: "assistant", content: [text("Half")] },
    ask("four"),
  ]);
});

it("holds a message with its own tools for a turn of its own, and what follows it", async () => {
  const { client, requests } = model([], {
    1: () => {
      s.send("two", { tools: { only: { allow: [] } } });
      s.send("three");
    },
  });
  const s = await open({ client, tools: [{ run: async () => ({ content: "Edited" }) }] });
  s.send("one");
  await s.ended(2);
  expect(s.all("turn_started").map((e) => e.clientIds)).toEqual([["one"], ["two"]]);
  expect(requests.map((r) => r.tools?.length)).toEqual([1, 0]);
  expect(s.delivery("three")).toBe("steered");
});

it("stores what a tool did when the stop came while it ran, and gives back what waited", async () => {
  const run = vi.fn(async () => {
    s.send("two");
    s.session.dispatch({ op: "interrupt" });
    return { content: "Edited" };
  });
  const { client, requests } = model([[call("a"), call("b")]]);
  const s = await open({ client, tools: [{ run }] });
  s.send("one");
  expect(await s.ended()).toMatchObject({ outcome: "interrupted" });
  expect(s.delivery("two")).toBe("withdrawn");
  expect(s.all("item_final").flatMap((e) => e.status ?? [])).toEqual(["completed", "cancelled"]);
  s.send("three");
  await s.ended(2);
  expect(run).toHaveBeenCalledTimes(1);
  expect(requests[1]?.messages.at(-1)).toEqual({
    role: "user",
    content: [
      result("a", "Edited"),
      result("b", "Not run, because the answer was stopped.", true),
      text("three"),
    ],
  });
});

it("does not claim to know what became of a call that a stop cut off", async () => {
  const { client, requests } = model([[call("a")]]);
  const s = await open({
    client,
    tools: [
      {
        async run() {
          s.session.dispatch({ op: "interrupt" });
          throw new Error("aborted");
        },
      },
    ],
  });
  s.send("one");
  await s.ended();
  expect(s.all("item_final")).toMatchObject([{ status: "cancelled", lost: true }]);
  s.send("two");
  await s.ended(2);
  expect(requests[1]?.messages.at(-1)).toMatchObject({
    content: [{ tool_use_id: "a", content: UNKNOWN_OUTCOME }, text("two")],
  });
});

/** The call "a" as a chat shows it after these events. */
const shown = (bodies: AgentEventBody[]) =>
  applyEvents(
    emptyTranscript(),
    bodies.map((body, i) => ({ seq: i + 1, at: 0, v: 1, body })),
  ).items.get("a");
it.each(["crash", "stop"] as const)(
  "tells the chat what a call did once it is known, after a %s",
  async (how) => {
    const store = memoryConversationStore();
    const { signal: never } = new AbortController();
    const tools = [
      {
        run: (_: Json, { signal } = { signal: never }) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
        recover: async () => ({ content: "Edited" }),
      },
    ];
    const first = await open({ ...model([[call("a")]]), store, tools });
    first.send("one");
    await vi.waitFor(() => expect(first.all("request_closed")).toHaveLength(1));
    if (how === "stop") {
      first.session.dispatch({ op: "interrupt" });
      await first.ended();
    }
    const before = [...first.events];
    const next = await open({ ...model(["Checked"]), store, tools, resume: true });
    expect(shown([...before, ...next.events])).toMatchObject({ status: "cancelled", lost: true });
    next.send("two");
    await next.ended();
    const known = shown([...before, ...next.events]);
    expect(known).toMatchObject({ status: "completed", output: "Edited" });
    expect(known?.lost).toBeUndefined();
  },
);

it("ends at a limit, gives back what waited and goes on once the limit is raised", async () => {
  let budget = 1;
  const { client, requests } = model([[call("a")]], { 1: () => s.send("two") });
  const s = await open({
    client,
    meter: () => budget-- > 0,
    tools: [{ run: async () => ({ content: "Edited" }) }],
  });
  s.send("one");
  expect(await s.ended()).toMatchObject({ outcome: "failed", reason: "limit" });
  expect(s.delivery("two")).toBe("withdrawn");
  expect(s.all("notice")).toEqual([]);
  budget = 5;
  s.send("three");
  expect(await s.ended(2)).toMatchObject({ outcome: "completed" });
  expect(requests[1]?.messages.at(-1)).toEqual({
    role: "user",
    content: [result("a", "Edited"), text("three")],
  });
});

it("ends at the limit of tool rounds and answers the calls that did not run", async () => {
  const { client, requests } = model([[call("a")], [call("b")], [call("c")]]);
  const s = await open({ client, tools: [{ run: async () => ({ content: "Edited" }) }] });
  s.send("one");
  expect(await s.ended()).toMatchObject({ outcome: "failed", reason: "limit" });
  s.send("two");
  await s.ended(2);
  expect(refused(requests[3]?.messages ?? ["none"])).toEqual([]);
  expect(requests[3]?.messages.at(-1)).toMatchObject({
    content: [{ is_error: true }, text("two")],
  });
});
