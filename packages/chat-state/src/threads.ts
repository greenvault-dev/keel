import { type Ending, EndingSchema, type Phase, PhaseSchema } from "@keel-kit/agent-contract";
import {
  endingOf,
  stepsOf,
  type Transcript,
  type TranscriptItem,
} from "@keel-kit/agent-contract/transcript";
import type { Cancel } from "@keel-kit/base";
import { type Label, type MessageRef, msg } from "@keel-kit/copy";
import { z } from "zod";
import { chatCopy } from "./copy.ts";

/** The whole list of steps, for a place that shows more than a line. */
export type { Step } from "@keel-kit/agent-contract";
export { stepsOf };

/** Where the assistant's list of steps stands. */
export interface ThreadSteps {
  total: number;
  done: number;
  /** The number of the step it is on, counted from one. */
  current: number;
  /** What that step is called. Absent once all are done. */
  title?: string;
}
/** What a list of conversations needs to know from the log of one. */
export interface ThreadFacts {
  phase: Phase;
  /** How the last answer ended, when it did not complete. */
  ending?: Ending;
  steps?: ThreadSteps;
  /** The client id of the message that goes on with the last answer. Absent where there is nothing to go on with. */
  continues?: string;
}
export const ThreadFactsSchema: z.ZodType<ThreadFacts> = z.object({
  phase: PhaseSchema,
  ending: EndingSchema.exactOptional(),
  steps: z
    .object({
      total: z.int().positive(),
      done: z.int().nonnegative(),
      current: z.int().positive(),
      title: z.string().exactOptional(),
    })
    .exactOptional(),
  continues: z.string().min(1).exactOptional(),
});
export interface ThreadSummary extends ThreadFacts {
  key: string;
  title: Label;
  updatedAt: number;
  unseen: number;
}
export interface ThreadSource {
  threads(): readonly ThreadSummary[];
  subscribe(cb: () => void): Cancel;
}
export function orderThreads(rows: readonly ThreadSummary[]): ThreadSummary[] {
  return rows.toSorted(
    (a, b) => b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

function threadSteps(t: Transcript): ThreadSteps | undefined {
  const steps = stepsOf(t);
  if (!steps) return undefined;
  const total = steps.length,
    done = steps.filter((step) => step.status === "done").length;
  const now = steps.findIndex((step) => step.status === "now");
  const at = now < 0 ? steps.findIndex((step) => step.status !== "done") : now;
  const title = steps[at]?.title;
  return { total, done, current: at < 0 ? total : at + 1, ...(title !== undefined && { title }) };
}

const CONTINUES = "continue:";
/** Whether a message only told the assistant to go on. */
export function isContinue(clientId: string | undefined): boolean {
  return clientId?.startsWith(CONTINUES) === true;
}
const cameToNothing = ({ delivery }: TranscriptItem) =>
  delivery === "withdrawn" || delivery === "failed";
/**
 * The client id of the message that goes on with the last answer: one that was stopped, was interrupted or met a
 * limit, as long as no other message is on its way. It comes from the turn that ended, so two taps, two tabs or a
 * retry are one message. After one that came to nothing it is another id, because an id is accepted only once.
 */
export function continueId(t: Transcript): string | undefined {
  const ending = endingOf(t),
    turnId = t.lastTurn?.turnId;
  if (turnId === undefined || ending === undefined || ending === "failed") return undefined;
  const end = t.order.findLastIndex((e) => e.type === "turn_ended" && e.turnId === turnId);
  const coming = t.order.some((entry, i) => {
    const item = entry.type === "item" ? t.items.get(entry.itemId) : undefined;
    if (item?.kind !== "prompt") return false;
    return item.delivery === "queued" || (i > end && item.delivery === "delivered");
  });
  if (coming) return undefined;
  for (let n = 1; ; n++) {
    const id = CONTINUES + turnId + (n === 1 ? "" : ":" + n);
    const item = t.items.get(t.byClientId.get(id) ?? "");
    if (!item) return id;
    if (!cameToNothing(item)) return undefined;
  }
}

/**
 * What the log says about a conversation. A host's thread source and an open chat both take it from here. A session
 * manager knows a phase that the log does not hold, so a host that has one puts it in: `{ ...threadFacts(t), phase }`.
 */
export function threadFacts(t: Transcript): ThreadFacts {
  const ending = endingOf(t),
    steps = threadSteps(t),
    continues = continueId(t);
  return {
    phase: t.phase,
    ...(ending && { ending }),
    ...(steps && { steps }),
    ...(continues !== undefined && { continues }),
  };
}

/** What a list says about a conversation. */
export const THREAD_STATES = [
  "needs_input",
  "working",
  "stopped",
  "interrupted",
  "limit",
  "failed",
  "new_answer",
] as const;
export type ThreadState = (typeof THREAD_STATES)[number];
/**
 * The one state of a conversation that a list shows, or nothing.
 *
 * `starting` counts as working, because a session starts for a message. After a crash it starts again by itself, and
 * so does `backing_off` try to, but no answer goes on by itself. Until somebody continues, the answer is interrupted.
 * A tool that goes on in the background after its answer does not count either: the answer is there to be read, and
 * such a tool can run for as long as the session does.
 */
export function threadState({
  phase,
  ending,
  unseen,
}: Pick<ThreadSummary, "phase" | "ending" | "unseen">): ThreadState | undefined {
  if (phase === "needs_input" || phase === "working") return phase;
  if (ending === "interrupted") return ending;
  if (phase === "starting") return "working";
  if (phase === "failed") return phase;
  return ending ?? (unseen > 0 ? "new_answer" : undefined);
}

const WORDS = {
  needs_input: "waiting",
  working: "working",
  stopped: "stopped",
  interrupted: "interrupted",
  limit: "limit",
  failed: "turnError",
  new_answer: "newAnswer",
} as const satisfies Record<ThreadState, keyof typeof chatCopy.messages>;
/** The word for a state, the same one in a list, a chat and a row. */
export function stateWord(state: ThreadState): MessageRef {
  return msg(chatCopy, WORDS[state]);
}
/**
 * What a list says about a conversation, to be joined with " · ": "Correcting the figures" and "2 of 4" while it
 * works, "Stopped" and "2 of 4 done" after an end. Empty when there is nothing to say.
 */
export function threadLine(
  thread: Pick<ThreadSummary, "phase" | "ending" | "unseen" | "steps">,
): readonly Label[] {
  const state = threadState(thread),
    { steps } = thread;
  if (state === undefined) return [];
  if (!steps || state === "new_answer") return [stateWord(state)];
  const { total, done, current, title } = steps;
  if (state !== "working" && state !== "needs_input")
    return [stateWord(state), msg(chatCopy, "stepsDone", { n: done, total })];
  const word = state === "working" && title !== undefined ? { data: title } : stateWord(state);
  return [word, msg(chatCopy, "stepOf", { n: current, total })];
}
