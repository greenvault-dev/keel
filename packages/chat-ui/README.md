# @keel-kit/chat-ui

## Purpose

Bind one set of chat components to a renderer and its registry. Chat renders a session store from chat-state, including stored history, streaming answers, nested tool activity, decisions, suspended asks and app-specific rows. All copy belongs to `chatCopy` in English and German.

## Install

Use the same exact VERSION for the toolkit packages. For the web renderer, install its peers and the store's peers alongside the surface.

```sh
pnpm add --save-exact "@keel-kit/chat-ui@$CHAT_UI_VERSION" "@keel-kit/chat-state@$CHAT_STATE_VERSION" "@keel-kit/agent-contract@$AGENT_CONTRACT_VERSION" "@keel-kit/ask@$ASK_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/installable@$INSTALLABLE_VERSION" "@keel-kit/motion@$MOTION_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/ui-web@$UI_WEB_VERSION" "@keel-kit/event-log@$EVENT_LOG_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/log@$LOG_VERSION" "@keel-kit/theme@$THEME_VERSION" "@keel-kit/icons@$ICONS_VERSION" "@keel-kit/tokens@$TOKENS_VERSION" react@19.3.1 react-dom@19.3.1 lucide@1.90.0 zod@4.6.7
```

## API

Create the binding once outside render. Register `chatCopy` and the renderer's `uiCopy` from ui-contracts in CopyProvider, mount UiProvider inside it and supply a bounded height for the conversation. Pass the renderer's scheduler to the binding. The renderer supplies the live motion preference.

```tsx
import "@keel-kit/ui-web/styles.css"
import { createUi } from "@keel-kit/ui-web"
import { Markdown, Code } from "@keel-kit/ui-web/markdown"
import { createChatUi } from "@keel-kit/chat-ui"
import { chatCopy, type ChatStore } from "@keel-kit/chat-state"
import { msg } from "@keel-kit/copy"

const ui = createUi(registry) // The registry is written out below.
const chat = createChatUi({
  ui, content: { Markdown, Code }, scheduler, holds,
  speakerFor: (author) => (author.role === "person" ? "person" : "assistant"),
  chainCollapse: { afterSteps: 3 },
})

function Conversation({ store }: { store: ChatStore }) {
  const dock = shell.useChatDock()
  return <chat.Chat store={store} attachComposer={dock.attach}
    composer={{ placeholder: msg(chatCopy, "draft"), images: true, slot }} />
}
```

In a one-person conversation with a single assistant, `speakerFor` can map the two roles directly. In a room, look up each person by `author.id` and each subagent by `author.agentId`. Give the main assistant its own speaker key. A fallback label should make an unknown speaker clear.

The registry includes the speakers returned by `speakerFor`, a `thread` row kind and `rename` and `remove` actions. This one is complete. Add your own actions, row kinds and states to it.

```ts
import { defineIcons } from "@keel-kit/icons"
import { defineRegistry } from "@keel-kit/ui-contracts"

export const registry = defineRegistry({
  icons: defineIcons({}),
  actions: {
    rename: { label: { data: "Rename" }, icon: "edit", tone: "accent", commit: "open", reversal: "retained" },
    remove: { label: { data: "Delete" }, icon: "delete", tone: "danger", commit: "confirm", reversal: "none" },
  },
  rowKinds: { thread: { leading: ["rename"], trailing: ["remove"] } },
  states: {},
  speakers: {
    person: { label: { data: "You" }, align: "end" },
    assistant: { label: { data: "Assistant" }, align: "start" },
  },
})
```

A label with `data` reads the same in every language. An app with several takes its labels from its own copy, as in `label: msg(appCopy, "you")`. A screen reader says the name of the speaker ahead of a message, also where the page shows none.

### A chat in one page

