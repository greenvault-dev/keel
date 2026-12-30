// The neutral props of every primitive. Both renderers implement exactly these; neither declares props of its
// own. Every word shown is a copy Label. N is the renderer's node type (ReactNode in ui-web and ui-native),
// so this package never imports React; callbacks are plain functions.

import type { DataLabel, Label } from "@keel-kit/copy";
import type { PressKind, SwipeSide } from "@keel-kit/motion";
import type { SheetDetent } from "@keel-kit/motion/layout";
import type { SpaceStep, StatusTone } from "@keel-kit/tokens";
import type { AnchorRef, EntityColor } from "./anchor.ts";
import type { SendKey } from "./composer.ts";
import type { Role, Size, State, Variant } from "./contracts.ts";
import { freezeAll } from "./frozen.ts";
import type { MenuHit, MenuPoint, MenuSection, MenuSurface, TextMenuTarget } from "./menu.ts";
import type { NoticeDismissReason } from "./notices.ts";
import type { Form, PrimitiveId } from "./primitives.ts";
import type {
  ActionOf,
  IconOf,
  RowKindOf,
  SpeakerOf,
  StateRef,
  ToggleOf,
  UiRegistry,
} from "./registry.ts";

/** A primitive that an AnchorRef can point at; a Highlighter sets its "highlight" state. */
export interface Anchorable {
  readonly anchor?: AnchorRef;
}

/** A labelled command a primitive offers (a section's action, a notice's Undo). */
export interface ActionProps {
  readonly label: Label;
  onPress(): void;
}

/** One option of a segmented control, a search scope or a select field. */
export interface OptionProps<I extends string = string> {
  readonly value: string;
  readonly label: Label;
  readonly icon?: I;
  readonly disabled?: boolean;
}

/** One command of a menu or a peek. */
export interface MenuItemProps<I extends string = string> {
  readonly id: string;
  readonly label: Label;
  /** A second line under the label, for what the label alone does not say. */
  readonly hint?: Label;
  readonly icon?: I;
  /** Destructive commands read as danger. */
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** A toggle's state; absent for a plain command. */
  readonly checked?: boolean;
  /** Copy a fixed value instead of dispatching a selection. */
  readonly copy?: string;
  /** Its own action, with what the menu was opened on. Without it the menu calls onSelect. */
  run?(this: void, hit: MenuHit): void;
  /**
   * The keys that do the same, to show beside it: "Mod+Shift+Z", where Mod is Cmd on a Mac and Ctrl elsewhere.
   * The renderer writes them the platform's way. The app handles the keys.
   */
  readonly shortcut?: string;
  /** Its group. A line separates two groups; a group has no heading. */
  readonly section?: MenuSection;
}

/** A row's lead slot at the reading-start edge. A state mark always sits here. */
export type RowLead<R extends UiRegistry> =
  | { readonly type: "none" }
  | { readonly type: "status"; readonly state: StateRef<R> }
  | { readonly type: "icon"; readonly icon: IconOf<R> }
  | { readonly type: "tile"; readonly icon: IconOf<R>; readonly tone: StatusTone | "accent" }
  | { readonly type: "code"; readonly code: Label }
  | {
      readonly type: "avatar";
      readonly label: Label;
      readonly color?: EntityColor;
      readonly src?: string;
    }
  | { readonly type: "swatch"; readonly color: EntityColor }
  | { readonly type: "select"; readonly on: boolean };

/**
 * One fact of a row's meta line. A time is epoch milliseconds, worded by the Formatter; parse an ISO string
 * from data to epoch ms first. A time or count that is not a finite number (a missing value) is left out. A count's words come from `label(count)`: a copy message
 * whose plural variable takes the count, so the noun inflects and the locale orders number and noun.
 */
export type RowFact<R extends UiRegistry> =
  | { readonly type: "text"; readonly text: Label }
  | { readonly type: "time"; readonly at: number }
  | { readonly type: "count"; readonly count: number; readonly label: (count: number) => Label }
  | { readonly type: "code"; readonly code: Label }
  | { readonly type: "status"; readonly state: StateRef<R> };

/** A row's trail slot at the reading-end edge. */
export type RowTrail<R extends UiRegistry> =
  | { readonly type: "none" }
  | { readonly type: "chevron" }
  | { readonly type: "fact"; readonly fact: RowFact<R> }
  | { readonly type: "badge"; readonly count: number }
  | { readonly type: "check" }
  | { readonly type: "switch"; readonly checked: boolean }
  | { readonly type: "status"; readonly state: StateRef<R> };

export interface TextProps<N = unknown> {
  readonly text: Label;
  readonly role?: Variant<"text">;
  /** A heading's level, when the role is a title. */
  readonly level?: 1 | 2 | 3 | 4 | 5 | 6;
  /** Inline content after the text (a mark, a link). */
  readonly children?: N;
}

