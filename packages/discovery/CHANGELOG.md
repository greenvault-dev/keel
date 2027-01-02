# @keel-kit/discovery

## 0.1.0

### Minor Changes

- 943a6d7: Add a browser-safe toolkit reference and the offline keel command for packages, APIs, components, examples and local adoption decisions.
- cda4090: Find packages by what they are for. Search answers a newcomer's words and returns nothing when Keel has no answer. The package index in llms.txt, the README, the plugin and the npm keywords comes from the package map.
- ec9d3ca: Find Swift and Compose transcript libraries and their setup examples in the offline reference. Native entries point to source directories and stay outside Node adoption checks.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.

### Patch Changes

- 3995de5: Preview a version for its audience, exclude hidden slides and private notes, and download editable documents and workbooks. A trusted host can fit static artwork before offline PDF printing.
- a407899: Identify conflicting records by author, distinguish named theme exports and show how to wait for visible content before capture.
  
  The guide explains which themes the playground uses and resets copy feedback when the displayed snippet changes.
- 782384e: Change `endRequest` on an end-anchored virtual list to resume following the newest item. Chat uses the store's `localSendCount` to return to the latest message when sending a new prompt. Incoming messages and retries preserve the reading position. The guide documents the new list option.
- 22e283b: Explain version retention in Theme Studio with an optional save notice. Accept an explicit empty release age exclusion list while enforcing the installed delay. Refresh adoption and export guidance.
- 3345d9b: Review real journeys across builds and worktrees with a local coverage dashboard, immutable evidence and linked finding rechecks.
- f685b80: Score a rubric and evaluate its gate, or classify text with a fail-closed verdict. Both operations use the structured caller and its configured model budget. Document the checks that separate a local rehearsal from publication, consumer switches and scheduled updates.
- aeb9c9a: Include structured calls, the SQLite event log and the Android driver in the offline reference. Mark mobile rendering as under evaluation and document message layout choices for human and AI conversations.
- cda4090: Add npm keywords and describe the published package in the README.
- 359bc80: Start a standalone presentation and revise selected slides in chat. For linked work, inspect saved sources and changed calculations, then choose which draft values, words, notes and charts to refresh.
- 0c6ce8e: Create an editable presentation tied to a saved report revision. The browser entry offers an outline, slide editor, suggestion review and rehearsal with a separate audience view. Speaker notes stay with the author when a slide is revised or restored.
- 7bdc613: Review changed figures one place at a time. Split sentences stay together, copies have their own answers and an empty total stays listed. `claimPlaces` includes all ranges and numeric source IDs. Handle the new `reopen` command for Undo and send automatic confirmations with `by: "assistant"`. Tasks using `since` leave later author confirmations intact.
  
  The report notice and approval list show the figures to check. Hosts can use `onLeave` to check edited paragraphs and `isCorrecting` to defer a notice during a correction. Chat shows live facts in full before a decision.
- 92c6e73: Resume task conversations and structured reports, follow saved revisions to their source requests and decide on proposed changes individually. Undo and Redo cover typing, accepted suggestions and edits of the assistant in one history. Embed the editor, isolated preview or comparison independently. The web report editor uses optional ProseMirror peers.
- 11ddca3: Add keel-pg-run for local suites that share a pinned Postgres server across worktrees. It hands each command the selected port and admin URL and stops the server after the last holder exits, preserving the container and data.
- 9e37439: Review peer catalogues together, distinguish evidence from decisions, import linked actions and export a filterable offline dashboard with optional local images.
- bf31bc9: Compare selected areas, journeys and interactions using independent reference catalogues, dated evidence and linked decisions in the local dashboard.
- ba134af: Edit a single-sheet workbook, inspect formulas and compare chart scales. Cell and range changes share report revisions, proposals and selective undo. The optional browser entry exposes a grid, formula bar and chart that can be placed independently.
- 92c6e73: Preserve unrelated edits when handling competing changes and keep individual decisions reversible through later typing. Share browser reload protection through installable and expose the document library independently.
- 92c6e73: Keep undo data, pending targets and comment anchors with each saved revision. Require a new target for displaced insertions, keep comment anchors consistent across input methods and explain how to resolve inconsistent claims before approval.
- Updated dependencies [3ca28cd]
- Updated dependencies [7567f84]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [1b31b90]
- Updated dependencies [782384e]
- Updated dependencies [943a6d7]
- Updated dependencies [22e283b]
- Updated dependencies [cda4090]
- Updated dependencies [65e10cf]
- Updated dependencies [5f98b55]
- Updated dependencies [92c6e73]
- Updated dependencies [5f98b55]
- Updated dependencies [68a0f80]
- Updated dependencies [5469af0]
- Updated dependencies [7567f84]
- Updated dependencies [92c6e73]
  - @keel-kit/ui-contracts@0.1.0
  - @keel-kit/consumer-check@0.1.0
