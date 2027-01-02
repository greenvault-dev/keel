import type { ReportView } from "@keel-kit/documents";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { OpenReport } from "./report.ts";

/** A part on screen that the others need to know of: a list, a text that shows what is open beside itself, or words
 * that can be chosen for a comment. */
export interface Shown {
  readonly kind: "cards" | "changes" | "comments" | "history" | "words" | "cell-editor";
}
interface Screen {
  /** The one that was used last stands at the end. */
  parts: readonly Shown[];
  readonly listeners: Set<() => void>;
}
const screens = new WeakMap<OpenReport, Screen>();
const NOTHING: readonly Shown[] = [];
function screenOf(report: OpenReport): Screen {
  const known = screens.get(report);
  if (known) return known;
  const screen: Screen = { parts: NOTHING, listeners: new Set() };
  screens.set(report, screen);
  return screen;
}
function put(report: OpenReport, parts: readonly Shown[]) {
  const screen = screenOf(report);
  screen.parts = parts;
  for (const cb of screen.listeners) cb();
}

/** The parts of this report that are on screen. */
export function useShown(report: OpenReport): readonly Shown[] {
  const get = () => screenOf(report).parts;
  return useSyncExternalStore(
    (cb) => {
      const { listeners } = screenOf(report);
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    get,
    get,
  );
}
/** Counts a part as shown for as long as it is there. `use` makes it the one that was used last. */
export function useShow(
  report: OpenReport,
  kind: Shown["kind"] | undefined,
): { me: Shown | undefined; use: () => void } {
  const [me, set] = useState<Shown>();
  const others = (part: Shown | undefined) => screenOf(report).parts.filter((p) => p !== part);
  useLayoutEffect(() => {
    if (!kind) return undefined;
    const part: Shown = { kind };
    set(part);
    // One that arrives later does not take over from the one in use.
    put(report, [part, ...others(part)]);
    return () => {
      set(undefined);
      put(report, others(part));
    };
  }, [report, kind]);
  return {
    me,
    use() {
      if (me) put(report, [...others(me), me]);
    },
  };
}
/** The part that takes a new comment: the open list, the card beside the text that was used last, or a list that
 * stands on the page. Nothing while neither is there. */
export function takesNote(parts: readonly Shown[], listOpen: boolean): Shown | undefined {
  const list = parts.findLast((p) => p.kind === "comments");
  const cards = parts.findLast((p) => p.kind === "cards");
  return listOpen ? (list ?? cards) : (cards ?? list);
}

/** A place that shows a version of the report, and how it goes to another one. */
interface Way {
  view: ReportView | undefined;
  go: (view: ReportView) => void;
}
const ways = new WeakMap<OpenReport, Set<Way>>();
/** Lets `showDraft` lead this place to the draft for as long as it is there. */
export function useWay(
  report: OpenReport | undefined,
  view: ReportView | undefined,
  go: (view: ReportView) => void,
): void {
  const way = useRef<Way>({ view, go });
  useLayoutEffect(() => {
    way.current.view = view;
    way.current.go = go;
  });
  useLayoutEffect(() => {
    if (!report) return undefined;
    const all = ways.get(report) ?? new Set<Way>();
    ways.set(report, all);
    all.add(way.current);
    return () => {
      all.delete(way.current);
    };
  }, [report]);
}
/** Shows the draft, wherever this is called from. The places of one report share their view, so one of them goes. */
export function showDraft(report: OpenReport, keys: boolean): void {
  const all = [...(ways.get(report) ?? [])];
  const way = all.find(({ view }) => view?.revisionId) ?? all.find(({ view }) => view);
  way?.go({
    pane: "report",
    mode: way.view?.mode ?? "editing",
    ...(keys && { focus: "editor" }),
  });
}