export interface IconProps<R extends UiRegistry> {
  readonly icon: IconOf<R>;
  readonly size?: Size<"icon">;
  /** Present: the icon is an image with this name. Absent: decorative and hidden. */
  readonly label?: Label;
}

/** Whether a stat's change is good. */
export const DELTA_TONES = ["positive", "negative"] as const;
export type DeltaTone = (typeof DELTA_TONES)[number];

/** An avatar's presence. */
export const PRESENCES = ["online", "offline"] as const;
export type Presence = (typeof PRESENCES)[number];

/** How a popover aligns to its anchor. */
export const POPOVER_ALIGNS = ["start", "center", "end"] as const;
export type PopoverAlign = (typeof POPOVER_ALIGNS)[number];

/** Where a menu opens from its button; without room there it opens on the other side. */
export const MENU_PLACEMENTS = ["below", "above"] as const;
export type MenuPlacement = (typeof MENU_PLACEMENTS)[number];

/** How a decision's answer looks. Primary is the only filled one and stands last, nearest the thumb. */
export const DECISION_ROLES = ["primary", "secondary", "danger"] as const;
export type DecisionRole = (typeof DECISION_ROLES)[number];

/** Whether a virtual list scrolls itself ("self") or its page's scroll host does ("ancestor"). */
export const VIRTUAL_LIST_HOSTS = ["self", "ancestor"] as const;
export type VirtualListHost = (typeof VIRTUAL_LIST_HOSTS)[number];

/** How a table column aligns its cells. */
export const COLUMN_ALIGNS = ["start", "end"] as const;
export type ColumnAlign = (typeof COLUMN_ALIGNS)[number];

