// The project registry: the brand-free vocabulary a project hands to createUi. Its icons, row actions and
// row kinds, state tables and speakers close the registry-driven axes of the contracts (a row's kind, a
// status mark's domain, a message's speaker). It is passed in, never augmented globally.

import { isLabel, type Label } from "@keel-kit/copy";
import type { IconSet } from "@keel-kit/icons";
import { InvariantError } from "@keel-kit/result/invariant";
import { STATUS_TONES, type StatusTone } from "@keel-kit/tokens";
import { freezeAll } from "./frozen.ts";

/**
 * What committing a row action does: remove takes the row out of its list, toggle flips a state (its label
 * becomes the inverse label), open navigates, confirm asks first (a full swipe never arms it), more opens
 * the row's menu.
 */
export const ACTION_COMMITS = ["remove", "toggle", "open", "confirm", "more"] as const;
export type ActionCommit = (typeof ACTION_COMMITS)[number];

/**
 * How a committed action is taken back: undo (an Undo restores it), inverse (the opposite action is offered on
 * the same row), retained (the row and what it holds stay), none (irreversible, only behind commit confirm).
 */
export const ACTION_REVERSALS = ["undo", "inverse", "retained", "none"] as const;
export type ActionReversal = (typeof ACTION_REVERSALS)[number];

/** The reversals that make an action safe as the edge a full swipe commits. */
export const EDGE_REVERSALS = ["undo", "inverse", "retained"] as const;

/** The tones an action may take: a status tone or the accent. */
export type ActionTone = StatusTone | "accent";

/** Every ActionTone: tokens' status tones, then the accent. */
export const ACTION_TONES: readonly ActionTone[] = [...STATUS_TONES, "accent"];

/**
 * Words that mark an action key as consent. Consent is never a swipe: an action marked `consent`, or whose key
 * reads as consent (see isConsentKey), is refused on every row kind, and the person answers through a Decision
 * instead.
 */
export const CONSENT_WORDS = ["allow", "always", "deny", "approve", "reject"] as const;

/** How a state is shown while it lasts. */
export const STATE_ACTIVITIES = ["none", "pulse", "spin"] as const;
export type StateActivity = (typeof STATE_ACTIVITIES)[number];

/** Where a speaker's messages sit in a conversation. */
export const SPEAKER_ALIGNS = ["start", "end", "center"] as const;
export type SpeakerAlign = (typeof SPEAKER_ALIGNS)[number];

/** One action a row can swipe open or offer in its menu. Its key in `actions` is its id. */
export interface RowAction<I extends string = string> {
  readonly label: Label;
  /** The label of a toggle's other state (Pin and Unpin). */
  readonly inverseLabel?: Label;
  readonly icon: I;
  /** The icon of a toggle's other state, when it draws differently. */
  readonly inverseIcon?: I;
  readonly tone: ActionTone;
  readonly commit: ActionCommit;
  readonly reversal: ActionReversal;
  /** It gives or refuses consent (allow, approve, deny). Such an action is never on a row kind. */
  readonly consent?: true;
}

/**
 * The actions a row kind swipes open, edge first: the first action of a side is what a full swipe commits.
 * leading opens from the reading-start edge (swipe toward the end), trailing from the other edge.
 */
export interface RowKindSpec<A extends string = string> {
  readonly leading: readonly A[];
  readonly trailing: readonly A[];
}

/** One state of a state domain: its word, its short code, its tone, an optional glyph and its activity. */
export interface StateEntry<I extends string = string> {
  readonly word: Label;
  readonly code: string;
  readonly tone: StatusTone;
  readonly glyph?: I;
  readonly activity: StateActivity;
}

/** Who speaks a message: a name, an optional glyph and where the messages sit. */
export interface SpeakerSpec<I extends string = string> {
  readonly label: Label;
  readonly glyph?: I;
  readonly align: SpeakerAlign;
}

/** A project's vocabulary, passed to a renderer package's createUi (none is published yet). */
export interface UiRegistry<
  I extends string = string,
  A extends string = string,
  K extends string = string,
  S extends string = string,
> {
  readonly icons: IconSet<I>;
  readonly actions: Readonly<Record<A, RowAction<I>>>;
  readonly rowKinds: Readonly<Record<K, RowKindSpec<A>>>;
  /** State domains, each a table of states by value. */
  readonly states: Readonly<Record<string, Readonly<Record<string, StateEntry<I>>>>>;
  readonly speakers: Readonly<Record<S, SpeakerSpec<I>>>;
}

