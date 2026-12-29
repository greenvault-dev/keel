---
"@keel-kit/chat-ui": minor
"@keel-kit/chat-state": minor
---

A conversation shows less and says it in plain words. While the assistant works, one line such as "Running pnpm test…" changes its words in place, and the steps show with the answer. A question before an action shows what is asked, the facts and the answers. Add a reason opens a field, and Enter in it denies. Names and dividers that say nothing new are left out. The arrow keys lead through older messages, so Tab goes from a message to the message box in a few steps.

- `ResultRow` shows something the assistant did, with your functions as its buttons. A product renderer gets it as its third argument, and `turnId` on a `ProductFold` keeps a late result with its answer.
- Quote a message, or the words selected in it, into the draft.
- The reading position stays when the chat is hidden or its store is replaced. A button leads to a new answer, and `showItem` to a message of your choice.
- Give a tool `facts` and `running` in its `ToolPhrasing`. `createDraftStore` keeps drafts for an app with several chats.

`ToolDescription` has `facts`, `more`, `tool` and `described` in place of `fields`, `parameters` and `raw`, and `ToolView` has no `subject`.

A copy pack for the namespace `chat` needs a few changes. The typecheck names the new words.

- Take out the words `send`, `sending`, `interrupt`, `running`, `toolDone`, `details`, `redactedInput`, `decision` and `invoke`.
- `steps` is a plural with the number `{n}`, such as "3 steps".
- The words for commands and files have no `{tool}` in them.
