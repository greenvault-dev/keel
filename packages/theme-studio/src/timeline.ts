import type { Clock } from "@keel-kit/base";
import type { ThemeDocument } from "@keel-kit/theme";
import { useMemo, useState } from "react";
import { type Project, startProject } from "./project.ts";
import type { ThemeRecord } from "./store.ts";

interface Timeline {
  past: readonly Project[];
  draft?: Project;
  future: readonly Project[];
  group?: { key: string; at: number };
}
const empty: Timeline = { past: [], future: [] };
export interface Editing {
  current: Project;
  change: (doc: ThemeDocument, extras?: Partial<Omit<Project, "doc">>, group?: string) => void;
  undo: (() => void) | undefined;
  redo: (() => void) | undefined;
}

// The store persists theme documents. Keep authoring metadata with the corresponding
// revisions in this editor and use project files to transfer it between sessions.
const key = (r: ThemeRecord) => JSON.stringify([r.savedAt, r.doc]);
function project(r: ThemeRecord, metadata: Map<string, Project>) {
  return metadata.get(key(r)) ?? startProject(r.doc);
}
export function useTimeline(
  saved: ThemeRecord | undefined,
  clock: Clock,
  announce: (v: string) => void,
): {
  editing: Editing | undefined;
  dirty: boolean;
  clear(): void;
  resetStore(): void;
  restore(r: ThemeRecord): void;
  saved(r: ThemeRecord): void;
} {
  const [state, set] = useState<Timeline>(empty);
  const [metadata, remember] = useState(new Map<string, Project>());

  const initial = useMemo(() => saved && project(saved, metadata), [saved, metadata]);
  const current = state.draft ?? initial;
  function move(next: Timeline) {
    if (initial && JSON.stringify(next.draft) === JSON.stringify(initial)) {
      set({ past: next.past, future: next.future });
      announce("");
    } else {
      set(next);
      announce("Unsaved changes");
    }
  }
  function change(doc: ThemeDocument, extras: Partial<Omit<Project, "doc">> = {}, group?: string) {
    if (!current) return;
    const draft = { ...current, ...extras, doc: { ...doc, id: current.doc.id } };
    if (JSON.stringify(current) === JSON.stringify(draft)) return;
    const at = clock.now();
    const merge = group && state.group?.key === group && at - state.group.at < 700;
    move({
      draft,
      past: merge ? state.past : [...state.past.slice(-79), current],
      future: [],
      ...(group ? { group: { key: group, at } } : {}),
    });
  }
  const before = state.past.at(-1),
    after = state.future[0];
  const editing: Editing | undefined = current && {
    current,
    change,
    undo:
      before &&
      (() =>
        move({ past: state.past.slice(0, -1), draft: before, future: [current, ...state.future] })),
    redo:
      after &&
      (() => move({ past: [...state.past, current], draft: after, future: state.future.slice(1) })),
  };
  return {
    editing,
    dirty: !!state.draft,
    clear() {
      set(empty);
    },
    resetStore() {
      set(empty);
      remember(new Map());
    },
    restore(r: ThemeRecord) {
      const p = project(r, metadata);
      change(p.doc, p);
    },
    saved(r: ThemeRecord) {
      if (!current) return;
      remember((rows) => new Map(rows).set(key(r), { ...current, doc: r.doc }));
      set((latest) => (latest === state ? { past: state.past, future: state.future } : latest));
    },
  };
}
