// ui-contracts/specimens (neutral): SPECIMENS, every variant × state and every size of every primitive, typed
// against PrimitiveProps over SAMPLE_REGISTRY. A renderer's catalogue page draws them and the conformance
// suites render them. A state the props cannot reach (a press held down, a drag, a highlight, which only a
// Highlighter sets) is marked "harness": the renderer's harness drives it with its pointer, key and seam fakes.

import type { DataLabel } from "@keel-kit/copy";
import { type BaseIconId, defineIcons, type IconSet } from "@keel-kit/icons";
import { anchorRef } from "./anchor.ts";
import { CONTRACTS, type Size, type State, type Variant } from "./contracts.ts";
import { freezeAll } from "./frozen.ts";
import { PRIMITIVE_IDS, type PrimitiveId } from "./primitives.ts";
import type { FieldProps, PrimitiveProps } from "./props.ts";
import {
  defineRegistry,
  edgeArms,
  type KeyedRowAction,
  type RowKindOf,
  rowActions,
  type SpeakerOf,
  type StateDomainOf,
  type StateRef,
} from "./registry.ts";

/**
 * What a specimen puts where a primitive takes renderer content (children, a preview, a bar's slots): a named
 * placeholder the renderer draws as text.
 */
export interface SpecimenSlot {
  readonly slot: string;
  readonly label: DataLabel;
}

const sampleIcons: IconSet<BaseIconId> = defineIcons({});

const sampleTable = {
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- isolatedDeclarations needs the written type
  icons: sampleIcons as IconSet<BaseIconId>,
  actions: {
    pin: {
      label: { data: "Pin" },
      inverseLabel: { data: "Unpin" },
      icon: "pin",
      inverseIcon: "unpin",
      tone: "accent",
      commit: "toggle",
      reversal: "inverse",
    },
    archive: {
      label: { data: "Archive" },
      icon: "archive",
      tone: "info",
      commit: "remove",
      reversal: "undo",
    },
    more: {
      label: { data: "More" },
      icon: "more",
      tone: "neutral",
      commit: "more",
      reversal: "retained",
    },
    discard: {
      label: { data: "Discard" },
      icon: "delete",
      tone: "danger",
      commit: "confirm",
      reversal: "none",
    },
  },
  rowKinds: {
    item: { leading: ["pin"], trailing: ["archive", "more"] },
    draft: { leading: [], trailing: ["discard", "more"] },
    plain: { leading: [], trailing: [] },
  },
  states: {
    job: {
      queued: { word: { data: "Queued" }, code: "QUE", tone: "neutral", activity: "none" },
      running: {
        word: { data: "Running" },
        code: "RUN",
        tone: "info",
        glyph: "refresh",
        activity: "spin",
      },
      failed: {
        word: { data: "Failed" },
        code: "ERR",
        tone: "danger",
        glyph: "error",
        activity: "none",
      },
    },
    link: {
      online: { word: { data: "Online" }, code: "ON", tone: "success", activity: "none" },
      waiting: { word: { data: "Waiting" }, code: "WAIT", tone: "warning", activity: "pulse" },
    },
  },
  speakers: {
    person: { label: { data: "You" }, align: "end" },
    assistant: { label: { data: "Assistant" }, glyph: "star", align: "start" },
    system: { label: { data: "System" }, align: "center" },
  },
} as const;

/** The registry the specimens are typed against: three row kinds, two state domains, three speakers. */
export const SAMPLE_REGISTRY: typeof sampleTable = defineRegistry(sampleTable);
export type SampleRegistry = typeof SAMPLE_REGISTRY;

/** The props of every primitive as the specimens fill them. */
export type SampleProps = PrimitiveProps<SampleRegistry, SpecimenSlot>;

/** How a specimen reaches its state: its props alone, or the renderer's harness driving it from them. */
export type SpecimenDrive = "props" | "harness";

/**
 * How a renderer's harness reaches each state no prop can reach, by state, with `id:state` entries where a
 * primitive reaches it its own way. Times and thresholds are motion's (press, swipe and sheet geometry) on the
 * harness's fake clock and scheduler; a highlight is the Highlighter seam's.
 */
