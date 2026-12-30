// The page "Started tasks": a chat, the task that it started and the notes that the task changes, without a workspace.
import { chatCopy } from "@keel-kit/chat-state";
import { stepsOf, type ThreadSummary, threadFacts } from "@keel-kit/chat-state/threads";
import { msg } from "@keel-kit/copy";
import {
  type DocumentOutput,
  DocumentOutputSchema,
  type TaskStarted,
  TaskStartedSchema,
} from "@keel-kit/documents/tasks";
import { createTaskLine, useResults, useStartedTask } from "@keel-kit/workspace/results";
import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { createGuideChat, toolWords } from "./chat.tsx";
import { ReportText } from "./report.tsx";
import { CHAT, PROMPT, runTaskDemo, TASK, type TaskDemo, TITLE } from "./tasks-runtime.ts";
import { Action, type GuideRegistry, label, ui } from "./ui.tsx";

const words = [
  toolWords(CHAT, "start_task", { title: (v) => !!v }, ({ title }) => [
    `Start the task “${title}”`,
    `Start the task “${title}”?`,
    `Starting the task “${title}”…`,
    `Started the task “${title}”`,
  ]),
  toolWords(
    TASK,
    "read_log",
    {},
    () => ["Read the tour log", "", "Reading the tour log…", "Read the tour log"],
    "read",
  ),
  toolWords(TASK, "correct_notes", {}, () => [
    "Correct the notes",
    "Correct the notes?",
    "Correcting the notes…",
    "Corrected the notes",
  ]),
  toolWords(TASK, "suggest_wind", {}, () => [
    "Suggest a change",
    "Suggest a change?",
    "Suggesting a change…",
    "Suggested a change",
  ]),
];
const { Chat, ResultRow, useChat } = createGuideChat(words, {
  "document.": ({ data }) => {
    const output = DocumentOutputSchema.safeParse(data).data;
    return output && <Edited output={output} />;
  },
  "task.": ({ data }) => {
    const started = TaskStartedSchema.safeParse(data).data;
    return started && <Started started={started} />;
  },
});
const TaskLine = createTaskLine(ui);

const Demo = createContext<TaskDemo | null>(null);
function useDemo(): TaskDemo {
  const demo = useContext(Demo);
  if (!demo) throw new Error("There is no demo around this.");
  return demo;
}
function Edited({ output }: { output: DocumentOutput }) {
  const { report } = useDemo();
  return useResults<GuideRegistry>(output, { report }).map((row) => (
    <ResultRow key={row.id} {...row} />
  ));
}
/** The task as a list of conversations would have it. */
function useThread(): ThreadSummary {
  const { transcript } = useChat(useDemo().task.chat);
  const facts = threadFacts(transcript);
  return { ...facts, key: TASK, title: label(TITLE), updatedAt: 0, unseen: 0 };
}
function Started({ started }: { started: TaskStarted }) {
  const { report, task } = useDemo();
  const reports = useMemo(() => [report], [report]);
  const row = useStartedTask<GuideRegistry>(started, {
    thread: useThread(),
    reports,
    open: () => document.getElementById(TASK)?.focus(),
    dispatch: task.dispatch,
  });
  return <ResultRow {...row} />;
}
function TaskChat() {
  const { task, limit: read, setLimit, raise, subscribe } = useDemo();
  const { transcript } = useChat(task.chat);
  const thread = useThread();
  const { on, used, room } = useSyncExternalStore(subscribe, read);
  return (
    <section id={TASK} tabIndex={-1} aria-label={TITLE}>
      <div className="conversation">
        <ui.Bar edge="top" title={label(TITLE)}>
          <TaskLine
            thread={thread}
            steps={stepsOf(transcript)}
            canChange={[label("Trip notes")]}
            canRead={[label("Tour log")]}
            used={on ? Math.min(1, used / room) : undefined}
          />
        </ui.Bar>
        <Chat
          store={task.chat}
          empty={<p>The chat beside this starts the task.</p>}
          composer={{ placeholder: msg(chatCopy, "draft"), images: false }}
          limitAction={{
            label: label("Raise and continue"),
            async run() {
              raise();
              return undefined;
            },
          }}
        />
      </div>
      <ui.Switch
        label={label("Limit what the task may use")}
        checked={on}
        onChange={(next) => setLimit({ on: next })}
      />
    </section>
  );
}

/** One run, so that leaving the page and coming back finds it as it was. */
let running: TaskDemo | undefined;
export function TaskPage() {
  const [demo, set] = useState(() => (running ??= runTaskDemo()));
  function restart() {
    void demo.close();
    running = runTaskDemo();
    set(running);
  }
  return (
    <Demo value={demo}>
      <h1>Started tasks</h1>
      <p className="intro">
        A chat starts a task that works on its own. The row in the chat, the line under the name of
        the task and its steps come from the parts of a workspace, and there is no workspace here.
      </p>
      <ol>
        <li>Press the prompt. Follow the task in its row, or open its steps under its name.</li>
        <li>
          Stop it while it corrects the way back, and press Continue. The step reads “Interrupted”
          until the task has found out what it did.
        </li>
        <li>
          Write to the task while it works. The message waits for the next step, and until then you
          can withdraw it.
        </li>
        <li>Switch the limit on. The task ends at it and goes on once you raise it.</li>
        <li>When it is done, take its edit back with Undo in its row.</li>
      </ol>
      <div className="demo">
        <div className="row">
          <small>Real session manager, scripted model. Nothing leaves this page.</small>
          <Action onPress={restart}>Start again</Action>
        </div>
        <div className="tasks">
          <section aria-label="Chat">
            <div className="conversation">
              <Chat
                store={demo.chat.chat}
                empty={<p>Press the prompt to begin.</p>}
                composer={{ placeholder: msg(chatCopy, "draft"), images: false }}
              />
            </div>
            <Action
              primary
              onPress={() => void demo.chat.chat.send([{ type: "text", text: PROMPT }])}
            >
              {PROMPT}
            </Action>
          </section>
          <TaskChat />
          <section aria-label="Trip notes">
            <ReportText report={demo.report} />
          </section>
        </div>
      </div>
    </Demo>
  );
}
