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

/** Without a heading, a sentence or a table. */
export function isBlank({ blocks }: Pick<Report, "blocks">): boolean {
  return blocks.every((block) => block.kind !== "table" && !block.text.trim());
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
      ? [b.id, b.kind, b.rows.map((row) => [row.id, row.cells.map((c) => c.id)])]
      : [b.id, b.kind],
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
  return merged.length ? { blocks: merged } : null;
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
/** Where a sentence stands after its text was edited: the words of it that are left, with the new ones beside them
 * in the same sentence, or else whatever took its place. Null when it is gone. */
export function moveSentence(
  was: string,
  now: string,
  range: Pick<TextRange, "from" | "to">,
): Pick<TextRange, "from" | "to"> | null {
  // Sentences that stay the same are out of the question, however much their words are like those of this one.
  const [own, list] = [sentenceList(was), sentenceList(now)];
  const pairs = pairWords(own, list);
  const kept = own.flatMap((old, i) => (pairs[i] ? [{ old, now: pairs[i] }] : []));
  const same = kept.find(({ old }) => old.from === range.from && old.to === range.to);
  // Its words may also stand in another place of the paragraph now.
  const quote = was.slice(range.from, range.to);
  const place = same?.now ?? list.find((s) => s.text === quote && !pairs.includes(s));
  if (place) return { from: place.from, to: place.to };
  // Without a space before it, its first word is one with the last word of the sentence before.
  const rest = was.slice(0, range.from) + was.slice(range.to);
  if (rest.replace(/\s+/gu, "") === now.replace(/\s+/gu, "")) return null;
  const before = kept.findLast(({ old }) => old.to <= range.from);
  const behind = kept.find(({ old }) => old.from >= range.to);
  const start = before?.old.to ?? 0;
  const shift = before?.now.to ?? 0;
  const left = moveWords(was.slice(start, behind?.old.from), now.slice(shift, behind?.now.from), {
    from: range.from - start,
    to: range.to - start,
  });
  return left && { from: left.from + shift, to: left.to + shift };
}
function moveWords(was: string, now: string, range: Pick<TextRange, "from" | "to">) {
  // As many sentences as before are the same ones in order, however alike the words of two of them are.
  const [old, next] = [sentencesIn(was), sentencesIn(now)];
  const same = old.findIndex(({ from, to }) => from === range.from && to === range.to);
  if (old.length === next.length && next[same]) return next[same];
  const own = wordList(was);
  const list = wordList(now);
  const pairs = pairWords(own, list);
  const [before, left, behind]: [Word[], Word[], Word[]] = [[], [], []];
  for (const [i, word] of own.entries()) {
    const pair = pairs[i];
    if (pair) (word.to <= range.from ? before : word.from >= range.to ? behind : left).push(pair);
  }
  const [first, last] = [left[0], left.at(-1)];
  if (!first || !last) return placeOf(was, now, range);
  const around = sentencesIn(now).filter((s) => s.from < last.to && s.to > first.from);
  const from = Math.max(before.at(-1)?.to ?? 0, around[0]?.from ?? 0);
  const to = Math.min(behind[0]?.from ?? now.length, around.at(-1)?.to ?? now.length);
  const kept = list.filter((word) => word.from >= from && word.to <= to);
  return { from: kept[0]?.from ?? first.from, to: kept.at(-1)?.to ?? last.to };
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
