import type { Shell } from "@keel-kit/app-shell/react";
import { jsonEqual } from "@keel-kit/base";
import { chatCopy } from "@keel-kit/chat-state";
import type { ChatProps, ChatRegistry } from "@keel-kit/chat-ui";
import { type Label, msg } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import type {
  DocumentOutput,
  Origin,
  ReportView,
  ResumeKey,
  SourceRequest,
  Task,
} from "@keel-kit/documents";
import { isBlank, resolveVersion } from "@keel-kit/documents";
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
import { type TaskState, useLibrary } from "./library.tsx";
import {
  asking,
  defaultRoutes,
  outputRoute,
  readDestination,
  resolveRoute,
  taskKey,
  taskPointer,
  workspacePane,
} from "./routes.ts";
import { isKept } from "./standing.ts";
import { taskCommands, taskState, useThreads } from "./tasks.ts";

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
  const revision = resolveVersion(loaded.value, revisionId)?.saved;
  return revision ? (await Promise.all(revision.origins.map(resolve))).flat() : [];
}

function useSources(host: WorkspaceHost, request: Source | undefined) {
  const [results, set] = useState<{ request: Source; items: readonly SourceRequest[] }>();
  useEffect(() => {
    if (!request) {
      set(undefined);
      return undefined;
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
  const { host, storage, slot, navigator, link, reports, routes = defaultRoutes } = o;
  const { target } = routes;
  const { emptyPlaceholder, ...composerOptions } = o.chat.composer ?? {};
  const readingFor = createReadingCache();
  return function useWorkspaceController({
    readOnly = false,
    hideSource = false,
  }: WorkspaceProps = {}): WorkspaceController {
    const nav = shell.useNav(),
      form = shell.useForm(),
      route = nav.route;
    const asked = readDestination(route),
      { approved, pane: requested, change } = asked;
    const review = useMemo(() => (change ? { changeId: change } : undefined), [route, change]);
    const [layer, show] = useState<WorkspaceLayer>();
    const { library, refresh } = useLibrary(host.tasks, host.subscribe);
    const threads = useThreads(host.threads);
    const { text } = useLabel();
    const close = () => show(undefined);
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
    /** The report that was on screen last. In another task the same version goes on where it stood. */
    const last = useRef<{ entry: ResumeKey; reading: Reading }>(undefined);
    const before = last.current;
    const carry =
      entry &&
      before &&
      before.reading !== reading &&
      before.entry.documentId === entry.documentId &&
      before.entry.revisionId === entry.revisionId
        ? before.reading
        : undefined;
    useEffect(() => {
      if (ready && entry && reading) last.current = { entry, reading };
    }, [ready, reading]);
    const restore = ready && opened.focus;
    const hasChat = library ? !!task : library === undefined && (!!asked.task || !asked.document);
    const override = requested === undefined ? undefined : workspacePane(requested, hasChat);
    const active = override ?? workspacePane(position?.pane, hasChat);
    const pane = active === "chat" ? "chat" : "report";
    const open = entry && reports.openReport(host, entry.documentId);
    const isEmpty = () => {
      const draft = open?.get().state?.draft;
      return !!draft && isBlank(draft);
    };
    const nothingYet = useSyncExternalStore(open?.subscribe ?? idle, isEmpty, isEmpty);
    useEffect(() => {
      if (!open) return undefined;
      // What the list says about a document: its title, its saved version, the approval and the suggestions that wait.
      const listed = () => {
        const { state, changes } = open.get();
        if (!state) return undefined;
        const waiting = changes.filter((c) => c.status === "open").length;
        return [state.title, state.head, state.approved.length, waiting].join(" ");
      };
      let told = listed();
      return open.subscribe(() => {
        const next = listed();
        if (told !== undefined && next !== told) void refresh();
        told = next;
      });
    }, [open, refresh]);
    // A conversation that is on screen stays there while another version of its document opens.
    const [talking, keep] = useState<string>();
    const session = task?.sessionKey;
    useEffect(() => {
      if (ready) keep(session);
    }, [ready, session]);
    /** The message that the conversation is asked to show. */
    const [message, lead] = useState<Origin>();
    const composer = useRef<Parameters<NonNullable<ChatProps["attachComposer"]>>[0] | null>(null);
    /** The task that was just made. Its message box takes the focus once it is there. */
    const created = useRef<string>(undefined);
    const making = useRef(false);
    /** The version that opens next gets the keyboard in its text. */
    const writes = useRef(false);
    useLayoutEffect(() => {
      if (!composer.current || pane !== "chat" || !task || created.current !== task.id) return;
      created.current = undefined;
      composer.current.focus();
    });
    useLayoutEffect(() => {
      if (restore && pane === "chat" && !message && reading?.get()?.focus === "composer")
        composer.current?.focus();
    }, [restore, pane, reading]);

    function openTask(item: Task, place?: WorkspacePane) {
      close();
      // Where one pane fills the screen, what it asks for must not stay behind the report.
      const next = place ?? (states[item.sessionKey]?.calls ? "chat" : undefined);
      // From another version of its report, the open task leads back to the draft.
      const key =
        entry?.taskId === item.id ? { ...entry, revisionId: null } : taskKey(item, storage);
      if (key) nav.go(target(key, next));
    }
    /** The place of a document, with the conversation of the task it belongs to beside it. */
    function placeOf(documentId: string, revisionId: string | null) {
      const has = (item: Task | undefined) => item?.documentIds.includes(documentId);
      const owner = has(task) ? task : library?.tasks.find(has);
      return target({ documentId, revisionId, taskId: owner?.id ?? null }, "report");
    }
    function openDocument(documentId: string, revisionId: string | null) {
      close();
      nav.go(placeOf(documentId, revisionId));
    }
    function showDraft(documentId: string) {
      close();
      if (entry?.documentId !== documentId || entry.revisionId !== null)
        nav.go(target({ taskId: task?.id ?? null, documentId, revisionId: null }, "report"));
      // Where both panes are on screen it is the same place, so Back skips the step.
      else if (active !== "report") switchPane("report", { replace: form === "desktop" });
    }
    function openOutput(output: DocumentOutput, compare = false) {
      const { documentId } = output;
      if (isKept(output)) {
        close();
        nav.go(outputRoute(routes, route, output, compare));
        return;
      }
      showDraft(documentId);
      const report = reports.openReport(host, documentId);
      void (output.kind === "edited"
        ? report.show(output.applied.map((g) => g.id))
        : report.open(output.changeId));
    }
    /** Leads to the message a version or a change came from. What no conversation here holds is shown on its own. */
    async function openSource(request: Source) {
      const found = request.origin
        ? [request.origin]
        : (await resolveSources(host, request).catch(() => [])).map((source) => source.origin);
      if (navigator.current() !== route) return;
      const origin = found.findLast((one) => one.sessionKey === session) ?? found.at(-1);
      const owner = library?.tasks.find((item) => item.sessionKey === origin?.sessionKey);
      if (hideSource || !origin || !owner) {
        show(request);
        return;
      }
      open?.openLayer(null);
      open?.close();
      if (owner.id === task?.id) switchPane("chat", { replace: form === "desktop" });
      else {
        const { documentId, revisionId } = request;
        nav.go(target({ documentId, revisionId, taskId: owner.id }, "chat"));
      }
      // A new object, so that the same message can be asked for again.
      lead({ ...origin });
    }
    function switchPane(next: WorkspacePane, opts?: { replace?: boolean }) {
      if (!entry || (next === "chat" && !task)) return;
      close();
      lead(undefined);
      if (position) reading?.update({ ...position, pane: next });
      nav.go(target(entry, next, approved), opts);
    }
    function navigate(next: ReportView) {
      if (!entry || !reading || navigator.current() !== route) return;
      next = { ...next, pane: workspacePane(next.pane, !!task) };
      if (next.focus === "editor" && !restore) mark({ reading, focus: true });
      const revisionId = next.revisionId ?? null;
      if (revisionId !== entry.revisionId || next.approvedId !== approved) {
        if (revisionId === entry.revisionId) reading.update(next);
        else writes.current = next.focus === "editor";
        nav.go(target({ ...entry, revisionId }, next.pane, next.approvedId));
        return;
      }
      if (form === "desktop" && next.pane === "chat" && next.focus === "editor")
        next = { ...next, pane: "report" };
      reading.update(next);
      if (next.pane !== active) nav.go(target(entry, next.pane, approved), { replace: true });
    }
    function onReady(view?: ReportView) {
      if (!entry || !reading) return;
      const asks = writes.current;
      writes.current = false;
      if (view) {
        const initial = workspacePane(view.pane, !!task);
        if (asks || initial !== view.pane)
          reading.update({ ...view, pane: initial, ...(asks && { focus: "editor" }) });
        if (navigator.current() === route && (!asked.document || requested !== initial))
          nav.go(target(entry, initial, view.approvedId), { replace: true });
        if (entry.taskId) taskPointer(storage, entry.taskId)?.save(entry);
      }
      mark({ reading, focus: asks || (o.canRestoreFocus?.() ?? true) });
    }
    async function submitName(name: string) {
      const title = name.trim();
      if (!title || readOnly || layer?.kind !== "rename" || !host.rename) return;
      await host.rename(layer.target, layer.id, title);
      void refresh();
      close();
    }
    async function newTask() {
      if (!host.createTask || making.current) return;
      making.current = true;
      close();
      try {
        const made = await host.createTask(text(word("newTask")));
        // The list has to know the task before the address can name it.
        await refresh();
        const key = taskKey(made, storage);
        created.current = made.id;
        if (key) nav.go(target(key, "chat"));
      } catch {
        show({ kind: "create-failed" });
      } finally {
        making.current = false;
      }
    }
    // One row is where you are: the saved document while its version is on screen, or else the task.
    const here =
      entry &&
      (entry.taskId && (entry.revisionId !== document?.head || !document.revisionNumber)
        ? { selectedTask: entry.taskId }
        : { selectedDocument: entry.documentId });
    // An answer in the open conversation is not a new one.
    const threadOf = (key: string | undefined) => {
      const found = threads.find((thread) => thread.key === key);
      return found && key === session ? { ...found, unseen: 0 } : found;
    };
    const failed = (reason: Label) => show({ kind: "failed", message: reason });
    const states: Record<string, TaskState> = {};
    for (const { sessionKey } of library?.tasks ?? []) {
      const thread = threadOf(sessionKey);
      if (!thread) continue;
      const commands = host.dispatch && !readOnly ? taskCommands(thread, host.dispatch, text) : [];
      states[sessionKey] = taskState(thread, commands, failed);
    }
    const about = task && host.about?.(task);
    return {
      form,
      route,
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
      openTask,
      showDraft,
      openOutput,
      readOnly,
      hideSource,
      hasChat,
      thread: threadOf(session),
      about,
      calls: Object.entries(states).some(([key, { calls }]) => calls && key !== session),
      titles: {
        report: document ? { data: document.title } : word("report"),
        chat: task ? { data: task.title } : word("chat"),
      },
      library: library && {
        // Whoever cannot decide a suggestion is not told that one waits.
        library: readOnly
          ? { ...library, documents: library.documents.map(({ pending: _, ...item }) => item) }
          : library,
        states,
        ...here,
        openTask: (item) => openTask(item),
        openDocument,
        openDraft: (id) => openDocument(id, null),
        compareDraft: (documentId, revisionId) => {
          close();
          nav.go(asking(placeOf(documentId, revisionId), { compare: true }));
        },
        openSource: (documentId, revisionId) =>
          void openSource({ kind: "source", documentId, revisionId }),
        ...(host.createTask && !readOnly && { newTask: () => void newTask() }),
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
              resultName: ({ sessionKey }) =>
                library?.tasks.find((item) => item.sessionKey === sessionKey)?.title,
              scope: {
                entry,
                reading,
                ...(override && { pane: override }),
                ...(approved && { approved }),
                compare: !!asked.compare && route,
                ...(review && { review }),
                ...(carry && { carry }),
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
                  void openSource({
                    kind: "source",
                    origin,
                    documentId: entry.documentId,
                    revisionId,
                  });
              },
            }
          : undefined,
      chat:
        task && entry && reading && (ready || talking === session) && !hideSource
          ? {
              store: host.chat(task.sessionKey, entry.documentId),
              composer: {
                placeholder: msg(chatCopy, "draft"),
                images: false,
                ...composerOptions,
                ...(nothingYet && emptyPlaceholder && { placeholder: emptyPlaceholder }),
                slot,
                onFocusChange: (focused) => {
                  const current = reading.get();
                  if (!focused || !current || navigator.current() !== route) return;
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
              ...(about?.limitAction && !readOnly && { limitAction: about.limitAction }),
              ...(message?.sessionKey === task.sessionKey && { showItem: message }),
              ...(position?.chatScroll && { initialPosition: position.chatScroll }),
              onPositionChange: (anchor) => reading.remember("chatScroll", anchor),
            }
          : undefined,
    };
  };
}
