---
"@keel-kit/report-ui": minor
---

Show the result of a task in the history, open it with a way back to the draft, compare it and restore it. It has a name of its own, no number and no approval. `resultName` supplies the name of its task. `ReportScope.carry` lets a report go on where the same version stood in another place, and typing that met someone else's change stays until it is used or discarded, also when the text leaves the screen.

`Draft.stored()` stores what was typed and still waits, and says whether that worked. After a lost connection the text is saved by itself once the host names the document again in `subscribe`, and the notice then speaks of the text and not only of the reading position.

**Suggest my text** works on the report as it is when it is pressed, also when it changed again after the conflict. One press is enough, even if the report changes again before the suggestion is stored. Text that the host refuses stays in the report and can be tried again or discarded. With `unsaved` on `ReportHost`, or as the last argument of `createDraft`, such text also survives a reload.
