import type { Label } from "@keel-kit/copy";
import type { ThemeIssue } from "@keel-kit/theme";

export const actions = {
  addBookmark: "Add bookmark",
  removeBookmark: "Remove bookmark",
  create: "Create from colour",
  unlock: "Unlock all",
  frost: "Frost transparency",
  blur: "Blur",
  opaque: "Reduce transparency",
  replay: "Replay",
  half: "Half speed",
  reduce: "Reduce motion",
  inspect: "Inspect tokens, specimens and frames",
  inspectShort: "Inspect theme",
  studio: "Theme Studio",
  enlarge: "Expand preview",
  actual: "View at actual size",
  back: "Back to editor",
  saved: "Saved",
  working: "Working",
  close: "Close comparison",
  undo: "Undo",
  redo: "Redo",
  history: "History",
  save: "Save version",
  export: "Export",
  compare: "Compare with saved version",
  compareShort: "Compare",
  checks: "Checks",
  passed: "Checks passed",
  issues: "Check issues",
  preview: "Replay preview",
  focus: "Focus",
  exit: "Exit focus",
} as const;
export function label(data: string): Label {
  return { data };
}
export function issueLabel(issue: ThemeIssue): Label {
  return label(
    [
      issue.mode,
      issue.form,
      issue.path,
      issue.ratio !== undefined && issue.min !== undefined
        ? issue.ratio.toFixed(2) + " / " + issue.min + " minimum"
        : issue.message,
    ]
      .filter(Boolean)
      .join(" · "),
  );
}
