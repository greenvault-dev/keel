# @keel-kit/chat-ui

## 0.1.0

### Minor Changes

- 5f98b55: A conversation shows less and says it in plain words. While the assistant works, one line such as "Running pnpm test…" changes its words in place, and the steps show with the answer. A question before an action shows what is asked, the facts and the answers. Add a reason opens a field, and Enter in it denies. Names and dividers that say nothing new are left out. The arrow keys lead through older messages, so Tab goes from a message to the message box in a few steps.
  
  - `ResultRow` shows something the assistant did, with your functions as its buttons. A product renderer gets it as its third argument, and `turnId` on a `ProductFold` keeps a late result with its answer.
  - Quote a message, or the words selected in it, into the draft.
  - The reading position stays when the chat is hidden or its store is replaced. A button leads to a new answer, and `showItem` to a message of your choice.
  - Give a tool `facts` and `running` in its `ToolPhrasing`. `createDraftStore` keeps drafts for an app with several chats.
  
  `ToolDescription` has `facts`, `more`, `tool` and `described` in place of `fields`, `parameters` and `raw`, and `ToolView` has no `subject`.
  
  A copy pack for the namespace `chat` needs a few changes. The typecheck names the new words.
  
  - Take out the words `send`, `sending`, `interrupt`, `running`, `toolDone`, `details`, `redactedInput`, `decision` and `invoke`.
  - `steps` is a plural with the number `{n}`, such as "3 steps".
  - The words for commands and files have no `{tool}` in them.
- 3ca28cd: Show how freely the assistant may act and let the person change it. The composer has a mode control as soon as a session offers two modes. `ModePicker` places it elsewhere, and `chatModes` describes it for your own control. While a mode only counts from the next answer, a small line beside the control says so. The line also says when a question that was open before the change still counts, and `chatModes` returns that as `openQuestion`. A permission request that the policy answered no longer shows a card, unless it was refused and no tool row shows that. A question that a new mode answered for the person says that the new mode allowed or denied it, and its row has `byNewMode`. A plan that Claude asks to carry out is shown as text instead of as a tool's raw input. Its question says that the chat then leaves Plan, and its button says "Carry out". Add a reason on the card opens a field for the reason of a denial. A question that was stopped says "Cancelled" once. `describeTool` returns `redacted` when something was taken out of the input. `ToolPhrasing` accepts a second line for a question.
  
  A menu can bring its own button, offer choices with a check mark and give an item a second line. A menu without a button, also inside a peek, is now visible where it is mounted. A composer takes controls in a row under the draft. On a phone the answers of a decision move to the next line together, and a long title of a foldable card starts at the edge instead of in the middle. The focus ring of the message field surrounds the whole composer.
  
  A list anchored at its end keeps following when its last row shrinks. On a slow device a finished answer could stay below the visible part of the chat.
- 7567f84: Add a streaming chat surface, request and thread controls, localized composer actions and image drafts. Expose renderer motion preferences and a shared Markdown and code binding.
- 1b31b90: A chat and a list of chats say how the last answer ended, and a person can go on from there.
  
  - `threadFacts`, `threadState` and `threadLine` in `chat-state/threads` give a list its one state and its words, such as "Correcting the figures · 2 of 4" or "Stopped · 2 of 4 done". `ThreadSummary` gains `ending`, `steps` and `continues`.
  - An answer that was stopped, was interrupted or met a limit ends with a quiet line and Continue. `ChatStore.continue` sends it once, however often it is pressed. At a limit the app passes `limitAction`.
  - A step that was cut off reads "Interrupted" until its result is known, and then as done or failed. "Cancelled" is left for a step that never ran.
  - A message that the assistant has not read yet says so and can be withdrawn. A withdrawn one leaves the conversation and its text returns to the draft, also when an answer is stopped. Drafts gain `returned`, and a draft store may have `stored`.
  - The composer has one button: Stop while the message box is empty, Send otherwise. Neither works right after the other, so a double tap does one thing. Meanwhile `paused` on the `Composer` shows it as unavailable, in its place and with its focus.
  - `beforeResponse` in `ChatOptions` runs before a person’s answer to a request goes out. A sentence from it keeps the answer back and the request open. With `{ reason, until }` the sentence goes away once `until` resolves.
  - An answer to a question that a lost connection kept back reads "Could not send" and no longer "Request declined".
  - `heldBack` in a `ToolFormat` gives a call that did nothing on purpose its own words, such as "Not sent" and the reason, in place of "Failed".
  - `useRequestFacts` in `ChatUiOptions` adds facts to an open question that its input does not say.
  - The reason why a step failed wraps, so all of it can be read.
  - `Message` takes `under`, a line below the bubble. `ResultRow` takes `onOpen`, which makes its title a button with the line under it, and `calls`, which makes that line stand out.
  - A `Button` with `expanded` opens and closes the Popover at its anchor, with a sign behind its label. In a Bar, words with such a button stand under the title at every width. `Progress` can be a `ring` as small as an icon, `KeyValue` has the size `sm`, and `LiveRegion` takes `short` and `calls`.
  
  A copy pack for the namespace `chat` needs the new words `working`, `stopped`, `limit`, `stepOf`, `stepsDone` and `continue`. `interrupted` now means an answer that broke off, and `queued` that the assistant has not read a message yet.
