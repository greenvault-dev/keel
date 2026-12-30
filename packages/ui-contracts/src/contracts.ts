// The contract table: per primitive its purpose, ARIA roles, its one variant axis, sizes, the states a
// renderer stamps (`data-state`), the events it emits, its capabilities and its build tier. Values another
// package owns are imported, never copied: press kinds and sheet detents from motion, text roles from tokens.

import { PRESS_KINDS } from "@keel-kit/motion";
import { SHEET_DETENTS } from "@keel-kit/motion/layout";
import { InvariantError } from "@keel-kit/result/invariant";
import { TEXT_ROLES } from "@keel-kit/tokens";
import { deepFreeze } from "./frozen.ts";
import type { AriaRole, Capability, PrimitiveId, RegistryAxis, Tier } from "./primitives.ts";

/** One primitive's closed vocabularies. An empty list means the primitive has none of that kind. */
export interface ContractData {
  /** What the primitive is for, in one sentence (the catalogue shows it). */
  readonly summary: string;
  /** The ARIA roles it may take; the first is its default. */
  readonly roles: readonly AriaRole[];
  /** The prop that carries the variant (`variant`, `kind`, `edge`, ...), or null when it has none. */
  readonly axis: string | null;
  /** The variant values, when the contract closes them; empty when the axis is registry-driven. */
  readonly variants: readonly string[];
  /** The registry table the variant values come from, or null when the contract closes them. */
  readonly registry: RegistryAxis | null;
  readonly sizes: readonly string[];
  /** The states a renderer stamps; "highlight" exactly on primitives with the anchor capability. */
  readonly states: readonly string[];
  /**
   * What the primitive reports to its owner. A renderer reports each event through one callback prop, named by
   * eventProp: `on` and the event in PascalCase ("long-press" is onLongPress) unless EVENT_PROPS routes it
   * elsewhere. The renderer harness records them by these names.
   */
  readonly events: readonly string[];
  readonly capabilities: readonly Capability[];
  readonly tier: Tier;
}