/** A table's sort direction. */
export const SORT_DIRECTIONS = ["ascending", "descending"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

/** A modifier key's state. */
export const KEY_MODIFIERS = ["off", "armed", "locked"] as const;
export type KeyModifier = (typeof KEY_MODIFIERS)[number];

/** How a stack or an inline row aligns its children across its main axis. */
export const LAYOUT_ALIGNS = ["start", "center", "end", "stretch"] as const;
export type LayoutAlign = (typeof LAYOUT_ALIGNS)[number];

export interface StackProps<N = unknown> {
  /** Occupy the available block size around a scrolling child. */
  readonly fill?: boolean;
  /**
   * An app's navigation, in a side rail, a drawer or a pane of its own: buttons, rows and headings share one
   * left edge and stay quiet.
   */
  readonly rail?: boolean;
  readonly gap?: SpaceStep;
  readonly align?: LayoutAlign;
  readonly children: N;
}

export interface InlineProps<N = unknown> {
  /** A line with small buttons. It keeps their height when they go. */
  readonly steady?: boolean;
  /** The first child stands at the start and the rest at the end, such as words with their buttons. */
  readonly spread?: boolean;
  readonly gap?: SpaceStep;
  readonly align?: LayoutAlign;
  readonly wrap?: boolean;
  readonly children: N;
}

export interface GridProps<N = unknown> {
  /** A fixed column count, or "fit" for as many as fit at minColumn px each. */
  readonly columns: number | "fit";
  readonly minColumn?: number;
  readonly gap?: SpaceStep;
  readonly children: N;
}

export interface ReadingWidth {
  /** Center a text column and cap its width relative to the type size. */
  readonly readable?: boolean;
}

export interface InsetProps<N = unknown> extends ReadingWidth {
  readonly space: SpaceStep;
  /** The space at the start and end, where it differs from the one above and below. */
  readonly inline?: SpaceStep;
  readonly children: N;
}

/** Render this attribute on content with a stable reading position in a web page. */
export const READING_KEY_ATTRIBUTE = "data-reading-key";

/** Logical reading position. A null position follows the list's configured edge. */
export interface ReadingPositionProps {
  readonly initialPosition?: { id: string; offset: number };
  onPositionChange?(this: void, position: { id: string; offset: number } | null): void;
}

export interface PageProps<N = unknown> extends ReadingPositionProps {
  readonly landmark?: "main" | "region";
  /** One sheet of paper, such as a document. It is as light as the chat beside it, with the bar above it. */
  readonly paper?: boolean;
  readonly title: Label;
  /** Remembers the scroll offset under this key through the ScrollMemory seam. */
  readonly restoreKey?: string;
  readonly children: N;
}

export interface DividerProps {
  readonly orientation?: Variant<"divider">;
}

export interface PressProps<N = unknown> {
  readonly kind: PressKind;
  readonly label?: Label;
  readonly disabled?: boolean;
  onPress?(): void;
  onLongPress?(): void;
  /** The press was let go outside it, or a scroll or a swipe took the pointer: no press follows. */
  onCancel?(): void;
  readonly children: N;
}

export interface ButtonProps<R extends UiRegistry> extends Anchorable {
  readonly variant?: Variant<"button">;
  readonly size?: Size<"button">;
  /** Always required: an icon-only button keeps it as its accessible name. */
  readonly label: Label;
  readonly icon?: IconOf<R>;
  readonly iconOnly?: boolean;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  /**
   * Present: a press opens or closes the Popover anchored at this button, and this says whether it is open. The sign
   * for it stands behind the label, as on the button of a Menu.
   */
  readonly expanded?: boolean;
  onPress?(): void;
  /** Present: the button is split and its second part opens a menu. */
  onMenu?(): void;
}

export interface LinkProps extends Anchorable {
  readonly href: string;
  readonly label: Label;
  readonly target?: Variant<"link">;
  onPress?(): void;
  /**
   * Called on a peek (long press, context menu). The owner shows a Peek anchored at the link with a preview and
   * its commands; without it a renderer offers the platform's own link preview, if any.
   */
  onPeek?(): void;
}

interface FieldBase extends Anchorable {
  readonly label: Label;
  /** Keeps the label for assistive technology only. The placeholder then says what belongs here. */
  readonly labelHidden?: boolean;
  readonly help?: Label;
  readonly error?: Label;
  readonly placeholder?: Label;
  readonly size?: Size<"field">;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
}

/** A field: one line, several lines, a choice of options or a list of tags. */
export type FieldProps =
  | (FieldBase & {
      readonly kind?: "text" | "multiline";
      /** Takes the focus when it appears. The value of one line is then selected, so that typing replaces it. */
      readonly focusOnMount?: boolean;
      readonly value: string;
      /** The most characters it takes, counted as in a string. The field says so once they are used up. */
      readonly maxLength?: number;
      onInput?(value: string): void;
      onChange?(value: string): void;
      onSubmit?(value: string): void;
    })
  | (FieldBase & {
      readonly kind: "select";
      readonly value: string;
      readonly options: readonly OptionProps[];
      onChange?(value: string): void;
    })
  | (FieldBase & {
      readonly kind: "tags";
      readonly value: readonly string[];
      onChange?(value: readonly string[]): void;
    });

export interface FormProps<N = unknown> {
  readonly label?: Label;
  readonly busy?: boolean;
  onSubmit(): void;
  readonly children: N;
}

export interface SwitchProps {
  readonly label: Label;
  readonly checked: boolean;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  onChange?(checked: boolean): void;
}

export interface CheckboxProps {
  readonly label: Label;
  readonly checked: boolean | "mixed";
  readonly disabled?: boolean;
  onChange?(checked: boolean): void;
}

export interface SegmentedProps<R extends UiRegistry> {
  readonly label: Label;
  /** A line of settings: the label shows in front, and the options stand at the end. */
  readonly labelled?: boolean;
  readonly options: readonly OptionProps<IconOf<R>>[];
  readonly value: string;
  readonly size?: Size<"segmented">;
  readonly disabled?: boolean;
  onChange?(value: string): void;
}

export interface ChipProps<R extends UiRegistry> extends Anchorable {
  readonly kind?: Variant<"chip">;
  readonly label: Label;
  readonly size?: Size<"chip">;
  readonly icon?: IconOf<R>;
  readonly pressed?: boolean;
  readonly count?: number;
  /** A status chip's state, drawn by a status mark in its lead. */
  readonly status?: StateRef<R>;
  readonly disabled?: boolean;
  onToggle?(pressed: boolean): void;
  onRemove?(): void;
  onOpen?(): void;
}

export interface SearchProps {
  readonly label: Label;
  readonly query: string;
  readonly empty?: boolean;
  readonly placeholder?: Label;
  readonly scopes?: readonly OptionProps[];
  readonly scope?: string;
  readonly open?: boolean;
  onQuery(query: string): void;
  onScope?(scope: string): void;
  onClose?(): void;
}

export interface ListProps<N = unknown> {
  readonly label?: Label;
  readonly role?: Role<"list">;
  readonly children: N;
}

export interface RowProps<R extends UiRegistry> extends Anchorable {
  readonly kind: RowKindOf<R>;
  readonly title: Label;
  readonly lead?: RowLead<R>;
  readonly facts?: readonly RowFact<R>[];
  readonly trail?: RowTrail<R>;
  readonly size?: Size<"row">;
  readonly role?: Role<"row">;
  /** Tree depth, for tree rows. */
  readonly level?: number;
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly current?: boolean;
  readonly unseen?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  /** The actions this row has handlers for; the row offers only these of its kind's actions. */
  readonly offered?: readonly ActionOf<R>[];
  /**
   * The row's toggle actions that are on (a pinned row lists "pin"): each shows its inverse label and icon
   * (actionFace), and committing it reaches onAction with the same id, for the owner to turn it off.
   */
  readonly toggled?: readonly ToggleOf<R>[];
  onOpen?(): void;
  onAction?(action: ActionOf<R>): void;
  onPeek?(): void;
  onExpand?(expanded: boolean): void;
  /** The row settled open on a side, showing that side's actions (openRowReducer's "open"). */
  onSwipeOpen?(side: SwipeSide): void;
  /** The open row went back to rest without committing an action. */
  onSwipeClose?(): void;
}

export interface SectionProps<N = unknown> extends Anchorable {
  readonly label?: Label;
  readonly variant?: Variant<"section">;
  readonly count?: number;
  readonly action?: ActionProps;
  /** The line under the rows (a swipe hint). */
  readonly footer?: Label;
  readonly collapsed?: boolean;
  onToggle?(collapsed: boolean): void;
  readonly children: N;
}

export interface CardProps<N = unknown> extends Anchorable {
  readonly variant?: Variant<"card">;
  readonly title?: Label;
  readonly subtitle?: Label;
  readonly foldable?: boolean;
  readonly folded?: boolean;
  /** Its title names something that is happening now, and moves quietly. */
  readonly busy?: boolean;
  onToggle?(folded: boolean): void;
  readonly children: N;
}

export interface KeyValueProps extends Anchorable {
  /** "sm" sets names and values in the one small size of a card. By default the values are as large as text. */
  readonly size?: Size<"key-value">;
  readonly items: readonly { readonly key: Label; readonly value: Label }[];
}

export interface StatProps extends Anchorable {
  readonly label: Label;
  readonly value: Label;
  readonly delta?: Label;
  readonly deltaTone?: DeltaTone;
}

export interface NoticeProps<R extends UiRegistry> {
  /**
   * "page" stands at the bottom edge of the Page it is drawn in, over the content, which does not move. One shows
   * there at a time, the last that came. Outside a page it stands where it is.
   */
  readonly placement: Variant<"notice">;
  readonly tone?: StatusTone;
  readonly title?: Label;
  readonly message?: Label;
  /** Without one it shows the icon of its tone. */
  readonly icon?: IconOf<R>;
  /** A toast with one stays longer (NOTICE_MS) and is a stop of the Tab key in the open sheet, drawer or card. */
  readonly action?: ActionProps;
  /** A second way out, which stands ahead of the action. */
  readonly other?: ActionProps;
  readonly dismissible?: boolean;
  /**
   * Called when the notice leaves without its owner closing it: the person dismissed it, it timed out, or a
   * newer toast evicted it (noticeReducer's dismiss effect carries the reason).
   */
  onDismiss?(reason: NoticeDismissReason): void;
}

export interface LiveRegionProps {
  readonly text: Label;
  readonly live?: Variant<"live-region">;
  /** Announce without showing: the visible controls already say it. */
  readonly hidden?: boolean;
  /** One line, cut short where it has no room. Under a Button that is a link the two read as one entry. */
  readonly short?: boolean;
  /** It stands out, because somebody has to do something. */
  readonly calls?: boolean;
}

export interface EmptyStateProps<R extends UiRegistry> {
  /** `loading` shows its words after a short wait. */
  readonly kind?: Variant<"empty-state">;
  readonly title: Label;
  readonly body?: Label;
  readonly icon?: IconOf<R>;
  readonly action?: ActionProps;
}

export interface ProgressProps {
  readonly label: Label;
  /** "ring" is as small as an icon and stands beside words. It turns while the amount is unknown. Default "bar". */
  readonly shape?: Variant<"progress">;
  /** From 0 to 1; absent while the amount is unknown. */
  readonly value?: number;
}

export interface BadgeProps {
  readonly tone?: Variant<"badge">;
  readonly size?: Size<"badge">;
  /** Absent: a dot. */
  readonly count?: number;
  /** What is counted, for assistive technology. */
  readonly label?: Label;
}

export interface TagProps {
  readonly kind?: Variant<"tag">;
  readonly label: Label;
  /** Whether what it says is good, bad or neither. */
  readonly tone?: StatusTone;
  /** A data colour, drawn as a dot before the words. */
  readonly color?: EntityColor;
}

export interface StatusMarkProps<R extends UiRegistry> {
  readonly state: StateRef<R>;
  readonly size?: Size<"status-mark">;
  /** Show the state's word (or code, by the theme's vocabulary) beside the glyph. */
  readonly showWord?: boolean;
}

export interface SwatchProps {
  readonly color: EntityColor;
  readonly label?: Label;
  readonly size?: Size<"swatch">;
}

export interface AvatarProps<R extends UiRegistry> {
  readonly kind?: Variant<"avatar">;
  /** Names it; initials come from it when there is no picture or glyph. */
  readonly label: Label;
  readonly src?: string;
  readonly icon?: IconOf<R>;
  readonly color?: EntityColor;
  readonly presence?: Presence;
  readonly size?: Size<"avatar">;
}

export interface ImageProps {
  readonly src: string;
  /** null: decorative. */
  readonly alt: Label | null;
  /** The intrinsic size, so the space is kept while it loads. */
  readonly width?: number;
  readonly height?: number;
}

/** Where focus goes when a sheet opens: its first control, its content, or nowhere (a touch-opened sheet). */
export const SHEET_INITIAL_FOCUSES = ["first", "content", "none"] as const;
export type SheetInitialFocus = (typeof SHEET_INITIAL_FOCUSES)[number];

/** Where a sheet sits on a wide screen. On a narrow one it always rises from the bottom. */
export const SHEET_PLACEMENTS = ["center", "side"] as const;
export type SheetPlacement = (typeof SHEET_PLACEMENTS)[number];

export interface SheetProps<N = unknown> extends ReadingWidth {
  readonly kind: Variant<"sheet">;
  readonly title: Label;
  readonly open: boolean;
  /**
   * On a wide screen "center" (the default) is a dialog over the page. "side" keeps the page in view and in
   * use: no scrim, and only Escape inside it, Back or its own controls close it. Drawn in a Page, such a sheet is a
   * column beside the content with a scroll of its own. A page with no room for both has it over its end instead.
   */
  readonly placement?: SheetPlacement;
  /** The height it opens at when it rises from the bottom. A wide screen fits the content. */
  readonly size?: Size<"sheet">;
  /** The heights it can be dragged to when it rises from the bottom. */
  readonly detents?: readonly SheetDetent[];
  /** Stack order among open sheets; a higher rank is above. A confirm outranks by default. */
  readonly rank?: number;
  /** What the sheet grows out of and returns focus to. */
  readonly source?: AnchorRef;
  readonly initialFocus: SheetInitialFocus;
  /** false: no way out but its own buttons (no drag, Escape or scrim press). */
  readonly dismissible?: boolean;
  /** With this, a dismissible sheet has a close button beside its title. */
  onDismiss?(): void;
  onDetent?(detent: SheetDetent): void;
  onMinimizeChange?(minimized: boolean): void;
  readonly children: N;
  /** Its buttons, in one row that stays in view below the content. Put the main one last. */
  readonly actions?: N;
}

/** The quiet button a menu brings with it: its label and a caret. The menu holds whether it is open. */
export interface MenuTrigger {
  readonly label: Label;
  /** The accessible name where the label alone says too little; it must contain the label. */
  readonly name?: Label;
  readonly placement?: MenuPlacement;
}

/** How a menu's target and its More button sit together. */
export const MENU_LAYOUTS = ["row", "block", "inline"] as const;
export type MenuLayout = (typeof MENU_LAYOUTS)[number];

/**
 * When the More button beside a menu's target shows. "on-demand" takes no room: with a mouse the button lies over
 * the end of its target while the pointer or focus is there, or while it is open. On a touch screen it always shows.
 * "none" is for a target whose own buttons run every command; the menu then only repeats them for a right click.
 */
export const MENU_MORE = ["always", "on-demand", "none"] as const;
export type MenuMore = (typeof MENU_MORE)[number];

/** Without children or a trigger the menu is open for as long as it is mounted, where it is mounted. */
export interface MenuProps<R extends UiRegistry, N = unknown> {
  readonly label: Label;
  readonly items: readonly MenuItemProps<IconOf<R>>[];
  /**
   * The id of the chosen item. Set, the items are choices of which one holds, not commands. For a menu without
   * children.
   */
  readonly value?: string;
  /** Supply a target to get one menu for More, context gestures and keyboard invocation. */
  readonly children?: N;
  /** A button of its own, for a menu without children. */
  readonly trigger?: MenuTrigger;
  readonly layout?: MenuLayout;
  /** When the More button shows. Default "always". */
  readonly more?: MenuMore;
  /** The name under which the app's menu policy may change this menu. Without a name it stays as it is. */
  readonly surface?: MenuSurface;
  /** The mouse or the keyboard focus came to the target (true) or left it, also when the target goes away. */
  onPoint?(active: boolean): void;
  /** Resolve pointer coordinates or the active keyboard selection before capturing text. */
  onTarget?(point: MenuPoint | null): void;
  /** The editor's selection. Without this, text selected in the target can still be copied. */
  textTarget?(): TextMenuTarget | null;
  onSelect?(id: string): void;
  onDismiss?(): void;
}

export interface PopoverProps<N = unknown> {
  readonly label: Label;
  readonly open: boolean;
  readonly anchor: AnchorRef;
  readonly placement?: Variant<"popover">;
  readonly align?: PopoverAlign;
  /** "none" leaves the keys where they are, for a card beside a text that somebody writes in. Tab then goes into the
   * card, and Escape closes it from the text too. The default is "first", its first control. */
  readonly initialFocus?: Exclude<SheetInitialFocus, "content">;
  onDismiss(): void;
  readonly children: N;
}

export interface PeekProps<R extends UiRegistry, N = unknown> {
  readonly variant: Variant<"peek">;
  readonly label: Label;
  readonly open: boolean;
  readonly anchor: AnchorRef;
  readonly items?: readonly MenuItemProps<IconOf<R>>[];
  readonly preview?: N;
  onSelect?(id: string): void;
  onDismiss(): void;
}

export interface DrawerProps<N = unknown> {
  readonly trailing?: N;
  readonly label: Label;
  readonly open: boolean;
  readonly edge?: Variant<"drawer">;
  onDismiss(): void;
  readonly children: N;
}

export interface BarProps<N = unknown> {
  readonly edge: Variant<"bar">;
  readonly title?: Label;
  readonly leading?: N;
  readonly trailing?: N;
  readonly children?: N;
}

export interface ToolbarProps<N = unknown> {
  readonly label: Label;
  readonly children: N;
}

export interface MessageProps<R extends UiRegistry, N = unknown> extends Anchorable {
  readonly speaker: SpeakerOf<R>;
  readonly title?: Label;
  /** When it was written, epoch milliseconds, worded by the Formatter. */
  readonly at?: number;
  /** Its place and its bubble already say who speaks, so the name is for assistive technology only. */
  readonly nameHidden?: boolean;
  /** A quiet line under its bubble and on the same side, such as that it waits. */
  readonly under?: N;
  readonly streaming?: boolean;
  readonly children: N;
}

export interface ComposerProps<N = unknown> {
  readonly hasAttachments?: boolean;
  onFocusChange?(focused: boolean): void;
  readonly focusRef?: (focus: (() => void) | null) => void;
  readonly label: Label;
  readonly value: string;
  readonly placeholder?: Label;
  readonly state?: State<"composer">;
  /** Messages waiting to be sent while work runs. */
  readonly queued?: number;
  readonly sendKey?: SendKey;
  /** Controls for the message. The draft then takes the full width, with these and the buttons in a row below. */
  readonly controls?: N;
  onChange(value: string): void;
  onSend(value: string): void;
  onQueue?(value: string): void;
  onStop?(): void;
  /** The one that cannot be used for a moment. It looks and reads as unavailable and keeps its place and the focus. */
  readonly paused?: "send" | "stop";
  onAttach?(): void;
}

/** One answer of a decision. Its role places it: primary stands last, everything else in the order given. */
export interface DecisionOption {
  readonly id: string;
  readonly label: Label;
  readonly role: DecisionRole;
}

export interface DecisionProps<N = unknown> extends Anchorable {
  readonly variant?: Variant<"decision">;
  readonly title: Label;
  readonly body?: N;
  readonly options: readonly DecisionOption[];
  /** Where the decision stands; "highlight" is not a prop, only a Highlighter sets it. */
  readonly state?: Exclude<State<"decision">, "highlight">;
  onDecide(option: string): void;
}

export interface CodeProps extends Anchorable {
  readonly kind?: Variant<"code">;
  /** The text, shown as it is. */
  readonly code: DataLabel;
  /** A language id for highlighting. */
  readonly language?: string;
  readonly label?: Label;
  readonly wrap?: boolean;
}

export interface VirtualListProps<T = unknown, N = unknown> extends ReadingPositionProps {
  readonly label: Label;
  readonly items: readonly T[];
  itemKey(item: T): string;
  renderItem(item: T, index: number): N;
  readonly anchor: Variant<"virtual-list">;
  /** "self": the list scrolls; "ancestor": the page's scroll host does. */
  readonly host: VirtualListHost;
  readonly role?: Role<"virtual-list">;
  readonly estimateSize?: number;
  /** Change this value to resume following the end of an end-anchored list. */
  readonly endRequest?: number;
  /** Brings the item with this key on screen and gives it the focus, as soon as it is there. Each object asks once. */
  readonly showItem?: { readonly key: string };
  /** Keeps a prepend from moving the content while a finger is down. */
  readonly holdPrependDuringGesture?: boolean;
  /**
   * The first item whose controls are stops of the Tab key. Those of the items before it are reached from there with
   * the arrow keys: up and down lead from item to item, left and right within one. Without it every control is a stop.
   */
  readonly tabFrom?: number;
  /** A first stop that leads past the list, visible only while it has the focus. */
  readonly skip?: ActionProps;
  /** A button over the end of the list, for the way to what is there. With `labelHidden` it is an arrow only. */
  readonly jump?: ActionProps & { readonly labelHidden?: boolean };
  onStartReached?(): void;
  onEndReached?(): void;
}

export interface DocumentFrameProps {
  readonly title: Label;
  readonly src: string;
  onLoad?(): void;
}

export interface TableColumn {
  readonly id: string;
  readonly label: Label;
  readonly align?: ColumnAlign;
  readonly sortable?: boolean;
}

export interface TableProps extends Anchorable {
  readonly label: Label;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly {
    readonly id: string;
    readonly cells: Readonly<Record<string, Label>>;
  }[];
  readonly sort?: { readonly column: string; readonly direction: SortDirection };
  onSort?(column: string): void;
  onSelect?(row: string): void;
}

export interface TabsProps {
  readonly label: Label;
  readonly tabs: readonly {
    readonly id: string;
    readonly label: Label;
    readonly closable?: boolean;
    readonly disabled?: boolean;
  }[];
  readonly value: string;
  onChange(id: string): void;
  onClose?(id: string): void;
}

export interface KeyProps<R extends UiRegistry> {
  /** The accessible name, and the visible text unless a glyph is given. */
  readonly label: Label;
  readonly icon?: IconOf<R>;
  readonly kind?: Variant<"key">;
  readonly size?: Size<"key">;
  /** A modifier key's state. */
  readonly modifier?: KeyModifier;
  readonly disabled?: boolean;
  onPress(): void;
}

export interface SashProps {
  readonly label: Label;
  readonly orientation?: Variant<"sash">;
  /** The value in px, when the parent knows it. */
  readonly value?: { readonly now: number; readonly min: number; readonly max: number };
  /** The value grows as the sash moves toward the start, because it measures the pane after the sash. */
  readonly reversed?: boolean;
  readonly atMinimum?: boolean;
  readonly atMaximum?: boolean;
  readonly disabled?: boolean;
  onDragStart(): void;
  /** Delta along the drag axis since the start, in px. */
  onDrag(delta: number): void;
  onDragEnd(): void;
  onReset?(): void;
}

/** A file handed over by a drop or a picker. */
export interface DroppedFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly blob: Blob;
}