- 782384e: Change `endRequest` on an end-anchored virtual list to resume following the newest item. Chat uses the store's `localSendCount` to return to the latest message when sending a new prompt. Incoming messages and retries preserve the reading position. The guide documents the new list option.
- 943a6d7: Describe tool actions and scope in English and German across activity, requests and outcomes. Input that was taken out for safety reads "[redacted]".
- 92c6e73: Resume task conversations and structured reports, follow saved revisions to their source requests and decide on proposed changes individually. Undo and Redo cover typing, accepted suggestions and edits of the assistant in one history. Embed the editor, isolated preview or comparison independently. The web report editor uses optional ProseMirror peers.

### Patch Changes

- 7567f84: Separate prompt content from delivery feedback and retry actions.
- aeb9c9a: Include structured calls, the SQLite event log and the Android driver in the offline reference. Mark mobile rendering as under evaluation and document message layout choices for human and AI conversations.
- cda4090: Add npm keywords and describe the published package in the README.
- 68a0f80: Give rehearsal and pull request builds unique prerelease versions on each package’s release line. Verify the packed versions and integrity before use, and pin each package separately in consumer examples.
- 7bdc613: Review changed figures one place at a time. Split sentences stay together, copies have their own answers and an empty total stays listed. `claimPlaces` includes all ranges and numeric source IDs. Handle the new `reopen` command for Undo and send automatic confirmations with `by: "assistant"`. Tasks using `since` leave later author confirmations intact.
  
  The report notice and approval list show the figures to check. Hosts can use `onLeave` to check edited paragraphs and `isCorrecting` to defer a notice during a correction. Chat shows live facts in full before a decision.
- Updated dependencies [65e10cf]
- Updated dependencies [65e10cf]
- Updated dependencies [5469af0]
- Updated dependencies [2183668]
- Updated dependencies [aeb9c9a]
- Updated dependencies [5f98b55]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [f94b114]
- Updated dependencies [1b31b90]
- Updated dependencies [1b31b90]
- Updated dependencies [2183668]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [2183668]
- Updated dependencies [782384e]
- Updated dependencies [a221445]
- Updated dependencies [943a6d7]
- Updated dependencies [384e86d]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [68a0f80]
- Updated dependencies [f38e2bf]
- Updated dependencies [943a6d7]
- Updated dependencies [65e10cf]
- Updated dependencies [5f98b55]
- Updated dependencies [92c6e73]
- Updated dependencies [384e86d]
- Updated dependencies [5f98b55]
- Updated dependencies [5469af0]
- Updated dependencies [5f98b55]
- Updated dependencies [5f98b55]
- Updated dependencies [5469af0]
- Updated dependencies [7567f84]
- Updated dependencies [92c6e73]
  - @keel-kit/chat-state@0.1.0
  - @keel-kit/installable@0.1.0
  - @keel-kit/agent-contract@0.1.0
  - @keel-kit/ask@0.1.0
  - @keel-kit/ui-contracts@0.1.0
  - @keel-kit/event-log@0.1.0
  - @keel-kit/copy@0.1.0
  - @keel-kit/device@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/motion@0.1.0
