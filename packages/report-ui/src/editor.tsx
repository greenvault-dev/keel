import { jsonEqual } from "@keel-kit/base";
import { useLabel } from "@keel-kit/copy/react";
import type { Block, Cell, CommentMapping, Mark, Report, TextRange } from "@keel-kit/documents";
import type { StructuredEditorProps } from "@keel-kit/ui-contracts";
import { history, redo, undo } from "prosemirror-history";
import { type NodeSpec, type Node as RichNode, Schema } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { goToNextCell } from "prosemirror-tables";
import { canJoin, canSplit } from "prosemirror-transform";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { createElement, type ReactElement, useLayoutEffect, useRef } from "react";

export type ReportEditorProps = StructuredEditorProps<Report, TextRange, CommentMapping>;
const attrs = { id: { default: null } };
const identity = (n: RichNode) => ({
  "data-report-id": String(n.attrs.id),
  ...(n.isTextblock && { "data-reading-key": String(n.attrs.id) }),
  class: "ui-report-" + n.type.name,
});
const textSpec = (tag: string): NodeSpec => ({
  attrs,
  group: "block",
  content: "text*",
  parseDOM: [{ tag }],
  toDOM: (n) => [tag, identity(n), 0],
});
const schema = new Schema({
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
function encode(r: Report) {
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
function decode(doc: RichNode): Report {
  return {
    blocks: doc.content.content.map(
      (n): Block =>
        n.type.name === "table"
          ? {
              id: String(n.attrs.id),
              kind: "table",
              rows: n.content.content.map((row) => ({
                id: String(row.attrs.id),
                cells: row.content.content.map(readText),
              })),
            }
          : { ...readText(n), kind: n.type.name === "heading" ? "heading" : "paragraph" },
    ),
  };
}
function location(doc: RichNode, r: TextRange) {
  let start: number | undefined;
  doc.descendants((node, pos) => {
    if (
      node.isTextblock &&
      node.attrs.id === r.id &&
      r.from >= 0 &&
      r.to >= r.from &&
      r.to <= node.content.size
    )
      start = pos + 1;
  });
  return start;
}
function rangeAt(doc: RichNode, from: number, to: number): TextRange | null {
  if (from > to) return null;
  const a = doc.resolve(from),
    b = doc.resolve(to);
  return a.sameParent(b) && a.parent.isTextblock
    ? { id: String(a.parent.attrs.id), from: a.parentOffset, to: b.parentOffset }
    : null;
}
function remap(tr: Transaction, r: TextRange | null) {
  if (!r) return null;
  const start = location(tr.before, r);
  if (start === undefined) return null;
  const left = tr.mapping.mapResult(start + r.from, 1),
    right = tr.mapping.mapResult(start + r.to, -1);
  if (left.deletedAcross || right.deletedAcross || left.pos >= right.pos) return null;
  return rangeAt(tr.doc, left.pos, right.pos);
}
function freshState(doc: RichNode, range: TextRange | undefined) {
  // History belongs to this editor session. A replaced document starts its own stack.
  return select(EditorState.create({ doc, plugins: [history()] }), range);
}
function select(state: EditorState, r: TextRange | undefined) {
  if (!r) return state;
  const start = location(state.doc, r);
  return start === undefined
    ? state
    : state.apply(
        state.tr.setSelection(
          TextSelection.create(
            state.doc,
            start + (r.backward ? r.to : r.from),
            start + (r.backward ? r.from : r.to),
          ),
        ),
      );
}
function key(view: EditorView, e: KeyboardEvent) {
  if (!view.editable || view.composing || e.isComposing) return false;
  const { state } = view,
    { selection } = state;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z") {
    (e.shiftKey ? redo : undo)(state, view.dispatch);
    return true;
  }
  if (e.key === "Tab") return goToNextCell(e.shiftKey ? -1 : 1)(state, view.dispatch);
  const { $from, from, to } = selection;
  if ((e.metaKey || e.ctrlKey) && ["b", "i"].includes(e.key.toLowerCase())) {
    const kind = e.key.toLowerCase() === "b" ? "strong" : "em";
    const mark = schema.mark(kind);
    const tr = state.tr;
    if (selection.empty) {
      if (mark.isInSet(state.storedMarks ?? $from.marks())) tr.removeStoredMark(mark);
      else tr.addStoredMark(mark);
    } else if (state.doc.rangeHasMark(from, to, mark.type)) tr.removeMark(from, to, mark);
    else tr.addMark(from, to, mark);
    view.dispatch(tr);
    return true;
  }
  if (!$from.parent.isTextblock || $from.parent.type.name === "cell") return e.key === "Enter";
  if (e.key === "Enter") {
    const tr = state.tr.deleteSelection();
    if (canSplit(tr.doc, tr.selection.from))
      view.dispatch(tr.split(tr.selection.from).scrollIntoView());
    return true;
  }
  if (
    e.key === "Backspace" &&
    selection.empty &&
    $from.parentOffset === 0 &&
    canJoin(state.doc, $from.before())
  ) {
    view.dispatch(state.tr.join($from.before()).scrollIntoView());
    return true;
  }
  return false;
}
// Concurrent changes to distinct blocks can be combined without touching the composing block.
function reconcile(base: Report, local: Report, incoming: Report): Report | undefined {
  const blocks: Block[] = [];
  if (base.blocks.length !== local.blocks.length || base.blocks.length !== incoming.blocks.length)
    return undefined;
  for (const [i, b] of base.blocks.entries()) {
    const l = local.blocks[i],
      r = incoming.blocks[i];
    if (!l || !r || l.id !== b.id || r.id !== b.id) return undefined;
    if (jsonEqual(b, r) || jsonEqual(l, r)) blocks.push(l);
    else if (jsonEqual(b, l)) blocks.push(r);
    else return undefined;
  }
  return { blocks };
}
function describeTables({ doc }: EditorState) {
  const names: Decoration[] = [];
  doc.forEach((table, start) => {
    if (table.type.name !== "table") return;
    const headings = table.firstChild;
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
          }),
        );
      });
    });
  });
  return DecorationSet.create(doc, names);
}
function mount(root: HTMLElement, initial: ReportEditorProps, label: string) {
  let props = initial;
  let anchors = props.anchors;
  let composing: Report | undefined;
  let changed = false;
  let closed = false;
  const state = freshState(encode(props.value), props.selection);
  const editor = new EditorView(root, {
    state,
    decorations: describeTables,
    editable: () => !props.readOnly,
    attributes: () => ({
      class: "ui-report-input",
      "aria-label": label,
      "aria-multiline": "true",
      "aria-readonly": String(props.readOnly),
      role: "textbox",
      "data-report-editor": "",
    }),
    handleKeyDown: key,
    handleDOMEvents: {
      focus() {
        reportSelection();
        return false;
      },
      compositionstart() {
        composing ??= decode(editor.state.doc);
        return false;
      },
    },
    dispatchTransaction(tr) {
      if (tr.docChanged) {
        if (props.readOnly) return;
        // Refuse malformed pasted tables before rendering or publishing a partial row.
        if (
          tr.doc.content.content.some(
            (n) =>
              n.type.name === "table" &&
              n.content.content.some((row) => row.childCount !== n.firstChild?.childCount),
          )
        )
          return;
        const seen = new Set<string>();
        tr.doc.descendants((node, pos) => {
          if (node.isText) return;
          let id = String(node.attrs.id ?? "");
          if (!id || seen.has(id)) {
            id = props.nextId();
            tr.setNodeAttribute(pos, "id", id);
          }
          seen.add(id);
        });
        anchors = anchors.map((a) => ({ id: a.id, range: remap(tr, a.range) }));
      }
      editor.updateState(editor.state.apply(tr));
      if (tr.docChanged) {
        if (composing) changed = true;
        else props.onChange(decode(editor.state.doc), [...anchors]);
      }
      if (!composing && (tr.selectionSet || tr.docChanged)) reportSelection();
    },
  });
  // Listen after the view so its final DOM mutation flush runs before reconciliation.
  editor.dom.addEventListener("compositionend", finishComposition);
  function finishComposition() {
    queueMicrotask(() => {
      if (closed || !composing || editor.composing) return;
      const base = composing;
      composing = undefined;
      if (!changed) {
        sync();
        return;
      }
      changed = false;
      const local = decode(editor.state.doc);
      const merged = reconcile(base, local, props.value);
      if (!merged) {
        props.onConflict(local);
        return;
      }
      replace(merged);
      props.onChange(merged, [...anchors]);
      reportSelection();
    });
  }
  function reportSelection() {
    const { doc, selection } = editor.state;
    const range = rangeAt(doc, selection.from, selection.to);
    if (range)
      props.onSelection(selection.anchor > selection.head ? { ...range, backward: true } : range);
  }
  function replace(value: Report) {
    const doc = encode(value);
    if (editor.state.doc.eq(doc)) return;
    const { selection } = editor.state;
    const r = rangeAt(editor.state.doc, selection.from, selection.to);
    if (r && selection.anchor > selection.head) r.backward = true;
    editor.updateState(freshState(doc, r ?? props.selection));
  }
  function sync() {
    if (composing || editor.composing) return;
    replace(props.value);
    anchors = props.anchors;
  }
  if (props.focus) editor.focus();
  return {
    update(next: ReportEditorProps, text: string) {
      const previous = props;
      props = next;
      label = text;
      if (previous.readOnly !== next.readOnly || previous.label !== next.label) editor.setProps({});
      if (previous.value !== next.value || previous.anchors !== next.anchors) sync();
      // An explicit range jump can target the same comment twice. Keep initial
      // restoration separate so it still respects the saved reading position.
      const jump =
        !composing && next.selection && !editor.hasFocus() && next.selection !== previous.selection;
      if (jump) editor.updateState(select(editor.state, next.selection));
      if (next.focus && (!previous.focus || jump) && !editor.hasFocus()) {
        editor.focus();
        if (jump) editor.dispatch(editor.state.tr.scrollIntoView());
      }
    },
    close() {
      closed = true;
      editor.dom.removeEventListener("compositionend", finishComposition);
      editor.destroy();
    },
  };
}
export function ReportEditor(props: ReportEditorProps): ReactElement {
  const text = useLabel().text(props.label);
  const root = useRef<HTMLDivElement>(null);
  const binding = useRef<ReturnType<typeof mount> | undefined>(undefined);
  useLayoutEffect(() => {
    if (!root.current) return undefined;
    const connection = mount(root.current, props, text);
    binding.current = connection;
    return () => connection.close();
  }, []);
  useLayoutEffect(() => binding.current?.update(props, text));
  return createElement("div", { ref: root, className: "ui-report-editor" });
}