export interface FileDropProps {
  readonly label: Label;
  /** Media types or extensions it takes. */
  readonly accept?: readonly string[];
  readonly multiple?: boolean;
  readonly busy?: boolean;
  readonly error?: Label;
  readonly disabled?: boolean;
  onFiles(files: readonly DroppedFile[]): void;
}

/** The neutral props of every primitive, for a registry R and a renderer node type N. */
export interface PrimitiveProps<R extends UiRegistry = UiRegistry, N = unknown> {
  readonly text: TextProps<N>;
  readonly icon: IconProps<R>;
  readonly stack: StackProps<N>;
  readonly inline: InlineProps<N>;
  readonly grid: GridProps<N>;
  readonly inset: InsetProps<N>;
  readonly page: PageProps<N>;
  readonly divider: DividerProps;
  readonly press: PressProps<N>;
  readonly button: ButtonProps<R>;
  readonly link: LinkProps;
  readonly field: FieldProps;
  readonly form: FormProps<N>;
  readonly switch: SwitchProps;
  readonly checkbox: CheckboxProps;
  readonly segmented: SegmentedProps<R>;
  readonly chip: ChipProps<R>;
  readonly search: SearchProps;
  readonly list: ListProps<N>;
  readonly row: RowProps<R>;
  readonly section: SectionProps<N>;
  readonly card: CardProps<N>;
  readonly "key-value": KeyValueProps;
  readonly stat: StatProps;
  readonly notice: NoticeProps<R>;
  readonly "live-region": LiveRegionProps;
  readonly "empty-state": EmptyStateProps<R>;
  readonly progress: ProgressProps;
  readonly badge: BadgeProps;
  readonly tag: TagProps;
  readonly "status-mark": StatusMarkProps<R>;
  readonly swatch: SwatchProps;
  readonly avatar: AvatarProps<R>;
  readonly image: ImageProps;
  readonly sheet: SheetProps<N>;
  readonly menu: MenuProps<R, N>;
  readonly popover: PopoverProps<N>;
  readonly peek: PeekProps<R, N>;
  readonly drawer: DrawerProps<N>;
  readonly bar: BarProps<N>;
  readonly toolbar: ToolbarProps<N>;
  readonly message: MessageProps<R, N>;
  readonly composer: ComposerProps<N>;
  readonly decision: DecisionProps<N>;
  readonly code: CodeProps;
  readonly "virtual-list": VirtualListProps<unknown, N>;
  readonly "document-frame": DocumentFrameProps;
  readonly table: TableProps;
  readonly tabs: TabsProps;
  readonly key: KeyProps<R>;
  readonly sash: SashProps;
  readonly "file-drop": FileDropProps;
}

