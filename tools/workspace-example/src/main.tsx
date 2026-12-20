import { shellCopy } from "@keel-kit/app-shell";
import { systemIds } from "@keel-kit/base";
import { chatCopy } from "@keel-kit/chat-state";
import { defineCopy, msg } from "@keel-kit/copy";
import { CopyProvider } from "@keel-kit/copy/react";
import { createKeyboardSlot, prefixed } from "@keel-kit/device";
import { browserStorage, widthFormSource } from "@keel-kit/device/web";
import type { DocumentState, Library as LibraryIndex } from "@keel-kit/documents";
import { createReloadHolds } from "@keel-kit/installable";
import { createReportUi, reportCopy, sections } from "@keel-kit/report-ui";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { SAMPLE_REGISTRY as base } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createUi, viewportSource, webFrames } from "@keel-kit/ui-web";
import { Code, Markdown } from "@keel-kit/ui-web/markdown";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { ReportEditor } from "@keel-kit/ui-web/report-editor";
// oxlint-disable-next-line import/no-unassigned-import -- renderer styles
import "@keel-kit/ui-web/styles.css";
import {
  createWorkspace,
  type OptionsProps,
  workspaceCopy,
  workspaceRoute,
} from "@keel-kit/workspace";
import { canRestoreFocus, workspaceHistory } from "@keel-kit/workspace/web";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { createExampleClient } from "./client.ts";

const exampleCopy = defineCopy({
  id: "reportExample",
  baseLocale: "en",
  messages: {
    scratch: "Temporary draft. Reloading discards these edits.",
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
      scratch: "Temporärer Entwurf. Beim Neuladen gehen diese Änderungen verloren.",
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
const registry = {
  ...base,
  actions: { ...base.actions, rename: base.actions.more, remove: base.actions.discard },
  rowKinds: { ...base.rowKinds, thread: { leading: ["rename"], trailing: ["remove"] } },
} as const;
const ui = createUi(registry);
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

const navigation = workspaceHistory();
const holds = createReloadHolds();
const session = browserStorage("session");
const { ReportPanel, Comparison } = createReportUi(ui, {
  Editor: ReportEditor,
  Preview: ReportPreview,
  ids: systemIds,
});
const { Workspace, Library, Chat, useProviderProps } = createWorkspace<typeof registry>({
  ui,
  host: client,
  ids: systemIds,
  holds,
  ReportPanel,
  Comparison,
  Options,
  form: widthFormSource(),
  navigator: navigation,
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
const preferences = memoryPreferenceStore({ theme: "paper", mode: "light" });
function EditorCopy({ document }: { document: DocumentState }) {
  const { readonly } = useSettings();
  const [value, set] = useState(document.draft);
  const [anchors, map] = useState(document.comments.map(({ id, range }) => ({ id, range })));
  return (
    <ui.Stack>
      <ui.Text text={msg(exampleCopy, "scratch")} />
      <ReportEditor
        label={{ data: document.title }}
        value={value}
        anchors={anchors}
        readOnly={readonly}
        nextId={() => systemIds.next()}
        onChange={(report, mappings) => {
          set(report);
          map(mappings);
        }}
        onConflict={set}
        onSelection={() => {}}
      />
    </ui.Stack>
  );
}

function Standalone({ surface }: { surface: string }) {
  const [library, set] = useState<LibraryIndex | null>();
  const [state, load] = useState<DocumentState | null>();
  const [failed, fail] = useState(false);
  const { hideSource } = useSettings();
  useEffect(() => {
    let active = true;
    void client.tasks.list().then(async (result) => {
      if (!active) return;
      const index = result.ok ? result.value : null;
      set(index);
      if (surface === "library" || surface === "chat") return;
      const id = index?.tasks[0]?.documentIds[0];
      const document = id && (await client.documents.load(id));
      if (active) load(document && document.ok ? document.value : null);
    });
    return () => {
      active = false;
    };
  }, [surface]);
  if (library === undefined) return <ui.Text text={msg(workspaceCopy, "loading")} />;
  if (library && surface === "library") {
    return (
      <ui.Inset space={3}>
        <Library
          library={library}
          openTask={(task) =>
            navigation.go({ page: "workspace", params: {}, search: { task: task.id } })
          }
          openDocument={(documentId, revisionId) =>
            navigation.go(workspaceRoute({ documentId, revisionId, taskId: null }, "report"))
          }
        />
      </ui.Inset>
    );
  }
  const task = library?.tasks[0];
  if (surface === "chat" && task) {
    return hideSource ? (
      <ui.Text text={msg(workspaceCopy, "noChat")} />
    ) : (
      <Chat
        store={client.chat(task.sessionKey)}
        composer={{ placeholder: msg(chatCopy, "draft"), images: false }}
      />
    );
  }
  if (library && state === undefined && surface !== "chat")
    return <ui.Text text={msg(workspaceCopy, "loading")} />;
  if (!state || failed) return <ui.Text text={msg(workspaceCopy, "unavailable")} />;
  const latest = state.revisions.at(-1);
  return (
    <ui.Inset space={3}>
      {surface === "editor" ? (
        <EditorCopy document={state} />
      ) : surface === "preview" ? (
        <ReportPreview
          title={{ data: state.title }}
          sections={sections(state.draft, "")}
          onError={() => fail(true)}
        />
      ) : surface === "comparison" && latest ? (
        <Comparison before={latest.report} after={state.draft} />
      ) : (
        <ui.Text text={msg(workspaceCopy, "unavailable")} />
      )}
    </ui.Inset>
  );
}

const subscribeRoute = (cb: () => void) => navigation.subscribe(cb);
function App() {
  const surface = useSyncExternalStore(subscribeRoute, () => navigation.current().search.surface);

  const settings = useSettings();
  const provider = useProviderProps();
  return (
    <CopyProvider
      namespaces={[shellCopy, chatCopy, reportCopy, workspaceCopy, exampleCopy]}
      defaultLocale="en"
      systemLocales={() => ["en"]}
    >
      <ui.UiProvider {...provider} themes={harnessThemes} preferences={preferences}>
        {surface ? (
          <Standalone surface={surface} />
        ) : (
          <Workspace readOnly={settings.readonly} hideSource={settings.hideSource} />
        )}
      </ui.UiProvider>
    </CopyProvider>
  );
}
const container = document.getElementById("root");
if (!container) throw Error("Missing root");
const app = createRoot(container);
app.render(<App />);
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    app.unmount();
    navigation.dispose();
    client.dispose();
  });
