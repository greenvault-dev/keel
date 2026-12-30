import { jsonEqual } from "@keel-kit/base";
import {
  type ChangeGroup,
  type CommentMapping,
  changeGroups,
  compareReports,
  contentAt,
  type DocumentCommand,
  type DocumentState,
  editingSuggestion,
  findGroup,
  leaves,
  mapComment,
  mapRange,
  type Report,
  type ReportView,
  reconcile,
  type TextRange,
  typingRange,
} from "@keel-kit/documents";
import { resolveView } from "./projection.ts";
import { caretOf } from "./resume.ts";

/** What the author types into: the draft, or a suggestion for it. */
type Typing = Extract<DocumentCommand, { kind: "edit" | "suggest" }>["kind"];
/** The open text at one moment, with what typing can take a place from. */
export interface Side {
  report: Report;
  comments: CommentMapping[];
  changes: ChangeGroup[];
}
export interface Typed {
  kind: Typing;
  /** The suggestion it was typed into. */
  suggestion?: { id: string; title: string };
  before: Side;
  after: Side;
  /** What was typed, for the next key to continue it there. Formatting has no such place. */
  written: TextRange | undefined;
  /** Where the caret stood before it. Nowhere for what was not written at the caret. */
  caret: TextRange | undefined;
  at: number;
}
/** Text that the author wrote, as it is told to the history. */
export interface Run extends Omit<Typed, "caret" | "written" | "at"> {
  /** What was selected when it was written. */
  over: TextRange | undefined;
  /** A step of its own, which the typing before and after it does not join. */
  apart?: true;
}
/** An answer describes just the places and values that were in front of the author. */
export type Confirmation = Extract<DocumentCommand, { kind: "confirm" }> & { readings: string[] };
export type Step = Typed | Decided | Confirmation;
export interface Decided {
  kind: "change";
  ids: readonly string[];
  rejected?: true;
  /** It ended the suggestion that the author was writing. */
  own?: true;
  /** The text that Undo took it from, whose comments get their places back. The change itself knows them only as
   * long as it is there. */
  before?: Pick<DocumentState, "draft" | "comments">;
}

/** A pause this long starts a new run of typing. */
const PAUSE_MS = 1000;
const LIMIT = 200;

export function sideOf(state: DocumentState, kind: Typing): Side {
  const view: ReportView = { pane: "report", mode: kind === "edit" ? "editing" : "reviewing" };
  const shown = resolveView(state, view);
  return {
    report: shown?.report ?? state.draft,
    comments: shown?.projection?.comments ?? state.comments,
    changes: changeGroups(state),
  };
}

/** The place where a text came to differ, as a caret behind what is there now. */
export function changedPlace(before: Report, after: Report): TextRange | undefined {
  const last = compareReports(before, after).findLast((e) => contentAt(after, e.range.id));
  if (last) {
    const { id, from } = last.range;
    return { id, from: from + last.after.length, to: from + last.after.length };
  }
  // Blocks went away. The caret goes to the end of the one before them.
  const left = leaves(after);
  const old = leaves(before);
  const gone = old.findIndex((leaf) => !left.some(({ id }) => id === leaf.id));
  if (gone < 0) return undefined;
  const near = old.slice(0, gone).findLast((leaf) => left.some(({ id }) => id === leaf.id));
  const at = near ? contentAt(after, near.id) : left[0];
  return at && { id: at.id, from: near ? at.text.length : 0, to: near ? at.text.length : 0 };
}

/** Where one key changed the text. A letter typed beside the same letter could stand on either side of it, so
 * the place counts from the first one that is possible. Undefined for several places and for formatting. */
function keyAt(before: Report, after: Report, over: TextRange | undefined) {
  const [only, another] = compareReports(before, after);
  if (!only || another || only.before === only.after) return undefined;
  const { id, from, to } = only.range;
  // A letter that the selected words had as well would look like one of them that stayed.
  if (over && over.from < over.to && over.id === id && over.from <= from && to <= over.to)
    return {
      id,
      first: over.from,
      from: over.from,
      removed: over.to - over.from,
      added: over.to - over.from + only.after.length - (to - from),
    };
  const first = typingRange(before, after)?.prefix ?? from;
  return { id, first, from, removed: to - from, added: only.after.length };
}

