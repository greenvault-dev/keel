import { jsonEqual } from "@keel-kit/base";
import type { Cell, DocumentState, Mark, Replacement, Report, TextRange } from "./model.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function graphemeBoundary(value: string, offset: number) {
  return (
    offset === 0 ||
    offset === value.length ||
    graphemes.segment(value).containing(offset)?.index === offset
  );
}

export function validOffsets(value: string, r: Pick<TextRange, "from" | "to">): boolean {
  return (
    Number.isInteger(r.from) &&
    Number.isInteger(r.to) &&
    r.from <= r.to &&
    r.from >= 0 &&
    r.to <= value.length &&
    value.isWellFormed() &&
    graphemeBoundary(value, r.from) &&
    graphemeBoundary(value, r.to)
  );
}

function leaves(report: Report): Cell[] {
  return report.blocks.flatMap((b): Cell[] =>
    b.kind === "table" ? b.rows.flatMap((row) => row.cells) : [b],
  );
}
export function contentAt(report: Report, id: string): Cell | undefined {
  return leaves(report).find((node) => node.id === id);
}
export function containsRange(report: Report, range: TextRange): boolean {
  const node = contentAt(report, range.id);
  return node !== undefined && validOffsets(node.text, range);
}
function shape(report: Report) {
  return report.blocks.map((b) =>
    b.kind === "table"
      ? [b.id, b.kind, b.rows.map((row) => [row.id, row.cells.map((c) => c.id)])]
      : [b.id, b.kind],
  );
}
export function sameShape(a: Report, b: Report): boolean {
  return jsonEqual(shape(a), shape(b));
}

/** Preserve edits to untouched leaves when changing the shape of the report. */
export function applyStructure(before: Report, after: Report, current: Report): Report | null {
  if (!sameShape(before, current)) return null;
  const merged = structuredClone(after);
  const old = new Map(leaves(before).map((leaf) => [leaf.id, leaf]));
  const target = new Map(leaves(merged).map((leaf) => [leaf.id, leaf]));
  for (const leaf of leaves(current)) {
    const original = old.get(leaf.id);
    if (jsonEqual(original, leaf)) continue;
    const destination = target.get(leaf.id);
    if (!destination || !jsonEqual(destination, original)) return null;
    destination.text = leaf.text;
    destination.marks = structuredClone(leaf.marks);
  }
  return merged;
}

function clipped(marks: Mark[], from: number, to: number): Mark[] {
  if (from === to) return [];
  return marks
    .filter((m) => m.from < to && m.to > from)
    .map((m) => ({
      kind: m.kind,
      from: Math.max(from, m.from) - from,
      to: Math.min(to, m.to) - from,
    }));
}

function sameMarks(a: Mark[], b: Mark[]): boolean {
  return (
    a.length === b.length &&
    a.every((m, i) => m.kind === b[i]?.kind && m.from === b[i]?.from && m.to === b[i]?.to)
  );
}

// Keep both ends of a native edit on grapheme boundaries in both texts.
function difference(a: Cell, b: Cell, suffixFirst = false): Replacement {
  let from = 0,
    end = a.text.length,
    nextEnd = b.text.length;
  function prefix() {
    while (from < end && from < nextEnd && a.text.codePointAt(from) === b.text.codePointAt(from)) {
      from += (a.text.codePointAt(from) ?? 0) > 0xffff ? 2 : 1;
    }
    while (from > 0 && (!graphemeBoundary(a.text, from) || !graphemeBoundary(b.text, from))) from--;
  }
  function suffix() {
    while (end > from && nextEnd > from && a.text[end - 1] === b.text[nextEnd - 1]) {
      end--;
      nextEnd--;
    }
    while (
      end < a.text.length &&
      (!graphemeBoundary(a.text, end) || !graphemeBoundary(b.text, nextEnd))
    ) {
      end++;
      nextEnd++;
    }
  }
  if (suffixFirst) {
    suffix();
    prefix();
  } else {
    prefix();
    suffix();
  }
  return {
    range: { id: a.id, from, to: end },
    before: a.text.slice(from, end),
    after: b.text.slice(from, nextEnd),
    marks: clipped(b.marks, from, nextEnd),
  };
}

