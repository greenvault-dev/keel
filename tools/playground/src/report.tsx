// oxlint-disable-next-line import/no-unassigned-import -- optional editor styles
import "@keel-kit/report-ui/editor.css";
import { systemIds } from "@keel-kit/base";
import {
  applyDocument,
  contentAt,
  createDocument,
  type DocumentState,
  operationFor,
  proposeEdit,
  type Report,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import {
  createReportUi,
  type OpenReport,
  type ReportAnswer,
  type ReportHost,
  useReport,
} from "@keel-kit/report-ui";
import { ReportEditor } from "@keel-kit/report-ui/editor";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { useState } from "react";
import { createGuideChat } from "./chat.tsx";
import { Action, label, ui } from "./ui.tsx";

export const { openReport, ReportText, ChangeList } = createReportUi(ui, {
  ids: systemIds,
  Editor: ReportEditor,
  Preview: ReportPreview,
});

const { ResultRow } = createGuideChat([]);

const text = (id: string, value: string) => ({ id, text: value, marks: [] });
export function notes(length: string, wind: string): Report {
  const row = (id: string, name: string, value: string) => ({
    id,
    cells: [text(id + "-name", name), text(id + "-value", value)],
  });
  return {
    blocks: [
      { kind: "heading", ...text("title", "East lagoon") },
      { kind: "paragraph", ...text("lead", `A sheltered landing with ${wind} from the south.`) },
      {
        kind: "table",
        id: "legs",
        rows: [row("head", "Leg", "km"), row("out", "Out", "2.7"), row("back", "Back", length)],
      },
    ],
  };
}
function start(): DocumentState {
  const state = createDocument({
    id: "trip",
    title: "Trip notes",
    author: "You",
    revisionId: "first",
    report: notes("2.7", "light wind"),
  });
  const change = proposeEdit(state, "wind", "Name the wind", notes("2.7", "a steady breeze"));
  const result = applyDocument(state, operationFor(state, "seed", { kind: "propose", change }));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
/** The draft with the other length of the way back. */
function corrected(draft: Report): Report {
  const after = structuredClone(draft);
  const cell = contentAt(after, "back-value");
  if (cell) cell.text = cell.text === "3.1" ? "2.7" : "3.1";
  return after;
}

/** A refusal is the sentence that the row shows. */
async function said(answer: Promise<ReportAnswer>) {
  const result = await answer;
  return result.ok ? undefined : result.reason;
}

/** What an app does with an answer of its assistant: apply the edit, then offer what the report can do about it. */
function Edits({ host, report }: { host: ReportHost; report: OpenReport }) {
  const { changes } = useReport(report);
  async function edit() {
    const read = await host.documents.load("trip");
    if (!read.ok) return;
    const state = read.value;
    const change = proposeEdit(
      state,
      systemIds.next(),
      "Correct the way back",
      corrected(state.draft),
    );
    await host.documents.apply(operationFor(state, systemIds.next(), { kind: "apply", change }));
    await report.load();
  }
  const last = changes.find((change) => ["accepted", "edited"].includes(change.status));
  return (
    <ui.Stack gap={2}>
      <Action primary onPress={() => void edit()}>
        Let the assistant edit
      </Action>
      {last && (
        <ResultRow
          id={last.id}
          icon="edit"
          title={last.title}
          onPoint={(on) => report.highlight(on ? last.id : null)}
          actions={[
            { id: "show", label: label("Show"), run: () => said(report.show(last.id)) },
            { id: "undo", label: label("Undo"), run: () => said(report.undo(last.id)) },
          ]}
        />
      )}
    </ui.Stack>
  );
}

export function ReportDemo() {
  const [host] = useState(
    (): ReportHost => ({
      documents: memoryDocumentStore(start()),
      resume: memoryResumeStore(),
    }),
  );
  const report = openReport(host, "trip");
  return (
    <div className="report-demo">
      <ReportText report={report} />
      <ui.Stack gap={4}>
        <Edits host={host} report={report} />
        <ChangeList report={report} />
      </ui.Stack>
    </div>
  );
}