export const HARNESS_STEPS: Readonly<Record<string, string>> = {
  pressed: "Pointer down on it and held still, short of the long-press time.",
  held: "Pointer down on it and held still past the long-press time.",
  highlight:
    "Highlighter.highlight on its anchor; the state lasts the given ms on the harness clock.",
  focused: "Focus moved into it from the keyboard (Tab).",
  dragging: "Pointer down on its drag handle and moved along its axis, not yet let go.",
  loading: "Rendered while its source is still loading; the harness holds the load open.",
  error: "Rendered with its source failing to load.",
  "row:open": "Swiped past the open threshold on a side with actions and let go: it settles open.",
  "row:armed":
    "Swiped past the arm threshold of a side whose edge action arms (edgeArms), still held.",
  "row:leaving":
    "A full swipe let go past the arm threshold: the remove edge action commits and the row leaves.",
  "section:sticky": "Its scroll host scrolled until the section's header pins at the top.",
  "notice:entering":
    "A toast just shown, before its enter animation finishes on the harness scheduler.",
  "notice:leaving": "A toast dismissed or timed out, before its leave animation finishes.",
  "sheet:settling": "Let go after a drag, before it settles at a detent on the harness scheduler.",
  "sheet:minimized":
    "Dragged below its lowest detent and let go, where it minimizes (onMinimizeChange(true)).",
  "sheet:dismissing":
    "Escape, a scrim press or a drag past the dismiss threshold, before it has left.",
  "peek:sheeted":
    "Opened in the phone form, where it shows as a sheet rather than beside its anchor.",
  "drawer:dragging": "Pointer down on the open drawer and moved toward its edge, not yet let go.",
  "bar:minimized":
    "Its page scrolled down on a phone, so the bar gives way in its look. It keeps its height.",
  "virtual-list:paging":
    "Scrolled to its start with onStartReached given: older items are being paged in.",
  "virtual-list:pinned":
    "Scrolled to the edge it is anchored to, so new items keep it pinned there.",
  "file-drop:over": "A file dragged over it, not yet dropped.",
};

/** How the harness reaches a primitive's state, or null when its props reach it. */
export function harnessStep(id: PrimitiveId, state: string): string | null {
  const own = `${id}:${state}`;
  if (Object.hasOwn(HARNESS_STEPS, own)) return HARNESS_STEPS[own] ?? null;
  return Object.hasOwn(HARNESS_STEPS, state) ? (HARNESS_STEPS[state] ?? null) : null;
}

type SampleSide = readonly KeyedRowAction<SampleRegistry>[];

/**
 * What each swipe state needs on one side of a row kind, as HARNESS_STEPS reaches it: open needs an action,
 * armed an edge that arms (edgeArms), leaving an edge that arms and removes the row.
 */
const ROW_SWIPE_REACH = {
  open: (side: SampleSide): boolean => side.length > 0,
  armed: (side: SampleSide): boolean => edgeArms(side),
  leaving: (side: SampleSide): boolean => edgeArms(side) && side[0]?.commit === "remove",
} as const;

/** The sample row kinds on which no side reaches a swipe state: the harness cannot drive them there. */
function rowKindsWithout(state: keyof typeof ROW_SWIPE_REACH): RowKindOf<SampleRegistry>[] {
  const reaches = ROW_SWIPE_REACH[state];
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys of the sample registry's rowKinds
  const kinds = Object.keys(SAMPLE_REGISTRY.rowKinds) as RowKindOf<SampleRegistry>[];
  return kinds.filter((kind) => {
    const sides = rowActions(SAMPLE_REGISTRY, kind);
    return !reaches(sides.leading) && !reaches(sides.trailing);
  });
}

/** One specimen: a primitive, the variant, size and state it shows, and its props. */
export interface Specimen<P extends PrimitiveId = PrimitiveId> {
  readonly id: P;
  /** Unique: `id/variant:state` (or `id:state` without variants), or `id@size` for a size at the base state. */
  readonly name: string;
  /** The variant value, or a registry key on a registry-driven axis; null when it shows none in particular. */
  readonly variant: string | null;
  readonly size: string | null;
  readonly state: State<P>;
  readonly drive: SpecimenDrive;
  /** For drive "harness": how the harness reaches the state from the props (HARNESS_STEPS); else null. */
  readonly how: string | null;
  readonly props: SampleProps[P];
}

