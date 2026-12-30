import type { Route } from "@keel-kit/app-shell";
import type { Shell, ShellOptions } from "@keel-kit/app-shell/react";
import type { ChatStore, ChatTransport } from "@keel-kit/chat-state";
import type { ThreadSource, ThreadSummary } from "@keel-kit/chat-state/threads";
import type {
  ChatProps,
  ChatRegistry,
  ChatUiOptions,
  ComposerOptions,
  LimitAction,
  ResultRowProps,
} from "@keel-kit/chat-ui";
import type { Label, MessageRef } from "@keel-kit/copy";
import type {
  DocumentOutput,
  OriginQuery,
  OriginResolver,
  ResumeKey,
  SourceRequest,
  Task,
  TaskIndex,
  TaskStarted,
} from "@keel-kit/documents";
import type { ReloadHolds } from "@keel-kit/installable";
import type { PersistedReportProps, ReportHost, ReportUi } from "@keel-kit/report-ui";
import type { Form, PaneRange, ShellPanel } from "@keel-kit/ui-contracts";
import type { ComponentType } from "react";
import type { LibraryProps, RenameTarget } from "./library.tsx";
import type { WorkspaceRoutes, workspacePane } from "./routes.ts";

/** What only the app knows about a task. The task itself names what it may change and may read. */
export interface TaskAbout {
  /** The names of the tools that ask before they run, such as "Sending". */
  asksBefore?: readonly Label[];
  /** How much of its limit is used, from 0 to 1. Leave it out where there is no limit. */
  used?: number;
  /** What came of it besides its edits, such as "sent to Mira". It stands in the row of a started task once that is
   * done, after the number of places. */
  outcome?: Label;
  /** Stands at the end of the chat once the limit was reached, such as "Raise and continue". Leave it out for a person
   * who may not raise the limit. */
  limitAction?: LimitAction;
}
export interface WorkspaceHost
  extends Required<Omit<ReportHost, "unsaved">>,
    Pick<ReportHost, "unsaved"> {
  tasks: TaskIndex;
  origins: OriginResolver;
  chat(sessionKey: string, documentId: string): ChatStore;
  /** What goes on in the conversations, by session key. The list of tasks then says where an answer is needed. */
  threads?: ThreadSource;
  /** Stops a conversation that works, or sends it the message that goes on with its last answer. It may not be open,
   * so this must neither open it nor count it as seen. Usually it is the transport of the chat stores, with the
   * `meta` that the app gives its messages. Without it only an open chat has Stop and Continue. */
  dispatch?: ChatTransport["dispatch"];
  /** Read again each time the workspace draws. Tell `threads` when it changes. */
  about?(task: Task): TaskAbout | undefined;
  /** Makes a task at once. `title` is what it is called until the host finds a better name, for example in the first
   * message. */
  createTask?(title: string): Promise<Task>;
  rename?(target: RenameTarget["target"], id: string, title: string): Promise<void>;
  /** The most characters `rename` takes. */
  nameLimit?: number;
}

export interface OptionsProps {
  documentId?: string;
  close(this: void): void;
}
/** The conversation's options. The workspace itself supplies the renderer, the reload holds and the keyboard slot. */
export interface WorkspaceChatOptions<R extends ChatRegistry>
  extends Omit<ChatUiOptions<R>, "ui" | "holds">,
    Pick<ChatProps, "empty"> {
  /** Without it: the usual placeholder and send key, and no images. `emptyPlaceholder` stands in the message box
   * while the report has no text. */
  composer?: Partial<Omit<ComposerOptions, "slot" | "onFocusChange">> & {
    emptyPlaceholder?: MessageRef;
  };
}
/** What an app puts into the one line at the top of each pane. */
export interface WorkspaceHeaders {
  /** Above the tasks, such as the app's name. Nothing without it. */
  rail?: ComponentType<WorkspaceSurfaceProps>;
  /** After the title. The state, main action and menu of the report without it. `false` leaves the line out, with
   * the buttons in it. */
  report?: ComponentType<WorkspaceSurfaceProps> | false;
  chat?: ComponentType<WorkspaceSurfaceProps> | false;
}
export interface WorkspaceOptions<R extends ChatRegistry>
  extends Pick<ShellOptions<R>, "ui" | "navigator" | "storage" | "form" | "slot" | "scroll"> {
  host: WorkspaceHost;
  routes?: WorkspaceRoutes;
  holds: ReloadHolds;
  chat: WorkspaceChatOptions<R>;
  /** What `createReportUi` returned. An app can hand in its own part under one of these names. */
  reports: Pick<ReportUi, "openReport" | "usePlace" | "PersistedReport" | "ReportStatus">;
  Options?: ComponentType<OptionsProps>;
  headers?: WorkspaceHeaders;
  /** Convert a logical destination to a shareable URL with the host's route codec. */
  link?(this: void, route: Route): string;
  canRestoreFocus?(): boolean;
}

export type WorkspacePane = Exclude<ReturnType<typeof workspacePane>, "preview">;
export interface WorkspaceLayout {
  main: WorkspacePane;
  secondarySide: NonNullable<ShellPanel["panelSide"]>;
  rail: boolean;
  /** The range and opening width of each pane while it stands beside the main one. PANE_WIDTHS without it. */
  paneWidths?: Partial<Record<WorkspacePane, PaneRange>>;
}
export interface WorkspaceProps {
  readOnly?: boolean;
  hideSource?: boolean;
  layout?: WorkspaceLayout;
}

