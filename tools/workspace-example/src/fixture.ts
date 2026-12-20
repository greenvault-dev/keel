import type { AgentEventBody } from "@keel-kit/agent-contract";
import { systemClock } from "@keel-kit/base";
import { createFormatter } from "@keel-kit/copy";
import {
  applyDocument,
  type ChangeSet,
  contentAt,
  createDocument,
  type DocumentCommand,
  type DocumentState,
  type Origin,
  operationFor,
  type Replacement,
  type Report,
  type Task,
  type TextBlock,
} from "@keel-kit/documents";

const formatter = createFormatter("en", systemClock);
export const author = "Author";
const capacity = 500;
const counts = { Red: 120, Blue: 150, Gold: 170 };
const corrected = { ...counts, Gold: 125 };

function facts(data: typeof counts) {
  const total = Object.values(data).reduce((a, b) => a + b, 0);
  const leader = Object.entries(data).find(
    ([, count]) => count === Math.max(...Object.values(data)),
  )?.[0];
  return {
    total,
    ranking: `${leader} led the shift with ${Math.max(...Object.values(data))} units.`,
    usage: `The shift used ${(total / capacity) * 100}% of planned capacity.`,
    recommendation: `Keep ${capacity - total} units of capacity in reserve.`,
  };
}
const original = facts(counts);
const adjusted = facts(corrected);
const correction = `The final Gold tally was ${corrected.Gold}, not ${counts.Gold}. Recalculate output, check the lead and propose any follow-up.`;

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
      paragraph("ranking", original.ranking),
      table([
        ["Team", "Units"],
        ["Red", formatter.count(counts.Red)],
        ["Blue", formatter.count(counts.Blue)],
        ["Gold", formatter.count(counts.Gold)],
        ["Total", formatter.count(original.total)],
      ]),
      paragraph("recommendation", original.recommendation),
    ],
  },
  {
    blocks: [
      { id: "headline", kind: "heading", text: "Capacity note", marks: [] },
      paragraph("usage", original.usage),
      table([
        ["Measure", "Units"],
        ["Produced", formatter.count(original.total)],
        ["Planned", formatter.count(capacity)],
      ]),
      paragraph("method", "Divide produced units by planned units to get the utilization rate."),
      paragraph("recommendation", original.recommendation),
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

export function suggestion(state: DocumentState, id: string): ChangeSet {
  const { draft } = state;
  const groups: ChangeSet["groups"] = [];
  const figures: Replacement[] = [];
  function replace(key: string, after: string): Replacement | undefined {
    const before = contentAt(draft, key)?.text;
    return before === undefined || before === after
      ? undefined
      : { range: { id: key, from: 0, to: before.length }, before, after };
  }
  if (state.id === "shift" || state.id === "plan") {
    const output = state.id === "shift";
    const gold = output ? replace("Gold-value", formatter.count(corrected.Gold)) : undefined;
    if (gold) figures.push(gold);
    const sum = replace(output ? "Total-value" : "Produced-value", formatter.count(adjusted.total));
    if (sum) figures.push(sum);
    const figuresId = id + "-figures";
    if (figures.length)
      groups.push({
        id: figuresId,
        title: "Update the tally and total",
        edits: figures,
        status: "pending",
      });
    const lead = output ? replace("ranking", adjusted.ranking) : replace("usage", adjusted.usage);
    if (lead)
      groups.push({
        id: id + "-claim",
        title: output ? "Update the leader" : "Update utilization",
        edits: [lead],
        status: "pending",
        ...(figures.length ? { dependsOn: [figuresId] } : {}),
      });
    const next = replace("recommendation", adjusted.recommendation);
    if (next)
      groups.push({
        id: id + "-reserve",
        title: "Adjust the reserve",
        edits: [next],
        status: "pending",
        ...(figures.length ? { dependsOn: [figuresId] } : {}),
      });
    const title = replace("headline", output ? "Team output by shift" : "Capacity utilization");
    if (title)
      groups.push({
        id: id + "-title",
        title: "Clarify the heading",
        edits: [title],
        status: "pending",
      });
  }
  if (!groups.length) {
    const block = draft.blocks.find((b) => b.kind === "paragraph");
    if (block && block.kind !== "table") {
      const suffix = " Confirm the source before sharing.";
      groups.push({
        id: id + "-note",
        title: "Add a source reminder",
        edits: [
          {
            range: { id: block.id, from: block.text.length, to: block.text.length },
            before: "",
            after: block.text ? suffix : suffix.trimStart(),
          },
        ],
        status: "pending",
      });
    } else {
      groups.push({
        id: id + "-note",
        title: "Add a source reminder",
        edits: [],
        structure: {
          before: draft,
          after: {
            blocks: [
              ...draft.blocks,
              paragraph(id + "-paragraph", "Confirm the source before sharing."),
            ],
          },
        },
        status: "pending",
      });
    }
  }
  return { id, documentId: state.id, base: state.head, generation: state.generation, groups };
}

function step(state: DocumentState, command: DocumentCommand): DocumentState {
  const result = applyDocument(state, operationFor(state, "initial-" + command.kind, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
export function fixtures(): Seed[] {
  return [audit, check].map((task, i) => {
    const output = task === audit;
    const report = reports[i];
    const id = task.documentIds[0];
    if (!report || !id) throw new Error("Missing example report");
    const initial = output
      ? exchange(
          task,
          "original",
          `Write the shift report. Red made ${counts.Red} units, Blue ${counts.Blue}, Gold ${counts.Gold}. Show the total, leader and reserve against a plan of ${capacity}.`,
          `The teams made ${original.total} units. ${original.ranking}`,
        )
      : exchange(
          task,
          "original",
          `Explain the capacity calculation for ${original.total} units against a plan of ${capacity}.`,
          original.usage,
        );
    let state = createDocument({
      id,
      title: output ? "Shift totals report" : "Capacity note",
      report,
      revisionId: id + "-original",
      origin: initial.origin,
      author,
    });
    const events = initial.events;
    if (output) {
      state = step(state, { kind: "approve", revisionId: state.head, copyId: "shift-approved" });
      state = step(state, {
        kind: "edit",
        report: {
          blocks: [
            ...report.blocks,
            paragraph("author-note", "Author note — keep the original tally for comparison."),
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
      const update = exchange(
        task,
        "correction",
        correction,
        `The corrected total is ${adjusted.total}. ${adjusted.ranking} The draft is unchanged until you choose which edits to apply.`,
      );
      events.push(...update.events);
      state = step(state, {
        kind: "propose",
        change: { ...suggestion(state, "adjustment"), origin: update.origin },
      });
    }
    events.push(
      ...exchange(
        task,
        "follow-up",
        "What units are these figures in?",
        "The figures count completed units for a single shift.",
      ).events,
    );
    return { task, state, events };
  });
}

export function newTask(title: string, id: string): Seed {
  const task = { id, title, sessionKey: id, documentIds: [id] };
  const state = createDocument({
    id,
    title,
    author,
    report: { blocks: [paragraph("opening", "")] },
    revisionId: id + "-initial",
  });
  return { task, state, events: [] };
}