/** Continue a run with the next key, or undefined when that starts a new one. */
function joined(last: Step | undefined, next: Typed, edit: ReturnType<typeof keyAt>) {
  if (!last || last.kind !== next.kind || !last.written) return undefined;
  if (!edit || next.at - last.at >= PAUSE_MS) return undefined;
  const { written } = last;
  const from = Math.max(edit.first, Math.min(edit.from, written.to));
  const to = from + edit.removed;
  if (edit.id !== written.id || to < written.from || from > written.to) return undefined;
  if (!jsonEqual(last.after.report, next.before.report)) return undefined;
  return {
    ...next,
    before: last.before,
    caret: last.caret,
    written: {
      id: edit.id,
      from: Math.min(written.from, from),
      to: Math.max(written.to, to) - edit.removed + edit.added,
    },
  };
}

type Returns = { groupId: string; inverse: ChangeGroup["edits"] }[];
/** The way from one text to another, taken in the present one. Undefined when its places were changed since. */
function carried(from: Side, to: Side, now: Side): (Side & { returns: Returns }) | undefined {
  const { report, overlap } = reconcile(from.report, to.report, now.report);
  if (overlap) return undefined;
  // Every comment is named, like the editor does it, so that a write that joins two steps keeps them all.
  const comments = now.comments.map(({ id, range }): CommentMapping => {
    const moved = { id, range: range && mapComment(now.report, report, range) };
    const left = from.comments.find((c) => c.id === id);
    const was = to.comments.find((c) => c.id === id);
    // Only what this run did to a comment is taken back, never where somebody put it since.
    if (!left || !was || jsonEqual(left.range, was.range)) return moved;
    const here = left.range && mapComment(from.report, now.report, left.range);
    if (!jsonEqual(range, here)) return moved;
    const place = was.range && mapComment(to.report, report, was.range);
    return was.range && !place ? moved : { id, range: place };
  });
  const stuck = new Set(
    now.changes.flatMap((g) => (g.status === "accepted" && g.inverse === null ? [g.id] : [])),
  );
  const lost = to.changes.flatMap(({ id, inverse }) =>
    inverse?.length && stuck.has(id) ? [{ groupId: id, inverse }] : [],
  );
  const returns = movedReturns(lost, to.report, report);
  return { report, comments, changes: now.changes, returns };
}
/** What an undone or repeated run writes into the present text. Undefined when the text it was typed in was
 * changed since. */
export function retyped(
  step: Typed,
  state: DocumentState,
  redo: boolean,
): ReturnType<typeof carried> {
  const [from, to] = redo ? [step.before, step.after] : [step.after, step.before];
  const now = sideOf(state, step.kind);
  const next = carried(from, to, now);
  return next && !jsonEqual(next.report, now.report) ? next : undefined;
}
/** The draft without what someone else changed, the latest change first. Undefined when one of the places was
 * changed since. */
export function without(
  others: readonly { before: Side; after: Side }[],
  state: DocumentState,
): ReturnType<typeof carried> {
  let now = { ...sideOf(state, "edit"), returns: [] as Returns };
  for (const { before, after } of others.toReversed()) {
    const next = carried(after, before, now);
    if (!next) return undefined;
    const earlier = movedReturns(now.returns, now.report, next.report);
    const known = new Set(earlier.map(({ groupId }) => groupId));
    now = { ...next, returns: [...earlier, ...next.returns.filter((r) => !known.has(r.groupId))] };
  }
  return now;
}
/** The text after someone else's change with only some of its paragraphs and cells as they were before. Undefined
 * when one of them was not there. */
