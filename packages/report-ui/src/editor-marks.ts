import { jsonEqual } from "@keel-kit/base";
import type { TextRange } from "@keel-kit/documents";
import type { Node as RichNode } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { type Mappable, Step, StepMap, StepResult } from "prosemirror-transform";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { positions } from "./editor-document.ts";
import type { ReportMark } from "./index.ts";

/** How long a fresh edit keeps its tint, and how long the tint takes to fade. */
const FRESH_MS = 1200;
const FADE_MS = 1400;
const fades = (kind: ReportMark["kind"] | undefined) => kind === "fresh" || kind === "place";

const marksKey = new PluginKey<DecorationSet>("keel-report-marks");
export const marksPlugin: Plugin<DecorationSet> = new Plugin({
  key: marksKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, shown): DecorationSet {
      const next: unknown = tr.getMeta(marksKey);
      return next instanceof DecorationSet ? next : shown.map(tr.mapping, tr.doc);
    },
  },
  props: { decorations: (state) => marksKey.getState(state) },
});

export interface Place {
  from: number;
  to: number;
}
/** A mark and the words for its kind. */
export interface NamedMark {
  mark: ReportMark;
  words: string;
}
/** A mark that can be pressed, with the text it covers now. */
export interface PressableMark {
  id: string;
  quote: string;
}
interface Spec {
  id: string;
  look: string;
}
/** Run once the element has a size. A pane behind another one has none. */
export function whenShown(el: HTMLElement, run: () => void): () => void {
  const Observer = el.ownerDocument.defaultView?.ResizeObserver;
  if (el.getClientRects().length > 0 || !Observer) {
    run();
    return () => {};
  }
  const observer = new Observer(() => {
    if (!el.getClientRects().length) return;
    observer.disconnect();
    run();
  });
  observer.observe(el);
  return () => observer.disconnect();
}
const spec = ({ spec: value }: Decoration): Spec => value;
const signature = (items: Decoration[]) =>
  items
    .map((d) => [d.from, d.to, spec(d).id, spec(d).look].join())
    .toSorted()
    .join("\n");