/** The icon ids of a registry. */
export type IconOf<R extends UiRegistry> = R["icons"]["ids"][number];
/** The action ids of a registry. */
export type ActionOf<R extends UiRegistry> = keyof R["actions"] & string;
/** The toggle actions of a registry: those that commit "toggle" (Pin and Unpin). */
export type ToggleOf<R extends UiRegistry> = {
  [K in ActionOf<R>]: R["actions"][K] extends { readonly commit: "toggle" } ? K : never;
}[ActionOf<R>];
/** The row kinds of a registry. */
export type RowKindOf<R extends UiRegistry> = keyof R["rowKinds"] & string;
/** The speakers of a registry. */
export type SpeakerOf<R extends UiRegistry> = keyof R["speakers"] & string;
/** The state domains of a registry. */
export type StateDomainOf<R extends UiRegistry> = keyof R["states"] & string;
/** The values of one state domain. */
export type StateValueOf<R extends UiRegistry, D extends StateDomainOf<R>> = keyof R["states"][D] &
  string;
/** One state of a registry, by domain and value. */
export type StateRef<R extends UiRegistry> = {
  [D in StateDomainOf<R>]: { readonly domain: D; readonly value: StateValueOf<R, D> };
}[StateDomainOf<R>];

/**
 * The shape a registry R must have for its own keys: every icon from its set, every row kind naming declared
 * actions, and every toggle with an inverseLabel.
 */
export interface RegistryShape<R extends UiRegistry> {
  readonly icons: IconSet<IconOf<R>>;
  readonly actions: {
    readonly [K in keyof R["actions"]]: R["actions"][K] extends { readonly commit: "toggle" }
      ? RowAction<IconOf<R>> & { readonly inverseLabel: Label }
      : RowAction<IconOf<R>>;
  };
  readonly rowKinds: { readonly [K in keyof R["rowKinds"]]: RowKindSpec<ActionOf<R>> };
  readonly states: {
    readonly [D in keyof R["states"]]: Readonly<Record<string, StateEntry<IconOf<R>>>>;
  };
  readonly speakers: { readonly [K in keyof R["speakers"]]: SpeakerSpec<IconOf<R>> };
}

/**
 * The type-level half of the registry rules: R itself when it has its RegistryShape, else that shape, so the
 * compiler reports the one field that breaks a rule (an icon outside the set, an undeclared action) rather
 * than every field of the action that holds it.
 */
export type CheckedRegistry<R extends UiRegistry> =
  R extends RegistryShape<R> ? R : RegistryShape<R>;

/** The most actions a row kind swipes open on one side. */
export const MAX_ACTIONS_PER_SIDE = 3;

function fail(message: string): never {
  throw new InvariantError(`registry: ${message}`);
}

function entries<T>(table: unknown, what: string): readonly [string, T][] {
  if (typeof table !== "object" || table === null) fail(`${what} must be an object`);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each entry is checked by the caller
  return Object.entries(table) as [string, T][];
}

/**
 * A label the registry shows: a copy Label with words in it. A bare string names its mistake, since the words
 * are there but in the wrong shape, and an empty DataLabel would draw an action or state with no name.
 */
function checkLabel(value: unknown, where: string, what = "label"): void {
  if (value === undefined || value === null) fail(`${where} has no ${what}`);
  if (typeof value === "string")
    fail(
      `${where} has ${what} ${JSON.stringify(value)}, a bare string; it takes a copy Label: { ns, key } or { data }`,
    );
  if (!isLabel(value))
    fail(`${where} has a ${what} that is not a copy Label ({ ns, key } or { data })`);
  if ("data" in value && value.data.trim() === "") fail(`${where} has an empty ${what}`);
}

function checkTone(value: unknown, tones: readonly string[], where: string): void {
  if (typeof value !== "string" || !tones.includes(value))
    fail(`${where} has unknown tone ${JSON.stringify(value)}`);
}

/** Words that only say how far a consent reaches; with a consent word they run together ("allowonce"). */
const CONSENT_SCOPES = ["once", "all", "never", "session", "forever"] as const;

/** Whether a word is consent words and scope words run together, with at least one consent word. */
function runTogetherConsent(word: string, seen: boolean): boolean {
  if (word === "") return seen;
  return [...CONSENT_WORDS, ...CONSENT_SCOPES].some(
    (part) =>
      word.startsWith(part) &&
      runTogetherConsent(word.slice(part.length), seen || CONSENT_WORDS.some((c) => c === part)),
  );
}

/**
 * Whether an action key reads as consent. The key splits into words at camel case and at anything that is not
 * a letter, so "approveAll", "allow-once", "perm.allow", "allow:once", "approve/all", "allow2" and "deny!" all
 * have a consent word as a word. A word in one case also counts when it is consent words and scope words (once,
 * all, never, session, forever) run together, as in "allowonce" and "ALWAYSALLOW"; a longer word that merely
 * starts with one, like "allowance", does not. A key the words miss, like "grant", needs the `consent` marker.
 */
export function isConsentKey(key: string): boolean {
  const words = key
    .replaceAll(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word !== "");
  return words.some((word) => runTogetherConsent(word, false));
}

