import { shellCopy } from "@keel-kit/app-shell";
import { chatCopy } from "@keel-kit/chat-state";
import { defineCopy, msg, translate } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import { createKeyboardSlot, prefixed } from "@keel-kit/device";
import { browserStorage } from "@keel-kit/device/web";
import { createReloadHolds } from "@keel-kit/installable";
import { reportCopy } from "@keel-kit/report-ui";
import { viewportSource, webFrames } from "@keel-kit/ui-web";
import { Code, Markdown } from "@keel-kit/ui-web/markdown";
import {
  createWorkspace,
  type OptionsProps,
  useLibrary,
  type WorkspaceLayout,
  type WorkspaceProps,
  workspaceCopy,
} from "@keel-kit/workspace";
import { canRestoreFocus, workspaceHistory } from "@keel-kit/workspace/web";
import { createContext, useContext, useState, useSyncExternalStore } from "react";
import { bindReports } from "./bindings.tsx";
import { createExampleClient } from "./client.ts";
import { focused, routes } from "./routes.ts";
import { form, type registry, Surface, ui } from "./surface.tsx";

const exampleCopy = defineCopy({
  id: "reportExample",
  baseLocale: "en",
  messages: {
    access: "Read only",
    hide: "Hide source history",
    failure: "Interrupt next write",
    panel: "Fail next report load",
    stale: "Simulate another writer",
    propose: "Ask for a correction",
    arrangement: "Main view",
    secondary: "Side panel",
    left: "Left",
    right: "Right",
    rail: "Show task list",
    native: "Use browser menus",
    changeLayout: "Swap report and chat",
    focus: "Focus view",
    close: "Done",
    error: "Could not change the workspace. Try again.",
    applied: "Ready",
    guide:
      "The local assistant checks your draft against the latest tally. You can also ask in chat.",
  },
  translations: {
    de: {
      access: "Nur lesen",
      hide: "Quellverlauf ausblenden",
      failure: "Nächsten Schreibvorgang unterbrechen",
      panel: "Nächsten Bericht nicht laden",
      stale: "Gleichzeitige Bearbeitung simulieren",
      propose: "Korrektur anfordern",
      arrangement: "Hauptansicht",
      secondary: "Seitenleiste",
      left: "Links",
      right: "Rechts",
      rail: "Aufgabenliste anzeigen",
      native: "Browsermenüs verwenden",
      changeLayout: "Bericht und Chat tauschen",
      focus: "Fokusansicht",
      close: "Fertig",
      error: "Änderung fehlgeschlagen. Versuche es erneut.",
      applied: "Bereit",
      guide:
        "Die lokale Assistenz prüft den Entwurf anhand der letzten Zählung. Du kannst auch im Chat fragen.",
    },
  },
});
const client = createExampleClient();
const session = browserStorage("session");
const preferences = session && prefixed(session, "workspace.layout");
const focusCopy = translate(workspaceCopy, "en", {
  ...workspaceCopy.messages,
  tasks: "Investigations",
  library: "Saved reports",
  workspace: "Writing desk",
});
const layoutContext = createContext<{
  layout: WorkspaceLayout;
  update(this: void, layout: WorkspaceLayout): void;
  native: boolean;
  setNative(this: void, value: boolean): void;
} | null>(null);
function Arrangement() {
  const context = useContext(layoutContext);
  if (!context) return null;
  const { layout, update, native, setNative } = context;
  return (
    <ui.Stack>
      {!focused && (
        <>
          <ui.Section label={msg(exampleCopy, "arrangement")}>
            <ui.Segmented
              label={msg(exampleCopy, "arrangement")}
              value={layout.main}
              options={[
                { value: "report", label: msg(workspaceCopy, "report") },
                { value: "chat", label: msg(workspaceCopy, "chat") },
              ]}
              onChange={(main) => {
                if (main === "report" || main === "chat")
                  update({ ...layout, main, secondarySide: main === "chat" ? "left" : "right" });
              }}
            />
          </ui.Section>
          <ui.Section label={msg(exampleCopy, "secondary")}>
            <ui.Segmented
              label={msg(exampleCopy, "secondary")}
              value={layout.secondarySide}
              options={[
                { value: "left", label: msg(exampleCopy, "left") },
                { value: "right", label: msg(exampleCopy, "right") },
              ]}
              onChange={(secondarySide) => {
                if (secondarySide === "left" || secondarySide === "right")
                  update({ ...layout, secondarySide });
              }}
            />
          </ui.Section>
          <ui.Switch
            label={msg(exampleCopy, "rail")}
            checked={layout.rail}
            onChange={(rail) => update({ ...layout, rail })}
          />
        </>
      )}
      <ui.Switch label={msg(exampleCopy, "native")} checked={native} onChange={setNative} />
      <ui.Divider />
    </ui.Stack>
  );
}
const { controls } = client;
const subscribeSettings = (cb: () => void) => controls.subscribe(cb);
function useSettings() {
  return useSyncExternalStore(
    subscribeSettings,
    () => controls.get(),
    () => controls.get(),
  );
}
function Options({ documentId, close }: OptionsProps) {
  const { readonly, hideSource } = useSettings();
  const [status, set] = useState<"working" | "error" | "applied">();
  async function run(change: () => Promise<void>) {
    set("working");
    try {
      await change();
      set("applied");
    } catch {
      set("error");
    }
  }
  const busy = status === "working";
  return (
    <ui.Stack>
      <Arrangement />
      <ui.Text text={msg(exampleCopy, "guide")} />
      {documentId && (
        <ui.Button
          variant="primary"
          label={msg(exampleCopy, "propose")}
          disabled={busy || readonly || hideSource}
          onPress={() => void run(() => client.propose(documentId))}
        />
      )}
      <ui.Divider />
      <ui.Switch
        label={msg(exampleCopy, "access")}
        checked={readonly}
        disabled={busy}
        onChange={(value) => void run(() => controls.set("readonly", value))}
      />
      <ui.Switch
        label={msg(exampleCopy, "hide")}
        checked={hideSource}
        disabled={busy}
        onChange={(value) => void run(() => controls.set("hideSource", value))}
      />
      <ui.Button
        variant="secondary"
        disabled={busy}
        label={msg(exampleCopy, "failure")}
        onPress={() => void run(() => controls.interruptSave())}
      />
      <ui.Button
        variant="secondary"
        disabled={busy}
        label={msg(exampleCopy, "panel")}
        onPress={() => void run(() => controls.failPanel())}
      />
      {documentId && (
        <ui.Button
          variant="secondary"
          disabled={busy || readonly}
          label={msg(exampleCopy, "stale")}
          onPress={() => void run(() => controls.stale(documentId))}
        />
      )}
      {status && status !== "working" && (
        <ui.Notice placement="inline" message={msg(exampleCopy, status)} />
      )}
      <ui.Button variant="quiet" label={msg(exampleCopy, "close")} onPress={close} />
    </ui.Stack>
  );
}

