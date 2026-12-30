import type { ChatTransport } from "@keel-kit/chat-state";
import type { ThreadSummary } from "@keel-kit/chat-state/threads";
import { expect, it } from "vitest";
import { taskCommands, taskState } from "../src/tasks.ts";

type Request = Parameters<ChatTransport["dispatch"]>[0];
type Answer = Awaited<ReturnType<ChatTransport["dispatch"]>>;
const ok = (value: Extract<Answer, { ok: true }>["value"]): Answer => ({ ok: true, value });
const thread = (facts: Partial<ThreadSummary>): ThreadSummary => ({
  key: "thread",
  title: { data: "Task" },
  updatedAt: 0,
  unseen: 0,
  phase: "idle",
  ...facts,
});
function host(answer: Answer = ok({ status: "ok" })) {
  const sent: Request[] = [];
  const dispatch = (request: Request) => {
    sent.push(request);
    return Promise.resolve(answer);
  };
  const offered = (facts: Partial<ThreadSummary>) =>
    taskCommands(thread(facts), dispatch, () => "Continue");
  return { sent, offered };
}

it("offers Stop while a task works and Continue after a stop or an interruption", () => {
  const { offered } = host();
  const ids = (facts: Partial<ThreadSummary>) => offered(facts).map(({ id }) => id);
  const continues = "continue:one";
  expect(ids({ phase: "working" })).toEqual(["stop"]);
  expect(ids({ ending: "stopped", continues })).toEqual(["continue"]);
  expect(ids({ ending: "interrupted", continues })).toEqual(["continue"]);
  // Once somebody has continued, the log names no message to go on with.
  expect(ids({ ending: "stopped" })).toEqual([]);
  expect(ids({ ending: "limit", continues })).toEqual([]);
  expect(ids({ phase: "needs_input" })).toEqual([]);
  expect(taskState(thread({ phase: "needs_input" })).calls).toBe(true);
});

it("sends Continue under the ID from the log, and says when a command did not work", async () => {
  const { sent, offered } = host();
  const [resume] = offered({ ending: "stopped", continues: "continue:one" });
  expect(await resume?.run()).toBeUndefined();
  expect(sent).toEqual([
    {
      key: "thread",
      command: {
        op: "send",
        clientId: "continue:one",
        content: [{ type: "text", text: "Continue" }],
      },
    },
  ]);
  // It ended by itself before Stop arrived.
  const late = host(ok({ status: "refused", reason: "not_running" })).offered({ phase: "working" });
  expect(await late[0]?.run()).toBeUndefined();
  const failed = host(ok({ status: "error", message: "gone" })).offered({ phase: "working" });
  expect(await failed[0]?.run()).toBeDefined();
});
