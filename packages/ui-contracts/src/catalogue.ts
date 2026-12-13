// ui-contracts/catalogue (neutral): the contract catalogue as JSON, for agents that compose pages from the
// primitives. It is built from CONTRACTS, the recipe values and presets, a prop table the compiler holds total
// over every primitive's props, and the specimen names as examples. A prop's type text over a closed set is
// written from that set's owner (CONTRACTS, the props' own lists, the composer's send keys), never by hand, so
// it cannot describe a kit that differs from the contracts. A snapshot test keeps it from changing unseen.

import { SEND_KEYS } from "./composer.ts";
import { CONTRACTS } from "./contracts.ts";
import {
  CONTENT_IDS,
  FORMS,
  HIT_MIN,
  POINTER_KINDS,
  PRIMITIVE_IDS,
  type PrimitiveId,
} from "./primitives.ts";
import {
  COLUMN_ALIGNS,
  DECISION_ROLES,
  DELTA_TONES,
  KEY_MODIFIERS,
  LAYOUT_ALIGNS,
  POPOVER_ALIGNS,
  PRESENCES,
  type PrimitiveProps,
  SHEET_INITIAL_FOCUSES,
  SORT_DIRECTIONS,
  VIRTUAL_LIST_HOSTS,
} from "./props.ts";
import { RECIPE_PRESETS, RECIPE_VALUES } from "./recipes.ts";
import { SPECIMENS } from "./specimens.ts";

/** One prop of a primitive. `type` is written as the props declare it, over a registry R. */
export interface CatalogueProp {
  readonly name: string;
  readonly type: string;
  readonly optional: boolean;
  readonly doc: string;
}

/** One primitive in the catalogue. */
export interface CatalogueEntry {
  readonly id: PrimitiveId;
  /** The component a renderer's createUi returns for it. */
  readonly component: string;
  readonly summary: string;
  readonly tier: number;
  readonly roles: readonly string[];
  readonly axis: string | null;
  readonly variants: readonly string[];
  /** The registry table whose keys are its variants, when the axis is registry-driven. */
  readonly registry: string | null;
  readonly sizes: readonly string[];
  readonly states: readonly string[];
  readonly events: readonly string[];
  readonly capabilities: readonly string[];
  /** Each recipe param's closed values, and the value each preset picks. */
  readonly recipe: readonly {
    readonly param: string;
    readonly values: readonly string[];
    readonly presets: Readonly<Record<"rounded" | "ledger", string>>;
  }[];
  readonly props: readonly CatalogueProp[];
  /** The names of its specimens in `@keel-kit/ui-contracts/specimens`. */
  readonly examples: readonly string[];
}

export interface CatalogueJson {
  /** The catalogue's own format; it changes when the shape of this JSON changes. */
  readonly format: 1;
  readonly forms: readonly string[];
  readonly pointerKinds: readonly string[];
  /** The smallest hit box per pointer kind, in px. */
  readonly hitMin: Readonly<Record<string, number>>;
  /** Lazy content modules a renderer ships beside the primitives. */
  readonly content: readonly string[];
  readonly primitives: readonly CatalogueEntry[];
}

type RequiredDoc = { readonly type: string; readonly doc: string; readonly optional: false };
type OptionalDoc = { readonly type: string; readonly doc: string; readonly optional: true };

type AllKeys<T> = T extends unknown ? keyof T & string : never;
type OptionalKeys<T> = T extends unknown
  ? { [K in keyof T]-?: object extends Pick<T, K> ? K & string : never }[keyof T]
  : never;
/** A doc per prop, optional exactly where the prop is (in any member of a union, like FieldProps). */
type PropDocs<T> = { readonly [K in Exclude<AllKeys<T>, OptionalKeys<T>>]: RequiredDoc } & {
  readonly [K in OptionalKeys<T>]: OptionalDoc;
};
type AllPropDocs = { readonly [P in PrimitiveId]: PropDocs<PrimitiveProps[P]> };

