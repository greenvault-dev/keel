import { createShell, PageBoundary } from "@keel-kit/app-shell/react";
import { type ChatRegistry, createChatUi } from "@keel-kit/chat-ui";
import { msg } from "@keel-kit/copy";
import { type DocumentOutput, DocumentOutputSchema, resumeKey } from "@keel-kit/documents";
import { reportCopy } from "@keel-kit/report-ui";
import type { ShellPanel } from "@keel-kit/ui-contracts";
import { createContext, useContext, useEffect, useState } from "react";
import { bindController } from "./controller.ts";
import { word } from "./copy.ts";
import type {
  WorkspaceController,
  WorkspaceOptions,
  WorkspaceProps,
  WorkspaceSurfaceProps,
  WorkspaceUi,
} from "./index.ts";
import { createLibrary } from "./library.tsx";
import { outputRoute, workspaceApp } from "./routes.ts";

export function createWorkspace<R extends ChatRegistry>(o: WorkspaceOptions<R>): WorkspaceUi {
  const { ui, holds, PersistedReport, Options, navigator, link } = o;
  const shell = createShell<R>({ ...o, app: workspaceApp(() => <Workspace />) });
  const useWorkspaceController = bindController(o, shell);
  const context = createContext<WorkspaceController | null>(null);

  function Output({ output }: { output: DocumentOutput }) {
    const controller = useContext(context);
    const { documentId, revisionId, title, kind, revisionNumber, changeId } = output;
    const destination = () => outputRoute(navigator.current(), output);
    const open = () => (controller ? controller.openOutput(output) : navigator.go(destination()));
    return (
      <ui.Menu
        label={word("more", { title })}
        surface="output"
        layout="inline"
        items={[
          { id: "open", icon: "arrow-right", label: word("open"), run: open },
          ...(controller && (kind === "saved" || changeId)
            ? [
                {
                  id: "source",
                  icon: "link",
                  label:
                    kind === "proposed"
                      ? msg(reportCopy, "changeSource")
                      : revisionNumber
                        ? msg(reportCopy, "source", { revision: revisionNumber })
                        : word("origin"),
                  run: () =>
                    controller.show({
                      kind: "source",
                      documentId,
                      revisionId,
                      ...(kind === "proposed" && changeId && { changeId }),
                    }),
                },
              ]
            : []),
          ...(controller && kind === "saved"
            ? [
                {
                  id: "compare",
                  icon: "clock",
                  label: msg(reportCopy, "compare"),
                  run: () => controller.openOutput(output, true),
                },
              ]
            : []),
          ...(link
            ? [
                {
                  id: "copy",
                  icon: "copy",
                  label: msg(reportCopy, "copyLink"),
                  copy: link(destination()),
                },
              ]
            : []),
        ]}
      >
        <ui.Button
          icon="link"
          variant="tinted"
          label={
            kind === "saved"
              ? revisionNumber
                ? word("output", { title, revision: revisionNumber })
                : word("outputTitle", { title })
              : word("proposal", { title })
          }
          onPress={open}
        />
      </ui.Menu>
    );
  }
  const { Chat } = createChatUi<R>({
    ...o.chat,
    ui,
    holds,
    products: {
      "document.": ({ data, type }) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return null;
        const output = DocumentOutputSchema.safeParse({ type, ...data });
        return output.success ? <Output output={output.data} /> : null;
      },
      ...o.chat.products,
    },
  });
  const Library = createLibrary<R>(ui, "thread");

  function NameForm({ controller }: WorkspaceSurfaceProps) {
    const item = controller.layer?.kind === "rename" ? controller.layer : undefined;
    const [name, change] = useState(item?.title ?? ""),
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
      <ui.Stack>
        <ui.Field
          kind="text"
          label={word(item?.target === "document" ? "libraryName" : "name")}
          value={name}
          onInput={change}
          onChange={change}
          onSubmit={() => void submit()}
        />
        {status === "failed" && (
          <ui.Notice placement="inline" message={word(item ? "renameFailed" : "createFailed")} />
        )}
        <ui.Button
          variant="primary"
          label={word(item ? "rename" : "create")}
          disabled={!name.trim()}
          busy={status === "pending"}
          onPress={() => void submit()}
        />
      </ui.Stack>
    );
  }

  function failure(retry: () => void) {
    return (
      <ui.Notice
        placement="banner"
        message={word("unavailable")}
        action={{ label: word("retry"), onPress: retry }}
      />
    );
  }
  function Report({ controller }: WorkspaceSurfaceProps) {
    if (!controller.report || !controller.entry)
      return controller.library === undefined ? (
        <ui.Text text={word("loading")} />
      ) : (
        failure(controller.refresh)
      );
    return (
      <PageBoundary key={resumeKey(controller.entry)} fallback={failure}>
        <PersistedReport {...controller.report} />
      </PageBoundary>
    );
  }

  function Conversation({ controller }: WorkspaceSurfaceProps) {
    if (!controller.task || !controller.entry) return null;
    return (
      <PageBoundary key={resumeKey(controller.entry)} fallback={failure}>
        {controller.hideSource ? (
          <ui.Notice placement="banner" message={word("noChat")} />
        ) : (
          controller.chat && (
            <context.Provider value={controller}>
              <Chat {...controller.chat} />
            </context.Provider>
          )
        )}
      </PageBoundary>
    );
  }

  function Rail({ controller }: WorkspaceSurfaceProps) {
    return (
      <ui.Stack gap={2}>
        <ui.Inset space={3}>
          <ui.Inline gap={2}>
            <ui.Icon icon="archive" />
            <ui.Text role="title3" text={word("workspace")} />
          </ui.Inline>
        </ui.Inset>
        {controller.library && <Library {...controller.library} />}
        {Options && (
          <ui.Button
            icon="settings"
            variant="quiet"
            label={word("setup")}
            onPress={() => controller.show({ kind: "options" })}
          />
        )}
      </ui.Stack>
    );
  }

  function Layers({ controller }: WorkspaceSurfaceProps) {
    const { layer, entry, close, sources, hideSource } = controller;
    return (
      <>
        <ui.Drawer label={word("tasks")} open={layer?.kind === "tasks"} onDismiss={close}>
          {layer?.kind === "tasks" && <Rail controller={controller} />}
        </ui.Drawer>
        {layer && layer.kind !== "tasks" && (
          <ui.Sheet
            kind="modal"
            open
            initialFocus="first"
            title={word(
              layer.kind === "options"
                ? "setup"
                : layer.kind === "new"
                  ? "newTask"
                  : layer.kind === "rename"
                    ? layer.target === "document"
                      ? "renameDocument"
                      : "rename"
                    : "origin",
            )}
            onDismiss={close}
          >
            {layer.kind === "options" ? (
              Options && <Options {...(entry && { documentId: entry.documentId })} close={close} />
            ) : layer.kind === "source" ? (
              <ui.Stack>
                {!hideSource && sources?.length ? (
                  sources.map((source) => (
                    <ui.Text key={source.origin.itemId} text={{ data: source.text }} />
                  ))
                ) : (
                  <ui.Text text={word(!hideSource && !sources ? "loading" : "absent")} />
                )}
                <ui.Button label={word("return")} onPress={close} />
              </ui.Stack>
            ) : (
              <NameForm controller={controller} />
            )}
          </ui.Sheet>
        )}
      </>
    );
  }

  function Workspace(props: WorkspaceProps) {
    const controller = useWorkspaceController(props);
    const { task, entry, pane, form, title, switchPane, route, layer, close, show } = controller;
    const phone = form === "phone";
    const rail = !phone && (props.layout?.rail ?? true);
    const main = task ? (props.layout?.main ?? "report") : "report";
    const secondary = main === "chat" ? "report" : "chat";
    const panel: ShellPanel = {
      panelContent: main === "chat" ? "page" : "dock",
      panelSide: props.layout?.secondarySide ?? "right",
    };
    const { dockWidth, divider } = shell.usePanel(panel);
    const [hidden, hide] = useState<typeof route>();
    const collapsed = hidden === route && pane === main;
    const paired = !!task && !phone && !collapsed;
    const mode = paired ? "panel" : pane === "chat" ? "home" : "hidden";
    useEffect(() => {
      if (rail && layer?.kind === "tasks") close();
    }, [rail, layer?.kind]);
    const toggle = () => {
      if (paired) {
        if (pane !== main) switchPane(main);
        hide(o.navigator.current());
      } else {
        hide(undefined);
        switchPane(secondary);
      }
    };
    const header = phone ? (
      <ui.Stack gap={0}>
        <ui.Bar edge="top" title={title} />
        <ui.Segmented
          label={word("workspace")}
          value={pane}
          options={[
            { label: word("tasks"), value: "tasks" },
            { label: word("report"), value: "report" },
            ...(task ? [{ label: word("chat"), value: "chat" }] : []),
          ]}
          onChange={(value) => {
            if (value === "tasks") show({ kind: "tasks" });
            else if (value === "chat" || value === "report") switchPane(value);
          }}
        />
      </ui.Stack>
    ) : (
      <ui.Bar
        edge="top"
        title={title}
        leading={
          !rail && (
            <ui.Button
              icon="menu"
              variant="quiet"
              label={word("tasks")}
              onPress={() => show({ kind: "tasks" })}
            />
          )
        }
      >
        {task && (
          <ui.Button
            icon={paired ? "close" : "add"}
            variant="quiet"
            label={word(
              secondary === "chat"
                ? paired
                  ? "hide"
                  : "reopen"
                : paired
                  ? "hideReport"
                  : "showReport",
            )}
            onPress={toggle}
          />
        )}
      </ui.Bar>
    );

    return (
      <>
        {entry ? (
          <ui.ShellFrame
            {...panel}
            form={form}
            nav={rail && <Rail controller={controller} />}
            header={header}
            keyboardInset={controller.inset}
            dockTitle={word("chat")}
            dockWidth={dockWidth}
            dockMode={mode}
            onDismiss={() => switchPane("report")}
            dock={
              <>
                {paired && divider}
                {paired && main === "report" && <ui.Bar edge="top" title={word("chat")} />}
                <Conversation controller={controller} />
              </>
            }
          >
            <Report controller={controller} />
          </ui.ShellFrame>
        ) : (
          <ui.Stack>
            <Report controller={controller} />
            <Rail controller={controller} />
          </ui.Stack>
        )}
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
    useWorkspaceController,
    useProviderProps: shell.useProviderProps,
  };
}
