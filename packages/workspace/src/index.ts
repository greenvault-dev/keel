import type { Shell, ShellOptions } from "@keel-kit/app-shell/react";
import type { Cancel } from "@keel-kit/base";
import type { ChatStore } from "@keel-kit/chat-state";
import type { ChatProps, ChatRegistry, ChatUiOptions } from "@keel-kit/chat-ui";
import type {
  DocumentStore,
  OriginResolver,
  ResumeStore,
  Task,
  TaskIndex,
} from "@keel-kit/documents";
import type { ReloadHolds } from "@keel-kit/installable";
import type { ReportUi } from "@keel-kit/report-ui";
import type { ComponentType } from "react";
import type { LibraryProps } from "./library.tsx";
import type { WorkspaceRoutes } from "./routes.ts";

export interface WorkspaceHost {
  documents: DocumentStore;
  tasks: TaskIndex;
  resume: ResumeStore;
  origins: OriginResolver;
  chat(sessionKey: string, documentId: string): ChatStore;
  subscribe(this: void, cb: (documentId: string) => void): Cancel;
  createTask?(title: string): Promise<Task>;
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
  canRestoreFocus?(): boolean;
}

export interface WorkspaceProps {
  readOnly?: boolean;
  hideSource?: boolean;
}

export interface WorkspaceUi {
  Workspace: ComponentType<WorkspaceProps>;
  Chat: ComponentType<ChatProps>;
  Library: ComponentType<LibraryProps>;
  useProviderProps: Shell["useProviderProps"];
}

export { workspaceCopy } from "./copy.ts";
export { createLibrary, type LibraryProps } from "./library.tsx";
export {
  target as workspaceRoute,
  type WorkspaceRouteOptions,
  type WorkspaceRoutes,
  workspaceApp,
  workspaceRoutes,
} from "./routes.ts";
export { createWorkspace } from "./view.tsx";
