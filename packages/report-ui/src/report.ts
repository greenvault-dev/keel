import { type Cancel, type IdSource, jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import {
  applyDocument,
  type Comment,
  type CommentMapping,
  changeGroups,
  claimPlaces,
  compareReports,
  containsRange,
  contentAt,
  type DocumentCommand,
  type DocumentState,
  type DocumentStore,
  draftRevision,
  editingSuggestion,
  findGroup,
  leaves,
  mapComment,
  mapRange,
  operationFor,
  placeCount,
  type Report,
  type ReportView,
  type ResumeStore,
  resolveVersion,
  type TextRange,
  type UnsavedStore,
} from "@keel-kit/documents";
import {
  openChanges,
  type ReportChange,
  type ReportEdit,
  redoBlocked,
  reportChanges,
  wentIn,
  wordEdits,
} from "./change-list.ts";
import { word } from "./copy.ts";
import type { Draft, DraftSnapshot } from "./draft.ts";
import type { ReportMark } from "./index.ts";
import { caretOf } from "./resume.ts";
import {
  type Confirmation,
  changedPlace,
  createSteps,
  type Decided,
  type Decision,
  type Run,
  retyped,
  type Side,
  sideOf,
  type Typed,
  withEarlier,
  without,
} from "./steps.ts";
import { notReady, restoring } from "./versions.ts";

export interface ReportHost {
  documents: DocumentStore;
  resume: ResumeStore;
  /** Keeps text that could not be stored across a reload. Without it such text lasts as long as the page. */
  unsaved?: UnsavedStore;
  subscribe?(this: void, cb: (documentId: string) => void): Cancel;
}
/** What came of an action. `reason` is a sentence for the person. `said` tells what Undo or Redo did, where it is
 * not plain to see. */
export type ReportAnswer =
  | {
      readonly ok: true;
      readonly said?: Label;
      /** The open comments that lost their place in the text to it. */
      readonly detached?: readonly string[];
      /** Takes it back, for a message with Undo. */
      readonly undo?: (this: void) => Promise<ReportAnswer>;
    }
  | { readonly ok: false; readonly reason: Label };
/** What someone else did to the text. An edit of the assistant and a decision are listed with the changes. */
export interface ReportNews {
  /** Give it to `show`. */
  readonly id: string;
  /** What they wrote, where it stands now. Empty when they only removed something. */
  readonly places: readonly TextRange[];
  /** The open comments that lost their place to it and have none yet. */
  readonly detached: readonly string[];
  /** Writes the earlier words back in these places, as an edit of the author that Undo can take back in turn. It
   * changes nothing where one of them was written over since. Missing when there are no earlier words. */
  readonly undo?: (this: void) => Promise<ReportAnswer>;
}
/** What is open beside the text: a change, a comment, or a comment that is being written. */
export type ReportFocus =
  | { readonly kind: "change"; readonly id: string }
  | { readonly kind: "comment"; readonly id: string }
  /** The range is null once the text it was started on is gone. */
  | { readonly kind: "note"; readonly range: TextRange | null };
/** What is open over the report: a list, a comparison, or the question before restoring or approving a version. A
 * null version stands for the draft. */
export type ReportLayer =
  | { readonly kind: "changes" | "comments" | "history" }
  | { readonly kind: "export" }
  | { readonly kind: "compare"; readonly from: string | null; readonly to: string | null }
  | { readonly kind: "restore"; readonly revisionId: string }
  | { readonly kind: "approve"; readonly revisionId: string | null };
export interface ReportNow extends DraftSnapshot {
  /** Open suggestions in reading order, then the decided ones, newest first. */
  readonly changes: readonly ReportChange[];
  readonly focus: ReportFocus | undefined;
  readonly layer: ReportLayer | undefined;
  /** The comment that is being written. It stays until it is added. */
  readonly note: string;
  /** What someone else changed since `dismissNews` was called. */
  readonly news: ReportNews | undefined;
  /** Text to bring into view. The text part calls `arrived` once it did. */
  readonly target: readonly TextRange[] | undefined;
  /** Whether there is anything for Undo or Redo without an ID. */
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly selection: TextRange | undefined;
}
/** One report as every part of an app sees it. The functions do not need a part to be on screen. */
export interface OpenReport {
  readonly draft: Draft;
  /** The first listener loads the document and follows the host's updates. */
  subscribe(this: void, cb: () => void): Cancel;
  get(this: void): ReportNow;
  load(this: void): Promise<void>;
  /** What the text shows of all this. Give them to the editor. While the author writes a suggestion, they
   * show what it changes so far. */
  marks(this: void, mode?: ReportView["mode"]): readonly ReportMark[];
  /** Open a change or comment beside the text. Without an ID it is the next open suggestion. */
  open(this: void, id?: string): Promise<ReportAnswer>;
  close(this: void): void;
  /** Open a list, a comparison or the question before restoring or approving. `ReportLayers` shows it. Null closes
   * it. */
  openLayer(this: void, layer: ReportLayer | null): void;
  /** Scroll to what changed, to a comment, to the `news` or to a place in the text, and tint it for a moment. Of
   * suggestions that wait it opens the first. */
  show(this: void, what: string | readonly (string | TextRange)[]): Promise<ReportAnswer>;
  /** Keep the places of these changes marked until the next call, or until they are decided or undone. The places
   * of a suggestion that waits are marked in the same way, and its card stays closed. */
  highlight(this: void, ids: string | readonly string[] | null): void;
  /** Apply a suggestion. An `outdated` one is written for the text as it reads now in the same step, if it was
   * outdated when this was called. One whose text changes just then is refused, because nobody saw that yet. */
  accept(this: void, id: string, mappings?: CommentMapping[]): Promise<ReportAnswer>;
  reject(this: void, id: string): Promise<ReportAnswer>;
  /** Take changes or a rejection back in one step. A suggestion waits for a decision again, an edit of the assistant
   * is `undone`. Without an ID it is the latest thing that the author did in this window or had done: a run of
   * typing, a decision or an edit of the assistant. One that cannot be taken back is dropped, and the answer says
   * why. */
  undo(
    this: void,
    ids?: string | readonly string[],
    mappings?: CommentMapping[],
  ): Promise<ReportAnswer>;
  /** Make undone changes again. Without an ID it is what Undo took back last, also a decision. */
  redo(this: void, ids?: string | readonly string[]): Promise<ReportAnswer>;
  /** Write a suggestion for the text as it reads now. A decided one is open again. */
  renew(this: void, id: string): Promise<ReportAnswer>;
  /** The sentences of these changes fit the numbers they rest on, although those changed. That holds until one of
   * them changes again. With `readings` from `claimPlaces` it is said of these places only, and the answer offers Undo. */
  confirm(
    this: void,
    ids: string | readonly string[],
    readings?: readonly string[],
  ): Promise<ReportAnswer>;
  /** Start a comment on some text. */
  note(this: void, range: TextRange): void;
  writeNote(this: void, text: string): void;
  addNote(this: void): Promise<ReportAnswer>;
  /** Put a comment on other text. Null keeps it without a place. */
  attach(this: void, commentId: string, range: TextRange | null): Promise<ReportAnswer>;
  editComment(this: void, id: string, text: string): Promise<ReportAnswer>;
  /** Finish a comment, or open it again with false. A resolved one is marked only while it is what is open. */
  resolveComment(this: void, id: string, resolved?: boolean): Promise<ReportAnswer>;
  /** The answer has `undo`, which puts the comment back where its text is by then. */
  deleteComment(this: void, id: string): Promise<ReportAnswer>;
  /** The person has seen what someone else changed. */
  dismissNews(this: void): void;
  save(this: void): Promise<ReportAnswer>;
  /** Put a revision into the draft. Anything that only the draft holds is saved as a revision first. */
  restore(this: void, revisionId: string): Promise<ReportAnswer>;
  /** Keep a frozen copy of a revision. Null is the draft, which is saved as a revision first if it has none. */
  approve(this: void, revisionId: string | null): Promise<ReportAnswer>;
  select(this: void, range: TextRange): void;
  arrived(this: void): void;
}

const YES: ReportAnswer = { ok: true };
const no = (reason: Label): ReportAnswer => ({ ok: false, reason });
const list = (ids: string | readonly string[]): readonly string[] => [ids].flat();
/** How long a change waits for a text that shows it. */
const NEWS_MS = 10_000;
const NOTE_MARK = "note";
/** The author's own suggestion, in the text it is written in. */
const OWN_MARK = "own-";
const markName = (kind: ReportMark["kind"], id: string) => kind + "-" + id + "-";
/** The marks that a card for what is open stands beside. */
export function marksOf(report: OpenReport, mode?: ReportView["mode"]): readonly string[] {
  const { focus, state } = report.get();
  if (!focus) return [];
  const own =
    mode === "reviewing" &&
    focus.kind === "change" &&
    !!state &&
    !!editingSuggestion(state)?.groups.some(({ id }) => id === focus.id);
  const names =
    focus.kind === "note"
      ? [NOTE_MARK]
      : [markName(focus.kind, focus.id), markName("highlight", focus.id)];
  return report
    .marks(mode)
    .flatMap(({ id }) =>
      (own ? id.startsWith(OWN_MARK) : names.includes(id.replace(/\d+$/, ""))) ? [id] : [],
    );
}

/** Where two versions differ, in whole words of the later one, and what stood there before. */
function rewritten(
  before: Report,
  after: Report,
  only?: ReadonlySet<string>,
): { range: TextRange; before: string }[] {
  return compareReports(before, after).flatMap(({ range: { id } }) => {
    const [was, now] = [contentAt(before, id), contentAt(after, id)];
    if (!now || (only && !only.has(id))) return [];
    if (was?.text === now.text)
      return [{ range: { id, from: 0, to: now.text.length }, before: now.text }];
    let shift = 0;
    return wordEdits(was?.text ?? "", now.text).map(({ from, to, before: old, after: text }) => {
      const start = from + shift;
      shift += text.length - (to - from);
      return { range: { id, from: start, to: start + text.length }, before: old };
    });
  });
}
export const differences = (...reports: Parameters<typeof rewritten>): TextRange[] =>
  rewritten(...reports).map(({ range }) => range);

const isUndone = ({ status }: ReportChange) => status === "undone";
const hasWords = (range: TextRange | undefined) => !!range && range.from < range.to;
/** The open comments that had a place and have none any more. */
const detachedBetween = (before: DocumentState, after: DocumentState) =>
  after.comments.flatMap(({ id, range, resolved }) =>
    !range && !resolved && before.comments.some((c) => c.id === id && c.range) ? [id] : [],
  );
const place = (change: ReportChange) => change.edits.flatMap((e) => (e.range ? [e.range] : []));
/** Whether two versions differ in or beside one of these places. */
const isIn = (places: readonly TextRange[], before: Report, after: Report) =>
  compareReports(before, after).some(({ range }) =>
    places.some((p) => p.id === range.id && p.from <= range.to && p.to >= range.from),
  );
/** Words to tint, and the change they came with. */
interface Tint {
  range: TextRange;
  change?: string;
  /** All of the block that holds `range` is new. */
  whole?: true;
  /** Nothing changed here. Somebody asked to see it. */
  pointed?: true;
}
/** A block that came in counts once, a table too. */
function perBlock(tints: readonly Tint[], before: Report | undefined, after: Report): Tint[] {
  if (!before) return [...tints];
  const old = new Set(before.blocks.map((block) => block.id));
  const added = after.blocks.filter((block) => !old.has(block.id));
  const known = new Set<string>();
  return tints.flatMap((tint): Tint[] => {
    const block = added.find((b) => leaves({ blocks: [b] }).some(({ id }) => id === tint.range.id));
    if (!block) return [tint];
    if (known.has(block.id)) return [];
    known.add(block.id);
    return [{ ...tint, whole: true }];
  });
}
const tintsOf = (change: ReportChange): Tint[] =>
  place(change).map((range) => ({ range, change: change.id }));
/** The same for a change that went in before, whose new blocks only the change itself knows. */
const standingTints = (state: DocumentState, change: ReportChange): Tint[] =>
  perBlock(tintsOf(change), findGroup(state, change.id)?.structure?.before, state.draft);
const hasComment = (state: DocumentState, id: string) => state.comments.some((c) => c.id === id);
/** The cells of a new table row stand in one line. */
function joinedRows(edits: readonly ReportEdit[]): ReportEdit[] {
  const rows: ReportEdit[] = [];
  for (const edit of edits) {
    const last = rows.at(-1);
    if (last?.block && last.block.id === edit.block?.id)
      rows[rows.length - 1] = { ...last, after: last.after + " · " + edit.after };
    else rows.push(edit);
  }
  return rows;
}
/** Words written right beside a word that stays are an addition, although the edit names both. */
function comingIn(edit: ReportEdit): ReportEdit {
  const { range, before, after } = edit;
  if (!range || !before || before === after) return edit;
  const [ahead, behind] = [after.endsWith(before), after.startsWith(before)];
  const added = ahead ? after.slice(0, -before.length) : behind ? after.slice(before.length) : "";
  if (!/\s/u.test(added)) return edit;
  const at = ahead ? range.from : range.to;
  return { ...edit, before: "", after: added, range: { id: range.id, from: at, to: at } };
}
/** A comment that the change takes the text from stays without a place, unless a place was chosen. */
const loose = (change: ReportChange, mappings: CommentMapping[]) => [
  ...mappings,
  ...change.comments
    .filter((id) => !mappings.some((m) => m.id === id))
    .map((id) => ({ id, range: null })),
];

/** The same marks in the text of the author's own suggestion, with what that changes so far. They are there to
 * write by, so a press only places the caret. */
function inSuggestion(state: DocumentState, all: readonly ReportMark[]): ReportMark[] {
  const { report: text, comments } = sideOf(state, "suggest");
  const mine = editingSuggestion(state)?.groups.map((g) => markName("change", g.id));
  const moved = all.flatMap(({ onPress: _, ...mark }): ReportMark[] => {
    if (mine?.some((name) => mark.id.startsWith(name))) return [];
    const comment = comments.find((c) => mark.id.startsWith(markName("comment", c.id)));
    const range = comment ? comment.range : mapRange(state.draft, text, mark.range);
    return range ? [{ ...mark, range }] : [];
  });
  // A block that is gone leaves its words at the end of the one before it.
  const left = leaves(text);
  let end: TextRange | undefined;
  const gone = leaves(state.draft).flatMap((leaf) => {
    const here = left.find(({ id }) => id === leaf.id);
    if (here) end = { id: here.id, from: here.text.length, to: here.text.length };
    return here || !end || !leaf.text ? [] : [{ range: end, before: leaf.text }];
  });
  const counts = new Map<string, number>();
  const written = [...rewritten(state.draft, text), ...gone].map(
    ({ range, before }): ReportMark => {
      const n = counts.get(range.id) ?? 0;
      counts.set(range.id, n + 1);
      return {
        id: OWN_MARK + range.id + "-" + n,
        kind: "change",
        range,
        label: word("suggest"),
        // Formatting keeps its words.
        replaced: before === contentAt(text, range.id)?.text ? "" : before,
      };
    },
  );
  return [...moved, ...written];
}

/** What someone else wrote between two states, beside the changes that are listed. */
function outside(before: DocumentState, after: DocumentState, places: TextRange[], all: boolean) {
  const [was, is] = [sideOf(before, "edit"), sideOf(after, "edit")];
  const earlier = all ? was : withEarlier(was, is, new Set(places.map(({ id }) => id)));
  const text = earlier && !jsonEqual(earlier.report, is.report);
  return { ...(text && { before: earlier }), after: is, places };
}

export function createReport(
  draft: Draft,
  host: ReportHost,
  documentId: string,
  ids: IdSource,
): OpenReport {
  const listeners = new Set<() => void>();
  type Own = Omit<ReportNow, keyof DraftSnapshot | "changes" | "canUndo" | "canRedo">;
  let own: Own = {
    note: "",
    news: undefined,
    focus: undefined,
    layer: undefined,
    target: undefined,
    selection: undefined,
  };
  /** The draft of someone else is taken over, which `updated` does not tell. */
  let arriving = false;
  let highlighted: readonly Pick<ReportChange, "id" | "status">[] = [];
  // Tinted once by the editor. A new tint has a new name.
  let fresh: readonly (Tint & { id: string; at: number })[] = [];
  let seen: DocumentState | undefined;
  /** The comment on its way to the store. A retry may deliver it long after `addNote` was answered. */
  let sent: { id: string; text: string } | undefined;
  /** The change that is being decided, and what was open with it. */
  let leaving: { id: string; order: readonly string[] } | undefined;
  const steps = createSteps();
  /** What the author is typing now, on its way through the draft. */
  let input: Omit<Run, "after"> | undefined;
  /** The decision that was sent last. A retry may deliver it later. */
  let asked: Decision | undefined;
  /** Undo and Redo wait for the one before them. */
  let turning: Promise<unknown> = Promise.resolve();
  /** What someone else changed since the news began, one entry each time. Without `before` there is no way back. */
  let others: readonly { before?: Side; after: Side; places: readonly TextRange[] }[] = [];
  /** The last command of `send`, done or not. */
  let queue: Promise<unknown> = Promise.resolve();
  let now: ReportNow = build();
  const marks = new Map<ReportView["mode"], readonly ReportMark[]>();
  let loading: Promise<void> | undefined;
  let stop: Cancel | undefined;

  function build(): ReportNow {
    const snapshot = draft.get();
    // What is on its way to the store can be taken back as soon as it is there.
    const coming = snapshot.deciding ? asked?.command.kind : undefined;
    return {
      ...snapshot,
      changes: snapshot.state ? reportChanges(snapshot.state) : [],
      canUndo:
        !!steps.last(false) || ["accept", "reject", "redo", "confirm"].includes(coming ?? ""),
      canRedo: !!steps.last(true) || coming === "undo" || coming === "reopen",
      ...own,
    };
  }
  function publish() {
    moveOn();
    now = build();
    marks.clear();
    for (const cb of listeners) cb();
  }
  /** In the same step as the decision, so nothing flickers and the keyboard keeps its place. */
  function moveOn() {
    const { state } = draft.get();
    if (!leaving || !state || own.focus?.kind !== "change" || own.focus.id !== leaving.id) return;
    const { id, order } = leaving;
    const changes = reportChanges(state);
    if (changes.some((c) => c.id === id && c.status === "open")) return;
    leaving = undefined;
    const behind = order.slice(order.indexOf(id) + 1);
    const next = openChanges(changes).find((c) => behind.includes(c.id)) ?? openChanges(changes)[0];
    if (!next) {
      own = { ...own, focus: undefined };
      return;
    }
    const target = place(next);
    own = {
      ...own,
      focus: { kind: "change", id: next.id },
      ...(target.length > 0 && { target }),
    };
  }
  function update(next: Partial<Own>) {
    own = { ...own, ...next };
    publish();
  }
  function tint(places: readonly Tint[]) {
    fresh = places.map((item) => ({ ...item, id: "fresh-" + ids.next(), at: Date.now() }));
  }
  /** The words that were chosen before stay chosen when the text around them changes. */
  function keepSelection(before: Report, after: Report) {
    const { selection, focus: at } = own;
    own = { ...own, selection: (selection && mapRange(before, after, selection)) ?? undefined };
    if (at?.kind === "note" && at.range)
      own = { ...own, focus: { kind: "note", range: mapComment(before, after, at.range) } };
  }
  /** Keep what someone else changed until the person has seen it or its places are gone. */
  function keepNews(
    { draft: before }: DocumentState,
    { draft: after, comments }: DocumentState,
    added?: { detached: readonly string[]; change: (typeof others)[number] },
  ) {
    const { news } = own;
    if (!news && !added) return;
    const known = news ? others : [];
    const moved = known.map((other) => ({
      ...other,
      places: other.places.flatMap((range) => mapRange(before, after, range) ?? []),
    }));
    // What someone wrote over again is still on the way back to the author's words.
    others = added
      ? [...moved, added.change]
      : moved.filter(({ places }, i) => places.length || !known[i]?.places.length);
    const places = others.flatMap((other) => other.places);
    const over = !added && !!news?.places.length && !places.length;
    const lost = [...(news?.detached ?? []), ...(added?.detached ?? [])];
    own = {
      ...own,
      news: over
        ? undefined
        : {
            id: news?.id ?? "news-" + ids.next(),
            places,
            detached: comments.flatMap(({ id, range, resolved }) =>
              !range && !resolved && lost.includes(id) ? [id] : [],
            ),
            ...(others.every((other) => other.before) && { undo: undoNews }),
          },
    };
  }
  async function undoNews(): Promise<ReportAnswer> {
    await queue;
    const { state, remote } = draft.get();
    if (!state || remote || !own.news) return no(failure() ?? word("unavailable"));
    const next = without(
      others.flatMap(({ before, after }) => (before ? [{ before, after }] : [])),
      state,
    );
    if (!next) return no(word("undoLate"));
    const { report: text, comments: mappings, returns } = next;
    const change: DocumentCommand = { kind: "edit", report: text, mappings, returns };
    if (!applyDocument(state, operationFor(state, "check", change)).ok) return no(word("undoLate"));
    // It is held like any typing if it cannot be stored now.
    void command(change, true);
    const at = changedPlace(state.draft, text);
    update({ news: undefined, ...(at && { target: [at], selection: at }) });
    return YES;
  }
  /** Show what someone else changed, and what a decision did to the text. */
  function follow() {
    const { state, updated } = draft.get();
    const foreign = updated || arriving;
    const before = seen;
    seen = state;
    if (before && state && before !== state) {
      if (asked && asked.command === draft.get().applied) {
        asked.recorded?.(state);
        delete asked.recorded;
      }
      steps.follow(before, state, asked);
      const was = new Map(changeGroups(before).map((g) => [g.id, g.status]));
      // Of what was not in the text before and is not now there is nothing to show.
      const turned = changeGroups(state).filter(
        (g) => (g.status === "accepted") !== (was.get(g.id) === "accepted"),
      );
      if (before.draft !== state.draft) keepSelection(before.draft, state.draft);
      const known = turned.flatMap((g) => reportChanges(state).filter((c) => c.id === g.id));
      const tints = known.flatMap(tintsOf);
      // A change knows its own words. Several of them in one sentence do not tint what stands between.
      const rest = foreign
        ? differences(before.draft, state.draft).filter(
            (r) => !tints.some(({ range }) => range.id === r.id),
          )
        : [];
      if (foreign || tints.length)
        tint(perBlock([...tints, ...rest.map((range) => ({ range }))], before.draft, state.draft));
      const lost = detachedBetween(before, state).filter(
        (id) => !known.some((c) => c.detached.includes(id)),
      );
      const other = !turned.length && !jsonEqual(before.draft, state.draft);
      const news = foreign && (other || rest.length > 0 || lost.length > 0);
      keepNews(
        before,
        state,
        news ? { detached: lost, change: outside(before, state, rest, !turned.length) } : undefined,
      );
    }
    if (sent && state?.comments.some((c) => c.id === sent?.id)) {
      const { text } = sent;
      sent = undefined;
      // Whatever was written meanwhile is the next comment.
      if (own.note.trim() === text)
        own = { ...own, note: "", ...(own.focus?.kind === "note" && { focus: undefined }) };
    }
    if (updated) draft.dismissUpdate();
    else publish();
  }
  draft.subscribe(() => {
    const { state } = draft.get();
    if (input && state) {
      steps.typed({ ...input, after: sideOf(state, input.kind) });
      input = undefined;
      if (asked) asked = { ...asked, late: true };
    }
    follow();
  });
  follow();
  /** Typing is a step for Undo, whichever part it comes from. */
  function command(change: DocumentCommand, apart = false) {
    const { state } = draft.get();
    if (state && (change.kind === "edit" || change.kind === "suggest")) {
      const { selection, focus: at } = own;
      const about = change.kind === "edit" && at?.kind === "change" ? find(at.id) : undefined;
      // Whoever writes in the place of a decided change is done with its card.
      if (about && about.status !== "open" && isIn(place(about), state.draft, change.report))
        own = { ...own, focus: undefined };
      input = {
        kind: change.kind,
        ...(change.kind === "suggest" && {
          suggestion: { id: change.id, title: change.title },
        }),
        before: sideOf(state, change.kind),
        over: selection,
        ...((apart || (asked?.recorded && !asked.late)) && { apart: true }),
      };
    }
    const done = draft.command(change);
    input = undefined;
    return done;
  }

  function load() {
    loading ??= draft.load().finally(() => {
      loading = undefined;
    });
    return loading;
  }
  /** Decisions wait for the one before them. */
  async function settled(): Promise<DocumentState | undefined> {
    if (!draft.get().state) await load();
    while (draft.get().deciding) {
      const next = Promise.withResolvers<void>();
      const cancel = draft.subscribe(next.resolve);
      await next.promise;
      cancel();
    }
    return draft.get().state;
  }
  const find = (id: string) => now.changes.find((c) => c.id === id);
  /** The card says what stood here before. */
  const opener = ({ id, title }: ReportChange) => ({
    label: title,
    onPress: () => void report.open(id),
  });
  /** A change set stands for all of its changes. */
  const expand = (wanted: readonly string[]) =>
    wanted.flatMap((id) => {
      const change = find(id);
      return change ? [change] : now.changes.filter((c) => c.setId === id);
    });

  function failure(): Label | undefined {
    const { state, failure: kind } = draft.get();
    if (!state) return word(kind === "offline" ? "loadError" : "unavailable");
    return kind && word(kind === "conflict" ? "competing" : kind);
  }
  /** Send a command that the person decided on, after the ones before it. */
  function send(check: (state: DocumentState) => Label | DocumentCommand): Promise<ReportAnswer> {
    const answer = queue.then(() => deliver(check));
    queue = answer.catch(() => {});
    return answer;
  }
  /** `check` runs on the draft that the command is sent for. */
  async function deliver(
    check: (state: DocumentState) => Label | DocumentCommand,
    again = true,
  ): Promise<ReportAnswer> {
    const state = await settled();
    const broken = failure();
    if (broken || !state) return no(broken ?? word("unavailable"));
    const decision = check(state);
    if (!("kind" in decision)) return no(decision);
    const recorded = steps.answering(decision, state.generation + 1);
    asked = { command: decision, late: false, ...(recorded && { recorded }) };
    const done = await draft.command(decision);
    if (done || !draft.get().pending) asked = undefined;
    if (done) {
      const detached = detachedBetween(state, draft.get().state ?? state);
      return detached.length ? { ok: true, detached } : YES;
    }
    const { failure: kind, remote, local } = draft.get();
    // Someone else wrote first, and nothing of the author's waits: look at the new draft instead.
    if (kind === "conflict" && remote && !local) {
      arriving = true;
      draft.choose("remote");
      arriving = false;
      if (again) return deliver(check, false);
    }
    // Typing is held and saved by itself. This waits for the person.
    return no(kind === "offline" ? word("notSent") : (failure() ?? word("invalid")));
  }
  /** Close what is open beside the text, if it is this. */
  function leave(id: string) {
    const { focus: at } = own;
    if (at && "id" in at && at.id === id) update({ focus: undefined });
  }
  function focus(next: ReportFocus) {
    const comment =
      next.kind === "comment" ? now.state?.comments.find((c) => c.id === next.id) : undefined;
    const change = next.kind === "change" ? find(next.id) : undefined;
    const target =
      next.kind === "note" ? [] : change ? place(change) : comment?.range ? [comment.range] : [];
    update({ focus: next, ...(target.length > 0 && { target }) });
  }
  /** Decide a change, and go on to the one behind it if it is what is open. */
  async function decide(id: string, check: (change: ReportChange) => Label | DocumentCommand) {
    const answer = await send(() => {
      const change = find(id);
      if (!change) return word("missingProposal");
      if (change.status !== "open") return word("decided");
      leaving = { id, order: openChanges(now.changes).map((c) => c.id) };
      return check(change);
    });
    // A decision that waits for a retry still moves on once it is stored.
    if (answer.ok || !draft.get().pending) leaving = undefined;
    return answer;
  }

  /** The latest step was turned back from the text, so the card about a change does not stay over it. */
  const closed = () => (own.focus?.kind === "change" ? { focus: undefined } : {});
  /** Bring what Undo or Redo changed into view. Whoever pressed a key gets the caret there as well. */
  function arrive(before: Report, turned: readonly string[], move: boolean) {
    const { state } = draft.get();
    const ranges = expand(turned).flatMap(place);
    const here = state && changedPlace(before, state.draft);
    const last = ranges.at(-1) ?? here;
    if (!last) return;
    update({
      target: ranges.length ? ranges : [last],
      ...(move && { selection: caretOf(last), ...turnedTo(turned) }),
    });
  }
  /** A card that is open goes on with a suggestion that waits again. */
  function turnedTo(turned: readonly string[]) {
    const { focus: at } = own;
    if (at?.kind !== "change") return {};
    const id = [...turned, at.id].find((known) => find(known)?.status === "open");
    return { focus: id === undefined ? undefined : { kind: "change" as const, id } };
  }
  /** Take changes back or make them again, by a button of their own or as the latest step. */
  async function turn(
    redo: boolean,
    wanted: readonly string[],
    check: (state: DocumentState) => Label | DocumentCommand,
    move: boolean,
  ): Promise<ReportAnswer> {
    await settled();
    const all = expand(wanted);
    let before: Report | undefined;
    let turned: readonly string[] = [];
    const answer = await send((state) => {
      const decision = check(state);
      before = state.draft;
      if ("groupId" in decision) turned = [decision.groupId].flat();
      return decision;
    });
    if (!answer.ok || !before) return answer;
    arrive(before, turned, move);
    const [first] = all.filter((c) => turned.includes(c.id));
    const { state } = draft.get();
    const title = (state && first && findGroup(state, first.id)?.title) ?? "";
    // The row of an edit in the chat counts places too.
    const places = turned.reduce((sum, id) => {
      const group = state && findGroup(state, id);
      return group ? sum + placeCount(state, group) : sum;
    }, 0);
    // It names these changes, so it is about them also after something else was done.
    const latestNow = steps.last(!redo);
    const made = latestNow?.kind === "change" ? latestNow : undefined;
    const rejected = redo && first && state && findGroup(state, first.id)?.status === "rejected";
    return {
      ...answer,
      said:
        turned.length > 1
          ? word(redo ? "redidSeveral" : "undidSeveral", { n: places })
          : word(rejected ? "rejectedAgain" : redo ? "redid" : "undid", { title }),
      undo: () => turn(!redo, turned, redo ? undoing(turned, []) : redoing(turned, made), true),
    };
  }
  const undoing =
    (wanted: readonly string[], mappings: CommentMapping[]) => (state: DocumentState) => {
      const all = expand(wanted);
      const applied = all.filter(wentIn);
      const rejected = all.filter((c) => c.status === "rejected").map((c) => c.id);
      if (!applied.length && rejected.length) {
        const decision: DocumentCommand = { kind: "undo", groupId: rejected };
        return applyDocument(state, operationFor(state, "check", decision)).ok
          ? decision
          : word("reopenActive");
      }
      if (!applied.length) return word(all.length ? "undoneAlready" : "missingProposal");
      const decision: DocumentCommand = {
        kind: "undo",
        groupId: applied.map((c) => c.id),
        mappings: applied.reduce((all_, c) => loose(c, all_), mappings),
      };
      // Several changes can be undone together although one of them cannot be alone.
      const stuck = applied.find((c) => c.blocked);
      if (!stuck?.blocked || applyDocument(state, operationFor(state, "check", decision)).ok)
        return decision;
      if (applied.length === 1) return stuck.blocked;
      return word("undoTogether", { title: findGroup(state, stuck.id)?.title ?? "" });
    };
  /** With the step that was taken back, a suggestion that waits again is decided as it was. */
  const redoing = (wanted: readonly string[], step?: Decided) => (state: DocumentState) => {
    const all = expand(wanted);
    // Also one whose words stand in the text by now. The list calls that accepted, but nobody decided it.
    const waits = (id: string) => !!step && findGroup(state, id)?.status === "pending";
    const undone = all.filter((c) => isUndone(c) || waits(c.id)).map((c) => c.id);
    const [first] = undone;
    if (!first) return word(all.length ? "decided" : "missingProposal");
    const decision: DocumentCommand = step?.rejected
      ? { kind: "reject", groupId: first }
      : { kind: "redo", groupId: undone };
    const next = applyDocument(state, operationFor(state, "check", decision));
    if (!next.ok) return redoBlocked(state, undone) ?? word("redoLate");
    const { draft: text, comments } = next.value;
    const mappings = (step?.before?.comments ?? []).flatMap(({ id, range }) => {
      const placed = range && step?.before && mapComment(step.before.draft, text, range);
      return placed && comments.some((c) => c.id === id && !c.range) ? [{ id, range: placed }] : [];
    });
    return mappings.length && decision.kind === "redo" ? { ...decision, mappings } : decision;
  };
  /** Write a run of typing back, or once more. */
  function retype(step: Typed, redo: boolean): ReportAnswer {
    const { state, remote } = draft.get();
    if (!state || remote) return no(failure() ?? word("unavailable"));
    const next = retyped(step, state, redo);
    const { kind, suggestion } = step;
    const active = editingSuggestion(state);
    // There is nothing to take back from a suggestion that is not open any more.
    const gone = kind === "suggest" && !redo && !active;
    const change: DocumentCommand | undefined =
      !next || gone
        ? undefined
        : kind === "edit"
          ? { kind, report: next.report, mappings: next.comments, returns: next.returns }
          : {
              kind,
              // Its own name, so that a decision about it can be made again too.
              id:
                active?.id ??
                (suggestion && !state.changes.some(({ id }) => id === suggestion.id)
                  ? suggestion.id
                  : ids.next()),
              title: active?.groups[0]?.title ?? suggestion?.title ?? "",
              report: next.report,
              mappings: next.comments,
            };
    if (!change || !applyDocument(state, operationFor(state, "check", change)).ok) {
      steps.drop(step);
      publish();
      return no(word(redo ? "redoLate" : "undoLate"));
    }
    const before = sideOf(state, kind).report;
    // It is held like any typing if it cannot be stored now.
    void draft.command(change);
    const after = draft.get().state;
    if (after) steps.turn(step, redo, state, after);
    const caret = redo ? undefined : step.caret;
    const here = after && changedPlace(before, sideOf(after, kind).report);
    const at = caret && after && containsRange(sideOf(after, kind).report, caret) ? caret : here;
    update({ ...(at && { target: [at], selection: at }), ...closed() });
    return YES;
  }
  function turnAnswer(step: Confirmation, redo: boolean) {
    return send((state) => {
      const decision = redo ? step : { ...step, kind: "reopen" as const };
      return steps.last(redo) === step &&
        applyDocument(state, operationFor(state, "check", decision)).ok
        ? decision
        : word(redo ? "redoLate" : "undoLate");
    });
  }
  function latest(redo: boolean): Promise<ReportAnswer> {
    const answer = turning.then(async () => {
      // A decision under way is the latest thing once it is stored.
      await queue;
      const step = steps.last(redo);
      if (!step) return no(word(redo ? "noRedo" : "noUndo"));
      if (step.kind !== "change" && step.kind !== "confirm") return retype(step, redo);
      const result =
        step.kind === "confirm"
          ? await turnAnswer(step, redo)
          : await turn(
              redo,
              step.ids,
              redo ? redoing(step.ids, step) : undoing(step.ids, []),
              true,
            );
      // What waits for a connection can be tried again. Anything else stays as it is.
      if (!result.ok && !draft.get().failure) {
        steps.drop(step);
        publish();
      }
      return result;
    });
    turning = answer.catch(() => {});
    return answer;
  }

  const report: OpenReport = {
    draft: { ...draft, command: (change) => command(change) },
    get: () => now,
    load,
    subscribe(cb) {
      listeners.add(cb);
      if (listeners.size === 1) {
        stop = host.subscribe?.((id) => {
          if (id === documentId) void draft.load();
        });
        void load();
      }
      return () => {
        if (!listeners.delete(cb) || listeners.size) return;
        stop?.();
        stop = undefined;
      };
    },
    marks(mode = "editing") {
      const known = marks.get(mode);
      if (known) return known;
      // A text that opens later must not play old news.
      fresh = fresh.filter((item) => Date.now() - item.at < NEWS_MS);
      const { state, changes, focus: at } = now;
      const next: ReportMark[] = [];
      for (const { id, title, edits } of openChanges(changes)) {
        const current = at?.kind === "change" && at.id === id;
        // Words that only come in could be read nowhere else, so they are always shown.
        for (const [i, edit] of joinedRows(edits).map(comingIn).entries()) {
          const { range, before, after, block } = edit;
          const shown = current || !before;
          if (range)
            next.push({
              id: markName("change", id) + i,
              kind: "change",
              range,
              label: title,
              onPress: () => void report.open(id),
              ...(shown && before !== after && { replacement: after }),
              ...(shown && block && { block }),
            });
        }
      }
      const decided = at?.kind === "change" ? find(at.id) : undefined;
      for (const change of new Set([
        ...(state && decided && decided.status !== "open" ? [decided] : []),
        ...highlighted.flatMap(({ id, status }) => {
          const pointed = find(id);
          return pointed?.status === status ? [pointed] : [];
        }),
      ])) {
        const waits = change.status === "open";
        const tints = waits ? tintsOf(change) : state ? standingTints(state, change) : [];
        for (const [i, { range, whole }] of tints.entries())
          next.push({
            id: markName("highlight", change.id) + i,
            kind: "highlight",
            range,
            // Nothing stood here before, and a press on so much text is meant for the caret. A suggestion that waits
            // has a mark of its own to press.
            ...(whole ? { whole } : waits ? { label: change.title } : opener(change)),
          });
      }
      for (const { id, range, resolved } of state?.comments ?? [])
        if (range && (!resolved || (at?.kind === "comment" && at.id === id)))
          next.push({
            id: markName("comment", id) + "0",
            kind: "comment",
            range,
            onPress: () => void report.open(id),
          });
      if (at?.kind === "note" && at.range)
        next.push({ id: NOTE_MARK, kind: "comment", range: at.range });
      for (const { id, range, change, whole, pointed } of fresh) {
        const from = change && find(change);
        next.push({
          id,
          kind: pointed ? "place" : "fresh",
          range,
          ...(whole ? { whole } : from && opener(from)),
        });
      }
      const all = state && mode === "reviewing" ? inSuggestion(state, next) : next;
      marks.set(mode, all);
      return all;
    },
    async open(id) {
      const state = await settled();
      if (!state) return no(failure() ?? word("unavailable"));
      if (id !== undefined && state.comments.some((c) => c.id === id)) {
        focus({ kind: "comment", id });
        return YES;
      }
      const found = id === undefined ? openChanges(now.changes) : expand([id]);
      const change = found.find((c) => c.status === "open") ?? found[0];
      if (!change) return no(word(id === undefined ? "noneOpen" : "missingProposal"));
      focus({ kind: "change", id: change.id });
      return YES;
    },
    close: () => update({ focus: undefined }),
    openLayer: (layer) => update({ layer: layer ?? undefined }),
    async show(wanted) {
      const state = await settled();
      if (!state) return no(failure() ?? word("unavailable"));
      const all = [wanted].flat();
      const known = all.filter((what) => typeof what === "string");
      const chosen = expand(known);
      const tints: Tint[] = [
        ...chosen
          .filter((c) => c.status !== "open")
          .flatMap((change) => standingTints(state, change)),
        ...[
          ...all.filter((what) => typeof what !== "string"),
          ...state.comments.flatMap((c) => (c.range && known.includes(c.id) ? [c.range] : [])),
        ].map((range) => ({ range, pointed: true as const })),
        ...(now.news && known.includes(now.news.id) ? now.news.places : []).map((range) => ({
          range,
        })),
      ];
      const waiting = openChanges(now.changes).find((c) => chosen.some(({ id }) => id === c.id));
      if (!tints.length && waiting) return report.open(waiting.id);
      if (!tints.length) return no(word("noPlace"));
      tint(tints);
      update({ target: tints.map(({ range }) => range) });
      return YES;
    },
    highlight(wanted) {
      // With the decision ends what was pointed at. A row that goes away then never reports the pointer leaving.
      highlighted = wanted === null ? [] : expand(list(wanted));
      publish();
    },
    accept(id, mappings = []) {
      const known = !!find(id)?.outdated;
      return decide(id, (change) => {
        if (change.outdated && !known) return word("outdated");
        return (
          change.blocked ?? {
            kind: "accept",
            groupId: id,
            mappings: loose(change, mappings),
            ...(change.outdated && { retarget: true as const }),
          }
        );
      });
    },
    reject: (id) => decide(id, () => ({ kind: "reject", groupId: id })),
    undo: (wanted, mappings = []) =>
      wanted === undefined
        ? latest(false)
        : turn(false, list(wanted), undoing(list(wanted), mappings), false),
    redo: (wanted) =>
      wanted === undefined ? latest(true) : turn(true, list(wanted), redoing(list(wanted)), false),
    renew: (id) =>
      send(() => {
        const change = find(id);
        if (!change) return word("missingProposal");
        if (wentIn(change)) return word("decided");
        if (change.blocked && !change.outdated) return change.blocked;
        return { kind: "retarget", groupId: id };
      }),
    async confirm(wanted, readings) {
      let confirmation: DocumentCommand | undefined;
      const answer = await send((state) => {
        const groupIds = expand(list(wanted)).map((c) => c.id);
        if (!groupIds.length) return word("missingProposal");
        const open = claimPlaces(state, groupIds).flatMap((claim) => claim.readings);
        if (readings && !readings.every((reading) => open.includes(reading)))
          return word("invalid");
        confirmation = { kind: "confirm", groupIds, ...(readings && { readings: [...readings] }) };
        return confirmation;
      });
      const step = steps.last(false);
      return answer.ok && readings && step?.kind === "confirm" && jsonEqual(step, confirmation)
        ? { ...answer, undo: () => turnAnswer(step, false) }
        : answer;
    },
    note(range) {
      if (range.from < range.to) focus({ kind: "note", range });
    },
    writeNote: (note) => update({ note }),
    async addNote() {
      const { focus: at, note } = own;
      const text = note.trim();
      if (at?.kind !== "note" || !text) return no(word("pickRange"));
      return send((state) => {
        const range = own.focus?.kind === "note" ? own.focus.range : at.range;
        if (range && !containsRange(state.draft, range)) return word("pickRange");
        sent = { id: ids.next(), text };
        return { kind: "comment", comment: { ...sent, range } };
      });
    },
    attach: (commentId, range) =>
      send((state) =>
        range && (range.from === range.to || !containsRange(state.draft, range))
          ? word("attachFirst")
          : { kind: "reattach", commentId, range },
      ),
    editComment: (id, text) =>
      send((state) => {
        const words = text.trim();
        if (!words) return word("emptyComment");
        return hasComment(state, id)
          ? { kind: "edit-comment", commentId: id, text: words }
          : word("missingComment");
      }),
    async resolveComment(id, resolved = true) {
      const answer = await send((state) =>
        hasComment(state, id)
          ? { kind: "resolve-comment", commentId: id, resolved }
          : word("missingComment"),
      );
      if (answer.ok && resolved) leave(id);
      return answer;
    },
    async deleteComment(id) {
      let held: { comment: Comment; draft: Report } | undefined;
      const answer = await send((state) => {
        const comment = state.comments.find((c) => c.id === id);
        if (!comment) return word("missingComment");
        held = { comment, draft: state.draft };
        return { kind: "delete-comment", commentId: id };
      });
      if (!answer.ok || !held) return answer;
      leave(id);
      const { comment, draft: before } = held;
      return {
        ...answer,
        undo: () =>
          send((state) => {
            const range = comment.range && mapComment(before, state.draft, comment.range);
            return hasComment(state, id)
              ? word("undoneAlready")
              : { kind: "comment", comment: { ...comment, range } };
          }),
      };
    },
    dismissNews: () => update({ news: undefined }),
    save: () => send(() => ({ kind: "save", revisionId: ids.next(), at: Date.now() })),
    async restore(revisionId) {
      const answer = await send((state) =>
        resolveVersion(state, revisionId)
          ? restoring(state, revisionId, ids.next(), Date.now())
          : word("missing"),
      );
      // A card that is still open is about the text before this.
      if (answer.ok) report.close();
      return answer;
    },
    async approve(wanted) {
      const doc = await settled();
      let revisionId = wanted ?? (doc && draftRevision(doc)?.id);
      if (revisionId === undefined) {
        const why = doc && notReady(doc);
        if (why) return no(why);
        const saved = await report.save();
        if (!saved.ok) return saved;
        revisionId = draft.get().state?.head ?? "";
      }
      return send((state) => {
        const revision = resolveVersion(state, revisionId)?.saved;
        if (!revision) return word("missing");
        return (
          notReady(state, revision) ?? {
            kind: "approve",
            revisionId: revision.id,
            copyId: ids.next(),
            at: Date.now(),
          }
        );
      });
    },
    select: (selection) => {
      // Not published while only the caret moves. Whether words are selected decides what can be done with them.
      const other = hasWords(selection) !== hasWords(own.selection);
      own = { ...own, selection };
      now = { ...now, selection };
      if (other) publish();
    },
    arrived: () => update({ target: undefined }),
  };
  return report;
}