const r = (type: string, doc: string): RequiredDoc => ({ type, doc, optional: false });
const o = (type: string, doc: string): OptionalDoc => ({ type, doc, optional: true });

const children = r("N", "The content it lays out or holds.");
const childrenOpt = o("N", "Content after the text.");
const anchor = o("AnchorRef", "Makes it an anchor a Highlighter can point at.");
const disabled = o("boolean", "Shown disabled; it takes no input.");
const label = r("Label", "Its accessible name, and the words it shows.");
const labelOpt = o("Label", "Its accessible name.");
const icon = o("IconOf<R>", "A glyph from the registry's icon set.");
const action = o("{ label: Label; onPress(): void }", "A labelled command it offers.");
const gap = o("SpaceStep", "The gap between children, a step of the space scale.");
/** A closed set's type text: its values joined as a union. */
const oneOf = (values: readonly (string | number)[]): string => values.join(" | ");
/** The type text of a primitive's variant axis, from its contract. */
const variants = (id: PrimitiveId): string => oneOf(CONTRACTS[id].variants);
const align = o(oneOf(LAYOUT_ALIGNS), "How children align across the main axis.");
const sizeDoc = (id: PrimitiveId): OptionalDoc => o(oneOf(CONTRACTS[id].sizes), "Its size.");
const roleDoc = (id: PrimitiveId, doc: string): OptionalDoc => o(oneOf(CONTRACTS[id].roles), doc);
/** A prop's own states: the contract's, without "highlight", which only a Highlighter sets. */
const statesOf = (id: PrimitiveId): string =>
  oneOf(CONTRACTS[id].states.filter((state: string) => state !== "highlight"));
const onPress = o("() => void", "Called on a press.");
const onDismiss = r("() => void", "Called when it is dismissed; the owner closes it.");
const onDismissOpt = o("() => void", "Called when it is dismissed; the owner closes it.");
const open = r("boolean", "Whether it is open; the owner holds it.");
const items = r(
  "MenuItemProps<IconOf<R>>[]",
  "Commands: id, label, icon?, danger?, disabled?, checked?, section?.",
);

