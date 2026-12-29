// How this reader likes to see the example. One stored value holds all of it.
import { negotiateLocale } from "@keel-kit/copy";
import { storedItem } from "@keel-kit/device";
import { browserStorage } from "@keel-kit/device/web";
import type { PreferenceStore } from "@keel-kit/ui-contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

const locales = ["en", "de"] as const;
const ViewSchema = z.object({
  main: z.enum(["report", "chat"]),
  secondarySide: z.enum(["left", "right"]),
  rail: z.boolean(),
  nativeMenus: z.boolean(),
  mode: z.enum(["system", "light", "dark"]),
  locale: z.enum(locales),
});
export type View = z.infer<typeof ViewSchema>;

const storage = browserStorage("local");
const item = storage && storedItem(storage, "workspace.view", ViewSchema);
let view: View = item?.load() ?? {
  main: "report",
  secondarySide: "right",
  rail: true,
  nativeMenus: false,
  mode: "system",
  locale: negotiateLocale(navigator.languages, locales, "en") === "de" ? "de" : "en",
};
const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
export function setView(change: Partial<View>): void {
  view = { ...view, ...change };
  item?.save(view);
  for (const cb of listeners) cb();
}
export const useView = (): View => useSyncExternalStore(subscribe, () => view);

/** Light or dark is part of the stored value. The theme belongs to the arrangement. */
export const preferencesFor = (theme: string): PreferenceStore => ({
  load: async () => ({ theme, mode: view.mode }),
  save: async ({ mode }) => setView({ mode }),
});
