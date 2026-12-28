# Application surface

This domain provides the parts of an app that people touch, apart from the primitives themselves: words and locales, device facts, the chat model and chat surface, the application shell and routes, installable-app support, agent-to-UI client tools and client health reporting. It rests on five principles. Every word shown is a `Label`, and every view row comes from agent-contract's fold. Application code, including keel's own application packages, renders only `PrimitiveComponents<R>` and passes ui-guard's strict app profile, including `no-literal-copy`. State and derivations are pure and platform-neutral, and DOM glue lives only in browser-specific subpaths. Seams are injected, with time, ids, randomness and fetch taken from `base`. Expected failures are `Result` values.

## Packages

| Package | Layer | Wave | Purpose |
|---|---|---|---|
| copy | core | 3 | Typed message catalogs; the single owner of MessageRef, Label, Formatter and createFormatter; `./react` provider. |
| device | core | 5 | Device facts: key-value storage seam with schema-checked items, display mode, tab id, form breakpoint, keyboard slot. |
| chat-state | core | 6 | Renderer-neutral chat model per session key over an injected LogFeed: rows, optimistic sends, ask fold, httpTransport. |
| app-shell | kit | 6 | Where a project plugs in: typed manifest, own navigator and route model, layer stack, shells and chat placement. |
| installable | adapter (browser) | 6 | Install prompt, update model, ReloadHolds, service-worker push branch, push opt-in, presence reporter, badge. |
| chat-ui | surface | 7 | The chat surface from primitives over chat-state: transcript, composer, tool chains, one RequestCard, proposal rows. |
| agent-view | core | 8 | Lets the agent act on what the person sees: registered views, typed actions and anchors served as client tools. |
| client-health | core | 8 | Privacy-first client error and liveness reporting with reduced stacks, breadcrumbs and a matching server ingest. |
| documents | core | 11 | Structured content, revision history, changes, task index, request identity and resume stores. |
| report-ui | surface | 11 | Report panel and comparison over injected content adapters. |
| workspace | surface | 11 | Task switching, document library, conversation and recovery. |
| workspace-example | tooling | 11 | Local synthetic host with durable storage and scripted sessions. |

Every package records `keel.layer` and a per-subpath `keel.platforms` map. Every root is neutral. `./react` subpaths that import only react count as neutral. `./web` and `./worker` are browser, and installable's `./vite` is node. Package names are bare here. The npm scope is configured once in dev-config.

The runtime packages are available in the workspace pending the first npm release. The local example stays in the repository.

### documents

**Public surface** · [Documents](../../packages/documents/README.md) defines reports, text ranges, immutable revisions, approved copies, comments, change groups and the independent task and reading models. Use createDocument, operationFor and applyDocument for transitions. Use projectChange to inspect a proposed result and affected comments. The model stores stable content identities and grapheme-safe UTF-16 offsets. It has no renderer or editor dependency.

**Dependencies and seams** · Base supplies identity, result carries failures and Zod checks the wire shapes. Inject DocumentStore, ResumeStore, TaskIndex and OriginResolver. The host scopes all four to an authorized principal. Check the head and generation before applying a command, and persist the outcome and operation ID in one transaction. The optional receipt helper uses a seed and deltas for exact retries. Resume keys scope a view to task, document and revision. Hosts name their panes. Use DocumentOutputSchema at both ends of a conversation output link. A source must match the session, turn and prompt recorded for the revision or a proposal on that base.

**Conformance kit** · The testing entry provides contracts and in-memory implementations for these four ports. Exercise successful and failed retries, competing writers, independent reading state and unavailable origins. Transition tests cover revalidation, rejection, selective undo, approval and recovery when restoring over an edited draft.

### report-ui

**Public surface** · [Report UI](../../packages/report-ui/README.md) binds ReportPanel, PersistedReport and Comparison through createReportUi. Editing changes the draft and reviewing produces a suggestion. Show the proposed result and affected comments before accepting. A conflict keeps local work available for comparison. Rejecting a change leaves newer text intact. Compare the whole report before restoring and retain a recovery revision for displaced edits.

**Dependencies and seams** · The neutral root uses documents, base, copy, React and ui-contracts. Inject an editor, preview and ID source. PersistedReport needs document and resume stores and optionally subscribes to external changes. Use createReadingCache across standalone and composed reports. The writer and reading helpers also work independently. The installable web entry binds reload warnings to the same holds as managed updates. The optional editor entry translates ProseMirror transactions and selections to document values. Hosts can use a different editor or render only the isolated preview without loading the engine.

**Conformance kit** · Use the documents store contracts and fakes for persistence. Focused writer checks cover pending input, conflict decisions, retry and independent mode restoration. Browser cases exercise paste, composition, selection and comment mapping in the editor. The preview renderer checks escaped text and request isolation.

### workspace

**Public surface** · [Workspace](../../packages/workspace/README.md) exposes createWorkspace and workspaceRoutes for a host-selected app ID, page and path. The library entry provides createLibrary without loading the chat or report graph. The composed view switches among tasks, conversations and reports at narrow widths. A saved report can open independently. Missing versions offer available alternatives. A missing request leaves the report open.

**Dependencies and seams** · Bind app-shell navigation and layers, device capabilities, reload holds, copy, base, React and ui-contracts to the host. Supply a persisted report surface from report-ui, the document ports and a chat-state store for each task session with the selected document as the dispatch target. Chat-ui presents the conversation and linked outputs. The web entry supplies browser history and focus policy.

**Conformance kit** · Use the owner contracts for task indexes, source resolution, resume, document storage and navigation. Package checks exercise route and task selection. Keep the report writer checks in report-ui and the conversation contracts in chat-state and chat-ui.

### workspace-example

**Surface** · The [local example](../../tools/workspace-example/README.md) runs two fictional investigations and exposes separate library, editor, preview, comparison and chat views. It ships no library entry.

**Dependencies and seams** · This consumer supplies the UI renderer and theme, access rules, SQLite transactions, session execution, transport and event streams. It captures the selected document at dispatch. A host owns authentication, data access, policy, permissions, retention and execution.

**Conformance kit** · The SQLite adapters run the shared store contracts. Focused checks cover exact source links, permission changes and operation receipts after reopening.

### copy

