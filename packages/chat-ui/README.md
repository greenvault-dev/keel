# @keel-kit/chat-ui

## Purpose

Bind one set of chat components to a renderer and its registry. Chat renders a session store from chat-state, including stored history, streaming answers, nested tool activity, decisions, suspended asks and app-specific rows. All copy belongs to `chatCopy` in English and German.

## Install

Use the same exact VERSION for the toolkit packages. For the web renderer, install its peers and the store's peers alongside the surface.

```sh
pnpm add --save-exact "@keel-kit/chat-ui@$CHAT_UI_VERSION" "@keel-kit/chat-state@$CHAT_STATE_VERSION" "@keel-kit/agent-contract@$AGENT_CONTRACT_VERSION" "@keel-kit/ask@$ASK_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/installable@$INSTALLABLE_VERSION" "@keel-kit/motion@$MOTION_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/ui-web@$UI_WEB_VERSION" "@keel-kit/event-log@$EVENT_LOG_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/log@$LOG_VERSION" "@keel-kit/theme@$THEME_VERSION" "@keel-kit/icons@$ICONS_VERSION" "@keel-kit/tokens@$TOKENS_VERSION" react@19.3.1 react-dom@19.3.1 lucide@1.90.0 zod@4.6.7
```

## API

Create the binding once outside render. Register `chatCopy` in CopyProvider, mount UiProvider inside it and supply a bounded height for the conversation. Pass the renderer's scheduler to the binding. The renderer supplies the live motion preference.

```tsx
import "@keel-kit/ui-web/styles.css"
import { createUi } from "@keel-kit/ui-web"
import { Markdown, Code } from "@keel-kit/ui-web/markdown"
import { createChatUi } from "@keel-kit/chat-ui"
import { chatCopy, type ChatStore } from "@keel-kit/chat-state"
import { msg } from "@keel-kit/copy"

const ui = createUi(registry)
const chat = createChatUi({
  ui, content: { Markdown, Code }, scheduler, holds,
  speakerFor, // Host map from each author to a registered speaker.
  chainCollapse: { afterSteps: 3 },
})

function Conversation({ store }: { store: ChatStore }) {
  const dock = shell.useChatDock()
  return <chat.Chat store={store} attachComposer={dock.attach}
    composer={{ placeholder: msg(chatCopy, "draft"), images: true, slot }} />
}
```

In a one-person conversation with a single assistant, `speakerFor` can map the two roles directly. In a room, look up each person by `author.id` and each subagent by `author.agentId`. Give the main assistant its own speaker key. A fallback label should make an unknown speaker clear.

The registry includes the speakers returned by `speakerFor`, a `thread` row kind and `rename` and `remove` actions. Give removal a confirm commit. Pass a ThreadSource and onSelect to ThreadList. Supply onRename and onRemove to enable editing and confirmed deletion. The host updates the source and chooses the next selection.

Chat owns a self-scrolling VirtualList. Sending a new prompt returns to the latest message. Incoming messages and retries preserve the reading position. Keep its parent mounted. Use onReachStart to load earlier history with stable keys. Pass empty for a blank session. A store without transport displays history without a composer or actionable requests. The store owns drafts, retries and dispatch. The composer accepts the person's sendKey, defaults to Return and respects touch and input composition. Give it the same keyboard slot as the shell. Hold release follows the last busy turn or draft, including images. Use onUnauthenticated to start sign-in.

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

Map product row types to render functions in products. The host supplies the matching ProductFold to chat-state and routes proposal actions to its own approval service. A fold with standsInFor replaces the matching request. Include askProductFold explicitly when overriding products. Suspended asks send answers through answerAsk. Session prompts use respond and stay open on refusal.

## Testing

Import describeChatUiConformance from `@keel-kit/chat-ui/testing` with the matching contract-kit vitestApi and event-log peer. Pass a factory for a RendererHarness with renderApp, and options containing the registry, ui, content, speakerFor and contexts. Return fresh English desktop contexts for at least two themes, using createHarnessFakes from ui-conformance. Web tests use the ui-web testing harness in Chromium and WebKit.

## Lessons

Keep one component binding across updates. A new component type remounts the transcript, loses the visible anchor and interrupts editing. Keep message keys stable through dispatch and replay. Stream the full current text into the binding, so a replacement or a switch to reduced motion can take effect immediately.

## Tool decisions

Register chatCopy for English and German. The default activity and request renderers share describeTool from chat-state. It names the tool, server and target, keeps additional arguments visible, and treats unfamiliar inputs conservatively. Details opens the input, called redacted when something was taken out, and a place to explain a denial. A plan that Claude asks to carry out is shown as formatted text, with a line that says that the chat then leaves Plan. Its card has no details, and the place to explain a denial is open. A closed card says so when a new mode decided in place of the person. The server still owns permission checks and session scope. Never put secrets in prompts, free text or tool arguments. Credential pattern matching cannot detect arbitrary secrets, and custom presenters and product renderers own their own output.

Use the chat-state toolFormat helper for tools whose meaning your application controls. Pass the resulting entries as toolFormats to createChatUi. Bind each format to a family, exact name and server. Define a validator for every string field, then build localized activity, permission and outcome labels from those values. Include every consequential argument and the destination. An extra field, failed validator or server mismatch falls back to the full parameter view. Avoid generated descriptions as permission text.
