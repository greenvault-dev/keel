# @keel-kit/ui-contracts

## Purpose

The single owner of every primitive's typed contract: ids, closed variants, sizes and states, neutral props and the registry types that use copy's Label. Renderers implement these contracts and the theme fills them; neither defines its own. It also owns the seams a renderer reaches the platform through, with their conformance kits.

## Install

```sh
pnpm add --save-exact @keel-kit/ui-contracts@<version>
```

Name the exact version: a bare install takes the `latest` tag, which may be an older build, and a prerelease never
matches a version range.

Peers: `@keel-kit/tokens`, `@keel-kit/icons`, `@keel-kit/copy`, `@keel-kit/motion`, `@keel-kit/base`, `@keel-kit/result` and `zod`; `@keel-kit/contract-kit` for `./testing` only. With the ones an app imports itself (a registry needs `defineIcons` from icons, labels come from copy):

```sh
pnpm add --save-exact @keel-kit/ui-contracts@<version> @keel-kit/tokens @keel-kit/icons @keel-kit/copy @keel-kit/motion @keel-kit/base @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # for ./testing
```

Use `@keel-kit/ui-web` for React components, `@keel-kit/theme` for theme documents and `@keel-kit/ui-conformance` for renderer tests. `ShellFrameProps` describes the layout adapter that keeps a dock mounted across modes. Search accepts `empty` for a completed query with no results. Composer calls `focusRef` with its focus function and clears it with `null` on release.

To read the catalogue as JSON without writing a script:

```sh
node --input-type=module -e 'import { catalogue } from "@keel-kit/ui-contracts/catalogue"; console.log(JSON.stringify(catalogue(), null, 2))' > catalogue.json
```

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/ui-contracts` | neutral | Primitive ids, contracts, variants, sizes and states, recipe schemas, neutral props, the registry types, the reducers |
| `@keel-kit/ui-contracts/catalogue` | neutral | catalogue(): the contract catalogue as JSON for agents |
| `@keel-kit/ui-contracts/specimens` | neutral | SPECIMENS: every variant and state of every primitive |
| `@keel-kit/ui-contracts/testing` | neutral | the contracts of the seven seams and their describe functions |
| `@keel-kit/ui-contracts/testing/harness` | neutral | the renderer-harness types |
| `@keel-kit/ui-contracts/testing/viewport` | neutral | the fake viewport |
| `@keel-kit/ui-contracts/testing/preference-store` | neutral | memoryPreferenceStore |
| `@keel-kit/ui-contracts/testing/preference-source` | neutral | the fake preference source |
| `@keel-kit/ui-contracts/testing/material-host` | neutral | the fake material host |
| `@keel-kit/ui-contracts/testing/font-source` | neutral | the fake font source |
| `@keel-kit/ui-contracts/testing/scroll-memory` | neutral | the memory scroll memory |
| `@keel-kit/ui-contracts/testing/highlighter` | neutral | recordingHighlighter |

### Root

```ts
// ids and axes
PRIMITIVE_IDS, PrimitiveId, isPrimitiveId(value)   // 52 ids, persisted
CONTENT_IDS, ContentId                              // markdown, terminal, editor: lazy modules outside recipes
FORMS, Form; POINTER_KINDS, PointerKind; HIT_MIN    // { coarse: 44, fine: 24 } px
ARIA_ROLES, AriaRole; CAPABILITIES, Capability; TIERS, Tier; REGISTRY_AXES, RegistryAxis

// contracts
interface ContractData { summary; roles; axis; variants; registry; sizes; states; events; capabilities; tier }
CONTRACTS                                           // total over PrimitiveId, every list a literal tuple; frozen
Variant<P>, Size<P>, State<P>, PrimitiveEvent<P>, Role<P>, AnchorablePrimitive
eventProp(id, event)                                // the callback prop that reports an event: "long-press" is onLongPress,
                                                    // a section's "action" is action.onPress, a notice's "timeout" onDismiss;
                                                    // throws on a primitive or event outside CONTRACTS. Use it for every event
EVENT_PROPS                                         // only the exceptions eventProp applies (section, empty-state, notice);
                                                    // EVENT_PROPS.row is undefined: row events follow the onEvent rule

// recipes
RECIPE_VALUES                                       // primitive -> param -> closed values (the one table)
RecipeParams, RecipeParam<P>, RecipeShape<P>, RecipeSchemas
RECIPE_SCHEMAS                                      // a strict zod object per primitive, built from RECIPE_VALUES; the table is
                                                    // frozen, the zod schemas in it are not (zod caches on them): derive, never assign