This is the whole way from a message to its answer, and from a tool of yours to a row in that answer, without a server. Use it for a prototype, or to see what belongs where. A test of the [workspace example](../../tools/workspace-example/src/one-page.ts) keeps both files running. The tool is in [a file of its own](#from-a-tool-of-yours-to-a-row-in-the-answer), which stands below.

A message goes from the store through its transport to the session manager. The manager starts the assistant and writes what it does to the log through a sink. The feed reads the log and brings it back to the store. A `MessagesClient` is the model: [llm-client](../llm-client/README.md) calls a real one, and `scriptedMessagesClient` from `@keel-kit/agent-contract/testing/messages-client` answers from your own function.

```ts
import { agentEventTypes } from "@keel-kit/agent-contract";
import type { MessagesClient } from "@keel-kit/agent-contract/messages";
import { createMessagesBackend } from "@keel-kit/agent-messages";
import { memoryConversationStore } from "@keel-kit/agent-messages/testing/conversation-store";
import { createSessionManager, standardModes } from "@keel-kit/agent-sessions";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { memorySessionStore } from "@keel-kit/agent-sessions/testing/session-store";
import { systemClock as clock, systemIds as ids, systemRandom as random } from "@keel-kit/base";
import { askProductFold, type ChatStore, createChatStore } from "@keel-kit/chat-state";
import { composeVersionOf, createEventLog, createSink } from "@keel-kit/event-log";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { createLogFeed } from "@keel-kit/log-stream/client";
import { memoryTransport } from "@keel-kit/log-stream/testing/transport";
import { ok } from "@keel-kit/result";
import { noteFold, noteTool, noteTypes } from "./note-tool.tsx";

const page = { limit: 200, maxBytes: 1_000_000 };

export function openChat(client: MessagesClient, key = "chat"): ChatStore {
  // Everything that happens in the chat, in order.
  const records = memoryLogStore({
    clock,
    versionOf: composeVersionOf(agentEventTypes, noteTypes),
  });
  const log = createEventLog({
    reader: records,
    writer: records,
    clock,
    maxQueued: 256,
    readPage: page,
  });
  const started = log.start();

  // What answers. It writes to the log.
  const manager = createSessionManager({
    backend: createMessagesBackend({
      client,
      store: memoryConversationStore(),
      ids,
      models: ["model"],
      maxTokens: 1000,
      maxToolRounds: 4,
      systemPrompt: "",
    }),
    ...standardModes(),
    store: memorySessionStore(),
    sinkFor: (scope) => createSink(log, scope, { route: agentLogRoute() }),
    specFor: (scope) => ({
      cwd: "/",
      tools: "inherit",
      // Your own tools.
      mcp: {
        strict: {
          notes: {
            transport: "inproc",
            tools: [noteTool((body) => log.write(scope, [{ op: "append", body }]))],
          },
        },
      },
      settingSources: [],
      plugins: [],
      writeFence: "none",
      env: "inherit",
    }),
    clock,
    ids,
    random,
    requestTimeoutMs: {},
    idleStopMs: 300_000,
    readyTimeoutMs: 15_000,
    maxQueued: 4,
    restart: { baseMs: 500, maxMs: 5000, jitter: "full", maxAttempts: 3 },
    coalesce: { windowMs: 30, maxBytes: 4096 },
  });

  // What the page shows. It reads the log and sends commands.
  return createChatStore({
    key,
    feed: createLogFeed({
      scope: key,
      from: null,
      transport: memoryTransport(log, {
        maxReplay: 10_000,
        replayPage: page,
        keepAliveMs: 15_000,
        writeTimeoutMs: 5000,
        clock,
        authorize: async () => ok(),
      }),
      backoff: { baseMs: 500, maxMs: 5000, jitter: "full" },
      clock,
      random,
    }),
    transport: {
      async dispatch({ key: to, command }) {
        await started;
        return ok(await manager.dispatch(to, command));
      },
    },
    // What becomes a row besides messages and steps. The first one is for questions of the assistant.
    rows: { products: [askProductFold, noteFold] },
    meta: () => ({}),
    clock,
    ids,
  });
}
```

```tsx
// Once, outside render. The other options are those of the binding above.
const chat = createChatUi({ ...options, products: { "note.": noteRow } })
const store = openChat(client)

export function Page() {
  return <chat.Chat store={store} composer={{ placeholder: msg(chatCopy, "draft"), images: false }} />
}
```

#### From a tool of yours to a row in the answer

The assistant calls your tool. What the tool did is an event in the log of the chat, the store makes a row of it, and your renderer draws the row. This file has the four pieces in that order. The chat above names the first three, and the binding takes the last one.

```tsx
import type { InprocTool } from "@keel-kit/agent-contract";
import type { ProductFold } from "@keel-kit/chat-state";
import type { ChatRegistry, ProductRenderer } from "@keel-kit/chat-ui";
import { defineEventTypes } from "@keel-kit/event-log";
import { z } from "zod";

// 1. What the tool leaves in the log. The log refuses a type that nobody declared.
const NoteSchema = z.object({
  type: z.literal("note.saved"),
  text: z.string(),
  turnId: z.string().exactOptional(),
});
type Note = z.infer<typeof NoteSchema>;
export const noteTypes = defineEventTypes({
  prefix: "note.",
  version: 1,
  types: { "note.saved": NoteSchema },
});

// 2. The tool. `turnId` is the answer that called it, and `write` puts the note into the log of the chat.
const InputSchema = z.object({ text: z.string().min(1) });
export function noteTool(write: (note: Note) => Promise<unknown>): InprocTool {
  return {
    name: "save_note",
    title: "Save a note",
    description: "Save a short note for the person",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    async run(input, { turnId }) {
      const { data } = InputSchema.safeParse(input);
      if (!data) return { content: "The note has no text.", isError: true };
      await write({ type: "note.saved", text: data.text, ...(turnId && { turnId }) });
      return { content: "Saved." };
    },
  };
}

// 3. What the store makes of an event of this kind: one row, in the answer with this turn.
export const noteFold: ProductFold = {
  prefix: "note.",
  key: (event) => String(event.seq),
  fold: (_, event) => event.body,
  turnId: (state) => NoteSchema.safeParse(state).data?.turnId,
};

// 4. What the person sees. Pass it to createChatUi as `products: { "note.": noteRow }`.
export const noteRow: ProductRenderer<ChatRegistry> = (row, _, { ResultRow }) => {
  const { data: note } = NoteSchema.safeParse(row.data);
  return (
    note && <ResultRow id={row.key} title={{ data: "Saved a note" }} line={{ data: note.text }} />
  );
};
```

The parts have to agree on two things. `note.` is the prefix of the events, of the fold and of the renderer. The name under `mcp`, here `notes`, is the server of the tool: words for its steps in `toolFormats` name it as `server`, and the tool's own name with it.

The row takes the place of the step that made it. [Rows for what the assistant did](#rows-for-what-the-assistant-did) shows how to give it buttons. When the same thing changes later, give the event a key with `{ op: "upsert", key, body }` in place of `append` and return that key from the fold, so the row changes in place.

A tool that edits a report leaves a `document.output` in the same way. The [workspace](../workspace/README.md#from-an-edit-to-its-row) says what goes into it, and has the row for it.

Everything here is in memory, so a reload forgets it. For an app, move the log and the manager to a server and keep the store in the page:

| Here | With a server |
| --- | --- |
| `memoryLogStore` | [event-log-sqlite](../event-log-sqlite/README.md) or [event-log-postgres](../event-log-postgres/README.md) |
| `memorySessionStore`, `memoryConversationStore` | Your own, over your database |
| `memoryTransport` | `sseResponse` on the server and `sseTransport` in the page, both of [log-stream](../log-stream/README.md) |
| `dispatch` calls the manager | `createDispatchHandler` of [agent-sessions](../agent-sessions/README.md) on the server and `httpTransport` of [chat-state](../chat-state/README.md) in the page |

### A chat that opens later

`@keel-kit/ui-web/markdown` brings a Markdown parser and the code highlighter, which are most of what a chat loads. A page that opens the chat on demand can import it together with the binding at that moment.

The words cannot come later. Register `chatCopy` with the copy provider when the page starts, and `workspaceCopy` as well if you use [workspace](../workspace/README.md) or its results. They are small, and a text whose namespace is missing cannot be shown.

Vite's development server prepares the packages it finds when it starts. If it meets these only when the chat opens, it prepares them then and reloads the page, and what was only in memory is lost. Name the entry in the Vite config in that case. A build is not affected.

```ts
optimizeDeps: { include: ["@keel-kit/ui-web/markdown"] }
```

### The parts of a conversation

Pass a ThreadSource and onSelect to ThreadList. Supply onRename and onRemove to enable editing and confirmed deletion. The host updates the source and chooses the next selection.

Chat owns a self-scrolling VirtualList. Sending a new prompt returns to the latest message. Incoming messages and retries preserve the reading position. It also stays when you hide the chat or replace the store of the same key, for example after a change of access. A chat opens at its newest message, or where the reader had scrolled to. A question that is higher than the chat is shown from its beginning. While someone reads further up, a button over the end of the list leads to the newest message and announces a new answer or question. Keep its parent mounted. Pass `showItem={{ itemId }}` to bring a message on screen and give it the focus, for example the one that a report came from. Each object asks once. Use onReachStart to load earlier history with stable keys. Pass empty for a blank session. A store without transport displays history without a composer or actionable requests. The store owns drafts, retries and dispatch. The composer accepts the person's sendKey, defaults to Return and respects touch and input composition. Give it the same keyboard slot as the shell. Hold release follows the last busy turn or draft, including images. Use onUnauthenticated to start sign-in.

You can also mount Transcript, Composer, ConnectionNotice, ToolChain and RequestCard separately. Read snapshots with useChat and reveal plain text with useSmoothText. Set toolBody entries to override individual body kinds. The default ANSI view presents plain text with control sequences stripped.

### Let the person choose the mode

A mode says how freely the assistant may act. Once a session offers two or more, the composer shows the current one in a row under the draft. Its button opens the list above it. The words come from chat-state, which has plain names for the engines' modes. A mode it does not know shows its id, unless you name it. The button always shows the mode's name alone. A small line beside it says when a change only counts from the next answer, until the mode holds. It also says that a question left open by the change still counts, and when a change failed and the old mode stays.

```tsx
<chat.Chat store={store} composer={{
  placeholder: msg(chatCopy, "draft"), images: true,
  modes: { before, labels },  // both optional
  controls: <DepthPicker />,  // your own controls, after the mode
}} />
```

`before` is `{ ids, start }` and fills the control until a session has started. Your server gives the same value to its session manager, so send it with your page data. `labels` replaces words by mode id. `modes: false` hides the control. `<chat.ModePicker store={store} />` puts it anywhere else and takes the same two options.

### Questions, steps and progress

A question before an action shows what is asked, the facts and the answers, with Allow once last. Whatever the facts leave out is under More. An action you have not put into words, or one with a raised risk, is shown whole with the tool's own name. Add a reason opens a field, and Enter in it denies with that reason. Once it is decided, one line stays, such as "Denied · Send the report to Mira".

While the assistant works, one line says what happens now and changes its words in place. It opens to the steps so far. They stand above the answer when it comes, in one line each. More than `chainCollapse.afterSteps` of them fold into one line, which names the step that did something or counts them. A step that failed or was refused always has its own line. One that a stop or a crash cut off reads "Interrupted" until its result is known, and "Cancelled" only when it never ran. A result row takes the place of the steps that made it. Give your tools words through `toolFormats`, as in [chat-state](../chat-state/README.md#tool-names), so that a running step reads "Sending the report to Mira…". Without words the chat shows the name, the input and the output of a tool.

The button at the end of the composer stops the assistant while the message box is empty and an answer runs. Otherwise it sends. Right after a send it does not stop, and right after a stop it does not send, Enter included. So a second tap cannot end the answer it just asked for or send what just came back to the message box.

A message sent while the assistant works stands at the end and says "Not read yet", with Withdraw beside it. Once the assistant has read it, it is an ordinary message in the place where it was read. Withdraw puts its text and pictures back into the message box. So does stopping the answer, for every message that still waits.

### An answer that ended early

Under an answer that was stopped, was interrupted or met a limit stands one line with that word. At the last answer it has Continue, which sends the word as an ordinary message. An earlier one keeps the word alone. Raising a limit is up to your app, so the line offers something there only when you pass it:

```tsx
<chat.Chat store={store} composer={composer} limitAction={{
  label: msg(appCopy, "raise"), // Raise and continue
  run: () => raiseLimit(),      // nothing when it worked, or a Label with the reason
}} />
```

The chat goes on by itself once `run` has worked. A failed answer shows its error as before.

### Keyboard

The first Tab stop of a conversation is Skip to message box. In a standalone Transcript it needs `onSkip`. After it come the controls of the newest question and its answer, then the message box. The arrow keys lead from there to earlier messages, up and down between them and left and right within one.

### Message actions

On a touch screen the newest message shows its button and any other one after a tap. A long press selects text. Messages with text offer Copy message. A live Chat can quote the message above the current draft. With words selected it quotes only those. The draft keeps its attachments and unsent reply. Pass `onQuote(text)` to route quotations to your own composer. A standalone Transcript offers quoting only with this callback. A link or an image in a message brings its own entries. `CHAT_SURFACES` lists the menu surfaces for the provider’s command policy: `message`, `mode`, `result` and `thread`.

### Rows for what the assistant did

A product renderer gets the row, the renderer's components and the chat's own parts. `ResultRow` shows one thing the assistant did, with what a person can do about it.

```tsx
const chat = createChatUi({
  // …
  products: {
    edit: (row, ui, { ResultRow }) => (
      <ResultRow
        id={row.key}
        icon="edit"
        title={{ data: "Tide tables" }}
        line={{ data: "2 changes" }}
        onPoint={(active) => highlight(active ? row.key : null)}
        actions={[
          { id: "show", label: msg(appCopy, "show"), run: () => reveal(row.key) },
          { id: "undo", label: msg(appCopy, "undo"), done: msg(appCopy, "undone"), run: () => undo(row.key) },
        ]}
      />
    ),
  },
})
```

Each action is a button and an entry in the row's menu. `menuOnly` leaves out the button. `run` may return a promise. It returns nothing when it worked and a Label with the reason when it did not. The row shows that reason. While an action runs, no other can start. After success the row says `done` and offers no action any more. An action without `done` can be used again. `onPoint` tells when the mouse or the keyboard focus is on the row. With `onOpen` the title is a button that opens what it names. The line then stands under it, cut short where the actions need the room, and `calls` gives it the accent colour when somebody has to do something there.

The row remembers this in its own chat and for as long as its words stay the same. When your data already says that an edit was undone, hand in the new `line` and only the actions that still work. The actions stand at the end of the row, or under its words where a row without `onOpen` needs the room. When a button goes, the row keeps its height and the keyboard focus.

With a `kind` it is drawn as that row kind of your registry, on the whole width. `swipe` then names the registry action that stands for an action behind a swipe. A press on the row calls `onOpen`, or without it runs the first of the other actions that is not `menuOnly`.

### What a quiet conversation leaves out

A turn gets a line only when it did not complete. A call that only writes down the assistant's steps has no line. The names of the assistant and of a single person are read out by a screen reader and not shown. With several people or subagents the names are visible. An answered question gives way to the row of the step it was about, and a step to the question while it waits. A conversation in ThreadList keeps Rename and Delete in its menu.

### Choose the message layout

Choose a presentation for each message from its author and purpose. A long human message is still a human turn. A one-line agent answer still belongs in the agent’s response area.

| Conversation | Presentation |
| --- | --- |
| Human group chat | Use bubbles. Identify each speaker by name, including in the accessible label. Group consecutive messages only while the author stays clear. |
| One person and an AI assistant | Give the person a bubble. Let the assistant’s Markdown flow across the reading column so lists, code and tables have room. |
| Multiple agents | Give each agent a full-width response with an explicit name at the start of the turn. Keep the attribution visible as replies interleave. |
| People and agents together | Use named bubbles for people and attributed, full-width responses for agents in the same chronological transcript. |

Keep a single transcript and composer across these presentations. The store owns identity, draft and delivery. Keep stable message keys, stream updates into the same row and keep the reader’s place when earlier messages arrive. When the reader returns to the end, follow the newest row through input and keyboard resizing. Reserve room for the return control so it cannot hide text.

Use the host’s `speakerFor` mapping and registry labels to distinguish authors. Current speaker entries supply a label, an optional glyph and alignment. The web renderer gives end-aligned messages a compact background. Alignment alone cannot express every layout above, especially incoming human bubbles alongside agent prose. The message recipe values `bubble`, `quote` and `gutter-label` describe appearance. They do not add a reply action or identify the quoted message. Tool activity and approval requests retain their own controls.

For touch surfaces that support quotes and bookmarks, swipe right to reply and left to save or remove a bookmark. A long press offers both actions. Provide named accessibility actions and a discoverable menu or hint without a permanent reply icon beside every row. Respect vertical scrolling, system navigation and cancelled gestures. A swipe commits once. Selecting or cancelling a reply preserves the draft. Track the original by ID, let the preview follow streaming text and capture the excerpt when sending.

These are design defaults. The current binding does not supply quote or bookmark state. A host adding either interaction should keep one implementation of the selection and action logic across all message layouts.

## Seams

Map product row types to render functions in products. The host supplies the matching ProductFold to chat-state and routes proposal actions to its own approval service. A fold with standsInFor replaces the matching request, and its row carries that key as `standsInFor`. Include askProductFold explicitly when overriding products. Suspended asks send answers through answerAsk. Session prompts use respond and stay open on refusal.

## Testing

Import describeChatUiConformance from `@keel-kit/chat-ui/testing` with the matching contract-kit vitestApi and event-log peer. Pass a factory for a RendererHarness with renderApp, and options containing the registry, ui, content, speakerFor and contexts. Return fresh English desktop contexts for at least two themes, using createHarnessFakes from ui-conformance. Web tests use the ui-web testing harness in Chromium and WebKit.

## Lessons

Keep one component binding across updates. A new component type remounts the transcript, loses the visible anchor and interrupts editing. Keep message keys stable through dispatch and replay. Stream the full current text into the binding, so a replacement or a switch to reduced motion can take effect immediately.

## Tool decisions

Register chatCopy for English and German. Steps and requests share describeTool from chat-state, so a step reads the same before, while and after it runs. A tool without words of yours keeps its own name, server and arguments in sight. A step that did not run says so in the person's words, never with the message for the model. Input that was taken out for safety reads "[redacted]". A plan that Claude asks to carry out is shown as formatted text, with a line that says that the chat then leaves Plan. A closed request says so when a new mode decided in place of the person. The server still owns permission checks and session scope. Never put secrets in prompts, free text or tool arguments. Credential pattern matching cannot detect arbitrary secrets, and custom presenters and product renderers own their own output.

Use the chat-state toolFormat helper for tools whose meaning your application controls. Pass the resulting entries as toolFormats to createChatUi. Bind each format to a family, exact name and server. Define a validator for every string field, then build localized sentences and facts from those values. Name every consequential argument and the destination. An extra field, failed validator or server mismatch falls back to the input as it is. Avoid generated descriptions as permission text.

A tool may hold back on purpose and answer with an error, so that the assistant does something else first. Give its format `heldBack(answer)`, which returns a word such as "Not sent" and the reason. The step then says these two and not that it failed. Return nothing for any other answer.

`useRequestFacts(request, sessionKey)` adds facts to an open question that its input does not say, such as how many suggestions stay behind. It is a hook, so the question follows what your app knows. While it adds facts, the full list stays visible without opening More.
