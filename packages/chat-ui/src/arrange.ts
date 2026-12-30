// Which rows a conversation shows, and what each step stands beside.

import {
  type ChainStep,
  type ChatRow,
  type ChatState,
  describeTool,
  type ToolFormat,
} from "@keel-kit/chat-state";

type Chain = Extract<ChatRow, { kind: "chain" }>;
type Request = Extract<ChatRow, { kind: "request" }>;
/** A row of the conversation. While the assistant works, one line says what happens now: `working`, or the open group
 * of steps in its place. */
export type ShownRow = Exclude<ChatRow, Chain> | (Chain & { working?: true }) | { kind: "working" };

/** Whether a row waits for the person. A product row does while it stands in for an open request. */
export function asks(transcript: ChatState["transcript"], row: ChatRow): boolean {
  if (row.kind === "request") return row.state === "open";
  if (row.kind !== "product" || row.standsInFor === undefined) return false;
  return transcript.requests.get(row.standsInFor)?.state === "open";
}
/** Whether a message was written while an answer runs and the assistant has not read it yet. */
export function waits(
  { openTurn, items, byClientId }: ChatState["transcript"],
  row: ChatRow,
): boolean {
  if (row.kind !== "prompt") return false;
  const logged = byClientId.has(row.key) || items.has(row.key);
  return row.delivery === "queued" || (openTurn !== undefined && !logged);
}
function wentWell({ item, outcome, running, waiting, children }: ChainStep): boolean {
  const ended = !running && !waiting && !outcome;
  return (
    ended && item.status !== "failed" && item.status !== "cancelled" && children.every(wentWell)
  );
}
/** The steps that did more than think, read or look something up. */
export function acted(steps: readonly ChainStep[]): ChainStep[] {
  return steps.filter(
    ({ item: { tool } }) => tool && tool.family !== "read" && tool.family !== "search",
  );
}
/** Whether the results that follow a chain already say what it did: one for each step that did more than read. */
function told(rows: readonly ChatRow[], at: number, chain: Chain, formats?: readonly ToolFormat[]) {
  if (!chain.steps.every(wentWell)) return false;
  const did = acted(chain.steps);
  if (!did.length) return false;
  if (!did.every(({ item: { tool } }) => tool && describeTool(tool, formats).described))
    return false;
  let results = 0;
  for (const row of rows.slice(at + 1)) {
    if (row.kind === "product" && row.standsInFor === undefined) results++;
    // What the person allowed keeps its line, so a question between them ends the search.
    else if (row.kind !== "text") break;
  }
  return results >= did.length;
}
/**
 * The rows that are worth a line. A question that is over is told by the step it was about, a step that is being asked
 * about by its question, and a step whose result has a row by that row. An answer that has ended needs no word for it.
 * A message that waits stands below what happens now.
 */
export function arrange(state: ChatState, formats?: readonly ToolFormat[]): readonly ShownRow[] {
  const { rows, transcript } = state;
  const waiting = rows.filter((row) => waits(transcript, row));
  if (!waiting.length) return arrangeRead(state, formats);
  const read = rows.filter((row) => !waiting.includes(row));
  return [...arrangeRead({ ...state, rows: read }, formats), ...waiting];
}
function arrangeRead(
  { rows, transcript, busy, connection }: ChatState,
  formats?: readonly ToolFormat[],
): readonly ShownRow[] {
  const items = transcript.items;
  const byStep = ({ request, state, decision }: Request) => {
    const item = request.kind === "permission" && request.tool && items.get(request.itemId ?? "");
    // A step within a step is folded away, so only what went as asked is left to it.
    return !!item && state !== "open" && (!item.parentId || decision?.kind === "allow");
  };
  const asked = new Set<string>();
  for (const row of rows) {
    const request =
      row.kind === "request" && !byStep(row)
        ? row.request
        : row.kind === "product" && asks(transcript, row)
          ? transcript.requests.get(row.standsInFor ?? "")?.request
          : undefined;
    if (request?.itemId !== undefined) asked.add(request.itemId);
  }
  const shown: ShownRow[] = [];
  /** The group the next step joins. */
  let steps: ChainStep[] | undefined;
  for (const [i, row] of rows.entries()) {
    if (row.kind === "turn" && row.outcome === "completed") continue;
    if (row.kind === "request" && byStep(row)) continue;
    if (row.kind !== "chain") {
      steps = undefined;
      shown.push(row);
      continue;
    }
    if (told(rows, i, row, formats)) continue;
    for (const step of row.steps) {
      if (asked.has(step.item.itemId) && !step.children.length) continue;
      // What went wrong or was refused stands on its own, so that a folded group never hides it.
      const alone = !step.running && !wentWell(step);
      if (steps && !alone) steps.push(step);
      else {
        const own = [step];
        steps = alone ? undefined : own;
        shown.push({ ...row, key: step.item.itemId, steps: own });
      }
    }
  }
  const chains = shown.map(
    (row): ShownRow =>
      row.kind === "chain"
        ? {
            ...row,
            running: row.steps.some((step) => step.running),
            waiting: row.steps.some((step) => step.waiting),
          }
        : row,
  );
  const last = chains.at(-1);
  // What it says and what it asks speak for themselves.
  if (!busy || connection !== "live" || last?.kind === "text") return chains;
  if (rows.some((row) => asks(transcript, row))) return chains;
  if (last?.kind !== "chain" || !steps) return [...chains, { kind: "working" }];
  return last.waiting ? chains : [...chains.slice(0, -1), { ...last, working: true }];
}
