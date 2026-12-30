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
import { isKept } from "./standing.ts";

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

/** What an address asks for. Its names in the URL are written and read here only. */
export interface Destination {
  task?: string | undefined;
  document?: string | undefined;
  revision?: string | undefined;
  pane?: string | undefined;
  approved?: string | undefined;
  /** Open on this change. */
  change?: string | undefined;
  /** Open on the comparison with the draft. */
  compare?: boolean | undefined;
}

export function readDestination({ search }: Route): Destination {
  const { task, document, revision, pane, approved, change, compare } = search;
  return { task, document, revision, pane, approved, change, compare: compare === "1" };
}

function searchOf({ compare, ...named }: Destination): Route["search"] {
  const search: Route["search"] = {};
  for (const [key, value] of Object.entries(named)) if (value) search[key] = value;
  if (compare) search.compare = "1";
  return search;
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
          id: page + ".domain",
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
    task: (taskId) => ({ page, params: {}, search: searchOf({ task: taskId }) }),
    target: (key, pane, approved) => ({
      page,
      params: {},
      search: searchOf({
        task: key.taskId ?? undefined,
        document: key.documentId,
        revision: key.revisionId ?? undefined,
        pane,
        approved,
      }),
    }),
  };
}

export const defaultRoutes: WorkspaceRoutes = workspaceRoutes();
export const target: WorkspaceRoutes["target"] = defaultRoutes.target;

/** Only workspaces with a bound conversation can select the chat pane. */
export function workspacePane(
  value: string | undefined,
  hasTask: boolean,
): "chat" | "preview" | "report" {
  if (value === "chat" && hasTask) return value;
  return value === "preview" ? value : "report";
}

/** The same place, with something to open there. */
export function asking(route: Route, opened: Pick<Destination, "change" | "compare">): Route {
  return { ...route, search: { ...route.search, ...searchOf(opened) } };
}

export function outputRoute(
  routes: WorkspaceRoutes,
  route: Route,
  output: DocumentOutput,
  compare = false,
): Route {
  const kept = isKept(output);
  const destination = routes.target(
    {
      taskId: readDestination(route).task ?? null,
      documentId: output.documentId,
      revisionId: kept ? output.revisionId : null,
    },
    "report",
  );
  // What an edit or a suggestion changed is in the draft, whatever revision it started from.
  const change = kept ? undefined : output.changeId;
  return asking(destination, { change, compare: kept && compare });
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
  route: Route,
  library: Library,
  storage: KeyValueStorage | null,
): ResumeKey | undefined {
  const search = readDestination(route);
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
