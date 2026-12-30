// ui-contracts/catalogue (neutral): the contract catalogue as JSON, for agents that compose pages from the
// primitives. It is built from CONTRACTS, the recipe values and presets, a prop table the compiler holds total
// over every primitive's props, and the specimen names as examples. A prop's type text over a closed set is
// written from that set's owner (CONTRACTS, the props' own lists, the composer's send keys), never by hand, so
// it cannot describe a kit that differs from the contracts. A snapshot test keeps it from changing unseen.

import { SWIPE_SIDES } from "@keel-kit/motion";
import { SHEET_DETENTS } from "@keel-kit/motion/layout";
import { SPACE_STEPS, STATUS_TONES } from "@keel-kit/tokens";
import { SEND_KEYS } from "./composer.ts";
import { CONTRACTS, eventProp, type PrimitiveEvent } from "./contracts.ts";
import { NOTICE_DISMISS_REASONS } from "./notices.ts";
import {
  type Capability,
  CONTENT_IDS,
  type ContentId,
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
  MENU_LAYOUTS,
  MENU_MORE,
  MENU_PLACEMENTS,
  POPOVER_ALIGNS,
  PRESENCES,
  type PrimitiveProps,
  SHEET_INITIAL_FOCUSES,
  SHEET_PLACEMENTS,
  SORT_DIRECTIONS,
  VIRTUAL_LIST_HOSTS,
} from "./props.ts";
import { RECIPE_PRESETS, RECIPE_VALUES } from "./recipes.ts";
import {
  ACTION_COMMITS,
  ACTION_REVERSALS,
  ACTION_TONES,
  CONSENT_WORDS,
  EDGE_REVERSALS,
  MAX_ACTIONS_PER_SIDE,
  SPEAKER_ALIGNS,
  STATE_ACTIVITIES,
} from "./registry.ts";
import { SPECIMEN_NOW, SPECIMENS } from "./specimens.ts";

/** One prop of a primitive. `type` is written as the props declare it, over a registry R. */
export interface CatalogueProp {
  readonly name: string;
  readonly type: string;
  readonly optional: boolean;
  readonly doc: string;
}

/** One event of a primitive and the callback prop a renderer reports it through. */
export interface CatalogueEvent {
  readonly name: string;
  /** `onLongPress`, or a path into an object prop such as `action.onPress`. */
  readonly prop: string;
}

/** A named type that prop types refer to, written out so a reader needs nothing else. */
export interface CatalogueType {
  /** The type as TypeScript text; other names in it are entries of `types` too. */
  readonly type: string;
  readonly doc: string;
}

/** One primitive in the catalogue. */
export interface CatalogueEntry {
  readonly id: PrimitiveId;
  /** The component a renderer's createUi returns for it (renderer packages ship createUi). */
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
  readonly events: readonly CatalogueEvent[];
  readonly capabilities: readonly string[];
  /** Each recipe param's closed values, and the value each preset picks. */
  readonly recipe: readonly {
    readonly param: string;
    readonly values: readonly string[];
    readonly presets: Readonly<Record<"rounded" | "ledger", string>>;
  }[];
  /** The props it takes whatever its axis value; with `members`, the props every member shares. */
  readonly props: readonly CatalogueProp[];
  /**
   * When the props depend on the axis value (a field's kind), the props each group of axis values adds to
   * `props`, the axis prop itself included; empty when they do not. A member whose axis prop is optional is the
   * one taken when the axis prop is left out.
   */
  readonly members: readonly CatalogueMember[];
  /** The names of its specimens in `@keel-kit/ui-contracts/specimens`. */
  readonly examples: readonly string[];
}

/** The props a primitive takes for some values of its axis. */
export interface CatalogueMember {
  /** The axis values this member covers. */
  readonly values: readonly string[];
  readonly props: readonly CatalogueProp[];
}

