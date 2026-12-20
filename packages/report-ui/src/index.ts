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
export interface ReportPanelProps {
  state: DocumentState;
  command: (cmd: DocumentCommand) => Promise<boolean>;
  view: ReportView;
  onView: (view: ReportView) => void;
  readOnly: boolean;
  onSource: (origin: Origin, revisionId?: string) => void;
}
export interface ReportAdapters {
  Editor: ComponentType<StructuredEditorProps<Report, TextRange, CommentMapping>>;
  Preview: ComponentType<ReportPreviewProps>;
  ids: IdSource;
}
export { reportCopy } from "./copy.ts";
export { createReportUi, type ReportUi } from "./panel.tsx";
export { sections, visibleReport } from "./projection.ts";
