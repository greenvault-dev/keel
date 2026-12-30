// What goes on in the conversations of tasks, and the two things that can be told to one that is not open.
import { type ChatTransport, chatCopy } from "@keel-kit/chat-state";
import {
  type ThreadSource,
  type ThreadSummary,
  threadLine,
  threadState,
} from "@keel-kit/chat-state/threads";
import { type Label, msg } from "@keel-kit/copy";
import { uiWord } from "@keel-kit/ui-contracts";
import { useMemo, useSyncExternalStore } from "react";
import type { TaskState } from "./library.tsx";

const NO_THREADS: readonly ThreadSummary[] = [];
const idle = () => () => {};
/** The conversations of a source, read live. None without one. */
export function useThreads(source: ThreadSource | undefined): readonly ThreadSummary[] {
  const read = () => source?.threads() ?? NO_THREADS;
  return useSyncExternalStore(
    useMemo(() => (source ? (cb: () => void) => source.subscribe(cb) : idle), [source]),
    read,
    read,
  );
}

/** Something to tell a conversation. It resolves to nothing when it worked, or to what a person reads instead. */
export interface TaskCommand {
  id: "stop" | "continue";
  label: Label;
  run(this: void): Promise<Label | undefined>;
}
/**
 * Stop while it works, and Continue after a stop or an interruption. At a limit there is none, because whoever may
 * raise the limit does that in the chat. `words` turns a label into text, as `useLabel` does, because Continue is a
 * message in the chat. Its client ID comes from the log, so a second press or another window sends it only once.
 */
export function taskCommands(
  thread: ThreadSummary,
  dispatch: ChatTransport["dispatch"],
  words: (label: Label) => string,
): readonly TaskCommand[] {
  const { key, continues } = thread;
  const state = threadState(thread);
  async function send(command: Parameters<typeof dispatch>[0]["command"]) {
    const sent = await dispatch({ key, command }).catch(() => undefined);
    if (sent?.ok) {
      const { value } = sent;
      // What has ended meanwhile does not have to be stopped.
      const over =
        command.op === "interrupt" && value.status === "refused" && value.reason === "not_running";
      if (value.status === "ok" || over) return undefined;
    }
    return msg(chatCopy, "actionFailed");
  }
  if (state === "working")
    return [{ id: "stop", label: uiWord("stop"), run: () => send({ op: "interrupt" }) }];
  if ((state !== "stopped" && state !== "interrupted") || continues === undefined) return [];
  const label = msg(chatCopy, "continue");
  const content = [{ type: "text" as const, text: words(label) }];
  return [{ id: "continue", label, run: () => send({ op: "send", clientId: continues, content }) }];
}

/** What the list says about the conversation of a task, for `LibraryProps.states`. */
export function taskState(
  thread: ThreadSummary,
  commands: readonly TaskCommand[] = [],
  onFailure?: (reason: Label) => void,
): TaskState {
  return {
    line: threadLine(thread),
    calls: threadState(thread) === "needs_input",
    commands: commands.map(({ id, label, run }) => ({
      id,
      label,
      run: () =>
        void run().then((reason) => {
          if (reason) onFailure?.(reason);
        }),
    })),
  };
}