/** A specimen of any primitive. */
export type AnySpecimen = { [P in PrimitiveId]: Specimen<P> }[PrimitiveId];

/** The values of a primitive's axis: its closed variants, or the sample registry's keys. */
type AxisValue<P extends PrimitiveId> = P extends "row"
  ? RowKindOf<SampleRegistry>
  : P extends "status-mark"
    ? StateDomainOf<SampleRegistry>
    : P extends "message"
      ? SpeakerOf<SampleRegistry>
      : Variant<P>;

type Step<P extends PrimitiveId> = (base: SampleProps[P]) => SampleProps[P];

/** How a primitive's specimens are made: its base props, how they change per variant, size and state. */
interface Plan<P extends PrimitiveId> {
  readonly base: SampleProps[P];
  /** The state the base props show; default: the contract's first state. */
  readonly at?: State<P>;
  readonly vary?: (v: AxisValue<P>, base: SampleProps[P]) => SampleProps[P];
  readonly size?: (s: Size<P>, base: SampleProps[P]) => SampleProps[P];
  /** Each state's step, applied to a variant's props. */
  readonly states: { readonly [S in State<P>]: Step<P> | "harness" };
  /** Variant × state pairs the contract rules out (a character key is never a modifier): no specimen. */
  readonly forbids?: { readonly [S in State<P>]?: readonly AxisValue<P>[] };
}

/**
 * The time the specimens are written at, epoch ms (2026-01-01T00:00:00Z): a row's time fact and a message's
 * time are this instant. A renderer that draws them against a fake clock set here gets stable words ("now").
 */
export const SPECIMEN_NOW = 1_767_225_600_000;

const t = (data: string): DataLabel => ({ data });
const slot = (name: string): SpecimenSlot => ({ slot: name, label: t(name) });
const same = <T>(b: T): T => b;
const nothing = (): void => undefined;
const anchor = anchorRef("specimen-anchor");
const JOB_RUNNING: StateRef<SampleRegistry> = { domain: "job", value: "running" };
const JOB_QUEUED: StateRef<SampleRegistry> = { domain: "job", value: "queued" };
const LINK_ONLINE: StateRef<SampleRegistry> = { domain: "link", value: "online" };
const LINK_WAITING: StateRef<SampleRegistry> = { domain: "link", value: "waiting" };

const FIELD_TEXT: FieldProps = { kind: "text", label: t("Name"), value: "", anchor };
const OPTIONS = [
  { value: "day", label: t("Day") },
  { value: "week", label: t("Week") },
  { value: "month", label: t("Month"), disabled: true },
] as const;
const MENU_ITEMS = [
  { id: "copy", label: t("Copy"), icon: "copy" },
  { id: "share", label: t("Share"), icon: "share" },
  { id: "delete", label: t("Delete"), icon: "delete", danger: true, section: "remove" },
] as const;

type Plans = { readonly [P in PrimitiveId]: Plan<P> };