RECIPE_PRESETS.rounded, RECIPE_PRESETS.ledger
RECIPE_CHANGES, RecipeChange, RecipeLog, RecipeValueTable  // value, param and primitive retirements (an entry below);
                                                    // a malformed entry throws, naming the fields its kind takes
recipeReplacement(id, param, value, log?)           // the current value a retired one moves to
recipeParamReplacement(id, param, log?), recipePrimitiveReplacement(id, log?)  // moved to, or null: dropped
recipeAttributes(id, params)                        // { "data-selected-style": "ink", ... }; throws on a bad param
recipeAttributeName(param), isRecipeValue(id, param, value), RESERVED_RECIPE_PARAMS

// registry
UiRegistry<I, A, K, S>, RowAction, KeyedRowAction<R>, RowKindSpec, StateEntry, SpeakerSpec, RegistryShape<R>, CheckedRegistry<R>
ACTION_COMMITS, ACTION_REVERSALS, EDGE_REVERSALS, ACTION_TONES, STATE_ACTIVITIES, SPEAKER_ALIGNS, MAX_ACTIONS_PER_SIDE
CONSENT_WORDS, isConsentKey(key)                    // RowAction.consent marks consent; a key that reads as consent does too:
                                                    // inflected, negated or prefixed (approved, disallow, reapprove); not
                                                    // "allowList" (a list) or "alwaysOnTop" ("always" counts only beside
                                                    // consent or scope words, as in "always" or "alwaysOnce")
IconOf<R>, ActionOf<R>, ToggleOf<R>, RowKindOf<R>, SpeakerOf<R>, StateDomainOf<R>, StateValueOf<R, D>, StateRef<R>
defineRegistry(r)                                   // checks the rules, keeps the literal types, returns it frozen (see below)
rowActions(r, kind)                                 // { leading, trailing }: KeyedRowAction[], edge first, each with its key
edgeArms(rowActions(r, kind).leading)               // takes a side's resolved actions: does a full swipe commit its edge one?
rowMenuActions(r, kind)                             // the keys a row's menu offers
actionFace(action, on)                              // { label, icon }: a toggle that is on shows its inverse ones

// neutral props
AnchorRef, anchorRef(id); EntityColor, parseEntityColor(value)   // also reads a stored { hex } or { series } back
PrimitiveProps<R, N>, PrimitiveComponents<R, N>, ComponentName<P>
TextProps, PageProps, RowProps, SheetProps, VirtualListProps<T, N>, ... (one per primitive)
SEND_KEYS, SendKey
LAYOUT_ALIGNS, DELTA_TONES, PRESENCES, SHEET_INITIAL_FOCUSES, SHEET_PLACEMENTS, POPOVER_ALIGNS, MENU_PLACEMENTS,
MENU_LAYOUTS, MENU_MORE, DECISION_ROLES,
VIRTUAL_LIST_HOSTS, COLUMN_ALIGNS, SORT_DIRECTIONS, KEY_MODIFIERS   // the props' own closed sets, with their types

// the shell frame
ShellFrameProps, ShellPanel, dockOnLeft(panel)
ShellDivider { label, min, max, onResize(width), onReset? }   // the frame draws it and limits it to the space there is
PaneRange { min, max, initial }, PANE_WIDTHS                  // px; the range of a page and of a dock that name none

// menus, and the words a renderer shows on its own
MENU_SECTIONS, TEXT_SURFACES                                  // the menu sections and text surfaces with a fixed name
orderMenu(items), menuGroups(items)                           // in the order of MENU_SECTIONS; split where a line goes
textMenuCommands(target, effects)                             // the ready commands for text, a link and an image
linkMenuCommands(url, effects), imageMenuCommands(url, effects)
uiCopy, UiWord, uiWord(key)                                   // the few words a renderer shows on its own, English and German

// what lies over the page
LAYER_KINDS, LayerKind, Layer         // { id, kind, rank?, sheetKind?, dismissible?, dismiss() }
LayerHost                             // register(layer) returns a Cancel; dismiss() closes the top layer. app-shell's
                                      // createLayerHost makes one, and a renderer registers what it opens

