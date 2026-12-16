import type { Phase } from "@keel-kit/agent-contract";
import type { Cancel } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
export interface ThreadSummary {
  key: string;
  title: Label;
  updatedAt: number;
  phase: Phase;
  unseen: number;
}
export interface ThreadSource {
  threads(): readonly ThreadSummary[];
  subscribe(cb: () => void): Cancel;
}
export function orderThreads(rows: readonly ThreadSummary[]): ThreadSummary[] {
  return rows.toSorted(
    (a, b) => b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}
