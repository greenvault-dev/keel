import { DOCK_WIDTH } from "@keel-kit/app-shell";
import { createShell } from "@keel-kit/app-shell/react";
import { chatCopy } from "@keel-kit/chat-state";
import { type ChatRegistry, createChatUi } from "@keel-kit/chat-ui";
import { msg } from "@keel-kit/copy";
import type {
  Library as Index,
  OriginQuery,
  ReportView,
  ResumeKey,
  SourceRequest,
  Task,
} from "@keel-kit/documents";
import {
  Component,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { word } from "./copy.ts";
import { createDraft, type Draft } from "./draft.ts";
import type { WorkspaceOptions, WorkspaceProps, WorkspaceUi } from "./index.ts";
import { createLibrary } from "./library.tsx";
import { checkedView, createReading, type Reading, scopeId, versionExists } from "./resume.ts";
import { resolveRoute, target, taskKey, workspaceApp } from "./routes.ts";

class Panel extends Component<
  { children: ReactNode; fallback: (retry: () => void) => ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed
      ? this.props.fallback(() => this.setState({ failed: false }))
      : this.props.children;
  }
}

type Layer = "tasks" | "new" | "options" | OriginQuery;
interface OpenProps extends WorkspaceProps {
  library: Index;
  entry: ResumeKey;
  show(this: void, layer: Layer): void;
  rail: ReactNode;
}

