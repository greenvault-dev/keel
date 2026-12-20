import type { Route } from "@keel-kit/app-shell";
import type { Shell, ShellOptions } from "@keel-kit/app-shell/react";
import type { ChatStore } from "@keel-kit/chat-state";
import type { ChatProps, ChatRegistry, ChatUiOptions } from "@keel-kit/chat-ui";
import type { Label } from "@keel-kit/copy";
import type {
  DocumentOutput,
  Library,
  OriginQuery,
  OriginResolver,
  ReportView,
  ResumeKey,
  SourceRequest,
  Task,
  TaskIndex,
} from "@keel-kit/documents";
import type { ReloadHolds } from "@keel-kit/installable";
import type { PersistedReportProps, ReportHost, ReportUi } from "@keel-kit/report-ui";
import type { Form, ShellPanel } from "@keel-kit/ui-contracts";
import type { ComponentType } from "react";

export interface WorkspaceHost extends Required<ReportHost> {
  tasks: TaskIndex;
  origins: OriginResolver;
  chat(sessionKey: string, documentId: string): ChatStore;
  createTask?(title: string): Promise<Task>;
  rename?(target: RenameTarget["target"], id: string, title: string): Promise<void>;
}

export interface OptionsProps {
  documentId?: string;
  close(this: void): void;
}
export interface WorkspaceOptions<R extends ChatRegistry>
  extends Pick<ShellOptions<R>, "ui" | "navigator" | "storage" | "form" | "slot" | "scroll"> {
  host: WorkspaceHost;
  holds: ReloadHolds;
  chat: Pick<
    ChatUiOptions<R>,
    "content" | "scheduler" | "speakerFor" | "chainCollapse" | "products"
  >;
  PersistedReport: ReportUi["PersistedReport"];
  Options?: ComponentType<OptionsProps>;
  /** Convert a logical destination to a shareable URL with the host's route codec. */
  link?(route: Route): string;
  canRestoreFocus?(): boolean;
}

export type WorkspacePane = Extract<ReportView["pane"], "report" | "chat">;
export interface WorkspaceLayout {
  main: WorkspacePane;
  secondarySide: NonNullable<ShellPanel["panelSide"]>;
  rail: boolean;
}
export interface WorkspaceProps {
  readOnly?: boolean;
  hideSource?: boolean;
  layout?: WorkspaceLayout;
}

export interface RenameTarget {
  target: "task" | "document";
  id: string;
  title: string;
}
export interface LibraryProps {
  library: Library;
  selectedTask?: string;
  selectedDocument?: string;
  openTask(this: void, task: Task): void;
  openDocument(this: void, id: string, revision: string): void;
  newTask?(this: void): void;
  rename?(this: void, item: RenameTarget): void;
  openDraft?(this: void, id: string): void;
  openSource?(this: void, id: string, revision: string): void;
  taskLink?(this: void, task: Task): string | undefined;
  documentLink?(this: void, id: string, revision: string): string;
}

export type WorkspaceLayer =
  | { kind: "tasks" | "new" | "options" }
  | ({ kind: "rename" } & RenameTarget)
  | ({ kind: "source"; changeId?: string } & Omit<OriginQuery, "origin"> &
      Partial<Pick<OriginQuery, "origin">>);

/** Surface props and navigation actions, independent of any frame or pane placement. */
export interface WorkspaceController {
  route: Route;
  form: Form;
  inset: number;
  library: LibraryProps | null | undefined;
  entry: ResumeKey | undefined;
  task: Task | undefined;
  title: Label;
  pane: WorkspacePane;
  report: PersistedReportProps | undefined;
  chat: ChatProps | undefined;
  hideSource: boolean;
  layer: WorkspaceLayer | undefined;
  sources: readonly SourceRequest[] | undefined;
  refresh(this: void): void;
  show(this: void, layer: WorkspaceLayer): void;
  close(this: void): void;
  switchPane(this: void, next: WorkspacePane): void;
  openOutput(this: void, output: DocumentOutput, compare?: boolean): void;
  submitName(this: void, name: string): Promise<void>;
}

export interface WorkspaceSurfaceProps {
  controller: WorkspaceController;
}

export interface WorkspaceUi {
  Workspace: ComponentType<WorkspaceProps>;
  Chat: ComponentType<ChatProps>;
  Library: ComponentType<LibraryProps>;
  Report: ComponentType<WorkspaceSurfaceProps>;
  Conversation: ComponentType<WorkspaceSurfaceProps>;
  Rail: ComponentType<WorkspaceSurfaceProps>;
  Layers: ComponentType<WorkspaceSurfaceProps>;
  useWorkspaceController(this: void, props?: WorkspaceProps): WorkspaceController;
  useProviderProps: Shell["useProviderProps"];
}

export { workspaceCopy } from "./copy.ts";
export { createLibrary } from "./library.tsx";
export { target as workspaceRoute, workspaceApp } from "./routes.ts";
export { createWorkspace } from "./view.tsx";
