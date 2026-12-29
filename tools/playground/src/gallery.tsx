import { memoryNavigator } from "@keel-kit/app-shell/testing/navigator";
import { createAuthClient } from "@keel-kit/auth/browser";
import { authPaths } from "@keel-kit/auth/contract";
import { type Json, systemClock } from "@keel-kit/base";
import { chatCopy, createChatStore, toolFormat } from "@keel-kit/chat-state";
import { memoryChatTransport } from "@keel-kit/chat-state/testing/chat-transport";
import { msg } from "@keel-kit/copy";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { createReloadHolds } from "@keel-kit/installable";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createGuideChat } from "./chat.tsx";
import { Controls } from "./controls.tsx";
import { ReportDemo } from "./report.tsx";
import { Action, label, routeCopy, Select, ui } from "./ui.tsx";

const notebook = { name: "save_route", server: "notebook", family: "mcp" } as const;
const route = toolFormat({
  ...notebook,
  fields: {
    distance: (v) => /^\d+(?:\.\d+)? km$/.test(v),
    route: (v) => /^[A-Za-z ]{1,40}$/.test(v) && !!v.trim(),
  },
  phrase: (args) => ({
    activity: msg(routeCopy, "activity", args),
    permission: msg(routeCopy, "permission", args),
    running: msg(routeCopy, "running", args),
    outcome: msg(routeCopy, "outcome", args),
  }),
});
const chat = createGuideChat([route]);