const PLANS: Plans = {
  text: {
    base: { text: t("The quick brown fox") },
    at: "rest",
    vary: (role, b) => ({ ...b, role }),
    states: { rest: same },
  },
  icon: {
    base: { icon: "star", label: t("Starred") },
    size: (size, b) => ({ ...b, size }),
    states: { rest: same },
  },
  stack: { base: { gap: 4, children: slot("Stacked content") }, states: { rest: same } },
  inline: {
    base: { gap: 2, align: "center", wrap: true, children: slot("Inline content") },
    states: { rest: same },
  },
  grid: {
    base: { columns: "fit", minColumn: 160, gap: 4, children: slot("Grid cells") },
    states: { rest: same },
  },
  inset: { base: { space: 6, children: slot("Inset content") }, states: { rest: same } },
  page: {
    base: { title: t("Projects"), restoreKey: "projects", children: slot("Page content") },
    states: { rest: same },
  },
  divider: { base: {}, vary: (orientation) => ({ orientation }), states: { rest: same } },
  press: {
    base: { kind: "control", label: t("Open"), onPress: nothing, children: slot("Pressable") },
    vary: (kind, b) => ({ ...b, kind }),
    states: { rest: same, pressed: "harness", held: "harness" },
  },
  button: {
    base: { label: t("Save"), icon: "check", onPress: nothing, anchor },
    vary: (variant, b) => ({ ...b, variant }),
    size: (size, b) => ({ ...b, size }),
    states: {
      rest: same,
      pressed: "harness",
      busy: (b) => ({ ...b, busy: true }),
      disabled: (b) => ({ ...b, disabled: true }),
      highlight: "harness",
    },
  },
  link: {
    base: { href: "https://example.com/docs", label: t("Read the guide"), anchor },
    vary: (target, b) => ({ ...b, target }),
    states: { rest: same, pressed: "harness", highlight: "harness" },
  },
  field: {
    base: FIELD_TEXT,
    vary: (kind) => {
      if (kind === "select")
        return { kind, label: t("Period"), value: "", options: OPTIONS, onChange: nothing, anchor };
      if (kind === "tags") return { kind, label: t("Labels"), value: [], anchor };
      return { kind, label: t(kind === "multiline" ? "Notes" : "Name"), value: "", anchor };
    },
    size: (size, b) => ({ ...b, size }),
    states: {
      rest: same,
      focused: "harness",
      filled: (b) =>
        b.kind === "tags"
          ? { ...b, value: ["urgent", "later"] }
          : b.kind === "select"
            ? { ...b, value: "week" }
            : { ...b, value: "Harbour office" },
      error: (b) => ({ ...b, error: t("A name is needed") }),
      disabled: (b) => ({ ...b, disabled: true }),
      readonly: (b) => ({ ...b, readOnly: true }),
      highlight: "harness",
    },
  },
  form: {
    base: { label: t("New project"), onSubmit: nothing, children: slot("Form fields") },
    states: { rest: same, busy: (b) => ({ ...b, busy: true }) },
  },
  switch: {
    base: { label: t("Notifications"), checked: false, onChange: nothing },
    states: {
      off: same,
      on: (b) => ({ ...b, checked: true }),
      busy: (b) => ({ ...b, busy: true }),
      disabled: (b) => ({ ...b, disabled: true }),
    },
  },
  checkbox: {
    base: { label: t("Include archived"), checked: false, onChange: nothing },
    states: {
      off: same,
      on: (b) => ({ ...b, checked: true }),
      mixed: (b) => ({ ...b, checked: "mixed" }),
      disabled: (b) => ({ ...b, disabled: true }),
    },
  },
  segmented: {
    base: { label: t("Period"), options: OPTIONS, value: "day", onChange: nothing },
    size: (size, b) => ({ ...b, size }),
    states: { rest: same, selected: same, disabled: (b) => ({ ...b, disabled: true }) },
  },
  chip: {
    base: { label: t("Open"), icon: "filter", count: 3, onToggle: nothing, anchor },
    vary: (kind, b) =>
      kind === "status" ? { ...b, kind, status: JOB_RUNNING } : { ...b, kind, onRemove: nothing },
    size: (size, b) => ({ ...b, size }),
    states: {
      rest: same,
      pressed: "harness",
      selected: (b) => ({ ...b, pressed: true }),
      disabled: (b) => ({ ...b, disabled: true }),
      highlight: "harness",
    },
  },
  search: {
    base: { label: t("Search"), query: "", placeholder: t("Search projects"), onQuery: nothing },
    states: {
      rest: same,
      open: (b) => ({ ...b, open: true, scopes: OPTIONS, scope: "day", onScope: nothing }),
      querying: (b) => ({ ...b, open: true, query: "har" }),
      empty: (b) => ({ ...b, open: true, query: "no such thing", empty: true }),
    },
  },
  list: { base: { label: t("Projects"), children: slot("List rows") }, states: { rest: same } },
  row: {
    base: {
      kind: "item",
      title: t("Quarterly report"),
      lead: { type: "status", state: JOB_RUNNING },
      facts: [
        { type: "time", at: SPECIMEN_NOW },
        { type: "count", count: 3, label: (n) => t(`${n} files`) },
        { type: "code", code: t("main") },
      ],
      trail: { type: "chevron" },
      offered: ["pin", "archive", "more"],
      onOpen: nothing,
      onAction: nothing,
      anchor,
    },
    vary: (kind, b) => ({ ...b, kind }),
    size: (size, b) => ({ ...b, size }),
    states: {
      rest: same,
      pressed: "harness",
      held: "harness",
      selected: (b) => ({ ...b, selected: true, trail: { type: "check" } }),
      current: (b) => ({ ...b, current: true }),
      unseen: (b) => ({ ...b, unseen: true }),
      disabled: (b) => ({ ...b, disabled: true }),
      loading: (b) => ({ ...b, loading: true }),
      open: "harness",
      armed: "harness",
      leaving: "harness",
      highlight: "harness",
    },
    // A kind without actions never opens, and one whose edges confirm or open the menu never arms or leaves.
    forbids: {
      open: rowKindsWithout("open"),
      armed: rowKindsWithout("armed"),
      leaving: rowKindsWithout("leaving"),
    },
  },
  section: {
    base: {
      label: t("Recent"),
      count: 4,
      action: { label: t("Show all"), onPress: nothing },
      footer: t("Swipe a row for its actions"),
      onToggle: nothing,
      children: slot("Section rows"),
      anchor,
    },
    vary: (variant, b) => ({ ...b, variant }),
    states: {
      rest: same,
      sticky: "harness",
      collapsed: (b) => ({ ...b, collapsed: true }),
      highlight: "harness",
    },
  },
  card: {
    base: {
      title: t("Next step"),
      subtitle: t("Due today"),
      children: slot("Card body"),
      anchor,
    },
    vary: (variant, b) => ({ ...b, variant }),
    states: {
      rest: same,
      folded: (b) => ({ ...b, foldable: true, folded: true, onToggle: nothing }),
      open: (b) => ({ ...b, foldable: true, folded: false, onToggle: nothing }),
      highlight: "harness",
    },
  },
  "key-value": {
    base: {
      items: [
        { key: t("Owner"), value: t("Ops team") },
        { key: t("Region"), value: t("North") },
      ],
      anchor,
    },
    size: (size, b) => ({ ...b, size }),
    states: { rest: same, highlight: "harness" },
  },
  stat: {
    base: {
      label: t("Hours this week"),
      value: t("32.5"),
      delta: t("+4.0"),
      deltaTone: "positive",
      anchor,
    },
    states: { rest: same, highlight: "harness" },
  },
  notice: {
    base: {
      placement: "toast",
      tone: "success",
      title: t("Archived"),
      message: t("The project moved to the archive."),
      action: { label: t("Undo"), onPress: nothing },
      dismissible: true,
      onDismiss: nothing,
    },
    at: "rest",
    vary: (placement, b) => ({ ...b, placement }),
    states: { entering: "harness", rest: same, leaving: "harness" },
  },
  "live-region": {
    base: { text: t("3 results"), hidden: true },
    vary: (live, b) => ({ ...b, live }),
    states: { rest: same },
  },
  "empty-state": {
    base: {
      title: t("No projects yet"),
      body: t("Projects you create appear here."),
      icon: "add",
      action: { label: t("New project"), onPress: nothing },
    },
    vary: (kind, b) => ({ ...b, kind }),
    states: { rest: same },
  },
  progress: {
    base: { label: t("Uploading") },
    vary: (shape, b) => ({ ...b, shape }),
    at: "indeterminate",
    states: { determinate: (b) => ({ ...b, value: 0.4 }), indeterminate: same },
  },
  badge: {
    base: { count: 12, label: t("unread messages") },
    vary: (tone, b) => ({ ...b, tone }),
    size: (size, b) => ({ ...b, size }),
    states: { rest: same },
  },
  tag: {
    base: { label: t("design"), color: { series: 2 } },
    vary: (kind, b) => (kind === "code" ? { kind, label: t("v2.1.0") } : { ...b, kind }),
    states: { rest: same },
  },
  "status-mark": {
    base: { state: JOB_QUEUED, showWord: true },
    at: "static",
    vary: (domain, b) => ({ ...b, state: domain === "job" ? JOB_QUEUED : LINK_ONLINE }),
    size: (size, b) => ({ ...b, size }),
    states: {
      static: same,
      busy: (b) => ({ ...b, state: b.state.domain === "job" ? JOB_RUNNING : LINK_WAITING }),
    },
  },
  swatch: {
    base: { color: { hex: "#2f6fde" }, label: t("Project colour") },
    size: (size, b) => ({ ...b, size }),
    states: { rest: same },
  },
  avatar: {
    base: { label: t("Example Person"), color: { series: 0 } },
    vary: (kind, b) =>
      kind === "device"
        ? { ...b, kind, label: t("Build machine"), icon: "settings" }
        : { ...b, kind },
    size: (size, b) => ({ ...b, size }),
    states: {
      rest: same,
      online: (b) => ({ ...b, presence: "online" }),
      offline: (b) => ({ ...b, presence: "offline" }),
    },
  },
  image: {
    base: {
      src: "https://example.com/harbour.jpg",
      alt: t("A harbour at dawn"),
      width: 640,
      height: 400,
    },
    at: "rest",
    states: { loading: "harness", rest: same, error: "harness" },
  },
  sheet: {
    base: {
      kind: "modal",
      title: t("Share"),
      open: true,
      detents: ["medium", "large"],
      source: anchor,
      initialFocus: "first",
      onDismiss: nothing,
      onDetent: nothing,
      children: slot("Sheet content"),
    },
    vary: (kind, b) =>
      kind === "confirm"
        ? { ...b, kind, dismissible: false, initialFocus: "content" }
        : { ...b, kind },
    size: (size, b) => ({ ...b, size }),
    states: {
      rest: same,
      dragging: "harness",
      settling: "harness",
      minimized: "harness",
      dismissing: "harness",
    },
  },
  menu: {
    base: { label: t("Project actions"), items: MENU_ITEMS, onSelect: nothing, onDismiss: nothing },
    states: { rest: same },
  },
  popover: {
    base: {
      label: t("Details"),
      open: true,
      anchor,
      onDismiss: nothing,
      children: slot("Popover content"),
    },
    at: "open",
    vary: (placement, b) => ({ ...b, placement }),
    states: { closed: (b) => ({ ...b, open: false }), open: same },
  },
  peek: {
    base: {
      variant: "menu",
      label: t("Row actions"),
      open: true,
      anchor,
      items: MENU_ITEMS,
      onSelect: nothing,
      onDismiss: nothing,
    },
    at: "open",
    vary: (variant, b) =>
      variant === "preview" ? { ...b, variant, preview: slot("Preview") } : { ...b, variant },
    states: { closed: (b) => ({ ...b, open: false }), open: same, sheeted: "harness" },
  },
  drawer: {
    base: {
      label: t("Navigation"),
      open: true,
      onDismiss: nothing,
      children: slot("Drawer content"),
    },
    at: "open",
    vary: (edge, b) => ({ ...b, edge }),
    states: { closed: (b) => ({ ...b, open: false }), open: same, dragging: "harness" },
  },
  bar: {
    base: {
      edge: "top",
      title: t("Inbox"),
      leading: slot("Back"),
      trailing: slot("Actions"),
    },
    vary: (edge, b) => ({ ...b, edge }),
    states: { rest: same, minimized: "harness" },
  },
  toolbar: {
    base: { label: t("Formatting"), children: slot("Toolbar buttons") },
    states: { rest: same },
  },
  message: {
    base: {
      speaker: "assistant",
      title: sampleTable.speakers.assistant.label,
      at: SPECIMEN_NOW,
      children: slot("Message text"),
      anchor,
    },
    // Each speaker's message is headed with that speaker's own label.
    vary: (speaker, b) => ({ ...b, speaker, title: sampleTable.speakers[speaker].label }),
    states: {
      rest: same,
      streaming: (b) => ({ ...b, streaming: true }),
      highlight: "harness",
    },
  },
  composer: {
    base: {
      label: t("Message"),
      value: "",
      placeholder: t("Write a message"),
      sendKey: "return",
      onChange: nothing,
      onSend: nothing,
      onStop: nothing,
      onAttach: nothing,
    },
    states: {
      idle: (b) => ({ ...b, state: "idle" }),
      typing: (b) => ({ ...b, state: "typing", value: "Can you check the" }),
      working: (b) => ({ ...b, state: "working", queued: 1, onQueue: nothing }),
      deciding: (b) => ({ ...b, state: "deciding" }),
      offline: (b) => ({ ...b, state: "offline" }),
    },
  },
  decision: {
    base: {
      title: t("Run the migration?"),
      body: slot("What it changes"),
      options: [
        { id: "approve", label: t("Run it"), role: "primary" },
        { id: "later", label: t("Not now"), role: "secondary" },
        { id: "reject", label: t("Never"), role: "danger" },
      ],
      onDecide: nothing,
      anchor,
    },
    vary: (variant, b) => ({ ...b, variant }),
    states: {
      pending: (b) => ({ ...b, state: "pending" }),
      answering: (b) => ({ ...b, state: "answering" }),
      answered: (b) => ({ ...b, state: "answered" }),
      offline: (b) => ({ ...b, state: "offline" }),
      highlight: "harness",
    },
  },
  code: {
    base: {
      code: t("const answer = 42;\nconsole.log(answer);"),
      language: "ts",
      label: t("example.ts"),
      anchor,
    },
    vary: (kind, b) =>
      kind === "diff"
        ? { ...b, kind, code: t("- const a = 1;\n+ const a = 2;"), language: "diff" }
        : kind === "log"
          ? { ...b, kind, code: t("build ok\ntests ok"), language: "text" }
          : { ...b, kind },
    states: { rest: same, wrapped: (b) => ({ ...b, wrap: true }), highlight: "harness" },
  },
  "virtual-list": {
    base: {
      label: t("Messages"),
      items: ["first", "second", "third"],
      itemKey: (item) => String(item),
      renderItem: (item) => slot(String(item)),
      anchor: "end",
      host: "self",
      estimateSize: 64,
      holdPrependDuringGesture: true,
      onStartReached: nothing,
    },
    vary: (end, b) => ({ ...b, anchor: end }),
    states: { rest: same, paging: "harness", pinned: "harness" },
  },
  "document-frame": {
    base: { title: t("Preview"), src: "https://example.com/preview.html" },
    at: "rest",
    states: { loading: "harness", rest: same, error: "harness" },
  },
  table: {
    base: {
      label: t("Hours by project"),
      columns: [
        { id: "project", label: t("Project"), sortable: true },
        { id: "hours", label: t("Hours"), align: "end", sortable: true },
      ],
      rows: [
        { id: "a", cells: { project: t("Harbour"), hours: t("12.5") } },
        { id: "b", cells: { project: t("Ledger"), hours: t("4.0") } },
      ],
      sort: { column: "hours", direction: "descending" },
      onSort: nothing,
      anchor,
    },
    states: { rest: same, highlight: "harness" },
  },
  tabs: {
    base: {
      label: t("Open files"),
      tabs: [
        { id: "a", label: t("notes.md"), closable: true },
        { id: "b", label: t("plan.md"), closable: true },
        { id: "c", label: t("locked.md"), disabled: true },
      ],
      value: "a",
      onChange: nothing,
      onClose: nothing,
    },
    states: { rest: same, selected: same, disabled: same },
  },
  key: {
    base: { label: t("Esc"), onPress: nothing },
    vary: (kind, b) => (kind === "fn" ? { ...b, kind, label: t("Ctrl") } : { ...b, kind }),
    size: (size, b) => ({ ...b, size }),
    states: {
      rest: same,
      pressed: "harness",
      armed: (b) => ({ ...b, modifier: "armed" }),
      locked: (b) => ({ ...b, modifier: "locked" }),
      disabled: (b) => ({ ...b, disabled: true }),
    },
    forbids: { armed: ["char"], locked: ["char"] },
  },
  sash: {
    base: {
      label: t("Resize the side panel"),
      value: { now: 380, min: 320, max: 640 },
      onDragStart: nothing,
      onDrag: nothing,
      onDragEnd: nothing,
      onReset: nothing,
    },
    vary: (orientation, b) => ({ ...b, orientation }),
    states: {
      rest: same,
      dragging: "harness",
      "at-minimum": (b) => ({ ...b, value: { now: 320, min: 320, max: 640 }, atMinimum: true }),
      "at-maximum": (b) => ({ ...b, value: { now: 640, min: 320, max: 640 }, atMaximum: true }),
      disabled: (b) => ({ ...b, disabled: true }),
    },
  },
  "file-drop": {
    base: { label: t("Add files"), accept: ["image/*", ".pdf"], multiple: true, onFiles: nothing },
    states: {
      rest: same,
      over: "harness",
      busy: (b) => ({ ...b, busy: true }),
      error: (b) => ({ ...b, error: t("That file is too large") }),
      disabled: (b) => ({ ...b, disabled: true }),
    },
  },
};

