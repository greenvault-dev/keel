---
"@keel-kit/documents": minor
"@keel-kit/report-ui": minor
"@keel-kit/chat-ui": patch
"@keel-kit/discovery": patch
---

Review changed figures one place at a time. Split sentences stay together, copies have their own answers and an empty total stays listed. `claimPlaces` includes all ranges and numeric source IDs. Handle the new `reopen` command for Undo and send automatic confirmations with `by: "assistant"`. Tasks using `since` leave later author confirmations intact.

The report notice and approval list show the figures to check. Hosts can use `onLeave` to check edited paragraphs and `isCorrecting` to defer a notice during a correction. Chat shows live facts in full before a decision.