/** Draws the marks of one editor. They follow the text and never enter the document. */
export function createMarks(
  view: EditorView,
  onPressable: (marks: readonly PressableMark[]) => void,
): {
  draw(marks: readonly NamedMark[]): void;
  focus(this: void, id: string | undefined): void;
  /** The marks around a position, shortest first. */
  at(position: number): string[];
  /** Where every mark is now. */
  places(): Map<string, Place>;
  /** Put marks back whose text returned. */
  restore(places: ReadonlyMap<string, Place>): void;
  close(): void;
} {
  let drawn: readonly NamedMark[] = [];
  let focused: string | undefined;
  let reported = "[]";
  // The range each mark was given. A mark follows the text from there until the app moves it.
  const given = new Map<string, TextRange>();
  // A fresh mark runs once. The app may leave it in its list for as long as it likes.
  const fresh = new Map<string, "new" | "fading" | "gone">();
  const waits = new Map<string, () => void>();
  const current = () => marksKey.getState(view.state) ?? DecorationSet.empty;

  function places() {
    const found = new Map<string, Place>();
    // A mark across a split paragraph has a part in each half.
    for (const d of current().find()) {
      if (!spec(d).id) continue;
      const part = found.get(spec(d).id);
      found.set(spec(d).id, {
        from: Math.min(d.from, part?.from ?? d.from),
        to: Math.max(d.to, part?.to ?? d.to),
      });
    }
    return found;
  }
  /** What stood here before, struck out ahead of the text that is written now. */
  function replaced({ mark, words }: NamedMark, { from }: Place): Decoration {
    const { id, replaced: old = "" } = mark;
    return Decoration.widget(
      from,
      ({ dom: { ownerDocument } }) => {
        const past = ownerDocument.createElement("del");
        past.className = "ui-report-replaced";
        past.setAttribute("aria-description", words);
        past.textContent = old;
        return past;
      },
      {
        id,
        look: old,
        key: "before-" + id + old,
        side: -1,
        ignoreSelection: true,
        marks: [],
      } satisfies Spec & Record<string, unknown>,
    );
  }
  /** What would stand here instead, drawn behind the text it replaces. */
  function replacement({ mark }: NamedMark, { to }: Place): Decoration[] {
    const { replacement: text, block } = mark;
    if (!text) return [];
    const spot = view.state.doc.resolve(to);
    return [
      Decoration.widget(
        block ? (block.first ? spot.before(1) : spot.after(1)) : to,
        ({ dom: { ownerDocument } }) => {
          const next = ownerDocument.createElement("ins");
          next.className = "ui-report-replacement";
          // The gap in front stands for a space, which would be left alone at the end of a line.
          next.textContent = text.trimStart() || text;
          // Words that come in are all there is to press.
          if (mark.onPress) next.dataset.press = mark.id;
          if (block) {
            next.classList.add("ui-report-" + block.kind);
            next.dataset.block = "true";
          }
          return next;
        },
        {
          id: "",
          look: text,
          key: "instead-" + mark.id + text,
          side: -1,
          ignoreSelection: true,
          marks: [],
        } satisfies Spec & Record<string, unknown>,
      ),
    ];
  }
  /** Where the block of a place begins. */
  function blockAt(position: number) {
    const spot = view.state.doc.resolve(position);
    return spot.depth ? spot.before(1) : position;
  }
  function decorate({ mark, words }: NamedMark, { from, to }: Place): Decoration {
    const phase = fresh.get(mark.id);
    const attributes = {
      class: "ui-report-mark",
      "data-mark": mark.kind,
      "aria-description": words,
      ...(phase === "fading" && { "data-fading": "true" }),
      ...(mark.onPress && { "data-press": "true" }),
      ...(mark.id === focused && { "data-focused": "true" }),
      ...(mark.replacement !== undefined && { "data-replaced": "true" }),
      ...(mark.block && { "data-block": "true" }),
      ...(mark.replaced !== undefined && { "data-written": "true" }),
      ...(phase && { style: "--ui-report-fade:" + FADE_MS + "ms" }),
    };
    const look: Spec = { id: mark.id, look: JSON.stringify(attributes) };
    if (mark.whole) {
      const start = blockAt(from);
      const end = start + (view.state.doc.nodeAt(start)?.nodeSize ?? 0);
      return Decoration.node(start, end, attributes, look);
    }
    if (from < to) return Decoration.inline(from, to, { ...attributes, nodeName: "mark" }, look);
    // Text that is only removed, or not there yet, has a place but no width.
    return Decoration.widget(
      from,
      ({ dom: { ownerDocument } }) => {
        const point = ownerDocument.createElement("mark");
        for (const [name, value] of Object.entries(attributes)) point.setAttribute(name, value);
        point.dataset.empty = "true";
        return point;
      },
      { ...look, key: mark.id + look.look, side: -1, ignoreSelection: true, marks: [] },
    );
  }
  function render(live = places()) {
    const { doc, tr } = view.state;
    const next: Decoration[] = [];
    const pressable: (Place & PressableMark)[] = [];
    for (const item of drawn) {
      const { id, range, onPress } = item.mark;
      if (fresh.get(id) === "gone") continue;
      let at = live.get(id);
      if (!jsonEqual(given.get(id), range)) {
        at = positions(doc, range);
        if (at) given.set(id, range);
      }
      if (!at) continue;
      if (item.mark.replaced) next.push(replaced(item, at));
      if (!item.mark.replaced || at.from < at.to) next.push(decorate(item, at));
      next.push(...replacement(item, at));
      if (onPress) {
        const quote = doc.textBetween(at.from, at.to, " ").trim().slice(0, 80);
        pressable.push({ ...at, id, quote });
      }
    }
    if (signature(next) !== signature(current().find()))
      view.dispatch(tr.setMeta(marksKey, DecorationSet.create(doc, next)));
    const list = pressable
      .toSorted((a, b) => a.from - b.from)
      .map(({ id, quote }) => ({ id, quote }));
    if (JSON.stringify(list) !== reported) {
      reported = JSON.stringify(list);
      onPressable(list);
    }
  }
  function advance(id: string, phase: "fading" | "gone", after: number) {
    const timer = setTimeout(() => {
      fresh.set(id, phase);
      if (!view.composing) render();
      if (phase === "fading") advance(id, "gone", FADE_MS);
    }, after);
    waits.set(id, () => clearTimeout(timer));
  }
  return {
    draw(marks) {
      drawn = marks;
      const present = new Map(marks.map(({ mark }) => [mark.id, mark.kind]));
      for (const id of fresh.keys())
        if (!fades(present.get(id))) {
          waits.get(id)?.();
          fresh.delete(id);
        }
      for (const id of given.keys()) if (!present.has(id)) given.delete(id);
      for (const { mark } of marks)
        if (fades(mark.kind) && !fresh.has(mark.id)) {
          fresh.set(mark.id, "new");
          // The tint is for a person to see, so it starts with the text in sight.
          let shown = false;
          const cancel = whenShown(view.dom, () => {
            shown = true;
            advance(mark.id, "fading", FRESH_MS);
          });
          if (!shown) waits.set(mark.id, cancel);
        }
      render();
    },
    focus(id) {
      focused = id;
      render();
    },
    at: (position) =>
      current()
        .find(position, position)
        .toSorted((a, b) => a.to - a.from - (b.to - b.from))
        .map((d) => spec(d).id)
        .filter(Boolean),
    places,
    restore: (back) => render(new Map([...places(), ...back])),
    close() {
      for (const cancel of waits.values()) cancel();
    },
  };
}

/** Rides along with an edit that takes the text of a comment or mark away. Undoing the edit undoes
 * this step too, which gives the range back. It never changes the document. */
export class AnchorStep extends Step {
  readonly kind: "comment" | "mark";
  readonly id: string;
  readonly at: Place;
  /** Both ends of the edit itself. History joins typing that touches the previous edit. */
  readonly edit: Place;
  readonly restores: boolean;
  constructor(kind: "comment" | "mark", id: string, at: Place, edit: Place, restores = false) {
    super();
    this.kind = kind;
    this.id = id;
    this.at = at;
    this.edit = edit;
    this.restores = restores;
  }
  override apply(doc: RichNode): StepResult {
    return StepResult.ok(doc);
  }
  override getMap(): StepMap {
    return new StepMap([this.edit.from, 0, 0, this.edit.to, 0, 0]);
  }
  override invert(): AnchorStep {
    return new AnchorStep(this.kind, this.id, this.at, this.edit, !this.restores);
  }
  override map(mapping: Mappable): AnchorStep {
    const at = { from: mapping.map(this.at.from, 1), to: mapping.map(this.at.to, -1) };
    const edit = { from: mapping.map(this.edit.from), to: mapping.map(this.edit.to) };
    return new AnchorStep(this.kind, this.id, at, edit, this.restores);
  }
  override toJSON(): object {
    return { stepType: "anchor", kind: this.kind, id: this.id, at: this.at, edit: this.edit };
  }
}
