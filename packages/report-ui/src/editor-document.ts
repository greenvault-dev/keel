import type { Block, Cell, Mark, Report, TextRange } from "@keel-kit/documents";
import { READING_KEY_ATTRIBUTE } from "@keel-kit/ui-contracts";
import {
  type Fragment,
  type NodeSpec,
  type ResolvedPos,
  type Node as RichNode,
  Schema,
  Slice,
} from "prosemirror-model";
import { type EditorState, Selection, TextSelection, type Transaction } from "prosemirror-state";
import { CellSelection, cellAround, inSameTable } from "prosemirror-tables";
import { ReplaceStep } from "prosemirror-transform";

const attrs = { id: { default: null } };
const identity = (n: RichNode) => ({
  "data-report-id": String(n.attrs.id),
  ...(n.isTextblock && { [READING_KEY_ATTRIBUTE]: String(n.attrs.id) }),
  class: "ui-report-" + n.type.name,
});
const textSpec = (tag: string): NodeSpec => ({
  attrs,
  group: "block",
  content: "text*",
  parseDOM: [{ tag }],
  toDOM: (n) => [tag, identity(n), 0],
});
export const schema: Schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: textSpec("p"),
    heading: { ...textSpec("h2"), parseDOM: [{ tag: "h1" }, { tag: "h2" }, { tag: "h3" }] },
    table: {
      group: "block",
      attrs,
      tableRole: "table",
      content: "row+",
      isolating: true,
      parseDOM: [{ tag: "table" }],
      toDOM: (n) => ["table", identity(n), ["tbody", 0]],
    },
    row: {
      attrs,
      tableRole: "row",
      content: "cell+",
      parseDOM: [{ tag: "tr" }],
      toDOM: (n) => ["tr", identity(n), 0],
    },
    cell: {
      attrs: {
        ...attrs,
        colspan: { default: 1 },
        rowspan: { default: 1 },
        colwidth: { default: null },
      },
      tableRole: "cell",
      content: "text*",
      isolating: true,
      parseDOM: [{ tag: "td" }, { tag: "th" }],
      toDOM: (n) => ["td", identity(n), 0],
    },
    text: { group: "inline" },
  },
  marks: {
    strong: { parseDOM: [{ tag: "strong" }, { tag: "b" }], toDOM: () => ["strong", 0] },
    em: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] },
  },
});
function textContent({ text, marks }: Cell) {
  const edges = [...new Set([0, ...marks.flatMap((m) => [m.from, m.to]), text.length])].toSorted(
    (a, b) => a - b,
  );
  const runs: RichNode[] = [];
  let from = 0;
  for (const to of edges) {
    if (to > from)
      runs.push(
        schema.text(
          text.slice(from, to),
          marks.filter((m) => m.from <= from && m.to >= to).map((m) => schema.mark(m.kind)),
        ),
      );
    from = to;
  }
  return runs;
}
export function encode(r: Report): RichNode {
  return schema.node(
    "doc",
    null,
    r.blocks.map((b) =>
      b.kind === "table"
        ? schema.node(
            "table",
            { id: b.id },
            b.rows.map((row) =>
              schema.node(
                "row",
                { id: row.id },
                row.cells.map((c) => schema.node("cell", { id: c.id }, textContent(c))),
              ),
            ),
          )
        : schema.node(b.kind, { id: b.id }, textContent(b)),
    ),
  );
}
function readText(n: RichNode): Cell {
  const marks: Mark[] = [];
  n.forEach((child, from) => {
    for (const mark of child.marks) {
      const kind = mark.type.name === "strong" ? "strong" : "em";
      const last = marks.find((m) => m.kind === kind && m.to === from);
      if (last) last.to += child.nodeSize;
      else marks.push({ kind, from, to: from + child.nodeSize });
    }
  });
  return { id: String(n.attrs.id), text: n.textContent, marks };
}
export function decodeBlock(n: RichNode): Block {
  if (n.type.name !== "table")
    return { ...readText(n), kind: n.type.name === "heading" ? "heading" : "paragraph" };
  return {
    id: String(n.attrs.id),
    kind: "table",
    rows: n.content.content.map((row) => ({
      id: String(row.attrs.id),
      cells: row.content.content.map(readText),
    })),
  };
}
export function decode(doc: RichNode): Report {
  return { blocks: doc.content.content.map(decodeBlock) };
}
/** Where the text of a paragraph, heading or cell starts. */
function textStart(parent: RichNode, id: string, offset = 0): number | undefined {
  let found: number | undefined;
  for (let i = 0, pos = offset; found === undefined && i < parent.childCount; i++) {
    const node = parent.child(i);
    if (!node.isTextblock) found = textStart(node, id, pos + 1);
    else if (node.attrs.id === id) found = pos + 1;
    pos += node.nodeSize;
  }
  return found;
}
/** Where a stored range sits in the open document. */
export function positions(
  doc: RichNode,
  range: TextRange,
): { from: number; to: number } | undefined {
  const start = textStart(doc, range.id);
  if (start === undefined || range.from < 0 || range.to < range.from) return undefined;
  return range.to > doc.resolve(start).parent.content.size
    ? undefined
    : { from: start + range.from, to: start + range.to };
}
export function rangeAt(doc: RichNode, from: number, to: number): TextRange | null {
  if (from > to) return null;
  const a = doc.resolve(from),
    b = doc.resolve(to);
  return a.sameParent(b) && a.parent.isTextblock
    ? { id: String(a.parent.attrs.id), from: a.parentOffset, to: b.parentOffset }
    : null;
}