export function compareReports(before: Report, after: Report): Replacement[] {
  const changes: Replacement[] = [];
  const next = new Map(leaves(after).map((cell) => [cell.id, cell]));
  for (const old of leaves(before)) {
    const current = next.get(old.id);
    next.delete(old.id);
    if (current) {
      if (old.text === current.text && sameMarks(old.marks, current.marks)) continue;
      const change = difference(old, current);
      const updated = splice(old, change);
      if (old.text !== current.text && sameMarks(updated.marks, current.marks)) {
        changes.push(change);
        continue;
      }
    }
    changes.push({
      range: { id: old.id, from: 0, to: old.text.length },
      before: old.text,
      after: current?.text ?? "",
      marks: current?.marks ?? [],
    });
  }
  for (const current of next.values()) {
    changes.push({
      range: { id: current.id, from: 0, to: 0 },
      before: "",
      after: current.text,
      marks: current.marks,
    });
  }
  return changes;
}

export function typingRange(
  before: Report,
  after: Report,
): { range: TextRange; removed: number; prefix: number } | undefined {
  if (!sameShape(before, after)) return undefined;
  const changes = compareReports(before, after);
  const edit = changes[0];
  if (changes.length !== 1 || !edit || (edit.before && edit.after)) return undefined;
  const a = contentAt(before, edit.range.id),
    b = contentAt(after, edit.range.id);
  if (!a || !b) return undefined;
  return {
    prefix: difference(a, b, true).range.from,
    range: { id: edit.range.id, from: edit.range.from, to: edit.range.from + edit.after.length },
    removed: edit.before.length,
  };
}

/** Keep a thread only while both original edges survive in one nonempty range. */
export function mappedComment(
  range: TextRange | null,
  edges: { startDeleted: boolean; endDeleted: boolean },
): TextRange | null {
  return range && range.from < range.to && !edges.startDeleted && !edges.endDeleted ? range : null;
}

// Insertions exactly on an edge stay outside a range. A caret follows inserted
// text. A proposal cannot cross another operation on its target. A comment can
// stretch around a change entirely inside it but never jumps to matching text.
function through(range: TextRange, e: Replacement, strict: boolean): TextRange | null {
  const { from, to } = range;
  const start = e.range.from,
    end = e.range.to,
    delta = e.after.length - (end - start);
  if (e.range.id !== range.id || e.before === e.after) return range;
  // An empty proposal or inverse has no quote to revalidate. Removing either
  // neighbour can be a split or a move to another block. Never guess its side.
  if (strict && from === to && start <= from && from <= end) return null;
  if (from >= end) return { ...range, from: from + delta, to: to + delta };
  if (to <= start) return range;
  if (strict) return null;
  return mappedComment(
    { ...range, to: to + delta },
    {
      startDeleted: start <= from,
      endDeleted: end >= to,
    },
  );
}
export function mapRange(before: Report, after: Report, range: TextRange): TextRange | null {
  return mapEdits(before, after, range, undefined, false);
}
export function mapEdits(
  before: Report,
  after: Report,
  range: TextRange,
  edits: Replacement[] | undefined,
  strict: boolean,
  restored = false,
): TextRange | null {
  const a = contentAt(before, range.id),
    b = contentAt(after, range.id);
  if (!a || !b || !validOffsets(a.text, range)) return null;
  // A proposal to replace a cell value must never replace a substring of a
  // different value after another writer appends a digit.
  if (strict && !("kind" in a) && a.text !== b.text) return null;
  let result: TextRange | null = range;
  if (edits) {
    for (const e of edits.toSorted((x, y) => y.range.from - x.range.from)) {
      result = through(result, e, strict);
      if (!result) return null;
    }
  } else if (a.text !== b.text) {
    const first = difference(a, b);
    const last = difference(a, b, true);
    // A restore imports a different snapshot. When repeated text admits two
    // alignments, even an unchanged offset can refer to a different occurrence.
    if (restored && !jsonEqual(first.range, last.range)) return null;
    result = through(range, first, strict);
    if (!jsonEqual(result, through(range, last, strict))) return null;
  }
  if (!result || !validOffsets(b.text, result)) return null;
  if (
    strict &&
    !sameMarks(clipped(a.marks, range.from, range.to), clipped(b.marks, result.from, result.to))
  )
    return null;
  return result;
}
// A checkpoint owns the input. Its output is the next input or the current draft.
export const historyLimit = 32;

export function reportAt(state: DocumentState, generation: number): Report | undefined {
  if (generation > state.generation || generation < (state.historyFloor ?? 0)) return undefined;
  const entry = state.history.find((h) => h.generation > generation);
  if (!entry) return state.draft;
  if (entry.first !== undefined && generation >= entry.first) return undefined;
  return entry.before;
}

