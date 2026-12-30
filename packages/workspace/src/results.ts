// What became of a result in the chat, and what a person can do about it. It needs an open report and the rows of
// the chat, and no workspace around them.
import { type ChatTransport, chatCopy } from "@keel-kit/chat-state";
import { type ThreadSummary, threadLine, threadState } from "@keel-kit/chat-state/threads";
import type { ResultRowProps } from "@keel-kit/chat-ui";
import { type Label, msg } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import type { DocumentOutput, DocumentState, TaskStarted } from "@keel-kit/documents";
import {
  type OpenReport,
  type ReportAnswer,
  type ReportNow,
  redoBlocked,
  useReport,
} from "@keel-kit/report-ui";
import { reportCopy } from "@keel-kit/report-ui/commands";
import { type UiRegistry, uiWord } from "@keel-kit/ui-contracts";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { joined, word } from "./copy.ts";
import { isKept, type Standing, standing, standingOfTask } from "./standing.ts";
import { taskCommands } from "./tasks.ts";

export { workspaceCopy } from "./copy.ts";
export { createTaskLine, type TaskLineProps } from "./task-line.tsx";
export { type TaskCommand, taskCommands, taskState } from "./tasks.ts";

/** A refusal is the sentence that the row shows. */
const said = (answer: ReportAnswer) => (answer.ok ? undefined : answer.reason);

/** Edits as they stand in one open report. */
interface Edited {
  report: OpenReport;
  state: DocumentState;
  now: Pick<Standing, "applied" | "places" | "undone">;
  /** Suggestions that wait for a decision, where no row of their own counts them. */
  open?: readonly string[];
}
const idsOf = ({ now, open = [] }: Edited) => [...now.applied, ...open];
interface EditsPart<R extends UiRegistry> extends Pick<ResultRowProps<R>, "actions" | "onPoint"> {
  /** What the row says, to be joined with " · ". */
  line: readonly Label[];
}
/** How many places the draft still holds of some edits and how many suggestions wait, with Show, and Undo for all of
 * the edits, or Redo once they are undone. The edits can be in more than one report. Show then opens the first that
 * still has some, and without any the first suggestion. */
function editsPart<R extends UiRegistry>(
  edited: readonly Edited[],
  readOnly: boolean,
  reveal: ((documentId: string) => void) | undefined,
): EditsPart<R> {
  const held = edited.filter(({ now }) => now.places > 0);
  const undone = held.length ? [] : edited.filter(({ now }) => now.undone.length > 0);
  const waiting = edited.filter(({ open = [] }) => open.length > 0);
  const [stuck] = undone.flatMap(({ state, now }) => redoBlocked(state, now.undone) ?? []);
  const turn = (id: "undo" | "redo", list: readonly Edited[]) => ({
    id,
    icon: id,
    label: uiWord(id),
    async run() {
      for (const { report, now } of list) {
        const answer = await report[id](id === "undo" ? now.applied : now.undone);
        if (!answer.ok) return answer.reason;
      }
      return undefined;
    },
  });
  const [first] = [...held, ...waiting];
  if (first)
    return {
      line: [
        ...(held.length
          ? [word("places", { n: held.reduce((n, { now }) => n + now.places, 0) })]
          : []),
        ...(undone.length ? [stuck ?? msg(reportCopy, "undone")] : []),
        ...(waiting.length
          ? [
              msg(reportCopy, "suggestionCount", {
                n: waiting.reduce((n, { open = [] }) => n + open.length, 0),
              }),
            ]
          : []),
      ],
      actions: [
        {
          id: "show",
          label: word("show"),
          async run() {
            reveal?.(first.state.id);
            return said(await first.report.show(idsOf(first)));
          },
        },
        ...(held.length && !readOnly ? [turn("undo", held)] : []),
        ...(undone.length && !stuck && !readOnly ? [turn("redo", undone)] : []),
      ],
      onPoint(active) {
        for (const edits of new Set([...held, ...waiting]))
          edits.report.highlight(active ? idsOf(edits) : null);
      },
    };
  return {
    line: [undone.length ? (stuck ?? msg(reportCopy, "undone")) : word("gone")],
    actions: undone.length && !stuck && !readOnly ? [turn("redo", undone)] : [],
  };
}

