# @keel-kit/chat-ui

## Purpose

Bind one set of chat components to a renderer and its registry. Chat renders a session store from chat-state, including stored history, streaming answers, nested tool activity, decisions, suspended asks and app-specific rows. All copy belongs to `chatCopy` in English and German.

## Install

Use the same exact VERSION for the toolkit packages. For the web renderer, install its peers and the store's peers alongside the surface.

```sh
pnpm add --save-exact "@keel-kit/chat-ui@$VERSION" "@keel-kit/chat-state@$VERSION" "@keel-kit/agent-contract@$VERSION" "@keel-kit/ask@$VERSION" "@keel-kit/copy@$VERSION" "@keel-kit/device@$VERSION" "@keel-kit/installable@$VERSION" "@keel-kit/motion@$VERSION" "@keel-kit/ui-contracts@$VERSION" "@keel-kit/ui-web@$VERSION" "@keel-kit/event-log@$VERSION" "@keel-kit/base@$VERSION" "@keel-kit/result@$VERSION" "@keel-kit/log@$VERSION" "@keel-kit/theme@$VERSION" "@keel-kit/icons@$VERSION" "@keel-kit/tokens@$VERSION" react@19.3.1 react-dom@19.3.1 lucide@1.90.0 zod@4.6.7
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
  speakerFor: author => author.role === "person" ? "person" : "assistant",
  chainCollapse: { afterSteps: 3 },
})

function Conversation({ store }: { store: ChatStore }) {
  const dock = shell.useChatDock()
  return <chat.Chat store={store} attachComposer={dock.attach}
    composer={{ placeholder: msg(chatCopy, "draft"), images: true, slot }} />
}
```

The registry includes the speakers returned by `speakerFor`, a `thread` row kind and `rename` and `remove` actions. Give removal a confirm commit. Pass a ThreadSource and onSelect to ThreadList. Supply onRename and onRemove to enable editing and confirmed deletion. The host updates the source and chooses the next selection.

Chat owns a self-scrolling VirtualList. Keep its parent mounted. Use onReachStart to load earlier history with stable keys. Pass empty for a blank session. A store without transport displays history without a composer or actionable requests. The store owns drafts, retries and dispatch. The composer accepts the person's sendKey, defaults to Return and respects touch and input composition. Give it the same keyboard slot as the shell. Hold release follows the last busy turn or draft, including images. Use onUnauthenticated to start sign-in.

You can also mount Transcript, Composer, ConnectionNotice, ToolChain and RequestCard separately. Read snapshots with useChat and reveal plain text with useSmoothText. Set toolBody entries to override individual body kinds. The default ANSI view presents plain text with control sequences stripped.

## Seams

Map product row types to render functions in products. The host supplies the matching ProductFold to chat-state and routes proposal actions to its own approval service. A fold with standsInFor replaces the matching request. Include askProductFold explicitly when overriding products. Suspended asks send answers through answerAsk. Session prompts use respond and stay open on refusal.

## Testing

Import describeChatUiConformance from `@keel-kit/chat-ui/testing` with the matching contract-kit vitestApi and event-log peer. Pass a factory for a RendererHarness with renderApp, and options containing the registry, ui, content, speakerFor and contexts. Return fresh English desktop contexts for at least two themes, using createHarnessFakes from ui-conformance. Web tests use the ui-web testing harness in Chromium and WebKit.

## Lessons

Keep one component binding across updates. A new component type remounts the transcript, loses the visible anchor and interrupts editing. Keep message keys stable through dispatch and replay. Stream the full current text into the binding, so a replacement or a switch to reduced motion can take effect immediately.

## Tool decisions

Register chatCopy for English and German. The default activity and request renderers share describeTool from chat-state. It names the tool, server and target, keeps additional arguments visible, and treats unfamiliar inputs conservatively. Details opens the redacted input and a place to explain a denial. The server still owns permission checks and session scope. Never put secrets in prompts, free text or tool arguments. Credential pattern matching cannot detect arbitrary secrets, and custom presenters and product renderers own their own output.

Use the chat-state toolFormat helper for tools whose meaning your application controls. Pass the resulting entries as toolFormats to createChatUi. Bind each format to a family, exact name and server. Define a validator for every string field, then build localized activity, permission and outcome labels from those values. Include every consequential argument and the destination. An extra field, failed validator or server mismatch falls back to the full parameter view. Avoid generated descriptions as permission text.
