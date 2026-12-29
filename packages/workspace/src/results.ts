// What became of a result in the chat, and what a person can do about it. It needs an open report and the rows of
// the chat, and no workspace around them.
import type { ResultRowProps } from "@keel-kit/chat-ui";
import { msg } from "@keel-kit/copy";
import type { DocumentOutput } from "@keel-kit/documents";
import { type OpenReport, type ReportAnswer, redoBlocked, useReport } from "@keel-kit/report-ui";
import { reportCopy } from "@keel-kit/report-ui/commands";
import { type UiRegistry, uiWord } from "@keel-kit/ui-contracts";
import { useEffect, useMemo, useState } from "react";
import { word } from "./copy.ts";
import { standing } from "./standing.ts";

export { workspaceCopy } from "./copy.ts";

/** A refusal is the sentence that the row shows. */
const said = (answer: ReportAnswer) => (answer.ok ? undefined : answer.reason);

export interface ResultsOptions {
  /** The report that `output` names. */
  report: OpenReport;
  /** Offers nothing that changes the report. */
  readOnly?: boolean;
  /** Brings the report on screen, before a row shows something in it. */
  reveal?(this: void): void;
}

/** What an edit or its suggestions say in the chat, and what can be done about them now. Spread one on `ResultRow`,
 * or put its functions elsewhere. A saved version has none. */
export function useResults<R extends UiRegistry>(
  output: DocumentOutput,
  { report, readOnly = false, reveal }: ResultsOptions,
): readonly ResultRowProps<R>[] {
  const { documentId, title, kind, changeId } = output;
  const { state, failure } = useReport(report);
  // The result can be here before the report has heard of it. It then asks, and claims nothing meanwhile.
  const heard = !changeId || state?.changes.some((change) => change.id === changeId);
  const [asked, ask] = useState(false);
  useEffect(() => {
    if (state && !heard && !asked) void report.load().then(() => ask(true));
  }, [state, heard, asked, report]);
  const now = useMemo(
    () => (state && (heard || asked) ? standing(state, output) : undefined),
    [state, output, heard, asked],
  );
  if (kind === "saved") return [];
  const show = (act: () => Promise<ReportAnswer>) => async () => {
    reveal?.();
    return said(await act());
  };
  const point = (ids: readonly string[]) => (active: boolean) =>
    report.highlight(active ? ids : null);
  const turn = (id: "undo" | "redo", ids: readonly string[]) => ({
    id,
    icon: id,
    label: uiWord(id),
    run: async () => said(await report[id](ids)),
  });
  const rowId = (part: string) => JSON.stringify([documentId, changeId, part]);
  const rows: ResultRowProps<R>[] = [];
  const lost = !now && failure ? word("unavailable") : undefined;
  if (kind === "edited") {
    const { applied = [], places = 0, undone = [], comments = [] } = now ?? {};
    const stuck = state && undone.length ? redoBlocked(state, undone) : undefined;
    const line =
      lost ??
      (undone.length
        ? (stuck ?? msg(reportCopy, "undone"))
        : places
          ? word("places", { n: places })
          : word("gone"));
    rows.push({
      id: rowId("edited"),
      icon: "edit",
      title: word("edited", { title }),
      ...((now || lost) && { line }),
      actions: [
        ...(places
          ? [{ id: "show", label: word("show"), run: show(() => report.show(applied)) }]
          : []),
        ...(places && !readOnly ? [turn("undo", applied)] : []),
        ...(undone.length && !stuck && !readOnly ? [turn("redo", undone)] : []),
      ],
      ...(places > 0 && { onPoint: point(applied) }),
    });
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
