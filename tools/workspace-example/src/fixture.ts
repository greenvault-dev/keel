import type { AgentEventBody } from "@keel-kit/agent-contract";
import { systemClock } from "@keel-kit/base";
import {
  applyDocument,
  createDocument,
  type DocumentCommand,
  type DocumentState,
  makeWorkbook,
  type Origin,
  operationFor,
  proposeEdit,
  type Report,
  type Task,
  type TextBlock,
} from "@keel-kit/documents";
import { asChanges } from "./answers.ts";
import { changeSet } from "./assistant.ts";
import {
  capacity,
  counts,
  formatter,
  inLine,
  original,
  sheetOf,
  statements,
  work,
} from "./figures.ts";
import { voices } from "./sentences.ts";

export const authorNoteId = "author-note";
export const author = "Author";
/** What the shift produced, as the request in the chat of the capacity note says. */
const counted = 395;

function paragraph(id: string, text: string): TextBlock {
  return { id, kind: "paragraph", text, marks: [] };
}
function table(rows: [string, string][]): Report["blocks"][number] {
  return {
    id: "totals",
    kind: "table",
    rows: rows.map(([name, value]) => ({
      id: name,
      cells: [
        { id: name + "-label", text: name, marks: [] },
        { id: name + "-value", text: value, marks: [] },
      ],
    })),
  };
}
const facts = statements(original);
const audit: Task = {
  id: "audit",
  title: "Output audit",
  sessionKey: "output",
  documentIds: ["shift"],
};
const check: Task = {
  id: "capacity",
  title: "Capacity check",
  sessionKey: "capacity",
  documentIds: ["plan"],
};
const reports: Report[] = [
  {
    blocks: [
      { id: "headline", kind: "heading", text: "Shift totals", marks: [] },
      paragraph("ranking", facts.ranking),
      table([
        ["Team", "Units"],
        ["Red", formatter.count(counts.Red)],
        ["Blue", formatter.count(counts.Blue)],
        ["Gold", formatter.count(counts.Gold)],
        ["Total", formatter.count(original.total)],
      ]),
      paragraph("recommendation", facts.recommendation),
    ],
  },
  {
    blocks: [
      { id: "headline", kind: "heading", text: "Capacity note", marks: [] },
      paragraph("usage", facts.usage),
      table([
        ["Measure", "Units"],
        ["Produced", formatter.count(original.total)],
        ["Planned", formatter.count(capacity)],
      ]),
      paragraph("method", "Divide produced units by planned units to get the utilization rate."),
      paragraph("recommendation", facts.recommendation),
    ],
  },
];
export interface Seed {
  task: Task;
  state: DocumentState;
  events: AgentEventBody[];
}
function exchange(task: Task, name: string, request: string, text: string) {
  const { sessionKey } = task;
  const turnId = sessionKey + "-" + name;
  const itemId = turnId + "-prompt";
  const answer = turnId + "-answer";
  const origin: Origin = { sessionKey, turnId, itemId };
  const events: AgentEventBody[] = [
    {
      type: "item_open",
      kind: "prompt",
      clientId: itemId,
      itemId,
      content: [{ type: "text", text: request }],
    },
    { type: "turn_started", turnId, clientIds: [itemId] },
    { type: "item_open", kind: "text", turnId, itemId: answer },
    { type: "item_final", itemId: answer, text },
    { type: "turn_ended", turnId, outcome: "completed" },
  ];
  return { origin, events };
}

