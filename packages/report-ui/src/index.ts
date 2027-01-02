import type { IdSource } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import type { CommentMapping, Report, TextRange } from "@keel-kit/documents";
import type {
  MenuItemProps,
  MenuProps,
  ReportPreviewProps,
  StructuredEditorProps,
  UiRegistry,
} from "@keel-kit/ui-contracts";
import type { ComponentType, ReactNode, Ref } from "react";
import type { ReportEdit } from "./change-list.ts";
import type { ChangeCardProps, VersionProps } from "./changes.tsx";
import type { ComparisonProps } from "./comparison.tsx";
import type { Draft, Hold } from "./draft.ts";
import type { ReportTextProps } from "./parts.tsx";
/** What a mark tells the reader. `fresh` was just changed by someone else and fades by itself. `place` is what
 * somebody asked to see and fades too. `change` is a suggestion that waits here. `comment` has a note attached. `highlight` stays for
 * as long as the app lists it. */
export type ReportMarkKind = "fresh" | "place" | "change" | "comment" | "highlight";
export interface ReportMark {
  /** Unique among the marks of one editor. */
  id: string;
  kind: ReportMarkKind;
  /** The place in the current value. The mark follows the text until the app gives another range. */
  range: TextRange;
  /** Covers all of the block or table that holds `range`. */
  whole?: true;
  /** Names the mark for a screen reader in place of the usual word for its kind. */
  label?: Label;
  /** Makes the mark an action, by pointer and by keyboard. */
  onPress?(this: void): void;
  /** What a suggestion puts here. The present text is struck out and this stands behind it. */
  replacement?: string;
  /** The replacement becomes a block of its own, behind the one that holds `range` or ahead of it. */
  block?: ReportEdit["block"];
  /** For a suggestion that is being written: what it took away here. It is struck out ahead of the text at `range`,
   * which is new. Empty when nothing was there. */
  replaced?: string;
}
/** What one press of Undo or Redo does. The answer is a sentence to tell the person, if there is one. */
export type HistoryStep = (this: void) => Promise<Label | undefined>;
export interface ReportEditorHandle {
  /** Scroll a range into view when it is out of sight. The caret and the focus stay where they are. */
  reveal(range: TextRange): void;
  /** Put the caret or a selection somewhere, for a text that has the focus. Without the focus nothing happens. */
  select(range: TextRange): void;
  /** Where a mark is on the screen, to place something beside it. Null when it is not shown. */
  markRect(id: string): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
}
export interface ReportEditorProps
  extends StructuredEditorProps<Report, TextRange, CommentMapping> {
  Menu?: (
    props: Omit<MenuProps<UiRegistry, ReactNode>, "items"> & {
      readonly items: readonly MenuItemProps<"add" | "comment" | "edit" | "delete">[];
    },
  ) => ReactNode;
  onComment?(range: TextRange): void;
  onSuggest?(range: TextRange): void;
  onRemoveRow?(description: string, remove: () => void): void;
  /** The app's own Undo and Redo, for the keys and the menu. Null means that there is nothing to take back or to
   * repeat. Without them the editor keeps a history of the typing it saw itself. */
  history?: { readonly undo: HistoryStep | null; readonly redo: HistoryStep | null };
  /** Shown while the report is empty. */
  placeholder?: Label;
  /** Marks drawn over the text. They never change the document. */
  marks?: readonly ReportMark[];
  /** Something to stand beside the text. The editor keeps an invisible box over the first of these marks, and
   * over the others that are close to it, and gives it to `ref` as an anchor. It gives null while the text is out
   * of sight or fills a phone. */
  beside?: { readonly marks: readonly string[]; ref(this: void, box: HTMLElement | null): void };
  ref?: Ref<ReportEditorHandle>;
}
export interface DocumentPlace extends VersionProps {
  ChangeCard: ComponentType<ChangeCardProps>;
  Menu: NonNullable<ReportEditorProps["Menu"]>;
  ids: IdSource;
}
export type WorkbookPlace = DocumentPlace;
export interface ReportAdapters {
  /** Optional export sheet. Its host prepares the audience copy for the version on screen. */
  Export?: ComponentType<VersionProps>;
  /** Optional host actions beside a text document, including a new, empty draft. */
  TextActions?: ComponentType<ReportTextProps>;
  /** Supplied by hosts that create a new deck from a saved report. */
  CreatePresentation?: ComponentType<{ documentId: string; revisionId: string }>;
  Presentation?: ComponentType<DocumentPlace>;
  PresentationComparison?: ComponentType<ComparisonProps>;
  /** Optional for hosts that only open reports. */
  Workbook?: ComponentType<WorkbookPlace>;
  WorkbookComparison?: ComponentType<ComparisonProps>;
  Editor: ComponentType<ReportEditorProps>;
  Preview: ComponentType<ReportPreviewProps>;
  ids: IdSource;
  hold?: Hold;
  /** A paragraph or cell was edited and the author has moved on. */
  onLeave?(this: void, draft: Draft, id: string): void;
}
export { type ReportChange, type ReportEdit, redoBlocked } from "./change-list.ts";
export {
  type ChangeCardProps,
  type ChangeListProps,
  type ReportPrimitives,
  type ResultName,
  useReport,
  type VersionProps,
} from "./changes.tsx";
export type { ComparisonProps } from "./comparison.tsx";
export { reportCopy } from "./copy.ts";
export { createDraft, type Draft, type DraftSnapshot, type Hold } from "./draft.ts";
export type {
  HistoryParts,
  ReportLayersProps,
  ReportStatusProps,
  RestoreCardProps,
  VersionComparisonProps,
} from "./history.tsx";
export { createReportUi, type ReportUi } from "./panel.tsx";
export type {
  CommentListProps,
  ReportParts,
  ReportProblemProps,
  ReportTextProps,
} from "./parts.tsx";
export type { PersistedReportProps, ReportScope } from "./persisted.tsx";
export { sections } from "./projection.ts";
export type {
  OpenReport,
  ReportAnswer,
  ReportFocus,
  ReportHost,
  ReportLayer,
  ReportNews,
  ReportNow,
} from "./report.ts";
export { createReadingCache, type Reading } from "./resume.ts";
export { REPORT_SURFACES, type ReportSurface } from "./surfaces.ts";
export { approvalOf, versionLabel } from "./versions.ts";