export interface CatalogueJson {
  /** The catalogue's own format; it changes when the shape of this JSON changes. */
  readonly format: 2;
  /** What each field of an entry means: tier, capabilities, events, states, variants, recipe, examples. */
  readonly glossary: Readonly<Record<string, string>>;
  /** What each capability lets a primitive do. */
  readonly capabilities: Readonly<Record<Capability, string>>;
  readonly forms: readonly string[];
  readonly pointerKinds: readonly string[];
  /** The smallest hit box per pointer kind, in px. */
  readonly hitMin: Readonly<Record<string, number>>;
  /** Lazy content modules a renderer ships beside the primitives, outside these contracts. */
  readonly content: readonly { readonly id: ContentId; readonly summary: string }[];
  /** Every named type the prop types use, written out. */
  readonly types: Readonly<Record<string, CatalogueType>>;
  /** The project registry R that closes the registry-driven axes: its shape and the rules defineRegistry checks. */
  readonly registry: {
    readonly doc: string;
    readonly type: string;
    readonly rules: readonly string[];
  };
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
type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (
  i: infer I,
) => void
  ? I
  : never;
type IsUnion<T> = [T] extends [UnionToIntersection<T>] ? false : true;
/** One member of a props union, docs total over its props, tied to the axis values it takes. */
type MemberDocs<T, A extends string> = T extends unknown
  ? {
      readonly values: readonly NonNullable<T[A & keyof T]>[];
      readonly props: PropDocs<T>;
    }
  : never;
/**
 * A primitive's prop docs: one doc per prop, or, for props that are a union by the axis (FieldProps by kind),
 * one entry per member, written whole. The catalogue lifts the docs every member shares into `props`.
 */
type EntryDocs<P extends PrimitiveId> =
  IsUnion<PrimitiveProps[P]> extends true
    ? {
        readonly members: readonly MemberDocs<
          PrimitiveProps[P],
          NonNullable<(typeof CONTRACTS)[P]["axis"]>
        >[];
      }
    : PropDocs<PrimitiveProps[P]>;
type AllPropDocs = { readonly [P in PrimitiveId]: EntryDocs<P> };

const r = (type: string, doc: string): RequiredDoc => ({ type, doc, optional: false });
const o = (type: string, doc: string): OptionalDoc => ({ type, doc, optional: true });

const readable = o("boolean", "Center a text column with a width relative to the type size.");
const children = r("N", "The content it lays out or holds.");
const childrenOpt = o("N", "Content after the text.");
const anchor = o("AnchorRef", "Makes it an anchor a Highlighter can point at.");
const disabled = o("boolean", "Shown disabled; it takes no input.");
const label = r("Label", "Its accessible name, and the words it shows.");
const labelOpt = o("Label", "Its accessible name.");
const icon = o("IconOf<R>", "A glyph from the registry's icon set.");
const action = o("{ label: Label; onPress(): void }", "A labelled command it offers.");
const gap = o("SpaceStep", "The gap between children, a step of the space scale.");
/**
 * A closed set's type text: its values joined as a union, each string in double quotes as TypeScript writes a
 * literal (`"sm" | "md"`), so a value never reads as a type name.
 */
const oneOf = (values: readonly (string | number)[]): string =>
  values.map((v) => (typeof v === "string" ? JSON.stringify(v) : String(v))).join(" | ");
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
  "Commands in order, with bound actions, copied values or a selection handler.",
);

/** The props every kind of field takes. */
const fieldBase = {
  label,
  labelHidden: o("boolean", "Keeps the label for assistive technology; the placeholder says it."),
  help: o("Label", "A hint under the field."),
  error: o("Label", "What is wrong with the value; shows the error state."),
  placeholder: o("Label", "Shown while it is empty."),
  size: sizeDoc("field"),
  disabled,
  readOnly: o("boolean", "Shown but not editable."),
  anchor,
} as const;