function step(state: DocumentState, command: DocumentCommand): DocumentState {
  const result = applyDocument(state, operationFor(state, "initial-" + command.kind, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
/** The report as the assistant wrote it, saved as the first revision. The figures of these rows were given in the
 * request, and everything else follows from them. */
function drafted(
  id: string,
  title: string,
  report: Report,
  origin: Origin,
  rows: string[],
): DocumentState {
  const at = systemClock.now();
  const blank = { blocks: [paragraph("opening", "")] };
  const empty = createDocument({ id, title, author, at, report: blank, revisionId: id + "-blank" });
  const given = rows.flatMap((name) => [name + "-label", name + "-value"]);
  const words = voices.en.t("draft");
  const change = {
    ...proposeEdit(empty, id + "-draft", words, report, ["totals", ...given]),
    origin,
  };
  const written = step(empty, { kind: "apply", change });
  return step(written, { kind: "save", revisionId: id + "-original", at });
}
function workbookSeed(): Seed {
  const title = "Shift workbook";
  const id = "workbook";
  const task = { id, title, sessionKey: id, documentIds: [id] };
  const initial = exchange(
    task,
    "original",
    "Make a workbook with planned and actual units, the extra units, and the rate over plan. Keep a note below the figures.",
    "Select a formula to see its inputs. Try “Explain E5”, “Gold made 145” or “Suggest C2:C4 to 125, 150, 145”.",
  );
  const rows = [
    ["Team", "Plan", "Units", "Extra", "Rate"],
    ["Red", "115", String(counts.Red)],
    ["Blue", "142", String(counts.Blue)],
    ["Gold", "170", String(counts.Gold)],
    ["Total", "=SUM(B2:B4)", "=SUM(C2:C4)"],
  ];
  const formats: Record<string, "percent"> = {};
  rows.slice(1).forEach((row, i) => {
    const n = i + 2;
    row.push(`=C${n}-B${n}`, `=D${n}/B${n}`);
    formats["E" + n] = "percent";
  });
  const report = makeWorkbook(
    rows,
    { formats, chart: { title: "Units by team", labels: "A2:A4", values: "C2:C4" } },
    "Keep the original tally for comparison.",
  );
  const state = createDocument({
    id,
    title,
    author,
    report,
    origin: initial.origin,
    revisionId: id + "-original",
    at: systemClock.now(),
  });
  return { task, state, events: initial.events };
}

export function fixtures(): Seed[] {
  const reportsOnly = [audit, check].map((task, i) => {
    const output = task === audit;
    const report = reports[i];
    const id = task.documentIds[0];
    if (!report || !id) throw new Error("Missing example report");
    const initial = output
      ? exchange(
          task,
          "original",
          `Write the shift report. Red made ${counts.Red} units, Blue ${counts.Blue}, Gold ${counts.Gold}. Show the total, leader and reserve against a plan of ${capacity}.`,
          `The teams made ${original.total} units. ${facts.ranking}`,
        )
      : exchange(
          task,
          "original",
          `Explain the capacity calculation for ${original.total} units against a plan of ${capacity}.`,
          facts.usage,
        );
    const [title, rows] = output
      ? ["Shift totals report", Object.keys(counts)]
      : ["Capacity note", ["Produced", "Planned"]];
    let state = drafted(id, title, report, initial.origin, rows);
    const events = initial.events;
    if (output) {
      state = step(state, {
        kind: "approve",
        revisionId: state.head,
        copyId: "shift-approved",
        at: systemClock.now(),
      });
      state = step(state, {
        kind: "edit",
        report: {
          blocks: [
            ...report.blocks,
            paragraph(authorNoteId, "Author note: keep the original tally for comparison."),
          ],
        },
      });
      state = step(state, {
        kind: "comment",
        comment: {
          id: "tally",
          text: "Verify the leader against the final tally.",
          range: { id: "ranking", from: 0, to: "Gold".length },
        },
      });
    } else {
      // The same work the assistant does for this request.
      const sheet = sheetOf(state.draft);
      const named = new Map([["Produced", counted]]);
      const now = sheet && work(sheet, named);
      if (!now || "bad" in now) throw new Error("Missing example figures");
      const { t } = voices.en;
      const total = formatter.count(counted);
      const corrections = inLine(state.draft, sheet, named, now);
      const what = voices.en.list([
        t("set", { name: "Produced", value: total }),
        t("sentences", { n: corrections.length - 1 }),
      ]);
      const update = exchange(
        task,
        "correction",
        `The shift produced ${total} units, not ${original.total}. Suggest the changes, don’t edit.`,
        t("suggested", { what }),
      );
      events.push(...update.events);
      const change = changeSet(state, "adjustment", asChanges(corrections, voices.en, state.draft));
      if (!change) throw new Error("Missing example correction");
      state = step(state, { kind: "propose", change: { ...change, origin: update.origin } });
    }
    return { task, state, events };
  });
  return [...reportsOnly, workbookSeed()];
}

export function newTask(
  title: string,
  id: string,
  report: Report = { blocks: [paragraph("opening", "")] },
): Seed {
  const task = { id, title, sessionKey: id, documentIds: [id] };
  const state = createDocument({
    id,
    title,
    author,
    report,
    revisionId: id + "-initial",
    at: systemClock.now(),
  });
  return { task, state, events: [] };
}