/** Every primitive's contract. Total over PRIMITIVE_IDS; each list is a closed literal tuple. */
export const CONTRACTS = {
  text: {
    summary: "Words set in one of the text roles; a heading when its role is a title.",
    roles: ["none", "heading"],
    axis: "role",
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- isolatedDeclarations needs the written type
    variants: TEXT_ROLES as typeof TEXT_ROLES,
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  icon: {
    summary: "One glyph of the registry's icon set; decorative unless it is given a label.",
    roles: ["img", "none"],
    axis: null,
    variants: [],
    registry: null,
    sizes: ["sm", "md", "lg"],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  stack: {
    summary: "Lays its children out in a column with a gap from the space scale.",
    roles: ["none"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  inline: {
    summary: "Lays its children out in a row that may wrap, with a gap from the space scale.",
    roles: ["none"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  grid: {
    summary: "Lays its children out in columns, fixed or as many as fit.",
    roles: ["none"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  inset: {
    summary: "Pads its child by a step of the space scale.",
    roles: ["none"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  page: {
    summary: "The main region of a screen, with its title and a remembered scroll position.",
    roles: ["main"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: ["position-change"],
    capabilities: [],
    tier: 0,
  },
  divider: {
    summary: "A separator between groups of content.",
    roles: ["separator", "none"],
    axis: "orientation",
    variants: ["horizontal", "vertical"],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  press: {
    summary:
      "The press behaviour under every pressable primitive: frames, hold and cancel by press kind.",
    roles: [],
    axis: "kind",
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- isolatedDeclarations needs the written type
    variants: PRESS_KINDS as typeof PRESS_KINDS,
    registry: null,
    sizes: [],
    states: ["rest", "pressed", "held"],
    events: ["press", "long-press", "cancel"],
    capabilities: ["press"],
    tier: 1,
  },
  button: {
    summary: "A labelled action; icon-only buttons keep the label as their accessible name.",
    roles: ["button"],
    axis: "variant",
    variants: ["primary", "secondary", "quiet", "danger", "danger-solid", "link", "tinted"],
    registry: null,
    sizes: ["sm", "md", "lg"],
    states: ["rest", "pressed", "busy", "disabled", "highlight"],
    events: ["press", "menu"],
    capabilities: ["press", "morph", "anchor"],
    tier: 1,
  },
  link: {
    summary: "Navigates to a location; an external link opens outside the app.",
    roles: ["link"],
    axis: "target",
    variants: ["internal", "external"],
    registry: null,
    sizes: [],
    states: ["rest", "pressed", "highlight"],
    events: ["press", "peek"],
    capabilities: ["press", "peek", "anchor"],
    tier: 1,
  },
  field: {
    summary:
      "A labelled input with help and error text: one line, several lines, a choice or a list of tags.",
    roles: ["textbox", "combobox"],
    axis: "kind",
    variants: ["text", "multiline", "select", "tags"],
    registry: null,
    sizes: ["sm", "md", "lg"],
    states: ["rest", "focused", "filled", "error", "disabled", "readonly", "highlight"],
    events: ["input", "change", "submit"],
    capabilities: ["anchor"],
    tier: 1,
  },
  form: {
    summary: "Groups fields that submit together.",
    roles: ["form"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest", "busy"],
    events: ["submit"],
    capabilities: [],
    tier: 1,
  },
  switch: {
    summary: "Turns one setting on or off, taking effect at once.",
    roles: ["switch"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["off", "on", "busy", "disabled"],
    events: ["change"],
    capabilities: ["press"],
    tier: 1,
  },
  checkbox: {
    summary: "Marks one item of a set as chosen; mixed when only some of its children are.",
    roles: ["checkbox"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["off", "on", "mixed", "disabled"],
    events: ["change"],
    capabilities: ["press"],
    tier: 1,
  },
  segmented: {
    summary: "Picks one of two to five options shown side by side.",
    roles: ["tablist", "tab"],
    axis: null,
    variants: [],
    registry: null,
    sizes: ["xs", "sm", "md"],
    states: ["rest", "selected", "disabled"],
    events: ["change"],
    capabilities: ["press", "morph"],
    tier: 1,
  },
  chip: {
    summary: "A compact filter, input, choice, lens or status token.",
    roles: ["button", "option"],
    axis: "kind",
    variants: ["filter", "input", "choice", "lens", "status"],
    registry: null,
    sizes: ["sm", "md"],
    states: ["rest", "pressed", "selected", "disabled", "highlight"],
    events: ["toggle", "remove", "open"],
    capabilities: ["press", "peek", "morph", "anchor"],
    tier: 1,
  },
  search: {
    summary: "A query field with optional scopes that opens over its content.",
    roles: ["searchbox"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest", "open", "querying", "empty"],
    events: ["query", "scope", "close"],
    capabilities: ["morph"],
    tier: 1,
  },
  list: {
    summary: "Holds rows: a plain list, a list to choose from, or a tree.",
    roles: ["list", "listbox", "tree"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 1,
  },
  row: {
    summary:
      "One item of a list: lead, title, facts and trail, with swipe actions from its row kind.",
    roles: ["listitem", "row", "treeitem", "option"],
    axis: "kind",
    variants: [],
    registry: "rowKinds",
    sizes: ["sm", "md", "lg"],
    states: [
      "rest",
      "pressed",
      "held",
      "selected",
      "current",
      "unseen",
      "disabled",
      "loading",
      "open",
      "armed",
      "leaving",
      "highlight",
    ],
    events: ["open", "action", "peek", "expand", "swipe-open", "swipe-close"],
    capabilities: ["press", "swipe", "peek", "tree", "anchor"],
    tier: 1,
  },
  section: {
    summary: "A labelled group of rows or content, grouped as a block or plain.",
    roles: ["group", "heading"],
    axis: "variant",
    variants: ["grouped", "plain"],
    registry: null,
    sizes: [],
    states: ["rest", "sticky", "collapsed", "highlight"],
    events: ["action", "toggle"],
    capabilities: ["anchor"],
    tier: 1,
  },
  card: {
    summary: "A self-contained block of content that may fold.",
    roles: ["group", "article"],
    axis: "variant",
    variants: ["plain", "attention"],
    registry: null,
    sizes: [],
    states: ["rest", "folded", "open", "highlight"],
    events: ["toggle"],
    capabilities: ["anchor"],
    tier: 1,
  },
  "key-value": {
    summary: "Pairs of a name and its value, read as a description list.",
    roles: ["group", "list"],
    axis: null,
    variants: [],
    registry: null,
    sizes: ["sm", "md"],
    states: ["rest", "highlight"],
    events: [],
    capabilities: ["anchor"],
    tier: 0,
  },
  stat: {
    summary: "One figure with its label and an optional change since last time.",
    roles: ["group"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest", "highlight"],
    events: [],
    capabilities: ["anchor"],
    tier: 0,
  },
  notice: {
    summary:
      "Tells the person something happened: a toast, a line in place, a banner, or at the bottom edge of its page.",
    roles: ["status", "alert"],
    axis: "placement",
    variants: ["toast", "inline", "banner", "page"],
    registry: null,
    sizes: [],
    states: ["entering", "rest", "leaving"],
    events: ["action", "dismiss", "timeout"],
    capabilities: [],
    tier: 1,
  },
  "live-region": {
    summary:
      "Announces changing text to assistive technology; the only owner of the status and alert roles.",
    roles: ["status", "alert"],
    axis: "live",
    variants: ["status", "alert"],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  "empty-state": {
    summary:
      "Stands in for content that is empty, still loading or failed, with an optional action.",
    roles: ["status"],
    axis: "kind",
    variants: ["empty", "loading", "error"],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: ["action"],
    capabilities: [],
    tier: 1,
  },
  progress: {
    summary: "Shows how far a task has come, or that it is under way when that is unknown.",
    roles: ["progressbar"],
    axis: "shape",
    variants: ["bar", "ring"],
    registry: null,
    sizes: [],
    states: ["determinate", "indeterminate"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  badge: {
    summary: "A count or dot that asks for attention or simply counts.",
    roles: ["status"],
    axis: "tone",
    variants: ["attention", "neutral"],
    registry: null,
    sizes: ["sm", "md"],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  tag: {
    summary: "A short fact or code, optionally in a data colour.",
    roles: ["none"],
    axis: "kind",
    variants: ["fact", "code"],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  "status-mark": {
    summary: "Draws one state of a registry state domain as its glyph, word or code.",
    roles: ["img"],
    axis: "domain",
    variants: [],
    registry: "states",
    sizes: ["sm", "md", "lg"],
    states: ["static", "busy"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  swatch: {
    summary: "Shows a data colour, optionally named.",
    roles: ["img", "none"],
    axis: null,
    variants: [],
    registry: null,
    sizes: ["sm", "md"],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  avatar: {
    summary: "Stands for a person or a device by picture, initials or glyph, with its presence.",
    roles: ["img"],
    axis: "kind",
    variants: ["person", "device"],
    registry: null,
    sizes: ["sm", "md", "lg"],
    states: ["rest", "online", "offline"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  image: {
    summary: "A picture with its alternative text, or decorative.",
    roles: ["img", "none"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["loading", "rest", "error"],
    events: [],
    capabilities: [],
    tier: 0,
  },
  sheet: {
    summary:
      "A layer over the page: a modal task, a standalone surface without a scrim, or a confirmation.",
    roles: ["dialog", "alertdialog"],
    axis: "kind",
    variants: ["modal", "standalone", "confirm"],
    registry: null,
    sizes: ["fit", ...SHEET_DETENTS] as readonly ["fit", ...typeof SHEET_DETENTS],
    states: ["rest", "dragging", "settling", "minimized", "dismissing"],
    events: ["dismiss", "detent", "minimize-change"],
    capabilities: ["morph"],
    tier: 2,
  },
  menu: {
    summary:
      "Commands, or choices of which one holds, shown in place, from a button of its own or from a target.",
    roles: ["menu", "menuitem", "menuitemcheckbox", "menuitemradio", "button"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: ["target", "point", "select", "dismiss"],
    capabilities: [],
    tier: 2,
  },
  popover: {
    summary: "A surface anchored to a control, on a side of it or docked at the keyboard edge.",
    roles: ["dialog"],
    axis: "placement",
    variants: ["below", "above", "beside", "dock"],
    registry: null,
    sizes: [],
    states: ["closed", "open"],
    events: ["dismiss"],
    capabilities: ["morph"],
    tier: 2,
  },
  peek: {
    summary: "A preview or menu opened from a pressed item, as a popover or, on a phone, a sheet.",
    // In a sheet it is a group: the sheet around it is the dialog.
    roles: ["menu", "menuitem", "menuitemcheckbox", "dialog", "group"],
    axis: "variant",
    variants: ["menu", "preview"],
    registry: null,
    sizes: [],
    states: ["closed", "open", "sheeted"],
    events: ["select", "dismiss"],
    capabilities: ["morph"],
    tier: 2,
  },
  drawer: {
    summary: "A panel that slides in from the start or end edge.",
    roles: ["dialog", "navigation"],
    axis: "edge",
    variants: ["start", "end"],
    registry: null,
    sizes: [],
    states: ["closed", "open", "dragging"],
    events: ["dismiss"],
    capabilities: [],
    tier: 2,
  },
  bar: {
    summary: "The top or bottom bar of a screen, with leading and trailing controls.",
    roles: ["banner", "toolbar"],
    axis: "edge",
    variants: ["top", "bottom"],
    registry: null,
    sizes: [],
    states: ["rest", "minimized"],
    events: [],
    capabilities: [],
    tier: 1,
  },
  toolbar: {
    summary: "A row of controls that act on the same content.",
    roles: ["toolbar"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest"],
    events: [],
    capabilities: [],
    tier: 1,
  },
  message: {
    summary: "One turn of a conversation by a registry speaker.",
    roles: ["article"],
    axis: "speaker",
    variants: [],
    registry: "speakers",
    sizes: [],
    states: ["rest", "streaming", "highlight"],
    events: [],
    capabilities: ["anchor"],
    tier: 2,
  },
  composer: {
    summary: "Writes and sends a message, queues one while work runs, and stops that work.",
    roles: ["group", "textbox"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["idle", "typing", "working", "deciding", "offline"],
    events: ["change", "send", "queue", "stop", "attach", "focus-change"],
    capabilities: [],
    tier: 2,
  },
  decision: {
    summary:
      "Asks the person to approve a request or answer a question, with its options as buttons.",
    roles: ["group", "alert"],
    axis: "variant",
    variants: ["approval", "question"],
    registry: null,
    sizes: [],
    states: ["pending", "answering", "answered", "offline", "highlight"],
    events: ["decide"],
    capabilities: ["anchor"],
    tier: 2,
  },
  code: {
    summary: "Source code, a diff or a log, set in the mono face.",
    roles: ["code"],
    axis: "kind",
    variants: ["code", "diff", "log"],
    registry: null,
    sizes: [],
    states: ["rest", "wrapped", "highlight"],
    events: [],
    capabilities: ["anchor"],
    tier: 3,
  },
  "virtual-list": {
    summary: "A long list that renders only what is visible, anchored at its start or its end.",
    roles: ["list", "log", "feed"],
    axis: "anchor",
    variants: ["start", "end"],
    registry: null,
    sizes: [],
    states: ["rest", "paging", "pinned"],
    events: ["start-reached", "end-reached", "position-change"],
    capabilities: [],
    tier: 2,
  },
  "document-frame": {
    summary: "Shows a separate document, isolated from the app.",
    roles: ["document"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["loading", "rest", "error"],
    events: ["load"],
    capabilities: [],
    tier: 3,
  },
  table: {
    summary: "Rows of cells under labelled columns, optionally sortable.",
    roles: ["table", "grid"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest", "highlight"],
    events: ["sort", "select"],
    capabilities: ["anchor"],
    tier: 3,
  },
  tabs: {
    summary: "A strip of open documents to switch between; not navigation.",
    roles: ["tablist", "tab"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest", "selected", "disabled"],
    events: ["change", "close"],
    capabilities: ["press"],
    tier: 3,
  },
  key: {
    summary:
      "One key of an on-screen keyboard row, a character or a function key, that keeps the editor's focus.",
    roles: ["button"],
    axis: "kind",
    variants: ["char", "fn"],
    registry: null,
    sizes: ["sm", "md", "lg"],
    states: ["rest", "pressed", "armed", "locked", "disabled"],
    events: ["press"],
    capabilities: ["press"],
    tier: 3,
  },
  sash: {
    summary: "A bar dragged, or moved by keys, to resize the panes beside it.",
    roles: ["separator"],
    axis: "orientation",
    variants: ["vertical", "horizontal"],
    registry: null,
    sizes: [],
    states: ["rest", "dragging", "at-minimum", "at-maximum", "disabled"],
    events: ["drag-start", "drag", "drag-end", "reset"],
    capabilities: [],
    tier: 3,
  },
  "file-drop": {
    summary: "Takes files dropped on it or picked through it.",
    roles: ["button"],
    axis: null,
    variants: [],
    registry: null,
    sizes: [],
    states: ["rest", "over", "busy", "error", "disabled"],
    events: ["files"],
    capabilities: [],
    tier: 3,
  },
} as const;

/** The contract table is total over the primitive ids; this fails the typecheck otherwise. */
CONTRACTS satisfies { readonly [P in PrimitiveId]: ContractData };

type Contracts = typeof CONTRACTS;

/** A primitive's variants, as a closed literal union; never for a registry-driven axis (see PrimitiveProps). */
export type Variant<P extends PrimitiveId> = Contracts[P]["variants"][number];
/** A primitive's sizes; never when it has none. */
export type Size<P extends PrimitiveId> = Contracts[P]["sizes"][number];
/** The states a renderer stamps on a primitive. */
export type State<P extends PrimitiveId> = Contracts[P]["states"][number];
/** The events a primitive emits. */
export type PrimitiveEvent<P extends PrimitiveId> = Contracts[P]["events"][number];
/** The ARIA roles a primitive may take. */
export type Role<P extends PrimitiveId> = Contracts[P]["roles"][number];
/**
 * The events a renderer reports through a prop other than `on` + the event in PascalCase: the action of a
 * section, an empty state or a notice is its `action` prop's onPress, and a notice's timeout reaches onDismiss
 * with the reason "timeout".
 */
export const EVENT_PROPS: {
  readonly [P in PrimitiveId]?: { readonly [E in PrimitiveEvent<P>]?: string };
} = {
  section: { action: "action.onPress" },
  "empty-state": { action: "action.onPress" },
  notice: { action: "action.onPress", timeout: "onDismiss" },
};

/**
 * The callback prop that reports a primitive's event: `onLongPress` for "long-press", `action.onPress` for a
 * section's action. A primitive that is not in CONTRACTS, or an event outside its `events`, from data or an
 * untyped caller, throws InvariantError: a made-up prop name would never fire.
 */
export function eventProp<P extends PrimitiveId>(id: P, event: PrimitiveEvent<P>): string {
  const contracts: Readonly<Record<string, ContractData>> = CONTRACTS;
  const contract = Object.hasOwn(contracts, id) ? contracts[id] : undefined;
  if (contract === undefined)
    throw new InvariantError(`eventProp: unknown primitive ${JSON.stringify(id)}`);
  if (!contract.events.includes(event))
    throw new InvariantError(
      `${id} has no event ${JSON.stringify(event)}; its events are ${contract.events.join(", ") || "none"}`,
    );
  const routes: Readonly<Partial<Record<string, string>>> | undefined = EVENT_PROPS[id];
  const routed = routes !== undefined && Object.hasOwn(routes, event) ? routes[event] : undefined;
  if (routed !== undefined) return routed;
  return `on${event
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("")}`;
}

/** The primitives that can be anchors and take the "highlight" state. */
export type AnchorablePrimitive = {
  [P in PrimitiveId]: "anchor" extends Contracts[P]["capabilities"][number] ? P : never;
}[PrimitiveId];

deepFreeze(CONTRACTS, [TEXT_ROLES, PRESS_KINDS]);
deepFreeze(EVENT_PROPS);