export interface ResultsOptions {
  /** The report that `output` names. */
  report: OpenReport;
  /** Offers nothing that changes the report. */
  readOnly?: boolean;
  /** Brings the report on screen, before a row shows something in it. */
  reveal?(this: void): void;
}

/** What an edit or its suggestions say in the chat, and what can be done about them now. Spread one on `ResultRow`,
 * or put its functions elsewhere. A saved version and the kept result of a task have none. */
export function useResults<R extends UiRegistry>(
  output: DocumentOutput,
  { report, readOnly = false, reveal }: ResultsOptions,
): readonly ResultRowProps<R>[] {
  const { documentId, title, kind } = output;
  const changeId = isKept(output) ? undefined : output.changeId;
  const { state, failure } = useReport(report);
  // The result can be here before the report has heard of it. It then asks, and claims nothing meanwhile.
  const heard = !changeId || state?.changes.some((change) => change.id === changeId);
  const [asked, ask] = useState(false);
  useEffect(() => {
    if (state && !heard && !asked) void report.load().then(() => ask(true));
  }, [state, heard, asked, report]);
  const now = useMemo(
    () => (state && !isKept(output) && (heard || asked) ? standing(state, output) : undefined),
    [state, output, heard, asked],
  );
  if (isKept(output)) return [];
  const show = (act: () => Promise<ReportAnswer>) => async () => {
    reveal?.();
    return said(await act());
  };
  const point = (ids: readonly string[]) => (active: boolean) =>
    report.highlight(active ? ids : null);
  const rowId = (part: string) => JSON.stringify([documentId, changeId, part]);
  const rows: ResultRowProps<R>[] = [];
  const lost = !now && failure ? word("unavailable") : undefined;
  if (kind === "edited") {
    const { line: [line] = [], ...part } =
      state && now ? editsPart<R>([{ report, state, now }], readOnly, () => reveal?.()) : {};
    rows.push({
      id: rowId("edited"),
      icon: "edit",
      title: word("edited", { title }),
      ...(lost ? { line: lost } : { ...part, ...(line && { line }) }),
    });
    const { comments = [] } = now ?? {};
    const [first] = comments;
    if (first !== undefined)
      rows.push({
        id: rowId("comments"),
        icon: "comment",
        title: word("detached", { n: comments.length }),
        actions: [
          {
            id: "show",
            label: word("show"),
            // The list also shows a comment that has no place in the text.
            run: show(() => {
              report.openLayer({ kind: "comments" });
              return report.open(first);
            }),
          },
        ],
      });
  }
  const count = kind === "edited" ? output.suggested.length : undefined;
  if (count === 0) return rows;
  const { open = [], suggested = false } = now ?? {};
  const n = now ? open.length : count;
  rows.push({
    id: rowId("suggested"),
    icon: "edit",
    title:
      now && suggested && !open.length
        ? word("decided")
        : n
          ? msg(reportCopy, "suggestionCount", { n })
          : word("suggestions"),
    ...((lost ?? (now && !suggested)) && { line: lost ?? word("gone") }),
    actions: open.length
      ? [{ id: "show", label: word("show"), run: show(() => report.open(changeId)) }]
      : [],
    ...(open.length > 0 && { onPoint: point(open) }),
  });
  return rows;
}

