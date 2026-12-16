import { type Clock, systemClock } from "@keel-kit/base";
import { parseTheme, type ThemeDocument } from "@keel-kit/theme";
import { record, type ThemeRecord, type ThemeStore } from "../store.ts";
export function memoryThemeStore(
  initial: readonly ThemeDocument[] = [],
  clock: Clock = systemClock,
): ThemeStore {
  const rows = new Map<string, ThemeRecord[]>();
  for (const doc of initial) {
    const p = parseTheme(doc, "lenient");
    if (p.ok) rows.set(doc.id, [{ doc: p.value.theme, savedAt: clock.now() }]);
  }
  return {
    async list() {
      return Array.from(rows, ([id, r]) => ({ id, label: r[0]?.doc.label ?? id }));
    },
    async load(id) {
      return structuredClone(rows.get(id)?.[0] ?? null);
    },
    async save(doc, note) {
      const r = record(doc, note, clock.now());
      if (r.ok) rows.set(doc.id, [structuredClone(r.value), ...(rows.get(doc.id) ?? [])]);
      return r;
    },
    async history(id) {
      return structuredClone(rows.get(id) ?? []);
    },
  };
}