- **What it is**: Typed message catalogs per namespace. Placeholders, plural forms, select cases and rich tag slots are checked at the type level. The package also holds typed per-locale structured content, translation packs that an app registers by namespace id, and explicit locale negotiation with no fallback chains. It is the only owner of `MessageRef`, `Label`, the `Formatter` interface and its single Intl implementation.
- **Public surface**:
```ts
import type { Clock } from "base"; import type { Result } from "result"; import type { z } from "zod";
export const PLURAL_CATEGORIES = ["zero", "one", "two", "few", "many", "other"] as const;   // Intl.PluralRules, CLDR order
export type PluralCategory = (typeof PLURAL_CATEGORIES)[number];
export interface PluralForms { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string }
export type SelectCases = Readonly<Record<string, string>>;
export type MessageSource = string | { plural: string; forms: PluralForms } | { select: string; cases: SelectCases } | { rich: string };
export type Catalog = Readonly<Record<string, MessageSource>>;
export type ArgValue = string | number;
export type Placeholders<S extends string>;   // the names of the {name} placeholders in S
export type ArgsOf<S>;                        // placeholders => ArgValue, the plural variable => number, the select variable => its case keys
export type ArgsTuple<S> = [keyof ArgsOf<S>] extends [never] ? [] : [args: ArgsOf<S>];
export type TranslationOf<S>;                 // the same kind, plural variable and select cases as S, any wording
export type Translation<C extends Catalog> = { readonly [K in keyof C]: TranslationOf<C[K]> };   // every key, no other key
export interface CopyNamespace<Id extends string = string, C extends Catalog = Catalog, T = unknown> { id: Id; baseLocale: string; messages: C;
  translations: Readonly<Record<string, Translation<C>>>; content?: Readonly<Record<string, T>> }
export interface CopyDefinition<Id extends string, C extends Catalog, T> { id: Id; baseLocale: string; messages: C;
  translations?: Readonly<Record<string, NoInfer<Translation<C>>>>; content?: Readonly<Record<string, T>> }  // content includes the base locale
export function defineCopy<const Id extends string, const C extends Catalog, T = never>(o: CopyDefinition<Id, C, T> & LiteralCatalog<NoInfer<C>>): CopyNamespace<Id, C, T>;   // LiteralCatalog: unknown for a literal catalog; demands a fix for messages typed string
export interface TranslationPack<Id extends string = string> { ns: Id; locale: string; messages: unknown; content?: unknown }
export function translate<Id extends string, C extends Catalog, T>(ns: CopyNamespace<Id, C, T>, locale: string, m: Translation<C>, content?: T): TranslationPack<Id>;
export interface MessageRef<Id extends string = string> { ns: Id; key: string; args?: Readonly<Record<string, ArgValue>> }
export function msg<Id extends string, C extends Catalog, K extends keyof C & string>(ns: CopyNamespace<Id, C>, key: K, ...args: ArgsTuple<C[K]>): MessageRef<Id>;
export interface DataLabel { readonly data: string }                  // words a person or the agent wrote, shown as is
export type Label = MessageRef | DataLabel;
export function isMessageRef(l: Label): l is MessageRef;
export function isLabel(value: unknown): value is Label;   // shape check of a Label that arrives as data: { data: string }, or non-blank string ns and key with object args; data with ns or key is refused
export type RichSegment = { text: string } | { tag: string; text: string };
export interface Copy<C extends Catalog, T = never> { locale: string; t<K extends keyof C & string>(key: K, ...a: ArgsTuple<C[K]>): string;
  rich<K extends keyof C & string>(key: K, ...a: ArgsTuple<C[K]>): readonly RichSegment[]; content(): T }
export interface CopyRuntime { locale: string; bind<C extends Catalog, T>(ns: CopyNamespace<string, C, T>): Copy<C, T>; text(l: Label): string; segments(l: Label): readonly RichSegment[] }
export const CopyFailures: Failures<{ missing_locale: {}; missing_namespace: {}; invalid_pack: { ns: string; locale: string; keys: string[] } }> =
  defineFailures({ missing_locale: z.object({}), missing_namespace: z.object({}),
    invalid_pack: z.object({ ns: z.string(), locale: z.string(), keys: z.array(z.string()) }) });
export type CopyFailure = FailureOf<typeof CopyFailures>;
export interface CopyRuntimeOptions { namespaces: readonly CopyNamespace[]; packs?: readonly TranslationPack[] | undefined; locale: string }
export function createCopyRuntime(o: CopyRuntimeOptions): Result<CopyRuntime, CopyFailure>;
export function supportedLocales(ns: readonly CopyNamespace[], packs?: readonly TranslationPack[]): readonly string[]; // intersection
export function negotiateLocale(requested: readonly string[], supported: readonly string[], defaultLocale: string): string;
export function canonicalLocale(tag: string): string | undefined;      // undefined when the tag is not BCP 47
export interface LocaleChoice { locale: string }                       // a canonical tag or "system"
export const localeChoiceSchema: z.ZodType<LocaleChoice>;
export interface LocaleStore { load(): Promise<LocaleChoice | null>; save(c: LocaleChoice): Promise<void> }
export const TIME_STYLES = ["compact", "relative", "clock"] as const; export type TimeStyle = (typeof TIME_STYLES)[number];
export const LIST_STYLES = ["and", "unit"] as const; export type ListStyle = (typeof LIST_STYLES)[number];   // unit: facts read in a row, "a, b, c"
export interface Formatter { readonly locale: string; time(d: Date, style: TimeStyle): string; count(n: number): string; list(items: readonly string[], style?: ListStyle): string }   // style "and" by default
export interface FormatterOptions { timeZone?: string }                // IANA; decides calendar days and times of day; default: the platform's
export function createFormatter(locale: string, clock: Pick<Clock, "now">, o?: FormatterOptions): Formatter;   // the only Formatter implementation
// ./react: CopyProvider({ namespaces, packs?, defaultLocale, store?, onStoreError?, clock?, systemLocales?, children }), useCopy(ns): Copy<C, T>,
//   useLabel(): LabelResolver { text(l); segments(l) }, useLocale(): LocaleState { locale; choice; supported; ready; setLocale(c): Promise<void> },
//   useFormatter(): Formatter; every optional CopyProvider prop also accepts undefined (exactOptionalPropertyTypes pass-through)
// ./testing: catalogContract (CatalogSubject { namespaces; packs? }), describeCatalogConformance(make, api, o?), localeStoreContract,
//   describeLocaleStoreConformance(make, api, o?), formatterContract (FormatterFactory = (locale, nowMs, { timeZone }) => Formatter),
//   describeFormatterConformance(make, api, o?)
// ./testing/locale-store: memoryLocaleStore(init?)   ./testing/formatter: fixedFormatter(locale: string, nowMs: number, o?: FormatterOptions): Formatter
```
- **Rules**:
  - Message syntax is small enough for template literal types to read. Placeholders are `{name}` (letters, digits and `_`), not starting with a digit; `Placeholders<S>` reads only these, so any other brace takes no argument and stays as written. A catalog whose message types are `string` (written without `as const`) fails to compile in `defineCopy`; a catalog with `string` keys is dynamic and gets no argument checks. A plural form writes its number as the plural variable's placeholder, for example `{count}`, not ICU's `#`. Rich slots are `<tag>text</tag>` and do not nest. `catalogContract` reports any other brace or tag.
  - A number argument is written with the locale's grouping, from the same Intl cache as `Formatter.count`. A missing argument leaves `{name}` as written. Arguments are filled in after rich slots are split, so an argument cannot open a slot. A plural category without a form uses `other`. A select value without a case uses an `other` case, and with no `other` case it is an `InvariantError`.
  - Locale tags are canonical BCP 47, checked with `Intl.getCanonicalLocales`. A non-canonical tag in `defineCopy` or `translate` throws an `InvariantError`, and in a pack it is `invalid_pack`. Matching inside the runtime is exact.
  - `createCopyRuntime` checks everything once. `missing_namespace`: a pack names a namespace that is not registered. `invalid_pack`: a pack misses or adds a key, changes a kind, plural variable or select case, has content of another structure than the base locale's, or has a non-canonical locale tag; `keys` lists the offending message keys or content paths. Packs are parsed with zod, so a pack may come from a file. `missing_locale`: a namespace does not serve the locale.
  - A namespace serves its base locale, its built-in translations and the locales of its packs. A built-in translation that misses a key, adds one or changes a message's shape serves nothing, so a locale is complete or absent; `missing_locale` then names the keys, unless a pack for the locale replaces the translation. A namespace with content serves a locale only when it has content for it, from `content` or a pack. `supportedLocales` is the intersection, in the first namespace's order.
  - A pack replaces a namespace's built-in messages for its locale. Two packs for one namespace and locale, or two namespace objects with one id, throw an `InvariantError`. After creation nothing fails for an expected reason: a MessageRef or `bind` on an unregistered namespace, an unknown key, or `content()` on a namespace without content throws an `InvariantError`.
  - Lookups read only own keys of catalogs, select cases and arguments, because arguments may arrive as data.
  - `negotiateLocale` takes the requested tags in order of preference. For each tag in turn it tries an exact match ignoring case, then the tag with subtags removed from the end (`de-CH` to `de`), then the first supported tag of the same language. The first requested tag that matches wins, otherwise `defaultLocale`. Tags that are not BCP 47 are skipped.
  - Formatter styles: `clock` is hour and minute. `compact` is the time of day today, the short day and month this year, and the short date with its year before that. `relative` is `now` under a minute, then minutes, hours, days, weeks (under 30 days), months (under 365 days) and years, rounded, with `numeric: "auto"`. `count` is `Intl.NumberFormat`, and `list` is a conjunction `Intl.ListFormat`. An invalid locale, time zone or Date throws an `InvariantError`.
  - CopyProvider renders at once with the choice `"system"` and reads the store once after it mounts; `ready` is false until that read finishes. A failed or invalid read stays on `"system"` and goes to `onStoreError`. A choice made before the store answers wins. `setLocale` switches at once, then saves; saves run in order, so the stored choice is the latest pick, and each call rejects with its own save's error. `clock` defaults to base's `systemClock()` and `systemLocales` to Intl's resolved locale, because neutral code does not read `navigator`. `defaultLocale` must be served by every namespace (with the packs); the provider checks it on every render, not only when negotiation falls through to it, and throws an `InvariantError` otherwise. A runtime that cannot be built, and a hook outside a provider, throw while rendering. `namespaces` and `packs` are compared item by item, so inline arrays keep the runtime, the hooks' values and `setLocale` stable.
  - Under `isolatedDeclarations`, which every keel package uses, `export const x = defineCopy(...)` needs an explicit type. A namespace is therefore written as `const messages = {...} as const; export const xCopy: CopyNamespace<"x", typeof messages, T> = defineCopy({...})`. Every keel namespace (`chat`, `shell`, `installable`, `health`, `agent-view`) follows this pattern.
- **Depends on**: base, result, contract-kit (`./testing` only), zod (peer), react (peer, `./react` only).
- **Injected seams**: LocaleStore; Formatter (the seam whose only implementation is `createFormatter`); Clock (`now` only) for relative and compact time; the time zone of a Formatter; namespaces and packs passed in by the app and by each keel package; the app's declared `defaultLocale`; the platform's languages (`systemLocales`) and `onStoreError` on CopyProvider. copy's `keel.seams` is `['locale-store', 'formatter']`.
- **Conformance kit**: `catalogContract` lists every problem with its namespace, locale and key. Its cases:
  - every pack names a registered namespace and fits its catalog;
  - every built-in translation has exactly the catalog's keys, each with the base locale's kind, variable and select cases, and every base message has a known shape;
  - placeholders and the plural or select variable match the base locale in every locale, and braces appear only in placeholders;
  - rich tags match the base locale and are well formed;
  - plural forms are exactly the locale's `Intl.PluralRules` categories;
  - select cases are the same in every locale;
  - content is complete and has the base locale's structure in every locale;
  - no message or content string is empty or padded with spaces;
  - every namespace serves the same locales;
  - every locale resolves through `createCopyRuntime`, and a registered pack is what the runtime serves.

  Every keel namespace (`chat`, `shell`, `installable`, `health`, `agent-view`) runs it in its own package, and apps run it over their namespaces plus packs. Type tests check that a missing or extra argument, a missing or extra translation key, a wrong select case, a string for a plural variable, and `msg()` or `t()` with an unknown key fail to compile. A provider test checks that a pack registered in CopyProvider is what `useCopy` and `useLabel` return. The provider's choice sequencing is tested directly on its internal session, because the test environment has no DOM. `formatterContract` pins the en and de outputs on fixed dates in a fixed time zone; its subject is a factory `(locale, nowMs, { timeZone }) => Formatter` and it runs against `createFormatter` and `fixedFormatter`. `fixedFormatter` in `./testing/formatter` is `createFormatter` over a fixed clock. `localeStoreContract` covers a round trip, `"system"`, a later save replacing an earlier one, copies in and out, and null when empty. A step of the CI check job, `pnpm --filter @keel-kit/copy run catalog-cost --runs 3 --budget`, records the typecheck cost of a 500-key catalog in the job summary and fails when the 500 keys add more than 100,000 type instantiations over a 5-key catalog. It never asserts time.
- **Lineage**:
  - typed per-locale content files (one type file, then one object per locale): keeps the typed total content object per locale, which must match the base locale's structure in full. It becomes a namespace's `content`, and links inside sentences become rich slots.
  - mobile-code `chat/thread/working-verbs.ts`, `shell/*` literals and core `primitives.ts` state words: keeps one table for state words. Literals become MessageRefs, enforced by `no-literal-copy`.
  - ui-web's default Intl Formatter: replaced by `createFormatter`. ui-web has no formatter of its own.
- **Not included**: ICU strings parsed at run time, i18next and FormatJS (typed objects cover the need without a parser); locale fallback chains (they hide untranslated keys); right-to-left layout (no repository targets one); extraction tooling (keys are typed at the call site).

### device

