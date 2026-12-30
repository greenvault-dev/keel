---
"@keel-kit/chat-state": minor
"@keel-kit/chat-ui": minor
"@keel-kit/ui-contracts": minor
"@keel-kit/ui-web": minor
---

A chat and a list of chats say how the last answer ended, and a person can go on from there.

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