function checkIcon(icons: ReadonlySet<string>, icon: unknown, where: string): void {
  if (icon === undefined) return;
  if (typeof icon !== "string" || !icons.has(icon))
    fail(`${where} names icon ${JSON.stringify(icon)}, which is not in the icon set`);
}

function checkSide(
  kind: string,
  side: "leading" | "trailing",
  list: unknown,
  actions: Readonly<Record<string, RowAction>>,
): void {
  if (!Array.isArray(list)) fail(`row kind ${kind}.${side} must be a list`);
  const keys: readonly unknown[] = list;
  if (keys.length > MAX_ACTIONS_PER_SIDE) {
    fail(
      `row kind ${kind}.${side} has ${keys.length} actions; at most ${MAX_ACTIONS_PER_SIDE} per side`,
    );
  }
  for (const [index, key] of keys.entries()) {
    if (typeof key !== "string" || !Object.hasOwn(actions, key)) {
      fail(`row kind ${kind}.${side} names unknown action ${JSON.stringify(key)}`);
    }
    const action = actions[key];
    if (action?.consent === true || isConsentKey(key)) {
      fail(`row kind ${kind}.${side} swipes the consent action ${key}; consent is never a swipe`);
    }
    if (index === 0 && action !== undefined && action.commit !== "confirm") {
      if (!(EDGE_REVERSALS as readonly string[]).includes(action.reversal)) {
        fail(
          `row kind ${kind}.${side} edge action ${key} is not reversible (reversal ${action.reversal})`,
        );
      }
    }
  }
}

/**
 * Checks a registry and returns it unchanged, with its literal types kept. A violation is a bug in the
 * project's table and throws InvariantError naming it: more than three actions on a side, an edge action
 * that is not reversible unless it confirms, reversal "none" not behind commit "confirm", a consent action
 * (marked `consent`, or a consent word in its key) on a row kind, a row kind naming an unknown action or naming
 * one action twice, an icon outside the set or a missing action icon, a missing label, word or code, an
 * unknown commit, reversal, tone, activity or align, and duplicate state codes within a domain. The row kinds
 * are checked before the reversal rule, so an irreversible edge action is named as the edge.
 */