export function rebaseRange(
  state: DocumentState,
  generation: number,
  range: TextRange,
): TextRange | null {
  if (generation > state.generation || generation < (state.historyFloor ?? 0)) return null;
  let current: TextRange | null = range;
  for (const [index, entry] of state.history.entries()) {
    if (entry.generation <= generation) continue;
    // Intermediate generations of a typing run only differ in that one leaf.
    // Other leaves and the prefix before the run are exact. Still check both
    // extreme alignments below in case the insertion repeats existing text.
    if (entry.first !== undefined) {
      if (!entry.typing) return null;
      const prefix = entry.prefix ?? entry.typing.from;
      const inside = generation >= entry.first;
      // Repeated characters can hide a deletion inside a compacted run even
      // when the combined difference has a single alignment.
      if (
        entry.typing.id === current.id &&
        (inside || (prefix < entry.typing.from && current.from <= entry.typing.from)) &&
        (current.to > prefix || (current.from === current.to && current.to === prefix))
      )
        return null;
    }
    current = mapEdits(
      entry.before,
      state.history[index + 1]?.before ?? state.draft,
      current,
      entry.edits,
      true,
      entry.restored,
    );
    if (!current) return null;
  }
  return containsRange(state.draft, current) ? current : null;
}

function splice(cell: Cell, e: Replacement): Cell {
  const { from, to } = e.range;
  const text = cell.text.slice(0, from) + e.after + cell.text.slice(to);
  const delta = e.after.length - (to - from);
  const marks: Mark[] = [];
  for (const mark of cell.marks) {
    if (mark.to <= from) marks.push(mark);
    else if (mark.from >= to) marks.push({ ...mark, from: mark.from + delta, to: mark.to + delta });
    else if (!e.marks && mark.from <= from && mark.to >= to) {
      if (mark.to + delta > mark.from) marks.push({ ...mark, to: mark.to + delta });
    } else {
      if (mark.from < from) marks.push({ ...mark, to: from });
      if (mark.to > to) marks.push({ ...mark, from: from + e.after.length, to: mark.to + delta });
    }
  }
  for (const m of e.marks ?? []) marks.push({ ...m, from: from + m.from, to: from + m.to });
  const sorted = marks.toSorted((a, b) => a.from - b.from || a.to - b.to);
  const runs: Mark[] = [];
  const last = new Map<Mark["kind"], Mark>();
  for (const mark of sorted) {
    const previous = last.get(mark.kind);
    if (previous && previous.to === mark.from) previous.to = mark.to;
    else {
      const run = { ...mark };
      runs.push(run);
      last.set(mark.kind, run);
    }
  }
  return { ...cell, text, marks: runs };
}

/** All replacement ranges refer to the same input. Generate inverses in output coordinates. */
export function replace(
  report: Report,
  edits: Replacement[],
): { report: Report; inverse: Replacement[] } | null {
  const next = structuredClone(report),
    inverse: Replacement[] = [];
  const byId = new Map(leaves(next).map((leaf) => [leaf.id, leaf]));
  const left = new Map<string, number>();
  const ordered = edits.toSorted((a, b) => b.range.from - a.range.from);
  for (const edit of ordered) {
    const { range, before, after } = edit;
    const { id, from, to } = range;
    const cell = byId.get(id);
    if (!cell || !validOffsets(cell.text, range) || cell.text.slice(from, to) !== before)
      return null;
    const boundary = left.get(id);
    if (boundary !== undefined && (to > boundary || from === boundary)) return null;
    left.set(id, from);
    const prior = clipped(cell.marks, from, to);
    for (const undo of inverse) {
      if (undo.range.id !== id) continue;
      const delta = after.length - before.length;
      undo.range.from += delta;
      undo.range.to += delta;
    }
    // Adjacent deletions can share an output position. Combine their
    // inverses so no two undo operations compete for the same caret.
    const adjacent =
      after.length === 0
        ? inverse.find((e) => e.range.id === id && e.range.from === from)
        : undefined;
    if (adjacent) {
      adjacent.after = before + adjacent.after;
      adjacent.marks = [
        ...prior,
        ...(adjacent.marks ?? []).map((mark) => ({
          ...mark,
          from: mark.from + before.length,
          to: mark.to + before.length,
        })),
      ];
    } else
      inverse.push({
        range: { id, from, to: from + after.length },
        before: after,
        after: before,
        marks: prior,
      });
    const updated = splice(cell, edit);
    cell.text = updated.text;
    cell.marks = updated.marks;
  }
  if (inverse.some((edit) => !containsRange(next, edit.range))) return null;
  if (
    Array.from(byId.values()).some((cell) =>
      cell.marks.some((mark) => !validOffsets(cell.text, mark)),
    )
  )
    return null;
  return { report: next, inverse };
}
