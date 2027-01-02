# @keel-kit/ui-contracts

## 0.1.0

### Minor Changes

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
- 943a6d7: Expose the web frame scheduler and catalogue preview helpers.
- 65e10cf: Expose shell layout, composer focus and empty search results. Give renderer tests controls for transient states and list drift.
- 5f98b55: **Register `uiCopy` from ui-contracts with your CopyProvider.** It holds the renderer's own words, such as Close, Send and Copy, in English and German. UiProvider throws without it. A Composer no longer takes `sendLabel` and `stopLabel`. Its words are `send`, `queue` and `stop` of `uiCopy`.
  
  Menus work the same everywhere. Give a Menu `children`, and one set of commands opens by right-click, by keyboard, from a More button and as a sheet on a phone. Text fields, links, images and selected text bring their own commands. `menuPolicy` on UiProvider changes the menus that name their `surface`. Groups in a menu have no headings any more. The `section` of an item is the name of its group, and a line separates two groups.
  
  - A Sheet is a dialog in the middle of a wide screen, or stands beside the page with `placement="side"`. `actions` keeps its buttons in view. Sheets and drawers have a close button and give the focus back.
  - The keyboard focus stays near when its control goes away. In a pane it goes to the text or the message box.
  - A side sheet that has room beside the content of a Page is a part of that page and no dialog, so Tab goes on to the rest of the page.
  - `initialFocus="none"` on a Popover leaves the caret in the text beside it. In a low window a Popover takes the side with more room and scrolls inside. It stays in view when its anchor is scrolled away.
  - A toast stands on one line and covers no layer, composer or control in focus. With an action it stays 10 seconds, and Tab reaches it from an open dialog. On a phone it stays at the bottom, on top of an open sheet. Its time stands still while a layer covers its place. `show` of `useNotices` returns a function that takes it away.
  - `maxLength` on a Field keeps and tells the most characters it takes. A field that opens with a value selects it.
  - A Notice with `placement="page"` lies over the bottom edge of its page and moves nothing. One shows at a time, the last that came, and no button comes under a pointer that has just pressed another. On a low page it has two lines and waits for an open card. In a narrow pane two actions stand under its text. Its buttons are always in view.
  - VirtualList has `tabFrom`, `skip`, `jump` and `showItem` for long lists. A question that is higher than the list is shown from its beginning. `useNarrow` tells whether the bar around has two lines, `useTouch` whether a finger points, and `other` gives a Notice a second action. Drawer takes `trailing` beside its title. Card, Field, Segmented, Stack, Inline, Inset, Page, Message and Tag have small new options.
  - `defineRegistry` keeps the literal types without `as const`.
  - A document from a URL is shown only when `trustDocument` on UiProvider accepts it.
  - `expanded` on a decision's option is not offered any more, nor `destructive` on a Notice. The `show` event of `noticeReducer` and `NOTICE_MS` have `action` in its place.
- 92c6e73: Resume task conversations and structured reports, follow saved revisions to their source requests and decide on proposed changes individually. Undo and Redo cover typing, accepted suggestions and edits of the assistant in one history. Embed the editor, isolated preview or comparison independently. The web report editor uses optional ProseMirror peers.
- 5f98b55: Browser Back closes the open sheet, drawer, menu or popover first and keeps the page and its history. Spread `shell.useProviderProps()` on UiProvider to get this. For a layer you draw yourself, call `ui.useLayer`.
  
  The shell can put the page or the chat in the main pane, on either side. The main pane is never the narrower one, and Tab follows the screen. `paneWidths` sets how wide each may be, `dividerLabel` names the divider between them, `usePanel` gives the same to a frame of your own, and `PageBoundary` keeps a failure inside its pane.
  
  `Layer`, `LayerHost` and `LAYER_KINDS` come from ui-contracts, without the kind `aside`. `PANE_WIDTHS` there takes the place of `DOCK_WIDTH`, and `ui.useLayer` that of `useLayer` of the shell.