- **What it is**: The one owner of the device facts every application package needs. It holds a synchronous key-value storage seam with prefixing and schema-checked items, display mode, the per-tab id, the single form breakpoint and its form source, and the one keyboard slot per device, which coordinates over ui-contracts' ViewportSource.
- **Public surface**:
```ts
import type { z } from "zod"; import type { Form, ViewportSource } from "ui-contracts"; import type { Cancel, Random } from "base";
export interface KeyValueStorage { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void; keys(): readonly string[] } // never throws
export function safeStorage(s: KeyValueStorage): KeyValueStorage; // contain backend failures
export function prefixed(s: KeyValueStorage, prefix: string): KeyValueStorage;          // `${prefix}.${key}`
export interface StoredItem<T> { load(): T | undefined; save(v: T): void; clear(): void }
export function storedItem<T>(s: KeyValueStorage, key: string, schema: z.ZodType<T>): StoredItem<T>; // unreadable or invalid => undefined
export const FORM_BREAKPOINT_PX = 768;
export function formForWidth(width: number): Form;
export interface FormSource { get(): Form; subscribe(cb: (f: Form) => void): Cancel }
export interface KeyboardSlot { hold(owner: string, mode: "freeze" | "default"): Cancel; readonly owner: string | null; readonly inset: number; subscribe(cb: () => void): Cancel }
export function createKeyboardSlot(viewport: ViewportSource, o: { defaultHeight: number }): KeyboardSlot;
export interface DisplayMode { standalone: boolean; ios: boolean }
// ./web (browser)
export function browserStorage(kind: "local" | "session", win?: Pick<Window, "localStorage" | "sessionStorage">): KeyValueStorage | null; // null when storage is blocked
export function displayMode(win?: Window): DisplayMode;
export function tabId(session: KeyValueStorage, random: Random): string;   // stable across a reload of one tab, distinct per tab
export function widthFormSource(win?: Window): FormSource;                 // matchMedia on FORM_BREAKPOINT_PX
// ./testing: keyValueStorageContract, describeKeyValueStorageConformance(make, api), formSourceContract, describeFormSourceConformance(make, api), KEYBOARD_TRACES
// ./testing/key-value-storage: memoryStorage(init?)   ./testing/form-source: memoryFormSource(f)
```
Form subscribers receive changes only. Theme’s web projection imports FORM_BREAKPOINT_PX from the neutral root. A default hold tracks positive keyboard measurements with defaultHeight as its fallback. A freeze hold keeps the inset across measurement changes. Acquire the next hold before releasing the previous one. Only the current lease may release the slot, which then drops its viewport subscription. A stored item validates serialized data on save as well as load. A tab id assumes distinct session stores. Opening a tab with a copy of the opener’s storage can also copy its id.

