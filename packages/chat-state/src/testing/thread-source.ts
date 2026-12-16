import type { ThreadSource, ThreadSummary } from "../threads.ts";
export function memoryThreadSource(): ThreadSource & { set(rows: readonly ThreadSummary[]): void } {
  const subs = new Set<() => void>();
  let rows: readonly ThreadSummary[] = [];
  return {
    threads: () => rows,
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    set(next) {
      rows = structuredClone(next);
      for (const cb of subs) cb();
    },
  };
}