type Capitalize1<S extends string> = S extends `${infer H}${infer T}` ? `${Uppercase<H>}${T}` : S;

/** A primitive's component name: "key-value" is KeyValue, "status-mark" StatusMark. */
export type ComponentName<P extends string> = P extends `${infer H}-${infer T}`
  ? `${Capitalize1<H>}${ComponentName<T>}`
  : Capitalize1<P>;

/**
 * The components a renderer's createUi(registry) returns (renderer packages ship createUi; none is published
 * yet), one per primitive under its PascalCase name. VirtualList is generic over its items.
 */
export type PrimitiveComponents<R extends UiRegistry = UiRegistry, N = unknown> = {
  readonly [P in Exclude<PrimitiveId, "virtual-list"> as ComponentName<P>]: (
    props: PrimitiveProps<R, N>[P],
  ) => N;
} & {
  readonly VirtualList: <T>(props: VirtualListProps<T, N>) => N;
};

freezeAll(
  DELTA_TONES,
  PRESENCES,
  POPOVER_ALIGNS,
  MENU_LAYOUTS,
  MENU_PLACEMENTS,
  MENU_MORE,
  DECISION_ROLES,
  VIRTUAL_LIST_HOSTS,
  COLUMN_ALIGNS,
  SORT_DIRECTIONS,
  KEY_MODIFIERS,
  LAYOUT_ALIGNS,
  SHEET_INITIAL_FOCUSES,
  SHEET_PLACEMENTS,
);

