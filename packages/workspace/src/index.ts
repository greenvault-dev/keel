import type { Route } from "@keel-kit/app-shell";
import type { Shell, ShellOptions } from "@keel-kit/app-shell/react";
import type { ChatStore } from "@keel-kit/chat-state";
import type { ChatProps, ChatRegistry, ChatUiOptions } from "@keel-kit/chat-ui";
import type { Label } from "@keel-kit/copy";
import type {
  DocumentOutput,
  OriginQuery,
  OriginResolver,
  ResumeKey,
  SourceRequest,
  Task,
  TaskIndex,
} from "@keel-kit/documents";
import type { ReloadHolds } from "@keel-kit/installable";
import type { PersistedReportProps, ReportHost, ReportUi } from "@keel-kit/report-ui";
import type { Form, ShellPanel } from "@keel-kit/ui-contracts";
import type { ComponentType } from "react";
import type { LibraryProps, RenameTarget } from "./library.tsx";
import type { WorkspaceRoutes, workspacePane } from "./routes.ts";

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
  routes?: WorkspaceRoutes;
  holds: ReloadHolds;
  chat: Pick<
    ChatUiOptions<R>,
    "content" | "scheduler" | "speakerFor" | "chainCollapse" | "products"
  >;
  PersistedReport: ReportUi["PersistedReport"];
  Options?: ComponentType<OptionsProps>;
  /** Convert a logical destination to a shareable URL with the host's route codec. */
  link?(this: void, route: Route): string;
  canRestoreFocus?(): boolean;
}

export type WorkspacePane = Exclude<ReturnType<typeof workspacePane>, "preview">;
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

export type WorkspaceLayer =
  | { kind: "tasks" | "new" | "options" }
  | ({ kind: "rename" } & RenameTarget)
  | ({ kind: "source"; changeId?: string } & Omit<OriginQuery, "origin"> &
      Partial<Pick<OriginQuery, "origin">>);

/** Surface props and navigation actions, independent of any frame or pane placement. */
export interface WorkspaceController {
  route: Route;
  form: Form;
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

export type WorkspaceReportProps = WorkspaceSurfaceProps & Pick<PersistedReportProps, "landmark">;

export interface WorkspaceUi {
  Workspace: ComponentType<WorkspaceProps>;
  Chat: ComponentType<ChatProps>;
  Library: ComponentType<LibraryProps>;
  Report: ComponentType<WorkspaceReportProps>;
  Conversation: ComponentType<WorkspaceSurfaceProps>;
  Rail: ComponentType<WorkspaceSurfaceProps>;
  Layers: ComponentType<WorkspaceSurfaceProps>;
  useWorkspaceController(this: void, props?: WorkspaceProps): WorkspaceController;
  useProviderProps: Shell["useProviderProps"];
}

export { workspaceCopy } from "./copy.ts";
export { createLibrary, type LibraryProps, type RenameTarget, useLibrary } from "./library.tsx";
export {
  target as workspaceRoute,
  type WorkspaceRouteOptions,
  type WorkspaceRoutes,
  workspaceApp,
  workspaceRoutes,
} from "./routes.ts";
export { createWorkspace } from "./view.tsx";