function conversation(scenario: string) {
  const feed = memoryLogFeed<Json>(),
    transport = memoryChatTransport();
  let count = 0;
  function push(...events: Json[]) {
    feed.push(events.map((body) => ({ seq: ++count, at: systemClock.now(), v: 1, body })));
  }
  const store = createChatStore({
    feed,
    clock: systemClock,
    ids: { next: () => String(++count) },
    meta: () => ({}),
    key: "notebook",
    transport: {
      async dispatch(req) {
        const { command } = req;
        const result = await transport.dispatch(req);
        if (command.op === "send") {
          const reply =
            "Draft received here. Agents uses a separate example to show how a save is reviewed.";
          push(
            {
              type: "item_open",
              kind: "prompt",
              clientId: command.clientId,
              itemId: "p" + count,
              content: JSON.parse(JSON.stringify(command.content)),
              delivery: "delivered",
            },
            {
              type: "item_open",
              kind: "text",
              itemId: "m" + count,
              text: reply,
            },
            {
              type: "item_final",
              itemId: "m" + count,
              text: reply,
            },
          );
        }
        if (command.op === "respond") {
          push(
            {
              type: "request_closed",
              requestKey: command.requestKey,
              how: "answered",
              decision: JSON.parse(JSON.stringify(command.decision)),
            },
            {
              type: "item_final",
              itemId: "save",
              status: command.decision.kind === "allow" ? "completed" : "denied",
            },
          );
        }
        return result;
      },
    },
  });
  feed.phase("live");
  if (scenario === "Chat") {
    push(
      {
        type: "item_open",
        kind: "text",
        itemId: "intro",
        text: "What would you like to add to your trip notes?",
      },
      {
        type: "item_final",
        itemId: "intro",
        text: "What would you like to add to your trip notes?",
      },
    );
  } else {
    const input: Record<string, string> = { route: "East lagoon", distance: "5.4 km" };
    if (scenario === "Extra scope") input.share = "All members";
    const tool: Json =
      scenario === "Unknown tool"
        ? {
            name: "sync",
            server: "archive",
            family: "mcp",
            input: { folder: "Trip log", recipient: "Whole group", token: "sample" },
          }
        : scenario === "Command"
          ? {
              name: "Shell",
              family: "shell",
              input: { command: "cat notes/route.txt", cwd: "trips", timeout: 30 },
            }
          : { ...notebook, input };
    push(
      { type: "item_open", itemId: "save", kind: "tool", tool },
      {
        type: "request_open",
        request: {
          kind: "permission",
          requestKey: "confirm",
          itemId: "save",
          tool,
          title: "Just a quick check",
          risk: scenario === "Notebook" ? "ordinary" : "guarded",
          offered:
            scenario === "Notebook"
              ? ["deny", "allow_once"]
              : ["deny", "allow_session", "allow_once"],
        },
      },
    );
  }
  return store;
}
function Session({ scenario }: { scenario: string }) {
  const [store] = useState(() => conversation(scenario));
  useEffect(() => () => store.dispose(), [store]);
  const { rows } = chat.useChat(store);
  if (scenario === "Chat")
    return (
      <div className="conversation">
        <chat.Chat
          store={store}
          composer={{ placeholder: msg(chatCopy, "draft"), images: false }}
        />
      </div>
    );
  return (
    <ui.Stack>
      {rows.map((row) =>
        row.kind === "request" ? <chat.RequestCard key={row.key} row={row} store={store} /> : null,
      )}
      <details>
        <summary>Tool activity</summary>
        {rows.map((row) =>
          row.kind === "chain" ? <chat.ToolChain key={row.key} row={row} /> : null,
        )}
      </details>
    </ui.Stack>
  );
}
function Agent() {
  const [scenario, set] = useState("Notebook");
  return (
    <>
      <Select
        title="Request"
        value={scenario}
        choices={["Notebook", "Extra scope", "Command", "Unknown tool"]}
        onChange={set}
      />
      <Session key={scenario} scenario={scenario} />
    </>
  );
}
function Chat() {
  return <Session scenario="Chat" />;
}
function Navigation() {
  const [nav] = useState(() => memoryNavigator("Notebook"));
  const { page } = useSyncExternalStore(
    (cb) => nav.subscribe(cb),
    () => nav.current(),
  );
  return (
    <ui.Stack>
      <strong>{page}</strong>
      {page === "Notebook" ? (
        ["East lagoon", "North beach"].map((name) => (
          <Action key={name} onPress={() => nav.go({ page: name, params: {}, search: {} })}>
            {name}
          </Action>
        ))
      ) : (
        <>
          <p>{page === "East lagoon" ? "Sheltered landing · 5.4 km" : "Open water · 8.2 km"}</p>
          <Action onPress={() => nav.back("Notebook")}>Back to notebook</Action>
        </>
      )}
    </ui.Stack>
  );
}
function Auth() {
  const [name, set] = useState("Reader"),
    [status, show] = useState("");
  const [client] = useState(() =>
    createAuthClient({
      baseUrl: "",
      fetch: async (path) =>
        path === authPaths.logout
          ? new Response(null, { status: 204 })
          : Response.json({
              role: "reader",
              accountId: "sample",
              sessionId: "example",
              method: "password",
              carrier: "cookie",
              audience: null,
              parentSessionId: null,
            }),
    }),
  );
  async function login() {
    const result = await client.login({ identifier: name, password: "sample" });
    show(result.ok ? name + " · " + result.value.role : "Session unavailable");
  }
  async function logout() {
    if ((await client.logout()).ok) show("");
  }
  return status ? (
    <ui.Stack>
      <strong>{status}</strong>
      <Action onPress={() => void logout()}>Sign out</Action>
    </ui.Stack>
  ) : (
    <ui.Stack>
      <ui.Field label={label("Demo alias")} value={name} onChange={set} />
      <Action primary disabled={!name.trim()} onPress={() => void login()}>
        Sign in
      </Action>
    </ui.Stack>
  );
}
function Offline() {
  const [holds] = useState(() => createReloadHolds());
  const [online, set] = useState(false),
    [draft, edit] = useState(""),
    [saved, save] = useState("");
  useEffect(() => (draft ? holds.hold("draft") : undefined), [draft, holds]);
  const blocked = useSyncExternalStore(
    (cb) => holds.subscribe(cb),
    () => holds.reasons().length > 0,
  );
  return (
    <ui.Stack>
      <ui.Switch label={label("Connected")} checked={online} onChange={set} />
      <ui.Field label={label("Local draft")} value={draft} onChange={edit} />
      <p role="status">
        {blocked ? "App update on hold" : "No update hold"} · {online ? "Online" : "Offline"}
      </p>
      <Action
        disabled={!online || !draft}
        primary
        onPress={() => {
          save(draft);
          edit("");
        }}
      >
        Sync draft
      </Action>
      {saved && <p>Synced to memory · {saved}</p>}
    </ui.Stack>
  );
}
export const demos = [
  {
    name: "Chat",
    view: Chat,
    pkg: "chat-ui",
    info: "Send a plain text note for a scripted reply. Leaving Chat clears the conversation. Agents has its own sample transcript.",
  },
  {
    name: "Agents",
    view: Agent,
    pkg: "chat-state",
    related: { pkg: "approval-gate", text: "Apply an approved change" },
    info: "Review a simulated tool call. Leaving Agents clears your decisions. No command runs, no model responds and nothing is shared.",
  },
  {
    name: "Report",
    view: ReportDemo,
    pkg: "report-ui",
    related: { pkg: "documents", text: "Keep edits and decisions" },
    info: "The text and the list of changes are two separate parts of one report. Decide the suggestion in either. Then let the assistant edit, point at its row to mark the place, and undo it. Your own typing stays.",
  },
  {
    name: "Menus",
    view: Controls,
    pkg: "ui-web",
    info: "Open the menu with More, a right-click or Shift+F10. The second menu holds a choice. Settings opens a dialog on a wide screen and a sheet on a phone.",
  },
  {
    name: "Navigation",
    view: Navigation,
    pkg: "app-shell",
    info: "Open a trip and return through the in-memory navigator. Browser history stays with the guide.",
  },
  {
    name: "Auth",
    view: Auth,
    pkg: "auth",
    info: "The browser client validates a local session fixture. No account, password check or cookie. Use a made-up alias.",
  },
  {
    name: "Offline",
    view: Offline,
    pkg: "installable",
    info: "A draft delays a simulated app update until you sync. Refreshing the browser or leaving Offline clears both drafts and synced notes.",
  },
];
export function Gallery({ name }: { name: string }) {
  const [revision, reset] = useState(0);
  const demo = demos.find((d) => d.name === name) ?? demos[0];
  if (!demo) return null;
  return (
    <>
      <h1>Application gallery</h1>
      <nav className="pills" aria-label="Gallery examples">
        {demos.map((d) => (
          <a
            aria-current={d === demo ? "page" : undefined}
            key={d.name}
            href={"#gallery/" + d.name}
          >
            {d.name}
          </a>
        ))}
      </nav>
      <div className="demo">
        <div className="row">
          <small>Local simulation</small>
          <Action onPress={() => reset(revision + 1)}>Reset demo</Action>
        </div>
        <demo.view key={revision} />
      </div>
      <p>{demo.info}</p>
      <div className="row">
        <a href={"#packages/" + demo.pkg}>Explore {demo.pkg} →</a>
        {demo.related && (
          <a href={"#packages/" + demo.related.pkg}>
            {demo.related.text} with {demo.related.pkg} →
          </a>
        )}
      </div>
    </>
  );
}