const readingPosition = {
  initialPosition: o(
    "{ id: string; offset: number }",
    "Restore the visible item or section and offset on mount.",
  ),
  onPositionChange: o(
    "(position: { id: string; offset: number } | null) => void",
    "Remember the visible section or item. A null position follows the configured edge.",
  ),
};
const PROP_DOCS: AllPropDocs = {
  text: {
    text: r("Label", "The words."),
    role: o(variants("text"), "The text role; a title role makes a heading."),
    level: o(oneOf([1, 2, 3, 4, 5, 6]), "A heading's level."),
    children: childrenOpt,
  },
  icon: {
    icon: r("IconOf<R>", "The glyph."),
    size: sizeDoc("icon"),
    label: o("Label", "Present: an image with this name. Absent: decorative."),
  },
  stack: {
    gap,
    align,
    fill: o("boolean", "Fill the available height around a scrolling child."),
    rail: o("boolean", "An app's navigation: quiet rows, buttons and headings on one left edge."),
    children,
  },
  inline: {
    steady: o("boolean", "Keeps the height of small buttons when they go."),
    spread: o("boolean", "The first child at the start and the rest at the end."),
    gap,
    align,
    wrap: o("boolean", "Lets the row wrap."),
    children,
  },
  grid: {
    columns: r('number | "fit"', 'A column count, or "fit" for as many as fit.'),
    minColumn: o("number", "The narrowest column in px, for fit."),
    gap,
    children,
  },
  inset: {
    space: r("SpaceStep", "The padding, a step of the space scale."),
    inline: o("SpaceStep", "The padding at the start and end, where it differs."),
    readable,
    children,
  },
  page: {
    ...readingPosition,
    landmark: o('"main" | "region"', "Use a named region when nested inside a main landmark."),
    paper: o("boolean", "One sheet of paper, such as a document, with the bar above it."),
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
    onCancel: o("() => void", "Called when a press is let go outside it or taken by a scroll."),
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
    expanded: o("boolean", "Whether the Popover anchored at it is open; adds the sign for it."),
    onPress,
    onMenu: o("() => void", "Makes it a split button whose second part opens a menu."),
    anchor,
  },
  link: {
    href: r("string", "Where it goes."),
    label,
    target: o(variants("link"), "Whether it leaves the app."),
    onPress: o("() => void", "Called instead of following href, for in-app navigation."),
    onPeek: o("() => void", "Called on a peek (long press, context menu); the owner shows a Peek."),
    anchor,
  },
  field: {
    members: [
      {
        values: ["text", "multiline"],
        props: {
          ...fieldBase,
          kind: o(oneOf(["text", "multiline"]), "One line or several; the default is text."),
          value: r("string", "The text."),
          focusOnMount: o("boolean", "Focus a newly opened editor and select its one line."),
          maxLength: o("number", "The most characters it takes; it says so once they are used up."),
          onInput: o("(value: string) => void", "Called on every edit."),
          onChange: o("(value: string) => void", "Called when the value is committed."),
          onSubmit: o("(value: string) => void", "Called on submit."),
        },
      },
      {
        values: ["select"],
        props: {
          ...fieldBase,
          kind: r(oneOf(["select"]), "A choice of options."),
          value: r("string", "The chosen option's value."),
          options: r("OptionProps[]", "The choices (value, label, icon?, disabled?)."),
          onChange: o("(value: string) => void", "Called with the chosen value."),
        },
      },
      {
        values: ["tags"],
        props: {
          ...fieldBase,
          kind: r(oneOf(["tags"]), "A list of tags."),
          value: r("string[]", "The tags, in order."),
          onChange: o("(value: string[]) => void", "Called with the list of tags when it changes."),
        },
      },
    ],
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
    labelled: o(
      "boolean",
      "A line of settings: the label shows in front, and the options stand at the end.",
    ),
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
    pressed: o(
      "boolean",
      "A filter or choice that is on (aria-pressed). Not the pressed state, which is a pointer held down and which no prop reaches.",
    ),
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
    empty: o("boolean", "The current search returned no matches."),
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
    toggled: o(
      "ToggleOf<R>[]",
      "Its toggle actions that are on; each shows its inverseLabel and inverseIcon.",
    ),
    onOpen: o("() => void", "Called when the row is opened."),
    onAction: o("(action: ActionOf<R>) => void", "Called with a committed action."),
    onPeek: o("() => void", "Called on a peek (long press, context menu)."),
    onExpand: o("(expanded: boolean) => void", "Called when a tree row is expanded or collapsed."),
    onSwipeOpen: o(
      "(side: SwipeSide) => void",
      "Called when it settles open on a side, showing that side's actions.",
    ),
    onSwipeClose: o("() => void", "Called when the open row goes back to rest without an action."),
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
    busy: o("boolean", "Its title names something that is happening now, and moves quietly."),
    onToggle: o("(folded: boolean) => void", "Called when it folds or opens."),
    children,
    anchor,
  },
  "key-value": {
    items: r("{ key: Label; value: Label }[]", "The pairs, in order."),
    size: sizeDoc("key-value"),
    anchor,
  },
  stat: {
    label,
    value: r("Label", "The figure, already formatted."),
    delta: o("Label", "The change, already formatted."),
    deltaTone: o(oneOf(DELTA_TONES), "Whether the change is good."),
    anchor,
  },
  notice: {
    placement: r(
      variants("notice"),
      "Where it shows. One toast at a time; page: the bottom edge of the Page it is drawn in.",
    ),
    tone: o("StatusTone", "Its tone."),
    title: o("Label", "Its title."),
    message: o("Label", "Its message."),
    icon,
    action,
    other: o("{ label: Label; onPress(): void }", "A second way out, ahead of the action."),
    dismissible: o("boolean", "Shows a dismiss control."),
    onDismiss: o(
      "(reason: NoticeDismissReason) => void",
      "Called when it leaves without its owner closing it: the person, a timeout or a newer toast.",
    ),
  },
  "live-region": {
    text: r("Label", "What is announced."),
    live: o(variants("live-region"), "Polite or assertive."),
    hidden: o("boolean", "Announce without showing."),
    short: o("boolean", "One line, cut short where it has no room."),
    calls: o("boolean", "Stands out, because somebody has to do something."),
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
    shape: o(variants("progress"), "A bar, or a ring as small as an icon. Default bar."),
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
    tone: o("StatusTone", "Whether what it says is good, bad or neither."),
    color: o("EntityColor", "A data colour, as a dot before the words: a hex or a series index."),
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
    readable,
    kind: r(variants("sheet"), "Its kind; a confirm outranks other sheets."),
    title: r("Label", "Its title."),
    open,
    placement: o(
      oneOf(SHEET_PLACEMENTS),
      "Where it sits on a wide screen: a dialog over the page, or beside the page that stays in use. Drawn in a Page, side is a column beside its content.",
    ),
    size: sizeDoc("sheet"),
    detents: o("SheetDetent[]", "The heights it settles at when it rises from the bottom."),
    rank: o("number", "Stack order among open sheets."),
    source: o("AnchorRef", "What it grows out of and returns focus to."),
    initialFocus: r(oneOf(SHEET_INITIAL_FOCUSES), "Where focus goes when it opens."),
    dismissible: o("boolean", "false: only its own buttons close it."),
    onDismiss: onDismissOpt,
    onDetent: o("(detent: SheetDetent) => void", "Called when it settles at a detent."),
    onMinimizeChange: o("(minimized: boolean) => void", "Called when it minimizes or comes back."),
    children,
    actions: o("N", "Its buttons, in one row below the content. The main one last."),
  },
  menu: {
    label,
    items,
    value: o(
      "string",
      "The id of the chosen item; makes the items choices of which one holds. For a menu without children.",
    ),
    children: o("N", "The target. The menu then opens from it and from a More button."),
    trigger: o(
      "MenuTrigger",
      "Brings the button that opens it. Without this or children it is open while mounted.",
    ),
    layout: o(oneOf(MENU_LAYOUTS), "How to arrange the target and the More button."),
    more: o(
      oneOf(MENU_MORE),
      "When the More button shows: always, on hover and focus (always on touch), or never beside a target with its own buttons.",
    ),
    surface: o(
      "string",
      "The name under which the app's menu policy may change it; TEXT_SURFACES lists the renderer's own.",
    ),
    textTarget: o(
      "() => TextMenuTarget | null",
      "Captures an editor's selection. Without it, text selected in the target can still be copied.",
    ),
    onPoint: o(
      "(active: boolean) => void",
      "The mouse or keyboard focus came to the target or left it.",
    ),
    onTarget: o("(point: MenuPoint | null) => void", "Resolve the pointer or current selection."),
    onSelect: o("(id: string) => void", "Called for a command without its own action."),
    onDismiss: onDismissOpt,
  },
  popover: {
    label,
    open,
    anchor: r("AnchorRef", "What it points at."),
    placement: o(variants("popover"), "Where it sits."),
    align: o(oneOf(POPOVER_ALIGNS), "How it aligns to its anchor."),
    initialFocus: o(
      oneOf(["first", "none"]),
      "none: the keys stay where they are, and Tab goes into it. Default first.",
    ),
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
    trailing: o("N", "An action beside the drawer title."),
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
    nameHidden: o("boolean", "Keeps the speaker's name for assistive technology only."),
    under: o("N", "A quiet line under its bubble, on the same side."),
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
    controls: o("N", "Controls in a row under the draft, before the buttons."),
    onChange: r("(value: string) => void", "Called on every edit."),
    onSend: r("(value: string) => void", "Called to send."),
    onQueue: o("(value: string) => void", "Called to queue while work runs."),
    onStop: o("() => void", "Called to stop the work."),
    paused: o(
      oneOf(["send", "stop"]),
      "Cannot be used for a moment, and keeps its place and the focus.",
    ),
    onAttach: o("() => void", "Shows an attach control."),
    hasAttachments: o("boolean", "A draft can send attachments alone."),
    onFocusChange: o("(focused: boolean) => void", "Reports draft focus and blur."),
    focusRef: o("(focus: (() => void) | null) => void", "Receives a focus command while mounted."),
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
    ...readingPosition,
    label,
    items: r("readonly T[]", "The items."),
    itemKey: r("(item: T) => string", "A stable key per item."),
    renderItem: r("(item: T, index: number) => N", "Draws one item."),
    anchor: r(variants("virtual-list"), "The edge it stays anchored to (end for a conversation)."),
    host: r(oneOf(VIRTUAL_LIST_HOSTS), "Whether it scrolls itself or its page does."),
    role: roleDoc("virtual-list", "Its role."),
    estimateSize: o("number", "An item's estimated height in px."),
    endRequest: o("number", "Change to resume following the end of an end-anchored list."),
    showItem: o(
      "{ key: string }",
      "Brings this item on screen and focuses it. Each object asks once.",
    ),
    holdPrependDuringGesture: o("boolean", "Holds prepended items while a finger is down."),
    tabFrom: o("number", "The first item whose controls are Tab stops; arrow keys reach the rest."),
    skip: o(
      "{ label: Label; onPress(): void }",
      "A first stop that leads past the list, visible while focused.",
    ),
    jump: o(
      "{ label: Label; labelHidden?: boolean; onPress(): void }",
      "A button over the end of the list; labelHidden leaves its arrow only.",
    ),
    onStartReached: o("() => void", "Called near the start (page in older items)."),
    onEndReached: o("() => void", "Called near the end."),
  },
  "document-frame": {
    title: r("Label", "The document's title."),
    src: r(
      "string",
      "The document address. The renderer may require an explicit host trust policy.",
    ),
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
    tabs: r(
      "{ id: string; label: Label; closable?: boolean; disabled?: boolean }[]",
      "The tabs, in order.",
    ),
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
    value: o(
      "{ now: number; min: number; max: number }",
      "The size it controls, in px, when the parent knows it.",
    ),
    reversed: o("boolean", "The size grows as the sash moves toward the start."),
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

/** A union of words written as the catalogue writes closed sets: `a | b | c`. */
const words = (values: readonly (string | number)[]): string => oneOf(values);

/**
 * Every named type a prop type or another entry here refers to. R is the project registry (see `registry`), N
 * the renderer's node type and T a virtual list's item type; Record and Blob are the platform's own.
 */
const TYPES: Readonly<Record<string, CatalogueType>> = {
  Label: {
    type: "MessageRef | DataLabel",
    doc: "Every word a primitive shows: a message of a copy catalog, or data shown as it is. Never a bare string.",
  },
  MessageRef: {
    type: "{ ns: string; key: string; args?: Record<string, string | number> }",
    doc: "A message by its copy namespace id and key, with its arguments; worded in the person's locale.",
  },
  DataLabel: {
    type: "{ data: string }",
    doc: "Words a person or the agent wrote (a title, a file name), shown as they are.",
  },
  AnchorRef: {
    type: "{ id: string }",
    doc: "An opaque reference to an anchorable primitive on screen; the renderer makes it and only it reads it.",
  },
  EntityColor: {
    type: "{ hex: string } | { series: number }",
    doc: "A colour that belongs to data: an exact #rrggbb hex, or the index (0 or more) of a theme series colour.",
  },
  SpaceStep: { type: words(SPACE_STEPS), doc: "A step of the theme's space scale." },
  StatusTone: { type: words(STATUS_TONES), doc: "A status tone of the theme." },
  SheetDetent: { type: words(SHEET_DETENTS), doc: "A height a sheet settles at." },
  SwipeSide: {
    type: oneOf(SWIPE_SIDES),
    doc: "A row's side: lead at the reading start (swiped toward the end), trail at the other edge.",
  },
  NoticeDismissReason: {
    type: words(NOTICE_DISMISS_REASONS),
    doc: "Why a notice left: a newer toast evicted it, it timed out, or the person dismissed it.",
  },
  OptionProps: {
    type: "{ value: string; label: Label; icon?: I; disabled?: boolean }",
    doc: "One option of a segmented control, a search scope or a select field. I is IconOf<R> where given, else string.",
  },
  MenuPoint: {
    type: "{ x: number; y: number; height?: number }",
    doc: "A place in the viewport. With a height it is a line of text, which the menu leaves clear.",
  },
  MenuHit: {
    type: "{ text: string; link?: string; image?: string }",
    doc: 'What a menu was opened on: the selected text ("" without a selection) and the address of the link or image.',
  },
  TextMenuTarget: {
    type: "{ selected: string; readOnly: boolean; valid: () => boolean; replace: (text: string) => void; selectAll?: () => void; focus: () => void; undo?: (() => void) | null; redo?: (() => void) | null }",
    doc: "Snapshots a selection and applies edits through its owner while the snapshot is current. undo and redo are null while there is nothing to take back or repeat, and absent without a history.",
  },
  MenuItemProps: {
    type: "{ id: string; label: Label; hint?: Label; icon?: I; danger?: boolean; disabled?: boolean; checked?: boolean; shortcut?: string; section?: string; copy?: string; run?: (hit: MenuHit) => void }",
    doc: "One command of a menu or a peek: hint is a second line, danger reads as destructive, checked makes it a toggle, shortcut shows keys such as Mod+Shift+Z, a line separates two sections (MENU_SECTIONS lists those with a place of their own), copy copies a fixed text and run is its own action. I is IconOf<R>.",
  },
  MenuTrigger: {
    type: `{ label: Label; name?: Label; placement?: ${words(MENU_PLACEMENTS)} }`,
    doc: "The quiet button that opens a menu: its label and a caret. name is the accessible name where the label alone says too little.",
  },
  DecisionOption: {
    type: `{ id: string; label: Label; role: ${words(DECISION_ROLES)} }`,
    doc: "An answer. Primary is filled and stands last, the others in the order given.",
  },
  TableColumn: {
    type: `{ id: string; label: Label; align?: ${words(COLUMN_ALIGNS)}; sortable?: boolean }`,
    doc: "One column of a table; its cells are keyed by its id.",
  },
  DroppedFile: {
    type: "{ name: string; type: string; size: number; blob: Blob }",
    doc: "A file handed over by a drop or a picker: its name, media type, size in bytes and contents.",
  },
  RowLead: {
    type: [
      '{ type: "none" }',
      '{ type: "status"; state: StateRef<R> }',
      '{ type: "icon"; icon: IconOf<R> }',
      '{ type: "tile"; icon: IconOf<R>; tone: StatusTone | "accent" }',
      '{ type: "code"; code: Label }',
      '{ type: "avatar"; label: Label; color?: EntityColor; src?: string }',
      '{ type: "swatch"; color: EntityColor }',
      '{ type: "select"; on: boolean }',
    ].join(" | "),
    doc: "A row's reading-start slot. A state mark always sits here.",
  },
  RowFact: {
    type: [
      '{ type: "text"; text: Label }',
      '{ type: "time"; at: number }',
      '{ type: "count"; count: number; label: (count: number) => Label }',
      '{ type: "code"; code: Label }',
      '{ type: "status"; state: StateRef<R> }',
    ].join(" | "),
    doc: "One fact of a row's meta line. A time is epoch ms, worded by the Formatter; a count's label is a function from the count to a copy message whose plural takes it, so a count fact is not JSON (JSON.stringify drops the function) and code that builds the row supplies it. A time or count that is not a finite number is left out.",
  },
  RowTrail: {
    type: [
      '{ type: "none" }',
      '{ type: "chevron" }',
      '{ type: "fact"; fact: RowFact<R> }',
      '{ type: "badge"; count: number }',
      '{ type: "check" }',
      '{ type: "switch"; checked: boolean }',
      '{ type: "status"; state: StateRef<R> }',
    ].join(" | "),
    doc: "A row's reading-end slot.",
  },
  StateRef: {
    type: "{ domain: keyof R.states; value: keyof R.states[domain] }",
    doc: "One state of the registry, by its domain and value.",
  },
  IconOf: { type: "R.icons.ids[number]", doc: "An icon id of the registry's icon set." },
  ActionOf: { type: "keyof R.actions", doc: "An action id of the registry." },
  ToggleOf: {
    type: "keyof R.actions",
    doc: "An action id of the registry whose commit is toggle.",
  },
  RowKindOf: { type: "keyof R.rowKinds", doc: "A row kind of the registry." },
  SpeakerOf: { type: "keyof R.speakers", doc: "A speaker of the registry." },
  UiRegistry: {
    type: "{ icons: IconSet; actions: Record<string, RowAction>; rowKinds: Record<string, RowKindSpec>; states: Record<string, Record<string, StateEntry>>; speakers: Record<string, SpeakerSpec> }",
    doc: "The project registry R, checked by defineRegistry (see `registry`).",
  },
  IconSet: {
    type: "{ ids: string[]; glyphs: Record<string, unknown> }",
    doc: "An icon set made with defineIcons from @keel-kit/icons: the base icons and a project's own; its ids are the icon ids, and glyphs holds the drawing of each id, which defineIcons writes. Never written by hand.",
  },
  RowAction: {
    type: `{ label: Label; inverseLabel?: Label; icon: IconOf<R>; inverseIcon?: IconOf<R>; tone: ${words(ACTION_TONES)}; commit: ${words(ACTION_COMMITS)}; reversal: ${words(ACTION_REVERSALS)}; consent?: true }`,
    doc: "One action a row can swipe open or offer in its menu. commit: remove takes the row out, toggle flips a state (inverseLabel shows while it is on), open navigates, confirm asks first, more opens the menu. reversal: undo offers an Undo, inverse offers the opposite action, retained keeps the row, none is irreversible.",
  },
  RowKindSpec: {
    type: "{ leading: ActionOf<R>[]; trailing: ActionOf<R>[] }",
    doc: "The actions a row kind swipes open, edge first: a full swipe commits the first action of a side.",
  },
  StateEntry: {
    type: `{ word: Label; code: string; tone: StatusTone; glyph?: IconOf<R>; activity: ${words(STATE_ACTIVITIES)} }`,
    doc: "One state of a state domain: its word, a short code unique in the domain, its tone, a glyph and how it moves.",
  },
  SpeakerSpec: {
    type: `{ label: Label; glyph?: IconOf<R>; align: ${words(SPEAKER_ALIGNS)} }`,
    doc: "Who speaks a message, and where the messages sit.",
  },
  N: {
    type: "unknown",
    doc: "The renderer's node type (a React node in the React renderers): the content a primitive holds, usually other primitives. Not JSON: a page built as data gives each child as a primitive of its own.",
  },
  T: {
    type: "unknown",
    doc: "The type of a virtual list's items: whatever the owner lists; itemKey and renderItem take one.",
  },
};

/** The rules defineRegistry checks; a registry that breaks one throws InvariantError naming it. */
const REGISTRY_RULES: readonly string[] = [
  `At most ${MAX_ACTIONS_PER_SIDE} actions on each side of a row kind, and no action twice in one kind.`,
  `The first (edge) action of a side is reversible (${EDGE_REVERSALS.join(", ")}) unless it commits confirm.`,
  "reversal none only with commit confirm.",
  "A toggle has an inverseLabel.",
  `Consent is never a swipe: no row kind names an action marked consent, or one whose key reads as consent (${CONSENT_WORDS.join(", ")}, inflected, negated or prefixed as in approved, disallow or reapprove; "always" only beside consent or scope words, and never "allowList"; see isConsentKey). Nouns such as approval and approvals return false. Mark consent actions explicitly with consent: true. Consent goes through a Decision.`,
  "A row kind names only declared actions; every icon and glyph is in the icon set, and every action has an icon.",
  "Every label, word and inverse label is a copy Label with words in it (a DataLabel holds a letter or digit), never a bare string.",
  "The registry defineRegistry returns is frozen: change the table before the call, never after.",
  "Each state has a code, unique in its domain; tones, commits, reversals, activities and aligns come from their closed sets.",
];

/** What each capability lets a primitive do. */
const CAPABILITY_DOCS: { readonly [C in Capability]: string } = {
  press: "Takes a press, with press feedback of one of motion's press kinds.",
  swipe: "Swipes open its row kind's actions; a full swipe commits the edge action.",
  peek: "Reports a peek (long press, context menu) through onPeek; the owner shows a Peek.",
  morph: "Grows out of its source and back (a sheet from its source anchor).",
  tree: "Can be a tree node, with a level and expanded.",
  anchor:
    "Takes an anchor prop: an AnchorRef can point at it, and a Highlighter sets its highlight state.",
};

/** What each lazy content module is. */
const CONTENT_DOCS: { readonly [C in ContentId]: string } = {
  markdown: "Rendered markdown, from a renderer's ./markdown subpath.",
  terminal: "A terminal's screen, from a renderer's ./terminal subpath.",
  editor: "A code editor, from a renderer's ./editor subpath.",
};

/** What each field of a catalogue entry means. */
const GLOSSARY: Readonly<Record<string, string>> = {
  component:
    "The component name a renderer package's createUi(registry) returns for the primitive; renderer packages ship separately.",
  summary: "What the primitive is for.",
  tier: "The order renderers build primitives in. 0: text, layout and static display. 1: controls, lists, rows and notices. 2: overlays and conversation. 3: desktop and content-heavy primitives.",
  roles: "The ARIA roles it may take; the first is its default.",
  axis: "The prop that carries its variant, or null.",
  variants: "The variant values the contract closes; empty when the axis is registry-driven.",
  registry: "The registry table whose keys are its variants (rowKinds, states, speakers), or null.",
  sizes: "Its size values; empty when it has none.",
  states:
    "The states a renderer stamps as data-state. highlight is set only by a Highlighter; a specimen with drive harness reaches its state through the renderer's harness, and its `how` says how.",
  events: "What it reports to its owner, each through the callback prop named beside it.",
  capabilities: "What it can do; see the top-level capabilities.",
  recipe:
    "The theme's closed choices for it, stamped as data attributes; presets give each one's pick.",
  props:
    "Its neutral props. Names in a type are entries of the top-level types; R is the project registry, N the renderer's node type. A string in double quotes is that literal value.",
  members:
    "When the props depend on its axis value (a field's kind): each member's values and the props they add to props, the axis prop included. Pick the member whose values hold yours; the member whose axis prop is optional applies when it is left out. Empty when the props are the same for every value.",
  examples: `Its specimen names in @keel-kit/ui-contracts/specimens. Their times are SPECIMEN_NOW (${SPECIMEN_NOW}, 2026-01-01T00:00:00Z).`,
  content:
    "Lazy content modules a renderer ships outside these contracts; their props are the renderer's.",
};

const componentName = (id: string): string =>
  id
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

type Docs = Readonly<Record<string, RequiredDoc | OptionalDoc>>;
interface UnionDocs {
  readonly members: readonly { readonly values: readonly string[]; readonly props: Docs }[];
}

/** No primitive has a prop named `members`, so its presence marks a union's docs. */
const isUnionDocs = (docs: Docs | UnionDocs): docs is UnionDocs => Object.hasOwn(docs, "members");

const propsOf = (docs: Docs): CatalogueProp[] =>
  Object.entries(docs).map(([name, d]) => ({
    name,
    type: d.type,
    optional: d.optional,
    doc: d.doc,
  }));

const sameProp = (a: CatalogueProp, b: CatalogueProp): boolean =>
  a.type === b.type && a.optional === b.optional && a.doc === b.doc;

/**
 * A primitive's props and members. For a union, a prop every member declares alike is shared; the rest stays
 * with its member, so a reader never sees a prop required that its kind does not take.
 */
function entryProps(docs: Docs | UnionDocs): {
  readonly props: readonly CatalogueProp[];
  readonly members: readonly CatalogueMember[];
} {
  if (!isUnionDocs(docs)) return { props: propsOf(docs), members: [] };
  const all = docs.members.map((m) => ({ values: [...m.values], props: propsOf(m.props) }));
  const [first] = all;
  const shared = (first?.props ?? []).filter((p) =>
    all.every((m) => m.props.some((q) => q.name === p.name && sameProp(p, q))),
  );
  const names = new Set(shared.map((p) => p.name));
  return {
    props: shared,
    members: all.map((m) => ({
      values: m.values,
      props: m.props.filter((p) => !names.has(p.name)),
    })),
  };
}

/** The catalogue, built afresh from the contracts. Agents read it to compose pages from primitives only. */
export function catalogue(): CatalogueJson {
  const primitives = PRIMITIVE_IDS.map((id): CatalogueEntry => {
    const c = CONTRACTS[id];
    const values: Readonly<Record<string, readonly string[]>> = RECIPE_VALUES[id];
    const rounded: Readonly<Record<string, string>> = RECIPE_PRESETS.rounded[id];
    const ledger: Readonly<Record<string, string>> = RECIPE_PRESETS.ledger[id];
    const { props, members } = entryProps(PROP_DOCS[id]);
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
      events: c.events.map((name: PrimitiveEvent<PrimitiveId>) => ({
        name,
        prop: eventProp(id, name),
      })),
      capabilities: [...c.capabilities],
      recipe: Object.entries(values).map(([param, list]) => ({
        param,
        values: [...list],
        presets: { rounded: rounded[param] ?? "", ledger: ledger[param] ?? "" },
      })),
      props,
      members,
      examples: SPECIMENS.filter((s) => s.id === id).map((s) => s.name),
    };
  });
  return {
    format: 2,
    glossary: { ...GLOSSARY },
    capabilities: { ...CAPABILITY_DOCS },
    forms: [...FORMS],
    pointerKinds: [...POINTER_KINDS],
    hitMin: { ...HIT_MIN },
    content: CONTENT_IDS.map((id) => ({ id, summary: CONTENT_DOCS[id] })),
    types: Object.fromEntries(
      Object.entries(TYPES).map(([name, t]): [string, CatalogueType] => [name, { ...t }]),
    ),
    registry: {
      doc: "The project's vocabulary, made with defineRegistry and passed to a renderer's createUi. Its keys close the registry-driven axes: a row's kind, a status mark's state and a message's speaker.",
      type: "UiRegistry",
      rules: [...REGISTRY_RULES],
    },
    primitives,
  };
}