export function withEarlier(before: Side, after: Side, ids: ReadonlySet<string>): Side | undefined {
  const report = structuredClone(after.report);
  for (const leaf of leaves(report)) {
    if (!ids.has(leaf.id)) continue;
    const was = contentAt(before.report, leaf.id);
    if (!was) return undefined;
    leaf.text = was.text;
    leaf.marks = structuredClone(was.marks);
  }
  const comments = after.comments.map((c) => {
    const was = before.comments.find(({ id }) => id === c.id);
    return was?.range && ids.has(was.range.id) ? was : c;
  });
  return { report, comments, changes: after.changes };
}
/** The places of what a change put there, for the text that came of it. A change that lost one is left out. */
export function movedReturns(returns: Returns, before: Report, after: Report): Returns {
  return returns.flatMap(({ groupId, inverse }) => {
    const moved = inverse.flatMap((edit) => {
      const range = mapRange(before, after, edit.range);
      return range ? [{ ...edit, range }] : [];
    });
    return moved.length === inverse.length ? [{ groupId, inverse: moved }] : [];
  });
}

/** The decision of this window that may have led to a state. */
export interface Decision {
  command: DocumentCommand;
  /** The author typed since it was sent. */
  late: boolean;
  /** Position before any typing that arrives while an answer is being stored. */
  recorded?: (state: DocumentState) => void;
}
export interface Steps {
  last(redo: boolean): Step | undefined;
  /** Record an answer only once the store has accepted it. */
  answering(
    command: DocumentCommand,
    generation: number,
  ): ((state: DocumentState) => void) | undefined;
  /** A key was pressed in the text. */
  typed(run: Run): void;
  /** Read what was decided between two states. */
  follow(before: DocumentState, after: DocumentState, own: Decision | undefined): void;
  /** Move a run to the other side, once it was taken back or repeated between these two states. */
  turn(step: Typed, redo: boolean, before: DocumentState, after: DocumentState): void;
  drop(step: Step): void;
}

/** What happened to a report in one window, for Undo and Redo. Everything the author did or had done is a
 * step. What other people changed is none. */
