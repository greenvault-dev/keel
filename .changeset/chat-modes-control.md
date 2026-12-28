---
"@keel-kit/chat-state": minor
"@keel-kit/chat-ui": minor
"@keel-kit/ui-contracts": minor
"@keel-kit/ui-web": minor
---

Show how freely the assistant may act and let the person change it. The composer has a mode control as soon as a session offers two modes. `ModePicker` places it elsewhere, and `chatModes` describes it for your own control. While a mode only counts from the next answer, a small line beside the control says so. A permission request that the policy answered no longer shows a card, unless it was refused and no tool row shows that. A plan that Claude asks to carry out is shown as text instead of as a tool's raw input. Its question says that the chat then leaves Plan, and its button says "Carry out". Details call an input redacted only when something was taken out, and `describeTool` returns that as `redacted`. `ToolPhrasing` accepts a second line for a question.

A menu can bring its own button, offer choices with a check mark and give an item a second line. A menu without a button, also inside a peek, is now visible where it is mounted. A composer takes controls in a row under the draft. On a phone the answers of a decision move to the next line together, and a long title of a foldable card starts at the edge instead of in the middle. The focus ring of the message field surrounds the whole composer.

A list anchored at its end keeps following when its last row shrinks. On a slow device a finished answer could stay below the visible part of the chat.
