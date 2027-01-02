import { jsonEqual } from "@keel-kit/base";
import type {
  Block,
  Cell,
  DocumentState,
  Mark,
  Replacement,
  Report,
  TableBlock,
  TextRange,
} from "./model.ts";
import { hasSlides, presentationOf } from "./slide-blocks.ts";

/** Split a text leaf at mark boundaries, preserving overlapping emphasis. */
export function textRuns({
  text,
  marks,
}: Pick<Cell, "text" | "marks">): { text: string; marks: Mark["kind"][] }[] {
  const edges = [...new Set([0, ...marks.flatMap((m) => [m.from, m.to]), text.length])].toSorted(
    (a, b) => a - b,
  );
  return edges.slice(1).map((to, i) => {
    const from = edges[i] ?? 0;
    return {
      text: text.slice(from, to),
      marks: marks.filter((m) => m.from <= from && m.to >= to).map((m) => m.kind),
    };
  });
}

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

/** Without text, tables or slides. */
export function isBlank({ blocks }: Pick<Report, "blocks">): boolean {
  return blocks.every((block) => block.kind !== "table" && !block.slide && !block.text.trim());
}

/** Every paragraph, heading and table cell of a report, in reading order. */
export function leaves(report: Pick<Report, "blocks">): Cell[] {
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
      ? [
          b.id,
          b.kind,
          b.workbook ?? null,
          b.rows.map((row) => [row.id, row.cells.map((c) => c.id)]),
        ]
      : [b.id, b.kind, b.slide ?? null],
  );
}
export function sameShape(a: Report, b: Report): boolean {
  return jsonEqual(shape(a), shape(b));
}

/** Change the shape of the report and keep what was edited elsewhere. Blocks that were added or removed
 * elsewhere stay so. Null means that both sides changed the same block, or that one of them moved blocks. */
