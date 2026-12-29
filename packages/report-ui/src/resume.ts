import { type Cancel, createKeyedLane } from "@keel-kit/base";
import {
  changeGroups,
  containsRange,
  contentAt,
  type DocumentState,
  type Report,
  type ReportView,
  type ResumeKey,
  ResumeStateSchema,
  type ResumeStore,
  rebaseRange,
  reportAt,
  resolveVersion,
  resumeKey,
  type ScrollAnchor,
  type TextRange,
} from "@keel-kit/documents";
import { resolveView } from "./projection.ts";

export interface Reading {
  get(this: void): ReportView | undefined;
  subscribe(this: void, cb: () => void): Cancel;
  error(this: void): boolean;
  load(): Promise<void>;
  update(view: ReportView): void;
  remember(field: "reportScroll" | "chatScroll", anchor: ScrollAnchor | null): void;
}

/** Keep a reading per authorized resume store and location for the lifetime of a binding. */
export function createReadingCache(): (store: ResumeStore, key: ResumeKey) => Reading {
  const stores = new WeakMap<ResumeStore, Map<string, Reading>>();
  return (store, key) => {
    const readings = stores.get(store) ?? new Map<string, Reading>();
    const id = resumeKey(key);
    const reading = readings.get(id) ?? createReading(store, key);
    readings.set(id, reading);
    stores.set(store, readings);
    return reading;
  };
}

/** Never let an earlier save finish after a later selection change. Coalesce only superseded views. */
export function createReading(store: ResumeStore, key: ResumeKey): Reading {
  const listeners = new Set<() => void>();
  const lane = createKeyedLane(),
    id = resumeKey(key);
  let view: ReportView | undefined,
    failed = false;
  function publish() {
    for (const cb of listeners) cb();
  }
  function update(next: ReportView) {
    view = next;
    publish();
    void lane.run(id, async () => {
      if (view !== next) return;
      const result = await store.save(key, next).catch(() => null);
      if (view !== next) return;
      failed = !result?.ok;
      publish();
    });
  }
  return {
    get: () => view,
    error: () => failed,
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    load: () =>
      lane.run(id, async () => {
        if (view) return;
        const loaded = await store.load(key).catch(() => null);
        if (view) return;
        const initial = loaded?.ok
          ? ResumeStateSchema.safeParse(loaded.value ?? { pane: "report", mode: "editing" })
          : null;
        failed = !initial?.success;
        if (initial?.success) {
          view = initial.data;
          if (key.revisionId) view.revisionId = key.revisionId;
          else delete view.revisionId;
        }
        publish();
      }),
    update,
    remember(field, anchor) {
      if (!view) return;
      const next = { ...view };
      if (anchor) next[field] = anchor;
      else delete next[field];
      update(next);
    },
  };
}

/** The caret at the end that a selection was drawn to. */
export function caretOf({ id, from, to, backward }: TextRange): TextRange {
  const at = backward ? from : to;
  return { id, from: at, to: at };
}

export function versionExists(
  state: DocumentState,
  revisionId: string | null,
  approvedId?: string,
): boolean {
  return !!resolveVersion(state, revisionId, approvedId);
}

function nearest(report: Report, original: Report | undefined, id: string) {
  if (contentAt(report, id)) return id;
  // Preserve position in the report's reading order even if the whole block was removed.
  const index =
    original?.blocks.findIndex(
      (block) =>
        block.id === id ||
        (block.kind === "table" &&
          block.rows.some((row) => row.cells.some((cell) => cell.id === id))),
    ) ?? 0;
  const block = report.blocks[Math.min(Math.max(0, index), report.blocks.length - 1)];
  return block?.kind === "table" ? block.rows[0]?.cells[0]?.id : block?.id;
}

export function checkedView(
  view: ReportView,
  state: DocumentState,
): { view: ReportView; moved: boolean } {
  const next = { ...view };
  let moved = false;
  const selected = resolveView(state, next);
  if (!selected) return { view: next, moved };
  const { report } = selected;
  const generation = view.generation ?? state.generation;
  const prior = reportAt(state, generation);
  if (view.selection) {
    const range =
      !view.revisionId && view.mode === "editing" && generation !== state.generation
        ? rebaseRange(state, generation, view.selection)
        : view.selection;
    if (range && containsRange(report, range)) next.selection = range;
    else {
      const candidate = nearest(report, prior, view.selection.id);
      // Other words in the same sentence are still the same place.
      moved = candidate !== view.selection.id;
      if (candidate) next.selection = { id: candidate, from: 0, to: 0 };
      else delete next.selection;
    }
  }
  if (view.reportScroll && !contentAt(report, view.reportScroll.id)) {
    moved = true;
    const candidate = nearest(report, prior, view.reportScroll.id);
    if (candidate) next.reportScroll = { id: candidate, offset: 0 };
    else delete next.reportScroll;
  }
  if (!view.revisionId) next.generation = state.generation;
  if (view.groupId && !changeGroups(state).some((g) => g.id === view.groupId)) delete next.groupId;
  // Who restores a revision knows that the text is another one.
  const replaced = state.history.some((h) => h.restored && h.generation > generation);
  return { view: next, moved: moved && !replaced };
}