export function defineRegistry<const R extends UiRegistry>(r: CheckedRegistry<R>): R {
  if (typeof r !== "object" || r === null) fail("must be an object");
  const ids: unknown = r.icons?.ids;
  if (!Array.isArray(ids)) fail("icons must be an icon set");
  const icons = new Set<string>(ids.filter((id): id is string => typeof id === "string"));

  const actions = Object.fromEntries(entries<RowAction>(r.actions, "actions"));
  for (const [key, action] of Object.entries(actions)) {
    if (typeof action !== "object" || action === null) fail(`action ${key} must be an object`);
    if (!(ACTION_COMMITS as readonly string[]).includes(action.commit)) {
      fail(`action ${key} has unknown commit ${JSON.stringify(action.commit)}`);
    }
    if (!(ACTION_REVERSALS as readonly string[]).includes(action.reversal)) {
      fail(`action ${key} has unknown reversal ${JSON.stringify(action.reversal)}`);
    }
    checkTone(action.tone, ACTION_TONES, `action ${key}`);
    checkLabel(action.label, `action ${key}`);
    if (action.inverseLabel !== undefined)
      checkLabel(action.inverseLabel, `action ${key}`, "inverse label");
    const consent: unknown = action.consent;
    if (consent !== undefined && consent !== true) {
      fail(`action ${key} has consent ${JSON.stringify(consent)}; it is true or absent`);
    }
    checkIcon(icons, action.icon, `action ${key}`);
    if (action.icon === undefined) fail(`action ${key} has no icon`);
    checkIcon(icons, action.inverseIcon, `action ${key} (inverse)`);
  }

  for (const [kind, spec] of entries<RowKindSpec>(r.rowKinds, "rowKinds")) {
    if (typeof spec !== "object" || spec === null) fail(`row kind ${kind} must be an object`);
    checkSide(kind, "leading", spec.leading, actions);
    checkSide(kind, "trailing", spec.trailing, actions);
    const all = [...spec.leading, ...spec.trailing];
    const twice = all.find((key, index) => all.indexOf(key) !== index);
    if (twice !== undefined) fail(`row kind ${kind} names action ${twice} twice`);
  }

  for (const [key, action] of Object.entries(actions)) {
    if (action.reversal === "none" && action.commit !== "confirm") {
      fail(`action ${key} has reversal none without commit confirm`);
    }
    if (action.commit === "toggle" && action.inverseLabel === undefined) {
      fail(
        `action ${key} commits toggle without an inverseLabel; a row shows it while the action is on (RowProps.toggled)`,
      );
    }
  }

  for (const [domain, table] of entries<Readonly<Record<string, StateEntry>>>(r.states, "states")) {
    const codes = new Map<string, string>();
    for (const [value, entry] of entries<StateEntry>(table, `state domain ${domain}`)) {
      if (typeof entry !== "object" || entry === null)
        fail(`state ${domain}.${value} must be an object`);
      if (typeof entry.code !== "string" || entry.code === "")
        fail(`state ${domain}.${value} has no code`);
      checkLabel(entry.word, `state ${domain}.${value}`, "word");
      checkTone(entry.tone, STATUS_TONES, `state ${domain}.${value}`);
      const other = codes.get(entry.code);
      if (other !== undefined) {
        fail(
          `state domain ${domain} gives code ${JSON.stringify(entry.code)} to both ${other} and ${value}`,
        );
      }
      codes.set(entry.code, value);
      if (!(STATE_ACTIVITIES as readonly string[]).includes(entry.activity)) {
        fail(`state ${domain}.${value} has unknown activity ${JSON.stringify(entry.activity)}`);
      }
      checkIcon(icons, entry.glyph, `state ${domain}.${value}`);
    }
  }

  for (const [speaker, spec] of entries<SpeakerSpec>(r.speakers, "speakers")) {
    if (typeof spec !== "object" || spec === null) fail(`speaker ${speaker} must be an object`);
    checkLabel(spec.label, `speaker ${speaker}`);
    if (!(SPEAKER_ALIGNS as readonly string[]).includes(spec.align)) {
      fail(`speaker ${speaker} has unknown align ${JSON.stringify(spec.align)}`);
    }
    checkIcon(icons, spec.glyph, `speaker ${speaker}`);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a call only compiles when CheckedRegistry<R> is R
  return r as R;
}

/** A registry's row kind by key, own keys only; an unknown kind (from data or an untyped caller) throws. */
function rowKind<R extends UiRegistry>(r: R, kind: string): RowKindSpec<ActionOf<R>> {
  const kinds: Readonly<Record<string, RowKindSpec<ActionOf<R>>>> = r.rowKinds;
  const spec = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
  if (spec === undefined) throw new InvariantError(`unknown row kind ${JSON.stringify(kind)}`);
  return spec;
}

/** A row kind's actions, resolved from their keys, edge first on each side. */
export function rowActions<R extends UiRegistry>(
  r: R,
  kind: RowKindOf<R>,
): {
  readonly leading: readonly RowAction<IconOf<R>>[];
  readonly trailing: readonly RowAction<IconOf<R>>[];
} {
  const spec = rowKind(r, kind);
  const resolve = (keys: readonly string[]): RowAction<IconOf<R>>[] =>
    keys.map((key) => {
      const actions: Readonly<Record<string, RowAction<IconOf<R>>>> = r.actions;
      const action = Object.hasOwn(actions, key) ? actions[key] : undefined;
      if (action === undefined)
        throw new InvariantError(`row kind ${kind} names unknown action ${key}`);
      return action;
    });
  return { leading: resolve(spec.leading), trailing: resolve(spec.trailing) };
}

/**
 * What a row action shows: its label and icon, or, for a toggle that is on (RowProps.toggled lists it), its
 * inverse label and its inverse icon (its icon when it draws the same). `on` is ignored for any other commit.
 */
export function actionFace<I extends string>(
  action: RowAction<I>,
  on: boolean,
): { readonly label: Label; readonly icon: I } {
  if (!on || action.commit !== "toggle" || action.inverseLabel === undefined)
    return { label: action.label, icon: action.icon };
  return { label: action.inverseLabel, icon: action.inverseIcon ?? action.icon };
}

/**
 * Whether a full swipe on a side arms and commits: the side has an edge action and it neither confirms nor
 * opens the menu (such a side only rubber-bands). This is motion's SwipeGeometry edge flag.
 */
export function edgeArms(side: readonly Pick<RowAction, "commit">[]): boolean {
  const edge = side[0];
  return edge !== undefined && edge.commit !== "confirm" && edge.commit !== "more";
}

/**
 * The actions a row kind offers in its menu (long press, context menu, More): leading then trailing, without
 * the actions that only open the menu.
 */
export function rowMenuActions<R extends UiRegistry>(
  r: R,
  kind: RowKindOf<R>,
): readonly ActionOf<R>[] {
  const spec = rowKind(r, kind);
  const actions: Readonly<Record<string, RowAction>> = r.actions;
  return [...spec.leading, ...spec.trailing].filter(
    (key) => !Object.hasOwn(actions, key) || actions[key]?.commit !== "more",
  );
}

freezeAll(
  ACTION_COMMITS,
  ACTION_REVERSALS,
  EDGE_REVERSALS,
  ACTION_TONES,
  CONSENT_WORDS,
  STATE_ACTIVITIES,
  SPEAKER_ALIGNS,
);
