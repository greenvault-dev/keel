import type { Shell } from "@keel-kit/app-shell/react";
import { jsonEqual } from "@keel-kit/base";
import { chatCopy } from "@keel-kit/chat-state";
import type { ChatProps, ChatRegistry } from "@keel-kit/chat-ui";
import { msg } from "@keel-kit/copy";
import type {
  DocumentOutput,
  Library,
  Origin,
  ReportView,
  SourceRequest,
  Task,
} from "@keel-kit/documents";
import { createReadingCache, type Reading } from "@keel-kit/report-ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { word } from "./copy.ts";
import type {
  WorkspaceController,
  WorkspaceHost,
  WorkspaceLayer,
  WorkspaceOptions,
  WorkspacePane,
  WorkspaceProps,
  WorkspaceUi,
} from "./index.ts";
import { outputRoute, resolveRoute, target, taskKey, taskPointer } from "./routes.ts";

type Source = Extract<WorkspaceLayer, { kind: "source" }>;

async function resolveSources(
  { origins, documents }: Pick<WorkspaceHost, "origins" | "documents">,
  request: Source,
) {
  const { documentId, revisionId, changeId } = request;
  async function resolve(origin: Origin) {
    const result = await origins.resolve({ documentId, revisionId, origin });
    return result.ok && jsonEqual(origin, result.value.origin) ? [result.value] : [];
  }
  if (request.origin) return resolve(request.origin);
  const loaded = await documents.load(documentId);
  if (!loaded.ok || loaded.value.id !== documentId) return [];
  if (changeId) {
    const change = loaded.value.changes.find(
      (item) => item.id === changeId && item.base === revisionId,
    );
    return change?.origin ? resolve(change.origin) : [];
  }
  const revision = loaded.value.revisions.find((item) => item.id === revisionId);
  return revision ? (await Promise.all(revision.origins.map(resolve))).flat() : [];
}

function useSources(host: WorkspaceHost, request: Source | undefined) {
  const [results, set] = useState<{ request: Source; items: readonly SourceRequest[] }>();
  useEffect(() => {
    if (!request) {
      set(undefined);
      return;
    }
    let live = true;
    void resolveSources(host, request).then(
      (items) => {
        if (live) set({ request, items });
      },
      () => {
        if (live) set({ request, items: [] });
      },
    );
    return () => {
      live = false;
    };
  }, [request, host]);
  return results && results.request === request ? results.items : undefined;
}

function idle() {
  return () => {};
}
function empty() {
  return undefined;
}