const PROP_DOCS: AllPropDocs = {
  text: {
    text: r("Label", "The words."),
    role: o(variants("text"), "The text role; a title role makes a heading."),
    level: o("1..6", "A heading's level."),
    children: childrenOpt,
  },
  icon: {
    icon: r("IconOf<R>", "The glyph."),
    size: sizeDoc("icon"),
    label: o("Label", "Present: an image with this name. Absent: decorative."),
  },
  stack: { gap, align, children },
  inline: { gap, align, wrap: o("boolean", "Lets the row wrap."), children },
  grid: {
    columns: r('number | "fit"', 'A column count, or "fit" for as many as fit.'),
    minColumn: o("number", "The narrowest column in px, for fit."),
    gap,
    children,
  },
  inset: { space: r("SpaceStep", "The padding, a step of the space scale."), children },
  page: {
    title: r("Label", "The page's title."),
    restoreKey: o("string", "Remembers the scroll offset under this key (ScrollMemory)."),
    children,
  },
  divider: { orientation: o(variants("divider"), "Its direction.") },
  press: {
    kind: r(variants("press"), "Which press feedback it shows (motion's press kinds)."),
    label: labelOpt,
    disabled,
    onPress,
    onLongPress: o("() => void", "Called on a long press."),
    children,
  },
  button: {
    variant: o(variants("button"), "Its emphasis."),
    size: sizeDoc("button"),
    label: r("Label", "Its name; required even when only the icon shows."),
    icon,
    iconOnly: o("boolean", "Shows only the icon; the label stays its accessible name."),
    busy: o("boolean", "Shows work in progress and takes no press."),
    disabled,
    onPress,
    onMenu: o("() => void", "Makes it a split button whose second part opens a menu."),
    anchor,
  },
  link: {
    href: r("string", "Where it goes."),
    label,
    target: o(variants("link"), "Whether it leaves the app."),
    onPress: o("() => void", "Called instead of following href, for in-app navigation."),
    anchor,
  },
  field: {
    kind: o(variants("field"), "What it takes; default text."),
    label,
    help: o("Label", "A hint under the field."),
    error: o("Label", "What is wrong with the value; shows the error state."),
    placeholder: o("Label", "Shown while it is empty."),
    size: sizeDoc("field"),
    disabled,
    readOnly: o("boolean", "Shown but not editable."),
    anchor,
    value: r("string | readonly string[]", "The value; a list for tags."),
    options: r("OptionProps[]", "For select: the choices (value, label, icon?, disabled?)."),
    onInput: o("(value: string) => void", "Called on every edit (text, multiline)."),
    onChange: o("(value) => void", "Called when the value is committed."),
    onSubmit: o("(value: string) => void", "Called on submit (text, multiline)."),
  },
  form: {
    label: labelOpt,
    busy: o("boolean", "Shows that it is submitting."),
    onSubmit: r("() => void", "Called on submit."),
    children,
  },
  switch: {
    label,
    checked: r("boolean", "On or off."),
    busy: o("boolean", "Shows the change in progress."),
    disabled,
    onChange: o("(checked: boolean) => void", "Called with the new value."),
  },
  checkbox: {
    label,
    checked: r('boolean | "mixed"', "Checked, unchecked or mixed."),
    disabled,
    onChange: o("(checked: boolean) => void", "Called with the new value."),
  },
  segmented: {
    label,
    options: r("OptionProps<IconOf<R>>[]", "The segments (value, label, icon?, disabled?)."),
    value: r("string", "The selected segment's value."),
    size: sizeDoc("segmented"),
    disabled,
    onChange: o("(value: string) => void", "Called with the chosen value."),
  },
  chip: {
    kind: o(variants("chip"), "What it is for."),
    label,
    size: sizeDoc("chip"),
    icon,
    pressed: o("boolean", "A filter or choice that is on."),
    count: o("number", "A count it shows."),
    status: o("StateRef<R>", "A status chip's state."),
    disabled,
    onToggle: o("(pressed: boolean) => void", "Called when it is toggled."),
    onRemove: o("() => void", "Shows a remove control (input chips)."),
    onOpen: o("() => void", "Called when it is opened."),
    anchor,
  },
  search: {
    label,
    query: r("string", "The query."),
    placeholder: o("Label", "Shown while it is empty."),
    scopes: o("OptionProps[]", "Scopes to search in."),
    scope: o("string", "The chosen scope."),
    open: o("boolean", "Expanded for typing."),
    onQuery: r("(query: string) => void", "Called on every edit."),
    onScope: o("(scope: string) => void", "Called with the chosen scope."),
    onClose: o("() => void", "Called when it is closed."),
  },
  list: {
    label: labelOpt,
    role: roleDoc("list", "Its role; default list."),
    children,
  },
  row: {
    kind: r("RowKindOf<R>", "The registry row kind: it decides the swipe actions."),
    title: r("Label", "The row's title."),
    lead: o(
      "RowLead<R>",
      "The reading-start slot: status, icon, tile, code, avatar, swatch or select.",
    ),
    facts: o("RowFact<R>[]", "The meta line: text, time, count, code or status facts."),
    trail: o("RowTrail<R>", "The reading-end slot: chevron, fact, badge, check, switch or status."),
    size: sizeDoc("row"),
    role: roleDoc("row", "Its role, from its list."),
    level: o("number", "Tree depth."),
    expanded: o("boolean", "A tree row that is expanded."),
    selected: o("boolean", "Selected."),
    current: o("boolean", "The row being shown."),
    unseen: o("boolean", "Not yet seen."),
    disabled,
    loading: o("boolean", "Still loading its content."),
    offered: o("ActionOf<R>[]", "The kind's actions this row has handlers for."),
    onOpen: o("() => void", "Called when the row is opened."),
    onAction: o("(action: ActionOf<R>) => void", "Called with a committed action."),
    onPeek: o("() => void", "Called on a peek (long press, context menu)."),
    onExpand: o("(expanded: boolean) => void", "Called when a tree row is expanded or collapsed."),
    anchor,
  },
  section: {
    label: labelOpt,
    variant: o(variants("section"), "Grouped rows on a ground, or plain."),
    count: o("number", "A count beside the label."),
    action,
    footer: o("Label", "A line under the rows."),
    collapsed: o("boolean", "Collapsed to its header."),
    onToggle: o("(collapsed: boolean) => void", "Makes it collapsible."),
    children,
    anchor,
  },
  card: {
    variant: o(variants("card"), "Its emphasis."),
    title: o("Label", "Its title."),
    subtitle: o("Label", "A line under the title."),
    foldable: o("boolean", "Can fold to its title."),
    folded: o("boolean", "Folded."),
    onToggle: o("(folded: boolean) => void", "Called when it folds or opens."),
    children,
    anchor,
  },
  "key-value": { items: r("{ key: Label; value: Label }[]", "The pairs, in order."), anchor },
  stat: {
    label,
    value: r("Label", "The figure, already formatted."),
    delta: o("Label", "The change, already formatted."),
    deltaTone: o(oneOf(DELTA_TONES), "Whether the change is good."),
    anchor,
  },
  notice: {
    placement: r(variants("notice"), "Where it shows; one toast at a time."),
    tone: o("StatusTone", "Its tone."),
    title: o("Label", "Its title."),
    message: o("Label", "Its message."),
    icon,
    action,
    destructive: o("boolean", "A destructive outcome: a toast stays longer (NOTICE_MS)."),
    dismissible: o("boolean", "Shows a dismiss control."),
    onDismiss: onDismissOpt,
  },
  "live-region": {
    text: r("Label", "What is announced."),
    live: o(variants("live-region"), "Polite or assertive."),
    hidden: o("boolean", "Announce without showing."),
  },
  "empty-state": {
    kind: o(variants("empty-state"), "Why there is nothing to show."),
    title: r("Label", "Its title."),
    body: o("Label", "Its explanation."),
    icon,
    action,
  },
  progress: {
    label,
    value: o("number", "From 0 to 1; absent while the amount is unknown."),
  },
  badge: {
    tone: o(variants("badge"), "Its tone."),
    size: sizeDoc("badge"),
    count: o("number", "The count; absent: a dot."),
    label: o("Label", "What is counted, for assistive technology."),
  },
  tag: {
    kind: o(variants("tag"), "A plain fact or a code."),
    label: r("Label", "The words."),
    color: o("EntityColor", "A data colour: a hex or a series index."),
  },
  "status-mark": {
    state: r("StateRef<R>", "The registry state it shows."),
    size: sizeDoc("status-mark"),
    showWord: o("boolean", "Shows the state's word or code beside the glyph."),
  },
  swatch: {
    color: r("EntityColor", "The data colour."),
    label: o("Label", "What the colour stands for."),
    size: sizeDoc("swatch"),
  },
  avatar: {
    kind: o(variants("avatar"), "Who or what it stands for."),
    label: r("Label", "Its name; initials come from it."),
    src: o("string", "A picture."),
    icon,
    color: o("EntityColor", "A data colour."),
    presence: o(oneOf(PRESENCES), "Presence."),
    size: sizeDoc("avatar"),
  },
  image: {
    src: r("string", "The image address."),
    alt: r("Label | null", "Its description; null: decorative."),
    width: o("number", "Intrinsic width, to keep the space while it loads."),
    height: o("number", "Intrinsic height."),
  },
  sheet: {
    kind: r(variants("sheet"), "Its kind; a confirm outranks other sheets."),
    title: r("Label", "Its title."),
    open,
    size: sizeDoc("sheet"),
    detents: o("SheetDetent[]", "The heights it settles at."),
    rank: o("number", "Stack order among open sheets."),
    source: o("AnchorRef", "What it grows out of and returns focus to."),
    initialFocus: r(oneOf(SHEET_INITIAL_FOCUSES), "Where focus goes when it opens."),
    dismissible: o("boolean", "false: only its own buttons close it."),
    onDismiss: onDismissOpt,
    onDetent: o("(detent: SheetDetent) => void", "Called when it settles at a detent."),
    onMinimizeChange: o("(minimized: boolean) => void", "Called when it minimizes or comes back."),
    children,
  },
  menu: {
    label,
    items,
    onSelect: r("(id: string) => void", "Called with the chosen command."),
    onDismiss: onDismissOpt,
  },
  popover: {
    label,
    open,
    anchor: r("AnchorRef", "What it points at."),
    placement: o(variants("popover"), "Where it sits."),
    align: o(oneOf(POPOVER_ALIGNS), "How it aligns to its anchor."),
    onDismiss,
    children,
  },
  peek: {
    variant: r(variants("peek"), "Commands, or a preview with commands."),
    label,
    open,
    anchor: r("AnchorRef", "What it grew out of."),
    items: o("MenuItemProps<IconOf<R>>[]", "Its commands."),
    preview: o("N", "The preview content."),
    onSelect: o("(id: string) => void", "Called with the chosen command."),
    onDismiss,
  },
  drawer: {
    label,
    open,
    edge: o(variants("drawer"), "The edge it slides from."),
    onDismiss,
    children,
  },
  bar: {
    edge: r(variants("bar"), "The edge it sits on."),
    title: o("Label", "Its title."),
    leading: o("N", "Content at the reading start."),
    trailing: o("N", "Content at the reading end."),
    children: o("N", "Content in the middle."),
  },
  toolbar: { label, children },
  message: {
    speaker: r("SpeakerOf<R>", "The registry speaker."),
    title: o("Label", "A heading above the text."),
    at: o("number", "When it was written, epoch ms."),
    streaming: o("boolean", "Still arriving."),
    children,
    anchor,
  },
  composer: {
    label,
    value: r("string", "The draft."),
    placeholder: o("Label", "Shown while it is empty."),
    state: o(statesOf("composer"), "What the conversation is doing."),
    queued: o("number", "Messages waiting to be sent."),
    sendKey: o(oneOf(SEND_KEYS), "Which key sends; COMPOSER_RETURN decides each Return."),
    onChange: r("(value: string) => void", "Called on every edit."),
    onSend: r("(value: string) => void", "Called to send."),
    onQueue: o("(value: string) => void", "Called to queue while work runs."),
    onStop: o("() => void", "Called to stop the work."),
    onAttach: o("() => void", "Shows an attach control."),
  },
  decision: {
    variant: o(variants("decision"), "What is asked."),
    title: r("Label", "The question."),
    body: o("N", "What the answer changes."),
    options: r(
      "DecisionOption[]",
      `The answers: id, label and role (${DECISION_ROLES.join(", ")}).`,
    ),
    state: o(statesOf("decision"), "Where the decision stands."),
    onDecide: r("(option: string) => void", "Called with the chosen answer."),
    anchor,
  },
  code: {
    kind: o(variants("code"), "What the text is."),
    code: r("DataLabel", "The text, shown as it is."),
    language: o("string", "A language id for highlighting."),
    label: o("Label", "Its name, such as a file name."),
    wrap: o("boolean", "Wraps long lines."),
    anchor,
  },
  "virtual-list": {
    label,
    items: r("readonly T[]", "The items."),
    itemKey: r("(item: T) => string", "A stable key per item."),
    renderItem: r("(item: T, index: number) => N", "Draws one item."),
    anchor: r(variants("virtual-list"), "The edge it stays anchored to (end for a conversation)."),
    host: r(oneOf(VIRTUAL_LIST_HOSTS), "Whether it scrolls itself or its page does."),
    role: roleDoc("virtual-list", "Its role."),
    estimateSize: o("number", "An item's estimated height in px."),
    holdPrependDuringGesture: o("boolean", "Holds prepended items while a finger is down."),
    onStartReached: o("() => void", "Called near the start (page in older items)."),
    onEndReached: o("() => void", "Called near the end."),
  },
  "document-frame": {
    title: r("Label", "The document's title."),
    src: r("string", "The document address."),
    onLoad: o("() => void", "Called once it has loaded."),
  },
  table: {
    label,
    columns: r(
      "TableColumn[]",
      `The columns: id, label, align? (${COLUMN_ALIGNS.join(", ")}), sortable?.`,
    ),
    rows: r("{ id: string; cells: Record<string, Label> }[]", "The rows, cells by column id."),
    sort: o(`{ column: string; direction: ${oneOf(SORT_DIRECTIONS)} }`, "The current sort."),
    onSort: o("(column: string) => void", "Called with the column to sort by."),
    onSelect: o("(row: string) => void", "Called with a chosen row."),
    anchor,
  },
  tabs: {
    label,
    tabs: r("{ id; label: Label; closable?; disabled? }[]", "The tabs."),
    value: r("string", "The selected tab's id."),
    onChange: r("(id: string) => void", "Called with the chosen tab."),
    onClose: o("(id: string) => void", "Called to close a tab."),
  },
  key: {
    label: r("Label", "Its name, and its text unless it has an icon."),
    icon,
    kind: o(variants("key"), "A character key or a function key."),
    size: sizeDoc("key"),
    modifier: o(oneOf(KEY_MODIFIERS), "A modifier key's state."),
    disabled,
    onPress: r("() => void", "Called on a press."),
  },
  sash: {
    label,
    orientation: o(variants("sash"), "Its direction."),
    value: o("{ now; min; max }", "The size it controls, in px."),
    atMinimum: o("boolean", "At its minimum."),
    atMaximum: o("boolean", "At its maximum."),
    disabled,
    onDragStart: r("() => void", "Called when a drag starts."),
    onDrag: r("(delta: number) => void", "Called with px moved since the start."),
    onDragEnd: r("() => void", "Called when a drag ends."),
    onReset: o("() => void", "Called to reset (a double press)."),
  },
  "file-drop": {
    label,
    accept: o("string[]", "Media types or extensions it takes."),
    multiple: o("boolean", "Takes several files."),
    busy: o("boolean", "Shows work in progress."),
    error: o("Label", "What went wrong."),
    disabled,
    onFiles: r("(files: DroppedFile[]) => void", "Called with the files: name, type, size, blob."),
  },
};

