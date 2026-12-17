import type { Action, CoverageRow, Finding, Review, State } from "./index.ts";
import { retainedReview } from "./validation.ts";

export interface Totals {
  counts: Record<State, number>;
  taskResults: Record<CoverageRow["taskResult"], number>;
  accessCounts: Record<CoverageRow["access"], number>;
  observationCounts: Record<CoverageRow["observation"], number>;
  priorities: Record<Finding["priority"], number>;
  openFindings: number;
  conflicts: number;
}

export interface Summary extends Totals {
  areas: ({ area: string | null } & Totals)[];
  roles: ({ role: string } & Totals)[];
  devices: ({ device: string } & Totals)[];
}

function totals(rows: CoverageRow[]): Totals {
  const result: Totals = {
    counts: { unassessed: 0, "in review": 0, partial: 0, blocked: 0, verified: 0, revisit: 0 },
    taskResults: { succeeded: 0, failed: 0, unknown: 0, disputed: 0 },
    accessCounts: { available: 0, limited: 0, blocked: 0, unknown: 0, disputed: 0 },
    observationCounts: { full: 0, partial: 0, none: 0, disputed: 0 },
    priorities: { high: 0, medium: 0, low: 0, unspecified: 0 },
    openFindings: 0,
    conflicts: 0,
  };
  for (const row of rows) {
    if (!row.variant.retired) {
      result.counts[row.state]++;
      result.taskResults[row.taskResult]++;
      result.accessCounts[row.access]++;
      result.observationCounts[row.observation]++;
    }
    // Retiring a path does not close its outstanding work.
    result.openFindings += row.openFindings;
    result.conflicts += row.conflicts;
    for (const finding of row.findings) if (finding.open) result.priorities[finding.priority]++;
  }
  return result;
}

export function summarize(rows: CoverageRow[]): Summary {
  return {
    ...totals(rows),
    areas: Array.from(
      Map.groupBy(rows, (r) => r.area),
      ([area, group]) => ({ area, ...totals(group) }),
    ),
    roles: Array.from(
      Map.groupBy(rows, (r) => r.variant.role),
      ([role, group]) => ({ role, ...totals(group) }),
    ),
    devices: Array.from(
      Map.groupBy(rows, (r) => r.variant.device),
      ([device, group]) => ({ device, ...totals(group) }),
    ),
  };
}

function agreed<T extends string>(values: Set<T>) {
  return values.size > 1 ? "disputed" : values.values().next().value;
}

// Live reports and historical comparison snapshots apply the same resolution and conflict rules.
export function retainedResults(
  byId: ReadonlyMap<string, Action>,
  heads: string[],
): {
  reviews: Review[];
  conflict: boolean;
  fields: Pick<CoverageRow, "reviewHeads" | "taskResult" | "access" | "observation">;
} {
  const reviewHeads: string[] = [];
  const reviews: Review[] = [];
  const results = new Set<NonNullable<Review["taskResult"]>>();
  const access = new Set<NonNullable<Review["access"]>>();
  const observations = new Set<CoverageRow["observation"]>();
  const outcomes = new Set<Review["outcome"]>();
  for (const head of heads) {
    const id = retainedReview(byId, head);
    const a = id ? byId.get(id) : undefined;
    if (a?.kind !== "review") continue;
    reviews.push(a);
    reviewHeads.push(head);
    outcomes.add(a.outcome);
    if (a.taskResult) results.add(a.taskResult);
    if (a.access) access.add(a.access);
    observations.add(a.outcome === "verified" ? "full" : a.screens.length ? "partial" : "none");
  }
  return {
    reviews,
    conflict: outcomes.size > 1 || results.size > 1 || access.size > 1,
    fields: {
      reviewHeads,
      taskResult: agreed(results) ?? "unknown",
      access: agreed(access) ?? "unknown",
      observation: agreed(observations) ?? "none",
    },
  };
}
