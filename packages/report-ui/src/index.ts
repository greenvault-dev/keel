import type { IdSource } from "@keel-kit/base";
import type {
  CommentMapping,
  DocumentCommand,
  DocumentState,
  Origin,
  Report,
  TextRange,
} from "@keel-kit/documents";
import type { ReportView } from "@keel-kit/documents/resume";
import type {
  MenuItemProps,
  MenuProps,
  ReportPreviewProps,
  StructuredEditorProps,
  UiRegistry,
} from "@keel-kit/ui-contracts";
import type { ComponentType, ReactNode } from "react";
import type { Hold } from "./draft.ts";
export interface ReportPanelProps {
  state: DocumentState;
  backup?: "saving" | "saved";
  /** A new request object reopens the comparison on the current document. */
  initialCompare?: boolean | object;
  /** Open the named proposal when the host supplies a new request. */
  initialReview?: { changeId: string };
  revisionLink?: (documentId: string, revisionId: string, approvedId?: string) => string;
  command: (cmd: DocumentCommand) => Promise<boolean>;
  view: ReportView;
  onView: (view: ReportView) => void;
  readOnly: boolean;
  paused?: boolean;
  input?: Report;
  onSource?: (origin: Origin, revisionId?: string) => void;
}
export interface ReportEditorProps
  extends StructuredEditorProps<Report, TextRange, CommentMapping> {
  Menu?: (
    props: Omit<MenuProps<UiRegistry, ReactNode>, "items"> & {
      readonly items: readonly MenuItemProps<never>[];
    },
  ) => ReactNode;
  onComment?(range: TextRange): void;
  onSuggest?(range: TextRange): void;
  onRemoveRow?(description: string, remove: () => void): void;
}
export interface ReportAdapters {
  Editor: ComponentType<ReportEditorProps>;
  Preview: ComponentType<ReportPreviewProps>;
  ids: IdSource;
  hold?: Hold;
}
export { reportCopy } from "./copy.ts";
export { createDraft, type Draft, type DraftSnapshot, type Hold } from "./draft.ts";
export { createReportUi, type ReportUi } from "./panel.tsx";
export type { PersistedReportProps, ReportHost, ReportScope } from "./persisted.tsx";
export { sections, visibleReport } from "./projection.ts";
export {
  checkedView,
  createReading,
  createReadingCache,
  type Reading,
  versionExists,
} from "./resume.ts";