/** The variant values of a primitive: its closed variants, or the sample registry's keys on its axis. */
export function axisValues(id: PrimitiveId): readonly string[] {
  const contract = CONTRACTS[id];
  return contract.registry === null
    ? contract.variants
    : Object.keys(SAMPLE_REGISTRY[contract.registry]);
}

function specimensOf<P extends PrimitiveId>(id: P, plan: Plan<P>): Specimen<P>[] {
  const contract = CONTRACTS[id];
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- CONTRACTS[id].states is State<P>[]
  const states = contract.states as readonly State<P>[];
  const at = plan.at ?? states[0];
  if (at === undefined) return [];
  const out: Specimen<P>[] = [];
  const add = (
    name: string,
    props: SampleProps[P],
    o: { variant?: string; size?: string; state?: State<P>; drive?: SpecimenDrive },
  ): void => {
    out.push({
      id,
      name,
      variant: o.variant ?? null,
      size: o.size ?? null,
      state: o.state ?? at,
      drive: o.drive ?? "props",
      how: o.drive === "harness" ? harnessStep(id, o.state ?? at) : null,
      props,
    });
  };
  const eachState = (prefix: string, props: SampleProps[P], variant?: AxisValue<P>): void => {
    for (const state of states) {
      if (variant !== undefined && plan.forbids?.[state]?.includes(variant) === true) continue;
      const step = plan.states[state];
      const o = variant === undefined ? { state } : { state, variant };
      if (step === "harness") add(`${prefix}:${state}`, props, { ...o, drive: "harness" });
      else add(`${prefix}:${state}`, step(props), o);
    }
  };
  const { vary, size } = plan;
  if (vary === undefined) eachState(id, plan.base);
  else {
    for (const v of axisValues(id)) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- axisValues(id) lists AxisValue<P>
      const value = v as AxisValue<P>;
      eachState(`${id}/${v}`, vary(value, plan.base), value);
    }
  }
  if (size !== undefined) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- CONTRACTS[id].sizes is Size<P>[]
    for (const s of contract.sizes as readonly Size<P>[]) {
      add(`${id}@${s}`, size(s, plan.base), { size: s });
    }
  }
  return out;
}