/** Above this many compared pairs, everything between the first and last difference is replaced at once. */
const COMPARE_LIMIT = 1_000_000;

interface Unit {
  key: string;
  size: number;
  node?: RichNode;
}
// Text is compared by words and everything else by its stable identity.
function units(parent: RichNode): Unit[] {
  const found: Unit[] = [];
  parent.forEach((node) => {
    if (node.isText) {
      const style = node.marks.map((m) => m.type.name).join();
      for (const part of node.text?.match(/\s+|\S+/g) ?? [])
        found.push({ key: style + ":" + part, size: part.length });
    } else
      found.push({
        key: String(node.attrs.id) + (node.isTextblock ? "" : ":" + node.type.name),
        size: node.nodeSize,
        node,
      });
  });
  return found;
}

/** Index pairs of the units both sides share, in order. */
function shared(a: readonly Unit[], b: readonly Unit[]): [number, number][] {
  let start = 0,
    end = 0;
  const shorter = Math.min(a.length, b.length);
  while (start < shorter && a[start]?.key === b[start]?.key) start++;
  while (end < shorter - start && a[a.length - 1 - end]?.key === b[b.length - 1 - end]?.key) end++;
  const pairs: [number, number][] = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  const rows = a.length - end - start,
    width = b.length - end - start + 1;
  if (rows > 0 && width > 1 && rows * width <= COMPARE_LIMIT) {
    // Longest common sequence of the remaining units.
    const best = new Uint32Array((rows + 1) * width);
    const at = (i: number, j: number) => best[i * width + j] ?? 0;
    const same = (i: number, j: number) => a[start + i]?.key === b[start + j]?.key;
    for (let i = rows - 1; i >= 0; i--)
      for (let j = width - 2; j >= 0; j--)
        best[i * width + j] = same(i, j)
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    for (let i = 0, j = 0; i < rows && j < width - 1; )
      if (same(i, j)) pairs.push([start + i++, start + j++]);
      else if (at(i + 1, j) >= at(i, j + 1)) i++;
      else j++;
  }
  for (let i = end; i > 0; i--) pairs.push([a.length - i, b.length - i]);
  return pairs;
}

/** Leave out what both sides start and end with, so a caret or an undo step inside a word that
 * changed elsewhere keeps its place. */
function narrow(before: Fragment, after: Fragment) {
  const start = before.findDiffStart(after) ?? 0;
  const { a, b } = before.findDiffEnd(after) ?? { a: before.size, b: after.size };
  const overlap = Math.max(0, start - Math.min(a, b));
  return { start, before: before.size - a - overlap, after: after.size - b - overlap };
}

// Work backwards so earlier positions stay valid.
function patch(tr: Transaction, start: number, before: RichNode, after: RichNode) {
  const old = units(before),
    next = units(after);
  let i = old.length,
    j = next.length,
    oldEnd = before.content.size,
    nextEnd = after.content.size;
  for (const [a, b] of [[-1, -1] as [number, number], ...shared(old, next)].toReversed()) {
    let from = oldEnd,
      nextFrom = nextEnd;
    while (--i > a) from -= old[i]?.size ?? 0;
    while (--j > b) nextFrom -= next[j]?.size ?? 0;
    if (from < oldEnd || nextFrom < nextEnd) {
      const added = after.content.cut(nextFrom, nextEnd);
      const same = before.isTextblock
        ? narrow(before.content.cut(from, oldEnd), added)
        : { start: 0, before: 0, after: 0 };
      tr.step(
        new ReplaceStep(
          start + from + same.start,
          start + oldEnd - same.before,
          new Slice(added.cut(same.start, added.size - same.after), 0, 0),
        ),
      );
    }
    oldEnd = from - (old[a]?.size ?? 0);
    nextEnd = nextFrom - (next[b]?.size ?? 0);
    const one = old[a]?.node,
      two = next[b]?.node;
    if (!one || !two || one.eq(two)) continue;
    patch(tr, start + oldEnd + 1, one, two);
    if (!one.hasMarkup(two.type, two.attrs)) tr.setNodeMarkup(start + oldEnd, two.type, two.attrs);
  }
}

