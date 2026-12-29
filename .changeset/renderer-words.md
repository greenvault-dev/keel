---
"@keel-kit/ui-contracts": minor
"@keel-kit/ui-web": minor
---

**Register `uiCopy` from ui-contracts with your CopyProvider.** It holds the renderer's own words, such as Close, Send and Copy, in English and German. UiProvider throws without it. A Composer no longer takes `sendLabel` and `stopLabel`. Its words are `send`, `queue` and `stop` of `uiCopy`.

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
