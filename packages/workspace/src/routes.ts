import {
  type AppManifest,
  defineApp,
  type PageSpec,
  type Route,
  type RouteCodec,
  routeCodec,
} from "@keel-kit/app-shell";
import { type KeyValueStorage, type StoredItem, storedItem } from "@keel-kit/device";
import {
  type DocumentOutput,
  type Library,
  type ResumeKey,
  ResumeKeySchema,
  type Task,
} from "@keel-kit/documents";
import { word } from "./copy.ts";

export interface WorkspaceRouteOptions {
  appId?: string;
  page?: string;
  path?: PageSpec<never>["path"];
  codec?: RouteCodec;
}

export interface WorkspaceRoutes extends Pick<AppManifest<never, unknown>, "home" | "history"> {
  readonly codec: RouteCodec;
  app<C>(this: void, component: C): AppManifest<never, C>;
  target(this: void, key: ResumeKey, pane?: string, approved?: string): Route;
  task(this: void, taskId: string): Route;
}

/** One binding supplies the host manifest, URL codec and all logical destinations. */
export function workspaceRoutes({
  appId = "documents",
  page = "workspace",
  path = "/",
  codec,
}: WorkspaceRouteOptions = {}): WorkspaceRoutes {
  function app<C>(component: C): AppManifest<never, C> {
    const title = word("workspace");
    return defineApp({
      id: appId,
      home: page,
      history: "pages",
      domains: [
        {
          id: page === "reports" ? "reports.domain" : "reports",
          group: { id: "work", title, order: 1 },
          pages: [{ id: page, title, nav: true, path, order: 1 }],
          components: { [page]: component },
        },
      ],
      chat: { placement: { desktop: "dock", phone: "home" }, title: word("chat") },
    });
  }
  const manifest = app(page);
  return {
    app,
    home: manifest.home,
    history: manifest.history,
    codec: codec ?? routeCodec(manifest),
    task: (taskId) => ({ page, params: {}, search: { task: taskId } }),
    target: (key, pane, approved) => ({
      page,
      params: {},
      search: {
        ...(key.taskId && { task: key.taskId }),
        document: key.documentId,
        ...(key.revisionId && { revision: key.revisionId }),
        ...(pane && { pane }),
        ...(approved && { approved }),
      },
    }),
  };
}

export const defaultRoutes: WorkspaceRoutes = workspaceRoutes();
export const workspaceApp: WorkspaceRoutes["app"] = defaultRoutes.app;
export const target: WorkspaceRoutes["target"] = defaultRoutes.target;

/** Only workspaces with a bound conversation can select the chat pane. */
export function workspacePane(
  value: string | undefined,
  hasTask: boolean,
): "chat" | "preview" | "report" {
  if (value === "chat" && hasTask) return value;
  return value === "preview" ? value : "report";
}

export function outputRoute(
  routes: WorkspaceRoutes,
  route: Route,
  output: DocumentOutput,
  compare = false,
): Route {
  const destination = routes.target(
    {
      taskId: route.search.task ?? null,
      documentId: output.documentId,
      revisionId: output.kind === "saved" ? output.revisionId : null,
    },
    "report",
  );
  if (output.kind === "proposed" && output.changeId) destination.search.change = output.changeId;
  if (output.kind === "saved" && compare) destination.search.compare = "1";
  return destination;
}

export function taskPointer(
  storage: KeyValueStorage | null,
  taskId: string,
): StoredItem<ResumeKey> | null {
  return storage && storedItem(storage, "task." + taskId, ResumeKeySchema);
}

export function taskKey(task: Task, storage: KeyValueStorage | null): ResumeKey | undefined {
  const saved = taskPointer(storage, task.id)?.load();
  if (saved?.taskId === task.id && task.documentIds.includes(saved.documentId)) return saved;
  const documentId = task.documentIds[0];
  return documentId ? { documentId, taskId: task.id, revisionId: null } : undefined;
}

/** Never fall back to another task or document for an unauthorized deep link. */
export function resolveRoute(
  { search }: Route,
  library: Library,
  storage: KeyValueStorage | null,
): ResumeKey | undefined {
  const task =
    search.task !== undefined
      ? library.tasks.find((t) => t.id === search.task)
      : search.document === undefined
        ? library.tasks[0]
        : undefined;
  if (search.task !== undefined && !task) return undefined;
  if (!search.document) {
    if (
      search.document !== undefined ||
      search.revision !== undefined ||
      search.approved !== undefined
    )
      return undefined;
    if (task) {
      const key = taskKey(task, storage);
      return library.documents.some((item) => item.id === key?.documentId) ? key : undefined;
    }
    const item = library.documents[0];
    return item ? { taskId: null, documentId: item.id, revisionId: item.head } : undefined;
  }
  if (
    (task && !task.documentIds.includes(search.document)) ||
    !library.documents.some((d) => d.id === search.document)
  )
    return undefined;
  return {
    taskId: task?.id ?? null,
    documentId: search.document,
    revisionId: search.revision ?? null,
  };
}