/** The page and dock retain their identities when the host changes which one is secondary. */
export interface ShellPanel {
  readonly panelSide?: "left" | "right";
  readonly panelContent?: "page" | "dock";
}

/** The dock carries the divider even when the page occupies the secondary slot. */
export function dockOnLeft(panel: ShellPanel): boolean {
  return (panel.panelSide === "left") !== (panel.panelContent === "page");
}

/** How narrow and how wide a pane may be, and the width it opens at, in px. */
export interface PaneRange {
  readonly min: number;
  readonly max: number;
  readonly initial: number;
}

/**
 * The range of each content while it is the secondary pane. Its minimum is also what it keeps as the main one. A
 * page holds text and tables, so it needs more room than a conversation.
 */
export const PANE_WIDTHS: Readonly<Record<NonNullable<ShellPanel["panelContent"]>, PaneRange>> = {
  dock: { min: 320, max: 640, initial: 380 },
  page: { min: 440, max: 960, initial: 540 },
};
freezeAll(PANE_WIDTHS);

/** Lets a person resize the secondary pane. The frame draws it and limits it to the space there is. */
export interface ShellDivider extends Pick<PaneRange, "min" | "max"> {
  readonly label: Label;
  /** Called with the new width, already within the limits. */
  onResize(width: number): void;
  onReset?(): void;
}