export function createWorkspace<R extends ChatRegistry>(o: WorkspaceOptions<R>): WorkspaceUi {
  const { ui, host, ids, holds, slot, ReportPanel, Comparison, Options, storage, navigator } = o;
  const shell = createShell<R>({ ...o, app: workspaceApp(() => <Workspace />) });
  const drafts = new Map<string, Draft>(),
    readings = new Map<string, Reading>();
  const chat = createChatUi<R>({
    ...o.chat,
    ui,
    holds,
    products: {
      ...o.chat.products,
      "document.": ({ data }) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return null;
        const { documentId, revisionId, title, kind } = data;
        if (
          typeof documentId !== "string" ||
          typeof revisionId !== "string" ||
          typeof title !== "string"
        )
          return null;
        return (
          <ui.Button
            variant="tinted"
            label={
              kind === "saved"
                ? word("output", { title, revision: revisionId })
                : word("proposal", { title })
            }
            onPress={() =>
              navigator.go(
                target(
                  {
                    taskId: navigator.current().search.task ?? null,
                    documentId,
                    revisionId: kind === "saved" ? revisionId : null,
                  },
                  "report",
                ),
              )
            }
          />
        );
      },
    },
  });
  const Library = createLibrary<R>(ui);
  function Source({ query, close }: { query: OriginQuery; close(this: void): void }) {
    const [source, set] = useState<SourceRequest | null>();
    useEffect(() => {
      let live = true;
      void host.origins.resolve(query).then(
        (result) => {
          if (!live) return;
          const item = result.ok ? result.value : null;
          const { sessionKey, turnId, itemId } = query.origin;
          set(
            item &&
              item.origin.sessionKey === sessionKey &&
              item.origin.turnId === turnId &&
              item.origin.itemId === itemId
              ? item
              : null,
          );
        },
        () => {
          if (live) set(null);
        },
      );
      return () => {
        live = false;
      };
    }, [query]);
    return (
      <ui.Stack>
        {source ? (
          <>
            <ui.Text
              text={word("request", { turn: source.origin.turnId, item: source.origin.itemId })}
            />
            <ui.Text text={{ data: source.text }} />
          </>
        ) : (
          <ui.Text text={word(source === null ? "absent" : "loading")} />
        )}
        <ui.Button label={word("return")} onPress={close} />
      </ui.Stack>
    );
  }
  function NewTask({ onCreate }: { onCreate(this: void, task: Task): void }) {
    const [name, change] = useState(""),
      [status, set] = useState<"idle" | "pending" | "failed">("idle");
    async function submit() {
      if (!name.trim() || status === "pending" || !host.createTask) return;
      set("pending");
      try {
        onCreate(await host.createTask(name.trim()));
      } catch {
        set("failed");
      }
    }
    return (
      <ui.Stack>
        <ui.Field
          kind="text"
          label={word("name")}
          value={name}
          onInput={change}
          onChange={change}
          onSubmit={() => void submit()}
        />
        {status === "failed" && <ui.Notice placement="inline" message={word("createFailed")} />}
        <ui.Button
          variant="primary"
          label={word("create")}
          disabled={!name.trim()}
          busy={status === "pending"}
          onPress={() => void submit()}
        />
      </ui.Stack>
    );
  }
  function failure(retry: () => void) {
    const { Notice } = ui;
    return (
      <Notice
        placement="banner"
        message={word("unavailable")}
        action={{ label: word("retry"), onPress: retry }}
      />
    );
  }
  const subscribeSlot = (cb: () => void) => slot.subscribe(cb);
  function Open({ library, entry, show, rail, hideSource = false, readOnly = false }: OpenProps) {
    const { documentId, taskId, revisionId } = entry,
      key = scopeId(entry);
    const nav = shell.useNav(),
      form = shell.useForm(),
      phone = form === "phone";
    const task = library.tasks.find((t) => t.id === taskId);
    const [hidden, hide] = useState(false);
    const [ready, setReady] = useState(false);
    const [moved, warn] = useState(false);
    const [restoreFocus, allowFocus] = useState(false);
    const [draft] = useState(() => {
      const item = drafts.get(documentId) ?? createDraft(documentId, host.documents, ids, holds);
      drafts.set(documentId, item);
      return item;
    });
    const [reading] = useState(() => {
      const item = readings.get(key) ?? createReading(host.resume, entry);
      readings.set(key, item);
      return item;
    });
    const position = useSyncExternalStore(reading.subscribe, reading.get, reading.get);
    const lost = useSyncExternalStore(reading.subscribe, reading.error, reading.error);
    const snapshot = useSyncExternalStore(draft.subscribe, draft.get, draft.get);
    const inset = useSyncExternalStore(
      subscribeSlot,
      () => slot.inset,
      () => 0,
    );
    const { state, pending, failure: problem, remote } = snapshot;
    const { search } = nav.route;
    const approved = search.approved;
    const pane =
      search.pane === "chat" && task
        ? "chat"
        : search.pane === "preview"
          ? "preview"
          : search.pane === "report"
            ? "report"
            : (position?.pane ?? "report");
    const visibleChat = !!task && (phone ? pane === "chat" : !hidden);
    function navigate(next: ReportView) {
      // A late save may finish after another task has taken focus.
      if (navigator.current() !== nav.route) return;
      if ((next.revisionId ?? null) !== revisionId || next.approvedId !== approved) {
        if ((next.revisionId ?? null) === revisionId) reading.update(next);
        nav.go(
          target({ ...entry, revisionId: next.revisionId ?? null }, next.pane, next.approvedId),
        );
        return;
      }
      const latest = draft.get().state;
      if (!revisionId && latest && next.selection !== position?.selection)
        next = { ...next, generation: latest.generation };
      if (!phone && next.pane === "chat" && next.focus === "editor")
        next = { ...next, pane: "report" };
      reading.update(next);
      if (next.pane !== pane) nav.go(target(entry, next.pane, approved), { replace: true });
    }
    function switchPane(next: "report" | "chat") {
      if (!phone && next === "chat") {
        hide(!hidden);
        return;
      }
      if (position) reading.update({ ...position, pane: next });
      nav.go(target(entry, next, approved));
    }
    useLayoutEffect(() => {
      let live = true;
      const cancel = host.subscribe((id) => {
        if (id === documentId) void draft.load();
      });
      void Promise.all([draft.load(), reading.load()]).then(() => {
        if (!live) return;
        const prior = reading.get(),
          current = draft.get().state;
        if (prior && current) {
          const requested = navigator.current().search;
          const selection = { ...prior };
          if (requested.approved !== undefined) selection.approvedId = requested.approved;
          else if (requested.pane) delete selection.approvedId;
          const { view, moved: relocated } = checkedView(selection, current);
          if (relocated) warn(true);
          if (
            requested.pane === "report" ||
            requested.pane === "preview" ||
            (taskId && requested.pane === "chat")
          )
            view.pane = requested.pane;
          if (!taskId && view.pane === "chat") view.pane = "report";
          if (!requested.document || !requested.pane)
            nav.go(target(entry, view.pane, view.approvedId), { replace: true });
          if (versionExists(current, revisionId, view.approvedId)) {
            if (taskId) storage?.set("task." + taskId, JSON.stringify(entry));
            reading.update(view);
          }
        }
        allowFocus(o.canRestoreFocus?.() ?? !phone);
        setReady(true);
      });
      return () => {
        live = false;
        cancel();
      };
    }, [draft, reading]);
    useLayoutEffect(() => {
      const previous = reading.get();
      if (
        !ready ||
        !state ||
        !previous ||
        !versionExists(state, revisionId, approved) ||
        !search.pane
      )
        return;
      if (previous.pane === pane && approved === previous.approvedId) return;
      const next = { ...previous, pane };
      if (approved) next.approvedId = approved;
      else delete next.approvedId;
      reading.update(next);
    }, [ready, pane, approved, search.pane, state, reading, revisionId]);
    const composer = useRef<{ focus(): void } | null>(null);
    useLayoutEffect(() => {
      if (ready && visibleChat && restoreFocus && reading.get()?.focus === "composer")
        composer.current?.focus();
    }, [ready, visibleChat, restoreFocus, reading]);
    const caption = library.documents.find((d) => d.id === documentId)?.title ?? documentId;
    const header = (
      <ui.Bar edge="top" {...(!phone && { title: { data: task?.title ?? caption } })}>
        {phone && <ui.Button label={word("tasks")} variant="quiet" onPress={() => show("tasks")} />}
        {phone && (
          <ui.Button
            label={word("report")}
            variant={visibleChat ? "quiet" : "tinted"}
            onPress={() => switchPane("report")}
          />
        )}
        {task && (
          <ui.Button
            label={word(phone ? "chat" : hidden ? "reopen" : "hide")}
            variant={phone && visibleChat ? "tinted" : "quiet"}
            onPress={() => switchPane("chat")}
          />
        )}
      </ui.Bar>
    );
    function remember(
      which: "reportScroll" | "chatScroll",
      anchor: { id: string; offset: number } | null,
    ) {
      const current = reading.get();
      if (!current) return;
      const next = { ...current };
      if (anchor) next[which] = anchor;
      else delete next[which];
      reading.update(next);
    }
    function report() {
      if (!ready) return <ui.Text text={word("loading")} />;
      if (!state) return failure(draft.retry);
      if (!position)
        return lost ? (
          <ui.Stack>
            <ui.Notice
              placement="banner"
              message={word("resume")}
              action={{ label: word("retry"), onPress: () => void reading.load() }}
            />
            {(["editing", "reviewing"] as const).map((mode) => (
              <ui.Button
                key={mode}
                label={word(mode === "editing" ? "edit" : "review")}
                onPress={() => reading.update({ mode, pane, ...(revisionId && { revisionId }) })}
              />
            ))}
          </ui.Stack>
        ) : (
          <ui.Text text={word("loading")} />
        );
      if (!versionExists(state, revisionId, approved)) {
        return (
          <ui.Stack>
            <ui.Notice
              placement="banner"
              message={word("missing")}
              action={{ label: word("retry"), onPress: draft.retry }}
            />
            <ui.Button
              label={word("openDraft")}
              onPress={() => nav.go(target({ ...entry, revisionId: null }, "report"))}
            />
          </ui.Stack>
        );
      }
      const view = { ...position, pane };
      if (approved) view.approvedId = approved;
      else delete view.approvedId;
      if (!restoreFocus || (phone && visibleChat)) delete view.focus;
      return (
        <ui.Page
          title={{ data: caption }}
          {...(view.reportScroll && { initialPosition: view.reportScroll })}
          onPositionChange={(anchor) => remember("reportScroll", anchor)}
        >
          <ui.Inset space={3}>
            <ui.Stack gap={2}>
              {moved && (
                <ui.Notice
                  placement="inline"
                  message={word("anchor")}
                  dismissible
                  onDismiss={() => warn(false)}
                />
              )}
              {lost && (
                <ui.Notice
                  placement="inline"
                  message={word("lost")}
                  action={{ label: word("retry"), onPress: () => reading.update(position) }}
                />
              )}
              {readOnly && <ui.Notice placement="banner" message={word("forbidden")} />}
              {problem ? (
                <ui.Notice
                  placement="banner"
                  message={word(problem)}
                  action={{ label: word("retry"), onPress: draft.retry }}
                />
              ) : (
                !revisionId && !readOnly && <ui.Tag label={word(pending ? "saving" : "saved")} />
              )}
              {remote && (
                <ui.Stack>
                  <ui.Text text={word("remote")} />
                  <Comparison before={remote.draft} after={state.draft} />
                  <ui.Inline wrap>
                    {snapshot.mayReplace && (
                      <ui.Button
                        disabled={readOnly}
                        label={word("keep")}
                        onPress={() => draft.choose("local")}
                      />
                    )}
                    <ui.Button
                      variant="danger"
                      label={word("discard")}
                      onPress={() => draft.choose("remote")}
                    />
                  </ui.Inline>
                  <ui.Text text={word("local")} />
                </ui.Stack>
              )}
              <ReportPanel
                state={state}
                command={draft.command}
                view={view}
                readOnly={readOnly || !!problem || snapshot.deciding}
                onView={navigate}
                onSource={(origin, base) =>
                  show({ origin, documentId, revisionId: base ?? revisionId ?? state.head })
                }
              />
            </ui.Stack>
          </ui.Inset>
        </ui.Page>
      );
    }
    return (
      <ui.ShellFrame
        form={form}
        nav={phone ? null : rail}
        header={header}
        keyboardInset={inset}
        dockTitle={word("chat")}
        dockWidth={DOCK_WIDTH.initial}
        dockMode={visibleChat ? (phone ? "home" : "panel") : "hidden"}
        onDismiss={() => switchPane("report")}
        dock={
          task && (
            <Panel fallback={failure}>
              {!phone && <ui.Bar edge="top" title={word("chat")} />}
              {hideSource ? (
                <ui.Notice placement="banner" message={word("noChat")} />
              ) : (
                ready && (
                  <chat.Chat
                    store={host.chat(task.sessionKey)}
                    composer={{
                      placeholder: msg(chatCopy, "draft"),
                      images: false,
                      slot,
                      onFocusChange: (active) => {
                        const current = reading.get();
                        if (active && current && current.focus !== "composer") {
                          const next = { ...current, focus: "composer" };
                          if (!phone && pane === "report") {
                            next.pane = "chat";
                            nav.go(target(entry, next.pane, approved), { replace: true });
                          }
                          reading.update(next);
                        }
                      },
                    }}
                    attachComposer={(handle) => {
                      composer.current = handle;
                      return () => {
                        composer.current = null;
                      };
                    }}
                    {...(position?.chatScroll && { initialPosition: position.chatScroll })}
                    onPositionChange={(anchor) => remember("chatScroll", anchor)}
                  />
                )
              )}
            </Panel>
          )
        }
      >
        <Panel fallback={failure}>{report()}</Panel>
      </ui.ShellFrame>
    );
  }

  function Workspace(p: WorkspaceProps) {
    const nav = shell.useNav(),
      form = shell.useForm();
    const [layer, show] = useState<Layer>();
    const [library, set] = useState<Index | null>();
    const token = useRef(0);
    const close = () => show(undefined);
    shell.useLayer(
      layer
        ? { id: "workspace-layer", kind: layer === "tasks" ? "drawer" : "sheet", dismiss: close }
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
    useEffect(() => {
      if (form === "desktop" && layer === "tasks") close();
    }, [form]);
    const entry = library && resolveRoute(nav.route, library, storage);
    function openTask(task: Task) {
      close();
      const item = taskKey(task, storage);
      if (item) nav.go(target(item));
    }
    const rail = (
      <ui.Stack>
        {library && (
          <Library
            library={library}
            {...(entry?.taskId && { selectedTask: entry.taskId })}
            {...(entry && { selectedDocument: entry.documentId })}
            openTask={openTask}
            openDocument={(documentId, revisionId) => {
              close();
              nav.go(target({ documentId, revisionId, taskId: null }, "report"));
            }}
            {...(host.createTask && !p.readOnly && { newTask: () => show("new") })}
          />
        )}
        {Options && (
          <ui.Button variant="quiet" label={word("setup")} onPress={() => show("options")} />
        )}
      </ui.Stack>
    );
    return (
      <>
        {library && entry ? (
          <Open
            key={scopeId(entry)}
            {...p}
            library={library}
            entry={entry}
            show={show}
            rail={rail}
          />
        ) : (
          <ui.Stack>
            {library === undefined ? <ui.Text text={word("loading")} /> : failure(refresh)}
            {rail}
          </ui.Stack>
        )}
        <ui.Drawer label={word("tasks")} open={layer === "tasks"} onDismiss={close}>
          {rail}
        </ui.Drawer>
        {layer && layer !== "tasks" && (
          <ui.Sheet
            kind="modal"
            open
            initialFocus="first"
            title={word(layer === "options" ? "setup" : layer === "new" ? "newTask" : "origin")}
            onDismiss={close}
          >
            {layer === "options" ? (
              Options && <Options {...(entry && { documentId: entry.documentId })} close={close} />
            ) : layer === "new" ? (
              <NewTask
                onCreate={(task) => {
                  refresh();
                  openTask(task);
                }}
              />
            ) : p.hideSource ? (
              <ui.Stack>
                <ui.Text text={word("absent")} />
                <ui.Button label={word("return")} onPress={close} />
              </ui.Stack>
            ) : (
              <Source query={layer} close={close} />
            )}
          </ui.Sheet>
        )}
      </>
    );
  }
  return { Workspace, Library, Chat: chat.Chat, useProviderProps: () => shell.useProviderProps() };
}
