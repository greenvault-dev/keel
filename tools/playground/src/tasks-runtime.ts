// The two chats of the page "Started tasks": one starts a task, the other one is that task. Both run the real session
// manager and Messages backend. The model is a script that reads from the task how far it has come.
import { type InprocTool, STEPS_TOOL, stepsTool } from "@keel-kit/agent-contract";
import { type ModelStepMeter, StepMeterFailures } from "@keel-kit/agent-contract/messages";
import {
  type ScriptedStep,
  type ScriptedTurn,
  scriptedMessagesClient,
} from "@keel-kit/agent-contract/testing/messages-client";
import { createMessagesBackend, type MessagesOptions } from "@keel-kit/agent-messages";
import type { SessionRecord } from "@keel-kit/agent-sessions";
import { type Json, sleep, systemClock, systemIds } from "@keel-kit/base";
import {
  applyOnce,
  callIds,
  changeOutput,
  contentAt,
  createDocument,
  operationFor,
  proposeEdit,
  type Report,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import type { OpenReport } from "@keel-kit/report-ui";
import { err, ok } from "@keel-kit/result";
import { notes, openReport } from "./report.tsx";
import { runSession, type Session } from "./session.ts";

export const PROMPT = "Check the trip notes in a task of its own";
export const TITLE = "Check the trip notes";
export const CHAT = "trip-chat";
export const TASK = "trip-task";
const STEPS = ["Read the tour log", "Correct the way back", "Suggest the wind"];
const TOOLS = ["read_log", "correct_notes", "suggest_wind"] as const;
/** So many requests to the model fit under the limit, and so many more each time it is raised. */
const ROOM = 4;

const noInput = { type: "object", properties: {} };
const model = (script: (turn: ScriptedTurn) => ScriptedStep) =>
  scriptedMessagesClient(script, { clock: systemClock, ids: systemIds, wordMs: 50 });

/** A backend with a memory of its own, for one conversation. */
function backend(o: Pick<MessagesOptions, "client" | "meter">) {
  let messages: Json[] | undefined;
  return createMessagesBackend({
    ...o,
    store: {
      load: async () => messages,
      append: async (_, rows) => {
        messages = [...(messages ?? []), ...rows];
      },
    },
    ids: systemIds,
    models: ["script"],
    maxTokens: 1000,
    maxToolRounds: 20,
    systemPrompt: "",
  });
}
function session(
  key: string,
  o: Pick<MessagesOptions, "client" | "meter">,
  tools: readonly InprocTool[],
): Session {
  let record: SessionRecord | undefined;
  return runSession({
    key,
    backend: backend(o),
    policy: () => ({ verdict: "allow" }),
    store: {
      load: async () => record,
      save: async (_, next) => {
        record = next;
      },
    },
    tools,
  });
}
async function pause(ms: number, signal: AbortSignal) {
  const waited = await sleep(ms, { clock: systemClock, signal });
  if (!waited.ok) throw new Error("It was stopped.");
}

export interface Limit {
  on: boolean;
  used: number;
  room: number;
}
export interface TaskDemo {
  chat: Session;
  task: Session;
  report: OpenReport;
  limit(this: void): Limit;
  setLimit(this: void, change: Partial<Limit>): void;
  /** Gives the task as much again on top of what it has used. */
  raise(this: void): void;
  subscribe(this: void, cb: () => void): () => void;
  close(): Promise<void>;
}
type Edit = (report: Report) => void;
const put =
  (id: string, text: string): Edit =>
  (report) => {
    const place = contentAt(report, id);
    if (place) place.text = text;
  };
export function runTaskDemo(): TaskDemo {
  const watchers = new Set<() => void>();
  let limit: Limit = { on: false, used: 0, room: ROOM };
  function setLimit(next: Partial<Limit>) {
    limit = { ...limit, ...next };
    for (const cb of watchers) cb();
  }
  const documents = memoryDocumentStore(
    createDocument({
      id: "trip",
      title: "Trip notes",
      author: "You",
      revisionId: "first",
      report: notes("2.7", "light wind"),
    }),
  );
  const report = openReport({ documents, resume: memoryResumeStore() }, "trip");

  /** How many steps are done, and which list was written last. The tools count, so a stopped one is not done. */
  let done = 0,
    listed = -1;
  /** What a call did, for the assistant and for the chat. It is written once, also when the call was cut off. */
  const told = new Set<string>();
  async function tell(callId: string, at: number) {
    const now = await documents.load("trip");
    const output = now.ok && changeOutput(now.value, callIds(TASK, callId).changeId);
    if (!output) return undefined;
    done = Math.max(done, at + 1);
    if (!told.has(callId)) {
      told.add(callId);
      await task.write(output);
    }
    return { content: "It is in the notes." };
  }
  function change(at: 1 | 2, kind: "apply" | "propose", title: string, edit: Edit): InprocTool {
    return {
      name: TOOLS[at],
      description: title,
      inputSchema: noInput,
      async run(_, { callId = "", turnId = "", promptId = "", signal }) {
        await pause(1500, signal);
        const now = await documents.load("trip");
        if (!now.ok) throw new Error(now.error.message);
        const { changeId, operationId } = callIds(TASK, callId);
        const after = structuredClone(now.value.draft);
        edit(after);
        const origin = { sessionKey: TASK, turnId, itemId: promptId };
        const made = { ...proposeEdit(now.value, changeId, title, after), origin };
        const operation = operationFor(now.value, operationId, { kind, change: made });
        const result = await applyOnce(documents, operation);
        if (!result.ok) throw new Error(result.error.message);
        await report.load();
        // A stop in this moment cuts the call off although the notes have the change.
        await pause(2500, signal);
        return (await tell(callId, at)) ?? { content: "Nothing changed.", isError: true };
      },
      recover: ({ callId }) => tell(callId, at),
    };
  }
  const readLog: InprocTool = {
    name: TOOLS[0],
    description: "Read the tour log",
    inputSchema: noInput,
    family: "read",
    async run(_, { signal }) {
      await pause(3000, signal);
      done = Math.max(done, 1);
      return { content: "Way back 3.1 km, a steady breeze." };
    },
  };

  let heard = TITLE;
  function work({ prompt }: ScriptedTurn): ScriptedStep {
    const say = prompt === heard ? "" : "All right, I go on. ";
    heard = prompt;
    const act = (tool: string, input: Json): ScriptedStep => ({
      waitMs: 600,
      say,
      call: { tool, input },
    });
    if (listed !== done) {
      listed = done;
      const steps = STEPS.map((title, i) => ({
        title,
        status: i < done ? "done" : i === done ? "now" : "todo",
      }));
      return act(STEPS_TOOL, { steps });
    }
    const tool = TOOLS[done];
    if (tool) return act(tool, {});
    return { say: "The way back is 3.1 km. I corrected it and left a suggestion for the wind." };
  }
  const meter: ModelStepMeter = {
    async beforeRequest() {
      if (limit.on && limit.used >= limit.room)
        return err(StepMeterFailures.make("refused", "The limit is reached.", {}));
      setLimit({ used: limit.used + 1 });
      return ok({ ticket: systemIds.next() });
    },
    async afterResponse() {},
  };
  const task = session(TASK, { client: model(work), meter }, [
    stepsTool(),
    readLog,
    change(1, "apply", "Correct the way back", put("back-value", "3.1")),
    change(
      2,
      "propose",
      "Name the wind",
      put("lead", "A sheltered landing with a steady breeze from the south."),
    ),
  ]);

  let started = false;
  const chat = session(
    CHAT,
    {
      client: model(({ prompt, results }) => {
        if (results.length) return { say: "It has a task of its own now. You can go on here." };
        if (prompt !== PROMPT) return { say: "I only know the prompt on this page." };
        if (started) return { say: "That task is there already." };
        return { call: { tool: "start_task", input: { title: TITLE } } };
      }),
    },
    [
      {
        name: "start_task",
        description: "Start a task",
        inputSchema: { type: "object", properties: { title: { type: "string" } } },
        async run(_, { turnId }) {
          started = true;
          await chat.write({
            type: "task.started",
            taskId: TASK,
            sessionKey: TASK,
            title: TITLE,
            ...(turnId !== undefined && { turnId }),
          });
          void task.chat.send([{ type: "text", text: TITLE }]);
          return { content: "Started" };
        },
      },
    ],
  );
  return {
    chat,
    task,
    report,
    limit: () => limit,
    setLimit,
    raise: () => setLimit({ room: limit.used + ROOM }),
    subscribe(cb) {
      watchers.add(cb);
      return () => watchers.delete(cb);
    },
    async close() {
      await Promise.all([chat.close(), task.close()]);
    },
  };
}
