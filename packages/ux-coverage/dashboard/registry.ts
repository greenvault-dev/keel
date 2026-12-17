import type { DataLabel } from "@keel-kit/copy";
import { type BaseIconId, defineIcons } from "@keel-kit/icons";
import { fromLucide } from "@keel-kit/icons/lucide";
import { defineRegistry, type StateEntry, type UiRegistry } from "@keel-kit/ui-contracts";
import { createUi, type WebUi } from "@keel-kit/ui-web";
import {
  Ban,
  CircleDashed,
  CircleDot,
  CircleMinus,
  Flag,
  NotebookText,
  RotateCcw,
  SlidersHorizontal,
  Split,
} from "lucide";
import type { ComparisonRow, State } from "../src/index.ts";

export function label(data: string): DataLabel {
  return { data };
}

type Glyph =
  | BaseIconId
  | "blocked"
  | "pending"
  | "active"
  | "partial"
  | "revisit"
  | "finding"
  | "conflict"
  | "notebook"
  | "filters";
interface Registry extends UiRegistry<Glyph, never, "entry", never> {
  readonly states: {
    coverage: Record<State, StateEntry<Glyph>>;
    comparison: Record<ComparisonRow["state"], StateEntry<Glyph>>;
  };
}

const icons = defineIcons({
  blocked: fromLucide(Ban),
  pending: fromLucide(CircleDashed),
  active: fromLucide(CircleDot),
  partial: fromLucide(CircleMinus),
  revisit: fromLucide(RotateCcw),
  finding: fromLucide(Flag),
  conflict: fromLucide(Split),
  notebook: fromLucide(NotebookText),
  filters: fromLucide(SlidersHorizontal),
});

function mark(data: string, code: string, tone: StateEntry["tone"], glyph: Glyph) {
  return { word: label(data), code, tone, glyph, activity: "none" as const };
}

export const coverage: Record<State, Required<StateEntry<Glyph>>> = {
  verified: mark("Verified", "VER", "success", "check-circle"),
  "in review": mark("In review", "REV", "info", "active"),
  partial: mark("Partial", "PAR", "warning", "partial"),
  blocked: mark("Blocked", "BLK", "danger", "blocked"),
  revisit: mark("Revisit", "VIS", "warning", "revisit"),
  unassessed: mark("Unassessed", "NEW", "neutral", "pending"),
};

const comparison = {
  unassessed: coverage.unassessed,
  revisit: coverage.revisit,
  incomplete: mark("Incomplete", "INC", "warning", "partial"),
  assessed: mark("Assessed", "ASM", "info", "active"),
  decided: mark("Decided", "DEC", "success", "check-circle"),
  conflict: mark("Conflict", "CON", "danger", "conflict"),
  retired: mark("Retired", "RET", "neutral", "blocked"),
  overridden: mark("Overridden", "OVR", "neutral", "partial"),
} satisfies Record<ComparisonRow["state"], StateEntry<Glyph>>;

const registry = defineRegistry({
  icons,
  actions: {},
  rowKinds: { entry: { leading: [], trailing: [] } },
  speakers: {},
  states: { coverage, comparison },
});
export const ui: WebUi<Registry> = createUi<Registry>(registry);
export const statusOrder: readonly State[] = Object.keys(coverage).filter((key): key is State =>
  Object.hasOwn(coverage, key),
);
