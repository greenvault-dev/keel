import { chatCopy } from "@keel-kit/chat-state";
import { msg } from "@keel-kit/copy";
import { useState, useSyncExternalStore } from "react";
import { createGuideChat } from "./chat.tsx";
import { type ModesApp, modesApps, modesFormats } from "./modes-apps.ts";
import { modesOf, type RunningApp, runModesApp } from "./modes-runtime.ts";
import { Action, label, ui } from "./ui.tsx";

const chat = createGuideChat(modesFormats);
/** One running chat each, so that leaving the page and coming back finds it as it was. */
const running = new Map<string, RunningApp>();
function open(app: ModesApp): RunningApp {
  const found = running.get(app.id) ?? runModesApp(app);
  running.set(app.id, found);
  return found;
}

function Demo({ app, onRestart }: { app: ModesApp; onRestart: () => void }) {
  const [live] = useState(() => open(app));
  const desk = useSyncExternalStore(live.onDesk, live.desk);
  async function restart() {
    running.delete(app.id);
    await live.reset();
    onRestart();
  }
  return (
    <>
      <div className="row">
        <small>{app.about}</small>
        <Action onPress={() => void restart()}>Start again</Action>
      </div>
      <div className="modes">
        <div className="conversation">
          <chat.Chat
            store={live.chat}
            empty={<p>Press a prompt to begin.</p>}
            composer={{ placeholder: msg(chatCopy, "draft"), images: false, modes: live.modes }}
          />
        </div>
        <section aria-label="Prompts" className="modes-side">
          <h2>{app.title}</h2>
          {app.tasks.map(({ prompt }) => (
            <Action
              key={prompt}
              onPress={() => void live.chat.send([{ type: "text", text: prompt }])}
            >
              {prompt}
            </Action>
          ))}
        </section>
        <section aria-label="What happened" className="modes-side" aria-live="polite">
          <ui.KeyValue
            items={[
              {
                key: label(
                  app.fact + (desk.value === app.start ? "" : `, was ${app.show(app.start)}`),
                ),
                value: label(app.show(desk.value)),
              },
            ]}
          />
          <h2>{app.sentTitle}</h2>
          {desk.sent.length ? (
            <ol>
              {desk.sent.map((entry, i) => (
                <li key={i + entry}>{entry}</li>
              ))}
            </ol>
          ) : (
            <p>None</p>
          )}
        </section>
      </div>
    </>
  );
}

export function Modes({ name }: { name: string }) {
  const [round, again] = useState(0);
  const app = modesApps.find((a) => a.id === name) ?? modesApps[0];
  if (!app) return null;
  return (
    <>
      <h1>Chat modes</h1>
      <p className="intro">
        {modesOf(app).ids.length > 1
          ? "Choose a mode under the message, then press a prompt and see what runs, what asks and what is refused."
          : "This chat only answers, so it has no modes to choose from. Press a prompt and see what it says."}{" "}
        Nothing is really sent.
      </p>
      <nav className="pills" aria-label="Chats">
        {modesApps.map((a) => (
          <a key={a.id} href={"#modes/" + a.id} aria-current={a === app ? "page" : undefined}>
            {a.name}
          </a>
        ))}
      </nav>
      <div className="demo">
        <Demo key={app.id + round} app={app} onRestart={() => again(round + 1)} />
      </div>
    </>
  );
}