const navigation = workspaceHistory(routes);
const holds = createReloadHolds();
const { PersistedReport } = bindReports(holds);
const { Workspace, Chat, Report, Conversation, Layers, useWorkspaceController, useProviderProps } =
  createWorkspace<typeof registry>({
    ui,
    host: client,
    holds,
    PersistedReport,
    Options,
    form,
    navigator: navigation,
    routes,
    link: (route) => new URL(routes.codec.format(route), location.href).href,
    storage: session && prefixed(session, "workspace.author"),
    slot: createKeyboardSlot(viewportSource, { defaultHeight: 0 }),
    canRestoreFocus: () => canRestoreFocus(window),
    chat: {
      content: { Markdown, Code },
      scheduler: webFrames,
      chainCollapse: { afterSteps: 3 },
      speakerFor: (author) => (author.role === "person" ? "person" : "assistant"),
    },
  });
// A host can place a single active surface above a bottom switcher, without the composed view.
function FocusView(props: WorkspaceProps) {
  const controller = useWorkspaceController(props);
  const { text } = useLabel();
  const { pane, task, show, switchPane } = controller;
  return (
    <>
      <ui.Stack fill gap={0}>
        <ui.Bar
          edge="top"
          title={controller.title}
          leading={
            <ui.Button
              label={msg(workspaceCopy, "tasks")}
              variant="quiet"
              icon="menu"
              onPress={() => show({ kind: "tasks" })}
            />
          }
          trailing={
            <ui.Button
              label={msg(workspaceCopy, "setup")}
              icon="settings"
              variant="quiet"
              iconOnly
              onPress={() => show({ kind: "options" })}
            />
          }
        />
        <main className="focus-pane">
          <section
            className="focus-pane"
            hidden={pane === "chat"}
            aria-label={text(msg(workspaceCopy, "report"))}
          >
            <Report controller={controller} landmark="region" />
          </section>
          <section
            className="focus-pane"
            hidden={pane !== "chat"}
            aria-label={text(msg(workspaceCopy, "chat"))}
          >
            <Conversation controller={controller} />
          </section>
        </main>
        {task && (
          <ui.Inset space={2}>
            <ui.Segmented
              label={msg(exampleCopy, "focus")}
              value={pane}
              options={[
                { value: "report", label: msg(workspaceCopy, "report") },
                { value: "chat", label: msg(workspaceCopy, "chat") },
              ]}
              onChange={(value) => {
                if (value === "chat" || value === "report") switchPane(value);
              }}
            />
          </ui.Inset>
        )}
      </ui.Stack>
      <Layers controller={controller} />
    </>
  );
}
function Standalone({ surface }: { surface: string }) {
  const { library } = useLibrary(client.tasks);
  const { hideSource } = useSettings();
  if (library === undefined) return <ui.Text text={msg(workspaceCopy, "loading")} />;
  const task = library?.tasks[0];
  if (surface === "chat" && task) {
    return hideSource ? (
      <ui.Text text={msg(workspaceCopy, "noChat")} />
    ) : (
      <Chat
        store={client.chat(task.sessionKey, task.documentIds[0])}
        composer={{ placeholder: msg(chatCopy, "draft"), images: false }}
      />
    );
  }
  return <ui.Text text={msg(workspaceCopy, "unavailable")} />;
}