// the composer's Return
RETURN_ACTIONS, RETURN_MODIFIERS, RETURN_KEYBOARDS, RETURN_COMPOSITIONS, RETURN_CARETS   // its closed sets, with their types
COMPOSER_RETURN: ReturnTable          // composition x send key x keyboard x modifier x caret -> send | newline | ignore
composerReturn(c: ReturnContext)      // { composition, sendKey, keyboard: touch | hardware, modifier, caret: text | block }
returnModifier(keydown)               // mod (meta or ctrl) wins, then shift, then alt

// headless reducers: (state, event) -> { state, effects }; none reads a clock
sheetLayerReducer, SHEET_LAYERS_EMPTY, topSheet, sheetScrimOwner      // the sheet stack in one surface
compareSheetLayers(a, b), sheetRank(kind, rank?), SHEET_RANK           // rank, then opening order; SHEET_RANK is
                                                                       // { base: 0, confirm: 1 }: ranks, not sheet kinds
openRowReducer, OPEN_ROW_NONE                                          // one swiped-open row at a time
noticeReducer, NOTICE_NONE, NOTICE_MS, NOTICE_HOLDS                    // one toast; 5 s, 10 s with an action
NOTICE_DISMISS_REASONS, NoticeDismissReason                            // evicted | timeout | person
roving({ index, disabled, key, orientation, wrap, dir? })              // the index an arrow, Home or End moves to;
                                                                       // an index past the end (the list shrank) is fine
ROVING_ORIENTATIONS, RovingOrientation                                 // horizontal | vertical | both
// each reducer throws InvariantError on a state that is not one it made (start from its empty state), an event that
// is not an object, an unknown event type, an id that is not a non-empty string, a flag that is not a boolean
// (dismissible, action, armed, wrap: "false" from loose data is refused, not read as true), a sheet source that
// is not an AnchorRef, or a value outside its closed sets (a side, a sheet kind, a hold, an orientation)

// accessible names
rowAccessibleName(text, formatter, title, state?, facts?)   // parts joined by the Formatter's "unit" list, as the
                                                            // locale lists facts (no word in English, "und" in German)
rowNameParts(formatter, registry, { lead, facts, trail }, timeStyle?), stateEntry(registry, ref)

// seams
Preferences, PreferenceSource, ThemeChoice, PreferenceStore, Insets, Viewport, ViewportSource,
MaterialHandle, MaterialHost, FontSource, ScrollMemory, Highlighter
themeChoiceSchema                     // reads a stored ThemeChoice; a PreferenceStore's load parses with it
memoryScrollMemory({ limit? })        // a renderer's default ScrollMemory; keeps the SCROLL_MEMORY_LIMIT (500) newest keys
```

`N` is the renderer's node type (ReactNode in the React renderers); the package imports no UI library.

Every error names the function that threw it (`noticeReducer: ...`, `sheetRank: ...`); defineRegistry's start
with `registry:`.

`defineRegistry` checks a registry twice. The compiler refuses what the shape alone shows: a row kind naming an
unknown action, an icon or glyph outside the set, a toggle without an `inverseLabel`. The rest throws
InvariantError when the module that calls it loads: more than three actions on a side (MAX_ACTIONS_PER_SIDE), an action twice in a kind,
consent on a row kind, an irreversible edge action, a duplicate state code, a label without words in it (a
DataLabel needs a letter or digit: `"..."` and `"—"` are refused). Call it at module top level, so a broken registry
fails at import, in tests too. The literal types stay without `as const`, so the keys of your actions and states are
checked wherever you use them. It returns the table it was given, frozen deeply except the icon set (icons freezes
its own), so build the whole table before the call; pushing onto a side afterwards throws a TypeError.
Every exported table is frozen: sort or extend a copy (`[...CONTRACTS.row.states].sort()`), never the table.
A primitive's `events` are what it reports to its owner, each through the callback prop `eventProp(id, event)`
names. A row says which of its toggle actions are on with `toggled` (`toggled: ["pin"]` shows Unpin). `toggled` is
typed `ToggleOf<R>[]`, the registry's toggle keys only (`never[]` when it has none); a renderer that tests any
action against it widens it first: `new Set<string>(p.toggled ?? []).has(action.key)`.
Every word a primitive shows is a copy `Label`; the only bare strings in props are addresses, values and keys.
A registry-driven axis (a row's kind, a status mark's domain, a message's speaker) has no variants in
CONTRACTS: its values are the registry's keys, typed through `PrimitiveProps<R>`.

```ts
const registry = defineRegistry({ icons, actions: { pin: {...} }, rowKinds: { item: { leading: ["pin"], trailing: [] } },
  states: {}, speakers: {} });