export function bindController<R extends ChatRegistry>(
  o: WorkspaceOptions<R>,
  shell: Shell,
): WorkspaceUi["useWorkspaceController"] {
  const { host, storage, slot, navigator, link } = o;
  const readingFor = createReadingCache();
  return function useWorkspaceController({
    readOnly = false,
    hideSource = false,
  }: WorkspaceProps = {}): WorkspaceController {
    const nav = shell.useNav(),
      form = shell.useForm(),
      route = nav.route;
    const inset = shell.useKeyboardInset();
    const review = useMemo(
      () => (route.search.change ? { changeId: route.search.change } : undefined),
      [route],
    );
    const [layer, show] = useState<WorkspaceLayer>();
    const [library, set] = useState<Library | null>();
    const token = useRef(0);
    const close = () => show(undefined);
    shell.useLayer(
      layer
        ? {
            id: "workspace-layer",
            kind: layer.kind === "tasks" ? "drawer" : "sheet",
            dismiss: close,
          }
        : null,
    );
    function refresh() {
      const call = ++token.current;
      void host.tasks.list().then(
        (result) => {
          if (token.current === call) set(result.ok ? result.value : null);
        },
        () => {
          if (token.current === call) set(null);
        },
      );
    }
    useEffect(() => {
      refresh();
      const cancel = host.subscribe(refresh);
      return () => {
        ++token.current;
        cancel();
      };
    }, []);
    const sources = useSources(host, !hideSource && layer?.kind === "source" ? layer : undefined);
    const entry = library ? resolveRoute(route, library, storage) : undefined;
    const task = library?.tasks.find((t) => t.id === entry?.taskId);
    const document = library?.documents.find((item) => item.id === entry?.documentId);
    const reading = entry ? readingFor(host.resume, entry) : undefined;
    const position = useSyncExternalStore(
      reading?.subscribe ?? idle,
      reading?.get ?? empty,
      reading?.get ?? empty,
    );
    const [opened, mark] = useState<{ reading: Reading; focus: boolean }>();
    const ready = !!opened && reading === opened.reading;
    const restore = ready && opened.focus;
    const { approved, pane: requested } = route.search;
    const override =
      requested === "chat" && task
        ? requested
        : requested === "preview" || requested === "report"
          ? requested
          : undefined;
    const pane = task && (override ?? position?.pane) === "chat" ? "chat" : "report";
    const composer = useRef<Parameters<NonNullable<ChatProps["attachComposer"]>>[0] | null>(null);
    useLayoutEffect(() => {
      if (restore && pane === "chat" && reading?.get()?.focus === "composer")
        composer.current?.focus();
    }, [restore, pane, reading]);

    function openTask(item: Task) {
      close();
      const key = taskKey(item, storage);
      if (key) nav.go(target(key));
    }
    function openDocument(documentId: string, revisionId: string | null) {
      close();
      nav.go(target({ documentId, revisionId, taskId: null }, "report"));
    }
    function openOutput(output: DocumentOutput, compare = false) {
      close();
      nav.go(outputRoute(route, output, compare));
    }
    function switchPane(next: WorkspacePane) {
      if (!entry || (next === "chat" && !task)) return;
      close();
      if (position) reading?.update({ ...position, pane: next });
      nav.go(target(entry, next, approved));
    }
    function navigate(next: ReportView) {
      if (!entry || !reading || navigator.current() !== route) return;
      if (next.focus === "editor" && !restore) mark({ reading, focus: true });
      const revisionId = next.revisionId ?? null;
      if (revisionId !== entry.revisionId || next.approvedId !== approved) {
        if (revisionId === entry.revisionId) reading.update(next);
        nav.go(target({ ...entry, revisionId }, next.pane, next.approvedId));
        return;
      }
      if (form === "desktop" && next.pane === "chat" && next.focus === "editor")
        next = { ...next, pane: "report" };
      reading.update(next);
      if (next.pane !== (override ?? position?.pane))
        nav.go(target(entry, next.pane, approved), { replace: true });
    }
    function onReady(view?: ReportView) {
      if (!entry || !reading) return;
      if (view) {
        if (navigator.current() === route && (!route.search.document || !route.search.pane))
          nav.go(target(entry, view.pane, view.approvedId), { replace: true });
        if (entry.taskId) taskPointer(storage, entry.taskId)?.save(entry);
      }
      mark({ reading, focus: o.canRestoreFocus?.() ?? true });
    }
    async function submitName(name: string) {
      const title = name.trim();
      if (!title || readOnly) return;
      if (layer?.kind === "new" && host.createTask) {
        const created = await host.createTask(title);
        refresh();
        openTask(created);
      } else if (layer?.kind === "rename" && host.rename) {
        await host.rename(layer.target, layer.id, title);
        refresh();
        close();
      }
    }
    return {
      form,
      route,
      inset,
      pane,
      entry,
      task,
      layer,
      sources,
      show,
      close,
      refresh,
      submitName,
      switchPane,
      openOutput,
      hideSource,
      title: task ? { data: task.title } : document ? { data: document.title } : word("report"),
      library: library && {
        library,
        ...(entry?.taskId && { selectedTask: entry.taskId }),
        ...(entry && { selectedDocument: entry.documentId }),
        openTask,
        openDocument,
        openDraft: (id) => openDocument(id, null),
        openSource: (documentId, revisionId) => show({ kind: "source", documentId, revisionId }),
        ...(host.createTask && !readOnly && { newTask: () => show({ kind: "new" }) }),
        ...(host.rename && !readOnly && { rename: (item) => show({ kind: "rename", ...item }) }),
        ...(link && {
          taskLink: (item) => {
            const key = taskKey(item, storage);
            return key && link(target(key));
          },
          documentLink: (documentId, revisionId) =>
            link(target({ taskId: null, documentId, revisionId }, "report")),
        }),
      },
      report:
        entry && reading
          ? {
              host,
              documentId: entry.documentId,
              readOnly,
              scope: {
                entry,
                reading,
                ...(override && { pane: override }),
                ...(approved && { approved }),
                compare: route.search.compare === "1" && route,
                ...(review && { review }),
                focus: restore && pane === "report",
                onReady,
                onView: navigate,
              },
              ...(link && {
                revisionLink: (documentId, revisionId, copy) =>
                  link(target({ taskId: entry.taskId, documentId, revisionId }, "report", copy)),
              }),
              onSource: (origin, revisionId) => {
                if (revisionId)
                  show({ kind: "source", origin, documentId: entry.documentId, revisionId });
              },
            }
          : undefined,
      chat:
        task && entry && reading && ready && !hideSource
          ? {
              store: host.chat(task.sessionKey, entry.documentId),
              composer: {
                placeholder: msg(chatCopy, "draft"),
                images: false,
                slot,
                onFocusChange: (active) => {
                  const current = reading.get();
                  if (!active || !current || navigator.current() !== route) return;
                  if (current.focus === "composer" && current.pane === "chat") return;
                  reading.update({ ...current, focus: "composer", pane: "chat" });
                  if (pane !== "chat") nav.go(target(entry, "chat", approved), { replace: true });
                },
              },
              attachComposer: (handle) => {
                composer.current = handle;
                return () => {
                  composer.current = null;
                };
              },
              ...(position?.chatScroll && { initialPosition: position.chatScroll }),
              onPositionChange: (anchor) => reading.remember("chatScroll", anchor),
            }
          : undefined,
    };
  };
}
