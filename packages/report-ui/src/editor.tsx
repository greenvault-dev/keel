import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import {
  type CommentMapping,
  type Mark,
  mapComment,
  mappedComment,
  mapRange,
  type Report,
  reconcile,
  type TextRange,
} from "@keel-kit/documents";
import { type MenuPoint, roving, type TextMenuTarget } from "@keel-kit/ui-contracts";
import {
  history,
  isHistoryTransaction,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "prosemirror-history";
import type { Node as RichNode } from "prosemirror-model";
import {
  AllSelection,
  EditorState,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { CellSelection } from "prosemirror-tables";
import { canJoin, canSplit } from "prosemirror-transform";
import { DecorationSet, EditorView } from "prosemirror-view";
import {
  type ReactElement,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { word } from "./copy.ts";
import {
  arrivals,
  decode,
  encode,
  keepOthers,
  outsideEdit,
  positions,
  rangeAt,
  schema,
} from "./editor-document.ts";
import {
  AnchorStep,
  createMarks,
  marksPlugin,
  type NamedMark,
  type Place,
  type PressableMark,
  whenShown,
} from "./editor-marks.ts";
import {
  cellSelection,
  copied,
  describeTables,
  EDIT,
  erase,
  fill,
  insertRow,
  plainTables,
  plainText,
  readGrid,
  removeRows,
  selectCell,
  selectedCell,
  selectedRows,
  selectedText,
  selectWord,
  tableKey,
  typeOver,
  wholeCells,
} from "./editor-table.ts";
import type { ReportEditorHandle, ReportEditorProps, ReportMark } from "./index.ts";

export type { ReportEditorHandle, ReportEditorProps, ReportMark } from "./index.ts";

type EditorCommand = Parameters<NonNullable<ReportEditorProps["Menu"]>>[0]["items"][number];

function brokenTable(doc: RichNode) {
  return doc.content.content.some(
    (n) =>
      n.type.name === "table" &&
      n.content.content.some((row) => row.childCount !== n.firstChild?.childCount),
  );
}
function remap(tr: Transaction, at: Place | undefined) {
  if (!at) return null;
  const left = tr.mapping.mapResult(at.from, 1),
    right = tr.mapping.mapResult(at.to, -1);
  return mappedComment(rangeAt(tr.doc, left.pos, right.pos), {
    startDeleted: left.deleted || left.deletedAcross,
    endDeleted: right.deleted || right.deletedAcross,
  });
}
/** `mapComment` for an edit of the author: one on all of a cell stays with the cell, also while that is empty. */
function remapComment(tr: Transaction, at: Place | undefined) {
  const $at = at && tr.before.resolve(at.from);
  if ($at?.parent.type.name === "cell" && at?.from === $at.start() && at.to === $at.end()) {
    const { pos, deletedAfter } = tr.mapping.mapResult($at.before());
    const cell = deletedAfter ? null : tr.doc.nodeAt(pos);
    if (cell?.type.name === "cell") return rangeAt(tr.doc, pos + 1, pos + 1 + cell.content.size);
  }
  return remap(tr, at);
}
function select(state: EditorState, r: TextRange | undefined) {
  const at = r && positions(state.doc, r);
  if (!at) return state;
  const { tr } = state;
  tr.setSelection(
    TextSelection.create(state.doc, r.backward ? at.to : at.from, r.backward ? at.from : at.to),
  );
  const cell = selectedCell(tr.selection);
  return state.apply(cell && r.to - r.from === cell.content.size ? selectCell(tr, at.from) : tr);
}
/** The cell that a caret stands in. Whoever finds it there goes on writing, and replaces nothing. */
function caretCell({ selection }: EditorState): string | undefined {
  const id: unknown =
    selection instanceof TextSelection && selection.empty && selectedCell(selection)?.attrs.id;
  return typeof id === "string" ? id : undefined;
}
function toggleMark(view: EditorView, kind: Mark["kind"]) {
  const { state } = view;
  const { selection } = state;
  const mark = schema.mark(kind);
  const tr = state.tr;
  if (selection.empty) {
    if (mark.isInSet(state.storedMarks ?? selection.$from.marks())) tr.removeStoredMark(mark);
    else tr.addStoredMark(mark);
  } else {
    const has = marked(state, kind);
    for (const { $from, $to } of selection.ranges)
      if (has) tr.removeMark($from.pos, $to.pos, mark);
      else tr.addMark($from.pos, $to.pos, mark);
  }
  view.dispatch(tr);
}
function marked({ doc, selection }: EditorState, kind: Mark["kind"]) {
  return selection.ranges.some(({ $from, $to }) =>
    doc.rangeHasMark($from.pos, $to.pos, schema.mark(kind).type),
  );
}
/** Only then is the first line free for the placeholder. */
const isEmpty = ({ childCount, firstChild }: RichNode) =>
  childCount === 1 && !!firstChild?.isTextblock && !firstChild.content.size;
/** Whether a key means Undo or Redo. */
const stepOf = (e: KeyboardEvent) =>
  (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z"
    ? e.shiftKey
      ? "redo"
      : "undo"
    : undefined;
const MOVES = /^(Arrow|Home|End|Page)/;
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta"]);
/** The end of the report that a key jumps to. */
function jumpOf(e: KeyboardEvent) {
  if (e.shiftKey || e.altKey) return undefined;
  const at = e.metaKey ? ["ArrowUp", "ArrowDown"] : e.ctrlKey ? ["Home", "End"] : [];
  return ([-1, 1] as const)[at.indexOf(e.key)];
}
function key(
  view: EditorView,
  e: KeyboardEvent,
  step: (redo: boolean) => void,
  beyond: (direction: number) => boolean,
) {
  if (!view.editable || view.composing || e.isComposing) return false;
  const { state } = view,
    { selection } = state;
  const command = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase();
  const turn = stepOf(e);
  if (turn) {
    step(turn === "redo");
    return true;
  }
  const jump = jumpOf(e);
  if (jump && beyond(jump)) return true;
  if (command === "b" || command === "i") {
    toggleMark(view, command === "b" ? "strong" : "em");
    return true;
  }
  if (tableKey(view, e, beyond)) return true;
  const { $from, $to } = selection;
  if ((e.key === "Backspace" || e.key === "Delete") && !$from.sameParent($to)) {
    view.dispatch(state.tr.deleteSelection().scrollIntoView());
    return true;
  }
  if (!$from.parent.isTextblock || selectedCell(selection)) return false;
  if (e.key === "Enter") {
    const tr = erase(state) ?? state.tr.deleteSelection();
    if (canSplit(tr.doc, tr.selection.from) && !selectedCell(tr.selection))
      tr.split(tr.selection.from);
    view.dispatch(tr.scrollIntoView());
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
/** A comment or mark that loses an end in this edit gets a step that undo can play back. */
function keepPlaces(
  state: EditorState,
  tr: Transaction,
  comments: ReadonlyMap<string, Place>,
  marks: ReadonlyMap<string, Place>,
) {
  const kept = state.tr;
  let edit: Place | undefined;
  tr.mapping.maps[0]?.forEach((from, to) => (edit ??= { from, to }));
  const keep = (places: ReadonlyMap<string, Place>, kind: AnchorStep["kind"], map = remap) => {
    for (const [id, at] of places)
      if (at.from < at.to && !map(tr, at)) kept.step(new AnchorStep(kind, id, at, edit ?? at));
  };
  keep(comments, "comment", remapComment);
  keep(marks, "mark");
  if (!kept.docChanged) return tr;
  for (const step of tr.steps) kept.step(step);
  kept.setSelection(tr.selection.getBookmark().resolve(kept.doc));
  if (tr.storedMarksSet) kept.setStoredMarks(tr.storedMarks);
  if (tr.scrolledIntoView) kept.scrollIntoView();
  // Undo groups the steps of one composition by this value.
  for (const name of ["composition", EDIT]) kept.setMeta(name, tr.getMeta(name));
  return kept;
}
function returnedPlaces(tr: Transaction) {
  const found = { comment: new Map<string, Place>(), mark: new Map<string, Place>() };
  for (const [i, step] of tr.steps.entries()) {
    if (!(step instanceof AnchorStep && step.restores)) continue;
    const later = tr.mapping.slice(i + 1);
    const from = later.map(step.at.from, 1),
      to = later.map(step.at.to, -1);
    if (from < to) found[step.kind].set(step.id, { from, to });
  }
  return found;
}
/** Marks that mapping loses although their place is still there. */
function movedMarks(tr: Transaction, before: ReadonlyMap<string, Place>, outside: boolean) {
  const found = new Map<string, Place>();
  for (const [id, { from, to }] of before) {
    const left = tr.mapping.mapResult(from, 1),
      right = tr.mapping.mapResult(to, -1);
    if (left.pos < right.pos) continue;
    // Someone else moved the whole block.
    const range = outside && right.deletedAcross && rangeAt(tr.before, from, to);
    const moved = range && mapRange(decode(tr.before), decode(tr.doc), range);
    const at = moved ? positions(tr.doc, moved) : undefined;
    if (at) found.set(id, at);
    else if (from === to && !right.deletedAcross) found.set(id, { from: right.pos, to: right.pos });
  }
  return found;
}
function rectangle(view: EditorView, { from, to }: Place) {
  const range = view.dom.ownerDocument.createRange();
  const start = view.domAtPos(from, 1),
    end = view.domAtPos(to, -1);
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  if (from < to) return range.getBoundingClientRect();
  const { left, right, top, bottom } = view.coordsAtPos(from);
  return new DOMRect(left, top, right - left, bottom - top);
}
/** The boxes that scroll the report, from the inside out, with the part of them in view. */
function scrollers(view: EditorView) {
  const { defaultView: win, documentElement } = view.dom.ownerDocument;
  const found: { el: Element; top: number; bottom: number }[] = [];
  if (!win) return found;
  for (let el = view.dom.parentElement; el; el = el.parentElement) {
    const root = el === documentElement;
    if (el.scrollHeight <= el.clientHeight) continue;
    if (root) found.push({ el, top: 0, bottom: win.innerHeight });
    else if (/auto|scroll/.test(win.getComputedStyle(el).overflowY)) {
      const { top, bottom } = el.getBoundingClientRect();
      found.push({ el, top, bottom });
    }
  }
  return found;
}
/** Scroll a place to the middle, unless it is in view already. What lies over the edge of a page counts as its
 * scroll padding. */
function reveal(view: EditorView, at: Place) {
  for (const { el, ...box } of scrollers(view)) {
    const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(el);
    const top = box.top + (parseFloat(scrollPaddingTop) || 0),
      bottom = box.bottom - (parseFloat(scrollPaddingBottom) || 0);
    const rect = rectangle(view, at);
    if (rect.top < top || rect.bottom > bottom)
      el.scrollTop += (rect.top + rect.bottom) / 2 - (top + bottom) / 2;
  }
}
/** Someone else's edit above the caret must not move the line the author is typing in. */
function keepCaretLine(view: EditorView, edit: () => void) {
  const line = () => view.coordsAtPos(view.state.selection.head).top;
  const before = view.hasFocus() ? line() : undefined;
  const seen = scrollers(view).every(
    ({ top, bottom }) => before !== undefined && before >= top && before < bottom,
  );
  edit();
  if (before === undefined || !seen) return;
  for (const { el } of scrollers(view)) el.scrollTop += line() - before;
}
/** Where a key still belongs to the report: the pane with its heading bar, and a card beside the text. A field, a
 * menu and whatever covers the page keep their keys. */
function isPartOf(root: HTMLElement, target: Element, card: boolean) {
  if (
    target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role^="menu"], [aria-modal="true"]',
    )
  )
    return false;
  if (card && target.closest('[role="dialog"]')) return true;
  let el = root.parentElement;
  while (el && !el.querySelector(":scope > header")) el = el.parentElement;
  return (el ?? pane(root)).contains(target);
}
/** The box around the report that scrolls, or the whole page. */
function pane(root: HTMLElement): HTMLElement {
  const { defaultView: win, body } = root.ownerDocument;
  let el = root.parentElement;
  while (el && el !== body && !/auto|scroll/.test(win?.getComputedStyle(el).overflowY ?? ""))
    el = el.parentElement;
  return el ?? body;
}
interface Names {
  label: string;
  /** Shown while the report is empty. */
  hint: string | undefined;
}
function mount(
  root: HTMLElement,
  initial: ReportEditorProps,
  { label, hint }: Names,
  tell: (message?: Label) => void,
  onPressable: (marks: readonly PressableMark[]) => void,
  onDraw: () => void,
) {
  let props = initial;
  let anchors: readonly CommentMapping[] = props.anchors;
  let composing: Report | undefined;
  let changed = false;
  let closed = false;
  const opened = select(
    EditorState.create({
      doc: encode(props.value),
      plugins: [...(props.history ? [] : [history()]), marksPlugin, cellSelection()],
    }),
    props.selection,
  );
  // A cell is either selected or being edited. The caret has its usual meaning only while editing.
  let editing = caretCell(opened);
  let pressed = false;
  // The text got the focus, by a press or from a card that closed, and nothing was done in it since. The next press
  // starts over in the cell that was edited last.
  let arrived = false;
  let finger = false;
  // The first key since the text got the focus: none yet, or one that moves the caret and has not done so.
  let firstKey: "none" | "moves" | undefined;
  // A paragraph that was made to write beside a table at the edge of the report. The report gets it with its first
  // letter, so leaving it empty leaves nothing behind.
  let line: string | undefined;
  // The focus is, or was last, in the report or on its own buttons.
  let mine = false;
  // Blocks and rows that came from outside. Undo and redo must not take them away.
  const others = new Set<string>();
  let drawn: readonly NamedMark[] = [];
  const editor = new EditorView(root, {
    state: opened,
    decorations: (state) =>
      DecorationSet.create(state.doc, describeTables(state, !props.readOnly, editing)),
    editable: () => !props.readOnly,
    attributes: ({ doc }) => ({
      class: "ui-report-input",
      "aria-label": label,
      "aria-multiline": "true",
      "aria-readonly": String(props.readOnly),
      role: "textbox",
      "data-report-editor": "",
      tabindex: "0",
      ...(hint && !props.readOnly && isEmpty(doc) && { "aria-placeholder": hint }),
    }),
    handleClick(view, pos, e) {
      if (view.composing) return false;
      const mark = e.target instanceof Element && e.target.closest<HTMLElement>("[data-press]");
      const onMark = mark && press(pos, mark.dataset.press);
      // A phone leaves the focus where it was when the tap lands on text that is already selected.
      const near = Selection.near(view.state.doc.resolve(pos));
      if (!view.hasFocus()) {
        // What a mark opens there has the focus next. The text gets it back with the caret where the tap was.
        if (onMark) view.updateState(view.state.apply(view.state.tr.setSelection(near)));
        else focus();
      }
      const cell = selectedCell(near);
      const inside = !!cell && cell.attrs.id === editing && !arrived;
      arrived = false;
      if (!view.editable || e.shiftKey || !cell || inside) return !!onMark;
      view.dispatch(selectCell(view.state.tr, pos));
      return true;
    },
    // The browser would end a word at the edge of its text, and in the last cell at the end of the report.
    handleDoubleClick: (_view, pos) => editCell(pos, selectWord),
    handleTripleClick: (_view, pos) =>
      editCell(pos, (tr, at) => {
        const $at = tr.doc.resolve(at);
        return tr.setSelection(TextSelection.create(tr.doc, $at.start(), $at.end()));
      }),
    handleKeyDown(view, e) {
      // The end of a drag never reports that the button was released.
      pressed = false;
      return key(view, e, playBack, openLine);
    },
    handleTextInput(view, _from, _to, text) {
      const tr = typeOver(view.state, text);
      if (tr) view.dispatch(tr.scrollIntoView());
      return !!tr;
    },
    transformPastedHTML: plainTables,
    handlePaste: (_view, { clipboardData: data }) =>
      !!data && pasteCells(data.getData("text/plain"), data.getData("text/html")),
    handleDrop(view, { clientX, clientY, dataTransfer: data }, _slice, moved) {
      const { state } = view;
      const at = view.posAtCoords({ left: clientX, top: clientY });
      if (!data || !at || !selectedCell(Selection.near(state.doc.resolve(at.pos)))) return false;
      const tr = moved ? (erase(state) ?? state.tr.deleteSelection()) : state.tr;
      tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(at.pos))));
      focus();
      return pasteCells(data.getData("text/plain"), data.getData("text/html"), tr);
    },
    transformCopied: copied,
    clipboardTextSerializer: ({ content }) => plainText(content),
    handleDOMEvents: {
      focus(view) {
        // A key may follow at once, and the browser starts at another place. A pointer chooses its own.
        if (!pressed && view.editable && !view.composing) view.focus();
        firstKey = "none";
        arrived = true;
        reportSelection();
        return false;
      },
      keydown(_view, e) {
        // The next key can be faster than the news of the caret.
        onFirstMove();
        if (MODIFIERS.has(e.key)) return false;
        arrived = false;
        if (firstKey) firstKey = MOVES.test(e.key) ? "moves" : undefined;
        return false;
      },
      blur() {
        setTimeout(left);
        return false;
      },
      click(_view, e) {
        root.toggleAttribute("data-tapped", finger);
        if (finger && e.detail === 3) tappedLine();
        return false;
      },
      // The Edit menu of the browser and the gestures of a phone.
      beforeinput(_view, e) {
        const again = e.inputType === "historyRedo";
        if (!again && e.inputType !== "historyUndo") return false;
        e.preventDefault();
        // The browser hands an Undo that a field has no use for to the text that was edited last.
        if (editor.hasFocus()) playBack(again);
        return true;
      },
      pointerdown(_view, e) {
        finger = e.pointerType === "touch";
        return false;
      },
      contextmenu(_view, e) {
        // A held finger or a double tap selects a word, and the phone shows its own menu for that. Ours has a button.
        if (finger) e.stopPropagation();
        return false;
      },
      mousedown(view, e) {
        if (e.button) return false;
        pressed = true;
        view.dom.ownerDocument.addEventListener("mouseup", () => (pressed = false), { once: true });
        return false;
      },
      dragstart(view, e) {
        // Dragging from a selected cell selects more cells. It does not move the text.
        if (!(view.state.selection instanceof CellSelection)) return false;
        e.stopPropagation();
        e.preventDefault();
        return true;
      },
      compositionstart() {
        composing ??= written();
        const { selection } = editor.state;
        // The input method writes into the first cell itself.
        if (selection instanceof CellSelection && selection.ranges.length > 1) {
          const { tr } = editor.state;
          for (const { $from, $to } of selection.ranges.slice(1))
            tr.delete(tr.mapping.map($from.pos), tr.mapping.map($to.pos));
          editor.dispatch(tr);
        }
        return false;
      },
    },
    dispatchTransaction(incoming) {
      const { state } = editor;
      // The browser's own cut deletes without knowing about tables.
      let tr = (incoming.getMeta("uiEvent") === "cut" && erase(state)) || incoming;
      const outside = tr.getMeta("addToHistory") === false;
      const placed = marks.places();
      const noted = anchors;
      let restored: ReadonlySet<string> | undefined;
      let returned = new Map<string, Place>();
      if (tr.docChanged) {
        if (props.readOnly && !outside) return;
        if (!outside && brokenTable(tr.doc)) {
          tell(word("editRefused"));
          return;
        }
        const comments = new Map<string, Place>();
        for (const { id, range } of anchors) {
          const at = range && positions(state.doc, range);
          if (at) comments.set(id, at);
        }
        if (!outside && !isHistoryTransaction(tr)) tr = keepPlaces(state, tr, comments, placed);
        const replayed = isHistoryTransaction(tr);
        // Undo and redo play back identities as well. What is still there keeps its own.
        const kept = new Map<number, string>();
        if (replayed)
          state.doc.descendants(({ isText, attrs }, pos) => {
            const { pos: now, deletedAfter } = tr.mapping.mapResult(pos);
            if (!isText && !deletedAfter) kept.set(now, String(attrs.id));
          });
        const taken = new Set(kept.values());
        const seen = new Set<string>();
        const copies = new Set<string>();
        tr.doc.descendants((node, pos) => {
          if (node.isText) return;
          const own = String(node.attrs.id ?? "");
          const copy = !kept.has(pos) && taken.has(own);
          const id = kept.get(pos) ?? (own && !copy && !seen.has(own) ? own : props.nextId());
          if (id !== own) tr.setNodeAttribute(pos, "id", id);
          if (copy && others.has(own)) copies.add(id);
          seen.add(id);
        });
        if (outside) for (const id of arrivals(tr)) others.add(id);
        const lost = [...others].filter((id) => !seen.has(id));
        if (!replayed) for (const id of lost) others.delete(id);
        else if (lost.length || copies.size) restored = copies;
        const back = returnedPlaces(tr);
        returned = back.mark;
        anchors = anchors.map(({ id, range }) => {
          const at = back.comment.get(id);
          if (range || !at) return { id, range: remapComment(tr, comments.get(id)) };
          return { id, range: rangeAt(tr.doc, at.from, at.to) };
        });
      }
      settleCell(tr, outside);
      editor.updateState(editor.state.apply(tr));
      if (tr.docChanged && !composing)
        marks.restore(new Map([...movedMarks(tr, placed, outside), ...returned]));
      if (restored) putBack(state.doc, restored, noted, placed);
      onDraw();
      if (outside) {
        if (tr.docChanged && editor.hasFocus()) reportSelection();
        return;
      }
      if (tr.docChanged) {
        if (composing) changed = true;
        else publish();
      }
      if (!composing && (tr.selectionSet || tr.docChanged)) reportSelection();
      if (editor.state.selection.$from.parent.attrs.id !== line) closeLine();
    },
  });
  const marks = createMarks(editor, onPressable);
  // Listen after the view so its final DOM mutation flush runs before reconciliation.
  editor.dom.addEventListener("compositionend", finishComposition);
  // An empty report is one line high. The page around it takes the caret as well.
  const page = pane(root);
  let pressedOn: EventTarget | null = null;
  page.addEventListener("mousedown", onPagePress);
  page.addEventListener("click", onPage);
  const { ownerDocument } = root;
  // On the way up, so that whoever has the focus answers first.
  ownerDocument.addEventListener("keydown", onKey);
  ownerDocument.addEventListener("focusin", onFocusIn);
  ownerDocument.addEventListener("selectionchange", onFirstMove, true);
  const watch = new ResizeObserver(() => {
    const { doc, selection } = editor.state;
    if (closed || composing || selection.empty || editor.dom.getClientRects().length > 0) return;
    // Words that went out of sight selected would be lost to the first key on the way back.
    editor.dispatch(editor.state.tr.setSelection(Selection.near(doc.resolve(selection.to), -1)));
  });
  watch.observe(editor.dom);
  if (props.focus) focus();

  function onPagePress({ target }: MouseEvent) {
    pressedOn = target;
  }
  function onPage({ target, clientY: y }: MouseEvent) {
    // A selection that was drawn from the text and ends beside it is a click on what holds both.
    if (target !== pressedOn) return;
    if (!editor.editable || !(target instanceof Node) || !target.contains(editor.dom)) return;
    const { firstElementChild: first, lastElementChild: last } = editor.dom;
    if (isEmpty(editor.state.doc)) {
      if (target !== editor.dom) focus();
    } else if (first && last) {
      const below = y > last.getBoundingClientRect().bottom;
      if (!below && y >= first.getBoundingClientRect().top) return;
      if (!openLine(below ? 1 : -1)) {
        if (!below || composing) return;
        const { doc, tr } = editor.state;
        editor.dispatch(tr.setSelection(Selection.atEnd(doc)).scrollIntoView());
      }
      focus();
    }
  }
  function belongs(target: EventTarget | null) {
    return target instanceof Element && isPartOf(root, target, !!props.beside);
  }
  function onFocusIn({ target }: FocusEvent) {
    mine = belongs(target) || (target instanceof Node && editor.dom.contains(target));
  }
  /** Undo and Redo on the buttons and rows around the text. */
  function onKey(e: KeyboardEvent) {
    const step = stepOf(e);
    if (!step || e.defaultPrevented || !props.history) return;
    // A button that went away with a press leaves the focus nowhere.
    const nowhere = e.target === ownerDocument.body;
    if (!(nowhere ? mine : belongs(e.target)) || !editor.dom.getClientRects().length) return;
    e.preventDefault();
    playBack(step === "redo");
  }
  /** The report as it is without an empty line that was only made to write in. */
  function written(): Report {
    const { blocks } = decode(editor.state.doc);
    return { blocks: blocks.filter((b) => b.id !== line || b.kind === "table" || b.text) };
  }
  /** The caret stands in that line, which the report does not know yet. */
  function onLine() {
    const { parent } = editor.state.selection.$from;
    return line !== undefined && parent.attrs.id === line && !parent.content.size;
  }
  /** What the report became elsewhere, with that line where it was. */
  function withLine(value: Report): Report {
    const { firstChild: first, lastChild: last } = editor.state.doc;
    const { blocks } = value;
    const ahead = first?.attrs.id === line;
    const node = ahead ? first : last;
    const beside = ahead ? blocks[0] : blocks.at(-1);
    if (line === undefined || node?.attrs.id !== line || node.content.size) return value;
    if (beside?.kind !== "table") return value;
    const empty = { id: line, kind: "paragraph" as const, text: "", marks: [] };
    return { blocks: ahead ? [empty, ...blocks] : [...blocks, empty] };
  }
  /** Go to a new line behind a table that ends the report, or above one that starts it. */
  function openLine(direction: number): boolean {
    const { doc, tr } = editor.state;
    const edge = direction < 0 ? doc.firstChild : doc.lastChild;
    if (edge?.type.name !== "table" || composing) return false;
    const at = direction < 0 ? 0 : doc.content.size;
    line = props.nextId();
    tr.insert(at, schema.node("paragraph", { id: line }));
    editor.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
    return true;
  }
  /** Take the line away if nothing was written there. */
  function closeLine() {
    if (composing) return;
    const id = line;
    line = undefined;
    if (id === undefined) return;
    const { doc, tr } = editor.state;
    doc.forEach((node, pos) => {
      if (node.attrs.id !== id || node.content.size || doc.childCount < 2) return;
      line = id;
      editor.dispatch(tr.delete(pos, pos + node.nodeSize));
      line = undefined;
    });
  }
  /** The focus went somewhere else, and not only to the menu of this text or to another window. */
  function left() {
    if (closed || editor.hasFocus() || !ownerDocument.hasFocus()) return;
    if (ownerDocument.activeElement?.closest('[role^="menu"]')) return;
    root.removeAttribute("data-tapped");
    closeLine();
  }
  function steps(again: boolean): (() => void) | null {
    const { history: own } = props;
    if (!own) {
      const { state, dispatch } = editor;
      const [depth, run] = again ? [redoDepth(state), redo] : [undoDepth(state), undo];
      return depth ? () => void run(editor.state, dispatch) : null;
    }
    const run = again ? own.redo : own.undo;
    return run && (() => void run().then((said) => !closed && tell(said)));
  }
  function playBack(again: boolean) {
    if (editor.editable && !composing) steps(again)?.();
  }
  /** Return what undo or redo took from someone else, with the comments and marks on it. */
  function putBack(
    before: RichNode,
    copies: ReadonlySet<string>,
    noted: readonly CommentMapping[],
    placed: ReadonlyMap<string, Place>,
  ) {
    const undone = editor.state.doc;
    receive(keepOthers(decode(before), decode(undone), others, copies));
    const again = (range: TextRange | null) =>
      range && !positions(undone, range) ? positions(editor.state.doc, range) : undefined;
    anchors = anchors.map((a) => {
      const was = noted.find(({ id }) => id === a.id);
      return was && again(was.range) ? { id: a.id, range: was.range } : a;
    });
    const back = new Map<string, Place>();
    for (const [id, { from, to }] of placed) {
      const at = again(rangeAt(before, from, to));
      if (at) back.set(id, at);
    }
    marks.restore(back);
  }
  /** Bring the selection and the cell state in line before the edit is shown. */
  function settleCell(tr: Transaction, outside: boolean) {
    if (!pressed) {
      const whole = wholeCells(tr.selection);
      if (whole !== tr.selection) tr.setSelection(whole);
    }
    const id: unknown = selectedCell(tr.selection)?.attrs.id;
    if (tr.selection instanceof CellSelection || typeof id !== "string") editing = undefined;
    else if (tr.getMeta(EDIT) || (tr.docChanged && !outside && !isHistoryTransaction(tr)))
      editing = id;
    else if (editing !== id) {
      // A selected cell is replaced by the next key. Never put one under the author's hands.
      editing = outside ? id : undefined;
      if (outside) return;
      // The caret came in by keyboard or by undo.
      if (!pressed && tr.selection.empty && !props.readOnly) selectCell(tr, tr.selection.head);
    }
  }
  function publish() {
    const report = written();
    if (line === undefined || !jsonEqual(report, props.value)) props.onChange(report, [...anchors]);
  }
  function focus() {
    // The view skips focusing a text that cannot be edited.
    if (editor.editable) editor.focus();
    else editor.dom.focus({ preventScroll: true });
  }
  function editCell(position: number, choose: (tr: Transaction, at: number) => Transaction) {
    const { state } = editor;
    const selection = Selection.near(state.doc.resolve(position));
    if (!editor.editable || editor.composing || !selectedCell(selection)) return false;
    editor.dispatch(choose(state.tr, selection.head).setMeta(EDIT, true));
    focus();
    arrived = false;
    return true;
  }
  /** Fill cells from the clipboard. False when the selection is not in a table. A drop has moved its
   * text already, and both belong to one step for undo. */
  function pasteCells(text: string, html: string, moved?: Transaction) {
    const { state } = editor;
    const crossing = !(state.selection instanceof CellSelection) && erase(state);
    const tr = moved ?? (crossing || state.tr);
    const { selection } = tr;
    const several = selection instanceof CellSelection && selection.ranges.length > 1;
    if (!several && !selectedCell(selection)) {
      if (tr.docChanged) editor.dispatch(tr);
      return false;
    }
    const grid = readGrid(text, html, several);
    if (!grid.length) return true;
    const filled = fill(state.apply(tr), grid);
    for (const step of filled.tr.steps) tr.step(step);
    tr.setSelection(filled.tr.selection.getBookmark().resolve(tr.doc));
    editor.dispatch(tr.setMeta(EDIT, true).scrollIntoView());
    tell(filled.lost ? word("pasteClipped") : undefined);
    return true;
  }
  function press(position: number, known?: string) {
    for (const id of [known, ...marks.at(position)]) {
      const mark = props.marks?.find((item) => item.id === id);
      if (!mark?.onPress) continue;
      mark.onPress();
      return true;
    }
    return false;
  }
  function finishComposition() {
    queueMicrotask(() => {
      if (closed || !composing || editor.composing) return;
      const base = composing;
      composing = undefined;
      const typed = changed ? written() : undefined;
      changed = false;
      if (!typed) sync();
      else {
        const { report, overlap } = reconcile(base, typed, props.value);
        if (overlap) {
          props.onConflict(report);
          sync();
        } else {
          receive(report);
          const typedOver = new Map(anchors.map((a) => [a.id, a]));
          anchors = props.anchors.map(
            (a) =>
              typedOver.get(a.id) ?? {
                id: a.id,
                range: a.range && mapComment(props.value, report, a.range),
              },
          );
          publish();
        }
      }
      drawMarks();
      reportSelection();
    });
  }
  function reportSelection() {
    if (onLine()) return;
    const { doc, selection } = editor.state;
    const range = rangeAt(doc, selection.from, selection.to);
    if (range)
      props.onSelection(selection.anchor > selection.head ? { ...range, backward: true } : range);
  }
  /** The browser reports a moved caret a moment later. Take it over before the text changes. */
  function readCaret() {
    const { doc, selection } = editor.state;
    const { anchorNode, anchorOffset, focusNode, focusOffset } =
      editor.dom.ownerDocument.getSelection() ?? {};
    if (!anchorNode || !focusNode || anchorOffset === undefined || focusOffset === undefined)
      return;
    if (!(selection instanceof TextSelection) || !editor.hasFocus()) return;
    if (!editor.dom.contains(anchorNode) || !editor.dom.contains(focusNode)) return;
    const anchor = editor.posAtDOM(anchorNode, anchorOffset),
      head = editor.posAtDOM(focusNode, focusOffset);
    if (anchor !== selection.anchor || head !== selection.head)
      editor.dispatch(
        editor.state.tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head))),
      );
  }
  /** The view takes a caret that goes to the start right after the focus for one the browser has lost, and puts it
   * back. A key that went there is meant. */
  function onFirstMove() {
    if (firstKey !== "moves" || pressed || composing) return;
    const { selection } = editor.state;
    readCaret();
    if (editor.state.selection !== selection) firstKey = undefined;
  }
  /** The browser takes the start of the next paragraph along when three taps select one. Typing over that would join
   * the two. */
  function tappedLine() {
    readCaret();
    const { $from, $to } = editor.state.selection;
    if ($to.parentOffset > 0 || $from.sameParent($to) || !$from.parent.isTextblock) return;
    const { doc, tr } = editor.state;
    editor.dispatch(tr.setSelection(TextSelection.create(doc, $from.pos, $from.end())));
  }
  function receive(value: Report) {
    readCaret();
    const tr = outsideEdit(editor.state, encode(withLine(value)));
    if (!tr) return;
    // What was said is about the text before this.
    tell();
    keepCaretLine(editor, () => editor.dispatch(tr));
  }
  function sync() {
    if (composing || editor.composing) return;
    receive(props.value);
    anchors = props.anchors;
  }
  function drawMarks() {
    if (!composing && !editor.composing) marks.draw(drawn);
  }
  function capture(): TextMenuTarget | null {
    if (closed || composing || editor.composing) return null;
    const { doc, selection } = editor.state;
    const readOnly = props.readOnly;
    const valid = () =>
      !closed &&
      !composing &&
      !editor.composing &&
      props.readOnly === readOnly &&
      doc === editor.state.doc &&
      selection.eq(editor.state.selection);
    return {
      selected: selectedText(editor.state),
      readOnly,
      valid,
      replace(value) {
        if (!valid() || readOnly) return;
        if (!value)
          editor.dispatch(
            (erase(editor.state) ?? editor.state.tr.deleteSelection()).scrollIntoView(),
          );
        else if (!pasteCells(value, "")) editor.pasteText(value);
      },
      selectAll() {
        if (valid()) editor.dispatch(editor.state.tr.setSelection(new AllSelection(doc)));
      },
      focus() {
        if (valid()) focus();
      },
      undo: steps(false),
      redo: steps(true),
    };
  }
  function commands(point: MenuPoint | null) {
    const items: EditorCommand[] = [];
    if (closed || composing || editor.composing) return items;
    const hit = point && editor.posAtCoords({ left: point.x, top: point.y });
    if (hit) {
      const { selection, doc } = editor.state;
      const near = Selection.near(doc.resolve(hit.pos));
      const cell = selectedCell(near);
      const all = cell && cell.attrs.id !== editing;
      // Keep an existing selection when opening within it. The text of a whole cell is that cell.
      const kept =
        !selection.empty &&
        selection.ranges.some(({ $from, $to }) => hit.pos >= $from.pos && hit.pos <= $to.pos) &&
        (selection instanceof CellSelection ||
          !all ||
          selection.to - selection.from < cell.content.size);
      if (!kept)
        editor.dispatch(
          all ? selectCell(editor.state.tr, near.head) : editor.state.tr.setSelection(near),
        );
    }
    const { selection, doc } = editor.state;
    const range = onLine() ? null : rangeAt(doc, selection.from, selection.to);
    // A comment and a suggestion belong to one block. Without words a suggestion starts at the caret.
    const words = selection.empty ? null : range;
    const spot = Selection.near(doc.resolve(selection.head), -1).head;
    const start = range ?? (onLine() ? null : rangeAt(doc, spot, spot));
    const target = capture();
    if (!target || target.readOnly) return items;
    // The text may have changed while the menu was open.
    const add = (command: EditorCommand, run: () => void) =>
      items.push({
        ...command,
        run: () => {
          if (target.valid()) run();
        },
      });
    if (props.onComment)
      add(
        {
          id: "comment",
          section: "first",
          icon: "comment",
          label: word("add"),
          ...(!words && {
            disabled: true,
            hint: word(selection.empty ? "pickFirst" : "pickOne"),
          }),
        },
        () => words && props.onComment?.(words),
      );
    if (props.onSuggest)
      add(
        {
          id: "suggest",
          section: "first",
          icon: "edit",
          label: word("suggestEdit"),
          ...(!start && { disabled: true, hint: word("pickOne") }),
        },
        () => start && props.onSuggest?.(start),
      );
    if (selectedCell(selection) || selection instanceof CellSelection) {
      const { rows, removable } = selectedRows(editor.state);
      const remove = () => {
        if (target.valid()) removeRows(editor.state, editor.dispatch);
      };
      add({ id: "insert-row", section: "table", icon: "add", label: word("addRow") }, () =>
        insertRow(editor.state, editor.dispatch),
      );
      add(
        {
          id: "remove-row",
          section: "table",
          icon: "delete",
          label: word("removeRow"),
          danger: true,
          disabled: !removable,
        },
        () => {
          const text = rows.map((row) => row.content.content.map((c) => c.textContent).join(" · "));
          if (props.onRemoveRow) props.onRemoveRow(text.join("\n"), remove);
          else remove();
        },
      );
    }
    for (const kind of ["strong", "em"] as const)
      add(
        {
          id: kind,
          section: "format",
          label: word(kind === "strong" ? "strong" : "emph"),
          shortcut: kind === "strong" ? "Mod+B" : "Mod+I",
          checked: selection.empty
            ? schema.mark(kind).isInSet(editor.state.storedMarks ?? selection.$from.marks())
            : marked(editor.state, kind),
        },
        () => toggleMark(editor, kind),
      );
    return items;
  }
  return {
    capture,
    commands,
    update(next: ReportEditorProps, names: Names, nextMarks: readonly NamedMark[]) {
      const previous = props;
      const renamed = label !== names.label || hint !== names.hint;
      props = next;
      ({ label, hint } = names);
      drawn = nextMarks;
      if (previous.readOnly !== next.readOnly || renamed) editor.setProps({});
      if (previous.value !== next.value || previous.anchors !== next.anchors) sync();
      drawMarks();
      // An explicit range jump can target the same comment twice. Keep initial
      // restoration separate so it still respects the saved reading position.
      const jump =
        !composing && next.selection && !editor.hasFocus() && next.selection !== previous.selection;
      if (jump) {
        const jumped = select(editor.state, next.selection);
        editing = caretCell(jumped);
        editor.updateState(jumped);
      }
      if (next.focus && (!previous.focus || jump) && !editor.hasFocus()) {
        focus();
        if (jump) editor.dispatch(editor.state.tr.scrollIntoView());
      }
    },
    focusMark(id?: string) {
      marks.focus(id);
      const at = id === undefined ? undefined : marks.places().get(id);
      if (at) reveal(editor, at);
    },
    reveal(range: TextRange) {
      // A pane that is not shown yet has nothing to scroll.
      whenShown(editor.dom, () => {
        const at = closed ? undefined : positions(editor.state.doc, range);
        if (at) reveal(editor, at);
      });
    },
    select(range: TextRange) {
      const { doc, selection } = editor.state;
      const at = positions(doc, range);
      if (!at || closed || composing || !editor.hasFocus()) return;
      const [anchor, head] = range.backward ? [at.to, at.from] : [at.from, at.to];
      if (selection.anchor !== anchor || selection.head !== head)
        editor.dispatch(
          editor.state.tr
            .setSelection(TextSelection.create(doc, anchor, head))
            .setMeta(EDIT, anchor === head)
            .scrollIntoView(),
        );
    },
    /** The end of the line that the selection ends in, and whether words of the text are selected. A selected cell is
     * no text selection. */
    lineEnd() {
      const { doc, selection } = editor.state;
      if (closed || !editor.dom.getClientRects().length) return undefined;
      const { $head } = Selection.near(doc.resolve(selection.to), -1);
      const { top, bottom } = editor.coordsAtPos($head.pos, selection.empty ? 1 : -1);
      const last = editor.coordsAtPos($head.end(), -1);
      const block = editor.domAtPos($head.start()).node;
      const box = (block instanceof Element ? block : block.parentElement)?.getBoundingClientRect();
      const words = !selection.empty && !(selection instanceof CellSelection);
      // A line with more text behind it is full.
      return { x: last.top < bottom ? last.right : box?.right, y: (top + bottom) / 2, words };
    },
    markRect(id: string) {
      const at = marks.places().get(id);
      return at ? rectangle(editor, at) : null;
    },
    close() {
      closed = true;
      marks.close();
      watch.disconnect();
      page.removeEventListener("mousedown", onPagePress);
      page.removeEventListener("click", onPage);
      ownerDocument.removeEventListener("keydown", onKey);
      ownerDocument.removeEventListener("focusin", onFocusIn);
      ownerDocument.removeEventListener("selectionchange", onFirstMove, true);
      editor.dom.removeEventListener("compositionend", finishComposition);
      editor.destroy();
    },
  };
}
/** A card beside marks that reach further than this would be too far from the first one. */
const NEAR_PX = 160;
type MarkRect = NonNullable<ReturnType<ReportEditorHandle["markRect"]>>;
/** The first mark and those near it. A card beside this box covers none of the words that change. */
function around([first, ...others]: readonly MarkRect[]): MarkRect | undefined {
  return (
    first &&
    others.reduce((box, at) => {
      const [x, y] = [Math.min(box.x, at.x), Math.min(box.y, at.y)];
      const height = Math.max(box.y + box.height, at.y + at.height) - y;
      const width = Math.max(box.x + box.width, at.x + at.width) - x;
      return height > NEAR_PX ? box : { x, y, width, height };
    }, first)
  );
}
/** Runs after each drawing and whenever one of these gets another size. */
function usePlacing(run: () => void, ...sized: RefObject<HTMLElement | null>[]): () => void {
  const latest = useRef(run);
  latest.current = run;
  useLayoutEffect(() => latest.current());
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => latest.current());
    for (const { current } of sized) if (current) observer.observe(current);
    return () => observer.disconnect();
  }, []);
  return () => latest.current();
}
/** Lays an invisible box over some marks for a popover to stand beside. The stylesheet hides the box on a
 * phone, where nothing fits beside the text. */
