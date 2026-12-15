import { msg } from "@keel-kit/copy";
import type { NavEntry, NavSource } from "../index.ts";
import { shellCopy } from "../index.ts";
export function memoryNavSource<I extends string = string>(): NavSource<I> & {
  set(rows: readonly NavEntry<I>[]): void;
} {
  const subs = new Set<() => void>();
  let rows: readonly NavEntry<I>[] = [];
  return {
    id: "dynamic",
    group: { id: "live", order: 0, title: msg(shellCopy, "navigation") },
    entries: () => rows,
    set(next) {
      rows = [...next];
      for (const cb of subs) cb();
    },
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
  };
}
