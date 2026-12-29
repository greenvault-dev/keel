import { numericColumn } from "@keel-kit/documents";
import {
  DOMParser,
  DOMSerializer,
  Fragment,
  type ResolvedPos,
  type Node as RichNode,
  type Slice,
} from "prosemirror-model";
import {
  AllSelection,
  type EditorState,
  Plugin,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import {
  addRowAfter,
  CellSelection,
  cellAround,
  deleteRow,
  goToNextCell,
  inSameTable,
  nextCell,
  selectedRect,
  TableMap,
  tableEditing,
} from "prosemirror-tables";
import { Decoration, type EditorView } from "prosemirror-view";
import { decodeBlock, schema } from "./editor-document.ts";

/** Selecting cells with the mouse. The library's repair step is left out: it cuts a selection that
 * ends at the start of a cell down to its first paragraph, and broken tables never get in here. */
export function cellSelection(): Plugin {
  const { appendTransaction: _, ...spec } = tableEditing().spec;
  return new Plugin(spec);
}

/** The one cell that holds the whole selection. */
export function selectedCell(selection: Selection): RichNode | undefined {
  if (selection instanceof CellSelection)
    return selection.ranges.length === 1
      ? (selection.$anchorCell.nodeAfter ?? undefined)
      : undefined;
  const { $from, $to } = selection;
  return $from.sameParent($to) && $from.parent.type.name === "cell" ? $from.parent : undefined;
}
function headCell(selection: Selection) {
  if (selection instanceof CellSelection) return selection.$headCell;
  return selectedCell(selection) ? cellAround(selection.$head) : null;
}

/** A selection that starts in one cell and ends in another covers both cells whole. */
export function wholeCells(selection: Selection): Selection {
  if (!(selection instanceof TextSelection) || selection.$from.sameParent(selection.$to))
    return selection;
  const $anchor = cellAround(selection.$anchor),
    $head = cellAround(selection.$head);
  return $anchor && $head && inSameTable($anchor, $head)
    ? new CellSelection($anchor, $head)
    : selection;
}

const WORDS = /[-−+]?[\p{L}\p{N}]+(?:[.,:’'/-][\p{L}\p{N}]+)*%?/gu;
/** Select the word or number at a position inside a cell, or the nearest one to it. */
export function selectWord(tr: Transaction, position: number): Transaction {
  const $at = tr.doc.resolve(position);
  const start = $at.start(),
    offset = $at.parentOffset;
  const away = ({ index, 0: word }: RegExpExecArray) =>
    Math.max(index - offset, offset - index - word.length, 0);
  const [near] = [...$at.parent.textContent.matchAll(WORDS)].toSorted((a, b) => away(a) - away(b));
  const from = start + (near?.index ?? 0);
  return tr.setSelection(TextSelection.create(tr.doc, from, from + (near?.[0].length ?? 0)));
}
export function selectCell(tr: Transaction, position: number): Transaction {
  const $cell = cellAround(tr.doc.resolve(position));
  return $cell ? tr.setSelection(new CellSelection($cell)) : tr;
}

// A plain deletion across the edge of a table would merge cells with their surroundings.
function crossesTable({ $from, $to }: Selection) {
  return !$from.sameParent($to) && !!(cellAround($from) || cellAround($to));
}

/** Empty the selected cells, or remove a selection that reaches into a table. A table keeps its
 * rows and columns. Undefined when an ordinary deletion is safe. */
export function erase(state: EditorState): Transaction | undefined {
  const { doc, selection, tr } = state;
  if (selection instanceof CellSelection) {
    selection.forEachCell((cell, pos) => {
      if (cell.content.size)
        tr.delete(tr.mapping.map(pos + 1), tr.mapping.map(pos + cell.nodeSize - 1));
    });
    return tr;
  }
  if (selection instanceof AllSelection || !crossesTable(selection)) return undefined;
  const { from, to } = selection;
  const removed: [number, number][] = [];
  doc.forEach((block, start) => {
    const end = start + block.nodeSize;
    if (end <= from || start >= to) return;
    if (start >= from && end <= to) removed.push([start, end]);
    else
      doc.nodesBetween(Math.max(start, from), Math.min(end, to), (node, pos) => {
        if (!node.isTextblock) return true;
        const text: [number, number] = [
          Math.max(from, pos + 1),
          Math.min(to, pos + node.nodeSize - 1),
        ];
        if (text[0] < text[1]) removed.push(text);
        return false;
      });
  });
  for (const [start, end] of removed.toReversed()) tr.delete(start, end);
  return tr.setSelection(Selection.near(tr.doc.resolve(from)));
}

/** Typing over several cells empties them and starts in the first one. */
export function typeOver(state: EditorState, text: string): Transaction | undefined {
  const { selection } = state;
  if (selectedCell(selection)) return undefined;
  const tr = erase(state);
  if (tr && selection instanceof CellSelection)
    tr.setSelection(
      TextSelection.create(
        tr.doc,
        tr.mapping.map(Math.min(...selection.ranges.map((r) => r.$from.pos)), -1),
      ),
    );
  return tr?.insertText(text);
}

/** Rows become lines and cells are separated by tabs, as a spreadsheet expects. */
export function plainText(content: Fragment): string {
  let text = "",
    previous: RichNode | undefined;
  content.forEach((node) => {
    const row = node.type.name === "row";
    if (previous?.isBlock) text += row ? "\n" : "\n\n";
    text += row
      ? node.content.content.map((cell) => cell.textContent).join("\t")
      : node.isTextblock || node.isText
        ? node.textContent
        : plainText(node.content);
    previous = node;
  });
  return text;
}

/** One selected cell is copied as its text. Pasting it elsewhere must not start a new table. */
export function copied(slice: Slice, { state }: EditorView): Slice {
  const { selection } = state;
  const cell = selection instanceof CellSelection && selectedCell(selection);
  return cell ? cell.slice(0) : slice;
}
export function selectedText({ doc, selection }: EditorState): string {
  if (selection instanceof CellSelection) return plainText(selection.content().content);
  return plainText(doc.slice(selection.from, selection.to).content);
}

export type Grid = Fragment[][];
const line = (text: string) => (text.trim() ? Fragment.from(schema.text(text)) : Fragment.empty);

// A cell holds one line. Blocks and line breaks inside it become spaces.
function oneLine(content: Fragment): Fragment {
  const runs: RichNode[] = [];
  content.descendants((node) => {
    if (node.isTextblock && node.content.size && runs.length) runs.push(schema.text(" "));
    const text = node.text?.replace(/\s*[\r\n]+\s*/g, " ");
    if (text) runs.push(schema.text(text, node.marks));
  });
  return runs.some((run) => run.textContent.trim()) ? Fragment.from(runs) : Fragment.empty;
}

const clipboard = DOMParser.fromSchema(schema);
const readLine = (element: Element, exact: boolean) =>
  oneLine(clipboard.parse(element, { preserveWhitespace: exact }).content);

// A cell that spans others leaves the places it covers empty, so every row is equally long.
function readTable(table: HTMLTableElement, exact: boolean): Grid {
  const grid: Grid = Array.from(table.rows, () => []);
  for (const [y, row] of [...table.rows].entries()) {
    let x = 0;
    for (const cell of row.cells) {
      while (grid[y]?.[x]) x++;
      const value = readLine(cell, exact);
      const down = cell.rowSpan || grid.length;
      for (const [i, covered] of grid.slice(y, y + down).entries())
        for (let j = 0; j < cell.colSpan; j++) covered[x + j] = i || j ? Fragment.empty : value;
    }
  }
  const width = Math.max(0, ...grid.map((row) => row.length));
  return grid.map((row) => Array.from({ length: width }, (_, x) => row[x] ?? Fragment.empty));
}

function readPage(html: string) {
  const { body } = new globalThis.DOMParser().parseFromString(html, "text/html");
  return {
    body,
    tables: [...body.querySelectorAll("table")].filter((t) => !t.parentElement?.closest("table")),
    // The editor writes this into what it copies itself. Its spaces are meant as they are.
    own: !!body.querySelector("[data-pm-slice]"),
  };
}

/** Values for cells. Empty when the clipboard has no text.
 * Lines of plain text without tabs are rows only when there are several cells to fill. */
export function readGrid(text: string, html: string, several: boolean): Grid {
  if (html) {
    const { body, tables, own } = readPage(html);
    for (const element of body.querySelectorAll("style, script")) element.remove();
    const all = readLine(body, own);
    const grid = tables.flatMap((table) => readTable(table, own));
    for (const table of tables) table.remove();
    // Text beside a table makes the whole a passage, which goes into one cell.
    if (grid.length && !body.textContent.trim()) return grid;
    return all.size ? [[all]] : [];
  }
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (!lines.trim() && !lines.includes("\t")) return [];
  if (several || lines.includes("\t"))
    return lines.split("\n").map((row) => row.split("\t").map(line));
  return [[line(lines.replace(/^\n+|\n+$/g, "").replace(/\s*\n\s*/g, " "))]];
}

/** Tables from other programs hold paragraphs, spans and uneven rows. A report table does not. */
export function plainTables(html: string): string {
  const { body, tables, own } = readPage(html);
  if (own || !tables.length) return html;
  const write = DOMSerializer.fromSchema(schema);
  for (const table of tables) {
    const plain = table.ownerDocument.createElement("table");
    for (const values of readTable(table, false)) {
      const row = plain.insertRow();
      for (const value of values) write.serializeFragment(value, {}, row.insertCell());
    }
    table.replaceWith(plain);
  }
  return body.innerHTML;
}

/** Fill existing cells from the first selected one. `lost` counts the values that had no cell. */
export function fill(state: EditorState, grid: Grid): { tr: Transaction; lost: number } {
  const { selection, tr } = state;
  const [first] = grid;
  if (grid.length === 1 && first?.length === 1 && first[0]) {
    const [value] = first;
    if (selection instanceof CellSelection)
      selection.forEachCell((cell, pos) =>
        tr.replaceWith(tr.mapping.map(pos + 1), tr.mapping.map(pos + cell.nodeSize - 1), value),
      );
    else {
      const start = tr.steps.length;
      tr.replaceWith(selection.from, selection.to, value);
      tr.setSelection(TextSelection.create(tr.doc, tr.mapping.slice(start).map(selection.to)));
    }
    return { tr, lost: 0 };
  }
  const { map, table, tableStart, top, left } = selectedRect(state);
  let lost = 0,
    last = 0;
  for (const [y, row] of grid.entries())
    for (const [x, value] of row.entries()) {
      const pos =
        top + y < map.height && left + x < map.width
          ? map.map[(top + y) * map.width + left + x]
          : undefined;
      const cell = pos === undefined ? null : table.nodeAt(pos);
      if (pos === undefined || !cell) {
        lost++;
        continue;
      }
      const from = tableStart + pos;
      last = Math.max(last, from);
      tr.replaceWith(tr.mapping.map(from + 1), tr.mapping.map(from + cell.nodeSize - 1), value);
    }
  const start = tableStart + (map.map[top * map.width + left] ?? 0);
  // Text in earlier cells moved the later ones.
  const moved = (pos: number) => cellAround(tr.doc.resolve(tr.mapping.map(pos + 1, -1)));
  const $start = moved(start),
    $last = moved(last);
  if ($start && $last) tr.setSelection(new CellSelection($start, $last));
  return { tr, lost };
}

function leaveTable({ doc, tr }: EditorState, $cell: ResolvedPos, direction: number) {
  const outside = Selection.findFrom(
    doc.resolve(direction < 0 ? $cell.before(-1) : $cell.after(-1)),
    direction,
    true,
  );
  return outside && tr.setSelection(outside).scrollIntoView();
}

const ARROWS = {
  ArrowUp: ["vert", -1, "up"],
  ArrowDown: ["vert", 1, "down"],
  ArrowLeft: ["horiz", -1, "left"],
  ArrowRight: ["horiz", 1, "right"],
} as const;

/** Keys that mean something else in a table. True when the key is spent. `beyond` goes on where the report ends
 * with the table or starts with it. */
export function tableKey(
  view: EditorView,
  e: KeyboardEvent,
  beyond: (direction: number) => void,
): boolean {
  const { state } = view;
  const { selection } = state;
  const { $from } = selection;
  const deleting = e.key === "Backspace" || e.key === "Delete";
  if (deleting) {
    const tr = erase(state);
    if (tr) {
      view.dispatch(tr.scrollIntoView());
      return true;
    }
  }
  const $cell = headCell(selection);
  if (!$cell) {
    if (!deleting || !selection.empty || !$from.parent.isTextblock) return false;
    // Beside a table there is nothing to join, so the next cell is selected instead.
    const back = e.key === "Backspace";
    if ($from.parentOffset !== (back ? 0 : $from.parent.content.size)) return false;
    const edge = back ? $from.before() : $from.after();
    const beside = back ? state.doc.resolve(edge).nodeBefore : state.doc.resolve(edge).nodeAfter;
    if (beside?.type.name !== "table") return false;
    const tr = state.tr;
    if (!$from.parent.content.size) tr.delete($from.before(), $from.after());
    const near = Selection.near(tr.doc.resolve(tr.mapping.map(edge)), back ? -1 : 1);
    view.dispatch(selectCell(tr, near.head).scrollIntoView());
    return true;
  }
  const whole = selection instanceof CellSelection;
  // Joining two cells is not an edit a report can hold.
  if (deleting)
    return (
      selection.empty &&
      $from.parentOffset === (e.key === "Backspace" ? 0 : $from.parent.content.size)
    );
  const edit = (tr: Transaction | null) => {
    if (tr) view.dispatch(tr);
    return true;
  };
  // The first press takes the cell, and the next one the whole report.
  if (!whole && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a")
    return edit(selectCell(state.tr, $from.pos));
  if (e.key === "Enter")
    return edit(
      whole
        ? state.tr
            .setSelection(TextSelection.create(state.doc, selection.$to.pos))
            .setMeta(EDIT, true)
        : selectCell(state.tr, selection.head),
    );
  if (e.key === "Escape") return !whole && edit(selectCell(state.tr, selection.head));
  if (e.key === "Tab")
    return goToNextCell(e.shiftKey ? -1 : 1)(state, (tr) =>
      edit(selectCell(tr, tr.selection.head)),
    );
  const arrow = Object.entries(ARROWS).find(([name]) => name === e.key)?.[1];
  if (!arrow || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return false;
  const [axis, direction, edge] = arrow;
  if (!whole && (!view.endOfTextblock(edge) || (axis === "horiz" && !selection.empty)))
    return false;
  const $next = nextCell($cell, axis, direction);
  if ($next) return edit(selectCell(state.tr, $next.pos + 1).scrollIntoView());
  if (
    axis === "horiz" &&
    goToNextCell(direction)(state, (tr) => edit(selectCell(tr, tr.selection.head)))
  )
    return true;
  const out = leaveTable(state, $cell, direction);
  if (!out) beyond(direction);
  return edit(out);
}
/** Marks the transaction that starts editing inside a cell. */
export const EDIT = "keel-edit-cell";

export function insertRow(state: EditorState, dispatch: (tr: Transaction) => void): void {
  const { bottom, tableStart, map } = selectedRect(state);
  addRowAfter(state, (tr) => {
    const table = tr.doc.nodeAt(tableStart - 1);
    const pos = table && TableMap.get(table).map[bottom * map.width];
    if (typeof pos === "number") selectCell(tr, tableStart + pos + 1);
    dispatch(tr.scrollIntoView());
  });
}
/** The selected rows with a line of text each, and whether the table would keep a row. */
export function selectedRows(state: EditorState): { rows: RichNode[]; removable: boolean } {
  const { table, top, bottom } = selectedRect(state);
  return {
    rows: table.content.content.slice(top, bottom),
    removable: bottom - top < table.childCount,
  };
}
export function removeRows(state: EditorState, dispatch: (tr: Transaction) => void): void {
  const { top, left, tableStart, map } = selectedRect(state);
  deleteRow(state, (tr) => {
    const table = tr.doc.nodeAt(tableStart - 1);
    const pos =
      table && TableMap.get(table).map[Math.min(top, table.childCount - 1) * map.width + left];
    if (typeof pos === "number") selectCell(tr, tableStart + pos + 1);
    dispatch(tr);
  });
}

const numeric = new WeakMap<RichNode, readonly boolean[]>();
/** Which columns hold numbers. A table that did not change is not read again for each caret movement. */
function numericColumns(table: RichNode) {
  const known = numeric.get(table);
  if (known) return known;
  const block = decodeBlock(table);
  const columns =
    block.kind === "table"
      ? (block.rows[0]?.cells.map((_, i) => numericColumn(block, i)) ?? [])
      : [];
  numeric.set(table, columns);
  return columns;
}

export function describeTables(
  { doc, selection }: EditorState,
  editable: boolean,
  editing: string | undefined,
): Decoration[] {
  const names: Decoration[] = [];
  const chosen = new Set<number>();
  if (selection instanceof CellSelection) selection.forEachCell((_, pos) => chosen.add(pos));
  else if (selection.empty) {
    // A caret on its way in or out of a cell counts as selecting it.
    const $cell = editable ? headCell(selection) : null;
    if ($cell) chosen.add($cell.pos);
  }
  doc.forEach((table, start) => {
    if (table.type.name !== "table") return;
    const headings = table.firstChild;
    const numbers = numericColumns(table);
    table.forEach((row, offset, i) => {
      row.forEach((cell, position, j) => {
        const from = start + offset + position + 2;
        const name = [i > 0 ? row.firstChild?.textContent : "", headings?.child(j).textContent]
          .filter(Boolean)
          .join(" · ");
        names.push(
          Decoration.node(from, from + cell.nodeSize, {
            role: !i ? "columnheader" : !j ? "rowheader" : "cell",
            "aria-label": name,
            ...(numbers[j] && { "data-numeric": "true" }),
            ...(editable && { "data-editable": "true" }),
            ...(cell.attrs.id === editing
              ? { "data-editing": "true" }
              : chosen.has(from) && { "data-selected": "true", "aria-selected": "true" }),
          }),
        );
      });
    });
  });
  return names;
}
