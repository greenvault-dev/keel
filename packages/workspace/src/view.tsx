import { createShell, PageBoundary } from "@keel-kit/app-shell/react";
import {
  type ChatProps,
  type ChatRegistry,
  createChatUi,
  type ResultRowProps,
} from "@keel-kit/chat-ui";
import type { MessageRef } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import { type DocumentOutput, DocumentOutputSchema, resumeKey } from "@keel-kit/documents";
import { versionCommands, versionName } from "@keel-kit/report-ui/commands";
import { createContext, useContext, useEffect, useState } from "react";
import { bindController } from "./controller.ts";
import { word } from "./copy.ts";
import type {
  WorkspaceController,
  WorkspaceOptions,
  WorkspaceOutputProps,
  WorkspacePane,
  WorkspaceProps,
  WorkspaceRailProps,
  WorkspaceReportProps,
  WorkspaceSurfaceProps,
  WorkspaceUi,
} from "./index.ts";
import { createLibrary, type LibraryProps } from "./library.tsx";
import { useResults as resultsOf } from "./results.ts";
import { defaultRoutes, outputRoute, readDestination } from "./routes.ts";
import type { WorkspaceSurface } from "./surfaces.ts";

/** The rail keeps New task in place while the list scrolls, so the list has no button of its own there. */
const listOf = ({ newTask: _, ...list }: LibraryProps) => list;