function useBeside(
  frame: RefObject<HTMLDivElement | null>,
  beside: ReportEditorProps["beside"],
  rect: (id: string) => ReturnType<ReportEditorHandle["markRect"]>,
) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(beside);
  latest.current = beside;
  const given = useRef<HTMLElement | null>(null);
  const place = usePlacing(
    () => {
      const el = box.current,
        outer = frame.current;
      if (!el || !outer) return;
      const at = around((latest.current?.marks ?? []).flatMap((id) => rect(id) ?? []));
      if (at) {
        const { left, top } = outer.getBoundingClientRect();
        const [x, y] = [at.x - left + "px", at.y - top + "px"];
        Object.assign(el.style, {
          left: x,
          top: y,
          width: at.width + "px",
          height: at.height + "px",
        });
      }
      const shown = el.getClientRects().length > 0 ? el : null;
      if (shown === given.current) return;
      given.current = shown;
      latest.current?.ref(shown);
    },
    frame,
    box,
  );
  useLayoutEffect(
    () => () => {
      given.current = null;
      latest.current?.ref(null);
    },
    [],
  );
  return { box, place };
}
/** Marks with an action can be reached without a pointer. They share one tab stop, in reading order. */
function MarkButtons({
  marks,
  shown,
  onFocus,
}: {
  marks: readonly NamedMark[];
  shown: readonly PressableMark[];
  onFocus(this: void, id?: string): void;
}) {
  const { text } = useLabel();
  const [active, setActive] = useState("");
  const current = shown.some(({ id }) => id === active) ? active : shown[0]?.id;
  return (
    <div role="toolbar" aria-label={text(word("marks"))} className="ui-report-marks">
      {shown.map(({ id, quote }, i) => {
        const item = marks.find(({ mark }) => mark.id === id);
        const what = item?.words ?? "";
        return (
          <button
            key={id}
            type="button"
            tabIndex={id === current ? 0 : -1}
            onFocus={() => {
              setActive(id);
              onFocus(id);
            }}
            onBlur={() => onFocus()}
            onClick={() => item?.mark.onPress?.()}
            onKeyDown={(e) => {
              const next = roving({
                key: e.key,
                index: i,
                disabled: shown.map(() => false),
                orientation: "both",
                wrap: true,
              });
              if (next === null) return;
              e.preventDefault();
              const button = e.currentTarget.parentElement?.children[next];
              if (button instanceof HTMLElement) button.focus();
            }}
          >
            {quote ? text(word("markAt", { what, text: quote })) : what}
          </button>
        );
      })}
    </div>
  );
}
const MARK_WORDS = {
  fresh: "markFresh",
  place: "markHighlight",
  change: "markChange",
  comment: "markComment",
  highlight: "markHighlight",
} as const satisfies Record<ReportMark["kind"], string>;