export type WorkspaceLayer =
  | { kind: "tasks" | "create-failed" | "options" }
  | { kind: "failed"; message: Label }
  | ({ kind: "rename" } & RenameTarget)
  | ({ kind: "source"; changeId?: string } & Omit<OriginQuery, "origin"> &
      Partial<Pick<OriginQuery, "origin">>);

/** Surface props and navigation actions, independent of any frame or pane placement. */
export interface WorkspaceController {
  route: Route;
  form: Form;
  /** Undefined while it loads, null when it could not be loaded. */
  library: LibraryProps | null | undefined;
  entry: ResumeKey | undefined;
  task: Task | undefined;
  /** What goes on in its conversation, if the host has `threads`. */
  thread: ThreadSummary | undefined;
  /** What the host says about it. */
  about: TaskAbout | undefined;
  /** Whether a task that is not open needs input. */
  calls: boolean;
  /** The name of the document and of the conversation. */
  titles: Readonly<Record<WorkspacePane, Label>>;
  pane: WorkspacePane;
  /** Whether a conversation belongs to what is open. While the library loads, the address decides. */
  hasChat: boolean;
  report: PersistedReportProps | undefined;
  chat: ChatProps | undefined;
  readOnly: boolean;
  hideSource: boolean;
  layer: WorkspaceLayer | undefined;
  sources: readonly SourceRequest[] | undefined;
  /** Loads the list again. Settles when that is done, also when it failed. */
  refresh(this: void): Promise<void>;
  show(this: void, layer: WorkspaceLayer): void;
  close(this: void): void;
  /** `replace` leaves no step for Back, for an arrangement that shows both panes. */
  switchPane(this: void, next: WorkspacePane, opts?: { replace?: boolean }): void;
  /** Opens a task, at `pane` where one fills the screen. Without it, at its chat if it needs input, and otherwise at
   * the pane that it had. */
  openTask(this: void, task: Task, pane?: WorkspacePane): void;
  /** Brings the draft of a document on screen, also when its pane is hidden. The functions of the open report
   * then say what to show there. */
  showDraft(this: void, documentId: string): void;
  /** Goes to a saved version, to the result of a task, to the places of an edit or to the first open suggestion. */
  openOutput(this: void, output: DocumentOutput, compare?: boolean): void;
  /** The new name of what the `rename` layer names. */
  submitName(this: void, name: string): Promise<void>;
}

export interface WorkspaceSurfaceProps {
  controller: WorkspaceController;
}

export interface WorkspaceRailProps extends WorkspaceSurfaceProps {
  /** The place names the list already, as a drawer does. The rail then leaves its own headings out. */
  titled?: boolean;
}

export type WorkspaceReportProps = WorkspaceSurfaceProps &
  Pick<PersistedReportProps, "landmark" | "header" | "children">;

export interface WorkspaceOutputProps {
  output: DocumentOutput;
}

export interface WorkspaceUi<R extends ChatRegistry = ChatRegistry> {
  Workspace: ComponentType<WorkspaceProps>;
  Chat: ComponentType<ChatProps>;
  Library: ComponentType<LibraryProps>;
  Report: ComponentType<WorkspaceReportProps>;
  Conversation: ComponentType<WorkspaceSurfaceProps>;
  Rail: ComponentType<WorkspaceRailProps>;
  Layers: ComponentType<WorkspaceSurfaceProps>;
  /** The small line under the name of a task that a conversation started. A press opens its steps and what it may do.
   * It stands in the header of the chat, unless `headers.chat` takes its place. */
  TaskLine: ComponentType<WorkspaceSurfaceProps>;
  /** One result in the chat: a link to a saved version or to the result of a task, or a row for each of `useResults`. */
  Output: ComponentType<WorkspaceOutputProps>;
  useWorkspaceController(this: void, props?: WorkspaceProps): WorkspaceController;
  /** What an edit or its suggestions say in the chat, and what can be done about them now. Spread one on
   * `ResultRow`, or put its functions elsewhere. A saved version and the kept result of a task have none. */
  useResults(this: void, output: DocumentOutput): readonly ResultRowProps<R>[];
  /** The row of a task in the conversation that started it: what it does now, with Open, Stop and Continue as they fit,
   * and what it changed once it has finished. Spread it on `ResultRow`, or put its functions elsewhere. */
  useStartedTask(this: void, started: TaskStarted): ResultRowProps<R>;
  /** The frame of `Workspace`, for an arrangement of your own. Its provider props belong on UiProvider. */
  shell: Shell;
}

export { workspaceCopy } from "./copy.ts";
export {
  createLibrary,
  type LibraryProps,
  type RenameTarget,
  type TaskState,
  useLibrary,
} from "./library.tsx";
export {
  type ResultsOptions,
  type StartedTaskOptions,
  useResults,
  useStartedTask,
} from "./results.ts";
export {
  type WorkspaceRouteOptions,
  type WorkspaceRoutes,
  workspaceRoutes,
} from "./routes.ts";
export { WORKSPACE_SURFACES, type WorkspaceSurface } from "./surfaces.ts";
export { createTaskLine, type TaskLineProps } from "./task-line.tsx";
export { type TaskCommand, taskCommands, taskState } from "./tasks.ts";
export { createWorkspace } from "./view.tsx";