const componentName = (id: string): string =>
  id
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

/** The catalogue, built afresh from the contracts. Agents read it to compose pages from primitives only. */
export function catalogue(): CatalogueJson {
  const primitives = PRIMITIVE_IDS.map((id): CatalogueEntry => {
    const c = CONTRACTS[id];
    const values: Readonly<Record<string, readonly string[]>> = RECIPE_VALUES[id];
    const rounded: Readonly<Record<string, string>> = RECIPE_PRESETS.rounded[id];
    const ledger: Readonly<Record<string, string>> = RECIPE_PRESETS.ledger[id];
    const docs: Readonly<Record<string, RequiredDoc | OptionalDoc>> = PROP_DOCS[id];
    return {
      id,
      component: componentName(id),
      summary: c.summary,
      tier: c.tier,
      roles: [...c.roles],
      axis: c.axis,
      variants: [...c.variants],
      registry: c.registry,
      sizes: [...c.sizes],
      states: [...c.states],
      events: [...c.events],
      capabilities: [...c.capabilities],
      recipe: Object.entries(values).map(([param, list]) => ({
        param,
        values: [...list],
        presets: { rounded: rounded[param] ?? "", ledger: ledger[param] ?? "" },
      })),
      props: Object.entries(docs).map(([name, d]) => ({
        name,
        type: d.type,
        optional: d.optional,
        doc: d.doc,
      })),
      examples: SPECIMENS.filter((s) => s.id === id).map((s) => s.name),
    };
  });
  return {
    format: 1,
    forms: [...FORMS],
    pointerKinds: [...POINTER_KINDS],
    hitMin: { ...HIT_MIN },
    content: [...CONTENT_IDS],
    primitives,
  };
}