/** Layout adapter for a shell. The dock stays mounted as the form and presentation change. */
export interface ShellFrameProps<N = unknown> extends ShellPanel {
  readonly form: Form;
  readonly nav?: N;
  readonly header?: N;
  readonly children: N;
  readonly aside?: N;
  readonly dock?: N;
  readonly dockMode: "hidden" | "sheet" | "home" | "panel";
  readonly dockTitle: Label;
  /** The width the secondary pane asks for in panel mode. It gets less when the space runs out. */
  readonly dockWidth: number;
  /** What the main pane keeps while the secondary one can still give way. From PANE_WIDTHS when absent. */
  readonly mainMin?: number;
  /** Without one the width is fixed. */
  readonly divider?: ShellDivider;
  readonly keyboardInset: number;
  onDismiss(): void;
}

/** Content adapters are independent of the application's persistence and history. */
export interface StructuredEditorProps<Content, Range, Mapping> {
  label: Label;
  value: Content;
  readOnly: boolean;
  selection?: Range | undefined;
  focus?: boolean | undefined;
  anchors: readonly Mapping[];
  nextId(): string;
  onSelection(selection: Range): void;
  onChange(content: Content, anchors: Mapping[]): void;
  onConflict(local: Content): void;
}
export type PreviewSection =
  | { kind: "heading" | "paragraph"; text: string }
  | {
      kind: "table";
      rows: readonly (readonly string[])[];
      /** The columns of numbers, by index. They line up at the end. */
      numeric?: readonly number[];
    };
export interface ReportPreviewProps {
  title: Label;
  sections: readonly PreviewSection[];
  onError: () => void;
}