recipeAttributes("chip", RECIPE_PRESETS.ledger.chip);   // { "data-shape": "square", "data-selected-style": "ink" }
// a change log entry: the retired value names the current one it moves to under `replacement`
const changes: RecipeChange[] = [
  { since: "2.0.0", primitive: "chip", param: "shape", kind: "retired", value: "capsule", replacement: "pill" },
];
recipeReplacement("chip", "shape", "capsule", { changes, values: RECIPE_VALUES });   // "pill"
```

### Subpaths

```ts
// ./specimens
SAMPLE_REGISTRY, SampleRegistry, SampleProps, SpecimenSlot, Specimen<P>, AnySpecimen, SpecimenDrive
SPECIMENS            // each variant (or registry key) in each state, and each size; drive "harness" for states props cannot reach,
                     // with `how` saying how the harness reaches it. A row kind gets a swipe state only where its
                     // actions reach it: open needs an action, armed an edge that arms, leaving an arming remove edge
HARNESS_STEPS, harnessStep(id, state)   // those steps, by state or by `id:state`
SPECIMEN_NOW         // the instant every specimen time is written at; set a fake clock here for stable words
axisValues(id)       // a primitive's variants, or the sample registry's keys on a registry-driven axis
baseState(id), forbiddenPairs(id)   // the state variant and size specimens start from; the variant:state pairs left out

// ./catalogue
catalogue(): CatalogueJson   // contracts, recipe values and presets, every prop with its type and doc, each event with
                             // its prop, every named type written out, the registry's shape and rules, a glossary
                             // of the entry fields (tier, capabilities, events, ...), specimen names
                             // Where props depend on the axis value (a field's kind), `members` lists the props each
                             // group of values adds: a select field's options, a tags field's string[] value.
                             // Type texts are TypeScript: a quoted string is a literal, a bare name a type.
                             // `primitives` is an array of entries, each with its `id`, not a map by id.
                             // There is no runtime schema for props (RECIPE_SCHEMAS covers recipes): a JSON
                             // producer checks them with the compiler, and some props are not JSON at all (a
                             // count fact's label is a function, children are renderer nodes).

// ./testing
viewportContract, preferenceSourceContract, preferenceStoreContract, materialHostContract, fontSourceContract,
scrollMemoryContract, highlighterContract, and describe<Seam>Conformance(make, api, o?) for each
ViewportSubject, PreferenceSourceSubject, PreferenceStoreSubject, MaterialHostSubject, FontSourceSubject,
HighlighterSubject

// ./testing/<seam>
fakeViewport(init?), VIEWPORT_DEFAULT, FakeViewport                          // ./testing/viewport
fakePreferenceSource(init?), PREFERENCES_DEFAULT, FakePreferenceSource       // ./testing/preference-source
memoryPreferenceStore(init?), MemoryPreferenceStore (corrupt(), fail(on: boolean)) // ./testing/preference-store
fakeMaterialHost({ frostBudget? }), FakeMaterialHost, MaterialRegistration   // ./testing/material-host
memoryFontSource(), MemoryFontSource                                         // ./testing/font-source
memoryScrollMemory()                                                         // ./testing/scroll-memory
recordingHighlighter({ clock? }), RecordingHighlighter, HighlighterCall      // ./testing/highlighter

