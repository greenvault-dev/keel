---
"@keel-kit/ui-web": patch
---

Report the viewport only when it changed. Each focus change laid the page out again, which could move a control away under a press. A tag in a stack keeps its own width.