// When the text under the caret is gone, the caret goes to the nearest paragraph. Going to a table
// cell instead would turn the author's next words into part of a figure.
function nearestParagraph(doc: RichNode, position: number) {
  let place: number | undefined;
  const distance = (pos: number | undefined) =>
    pos === undefined ? Infinity : Math.abs(pos - position);
  doc.forEach((block, start) => {
    if (!block.isTextblock) return;
    const edge = start < position ? start + 1 + block.content.size : start + 1;
    if (distance(edge) <= distance(place)) place = edge;
  });
  return place === undefined
    ? Selection.near(doc.resolve(position), -1)
    : TextSelection.create(doc, place);
}

/** Text that arrives beside the caret stays beside it. A caret in a replaced word goes behind it. */
function caretAfter(tr: Transaction, caret: number) {
  let position = caret;
  for (const map of tr.mapping.maps) {
    let end: number | undefined;
    map.forEach((from, to, _, newEnd) => {
      if (position > from && position <= to) end = newEnd;
    });
    position = end ?? map.map(position, -1);
  }
  return position;
}

/** The same place in the same text, also when its block or row moved elsewhere. */
function follow(tr: Transaction, { parent, parentOffset }: ResolvedPos, mapped: number) {
  const id = String(parent.attrs.id);
  if (tr.doc.resolve(mapped).parent.attrs.id === id) return mapped;
  const start = textStart(tr.doc, id);
  return start === undefined
    ? undefined
    : start + Math.min(parentOffset, tr.doc.resolve(start).parent.content.size);
}

function followSelection(tr: Transaction, { doc, selection }: EditorState): Selection | undefined {
  if (selection instanceof CellSelection) {
    const [$anchor, $head] = [selection.$anchorCell, selection.$headCell].map(({ pos }) => {
      const at = follow(tr, doc.resolve(pos + 1), tr.mapping.map(pos + 1, -1));
      return at === undefined ? null : cellAround(tr.doc.resolve(at));
    });
    return $anchor && $head && inSameTable($anchor, $head)
      ? new CellSelection($anchor, $head)
      : undefined;
  }
  if (!(selection instanceof TextSelection)) return tr.selection;
  const { $from, $to, empty } = selection;
  // Text that arrives at an edge stays outside the selection.
  const from = follow(tr, $from, empty ? caretAfter(tr, $from.pos) : tr.mapping.map($from.pos, 1));
  let to = empty ? from : follow(tr, $to, tr.mapping.map($to.pos, -1));
  if (from === undefined || to === undefined) return undefined;
  if ($from.sameParent($to)) to = Math.max(from, to);
  return selection.anchor > selection.head
    ? TextSelection.create(tr.doc, to, from)
    : TextSelection.create(tr.doc, from, to);
}

/** The smallest edit that turns the open text into the given one. The author's selection, scroll
 * position and undo history survive it, and undo never takes it back. */
export function outsideEdit(state: EditorState, doc: RichNode): Transaction | undefined {
  if (state.doc.eq(doc)) return undefined;
  let tr = state.tr;
  patch(tr, 0, state.doc, doc);
  if (!tr.doc.eq(doc)) tr = state.tr.replaceWith(0, state.doc.content.size, doc.content);
  tr.setSelection(
    followSelection(tr, state) ??
      nearestParagraph(tr.doc, tr.mapping.map(state.selection.from, -1)),
  );
  return tr.setMeta("addToHistory", false);
}

/** The blocks and rows that an edit brings in, by identity. */
export function arrivals(tr: Transaction): Set<string> {
  const found = new Set<string>();
  for (const step of tr.steps)
    if (step instanceof ReplaceStep)
      step.slice.content.descendants((node) => {
        if (!node.isText) found.add(String(node.attrs.id));
      });
  return found;
}

/** Undo and redo replace a whole stretch of text, with any block or row that someone else has put
 * into it meanwhile. Those go back behind the neighbour they had, once. */
export function keepOthers(
  before: Report,
  after: Report,
  others: ReadonlySet<string>,
  copies: ReadonlySet<string>,
): Report {
  const weave = <T extends { id: string }>(was: readonly T[], now: readonly T[]) => {
    const next = now.filter(({ id }) => !copies.has(id));
    for (const [i, item] of was.entries()) {
      if (!others.has(item.id) || next.some(({ id }) => id === item.id)) continue;
      const neighbour = was.slice(0, i).findLast((a) => next.some((b) => b.id === a.id));
      next.splice(next.findIndex(({ id }) => id === neighbour?.id) + 1, 0, item);
    }
    return next;
  };
  const old = new Map(before.blocks.map((b) => [b.id, b]));
  return {
    blocks: weave(before.blocks, after.blocks).map((block) => {
      const was = old.get(block.id);
      return block.kind === "table" && was?.kind === "table"
        ? { ...block, rows: weave(was.rows, block.rows) }
        : block;
    }),
  };
}