/**
 * Every primitive's specimens: each variant (or registry key) in each state, skipping the pairs a plan forbids
 * (a primitive without variants: each state), and each size at the base state.
 */
export const SPECIMENS: readonly AnySpecimen[] = PRIMITIVE_IDS.flatMap(
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- PLANS[id] is Plan<typeof id> for each id
  (id): AnySpecimen[] => specimensOf(id, PLANS[id] as Plan<PrimitiveId>) as AnySpecimen[],
);

/** The variant × state pairs a primitive's plan rules out, as `variant:state`. */
export function forbiddenPairs(id: PrimitiveId): readonly string[] {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- PLANS[id] is Plan<typeof id> for each id
  const plan = PLANS[id] as Plan<PrimitiveId>;
  const forbids: Readonly<Record<string, readonly string[]>> = plan.forbids ?? {};
  return Object.entries(forbids).flatMap(([state, variants]) =>
    variants.map((v) => `${v}:${state}`),
  );
}

/** The state a primitive's variant and size specimens start from: its plan's `at`, else its first state. */
export function baseState(id: PrimitiveId): string {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- PLANS[id] is Plan<typeof id> for each id
  const plan = PLANS[id] as Plan<PrimitiveId>;
  const states: readonly string[] = CONTRACTS[id].states;
  return plan.at ?? states[0] ?? "";
}

// The icon set is icons' own object; the rest of the sample registry and every specimen is frozen here.
freezeAll(
  HARNESS_STEPS,
  SPECIMENS,
  SAMPLE_REGISTRY.actions,
  SAMPLE_REGISTRY.rowKinds,
  SAMPLE_REGISTRY.states,
  SAMPLE_REGISTRY.speakers,
);
Object.freeze(SAMPLE_REGISTRY);