export interface StartedTaskOptions {
  /** The conversation of the task, read live. Without it the row says only what came of the report. */
  thread?: ThreadSummary | undefined;
  /** What the task is called now. Without it, what it was called when it started. */
  title?: string | undefined;
  /** The reports that it may change. Each is loaded once the task has ended. */
  reports?: readonly OpenReport[];
  /** Opens the task. Leave it out where there is nothing to open. */
  open?: (() => void) | undefined;
  /** Tells the conversation to stop or to go on. Without it the row offers neither. */
  dispatch?: ChatTransport["dispatch"] | undefined;
  /** Offers nothing that changes the task or a report. */
  readOnly?: boolean;
  /** Brings a report on screen, before the row shows something in it. */
  reveal?: ((this: void, documentId: string) => void) | undefined;
  /** What came of it besides its edits, such as "sent to Mira". It stands last, once the task has ended. */
  outcome?: Label | undefined;
}

/** The same list for as long as its members are the same. */
function useSame<T>(list: readonly T[]): readonly T[] {
  const kept = useRef(list);
  const { current } = kept;
  if (list.length !== current.length || list.some((item, i) => item !== current[i]))
    kept.current = list;
  return kept.current;
}
/** What several open reports say now. */
function useReports(reports: readonly OpenReport[]): readonly ReportNow[] {
  const kept = useRef<readonly ReportNow[]>([]);
  const subscribe = useCallback(
    (cb: () => void) => {
      const cancels = reports.map((report) => report.subscribe(cb));
      return () => {
        for (const cancel of cancels) cancel();
      };
    },
    [reports],
  );
  function read() {
    const { current } = kept;
    if (reports.length !== current.length || reports.some((r, i) => r.get() !== current[i]))
      kept.current = reports.map((report) => report.get());
    return kept.current;
  }
  return useSyncExternalStore(subscribe, read, read);
}
const NO_REPORTS: readonly OpenReport[] = [];

/** The row of a task in the conversation that started it. It says what the task does now, with Open, Stop and
 * Continue as they fit. Once it has finished it says how many places it changed and how many suggestions it left, with
 * Show for both and Undo for all of its edits together. Its title opens the task. */
export function useStartedTask<R extends UiRegistry>(
  started: TaskStarted,
  {
    thread,
    title = started.title,
    reports = NO_REPORTS,
    open,
    dispatch,
    readOnly = false,
    reveal,
    outcome,
  }: StartedTaskOptions,
): ResultRowProps<R> {
  const { taskId, sessionKey } = started;
  const { text } = useLabel();
  const state = thread && threadState(thread);
  // An answer that nobody has read is a finished one.
  const ended = state === undefined || state === "new_answer";
  const opened = useSame(reports);
  const now = useReports(opened);
  useEffect(() => {
    if (ended) for (const report of opened) if (!report.get().state) void report.load();
  }, [ended, opened]);
  const edited = useMemo(
    () =>
      opened.flatMap((report, i) => {
        const current = now[i]?.state;
        const found = current && standingOfTask(current, sessionKey);
        return current &&
          found &&
          (found.applied.length || found.undone.length || found.open.length)
          ? [{ report, state: current, now: found, open: found.open }]
          : [];
      }),
    [opened, now, sessionKey],
  );
  const row = {
    id: JSON.stringify([taskId, "started"]),
    icon: state === "needs_input" ? ("comment" as const) : ("edit" as const),
    title: { data: title },
    ...(open && { onOpen: open }),
  };
  const came = outcome ? [outcome] : [];
  if (ended && edited.length) {
    const { line, ...part } = editsPart<R>(edited, readOnly, reveal);
    return { ...row, ...part, line: joined([...line, ...came], text) };
  }
  if (!thread) return row;
  if (ended) {
    const { steps } = thread;
    const line = steps
      ? msg(chatCopy, "stepsDone", { n: steps.done, total: steps.total })
      : msg(chatCopy, "completed");
    return { ...row, line: came.length ? joined([line, ...came], text) : line };
  }
  const commands = dispatch && !readOnly ? taskCommands(thread, dispatch, text) : [];
  return {
    ...row,
    calls: state === "needs_input",
    line: joined(threadLine(thread), text),
    actions: [...(open ? [{ id: "open", label: word("open"), run: open }] : []), ...commands],
  };
}