- 5469af0: Consent keys distinguish actions from nouns such as `approvals`. Use `consent: true` for consent actions under any key.
  
  First release of ui-contracts: the ids and typed contract of every primitive, the recipe values with their schemas, the rounded and ledger presets and the change log, recipe attributes, the project registry with its rules, the neutral props of every primitive, the composer's Return table, the headless reducers for the sheet stack, the open row, the toast slot and roving focus, a row's accessible name, the catalogue for agents in `./catalogue`, specimens in `./specimens`, the renderer-harness types, and the kits of its seven seams under `./testing`.
  
  Each primitive's events now name the callback prop that reports them (`eventProp`, `EVENT_PROPS`): Link takes `onPeek`, Press `onCancel`, Row `onSwipeOpen` and `onSwipeClose`, a notice's `onDismiss` gets the reason, Row reports `expand` and Composer `change`, Sheet's event is `minimize-change`, and Bar has no events. A row says which of its toggle actions are on with `toggled` (`ToggleOf<R>`, `actionFace`), and `defineRegistry` refuses a toggle without an `inverseLabel`, at compile time too. A compile error for an icon outside the set names that field alone, and a bare-string or empty label gets its own message. The catalogue writes every named type out and adds the registry's shape and rules, each event's prop, a glossary of its fields and what each capability and content module is. `roving` takes an index the list shrank under, `noticeReducer` refuses an unknown hold and never keeps more time than its timer started with, `sheetLayerReducer` moves focus when a re-rank changes the top and refuses an unknown kind, a key such as `perm.allow` or `allowonce` reads as consent, `recipeAttributeName` keeps acronyms whole, and a count that is not a finite number leaves a row's name like a bad time. The exported tables are frozen. Specimens export `SPECIMEN_NOW` and say how the harness reaches each state (`HARNESS_STEPS`). The fakes refuse a material outside the set, a bad viewport length and a non-boolean `fail`.
  
  A row's accessible name joins its parts with the Formatter's `"unit"` list, the way its locale lists facts: "Groceries, Syncing, 3 items" in English.
  
  The catalogue (format 2) gives a primitive whose props depend on its axis value its `members`: a field's `options` belong to kind select alone, its `value` is a string or, for tags, a list, and `onInput` and `onSubmit` go with text and multiline. Its type texts quote every literal (`"sm" | "md"`), and `IconSet` lists its glyphs. `RECIPE_SCHEMAS` is frozen like every other table. `eventProp` refuses a primitive or event outside the contracts instead of inventing a prop name. `defineRegistry` refuses a message label with an empty `ns` or `key`, and a label that is both a message and data; consent keys also count inflected and negated (`approved`, `disallow`). `rowActions` gives each action its `key`. `SHEET_RANK`'s non-confirm rank is named `base`, so it no longer reads as a sheet kind. The reducers refuse a missing state or event, an empty or non-string id, and `openRowReducer` a side outside lead and trail, with InvariantError. `themeChoiceSchema` reads a stored ThemeChoice. The preference-store kit checks that back-to-back saves end on the last, and `fakeMaterialHost` refuses a second live handle under an id in use. The message specimens head each speaker's message with that speaker's label.
  
  `openRowReducer` and the catalogue take the sides from motion's `SWIPE_SIDES`.
  
  `defineRegistry` returns the registry frozen (all but the icon set), so it cannot be changed past its rules, and refuses a DataLabel without a letter or digit (`"..."`, `"—"`). Consent keys also count prefixed (`reapprove`, `preapprove`, `autoapprove`); `allowList` and `alwaysOnTop` no longer read as consent, since "always" counts only beside consent or scope words. The reducers refuse a flag that is not a boolean (`dismissible`, `action`, `armed`, `on`, `wrap`), a sheet `source` that is not an AnchorRef, a state they did not make, and `roving` an orientation, dir or `disabled` list outside its shape; `ROVING_ORIENTATIONS` lists the orientations. A recipe change log entry of an unknown kind or missing a field (`to` for `replacement`) is reported as malformed. `isConsentKey` and `stateEntry` throw InvariantError on input that is not a key or a state reference, and every error names the function that threw it. The row specimens leave out the swipe states a sample row kind cannot reach (`forbiddenPairs("row")`): a kind without actions never opens, and one whose edges confirm or open the menu never arms or leaves.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 7567f84: Keep phone shells and opt-in full-screen provider frames aligned with the visual viewport when the keyboard pans a focused field into view.
- 92c6e73: Preserve unrelated edits when handling competing changes and keep individual decisions reversible through later typing. Share browser reload protection through installable and expose the document library independently.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [5f98b55]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [e4f6a43]
- Updated dependencies [0279e78]
  - @keel-kit/base@0.1.0
  - @keel-kit/copy@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/icons@0.1.0
  - @keel-kit/motion@0.1.0
  - @keel-kit/tokens@0.1.0
