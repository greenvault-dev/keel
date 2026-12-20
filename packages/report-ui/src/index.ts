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
import type { ReportPreviewProps, StructuredEditorProps } from "@keel-kit/ui-contracts";
import type { ComponentType } from "react";
import type { Hold } from "./draft.ts";
export interface ReportPanelProps {
  state: DocumentState;
  command: (cmd: DocumentCommand) => Promise<boolean>;
  view: ReportView;
  onView: (view: ReportView) => void;
  readOnly: boolean;
  paused?: boolean;
  input?: Report;
  onSource?: (origin: Origin, revisionId?: string) => void;
}
export interface ReportAdapters {
  Editor: ComponentType<StructuredEditorProps<Report, TextRange, CommentMapping>>;
  Preview: ComponentType<ReportPreviewProps>;
  ids: IdSource;
  hold?: Hold;
}
export { reportCopy } from "./copy.ts";
export { createDraft, type Draft, type DraftSnapshot, type Hold } from "./draft.ts";
export { createReportUi, type ReportUi } from "./panel.tsx";
export type { PersistedReportProps, ReportHost } from "./persisted.tsx";
export { sections, visibleReport } from "./projection.ts";
export {
  checkedView,
  createReading,
  createReadingCache,
  type Reading,
  versionExists,
} from "./resume.ts";