export function createWorkspace<R extends ChatRegistry>(o: WorkspaceOptions<R>): WorkspaceUi<R> {
  const { ui, host, holds, reports, Options, headers, navigator, link } = o,
    { routes = defaultRoutes } = o;
  const { PersistedReport, ReportStatus, usePlace } = reports;
  const shell = createShell<R>({ ...o, app: routes.app(() => <Workspace />) });
  const useWorkspaceController = bindController(o, shell);
  const context = createContext<WorkspaceController | null>(null);

  function useResults(output: DocumentOutput): readonly ResultRowProps<R>[] {
    const controller = useContext(context);
    const { documentId } = output;
    return resultsOf<R>(output, {
      report: reports.openReport(host, documentId),
      readOnly: controller?.readOnly ?? false,
      reveal() {
        if (controller) return controller.showDraft(documentId);
        // Without a workspace around it, the chat leads to the address of the draft.
        const { task: taskId = null } = readDestination(navigator.current());
        return navigator.go(routes.target({ taskId, documentId, revisionId: null }, "report"));
      },
    });
  }
  function Saved({ output }: WorkspaceOutputProps) {
    const controller = useContext(context);
    const { title, revisionNumber } = output;
    const { text } = useLabel();
    const destination = () => outputRoute(routes, navigator.current(), output);
    const open = () => (controller ? controller.openOutput(output) : navigator.go(destination()));
    return (
      <ui.Menu
        label={word("more", { title })}
        surface={"output" satisfies WorkspaceSurface}
        more="on-demand"
        layout="inline"
        items={versionCommands({
          open,
          compare: controller ? () => controller.openOutput(output, true) : undefined,
          link: link?.(destination()),
        })}
      >
        <ui.Button
          icon="link"
          variant="link"
          size="sm"
          label={word("output", { title, version: text(versionName(revisionNumber)) })}
          onPress={open}
        />
      </ui.Menu>
    );
  }
  function Changes({ output }: WorkspaceOutputProps) {
    const rows = useResults(output);
    return (
      <ui.Stack gap={0}>
        {rows.map((row) => (
          <ResultRow key={row.id} {...row} />
        ))}
      </ui.Stack>
    );
  }
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- it draws parts that belong to this binding
  const Output = ({ output }: WorkspaceOutputProps) =>
    output.kind === "saved" ? <Saved output={output} /> : <Changes output={output} />;
  const {
    composer: _,
    empty = <ui.EmptyState title={word("emptyChat")} />,
    ...chatOptions
  } = o.chat;
  const { Chat, ResultRow, useChat } = createChatUi<R>({
    ...chatOptions,
    ui,
    holds,
    products: {
      "document.": ({ data }) => {
        const output = DocumentOutputSchema.safeParse(data);
        return output.success ? <Output output={output.data} /> : null;
      },
      ...o.chat.products,
    },
  });
  const Library = createLibrary<R>(ui, "thread");

  function NameDialog({ controller }: WorkspaceSurfaceProps) {
    const { Field } = ui;
    const { layer } = controller;
    const [name, change] = useState(layer?.kind === "rename" ? layer.title : ""),
      [status, set] = useState<"idle" | "pending" | "failed">("idle");
    async function submit() {
      if (!name.trim() || status === "pending") return;
      set("pending");
      try {
        await controller.submitName(name);
      } catch {
        set("failed");
      }
    }
    return (
      <ui.Sheet
        open
        kind="modal"
        initialFocus="first"
        title={word("rename")}
        onDismiss={controller.close}
        actions={
          <ui.Button
            variant="primary"
            label={word("rename")}
            disabled={!name.trim()}
            busy={status === "pending"}
            onPress={() => void submit()}
          />
        }
      >
        <ui.Stack>
          <Field
            kind="text"
            label={word("name")}
            value={name}
            {...(host.nameLimit !== undefined && { maxLength: host.nameLimit })}
            onInput={change}
            onChange={change}
            onSubmit={() => void submit()}
          />
          {status === "failed" && (
            <ui.Notice placement="inline" tone="warning" message={word("renameFailed")} />
          )}
        </ui.Stack>
      </ui.Sheet>
    );
  }

  const waiting = <ui.EmptyState kind="loading" title={word("loading")} />;
  interface TroubleProps {
    title: MessageRef;
    body?: MessageRef;
    retry(this: void): void | Promise<void>;
  }
  /** What failed, with Retry. It stays while it tries again, so the button keeps the focus. */
  function Trouble({ title, body, retry }: TroubleProps) {
    const { EmptyState } = ui;
    const [trying, set] = useState(false);
    const hint = trying ? word("retrying") : body;
    async function again() {
      set(true);
      await retry();
      set(false);
    }
    return (
      <EmptyState
        kind="error"
        icon="warning"
        title={title}
        {...(hint && { body: hint })}
        action={{ label: word("retry"), onPress: () => void again() }}
      />
    );
  }
  function Report({ controller, landmark, header, children }: WorkspaceReportProps) {
    const { report, entry, library, titles, refresh } = controller;
    const place = { paper: true, title: titles.report, ...(landmark && { landmark }) };
    if (report && entry)
      return (
        <PageBoundary
          key={resumeKey(entry)}
          fallback={(retry) => (
            <ui.Page {...place}>
              <Trouble title={word("reportError")} retry={retry} />
            </ui.Page>
          )}
        >
          <PersistedReport
            {...report}
            {...(landmark && { landmark })}
            {...(header !== undefined && { header })}
            {...(children && { children })}
          />
        </PageBoundary>
      );
    const { newTask } = library ?? {};
    return (
      <ui.Page {...place}>
        {library === undefined ? (
          waiting
        ) : library === null ? (
          <Trouble title={word("libraryError")} retry={refresh} />
        ) : library.library.documents.length ? (
          <Trouble title={word("unavailable")} body={word("chooseOther")} retry={refresh} />
        ) : (
          <ui.EmptyState
            title={word("empty")}
            {...(newTask && { action: { label: word("newTask"), onPress: newTask } })}
          />
        )}
      </ui.Page>
    );
  }

  function Status({ controller }: WorkspaceSurfaceProps) {
    const place = usePlace(controller.report);
    return place && <ReportStatus {...place} />;
  }

  /** Where the message box would be. */
  function ReadOnly({ store }: Pick<ChatProps, "store">) {
    if (useChat(store).mode !== "read-only") return null;
    return (
      <ui.Inset space={4}>
        <ui.Text role="footnote" text={word("readOnly")} />
      </ui.Inset>
    );
  }
  function Conversation({ controller }: WorkspaceSurfaceProps) {
    const { chat, task, hasChat, hideSource } = controller;
    if (!hasChat) return null;
    return (
      <PageBoundary
        key={task?.id}
        fallback={(retry) => (
          <ui.Stack fill>
            <Trouble title={word("chatError")} retry={retry} />
          </ui.Stack>
        )}
      >
        {hideSource ? (
          <ui.Inset space={3} inline={4}>
            <ui.Notice placement="banner" message={word("noChat")} />
          </ui.Inset>
        ) : chat ? (
          <context.Provider value={controller}>
            <Chat empty={empty} {...chat} />
            <ReadOnly store={chat.store} />
          </context.Provider>
        ) : (
          <ui.Stack fill>{waiting}</ui.Stack>
        )}
      </PageBoundary>
    );
  }

  function Rail({ controller, titled = false }: WorkspaceRailProps) {
    const { library, show } = controller;
    const newTask = library?.newTask;
    const Heading = headers?.rail;
    return (
      <ui.Stack rail fill gap={2}>
        {Heading && !titled && (
          <ui.Inset space={2}>
            <Heading controller={controller} />
          </ui.Inset>
        )}
        {newTask && (
          <ui.Button label={word("newTask")} icon="add" variant="quiet" onPress={newTask} />
        )}
        <ui.Stack fill gap={2}>
          {library ? (
            <Library {...listOf(library)} tasksHeading={!titled} />
          ) : (
            // The report says when the list could not be loaded, so it is said once.
            library === undefined && waiting
          )}
        </ui.Stack>
        {Options && (
          <ui.Button
            icon="settings"
            variant="quiet"
            label={word("setup")}
            onPress={() => show({ kind: "options" })}
          />
        )}
      </ui.Stack>
    );
  }

  function Layers({ controller }: WorkspaceSurfaceProps) {
    const { layer, entry, close, sources, hideSource } = controller;
    switch (layer?.kind) {
      case undefined:
        return null;
      case "tasks":
        return (
          <ui.Drawer open label={word("tasks")} onDismiss={close}>
            <Rail controller={controller} titled />
          </ui.Drawer>
        );
      case "create-failed":
        return (
          <ui.Notice
            placement="toast"
            tone="warning"
            message={word("createFailed")}
            onDismiss={close}
          />
        );
      case "options":
        return (
          Options && (
            <ui.Sheet
              open
              kind="modal"
              initialFocus="first"
              title={word("setup")}
              onDismiss={close}
            >
              <Options {...(entry && { documentId: entry.documentId })} close={close} />
            </ui.Sheet>
          )
        );
      case "source":
        return (
          <ui.Sheet
            open
            kind="modal"
            initialFocus="content"
            title={word("origin")}
            onDismiss={close}
          >
            {!hideSource && !sources ? (
              waiting
            ) : !hideSource && sources?.length ? (
              <ui.Stack>
                {sources.map((source) => (
                  <ui.Text key={source.origin.itemId} text={{ data: source.text }} />
                ))}
              </ui.Stack>
            ) : (
              <ui.Text text={word("absent")} />
            )}
          </ui.Sheet>
        );
      default:
        return <NameDialog controller={controller} />;
    }
  }

  function Workspace({ layout, ...access }: WorkspaceProps) {
    const controller = useWorkspaceController(access);
    const { hasChat, pane, form, titles, switchPane, route, layer, close, show } = controller;
    const phone = form === "phone";
    const rail = !phone && (layout?.rail ?? true);
    const main = hasChat ? (layout?.main ?? "report") : "report";
    const secondary = main === "chat" ? "report" : "chat";
    const { chat: dock, report: page } = layout?.paneWidths ?? {};
    // The second pane stays hidden from task to task, until an address asks for it.
    const [hidden, hide] = useState(false);
    const away = hidden && !phone && (pane === main || !readDestination(route).pane);
    const paired = hasChat && !phone && !away;
    useEffect(() => {
      if (!hidden || phone || pane === main) return;
      if (away) switchPane(main, { replace: true });
      else hide(false);
    }, [hidden, phone, pane, main, away]);
    useEffect(() => {
      if (rail && layer?.kind === "tasks") close();
    }, [rail, layer?.kind]);
    // Both panes belong to one place, so Back leads to the place before and not through these steps.
    function hideSecond() {
      if (pane !== main) switchPane(main, { replace: true });
      hide(true);
    }
    function showSecond() {
      hide(false);
      switchPane(secondary, { replace: true });
    }
    /** The one line at the top of a pane: its name, what the app adds, and the way to the other pane. */
    function header(here: WorkspacePane) {
      const Content = headers?.[here] ?? (here === "report" ? Status : undefined);
      if (Content === false) return null;
      const other = here === "chat" ? "report" : "chat";
      return (
        <ui.Bar
          edge="top"
          title={titles[here]}
          leading={
            !rail &&
            (phone || here === main) && (
              <ui.Button
                icon="menu"
                iconOnly
                variant="quiet"
                label={word("tasks")}
                onPress={() => show({ kind: "tasks" })}
              />
            )
          }
          trailing={
            hasChat &&
            (phone ? (
              <ui.Button variant="quiet" label={word(other)} onPress={() => switchPane(other)} />
            ) : here === secondary && headers?.[main] !== false ? (
              <ui.Button
                icon="close"
                iconOnly
                variant="quiet"
                label={word(here === "chat" ? "hide" : "hideReport")}
                onPress={hideSecond}
              />
            ) : (
              here === main &&
              !paired && (
                <ui.Button
                  variant="quiet"
                  label={word(other === "chat" ? "reopen" : "showReport")}
                  onPress={showSecond}
                />
              )
            ))
          }
        >
          {Content && <Content controller={controller} />}
        </ui.Bar>
      );
    }
    return (
      <>
        <shell.AppShell
          panelContent={main === "chat" ? "page" : "dock"}
          panelSide={layout?.secondarySide ?? "right"}
          paneWidths={{ ...(dock && { dock }), ...(page && { page }) }}
          dividerLabel={word("resizePanes")}
          header={null}
          navigation={rail && <Rail controller={controller} />}
          page={
            <>
              {header("report")}
              <Report controller={controller} header={false} />
            </>
          }
          dockMode={paired ? "panel" : (away ? main : pane) === "chat" ? "home" : "hidden"}
          onDockDismiss={hideSecond}
          chat={
            <>
              {header("chat")}
              <Conversation controller={controller} />
            </>
          }
        />
        <Layers controller={controller} />
      </>
    );
  }

  return {
    Workspace,
    Library,
    Chat,
    Report,
    Conversation,
    Rail,
    Layers,
    Output,
    useWorkspaceController,
    useResults,
    shell,
  };
}
