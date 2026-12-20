import { shellCopy } from "@keel-kit/app-shell";
import { chatCopy } from "@keel-kit/chat-state";
import { defineCopy, msg } from "@keel-kit/copy";
import { createKeyboardSlot, prefixed } from "@keel-kit/device";
import { browserStorage, widthFormSource } from "@keel-kit/device/web";
import { createReloadHolds } from "@keel-kit/installable";
import { reportCopy } from "@keel-kit/report-ui";
import { viewportSource, webFrames } from "@keel-kit/ui-web";
import { Code, Markdown } from "@keel-kit/ui-web/markdown";
import { createWorkspace, type OptionsProps, workspaceCopy } from "@keel-kit/workspace";
import { canRestoreFocus, workspaceHistory } from "@keel-kit/workspace/web";
import { useState, useSyncExternalStore } from "react";
import { bindReports } from "./bindings.tsx";
import { createExampleClient } from "./client.ts";
import { routes } from "./routes.ts";
import { type registry, Surface, ui, useLibrary } from "./surface.tsx";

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
      close: "Fertig",
      error: "Änderung fehlgeschlagen. Versuche es erneut.",
      applied: "Bereit",
      guide:
        "Die lokale Assistenz prüft den Entwurf anhand der letzten Zählung. Du kannst auch im Chat fragen.",
    },
  },
});
const client = createExampleClient();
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
const session = browserStorage("session");
const { PersistedReport } = bindReports(holds);
const { Workspace, Chat, useProviderProps } = createWorkspace<typeof registry>({
  ui,
  host: client,
  holds,
  PersistedReport,
  Options,
  form: widthFormSource(),
  navigator: navigation,
  routes,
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
function Standalone({ surface }: { surface: string }) {
  const library = useLibrary(client.tasks);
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

  const settings = useSettings();
  const provider = useProviderProps();
  return (
    <Surface
      {...provider}
      namespaces={[reportCopy, shellCopy, chatCopy, workspaceCopy, exampleCopy]}
    >
      {surface ? (
        <Standalone surface={surface} />
      ) : (
        <Workspace readOnly={settings.readonly} hideSource={settings.hideSource} />
      )}
    </Surface>
  );
}
export function dispose() {
  navigation.dispose();
  client.dispose();
}