const subscribeRoute = (cb: () => void) => navigation.subscribe(cb);
export function App() {
  const surface = useSyncExternalStore(subscribeRoute, () => navigation.current().search.surface);
  const [layout, setLayout] = useState<WorkspaceLayout>(() => ({
    main: preferences?.get("main") === "chat" ? "chat" : "report",
    secondarySide: preferences?.get("side") === "left" ? "left" : "right",
    rail: preferences?.get("rail") !== "off",
  }));
  const [native, setNative] = useState(false);
  function update(next: WorkspaceLayout) {
    setLayout(next);
    preferences?.set("main", next.main);
    preferences?.set("side", next.secondarySide);
    preferences?.set("rail", next.rail ? "on" : "off");
  }

  const settings = useSettings();
  const provider = useProviderProps();
  return (
    <layoutContext.Provider value={{ layout, update, native, setNative }}>
      <Surface
        {...provider}
        namespaces={[reportCopy, shellCopy, chatCopy, workspaceCopy, exampleCopy]}
        alternateTheme={focused}
        packs={focused ? [focusCopy] : []}
        menuPolicy={(kind, commands) => {
          if (native) return "native";
          if (kind !== "task" || focused || surface) return commands;
          return [
            ...commands,
            {
              id: "swap",
              label: msg(exampleCopy, "changeLayout"),
              icon: "sort",
              run: () => update({ ...layout, main: layout.main === "chat" ? "report" : "chat" }),
            },
          ];
        }}
      >
        {focused ? (
          <FocusView readOnly={settings.readonly} hideSource={settings.hideSource} />
        ) : surface ? (
          <Standalone surface={surface} />
        ) : (
          <Workspace
            layout={layout}
            readOnly={settings.readonly}
            hideSource={settings.hideSource}
          />
        )}
      </Surface>
    </layoutContext.Provider>
  );
}
export function dispose() {
  navigation.dispose();
  client.dispose();
}