export function createSteps(now: () => number = Date.now): Steps {
  let done: Step[] = [];
  let undone: Step[] = [];
  function add(step: Step) {
    done = [...done, step].slice(-LIMIT);
    undone = [];
  }
  function drop(step: Step) {
    // Without the decision about it, the typing of a suggestion has nothing left to work on.
    const at = step.kind === "change" && step.own ? done.indexOf(step) : -1;
    done = done.filter((s, i) => s !== step && !(i < at && s.kind === "suggest"));
    undone = undone.filter((s) => s !== step);
  }
  function forget(steps: Step[], ids: ReadonlySet<string>): Step[] {
    return steps.flatMap((step): Step[] => {
      if (step.kind !== "change") return [step];
      const left = step.ids.filter((id) => !ids.has(id));
      return left.length === step.ids.length ? [step] : left.length ? [{ ...step, ids: left }] : [];
    });
  }
  return {
    last: (redo) => (redo ? undone : done).at(-1),
    answering(command, generation) {
      if (
        (command.kind !== "confirm" && command.kind !== "reopen") ||
        (command.kind === "confirm" && command.by)
      )
        return undefined;
      const { groupIds } = command;
      const index = done.length;
      const previous = (command.kind === "confirm" ? undone : done).at(-1);
      return (state) => {
        // A change with no remaining range could only be answered by group.
        const readings =
          command.readings ??
          groupIds.flatMap(
            (id) =>
              findGroup(state, id)?.answers?.flatMap((a) =>
                a.generation === generation ? [a.reading] : [],
              ) ?? [],
          );
        if (!readings.length) return;
        const answer: Confirmation = { kind: "confirm", groupIds, readings };
        const late = done.length > index;
        const same = previous?.kind === "confirm" && jsonEqual(previous, answer);
        if (same) drop(previous);
        if (command.kind === "reopen") {
          if (!late && same) undone.push(previous);
        } else {
          if (!same) undone = [];
          done = done.toSpliced(index, 0, answer).slice(-LIMIT);
        }
      };
    },
    typed({ over, apart, ...run }) {
      const { before, after } = run;
      if (jsonEqual(before.report, after.report)) return;
      const edit = apart ? undefined : keyAt(before.report, after.report, over);
      const written = edit && { id: edit.id, from: edit.first, to: edit.from + edit.added };
      const caret = over && !apart ? caretOf(over) : undefined;
      const next: Typed = { ...run, caret, written, at: now() };
      const longer = undone.length ? undefined : joined(done.at(-1), next, edit);
      if (!longer) add(next);
      // What was typed and taken away again at once is nothing to take back.
      else {
        const { report, comments } = longer.before;
        const same = jsonEqual([report, comments], [longer.after.report, longer.after.comments]);
        done = [...done.slice(0, -1), ...(same ? [] : [longer])];
      }
    },
    follow(before, after, own) {
      const { command, late = false } = own ?? {};
      const mine =
        command && "groupId" in command ? new Set([command.groupId].flat()) : new Set<string>();
      const was = new Map(changeGroups(before).map((g) => [g.id, g.status]));
      const known = new Set(before.changes.map((change) => change.id));
      const last = after.history.at(-1);
      // Another text took the place of the draft. The earlier steps say nothing about it.
      if (last?.restored && last.generation > before.generation) {
        done = undone = [];
        return;
      }
      const suggested = editingSuggestion(before);
      const isOwn = (id: string) => !!suggested?.groups.some((g) => g.id === id);
      const turned = changeGroups(after).filter(
        // One that is written now, or written again, was not decided.
        (g) => (was.get(g.id) ?? "pending") !== g.status,
      );
      const top = undone.at(-1);
      // Whatever it was before, it is decided anew.
      const changed = new Set(turned.map((g) => g.id));
      done = forget(done, changed);
      undone = forget(undone, changed);
      if (command?.kind === "undo" && !late) {
        const back = turned.filter((g) => mine.has(g.id)).map((g) => g.id);
        const taken = back.filter((id) => was.get(id) === "accepted");
        const kept = back.filter((id) => was.get(id) === "rejected");
        undone.push(...kept.map((id): Decided => ({ kind: "change", ids: [id], rejected: true })));
        const { draft, comments } = before;
        if (taken.length) undone.push({ kind: "change", ids: taken, before: { draft, comments } });
      }
      for (const status of ["accepted", "rejected"] as const) {
        const ids = turned.filter((g) => g.status === status && mine.has(g.id)).map((g) => g.id);
        if (!ids.length) continue;
        const rejected = status === "rejected";
        const step: Decided = {
          kind: "change",
          ids,
          ...(rejected && { rejected }),
          ...(ids.some(isOwn) && { own: true as const }),
        };
        const again =
          command?.kind === "redo" ||
          (top?.kind === "change" && !!top.rejected === rejected && jsonEqual(top.ids, ids));
        if (again) done = [...done, step];
        else add(step);
      }
      for (const change of after.changes) {
        // A change set that arrives applied is an edit on the author's behalf.
        const ids = change.groups.filter((g) => g.status === "accepted").map((g) => g.id);
        if (ids.length && !known.has(change.id)) add({ kind: "change", ids });
      }
      // Somebody else decided the suggestion that the author was writing.
      if (
        suggested &&
        !editingSuggestion(after) &&
        after.changes.some((c) => c.id === suggested.id) &&
        !suggested.groups.some((g) => mine.has(g.id))
      ) {
        const keep = (step: Step) => step.kind !== "suggest";
        [done, undone] = [done.filter(keep), undone.filter(keep)];
      }
    },
    turn(step, redo, before, after) {
      const [was, is] = [sideOf(before, step.kind), sideOf(after, step.kind)];
      // The way back starts from here, with the comments that were written since.
      const turned = redo
        ? { ...step, before: was, after: is }
        : { ...step, before: is, after: was };
      drop(step);
      if (redo) done = [...done, turned];
      else undone = [...undone, turned];
    },
    drop,
  };
}
