// The usual arrangement: report and chat side by side, suggestions beside the text.
import { chatCopy } from "@keel-kit/chat-state";
import { msg } from "@keel-kit/copy";
import { createWorkspace, useLibrary, workspaceCopy } from "@keel-kit/workspace";
import { useSyncExternalStore } from "react";
import { exampleCopy } from "./copy.ts";
import { client, dispose, namespaces, navigator, options, useAccess } from "./host.tsx";
import { Options } from "./options.tsx";
import { surface } from "./place.ts";
import { setView, useView } from "./settings.ts";
import { type registry, Surface, ui, useForm } from "./surface.tsx";

const { Workspace, Chat, shell } = createWorkspace<typeof registry>({ ...options, Options });

const place = () => navigator.current();
const followPlace = (cb: () => void) => navigator.subscribe(cb);
/** One conversation without the rest. */
function Conversation() {
  const { library } = useLibrary(client.tasks, client.subscribe);
  // The row of a task that it started leads to that task.
  const { task: asked } = useSyncExternalStore(followPlace, place).search;
  const { hideSource } = useAccess();
  if (library === undefined)
    return <ui.EmptyState kind="loading" title={msg(workspaceCopy, "loading")} />;
  const task = library?.tasks.find(({ id, startedBy }) => (asked ? id === asked : !startedBy));
  if (!task) return <ui.EmptyState kind="error" title={msg(workspaceCopy, "unavailable")} />;
  if (hideSource) return <ui.EmptyState title={msg(workspaceCopy, "noChat")} />;
  return (
    <Chat
      store={client.chat(task.sessionKey, task.documentIds[0])}
      composer={{ placeholder: msg(chatCopy, "draft"), images: false }}
    />
  );
}

export function App() {
  const { main, secondarySide, rail } = useView();
  const { readonly, hideSource } = useAccess();
  const form = useForm();
  const provider = shell.useProviderProps();
  return (
    <Surface
      {...provider}
      namespaces={namespaces}
      menuPolicy={(kind, commands) =>
        // A narrow window shows one pane at a time.
        kind === "task" && !surface && form !== "phone"
          ? [
              ...commands,
              {
                id: "swap",
                label: msg(exampleCopy, "swap"),
                run: () => setView({ main: main === "chat" ? "report" : "chat" }),
              },
            ]
          : commands
      }
    >
      {surface === "chat" ? (
        <Conversation />
      ) : (
        <Workspace
          layout={{ main, secondarySide, rail }}
          readOnly={readonly}
          hideSource={hideSource}
        />
      )}
    </Surface>
  );
}
export { dispose };