// ./testing/harness (types only)
AccessibleNode, PointerSample, PointerTrace, RenderedSpecimen, HarnessContext, RendererHarness<R>
```

```ts
composerReturn({ composition: "idle", sendKey: "return", keyboard: "touch", modifier: "none", caret: "text" }); // "newline"
const step = noticeReducer(NOTICE_NONE, { type: "show", id: "archived", now: clock.now(), action: true });
// step.effects: [{ type: "timer", id: "archived", ms: 10000, timer: 1 }]; the renderer schedules it on its Clock
// and, when it fires, dispatches { type: "timeout", id: "archived", timer: 1 }. Over a shown toast, the same
// show first gives cancel-timer and an evicted dismiss for it.
```

## Seams

- **ViewportSource** (`viewport`): calls back at once with the current viewport (height, keyboard, safe insets,
  corner radius), then on each change.
- **PreferenceSource** (`preference-source`): the platform's scheme, reduced motion and transparency, contrast and
  pointer; subscribe never calls back at once.
- **PreferenceStore** (`preference-store`): the person's ThemeChoice; load resolves null for nothing or unreadable
  data, and neither load nor save rejects, also when the storage underneath fails. Saves made back to back
  without waiting end on the last one, so a store that writes asynchronously queues them. Its subject supplies
  `corrupt()` and `failStorage()`; the fake's own switch for the latter is `fail(true)` and `fail(false)`.
- **MaterialHost** (`material-host`): grants each registered surface a material through its handle's `apply`, at
  once and on every change, never richer than asked (solid, hairline, frost, plainest first); past its frost
  budget a host may grant either plainer material, and the fake grants hairline. A cancelled handle hears nothing
  more. A handle's id is unique among the live registrations: two open instances of one sheet need two ids, and
  the fake refuses a second live handle under an id in use. Its subject supplies
  `plainer()` (reduced transparency turned on: every live handle goes solid) and `frostBudget` (a number, or
  null): past the budget the lowest priority falls back first and gets frost back when a surface leaves.
- **FontSource** (`font-source`): loads a theme's faces and never rejects; `links` names files to preload. A
  source without `links` skips the links case with a reason in `RunOptions.skip`, or that case fails.
- **ScrollMemory** (`scroll-memory`): offsets by a Page's restoreKey; a non-finite offset is not stored.
  `memoryScrollMemory` keeps the most recently used keys up to its limit.
- **Highlighter** (`highlighter`): sets an anchor's "highlight" state for a time on the injected clock, restarting it
  on a repeat, and never throws on an anchor that is gone.

Each has its contract and `describe<Seam>Conformance` in `./testing` and its fake in `./testing/<seam>`.
- Pass UiRegistry to `createUi` from `@keel-kit/ui-web`. Formatter comes from copy and Clock from base.

## Testing

Type tests check that every variant, size, state and recipe param is a closed literal union, that CONTRACTS,
RECIPE_VALUES, RECIPE_SCHEMAS, RecipeParams and PrimitiveProps are total over the primitive ids, and that no
prop shown as words is a bare string. Registry fixtures accept a legal table and reject each rule from an untyped
caller, each with its own message. `test/snapshots/recipe-values.snap` holds the recipe values last published: a
value, param or primitive removed since then must have a RECIPE_CHANGES entry naming its replacement or its drop,
every replacement must land on a current name, and the snapshot is updated with `KEEL_SNAPSHOT_UPDATE=1` after
review (never in CI). The Return table is pinned cell by cell, with the rules that
it never sends while an input method composes or on a bare Return from a touch keyboard. Reducer fixtures cover
the top-only Escape and scrim, focus return, one open row, toast eviction, the paused and armed timer, a late
timeout of an earlier timer, the person's dismissal, an unknown hold and a clock stepping back, a re-rank that
changes the top sheet, and roving keys, also from an index the list shrank under. SPECIMENS are checked to cover
every variant × state pair and every size, to set the variant, registry key and size props they name, to change
the props for every state the props reach, and to drive through the harness every state no prop can reach, each
with its `how`. `test/snapshots/catalogue.snap` pins `catalogue()`; its axis, size and role type texts are checked
against CONTRACTS, every type name in it is defined in its `types`, and every event reaches a callback prop and
every callback prop is an event; every literal is quoted, and every specimen gives exactly the props its member
takes. `test/frozen.test.ts` checks that the exported tables refuse in-place changes. Each seam's contract runs against its fake (`test/seams.contract.test.ts`), and
`test/contract-teeth.test.ts` shows each contract failing a broken implementation; a renderer runs the same
contracts against its real seams with `describe<Seam>Conformance`.

## Lessons

- Totality is checked by the compiler: every table is a literal `as const` object checked by `satisfies` over the
  id set, and the type tests compare the key sets with `PrimitiveId`.
- One literal table per fact. The recipe values are written once; the params type, the zod schemas and the data
  attributes are derived from it, so a schema can never disagree with the values a renderer stamps.
- Values another package owns are imported, never copied: press kinds and swipe action shapes and sheet detents
  from motion, text and shape roles from tokens.
- A recipe param never repeats a fact the theme owns elsewhere: icon stroke, surface materials, label case, fact
  face and the state word or code column are theme picks, not recipe params.
- Product words became registry keys: row kinds, state domains and speakers are the project's, so the contracts
  stay brand-free.
- Consent is never a swipe: `defineRegistry` refuses an action marked `consent`, or one whose key reads as
  consent, on every row kind. A key splits at camel case and at anything that is not a letter (`perm.allow`,
  `allow:once`, `allow2`), and consent and scope words run together count (`allowonce`). A word list alone misses
  keys like `grant`. Nouns such as `approval`, `approvals` and `denial` return false. Mark any action that gives or refuses consent with `consent: true`, including one under a noun key.
- A table typed `readonly` is still mutable from JavaScript: the exported tables are frozen at load, or one caller
  sorting `CONTRACTS.row.states` would change every reader's closed set. RECIPE_SCHEMAS too, or one caller
  assigning a loose chip schema would make it disagree with RECIPE_VALUES; zod's schemas inside cannot be frozen.
- An event without a prop cannot be reported: every contract event names the callback prop it reaches, and a test
  holds events and callback props equal.
- A catalogue for agents writes every type out: a prop type that only names `RowLead<R>` cannot be filled.
- A props union stays a union in the catalogue: flattened, a select field's required `options` read as required
  on every field. The docs are written per member and the shared props lifted out, checked by the compiler.
- A shared reducer reports every exit its owner did not make: eviction, timeout and the person's dismissal all
  reach onDismiss as effects, and a timer's token keeps a late timeout from closing a restarted toast.
- A change log needs more than value entries: a removed param or primitive gets its own entry, and a value
  added back after its retirement is current again.
- Return follows the person's send key, not a fixed table: a touch keyboard's Return always writes a line, Cmd or
  Ctrl+Return always sends, an input method's composition always keeps the key, and inside a code block or a list a
  bare Return writes a line.
- Reducers return effects instead of calling timers or moving focus, so a renderer on any platform gets the same
  sheet stack, open row and toast slot, and tests need no clock.
- One owner for the sheet order: app-shell's layer stack sorts its sheet entries with `compareSheetLayers`.
- The layer stack's types live here, because the renderer fills the stack and the shell reads it. Neither imports
  the other.

### Menu commands

Give Menu a label and items. It opens in one of three ways. With `children` the renderer adds a More button and accepts the context gesture and keyboard shortcut on that target. With a `trigger` it brings a button of its own. With neither it shows the commands in place. A `value` turns the items of a menu without children into choices with a check mark on the one that holds. `more="on-demand"` shows the More button on hover, on focus and while its menu is open, over the end of the target and without a width of its own. In a message it stands below the words, so that it covers none. On touch it always shows. `more="none"` leaves it out, for a target whose own buttons already run every command. `onPoint(active)` tells when the mouse or the keyboard focus came to the target and when it left, so an app can highlight what the target stands for. Choose a layout from `MENU_LAYOUTS`.

Items carry a `section`, and a line separates two sections. `MENU_SECTIONS` lists those with a place of their own: `history`, `link`, `image`, `first`, `clipboard`, `rest` and `browser`. An item without a section, or with a name of your own, stands at `rest`. Use `first` for what belongs above Cut and Copy. `shortcut` shows keys such as `Mod+Shift+Z` in the person's own notation. It does not bind them.

A `MenuCommand` adds a bound `run()` to `MenuItemProps`. An item's own `run(hit)` gets a `MenuHit`: the selected text and the address of the link or image the menu was opened on. A fixed `copy` value instead sends the text to the renderer clipboard. For ordinary items the owner receives `onSelect(id)`.

The app has one `MenuPolicy` for every menu that names its `surface`. It takes the surface name and the commands, then returns an ordered command array or `"native"` for browser handling of the context gesture. Each package lists its names: `TEXT_SURFACES` here, `CHAT_SURFACES`, `REPORT_SURFACES` and `WORKSPACE_SURFACES` in chat-ui, report-ui and workspace. Any other string works for your own menus.

```ts
const policy: MenuPolicy<ChatSurface | ReportSurface> = (surface, commands) =>
  surface === "message" ? commands.filter(({ id }) => id !== "quote") : commands;
```

For an editor, `onTarget(point)` identifies a pointer hit or receives null for keyboard or More. Its `textTarget()` then captures a `TextMenuTarget`. The editing owner supplies selected text, read-only state, focus, selection validation, replacement and, where it can, select-all, undo and redo. A null `undo` says there is nothing to take back. The renderer adds `textMenuCommands` with its clipboard effects, and `linkMenuCommands` and `imageMenuCommands` when the menu opened on one. An item with the id of a ready command replaces it. Validate the same target after asynchronous clipboard work. `menuShortcut(event)` tells whether a key press asks for a menu, for a renderer of your own.

The words come from `uiCopy`. Register it with the app's CopyProvider. It ships English and German, so an app in another language adds a copy pack for the namespace `ui`.