- **Depends on**: ui-contracts (Form, Viewport and ViewportSource types; `./testing/viewport` `fakeViewport` in tests), base, contract-kit (`./testing` only), zod (peer).
- **Injected seams**: ViewportSource (ui-web's default is focus-gated and baseline-sampled); the storage backend; Random for tab ids.
- **Conformance kit**: `keyValueStorageContract` checks a round trip, that `keys()` reflects removals, that `prefixed()` isolates two prefixes, and that a throwing backend becomes null or a no-op. storedItem fixtures turn invalid JSON or a schema mismatch into undefined. `KEYBOARD_TRACES` run in device's own tests against `fakeViewport` (type `FakeViewport`) from `ui-contracts/testing/viewport`. They check an A-to-B handover without a release flash, that freeze keeps the inset, that an evicted owner is not refocused, and that the post-dismiss stuck inset (WebKit #265578) is not passed through while no field has focus. There is a formForWidth table at 767, 768 and 769, and a tabId test with two session storages.
- **Lineage**:
  - mobile-code `chat/composer/keyboard-slot.ts`, `shell/useLayoutMode.ts`, `runtime/display-mode.ts`: keeps one slot per device (#803), two forms at 768 px, and display mode in one module. The slot was module state writing a root CSS variable and was imported by Popover. It is now an injected instance.
  - mobile-code storage shapes (client-health env storage, updater storage, install-prompt prefix, shell prefs) become one seam with one fake.
- **Not included**: a third form tier (mobile-code #792); keyboard measurement (ui-web's ViewportSource does it); async or IndexedDB storage (no device-local need is async).

### chat-state

Built in wave 6. The [consumer guide](../../packages/chat-state/README.md) shows a session binding. The testing fake is named `./testing/chat-transport` to distinguish dispatch from the log-stream transport. DraftStore synchronously loads and saves a text draft and optional image parts by key. ThreadSource exposes an immutable list through threads() and a change subscription. Product folds include suspended asks by default. An explicit products list replaces that default.

A request that opens with `by: "policy"` gives no row, no waiting mark and no announcement, and the tool's own row carries the outcome. A refusal whose tool has no item keeps its card. A request that opened for a person and was answered `by: "policy"` has `byNewMode` on its row, because only a change of mode asks the policy again.

chatModes takes the modes a session offers, and `before` only until a session has started. It gives nothing for a session that offers modes without naming the one in force, because a guess could name a stricter mode than the real one. A current mode outside the offer, such as an engine's `custom`, is listed last. `configure` shows the chosen settings as pending at once and drops them when the log or a refusal settles the change. The store keeps the log position of the last change of mode in `modeSince`, a mode that waits for the next answer included. `openQuestion` compares it with the open permission requests, so the answer is the same after a replay.

- **What it is**: The renderer-neutral chat model, with one store per session `key` over an injected `LogFeed`. It folds agent rows with agent-contract's `applyEvents` and adds optimistic sends, settings, drafts, connection state and a read-only mode for past sessions. It derives closed view rows with stable identity, a neutral author, and waiting and subagent nesting on chains. It ships `askProductFold`, so suspended asks become request rows, and `httpTransport`, which speaks the dispatch wire schema.
- **Public surface**:
```ts
import type { Clock, IdSource, Json, FetchLike, Cancel } from "base"; import type { Result } from "result";
import type { LogFeed, LogRow } from "event-log/feed"; import type { Label } from "copy";
import type { AgentCommand, AgentRequest, AnswerDecision, DecidedBy, Decision, Delivery, Notice, Part, Settings, Settled, ToolCall, ToolFamily } from "agent-contract";
import type { Transcript, TranscriptItem } from "agent-contract/transcript"; import type { DispatchRequest } from "agent-contract/wire";
export const CHAT_ROW_KINDS = ["prompt", "text", "chain", "request", "notice", "boundary", "turn", "product"] as const;
export type Author = { role: "person"; id: string } | { role: "assistant" } | { role: "subagent"; agentId: string };
export type ChatRow =
  | { kind: "prompt"; key: string; author: Author; parts: readonly Part[]; delivery: Delivery | "sending" | "send_failed"; failure?: Label }
  | { kind: "text"; key: string; author: Author; text: string; streaming: boolean }
  | { kind: "chain"; key: string; steps: readonly ChainStep[]; running: boolean; waiting: boolean }   // key = first step's itemId
  | { kind: "request"; key: string; via: "session" | "ask"; request: AgentRequest; state: "open" | "answered" | "cancelled" | "expired";
      decision?: Decision; by?: DecidedBy; byNewMode?: true; refusal?: Label }
  | { kind: "notice"; key: string; notice: Notice } | { kind: "boundary"; key: string }
  | { kind: "turn"; key: string; outcome: "completed" | "interrupted" | "failed"; error?: string }
  | { kind: "product"; key: string; type: string; data: Json };
export interface ToolView { title: Label; subject?: string; body: ToolBody }      // TOOL_VIEW_BODIES: code | ansi | markdown | pairs | none
export interface ToolPresenters { byFamily: Record<ToolFamily, ToolPresenter>; byName?: Record<string, ToolPresenter> }
export declare const defaultPresenters: ToolPresenters["byFamily"];               // return Labels in the chat namespace
export interface ProductFold { prefix: string; key(r: LogRow): string; fold(prev: Json | undefined, r: LogRow): Json | undefined;
  row?(key: string, state: Json): ChatRow | undefined; standsInFor?(state: Json): string | undefined } // requestKey whose row it replaces
export declare const askProductFold: ProductFold;                                  // ask.openAsks -> request rows with via "ask"
export function deriveRows(t: Transcript, extra: { products: ProductState; outbox: Outbox }, o: RowOptions): readonly ChatRow[];
export const TransportFailures: Failures<{ unauthorized: {}; forbidden: {}; offline: {}; rejected: {}; invalid: {} }> =
  defineFailures({ unauthorized: z.object({}), forbidden: z.object({}), offline: z.object({}), rejected: z.object({}),
    invalid: z.object({}) });
export type TransportFailure = FailureOf<typeof TransportFailures>;
export type TransportResult = Result<Settled, TransportFailure>;
export interface ChatTransport { dispatch(req: DispatchRequest): Promise<TransportResult> }   // never rejects
export function httpTransport(o: { fetch: FetchLike; url: string }): ChatTransport;
  // 200 Settled; ErrorBody 400 invalid, 401 unauthorized, 403 forbidden, 409 or network failure offline
export interface ChatState { key: string; mode: "live" | "read-only"; rows: readonly ChatRow[]; localSendCount?: number; transcript: Transcript; settings: Settings;
  pendingSettings?: Settings; modeSince?: number /* log position */; offers?: Transcript["offers"]; connection: "connecting" | "live" | "resyncing" | "offline"; busy: boolean; draft: Draft; auth: "ok" | "expired" }
export interface ChatStore { getState(): ChatState; subscribe(cb: () => void): Cancel;
  send(parts?: readonly Part[]): Promise<TransportResult>; retry(clientId: string): Promise<TransportResult>; withdraw(clientId: string): Promise<TransportResult>;
  interrupt(): Promise<TransportResult>; configure(s: Settings): Promise<TransportResult>;
  respond(requestKey: string, d: Decision): Promise<TransportResult>;               // checkDecision first; a request_closed seen first wins
  answerAsk(askId: string, d: AnswerDecision): Promise<TransportResult>;
    // dispatches ask.answerSend's send (meta {askId, askAnswer, actor?}); the server's ask askCloser tap writes ask.closed when the prompt lands
  setDraft(d: Draft): void; dispose(): void }
export function createChatStore(o: { key: string; feed: LogFeed; transport?: ChatTransport /* absent: read-only */; clock: Clock; ids: IdSource;
  tabId?: string; meta(): Record<string, Json>; rows: RowOptions; drafts?: DraftStore; logger?: Logger }): ChatStore;
export function permissionChoices(r: AgentRequest): readonly PermissionChoice[];  // only what was offered; deny may carry feedback; a plan's approval has its own label
export const FormFailures: Failures<{ unsupported_schema: { path: string } }> =
  defineFailures({ unsupported_schema: z.object({ path: z.string() }) });
export type FormFailure = FailureOf<typeof FormFailures>;
export const SubmitFailures: Failures<{ invalid_fields: { fields: string[] } }> =
  defineFailures({ invalid_fields: z.object({ fields: z.array(z.string()) }) });
export type SubmitFailure = FailureOf<typeof SubmitFailures>;
export function formFields(schema: Json): Result<readonly FormField[], FormFailure>;  // FORM_FIELD_KINDS: text multiline number boolean choice
export function submitDecision(f: readonly FormField[], v: Record<string, Json>): Result<SubmitDecision, SubmitFailure>;
export function drainStep(revealed: number, target: number, dtMs: number, windowMs?: number): number;  // 250 ms default
export interface ModeWords { name: Label; hint?: Label }
export interface ChatMode extends ModeWords { id: string }
export interface ChatModes { current: string; pending?: string; openQuestion?: true; modes: readonly ChatMode[] }
export interface ModeOptions { before?: { ids: readonly string[]; start: string }; labels?: Readonly<Record<string, ModeWords>> }
export function chatModes(state: ChatState, o?: ModeOptions): ChatModes | undefined;   // undefined with fewer than two modes
export declare const chatCopy: CopyNamespace<"chat">;
// ./threads: ThreadSummary { key; title: Label; updatedAt; phase; unseen }, ThreadSource, orderThreads   ./ansi: parseAnsi
// ./testing: chatTransportContract, draftStoreContract, threadSourceContract (+ describe…Conformance), ROW_GOLDENS
// ./testing/chat-transport, ./testing/draft-store, ./testing/thread-source: the fakes
```
- **Depends on**: agent-contract (root, `./transcript`, `./wire`; `./testing/backend` in tests), ask (`./form` and `./suspend`), event-log (`./feed` types; `./testing/log-feed` in tests), copy, base, result, log (Logger type), contract-kit (`./testing` only).
- **Injected seams**: LogFeed (the instance comes from log-stream/client `createLogFeed`); ChatTransport; ThreadSource; DraftStore; Clock and IdSource; `tabId`, passed into DispatchRequest; `meta()` (for example `{author: personId}`); authorOf, ToolPresenters and ProductFolds from the project.
- **Conformance kit**: `ROW_GOLDENS` are recorded from `agent-contract/testing/backend` `createScriptedBackend` for every role and cover:
  - a plain turn;
  - a chain with reasoning and a running tool;
  - prose ending a chain, and a decision never joining one;
  - a step waiting on a request, and a subagent launcher waiting on its child's request (#1968);
  - subagent nesting;
  - a question answered, expired or rebuilt after a reset;
  - a policy deny, and a deny with feedback;
  - a seq gap;
  - foreign `ui.*` rows, which never become chat rows;
  - an `ask.posted` that becomes a request row with via `ask`;
  - an open in-turn proposal hiding its request row.

  Streaming goldens check that live append-shaped `item_delta` rows and a collapsed extend entry after reconnect produce the same rows. Reconnect mid-stream is covered by log-stream's transport conformance suite. Identity cases: a second tool keeps the chain key, and an optimistic prompt keeps its clientId through item_open. Store cases:
  - send, refusal, retry and withdraw;
  - `offline` marks a send as send_failed;
  - `unauthorized` sets auth to expired;
  - `rejected` keeps a card open with the refusal;
  - a read-only store refuses sends;
  - configure reflects pending settings;
  - a request_closed arriving before respond settles wins, with no flash (timetracking `QuestionCard.tsx:43`).

  Every PermissionChoice and submitDecision output passes checkDecision. `httpTransport` maps each ErrorBody status. Contracts run through contract-kit `runContract`. Tests take `memoryLogFeed` from `event-log/testing/log-feed` and the fake clock from `base/testing/clock`.
- **Lineage**:
  - nestfinder `dock/chat-store.ts:363-372`, `event-stream.ts`, `approval-summary.ts`: keeps a pure reducer with a seq cursor, a reset that keeps the cursor, and pending cards rehydrated from the snapshot. It had its own wire union, product cases in the reducer, and cards calling the API. These become agent-contract's fold, ProductFolds and an injected transport.
  - mobile-code `chat/core/chain-group.ts` (#725, #1992), `awaiting-calls.ts` (#1968), `smooth-drain.ts`, `ansi.ts`: keeps run-of-steps grouping, keys seated at open, "Needs your input", the 250 ms drain and the ANSI parser. Rows now derive from the neutral Transcript instead of MessageData and the app store.
  - timetracking `chat/chat-reducer.ts`, `home/ModelSwitch.tsx`, `home/useThread.ts`: keeps hydrated answered and expired states and per-thread model switching. Text deltas were unkeyed and the model choice lived in UI state. Items are now keyed, and `configure` goes through the store.
- **Not included**: a second fold or seq handling (agent-contract and event-log own them); the SSE client (log-stream/client); question form state (`ask/form`); slash commands, mentions, goals and skills (product features, not shared); a secret form field kind (a submitted Decision is persisted in request_closed, so credential entry is a product flow); attachments other than image Parts.

### app-shell

Built in wave 6. The [consumer guide](../../packages/app-shell/README.md) connects routes, providers and the shell. The renderer supplies ShellFrame alongside PrimitiveComponents. This layout adapter owns dock geometry, inert background and focus restoration. The shell selects the presentation, bounds the width, and exposes useProviderProps to pass the same form, scroll memory and keyboard slot into the renderer. The navigator owns history sync and disposes its listener. Edge activation defaults to a provisional 20 CSS pixels with projected travel of a quarter viewport. Both remain uncalibrated on hardware.

- **What it is**: The place where a project plugs in. It holds a small typed manifest (domains, pages, nav groups, settings sections, dynamic routes, chat placement per form, history mode), runtime nav sources, and keel's own navigator over a manifest-derived route codec. Back closes the top layer first, the URL is always the route's projection, and deep links boot through a gated resolver. Phone and desktop shells and a chat dock are built from primitives only.
- **Public surface**:
```ts
import type { Form, PrimitiveComponents, UiRegistry, IconOf, ScrollMemory } from "ui-contracts"; import type { MessageRef, Label } from "copy";
import type { KeyboardSlot, KeyValueStorage, FormSource } from "device"; import type { LogFeed, LogRow } from "event-log/feed"; import type { Cancel } from "base";
export interface PageSpec<I extends string> { id: string; path: `/${string}`; title: MessageRef; icon?: I; order: number; nav: boolean; forms?: readonly Form[] }
export interface DomainModule<I extends string, C> { id: string; group: NavGroup; pages: readonly PageSpec<I>[]; components: Record<string, C>; settings?: readonly SettingsSection<C>[] }
export interface DynamicRoute<C> { id: string; pattern: `/${string}:${string}`; component: C }
export interface NavSource<I extends string> { id: string; group: NavGroup; entries(): readonly NavEntry<I>[]; subscribe(cb: () => void): Cancel } // NavEntry.title: Label
export const CHAT_PLACEMENTS = ["dock", "home"] as const; export const HISTORY_MODES = ["pages", "dismiss-only"] as const;
export interface AppManifest<I extends string, C> { id: string; home: string; domains: readonly DomainModule<I, C>[]; dynamic?: readonly DynamicRoute<C>[];
  chat?: { placement: Record<Form, (typeof CHAT_PLACEMENTS)[number]>; title: MessageRef }; history: (typeof HISTORY_MODES)[number] }
export function defineApp<const M extends AppManifest<string, unknown>>(m: M): M;  // InvariantError on duplicate id/path, unknown home, pattern clash
export interface Route { page: string; params: Record<string, string>; search: Record<string, string> }
export interface RouteCodec { parse(url: URL): Route | undefined; format(r: Route): string }
export function routeCodec(app: AppManifest<string, unknown>): RouteCodec;
export const LAYER_KINDS = ["drawer", "dock", "aside", "sheet", "peek", "menu", "overlay"] as const;
export function layerStep(s: readonly Layer[], e: LayerEvent, mode: HistoryMode, atRoot: boolean): { stack: readonly Layer[]; effect: LayerEffect };
export interface ProductEvents { subscribe(prefix: string, cb: (r: LogRow) => void): Cancel; subscribeReset(cb: () => void): Cancel }
export function productEventsFromFeed(feed: LogFeed): ProductEvents;
export interface PageContext { params: Route["params"]; search: Route["search"]; events?: ProductEvents; open(page: string, params?: Record<string, string>, search?: Record<string, string>): void; back(fallback: string): void }
export interface Navigator { current(): Route; go(r: Route, o?: { replace?: boolean }): void; back(fallback: string): void; subscribe(cb: () => void): Cancel }
export const DOCK_WIDTH = { min: 320, max: 640, initial: 380 } as const;
export const DockFailures: Failures<{ not_mounted: {}; no_chat: {} }> =
  defineFailures({ not_mounted: z.object({}), no_chat: z.object({}) });
export type DockFailure = FailureOf<typeof DockFailures>;
export interface ChatDock { open(): Result<void, DockFailure>; focusComposer(prefill?: string): Result<void, DockFailure>; attach(h: ComposerHandle): Cancel }
export declare const shellCopy: CopyNamespace<"shell">;
// ./react: createShell({ app, ui, navigator, form, slot, storage, events?, navSources?, scroll?, onPageError? }) =>
//   { AppShell({ chat?, account?, banners? }), useForm, useNav, useLayer, useChatDock, useAside, SettingsPage, useProviderProps }
// ./web: createHistoryNavigator({ codec, mode, home, boot?, win? }), BootResolver, installHistorySync, cancelUaEdgeGestures, bootApp,
//   sessionScrollMemory(storage: KeyValueStorage): ScrollMemory   // get(key) and set(key, offset), keyed by Page restoreKey
// ./shortcuts: Shortcut { id; keys; label: MessageRef; when }, defineShortcuts, chordStep, useShortcuts, ShortcutSheet
// ./testing: navigatorContract, navSourceContract (+ describe…Conformance), LAYER_TRACES, ROUTE_TABLE
// ./testing/navigator, ./testing/nav-source: the fakes
```
- **Depends on**: ui-contracts, copy, device, motion (edge-swipe drag), event-log (`./feed` types), base, result, contract-kit (`./testing` only), ui-web (dev), ui-conformance (dev), ui-guard (dev), react (peer, `./react`).
- **Injected seams**: AppManifest; `ui: PrimitiveComponents<R>`; Navigator; FormSource and KeyboardSlot; KeyValueStorage for shell prefs; ProductEvents; NavSource[]; ScrollMemory (the ui-contracts seam, restored through Page's `restoreKey`; `./web` `sessionScrollMemory` implements it); BootResolver with an app-supplied readiness promise; `onPageError` (the app passes client-health's `captureError`).
- **Conformance kit**: `LAYER_TRACES` are checked against layerStep in both modes:
  - back closes overlay, then sheet, then aside or drawer, before it touches history;
  - one back never closes two layers;
  - re-registering a layer does not notify;
  - dismiss-only back at the root does nothing, and in standalone mode it raises the exit guard.

  `ROUTE_TABLE` checks that parse and format are inverse for every page and pattern, search included. On a fake History, dismiss-only calls only replaceState and pages calls pushState. BootResolver cases: nothing opens before ready or waitMs; an unknown link gives a notice plus home; a transient failure gives retry and keeps the URL. Renderer cases run on ui-web's `./testing/harness` webHarness with ui-conformance `createHarnessFakes` (both dev dependencies, vitestApi only):
  - the dock is one mounted element across a form change, and its draft survives;
  - useChatDock returns `not_mounted` before Chat attaches;
  - focus returns to the invoker;
  - content outside a phone sheet dock is inert.

  ui-guard's app profile scans `./react` clean.
- **Lineage**:
  - mobile-code `shell/{AppShell,useLayoutMode,useDrawerEdgeSwipe}.tsx`, `runtime/{history-sync,route-sync,overlay-levels,invalidate-sync}.ts`: keeps forms that cross without remounting, back as dismissal over an overlay registry (#961), the replace-only URL projection, roster-gated deep links, edge strips and the exit guard. history-sync imported store slices, and the edge swipe was 1,067 lines welded to one app. Now there is a manifest codec, an injected readiness gate and a pure layer reducer. Its sheet entries are ordered with ui-contracts' `compareSheetLayers` and `sheetRank`; the sheet stack inside one surface (top-only Escape and scrim, focus return) is ui-contracts' `sheetLayerReducer`.
  - nestfinder `shared/src/define.ts:298-320`, `pages/{registry.tsx,nav-sections.ts,scroll-memory.ts}`, `dock/DockShell.tsx`, `agent-bridge/dock-control.ts`: keeps define-time validation, live domain events with reset, search, back(fallback), agent-published pages, scroll restore, the 320–640 dock and DockControl's not-mounted result. nestfinder's page props carried accountId and nav used a 64rem breakpoint. PageContext is now neutral, and the breakpoint comes from device.
  - timetracking `chat/ChatDock.tsx`, `home/ArtifactPane.tsx`: keeps one dock element in every form and an artifact pane, which now opens through useAside.
  - Designed new: rail navigation and install capture before render. bootApp runs app-supplied beforeRender steps.
- **Not included**: theme, locales and update policy in the manifest (their owners do their own setup); a TanStack adapter (see Decisions); a third form tier and a tab bar; server-side domain plugins; pinned tiles and ⌘K (mobile-code product); a native back handler (owned by the platform host).

Back behaviour is declared per app. galley uses `pages`. mobile-code uses `dismiss-only`, which keeps its replace-only URLs and roster-gated deep links. galley's chat placement is `{phone: "home", desktop: "dock"}`. galley's pages subscribe to galley's own event prefix, for example its list-changed type.

### installable

Built in wave 6. The [consumer guide](../../packages/installable/README.md) shows a Vite build and browser bootstrap. CachePlan carries the build identity. With a fallback the plugin includes its HTML and the static entry dependency graph in the install cache. Lazy chunks need an explicit precache entry. Checks resume on reconnect. A draft blocks both policies and automatic reload rechecks the safe moment after activation. Web push and presence stay separate from the update loop.

- **What it is**: Everything that makes a web app installable and runs in the browser or the service worker. It holds the install-prompt state, one updater with two policies and a pure decision, and `ReloadHolds` as the single owner of "do not reload now". It also holds the service-worker cache strategy and the push and notificationclick branch, push opt-in, the presence reporter and the app badge. It imports the push contract from push's root and the build identity from lifecycle/build.
- **Public surface**:
```ts
import type { Clock, FetchLike, Cancel } from "base"; import type { Result } from "result"; import type { KeyValueStorage, DisplayMode } from "device";
import type { PushPayload, presenceReportSchema } from "push"; import { BUILD_META_NAME } from "lifecycle/build";
export const UPDATE_POLICIES = ["prompt", "at-safe-moment"] as const;
export const UPDATE_TRIGGERS = ["startup", "visible", "focus", "interval", "navigation", "hidden"] as const;
export function decideUpdate(f: UpdateFacts): "skip" | "wait" | "prompt" | "reload";          // marker === available => skip
export interface ReloadHolds { hold(reason: string): Cancel; reasons(): readonly string[]; subscribe(cb: () => void): Cancel }
export function createReloadHolds(isEditingWithContent?: () => boolean): ReloadHolds;
export const ActivateFailures: Failures<{ gone: {}; timeout: {}; redundant: {} }> =
  defineFailures({ gone: z.object({}), timeout: z.object({}), redundant: z.object({}) });
export type ActivateFailure = FailureOf<typeof ActivateFailures>;
export interface UpdateSource { readonly current: string; check(): Promise<string | undefined>; activate(target: string): Promise<Result<void, ActivateFailure>> }
export interface Updater { state(): UpdateState; subscribe(cb: () => void): Cancel; trigger(t: UpdateTrigger): Promise<void>; accept(): Promise<void>; dismiss(): void; onChunkError(): void }
export function createUpdater(o: { source: UpdateSource; policy: UpdatePolicy; holds: ReloadHolds; clock: Clock; storage: KeyValueStorage | null; minGapMs?: number; reload(): void; logger?: Logger }): Updater;
export const INSTALL_STATES = ["installed", "available", "ios-guide", "unsupported", "dismissed"] as const;
export function installState(f: DisplayMode & { deferredPrompt: boolean; dismissed: boolean }): InstallState;
export const PUSH_STATES = ["unsupported", "needs-install", "unconfigured", "default", "denied", "subscribed", "failed"] as const;
export const PushApiFailures: Failures<{ offline: {}; refused: { status: number } }> =
  defineFailures({ offline: z.object({}), refused: z.object({ status: z.number() }) });
export type PushApiFailure = FailureOf<typeof PushApiFailures>;
export interface PushApi { vapidKey(): Promise<string | undefined>; register(sub: PushSubscriptionJSON, deviceId: string): Promise<Result<void, PushApiFailure>>; unregister(endpoint: string): Promise<void> }
export function strategyFor(req: { url: URL; method: string; mode: string }, origin: string, plan: CachePlan): "bypass" | "navigate" | "cache-first" | "network-first";
export function cachesToDelete(existing: readonly string[], build: string, prefix: string): string[];
export interface WebManifestInput { name: string; shortName: string; startUrl: string; themeColor: string; backgroundColor: string; icons: readonly WebIcon[] }
export declare const installableCopy: CopyNamespace<"installable">;
// ./web (browser)
export function captureInstallPrompt(o: { win?: Window; storage: KeyValueStorage | null }): InstallPromptHandle;   // a beforeRender step
export function workerUpdateSource(o: { scriptUrl: string; activateTimeoutMs?: number; clock: Clock }): UpdateSource; // reads <meta name=BUILD_META_NAME>
export function versionPollSource(o: { url: string; fetch: FetchLike }): UpdateSource;
export function armUpdateTriggers(u: Updater, o: { win?: Window; clock: Clock; intervalMs: number }): Cancel;  // interval via base.every
export function createPush(o: { api: PushApi; storage: KeyValueStorage | null; win?: Window }): PushController;  // calls PushManager directly; enable() only from a click
export function createPresenceReporter(o: { post(r: z.infer<typeof presenceReportSchema>, options: { keepalive: boolean }): Promise<void>; clock: Clock; beatMs?: number; win?: Window }): Cancel; // 20 s beat, keepalive on pagehide
export function onNotificationNavigate(go: (path: string, action?: string, data?: PushPayload["data"]) => void): Cancel;
export const BadgeFailures: Failures<{ unsupported: {} }> = defineFailures({ unsupported: z.object({}) });
export type BadgeFailure = FailureOf<typeof BadgeFailures>;
export function setBadge(count: number): Promise<Result<void, BadgeFailure>>;
// ./worker: installWorker({ cachePrefix, plan, fallback: PushPayload, actionIds }) — strategy, build identity, SKIP_WAITING,
//   push => parse with push's pushPayloadSchema(actionIds), same-origin url only, showNotification with push's actions `{ action, title }[]` (renotify);
//   notificationclick => prefer the visible window and post {path, action, data}, else openWindow
// ./vite (node): installablePlugin({ manifest, plan })   ./react: useUpdate, useInstall, usePush, useReloadHold(holds, active, reason)
// ./testing: updateSourceContract, pushApiContract (+ describe…Conformance), UPDATE_TABLE, STRATEGY_TABLE
// ./testing/update-source, ./testing/push-api: the fakes; ./testing/worker-container: a fake ServiceWorkerContainer
```
- **Depends on**: base, result, log, copy, device, push (root only), lifecycle (`./build` only), contract-kit (`./testing` only), zod (peer), vite (peer, `./vite`), react (peer, `./react`).
- **Injected seams**: UpdateSource; ReloadHolds; PushApi (the app's subscription routes); the presence post; KeyValueStorage, prefixed by the app; CachePlan; the app's closed notification action ids; Clock.
- **Conformance kit**: `UPDATE_TABLE` covers decideUpdate for every combination of policy, hold, safe moment and marker. On the fake worker container:
  - a same-content worker retires silently;
  - a worker replaced in another tab is re-identified;
  - a reload happens only once the target controls the page;
  - activation times out at 15 s;
  - a redundant worker fails with `redundant`;
  - a chunk error reloads once per build.

  `STRATEGY_TABLE` covers strategyFor. Push fuzzing: a cross-origin url falls back, an unknown action id is dropped, an unreadable payload shows the fallback, and a click posts action and data to the visible window. The presence reporter beats only while visible and sends keepalive on pagehide. There is an install-state table.
- **Lineage**:
  - mobile-code `runtime/{pwa,pwa-store,useInstallPrompt,push,push-bridge,presence,app-badge}.ts`, `shell/{InstallPrompt,UpdateBanner}.tsx`, `public/push-sw.js`: keeps prompting only for a real waiting worker, same-content retirement, reloading only after control, checks on resume, the iOS guide, renotify, actions, the visible-window click, presence and the badge. The install event was captured inside a hook, keys were `mc-*`, and the banner wrote a CSS variable. Capture is now a beforeRender step on the device storage seam.
  - Designed new: the update decision is pure, with a once-per-target marker, safe moments, a generic hold registry that includes "editing with content", chunk-error recovery and a 20 s presence beat.
- **Not included**: the push payload schema, subscription parsing, VAPID, sending, digest and the presence store (push owns them); display mode (device); offline data sync (no repository caches API data in the worker); Workbox (the strategy table is small and testable).

One updater serves every app with a per-app policy. galley uses `at-safe-moment`, with chat-ui holding during a turn or while a draft exists. mobile-code uses `prompt`.

### chat-ui

Built in wave 7. The [consumer guide](../../packages/chat-ui/README.md) shows the renderer binding. Use a single binding across session updates. The web renderer supplies useReducedMotion, Stack fill for the bounded transcript, focusOnMount for inline editing, and Composer focus changes, localized controls and attachment-only sending. The chat namespace and conversion of supported image bytes to wire parts live in chat-state. Thread mutation callbacks belong to the host. A suspended ask only accepts an answer. Session requests expose the offered decisions.

The [message layout guide](../../packages/chat-ui/README.md#choose-the-message-layout) owns the presentation choices for human, assistant, multi-agent and mixed conversations. Apply them per message, keeping transcript behavior independent of presentation. The [mobile comparison](../../examples/native-comparison/README.md) exercises the human group case.

The default activity presenter and both states of RequestCard use chat-state describeTool. Known targets are promoted into localized labels, remaining parameters stay visible, and unfamiliar tools retain their literal identity and input. Titles from the backend cannot substitute for permission facts. The details disclosure shows readable fields and accepts an optional denial note while the request is open. A second disclosure reveals the JSON and calls it redacted only when something was taken out. A plan is shown whole, so its card has no details and the denial note stands open. The host can register toolFormat entries for an exact name, server, family and validated field set. A changed scope falls back to the literal parameters. Guarded requests keep those fields visible. The display filter uses log/redact and cannot protect arbitrary text. Hosts must filter sensitive events before logging.

The composer shows the mode control by default as soon as chatModes returns one. ModePicker is a Menu with its own button, so keyboard, focus return and placement belong to the renderer. Its button shows the name of the pending mode and nothing else, so that a phone rarely has to cut it. One LiveRegion beside the button says that the mode counts from the next answer, until it holds, that a question from before the change still counts, until it closes, and that a change failed, until the next pick, the next send or a mode change.

- **What it is**: The chat surface, assembled only from `PrimitiveComponents<R>` over chat-state, plus injected markdown and code modules. It has a transcript on VirtualList with end anchoring and smooth streaming text, and tool chains with waiting and subagent bodies. One RequestCard serves permission, question and form requests, and also suspended asks. It also has the composer, connection and auth notices, live announcements and a thread list. Product rows, including approval proposals, come in through product renderers.
- **Public surface**:
```ts
import type { PrimitiveComponents, UiRegistry, SpeakerOf, RowKindSpec, RowAction, SendKey } from "ui-contracts"; import type { FrameScheduler } from "motion";
import type { KeyboardSlot } from "device"; import type { ReloadHolds } from "installable"; import type { MessageRef } from "copy";
import type { Author, ChatStore, ChatState, ChatRow, ModeOptions, ToolFormat, ToolView, TransportResult } from "chat-state"; import type { ThreadSource } from "chat-state/threads";
export interface ContentModules { Markdown: ComponentType<{ text: string; streaming: boolean }>; Code: ComponentType<{ language: string; text: string }> }
export interface ChatRegistryFragment { rowKinds: { thread: RowKindSpec<"rename" | "remove"> }; actions: { rename: RowAction<string>; remove: RowAction<string> } }
export type ProductRenderer<R extends UiRegistry> = (row: Extract<ChatRow, { kind: "product" }>, ui: PrimitiveComponents<R, ReactNode>) => ReactNode;
export interface ChatUiOptions<R extends UiRegistry> { ui: PrimitiveComponents<R, ReactNode> & { useReducedMotion?(): boolean }; content: ContentModules; scheduler: FrameScheduler;
  speakerFor(a: Author): SpeakerOf<R>; holds?: ReloadHolds; products?: Record<string, ProductRenderer<R>>;
  toolFormats?: readonly ToolFormat[]; toolBody?: Partial<Record<ToolView["body"]["kind"], ComponentType<{ view: ToolView }>>>; chainCollapse: { afterSteps: number }; onUnauthenticated?(): void }
export interface ComposerOptions { placeholder: MessageRef; sendKey?: SendKey /* the person's choice; default "return" */; images: boolean; slot?: KeyboardSlot;
  modes?: ModeOptions | false /* false hides the mode control */; controls?: ReactNode /* the app's own, after the mode */ }
  // what Return does is ui-contracts' composerReturn
export interface Attachment { attachComposer?(h: { focus(prefill?: string): void }): () => void }
export interface ChatUi<R extends UiRegistry> {
  readonly ui: ChatUiOptions<R>["ui"];
  Chat(p: { store: ChatStore; empty?: ReactNode; composer: ComposerOptions; onReachStart?(): void; attachComposer?(h: { focus(prefill?: string): void }): () => void }): JSX.Element;
  Transcript(p: { store: ChatStore; onReachStart?(): void }): JSX.Element;           // VirtualList host "self", anchor end
  Composer(p: { store: ChatStore } & ComposerOptions & Attachment): JSX.Element | null;                  // hidden in read-only mode
  ModePicker(p: { store: ChatStore } & ModeOptions): JSX.Element | null;
  RequestCard(p: { row: Extract<ChatRow, { kind: "request" }>; store: ChatStore }): JSX.Element; // via session => respond; via ask => answerAsk
  ToolChain(p: { row: Extract<ChatRow, { kind: "chain" }> }): JSX.Element;
  ConnectionNotice(p: { state: ChatState }): JSX.Element | null;
  ThreadList(p: { source: ThreadSource; selected?: string; onSelect(key: string): void; onRename?(key: string, title: string): void; onRemove?(key: string): void }): JSX.Element;
  useChat(store: ChatStore): ChatState; useSmoothText(text: string, streaming: boolean): string;
}
export function createChatUi<R extends UiRegistry & ChatRegistryFragment>(o: ChatUiOptions<R>): ChatUi<R>;
// ./testing (import type { RendererHarness } from "ui-contracts/testing/harness"):
//   ChatHarness extends RendererHarness with renderApp. Supply English desktop contexts for the theme fixtures.
//   chatUiContract(o: { registry; content; ui; speakerFor; contexts }): Contract<ChatHarness<R>>
//   describeChatUiConformance(make: () => ChatHarness<R>, api: VitestApi, o: ChatSuiteOptions<R>)
```
- **Depends on**: chat-state, ask (`./form`), ui-contracts (root; `./testing/harness` types in `./testing`), motion (FrameScheduler type), copy (`./react`), device (KeyboardSlot type), installable (ReloadHolds type, `./react` useReloadHold), agent-contract, contract-kit and event-log (`./testing` only), ui-web (dev), ui-conformance (dev), ui-guard (dev), react (peer). There is no runtime dependency on ui-conformance.
- **Injected seams**: `ui`; ContentModules from the renderer's markdown subpath; `speakerFor`, the one author-to-speaker map; FrameScheduler; ReloadHolds; product renderers and tool-body overrides; KeyboardSlot; ThreadSource; `onUnauthenticated`.
- **Conformance kit**: `chatUiContract` runs in chat-ui's own tests on ui-web's `./testing/harness` webHarness with ui-conformance `createHarnessFakes` (both dev dependencies), vitestApi only. Transcript: the view starts at the bottom and stays pinned while text streams, reading earlier stops the pin, a new local send resumes it, a prepend causes 0 px drift, and a second tool does not remount the chain. Cards:
  - only offered buttons appear;
  - deny-with-feedback collects text;
  - answer and allowOther work through `ask/form`;
  - a `rejected` respond keeps the card open and shows the refusal;
  - expired and answered states read correctly after a reload;
  - an `ask.posted` request card submits through answerAsk;
  - a request card and a proposal for one requestKey show only the proposal row.

  Chains show "Needs your input" while waiting, and subagent bodies unfold. Composer: Return follows ui-contracts' composerReturn for the person's send key (with "mod-return", Return inserts a paragraph and Cmd/Ctrl+Return sends; a touch keyboard's Return always inserts one), stop interrupts, the draft is restored, a failed send offers retry, and attachComposer's focus(prefill) works. A hold is registered while busy or while the draft has content. LiveRegion announces one message per turn end, per arriving card and per connection change, and none per delta. Smooth text snaps under reduced motion. A type test checks that a registry without the fragment fails to compile. The package passes ui-guard's strict app profile, and the accessibility tree is equal across theme fixtures.
- **Lineage**:
  - mobile-code `chat/{thread/Thread.tsx,thread/useInitialBottom.ts,useRepinOnScrollerResize.ts,useGestureDeferredPrepend.ts,markdown/useSmoothText.ts,cards/*,rows/ToolLine.tsx}`, docs/research/28: keeps transcript anchoring (#586), which now sits behind VirtualList, smooth reveal, the card pager, plan feedback and the Return table. The original was about 77k lines with store imports and hand-written CSS. It is now composed from primitives.
  - nestfinder `dock/{Transcript,ToolRow,ApprovalCard,UiRequestCard,Composer,SessionList,MarkdownText}.tsx`: keeps the small surface and past-session loading, which is now a read-only store. Its cards called the API directly.
  - timetracking `chat/*`, `home/{QuestionCard,ThreadList,ProposalCard}.tsx`: keeps inline rename and two-tap delete. ProposalCard becomes a product renderer, and Tailwind and lucide-react are dropped.
- **Not included**: a custom keyboard, a CodeMirror composer, and slash and mention menus (product features, not shared); a scroll-host prop (Chat owns its scroller); Mermaid (a lazy markdown plugin if needed); pull-to-refresh; any styling.

The app routes proposal-card answers to approval-gate's `approve` or `reject`. A direct respond to a gate-owned request comes back as `rejected`.

### agent-view

- **What it is**: Lets the agent act on what the person sees. Pages register views, each with a state snapshot, typed actions and element anchors. On the server, the client tools are InprocTools whose `run()` writes a `ui.request` event into the session's log through event-log's sink and waits for an answer. In the browser, one tab claims each request and runs it against its registered views, one at a time, and it re-claims after a reload. agent-view owns the reserved `ui.` prefix.
- **Public surface**:
```ts
import type { z } from "zod"; import type { Clock, IdSource, Json, Cancel } from "base"; import type { Result } from "result";
import type { InprocTool, ToolRef } from "agent-contract"; import type { LogRow } from "event-log/feed"; import type { EventTypeRegistry, Sink } from "event-log";
import type { AnchorRef, Highlighter } from "ui-contracts";
export declare const uiEventTypes: EventTypeRegistry;
  // defineEventTypes({ prefix: "ui.", version: 1, types: { "ui.request": …, "ui.claimed": …, "ui.answered": …, "ui.expired": … } })
export type UiEventBody =
  | { type: "ui.request"; id: string; tabId?: string; tool: string; input: Json } | { type: "ui.claimed"; id: string; tabId: string }
  | { type: "ui.answered"; id: string; ok: boolean } | { type: "ui.expired"; id: string };
export const ViewFailures: Failures<{ unknown_view: {}; unknown_action: {}; invalid_input: {}; action_failed: {} }> =
  defineFailures({ unknown_view: z.object({}), unknown_action: z.object({}), invalid_input: z.object({}),
    action_failed: z.object({}) });
export type ViewFailure = FailureOf<typeof ViewFailures>;
export type UiAnswer = Result<Json, ViewFailure>;
export function defineAction<S extends z.ZodType>(o: { name: string; description: string; input: S; outward?: boolean; run(i: z.infer<S>): Promise<Json> | Json }): ViewAction;
export interface ViewDef { id: string; state(): Json; actions: readonly ViewAction[]; elements?: Record<string, AnchorRef> }
export interface ViewRegistry { register(v: ViewDef): Cancel; snapshot(route: string): UiSnapshot; target(view: string, element: string): AnchorRef | undefined; run(view: string, action: string, input: Json): Promise<UiAnswer> }
export function createViewRegistry(): ViewRegistry;
export const CLIENT_TOOL_NAMES = ["describe_view", "run_view_action", "highlight", "navigate"] as const;
export declare const CLIENT_TOOLS: readonly ToolRef[];                                       // family "other"
export const ClaimFailures: Failures<{ unknown: {}; taken: {}; wrong_tab: {} }> =
  defineFailures({ unknown: z.object({}), taken: z.object({}), wrong_tab: z.object({}) });
export type ClaimFailure = FailureOf<typeof ClaimFailures>;
export interface ClaimTransport { claim(id: string, tabId: string): Promise<Result<void, ClaimFailure>>; answer(id: string, tabId: string, a: UiAnswer): Promise<Result<void, ClaimFailure>> }
export function createClaimer(o: { subscribe(cb: (r: LogRow) => void): Cancel; pending(): Promise<readonly UiEventBody[]>; tabId: string; registry: ViewRegistry;
  highlighter: Highlighter; navigate(path: string): void; transport: ClaimTransport; route(): string }): { dispose(): void };
// ./server
export interface UiRequestBroker { tools(): InprocTool[];   // key and tabId read from the turn context set by agent-sessions' turnFor
  claim(id: string, tabId: string): Result<void, ClaimFailure>; answer(id: string, tabId: string, a: UiAnswer): Result<void, ClaimFailure>; pending(key: string): readonly UiEventBody[] }
export function createUiRequestBroker(o: { sinkFor(key: string): Sink<UiEventBody>; clock: Clock; ids: IdSource; timeoutMs: number; logger?: Logger }): UiRequestBroker;
// ./react: AgentViewProvider({ registry }), useAgentView(def)
// ./testing: claimTransportContract, describeClaimTransportConformance(make, api), CLAIM_TRACES   ./testing/claim-transport: the fake
```
- **Depends on**: agent-contract, copy (agentViewCopy), ui-contracts (AnchorRef and Highlighter types; `./testing/highlighter` in tests), event-log (root `defineEventTypes`, `EventTypeRegistry` and `Sink` types, `./feed` types), base, result, log (Logger type), contract-kit (`./testing` only), zod (peer), react (peer, `./react`).
- **Injected seams**: `sinkFor(key)` (event-log `createSink(log, key)`, mapping key to scope 1:1); ClaimTransport (the app's claim and answer routes); Highlighter (ui-contracts seam; ui-web's useAnchorActions implements it); `navigate` (app-shell's Navigator); `tabId` (device/web), carried in DispatchRequest into the turn context.
- **Conformance kit**: `CLAIM_TRACES` run on base's fake clock with `ui-contracts/testing/highlighter` `recordingHighlighter`:
  - with two tabs, only the originating tab claims;
  - a reload re-claims an open request;
  - two requests run in arrival order;
  - an outward action answers before it navigates;
  - a wrong-tab answer is refused;
  - a timeout writes `ui.expired` and the tool returns an error;
  - an interrupt aborts the wait.

  The registry validates action input against its schema. A fold golden checks that `ui.*` never becomes a chat row. `composeVersionOf` with the agent registry and `uiEventTypes` does not throw.
- **Integration.** [View tools](../../packages/agent-view/README.md) read the session key and optional originating tab from turn context. The app binds authenticated routes to a session before calling claim or answer. Requests use the existing log and tool context. The broker keeps pending state in process. A reload by the owning tab can reclaim until answer, abort or expiry. Validate outward inputs before acknowledging and perform the outward effect only after acknowledgement succeeds. Only the success bit of an answer goes to the log.
- **Adoption plan.** In nestfinder, start with a read-only page and compare snapshots. Register actions and renderer anchors next, route the existing tool entry points through the broker, and retire duplicate handlers once reload, origin and navigation are verified.
- **Lineage**:
  - nestfinder `agent-bridge/{registry.ts,ui-handler.ts,useAgentView.ts,route-coverage.test.ts}`: keeps view registration with state, typed actions, element names, outward marking, highlight and scroll_to. The view host lived in the product SDK, the highlight was a product CSS attribute, and the request arms sat in the agent wire union.
- **Not included**: a new agent-contract request kind (a client tool asks a tab, not a person); walkthrough tours and view pinning (product features built as actions); server-side page data (the agent uses its own server tools).

On backends where in-process tools fail the `mcp_message` probe, the broker's tools are served through mcp-kit `serveInprocTools` over local HTTP.

### client-health

- **What it is**: Privacy-first client error and liveness reporting. It captures errors as reduced stacks with no messages, keeps a breadcrumb ring over built-in platform names plus a closed vocabulary the project declares, and detects stalls, render stalls and unclean exits. It runs invariants with repair and delivers through a queued reporter. The report schema is generated from the project's spec, so the client and the app's own ingest enforce the same allow-list.
- **Public surface**:
```ts
import type { z } from "zod"; import type { Clock, FetchLike, BackoffPolicy } from "base"; import type { Result } from "result";
import type { Form, PrimitiveComponents, UiRegistry } from "ui-contracts"; import type { KeyValueStorage } from "device";
export const REPORT_KINDS = ["error", "stall", "unclean_exit", "invariant", "user"] as const;
export const ERROR_SOURCES = ["window-error", "unhandled-rejection", "render-uncaught", "render-caught"] as const;
export const PLATFORM_BREADCRUMBS = ["boot", "route", "error", "visibility", "online", "pageshow"] as const;
export const LIMITS = { breadcrumbs: 200, frames: 12, detailKeys: 12, note: 2000, reportBytes: 40_960 } as const;
export type HealthValue = number | boolean | string;                   // strings match /^[A-Za-z0-9_.:-]{0,32}$/
export interface Device { ua: string; viewportW: number; viewportH: number; dpr: number; standalone: boolean; form: Form; reducedMotion: boolean }
export interface HealthSpec<B extends string> { breadcrumbs: readonly B[]; invariants: readonly Invariant[]; codes?: readonly string[]; knownMessages?: readonly [RegExp, string][] }
export function defineHealth<const B extends string>(s: HealthSpec<B>): HealthSpec<B | PlatformBreadcrumb>;
export function reportSchema<B extends string>(spec: HealthSpec<B>): z.ZodType<ClientReport<B>>;  // strict; breadcrumb names z.enum(spec)
export interface HealthEnv { storage: KeyValueStorage | null; send(r: ClientReport): Promise<number>; clock: Clock; build(): string | null; device(): Device; backoff: BackoffPolicy }
export interface ClientHealth<B extends string> { breadcrumb(name: B, data?: Record<string, unknown>): void;
  report(i: { kind: "user" | "invariant"; code: string; detail?: Record<string, unknown>; note?: string }): Promise<"sent" | "queued" | "skipped">;
  captureError(source: ErrorSource, error: unknown): void; rootErrorOptions(): { onUncaughtError(e: unknown): void; onCaughtError(e: unknown): void };
  runInvariants(): Promise<readonly { code: string; result: "healthy" | "repaired" | "broken" }[]>; recent(): readonly RecentReport[]; flush(o?: { force?: boolean }): Promise<void> }
export function createClientHealth<B extends string>(spec: HealthSpec<B>, env: HealthEnv): ClientHealth<B>;
export function reduceStack(stack: unknown, maxFrames?: number): string[];      // function@basename:line only
export declare const healthCopy: CopyNamespace<"health">;
// ./web: installHealth(h, { win?, beatMs?, stallMs?, staleRunMs? }), browserEnv({ storage, endpoint, fetch: FetchLike, clock, form() })  // build id from lifecycle/build BUILD_META_NAME
// ./server: ReportStore { record(r, receivedAt, account?); list({ since?, limit }) }, ReportRow,
//   ReportFailures: Failures<{ invalid: {} }> = defineFailures({ invalid: z.object({}) }), ReportFailure = FailureOf<typeof ReportFailures>,
//   createReportParser(spec): (body: unknown) => Result<ClientReport, ReportFailure>   // the route answers toErrorBody, 400
// ./react: createDiagnostics({ ui, health }) => { DiagnosticsSection }
// ./testing: reportStoreContract, describeReportStoreConformance(make, api), STACK_FIXTURES   ./testing/env, ./testing/report-store: fakes
```
- **Depends on**: base, result, device, ui-contracts, copy, lifecycle (`./build` only; `./web` reads `BUILD_META_NAME`), contract-kit (`./testing` only), ui-guard (dev), zod (peer), react (peer, `./react`).
- **Injected seams**: HealthEnv (storage, send, clock, build id, device facts, backoff policy); HealthSpec, shared by client and server; ReportStore (the app's Postgres implementation through pg-kit).
- **Conformance kit**: Sanitising fixtures: a message line shaped like a frame is rejected, and only tokens survive. reportSchema rejects:
  - an undeclared breadcrumb;
  - more than 200 breadcrumbs;
  - a detail with more than 12 keys;
  - an over-long note, or a note on any kind other than user;
  - an unknown device field.

  Delivery: 2xx dequeues, 400 and 503 drop, and 401, 429, 5xx and network errors are kept with a 30 s to 30 min backoff. A flush sends through base `retry` under `HealthEnv.backoff`, whose hook retries only the kept statuses. The queue cap is 20, keeping the newest, and each signature is sent at most once per hour. On the fake clock:
  - a 3 s gap while visible is a stall, and a sleep gap is not;
  - a late probe frame gives one render stall per episode;
  - a stale beat from another run gives unclean_exit;
  - two live tabs never clobber each other;
  - platform breadcrumbs are recorded from fake window events.

  `reportStoreContract` checks the upsert-by-signature count. The diagnostics view passes ui-guard's strict app profile.
- **Integration.** [Client health](../../packages/client-health/README.md) sends user notes only on explicit reports. The built-in user code is `problem`. Report codes otherwise come from the spec and fixed error and liveness vocabularies. Enforce the raw byte limit before decoding. The in-memory store counts occurrences by signature and authenticated account. Keep the queue in account-scoped storage, with one key per signature. Each browser installation has a separate visible-run marker. Call the installer cleanup and dispose the reporter on teardown.
- **Adoption plan.** In mobile-code, declare the existing safe breadcrumbs, codes and invariant checks in one spec, then adapt the authenticated sender and report store. Validate samples with the shared parser before switching ingestion. Mount diagnostics with the health namespace and retire the earlier reporter when the new one takes over so errors are counted once.
- **Lineage**:
  - mobile-code `runtime/health/{errors,reporter,ring,run,sanitize,invariants,install,breadcrumbs}.ts`, `shared/src/client-health.ts:41-116`, `account/DiagnosticsSection.tsx`: keeps everything: no stored message, the signature as name plus top frame, the schema allow-list, the device object and limits, the stall monitor, invariants with repair, delivery by status, and "report a problem". The vocabulary was a product enum with `mc.*` keys, and the reporter imported authRequest and the PWA store. The schema is now generated from the spec, and every dependency is injected.
  - timetracking and nestfinder `ErrorBoundary.tsx`: page errors were contained but never reported. app-shell's `onPageError` now receives `captureError("render-caught")`.
- **Not included**: Sentry or GlitchTip SDKs (they capture messages and URLs by default; reports go to the app's own ingest); symbolication, replay and tracing; widening the device object without review (each field is a privacy decision).

## Vocabulary shared with other domains

**Defined here for others:**
- copy: `MessageRef`, `Label`, `isLabel`, `Formatter`, `createFormatter`, `CopyNamespace`, `TranslationPack`, `LocaleStore`, `RichSegment`, and the Formatter kit (`formatterContract`, `./testing/formatter` `fixedFormatter`). ui-contracts imports `Label`, `MessageRef` and `Formatter` as types for `StateEntry.word`, `SpeakerSpec.label` and the Message and Row title props, and `isLabel` for its registry checks. ui-web's default Formatter is `createFormatter`.
- device: `KeyValueStorage`, `prefixed`, `storedItem`, `FORM_BREAKPOINT_PX`, `formForWidth`, `FormSource`, `KeyboardSlot`, `DisplayMode`, `tabId`. ui-web and client-health use them. Native transcripts receive a bounded viewport from their hosts.
- chat-state: `ChatRow`, `Author`, `ToolView`, `ProductFold`, `askProductFold`, `ChatTransport`, `TransportFailures`, `TransportFailure`, `TransportResult`, `httpTransport`, `ThreadSource`, `DraftStore`.
- app-shell: `AppManifest`, `Navigator`, `RouteCodec`, `ProductEvents`, `PageContext`, `ChatDock`, `LAYER_KINDS`, `layerStep`.
- installable: `ReloadHolds` (the single owner), `UpdateSource`, `UPDATE_POLICIES`, `PushApi`.
- agent-view: the reserved prefix `ui.` and its registry `uiEventTypes`, `UiEventBody`, `CLIENT_TOOLS`, `UiRequestBroker`.
- client-health: `HealthSpec`, `reportSchema`, `createReportParser`, `ReportStore`.
- Persisted strings: device-local keys are `${prefix}.*` through `prefixed()`. Page ids and route patterns persist in URLs. `ui.*` types are stored with `v` from `uiEventTypes`. Notification action ids are declared per app.

**Imported from other domains:**
- base: `Json`, `Cancel`, `Clock`, `systemClock`, `every`, `Random`, `IdSource`, `BackoffPolicy`, `retry`, `FetchLike`, and the fakes in `base/testing/*`. result: `Result`, `defineFailures`, `FailureOf`, `InvariantError`, and `result/http` `ErrorBody` and `toErrorBody`. log: `Logger`. contract-kit: `Contract`, `runContract`, `vitestApi`, `VitestApi`.
- agent-contract: `AgentEventBody`, `AgentCommand`, `AgentRequest`, `AnswerDecision`, `Decision`, `DecidedBy`, `Question`, `Part`, `Settings`, `Settled`, `ToolCall`, `ToolRef`, `Delivery`, `Notice`, `ToolFamily`, `InprocTool`, `checkDecision`; from `./transcript`, `Transcript` (with `offers`), `TranscriptItem`, `LoggedEvent = LogRow<AgentEventBody>` and `applyEvents`; from `./wire`, `DispatchRequest`; from `./testing/backend`, `createScriptedBackend`.
- agent-sessions: `./http` `createDispatchHandler`, which is the server end of `httpTransport`. createDispatchHandler maps 400, 401, 403 and 409 to ErrorBody (DispatchAuthFailures) and passes `tabId` into `turnFor`. Its `ownsRequest` option yields `rejected`.
- ask: `./form` (`FormState`, `choose`, `setOther`, `toDecision`, `fromDecision`, `clampPage`, `OTHER`); `./suspend` (`openAsks`, `answerSend`, `askCloser`); `askRequest`. chat-ui submits asks through `ChatStore.answerAsk`, and the app passes `askCloser` in agent-sessions' taps.
- approval-gate: `ProposalView.requestKey`. The app's proposal ProductFold uses it for `standsInFor`.
- event-log: `./feed` `LogRow`, `LogFeed`; root `defineEventTypes`, `EventTypeRegistry`, `Sink`, `composeVersionOf`, `createSink`; `./testing/log-feed` `memoryLogFeed`. log-stream: `./client` `createLogFeed`, which builds the instance the app injects.
- ui-contracts: `PrimitiveComponents`, `UiRegistry`, `SpeakerOf`, `IconOf`, `RowKindSpec`, `RowAction`, `Form`, `Viewport`, `ViewportSource`, `AnchorRef`, `ScrollMemory`, `Highlighter`, the highlight state, Page `restoreKey`, `SendKey` and `composerReturn`, and `compareSheetLayers`, `sheetRank` and `sheetLayerReducer`; `./testing/harness` `RendererHarness`; the fakes `./testing/viewport` `fakeViewport` and `./testing/highlighter` `recordingHighlighter`. motion: `FrameScheduler`. ui-web: the markdown content modules and `./testing/harness` `webHarness` (dev). ui-conformance (dev): `createHarnessFakes`.
- push (root): `PushPayload` (actions are `{ action, title }[]`), `pushPayloadSchema`, `presenceReportSchema`. lifecycle: `./build` `BUILD_META_NAME`. theme: the manifest's theme and background colours, read from the resolved theme in the app's Vite config.

## Measurements before choices are final

- **S1 Streaming over the real path.** Run galley on k3s behind its ingress, in an installed PWA on an iPhone. Log the arrival times of append-shaped `item_delta` rows against server emit times. Then check the 250 ms drain at 120 Hz with a 2,000-row transcript against ui-conformance's 0 px drift rule. If the ingress buffers or compresses, the ingress configuration changes, not the delta model.
- **S2 Keyboard and composer** in the chat home and the phone dock sheet, in a tab and standalone. Measure lift lag in frames, the post-dismiss stuck inset (WebKit #265578) and flashes on slot handover. A failure changes device's KeyboardSlot traces.
- **S3 Back, edge gestures and URLs** in both history modes. Check that the edge swipe never triggers browser back, that one back closes one layer, that dismiss-only never grows history length, that a cold deep link waits for readiness, and that Android hardware back works once. A failure changes `layerStep` or `installHistorySync`.
- **S4 Update flow.** Measure the time from deploy to detection on resume. Check that nothing reloads during a turn or with a draft, that chunk-error recovery works, and that a stale cache causes no reload loop.
- **S5 Install, push and presence on iOS 26.x.** Check the Add-to-Home-Screen guide against the current share sheet, subscription in standalone, send-to-banner latency, an action reaching the visible window, the badge, and foreground suppression. A changed share sheet changes `installableCopy` and the `ios-guide` state.
- **S6 Client health.** Run galley for a week on test phones and count stall and unclean_exit reports against known incidents to tune `stallMs` and `staleRunMs`.
- **S7 Dock across the breakpoint.** Resize across 768 px while a turn streams, and confirm the stream and draft survive with no remount.
- **S8 Client tools.** With two tabs and a phone on one account, ask the agent to highlight a list item. Measure the time from tool call to highlight, confirm that only the originating tab acts, and reload mid-request to confirm re-claim.
- **S9 Catalog typecheck cost (measured).** copy's `catalog-cost` script generates a 5-key and a 500-key namespace, each with a full translation and one `msg()` per key (70% plain strings with zero to two placeholders, 15% plural, 10% select, 5% rich), and runs `tsc --extendedDiagnostics` on each. Measured locally on a laptop with TypeScript 7.0.2 on Node 26.14.0, median of five runs, three times over: 5 keys gave 70,901 types, 166,906 instantiations and about 103 MB; 500 keys gave 80,980 types, 224,086 instantiations and about 116 MB. The 500 keys add 10,079 types and 57,180 instantiations on every run, against the CI budget of 100,000 added instantiations. Check time was 96 to 108 ms for either size, so the time the 500 keys add was within run-to-run noise. The cost on CI runners and in an editor's language service is unmeasured; the CI step writes its own numbers to the job summary on every run.

## Decisions

- **Router.** app-shell uses keel's own navigator (codec, dynamic routes, dismiss-only projection, boot gate). An app on TanStack Router can keep it until it adopts app-shell.
- **Rendering.** chat-ui binds to a React renderer through `PrimitiveComponents<R>`. A Swift or Kotlin client can consume portable fixtures and protocol data. React components and callbacks would need platform implementations. See the [mobile comparison](../../examples/native-comparison/README.md).
- **Locales.** keel's own namespaces (`chat`, `shell`, `installable`, `health`, `agent-view`) ship English and German.

## Open decisions

- **Which languages does galley need?** Each extra language is one translation pack per namespace.