export function ReportEditor(props: ReportEditorProps): ReactElement {
  const { text } = useLabel();
  const names: Names = {
    label: text(props.label),
    hint: props.placeholder && text(props.placeholder),
  };
  const root = useRef<HTMLDivElement>(null);
  const binding = useRef<ReturnType<typeof mount> | undefined>(undefined);
  const [message, tell] = useState<{ label: Label }>();
  const [shown, setShown] = useState<readonly PressableMark[]>([]);
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!root.current) return undefined;
    const say = (next?: Label) => tell(next && { label: next });
    const connection = mount(root.current, props, names, say, setShown, () => {
      beside.place();
      placeMore();
    });
    binding.current = connection;
    return () => connection.close();
  }, []);
  const marks = (props.marks ?? []).map((mark) => ({
    mark,
    words: text(mark.label ?? word(MARK_WORDS[mark.kind])),
  }));
  useLayoutEffect(() => binding.current?.update(props, names, marks));
  const beside = useBeside(frame, props.beside, (id) => binding.current?.markRect(id) ?? null);
  // The stylesheet puts the button of the menu there.
  const placeMore = usePlacing(() => {
    const el = frame.current,
      end = binding.current?.lineEnd();
    if (!el || end?.x === undefined) return;
    const { left, top } = el.getBoundingClientRect();
    el.style.setProperty("--ui-report-more-x", end.x - left + "px");
    el.style.setProperty("--ui-report-more-y", end.y - top + "px");
    el.toggleAttribute("data-words", end.words);
  }, frame);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => tell(undefined), 8000);
    return () => clearTimeout(timer);
  }, [message]);
  useImperativeHandle(
    props.ref,
    () => ({
      reveal: (range) => binding.current?.reveal(range),
      select: (range) => binding.current?.select(range),
      markRect: (id) => binding.current?.markRect(id) ?? null,
    }),
    [],
  );
  const [items, setItems] = useState<EditorCommand[]>([]);
  const body = <div ref={root} className="ui-report-editor" />;
  const Menu = props.Menu;
  return (
    <div className="ui-report-frame" ref={frame} data-menu={items.length > 0 || undefined}>
      {props.beside && <div ref={beside.box} className="ui-report-beside" aria-hidden="true" />}
      {Menu ? (
        <Menu
          surface="selection"
          layout="block"
          more="on-demand"
          label={word("selection")}
          items={items}
          onTarget={(point) => setItems(binding.current?.commands(point) ?? [])}
          textTarget={() => binding.current?.capture() ?? null}
          onDismiss={() => setItems([])}
        >
          {body}
        </Menu>
      ) : (
        body
      )}
      {shown.length > 0 && (
        <MarkButtons marks={marks} shown={shown} onFocus={(id) => binding.current?.focusMark(id)} />
      )}
      <div role="status" className="ui-report-status">
        {message && text(message.label)}
      </div>
    </div>
  );
}