export function applyStructure(before: Report, after: Report, current: Report): Report | null {
  if (sameShape(before, current)) return changeLeaves(before, after, current);
  const [old, target, now] = [before, after, current].map(
    (report) => new Map(report.blocks.map((b) => [b.id, b])),
  );
  if (!old || !target || !now || !sameOrder(old, target) || !sameOrder(old, now)) return null;
  const blocks = new Map(now);
  for (const [id, original] of old) {
    const mine = now.get(id);
    const next = target.get(id);
    if (jsonEqual(original, next)) continue;
    if (!mine) return null;
    if (next) {
      const merged = changeLeaves({ blocks: [original] }, { blocks: [next] }, { blocks: [mine] });
      if (!merged?.blocks[0]) return null;
      blocks.set(id, merged.blocks[0]);
    } else if (jsonEqual(original, mine)) blocks.delete(id);
    else return null;
  }
  const merged = [...blocks.values()];
  // An added block goes ahead of the block that follows it, like a local one in `reconcile`.
  for (const [i, block] of after.blocks.entries()) {
    if (old.has(block.id)) continue;
    if (now.has(block.id)) return null;
    const next = after.blocks.slice(i + 1).find((b) => old.has(b.id) && now.has(b.id));
    const at = next ? merged.findIndex((b) => b.id === next.id) : merged.length;
    merged.splice(at, 0, structuredClone(block));
  }
  const result = { blocks: merged };
  // Independently valid changes can strand a slide or its source when combined.
  if (hasSlides(result) && !presentationOf(result)) return null;
  return merged.length ? result : null;
}
function sameOrder(a: Map<string, Block>, b: Map<string, Block>): boolean {
  return jsonEqual(
    [...a.keys()].filter((id) => b.has(id)),
    [...b.keys()].filter((id) => a.has(id)),
  );
}
function changeLeaves(before: Report, after: Report, current: Report): Report | null {
  if (!sameShape(before, current)) return null;
  const merged = structuredClone(after);
  const old = new Map(leaves(before).map((leaf) => [leaf.id, leaf]));
  const target = new Map(leaves(merged).map((leaf) => [leaf.id, leaf]));
  for (const leaf of leaves(current)) {
    const original = old.get(leaf.id);
    if (jsonEqual(original, leaf)) continue;
    const destination = target.get(leaf.id);
    if (!destination || !original) return null;
    // A move may transfer the source between slide headings without editing either title.
    if ("slide" in original && "slide" in destination) {
      if (destination.text !== original.text || !sameMarks(destination.marks, original.marks))
        return null;
    } else if (!jsonEqual(destination, original)) return null;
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

/** Typing replaces the changed part of the text, inheriting its enclosing marks. */
export function textEdit(cell: Cell, text: string): Replacement {
  const { before, after, range } = difference(cell, { id: cell.id, text, marks: [] });
  return { before, after, range };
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
// stretch around a change entirely inside it.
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
/** Where a comment stands after an edit. One on all of a cell is about the figure there, so it stays when another one is
 * written into the cell. */
export function mapComment(
  before: Report,
  after: Report,
  range: TextRange,
  edits?: Replacement[],
): TextRange | null {
  const [was, now] = [contentAt(before, range.id), contentAt(after, range.id)];
  if (was && now && !("kind" in now) && range.from === 0 && range.to === was.text.length)
    return { ...range, to: now.text.length };
  return mapEdits(before, after, range, edits, false);
}
export function mapEdits(
  before: Report,
  after: Report,
  range: TextRange,
  edits: Replacement[] | undefined,
  strict: boolean,
  restored = false,
): TextRange | null {
  // A restore crosses a revision boundary. Text equality cannot establish identity.
  if (restored) return null;
  const a = contentAt(before, range.id),
    b = contentAt(after, range.id);
  return a && b ? mapLeaf(a, b, range, edits, strict) : null;
}
function mapLeaf(
  a: Cell,
  b: Cell,
  range: TextRange,
  edits: Replacement[] | undefined,
  strict: boolean,
): TextRange | null {
  const mapped = mapSteps(a, b, range, edits, strict);
  return mapped ?? (strict ? null : onlyPlace(a.text, b.text, range));
}
/** A comment whose words stand exactly once before and after an edit is still about them, also when the
 * edit changed the text on both sides. */
function onlyPlace(before: string, after: string, range: TextRange): TextRange | null {
  if (range.from === range.to || !validOffsets(before, range)) return null;
  const { from, to } = words(before, range);
  const quote = before.slice(from, to);
  const at = after.indexOf(quote);
  if (at < 0 || before.split(quote).length !== 2 || after.split(quote).length !== 2) return null;
  const found = words(after, { from: at, to: at + quote.length });
  if (found.from !== at || found.to !== at + quote.length) return null;
  return { ...range, from: at + range.from - from, to: at + range.to - from };
}
function mapSteps(
  a: Cell,
  b: Cell,
  range: TextRange,
  edits: Replacement[] | undefined,
  strict: boolean,
): TextRange | null {
  if (!validOffsets(a.text, range)) return null;
  // A proposal to replace a cell value must never replace a substring of a
  // different value after another writer appends a digit.
  if (strict && !("kind" in a) && a.text !== b.text) return null;
  let result: TextRange | null = range;
  if (edits) {
    for (const e of edits.toSorted(textOrder).toReversed()) {
      result = through(result, e, strict);
      if (!result) return null;
    }
  } else if (a.text !== b.text) {
    const first = difference(a, b);
    const last = difference(a, b, true);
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

const space = (text: string, i: number) => /\s/u.test(text.charAt(i));
/** The whole words around a range. A caret takes the word on each side. */
function words(text: string, { from, to }: Pick<TextRange, "from" | "to">) {
  if (from === to) {
    while (from > 0 && space(text, from - 1)) from--;
    while (to < text.length && space(text, to)) to++;
  }
  return wordParts(text, { from, to });
}
function wordParts(
  text: string,
  { from, to }: Pick<TextRange, "from" | "to">,
  left = true,
  right = true,
) {
  if (left) while (from > 0 && !space(text, from - 1)) from--;
  if (right) while (to < text.length && !space(text, to)) to++;
  return { from, to };
}

const letter = (text: string, i: number) => /[\p{L}\p{N}]/u.test(text.charAt(i));
/** Where these words stand in a text, and not only as a part of others. */
export function placesOf(text: string, quote: string): number[] {
  const places: number[] = [];
  if (!quote) return places;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    const end = at + quote.length;
    const joined =
      (letter(quote, 0) && letter(text, at - 1)) ||
      (letter(quote, quote.length - 1) && letter(text, end)) ||
      (/^\p{N}/u.test(quote) && /\p{N}[.,]$/u.test(text.slice(0, at))) ||
      (/\p{N}$/u.test(quote) && /^[.,]\p{N}/u.test(text.slice(end)));
    if (!joined) places.push(at);
  }
  return places;
}

/** Find a place again after its text was typed over. The words around it must be back, as often as
 * before, and everything between them and one end of the block must be as it was. A cell must hold its
 * earlier value exactly. Anything less could be one of several identical places, so the answer is null. */
export function locate(
  range: TextRange,
  was: Pick<Cell, "text" | "marks">,
  current: Cell | undefined,
): TextRange | null {
  if (!current || !validOffsets(was.text, range)) return null;
  const wide = words(was.text, range);
  const found = mapLeaf(
    { ...current, text: was.text, marks: was.marks },
    current,
    { id: current.id, ...wide },
    undefined,
    true,
  );
  if (!found || !jsonEqual(words(current.text, found), { from: found.from, to: found.to }))
    return null;
  const quote = was.text.slice(wide.from, wide.to);
  if (was.text.split(quote).length !== current.text.split(quote).length) return null;
  // A caret at the edge of the block belongs to that edge.
  if (
    range.from === range.to &&
    ((wide.from === 0) !== (found.from === 0) ||
      (wide.to === was.text.length) !== (found.to === current.text.length))
  )
    return null;
  const shift = found.from - wide.from;
  return { ...range, from: range.from + shift, to: range.to + shift };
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

/** One block or cell of an earlier draft. A typing run only hides the block it was typed in. */
export function leafAt(state: DocumentState, generation: number, id: string): Cell | undefined {
  const report = reportAt(state, generation);
  if (report) return contentAt(report, id);
  const entry = state.history.find((h) => h.generation > generation);
  return entry?.typing && entry.typing.id !== id && generation >= (state.historyFloor ?? 0)
    ? contentAt(entry.before, id)
    : undefined;
}

/** Words without the punctuation around them. */
export const bare = (s: string): string => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
/** Whether the words at a place are still the ones an edit was written for. An insertion at the edge of
 * a target stays outside it, which would turn "cat" into "dogs" after the author typed the "s". */
export function sameWords(
  state: DocumentState,
  generation: number,
  range: TextRange,
  live: TextRange,
): boolean {
  const report = reportAt(state, generation);
  const entry = state.history.find((h) => h.generation > generation);
  const was = contentAt(report ?? entry?.before ?? state.draft, range.id);
  const now = contentAt(state.draft, live.id);
  if (!was || !now) return false;
  const source = words(was.text, range);
  // Inside a typing run only the text ahead of the typing is known.
  if (!report && entry?.typing?.id === range.id && source.to >= (entry.prefix ?? entry.typing.from))
    return false;
  return sameQuote(was, now, range, live);
}
/** Whether two places read the same as whole words. Punctuation around them does not count. */
export function sameQuote(
  was: Cell | undefined,
  now: Cell | undefined,
  range: TextRange,
  live: TextRange,
): boolean {
  if (!was || !now) return false;
  const [source, target] = [words(was.text, range), words(now.text, live)];
  return (
    bare(was.text.slice(source.from, source.to)) === bare(now.text.slice(target.from, target.to))
  );
}

interface Word {
  from: number;
  to: number;
  text: string;
}
/** Capitals and punctuation do not make another word. */
const wordList = (text: string): Word[] =>
  Array.from(text.matchAll(/\S+/gu), (m) => ({
    from: m.index,
    to: m.index + m[0].length,
    text: bare(m[0]).toLowerCase() || m[0],
  }));
/** Pair the words or sentences that two texts share, in order. The result holds a word of `b` for each of `a`. */
function pairWords(a: Word[], b: Word[]): (Word | undefined)[] {
  // What stands before and after an edit is the same text. A repeated word there never pairs with one in the edit.
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start]?.text === b[start]?.text) start++;
  let end = 0;
  while (end < shorter - start && a.at(-1 - end)?.text === b.at(-1 - end)?.text) end++;
  return [
    ...b.slice(0, start),
    ...pairBetween(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...b.slice(b.length - end),
  ];
}
function pairBetween(a: Word[], b: Word[]): (Word | undefined)[] {
  const longest = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  const at = (i: number, j: number) => longest[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      const row = longest[i];
      if (row)
        row[j] =
          a[i]?.text === b[j]?.text ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  let j = 0;
  return a.map((word, i) => {
    while (j < b.length && b[j]?.text !== word.text && at(i, j + 1) === at(i, j)) j++;
    return b[j]?.text === word.text && at(i, j) > at(i + 1, j) ? b[j++] : undefined;
  });
}

const wordIn = (cell: Cell, { from, to }: Word) => ({
  text: cell.text.slice(from, to),
  marks: clipped(cell.marks, from, to),
});
/** The words of `now` that are not in `was`, and a gap with `removed` between two words that had others between them.
 * A cell counts as one word. */
export function changedWords(
  was: Cell | undefined,
  now: Cell,
): { from: number; to: number; removed?: true }[] {
  const all = { from: 0, to: now.text.length };
  if (!was) return [all];
  if (!("kind" in now))
    return was.text === now.text && sameMarks(was.marks, now.marks) ? [] : [all];
  const [before, after] = [wordList(was.text), wordList(now.text)];
  const pairs = pairWords(before, after);
  const changed: { from: number; to: number; removed?: true }[] = [];
  for (const word of after) {
    const earlier = before[pairs.indexOf(word)];
    const [a, b] = [earlier && wordIn(was, earlier), wordIn(now, word)];
    if (a?.text !== b.text || !sameMarks(a.marks, b.marks))
      changed.push({ from: word.from, to: word.to });
  }
  let [skipped, end] = [false, 0];
  for (const pair of [...pairs, { from: now.text.length, to: now.text.length }]) {
    if (!pair) skipped = true;
    else {
      const [from, to] = [end, pair.from];
      if (skipped && !now.text.slice(from, to).trim()) changed.push({ from, to, removed: true });
      [skipped, end] = [false, pair.to];
    }
  }
  return changed;
}

/** Whether at least half of the words of a text still stand in another one, in their order. */
export function hasWordsOf(was: string, now: string): boolean {
  const own = wordList(was);
  return pairWords(own, wordList(now)).filter((word) => word).length * 2 >= own.length;
}

/** Write a replacement for the text as it reads now, from the text it was written for. It covers whole
 * words, so what the author changed in them is replaced and never mixed with. A cell is one value and is
 * replaced as a whole. Null means that nothing is left of the place. */
export function moveEdit(
  edit: Replacement,
  was: Pick<Cell, "text" | "marks">,
  now: Cell,
): Replacement | null {
  const result = splice(was, edit);
  const { id } = now;
  if (!("kind" in now))
    return {
      range: { id, from: 0, to: now.text.length },
      before: now.text,
      after: result.text,
      marks: result.marks,
    };
  const { from, to, after } = wholeWords(was.text, edit);
  const delta = result.text.length - was.text.length;
  const place = placeOf(was.text, now.text, { from, to });
  if (!place) return null;
  // The end of a sentence is no part of words that had none.
  const [end = ""] = now.text.slice(place.from, place.to).match(/[.!?…]+$/u) ?? [];
  if (end && !/[.!?…]$/u.test(was.text.slice(from, to))) place.to -= end.length;
  return {
    range: { id, ...place },
    before: now.text.slice(place.from, place.to),
    after,
    ...((edit.marks || after !== edit.after) && {
      marks: clipped(result.marks, from, to + delta),
    }),
  };
}
const lead = (text: string) => text.length - text.trimStart().length;
const tail = (text: string) => text.length - text.trimEnd().length;
/** What stands in `now` between the words that surround a range of `was` and are still there. */
function placeOf(was: string, now: string, range: Pick<TextRange, "from" | "to">) {
  const own = wordList(was);
  const pairs = pairWords(own, wordList(now));
  const first = own.findIndex((word) => word.to > range.from);
  const start = first < 0 ? own.length : first;
  const next = own.findIndex((word) => word.from >= range.to);
  const end = next < 0 ? own.length : next;
  const quote = was.slice(range.from, range.to);
  if (!quote.trim()) {
    // An insertion stands beside a word. It stays with the one that is left.
    const [left, right] = [own[start - 1], own[end]];
    const [before, following] = [pairs[start - 1], pairs[end]];
    let from: number;
    if (left ? before : !was.slice(0, range.from).trim() && !now.trim())
      from = left && before ? before.to + range.from - left.to : 0;
    else if (right && following) from = following.from - (right.from - range.from);
    else return null;
    const to = from + quote.length;
    return from >= 0 && now.slice(from, to) === quote ? { from, to } : null;
  }
  const left = pairs.slice(0, start).findLast((word) => word);
  const right = pairs.slice(end).find((word) => word);
  const between = now.slice(left?.to ?? 0, right?.from ?? now.length);
  if (!between.trim()) return null;
  // Take the space that belonged to the place, and leave the space around it.
  return {
    from: (left?.to ?? 0) + Math.max(0, lead(between) - lead(quote)),
    to: (right?.from ?? now.length) - Math.max(0, tail(between) - tail(quote)),
  };
}

/** Where the sentences of a text end, each with the space behind it. */
export const sentenceEnds = (text: string): number[] =>
  [...text.matchAll(/[.!?…]["'”’»)\]]*\s+/gu)].map((m) => m.index + m[0].length);
/** Each sentence without the space around it. */
export function sentencesIn(text: string): Pick<TextRange, "from" | "to">[] {
  return [0, ...sentenceEnds(text)].flatMap((start, i, starts) => {
    const quote = text.slice(start, starts[i + 1]);
    const from = start + lead(quote);
    const to = from + quote.trim().length;
    return from < to ? [{ from, to }] : [];
  });
}
const sentenceList = (text: string): Word[] =>
  sentencesIn(text).map(({ from, to }) => ({ from, to, text: text.slice(from, to) }));
type Span = Pick<TextRange, "from" | "to">;
interface Line extends Span {
  id: string;
  isTable: boolean;
}
interface Lines {
  text: string;
  /** Where each block stands in `text`. */
  blocks: Line[];
  /** All sentences in reading order. A table counts as one. */
  sentences: Word[];
}
const lineText = (block: Report["blocks"][number]) =>
  block.kind === "table" ? "\uFFFC" : block.text;
/** Blocks as one text with a line for each, in which lines can come, go and join like words. */
function linesOf(blocks: Report["blocks"]): Lines {
  const lines: Lines = { text: "", blocks: [], sentences: [] };
  for (const block of blocks) {
    const from = lines.text.length;
    const text = lineText(block);
    const isTable = block.kind === "table";
    lines.blocks.push({ id: block.id, from, to: from + text.length, isTable });
    for (const s of sentenceList(text))
      lines.sentences.push({
        from: from + s.from,
        to: from + s.to,
        text: isTable ? text + block.id : s.text,
      });
    lines.text += text + "\n";
  }
  return lines;
}
/** The blocks between those that a step left alone, and a line with text on each side of them. */
function changedLines({ blocks: a }: Report, { blocks: b }: Report): [Lines, Lines] {
  const isSame = (x = a[0], y = b[0]) => x?.id === y?.id && x && y && lineText(x) === lineText(y);
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && isSame(a[start], b[start])) start++;
  let end = 0;
  while (end < shorter - start && isSame(a.at(-1 - end), b.at(-1 - end))) end++;
  const isEmpty = (block = a[0]) => block && !lineText(block).trim();
  while (start && isEmpty(a[--start]));
  while (end && isEmpty(a.at(-end--)));
  return [linesOf(a.slice(start, a.length - end)), linesOf(b.slice(start, b.length - end))];
}
/** Where the text between two places is after a step: up to what is left of the words on both sides. */
function spanAfter(was: Lines, now: Lines, pairs: (Word | undefined)[], { from, to }: Span): Span {
  // The nearest sentences that nobody touched enclose it.
  const first = was.sentences.findLastIndex((s, i) => s.to <= from && pairs[i]);
  const last = was.sentences.findIndex((s, i) => s.from >= to && pairs[i]);
  let start = was.sentences[first]?.to ?? 0;
  let end = was.sentences[last]?.from ?? was.text.length;
  let [low, high] = [pairs[first]?.to ?? 0, pairs[last]?.from ?? now.text.length];
  // Comparing all words of a report that somebody rewrote takes seconds. Its lines enclose it then.
  if ((end - start) * (high - low) > 1e7) {
    const lines = was.blocks.flatMap((old) => {
      const line = now.blocks.find((l) => l.id === old.id);
      return line ? [{ old, line }] : [];
    });
    const above = lines.findLast(({ old }) => old.from <= from);
    const below = lines.find(({ old }) => old.to >= to);
    [start, low] = [above?.old.from ?? 0, above?.line.from ?? 0];
    [end, high] = [below?.old.to ?? was.text.length, below?.line.to ?? now.text.length];
    if (low > high || (end - start) * (high - low) > 1e7)
      return { from: low, to: Math.max(low, high) };
  }
  const [head, rear] = [was.text.slice(start, from), was.text.slice(to, end)];
  if (now.text.slice(low, high).startsWith(head)) [start, low] = [from, low + head.length];
  if (now.text.slice(low, high).endsWith(rear)) [end, high] = [to, high - rear.length];
  if (start === from && end === to) return { from: low, to: high };
  // A sentence beside it was edited too. The nearest letters of it that are still there tell.
  const own = wordList(was.text.slice(start, end));
  const found = pairWords(own, wordList(now.text.slice(low, high)));
  const near = own.map((word, i) => ({
    from: start + word.from,
    to: start + word.to,
    now: found[i] && { from: low + found[i].from, to: low + found[i].to },
  }));
  // One word that is alike inside a new sentence does not make it the same one.
  const isLeft = (word: (typeof near)[number]) => {
    if (!word.now) return false;
    const old = was.sentences.find((s) => s.to >= word.to);
    const side = near.filter((w) => old && w.from >= old.from && w.to <= old.to);
    const [begin] = side.filter((w) => word.to <= from || w.from >= to);
    const rest = side.filter((w) => (word.to <= from ? w.to <= word.to : w.from >= word.from));
    const isAlike = rest.length > 1 && rest.filter((w) => w.now).length * 2 > rest.length;
    return isAlike || now.sentences.some((s) => s.from === begin?.now?.from);
  };
  const above = near.findLast((word) => word.to <= from && isLeft(word));
  const below = near.find((word) => word.from >= to && isLeft(word));
  if (above?.now) low = above.now.to;
  if (below?.now) high = below.now.from;
  for (let i = above?.to ?? start; i < from && low < high && was.text[i] === now.text[low]; i++)
    low++;
  if (!below) return { from: low, to: high };
  for (let i = below.from; i > to && low < high && was.text[i - 1] === now.text[high - 1]; i--)
    high--;
  return { from: low, to: high };
}
/** Where a sentence stands, or where one stood that is gone. Then the range is empty or holds what was typed there since
 * and is no sentence yet. Without a range the line is gone too, and the spot is below the block with this ID. */
export interface Spot {
  id: string;
  range?: Span | undefined;
}
export interface SpotAfter {
  /** What still has words of the text that stood here. */
  kept?: TextRange | undefined;
  /** Whether that is the same text. */
  isSame?: boolean;
  /** The sentences that begin and end here now. */
  sentences: TextRange[];
  /** What was typed in front of the sentence behind it, without a full stop yet. */
  begun?: TextRange | undefined;
  /** The spot behind one of these, or as it is now. */
  leave: (behind?: TextRange) => Spot;
}
/** Follow spots through a step. A spot is what stands between the words on both sides of it, wherever these go.
 * `returning` is true for a step that Undo or Redo makes. `isOwn` tells which of two sentences that were one is it. */
export function spotsAfter(
  before: Report,
  after: Report,
  returning: boolean,
): (spot: Spot, isOwn?: (text: string) => boolean, isOpen?: boolean) => SpotAfter {
  const [was, now] = changedLines(before, after);
  const pairs = pairWords(was.sentences, now.sentences);
  const isEmpty = ({ from, to }: Span) => !now.text.slice(from, to).trim();
  const inLine = ({ from, to }: Span): TextRange | undefined => {
    const line = now.blocks.find((l) => l.from <= from && to <= l.to);
    return line && { id: line.id, from: from - line.from, to: to - line.from };
  };
  return (spot, isOwn = () => false, isOpen = false): SpotAfter => {
    const { id, range } = spot;
    const old = was.blocks.find((line) => line.id === id);
    if (!old && before.blocks.some((block) => block.id === id))
      return {
        kept: range && { id, ...range },
        isSame: true,
        sentences: [],
        leave: () => spot,
      };
    const from = old ? (range ? old.from + range.from : old.to) : 0;
    const to = old && range ? old.from + range.to : from;
    const quote = was.text.slice(from, to);
    // Space around it says nothing.
    const { from: low, to: high } = spanAfter(was, now, pairs, {
      from: was.text.slice(0, from).trimEnd().length,
      to: was.text.length - was.text.slice(to).trimStart().length,
    });

    // An emptied line is the spot itself. Once it is gone too, the spot is where the text above and below meet. Beside
    // other sentences it is in their line, which can have another ID after somebody joined or split it.
    const isLine =
      old && range && !(was.text.slice(old.from, from) + was.text.slice(to, old.to)).trim();
    const home = now.blocks.find((line) => line.id === id);
    const lines = now.blocks.filter((line) => {
      if (line.isTable || line.to < low || line.from > high) return false;
      if (isLine && !returning && line.from < low) return false;
      if (!range) return true;
      const known = was.blocks.find((l) => l.id === line.id);
      if (line === home || !known) return true;
      const end = /\S*[\p{L}\p{N}]\S*$/u.exec(was.text.slice(known.from, known.to).trimEnd())?.[0];
      if (!end) return isLine || !home;
      const hasEnd = (l: Line) => now.text.slice(l.from, l.to).trimEnd().endsWith(end);
      return !hasEnd(line) && (!home || now.blocks.some(hasEnd));
    });
    const isHere = (part: Span) => lines.some((l) => l.from <= part.from && part.to <= l.to);

    // Some last letters without a number are what is left of a sentence that somebody writes anew.
    const own = /\p{N}|^\P{L}*\p{Lu}/u.test(quote) ? wordList(quote) : [];
    const sentences = was.sentences.flatMap((s, i) =>
      s.from < to && s.to > from ? [{ ...s, now: pairs[i] }] : [],
    );
    const [first, last] = [sentences[0], sentences.at(-1)];
    const isWhole = first?.from === from && last?.to === to && sentences.every((s) => s.now);
    const joined = (parts: (Span | undefined)[]): Span | undefined => {
      const begin = Math.min(...parts.map((p) => p?.from ?? NaN));
      const end = Math.max(...parts.map((p) => p?.to ?? NaN));
      return begin < end && inLine({ from: begin, to: end }) ? { from: begin, to: end } : undefined;
    };
    let kept = isWhole ? joined(sentences.map((s) => s.now)) : undefined;
    // What is typed in front of it can become a sentence of its own. Only a full stop will tell.
    const stands = now.text.lastIndexOf(quote, high - quote.length);
    const isFinished = /\p{N}/u.test(quote) || sentenceEnds(quote + " ").length > 0;
    if (
      !kept &&
      isFinished &&
      !returning &&
      !isOpen &&
      stands >= low &&
      now.sentences.some((s) => s.to === stands + quote.length)
    )
      kept = { from: stands, to: stands + quote.length };
    const isSame = !!kept;
    if (!kept) {
      const there = wordList(now.text.slice(low, high));
      const found = new Set(pairWords(own, there));
      const parts = now.sentences.flatMap((s) => {
        if (s.to <= low || s.from >= high || !isHere(s)) return [];
        const begin = Math.max(s.from, low);
        const text = now.text.slice(begin, Math.min(s.to, high)).trimEnd();
        const left = there.filter(
          (w) => found.has(w) && low + w.from >= begin && low + w.to <= begin + text.length,
        ).length;
        const count = left || returning ? left + (isOwn(text) ? own.length : 0) : 0;
        return count ? [{ from: begin + lead(text), to: begin + text.length, count }] : [];
      });
      // Somebody can part a sentence in several. Undo parts it from what was written in front of it.
      const isOne = returning && sentences.length < 2;
      const [best] = parts.toSorted((a, b) => b.count - a.count);
      if (best) kept = parts.reduce((all: Span, p) => (!isOne && joined([all, p])) || all, best);
    }
    // Half of a figure is no figure.
    const isInside = (at: number) => /^\p{N}{2}/u.test(now.text.slice(at - 1, at + 1));
    if (kept) {
      let [begin, end] = [kept.from, kept.to];
      while (isInside(begin)) begin--;
      while (isInside(end)) end++;
      kept = { from: begin, to: end };
    }
    const cut = now.sentences.find((s) => s.from >= low && s.from < high && s.to > high);
    const begun = cut && { from: cut.from, to: now.text.slice(0, high).trimEnd().length };
    return {
      kept: kept && inLine(kept),
      begun: begun && cut && isHere(cut) ? inLine(begun) : undefined,
      isSame,
      sentences: now.sentences.flatMap((s) => {
        const place = s.from >= low && s.to <= high && isHere(s) && inLine(s);
        return place ? [place] : [];
      }),
      leave: (behind) => {
        const line = now.blocks.find((l) => l.id === behind?.id);
        // What was typed right behind the sentence in front belongs to that one.
        const grown = now.sentences.find((s) => s.from < low && s.to > low && s.to <= high);
        const at = line && behind ? line.from + behind.to : (grown?.to ?? low);
        const typed = now.sentences.find((s) => s.from < high && s.to > at && isHere(s));
        if (typed && at < high) {
          const begin = Math.max(typed.from, at);
          const place = inLine({
            from: begin,
            to: begin + now.text.slice(begin, Math.min(typed.to, high)).trimEnd().length,
          });
          if (place) return { id: place.id, range: { from: place.from, to: place.to } };
        }
        const rest = lines.filter((l) => l.to >= at);
        const empty = rest.filter(isEmpty);
        const above = now.blocks.findLast((l) => l.from <= at) ?? now.blocks[0];
        const isBelow = above && (above.isTable || (at && isEmpty({ from: at, to: above.to })));
        const next =
          empty.find((l) => l === home) ??
          empty[0] ??
          (line || (range && !isLine) ? rest[0] : undefined) ??
          (isBelow ? undefined : above);
        // Nothing is above it where the text begins with a table. An ID that is not in the text says so.
        if (!next) return { id: (at && above?.id) || id };
        const point = Math.max(at, next.from) - next.from;
        return { id: next.id, range: { from: point, to: point } };
      },
    };
  };
}

/** A replacement with the word parts it is joined to in a text. A stored edit from 170 to 175 is one digit.
 * A person reads it as a number. */
export function wholeWords(
  text: string,
  { range, before, after }: Replacement,
): { from: number; to: number; before: string; after: string } {
  const sides = [before, after].filter((side) => side !== "");
  const left = sides.some((side) => !space(side, 0));
  const right = sides.some((side) => !space(side, side.length - 1));
  const { from, to } = wordParts(text, range, left, right);
  const [start, end] = [text.slice(from, range.from), text.slice(range.to, to)];
  return { from, to, before: start + before + end, after: start + after + end };
}
/** Whether the word parts joined to a replacement are still the same. An edit from 170 to 175 is stored
 * as one digit. Once the author made it 235, putting the 0 back would give a number nobody wrote. */
export function sameNeighbours(
  before: Report,
  after: Report,
  edit: Replacement,
  live: TextRange,
): boolean {
  const joined = (report: Report, range: TextRange) => {
    const text = contentAt(report, range.id)?.text ?? "";
    const { from, to } = wholeWords(text, { ...edit, range });
    return bare(text.slice(from, to));
  };
  return joined(before, edit.range) === joined(after, live);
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

export function splice<C extends Pick<Cell, "text" | "marks">>(cell: C, e: Replacement): C {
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

/** Text order within one block. Insertions at one caret keep the order in which they are listed. */
export function textOrder(a: Replacement, b: Replacement): number {
  return (
    a.range.from - b.range.from ||
    Number(a.range.from < a.range.to) - Number(b.range.from < b.range.to)
  );
}

/** All replacement ranges refer to the same input. Generate inverses in output coordinates, one for
 * each edit in `textOrder`. */
export function replace(
  report: Report,
  edits: Replacement[],
): { report: Report; inverse: Replacement[] } | null {
  if (edits.some((edit) => edit.marks?.length) && hasSlides(report)) return null;
  const next = structuredClone(report),
    inverse: Replacement[] = [];
  const byId = new Map(leaves(next).map((leaf) => [leaf.id, leaf]));
  const left = new Map<string, number>();
  // Work backwards so that the offsets still to come stay valid.
  for (const edit of edits.toSorted(textOrder).toReversed()) {
    const { range, before, after } = edit;
    const { id, from, to } = range;
    const cell = byId.get(id);
    if (!cell || !validOffsets(cell.text, range) || cell.text.slice(from, to) !== before)
      return null;
    const boundary = left.get(id);
    if (boundary !== undefined && to > boundary) return null;
    left.set(id, from);
    const prior = clipped(cell.marks, from, to);
    for (const undo of inverse) {
      if (undo.range.id !== id) continue;
      const delta = after.length - before.length;
      undo.range.from += delta;
      undo.range.to += delta;
    }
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
  return { report: next, inverse: inverse.toReversed() };
}

const amount =
  /^[+\-−–±~≈<>≤≥]*\s?(?:\p{Sc}|\p{Lu}{3}\s)?\s?[+\-−–]?(?:(?:\d{1,3}(?:([.,'’\s])\d{3})(?:\1\d{3})*|\d+)(?:[.,]\d+)?|[.,]\d+)(?:\s?(?:\p{Sc}|[%‰°\p{L}µ][\p{L}\p{No}%°µ/·.^]*))?$/u;

/** Whether a table column holds numbers. The first row is the heading and does not count. Signs,
 * currencies, thousands separators, percent and one unit word are part of a number, and brackets around
 * any of it do not matter. Empty cells and lone dashes are ignored, and a column without any number is
 * text. */
export function numericColumn(table: TableBlock, column: number): boolean {
  const values = table.rows
    .slice(1)
    .map((row) => row.cells[column]?.text.trim() ?? "")
    .filter((value) => !/^[-–—]?$/u.test(value));
  return values.length > 0 && values.every((value) => amount.test(value.replace(/[()[\]]/gu, "")));
}
