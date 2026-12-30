import { type IdSource, jsonEqual, systemIds } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import { invariant } from "@keel-kit/result/invariant";
import {
  applyStructure,
  bare,
  changedWords,
  compareReports,
  containsRange,
  contentAt,
  hasWordsOf,
  historyLimit,
  isBlank,
  leafAt,
  leaves,
  locate,
  mapComment,
  mapEdits,
  moveEdit,
  placesOf,
  rebaseRange,
  replace,
  reportAt,
  type Spot,
  type SpotAfter,
  sameNeighbours,
  sameQuote,
  sameShape,
  sameWords,
  sentenceEnds,
  sentencesIn,
  splice,
  spotsAfter,
  textOrder,
  typingRange,
  wholeWords,
} from "./content.ts";
import {
  type ApprovedCopy,
  type Baseline,
  type Cell,
  type ChangeGroup,
  type ChangeSet,
  type ChangeTarget,
  type Comment,
  type CommentMapping,
  type Detached,
  type DocumentCommand,
  DocumentFailures,
  type DocumentOperation,
  type DocumentResult,
  type DocumentState,
  type DocumentStore,
  type HistoryEntry,
  type NewDocument,
  type Origin,
  type Projection,
  type Replacement,
  type Report,
  type Revision,
  type RevisionReason,
  type TextRange,
  type WorkedPlace,
} from "./model.ts";
import { mapReplacements } from "./reconcile.ts";
import {
  baseAt,
  changeGroups,
  DocumentOperationSchema,
  DocumentStateSchema,
  isResult,
} from "./schema.ts";
import type { DocumentOutput } from "./tasks.ts";

function invalid(message: string) {
  return err(DocumentFailures.make("invalid", message));
}
function conflict(message: string) {
  return err(DocumentFailures.make("conflict", message));
}

/** The host has authorized creation and supplied the initial revision identity. */
export function createDocument(input: NewDocument): DocumentState {
  const { id, title, author, report, revisionId, origin, comments = [], suggestOnly, at } = input;
  const initial = DocumentStateSchema.safeParse({
    version: 1,
    kind: "report",
    id,
    title,
    author,
    head: revisionId,
    generation: 0,
    draft: report,
    comments,
    revisions: [
      {
        id: revisionId,
        generation: 0,
        author,
        parents: [],
        report,
        origins: origin ? [origin] : [],
        groupIds: [],
        locations: { comments, accepted: [], pending: [] },
        conflicts: [],
        ...(at !== undefined && { at }),
      },
    ],
    approved: [],
    changes: [],
    history: [],
    ...(suggestOnly && { suggestOnly }),
  });
  invariant(initial.success, "Invalid initial document");
  return initial.data;
}

/** Keep the operation ID and payload together until an acknowledgement arrives. */
export function operationFor(
  state: DocumentState,
  id: string,
  command: DocumentCommand,
): DocumentOperation {
  return { id, documentId: state.id, head: state.head, generation: state.generation, command };
}
export function newOperation(
  state: DocumentState,
  command: DocumentCommand,
  ids: IdSource = systemIds,
): DocumentOperation {
  return operationFor(state, ids.next(), command);
}

function changeForGroup(state: DocumentState, groupId: string) {
  return state.changes.find((c) => c.groups.some((g) => g.id === groupId));
}

export function findGroup(state: DocumentState, id: string): ChangeGroup | undefined {
  return changeForGroup(state, id)?.groups.find((g) => g.id === id);
}
export interface DocumentVersion {
  saved?: Revision;
  copy?: ApprovedCopy;
  report: Report;
}

/** Never silently substitute a draft, revision or other approved copy for the requested one. */
export function resolveVersion(
  state: DocumentState,
  revisionId: string | null,
  approvedId?: string,
): DocumentVersion | undefined {
  if (revisionId === null) return approvedId === undefined ? { report: state.draft } : undefined;
  const saved = state.revisions.find((r) => r.id === revisionId);
  if (!saved) return undefined;
  if (approvedId === undefined) return { saved, report: saved.report };
  const copy = state.approved.find((c) => c.id === approvedId && c.revisionId === revisionId);
  return copy ? { saved, copy, report: copy.report } : undefined;
}

/** The revisions to list for a person, oldest first. A new report starts from an empty one, which nobody saved.
 * It counts only once it was approved. The result of a task is none of them. */
export function savedRevisions({ revisions, approved }: DocumentState): readonly Revision[] {
  const saved = revisions.filter((revision) => !isResult(revision));
  const [first, ...later] = saved;
  return first && isBlank(first.report) && !approved.some((copy) => copy.revisionId === first.id)
    ? later
    : saved;
}

/** The place of a revision among the saved ones, regardless of the open draft. The empty start has no place of
 * its own and counts as the first. The result of a task has no number, so ask `isResult` first. */
export function revisionNumber(state: DocumentState, id: string): number {
  const revision = state.revisions.find((r) => r.id === id);
  invariant(revision, "Unknown revision");
  invariant(!isResult(revision), "The result of a task has no revision number");
  return (
    Math.max(
      savedRevisions(state).findIndex((r) => r.id === id),
      0,
    ) + 1
  );
}

/** The revision that the draft started from: the one restored last, or else the saved head. */
const draftSource = (state: DocumentState): Revision | undefined =>
  resolveVersion(state, state.restoredFrom ?? state.head)?.saved;
/** A draft can cite a saved source only while its content matches that exact revision. Once every statement in
 * the draft fits, a revision that was saved with an open one says less than the draft does. The result of a task was
 * never saved, so a draft that was restored from one is not saved either. */
export function draftRevision(state: DocumentState): Revision | undefined {
  const revision = draftSource(state);
  if (!revision || isResult(revision) || !jsonEqual(revision.report, state.draft)) return undefined;
  return revision.conflicts.length && !conflicts(state).length ? undefined : revision;
}

/** `dirty` compares the text with its saved source. `pending` counts the changes left to decide and
 * `comments` the ones that are not resolved. */
export function documentStatus(state: DocumentState): {
  dirty: boolean;
  pending: number;
  comments: number;
} {
  return {
    dirty: draftRevision(state) === undefined,
    pending: changeGroups(state).filter((group) => isOpen(state, group)).length,
    comments: state.comments.filter((comment) => !comment.resolved).length,
  };
}

/** Everything that differs in `after`, as one change. `restsOn` names what it was worked out from. */
export function proposeEdit(
  state: DocumentState,
  id: string,
  title: string,
  after: Report,
  restsOn?: string[],
): ChangeSet {
  const before = state.draft;
  return {
    id,
    documentId: state.id,
    base: state.head,
    generation: state.generation,
    groups: [
      {
        id: id + "-edit",
        title,
        status: "pending",
        edits: compareReports(before, after),
        ...(sameShape(before, after) ? {} : { structure: { before, after } }),
        ...(restsOn && { restsOn }),
      },
    ],
  };
}

export function editingSuggestion(state: DocumentState): ChangeSet | undefined {
  return state.changes.find((change) => change.manual && change.groups[0]?.status === "pending");
}

/** The text a change was written for, while the history or a revision still holds it. */
function writtenFor(state: DocumentState, change: ChangeSet, group: ChangeGroup) {
  const generation = group.retargetedAt ?? change.generation;
  return (
    reportAt(state, generation) ??
    state.revisions.find((revision) => revision.generation === generation)?.report
  );
}

// A partial replacement can hold just one digit or the middle of a word.
// Resolve the whole target once for comparison and for display. The accepted
// siblings of a change were written against the same text and belong to it.
function claimReport(state: DocumentState, group: ChangeGroup, original = false) {
  if (group.structure) return original ? group.structure.before : group.structure.after;
  const change = changeForGroup(state, group.id);
  if (!change) return null;
  const generation = group.retargetedAt ?? change.generation;
  const before = writtenFor(state, change, group);
  if (!before) return undefined;
  const own = original ? [] : group.edits;
  const siblings = change.groups.flatMap((g) =>
    g.id !== group.id &&
    g.status === "accepted" &&
    !g.structure &&
    (g.retargetedAt ?? change.generation) === generation
      ? g.edits
      : [],
  );
  return (replace(before, [...own, ...siblings]) ?? replace(before, own))?.report ?? null;
}

function sameTargets(draft: Report, expected: Report, group: ChangeGroup) {
  if (group.structure) return jsonEqual(draft, expected);
  return group.edits.every(({ range }) => {
    const target = contentAt(expected, range.id);
    return target && contentAt(draft, range.id)?.text === target.text;
  });
}

/** The draft has the shape this change made, and the blocks it touched are as it left them. */
const holdsStructure = (draft: Report, structure: NonNullable<ChangeGroup["structure"]>) =>
  applyStructure(structure.after, structure.before, draft) !== null;

function matches(state: DocumentState, group: ChangeGroup, original = false) {
  if (group.structure && !original) return holdsStructure(state.draft, group.structure);
  const expected = claimReport(state, group, original);
  if (expected === undefined) return undefined;
  return !!expected && sameTargets(state.draft, expected, group);
}

// Returning both sides to a known consistent pair is a manual correction.
// Preserve the decisions and their undo history. Never clear a saved conflict.
function restoredPair(state: DocumentState, claim: ChangeGroup, support: ChangeGroup) {
  if (!matches(state, claim, true) || !matches(state, support, true)) return false;
  return state.revisions.some(
    (r) =>
      !r.conflicts.length &&
      sameTargets(state.draft, r.report, claim) &&
      sameTargets(state.draft, r.report, support),
  );
}

/** The edits of a claim that still read as the change found them or left them. What the author wrote in other
 * words, or removed, is the author's own and nothing here can judge it. */
function stillClaimed(state: DocumentState, group: ChangeGroup): number[] {
  const all = [...group.edits.keys()];
  if (group.structure) return all;
  const change = changeForGroup(state, group.id);
  const source = change && writtenFor(state, change, group);
  // Words that a later change wrote are that change's statement, also when they read as they once did.
  const later =
    change && group.status === "accepted"
      ? state.changes.slice(state.changes.indexOf(change) + 1).flatMap((c) => c.groups)
      : [];
  const taken = later.flatMap((g) =>
    g.status === "accepted" && !g.structure ? standingWords(state, g) : [],
  );
  return all.filter((i) => {
    const edit = group.edits[i];
    const id = edit?.range.id ?? "";
    const now = contentAt(state.draft, id)?.text;
    if (!edit || now === undefined) return false;
    const was = source && contentAt(source, id)?.text;
    const { before, after } = was === undefined ? edit : wholeWords(was, edit);
    const own = (from: number, to: number) =>
      !taken.some((range) => range?.id === id && range.from < to && range.to > from);
    // Without words of its own a side can only be told by the whole text.
    return [before, after].some((words) =>
      words.trim()
        ? placesOf(now, words).some((from) => own(from, from + words.length))
        : now === was,
    );
  });
}

/** One block or cell as a change found it, while the history or a revision still holds it. A block that the
 * change adds was empty. */
function sourceLeaf(
  state: DocumentState,
  change: ChangeSet,
  group: ChangeGroup,
  id: string,
): Cell | undefined {
  if (group.structure) return contentAt(group.structure.before, id) ?? { id, text: "", marks: [] };
  const saved = writtenFor(state, change, group);
  return saved ? contentAt(saved, id) : leafAt(state, group.retargetedAt ?? change.generation, id);
}

/** Keep how each edit reads in whole words. The text it was written for is not kept forever. A `structure`
 * says itself what it changes. */
function spelledOut(state: DocumentState, change: ChangeSet, given: ChangeGroup): ChangeGroup {
  const { structure } = given;
  const edits = structure ? compareReports(structure.before, structure.after) : given.edits;
  const group = { ...given, edits };
  const words = group.edits.map((edit) => {
    const { from, to } = edit.range;
    const text = sourceLeaf(state, change, group, edit.range.id)?.text;
    const known = text !== undefined && text.slice(from, to) === edit.before;
    const { before, after } = known ? wholeWords(text, edit) : edit;
    return { before, after };
  });
  const { words: _, ...rest } = group;
  const whole = words.every((w, i) => w.before === group.edits[i]?.before);
  return whole ? rest : { ...rest, words };
}

type Basis = NonNullable<ChangeGroup["basis"]>;
/** What this change and the ones before it worked out, such as a total. That follows from the rest of its table, so it
 * is no news to anything else that rests on the table. A figure that somebody gave is none of it. The list never
 * changes for a change, whatever is undone or written later. */
function derived(changes: readonly ChangeSet[], { id }: ChangeGroup): Set<string> {
  const ids = new Set<string>();
  for (const { groups } of changes) {
    for (const { restsOn, edits } of groups)
      if (restsOn)
        for (const { range } of edits)
          if (restsOn.includes(range.id)) ids.delete(range.id);
          else ids.add(range.id);
    if (groups.some((g) => g.id === id)) break;
  }
  return ids;
}
/** How the texts that a change rests on read in a report. A table that is named as a whole counts without what was
 * worked out in it. An empty cell says nothing, so a new row counts from its first word on. */
function basisIn(report: Report, group: ChangeGroup, changes: readonly ChangeSet[]): Basis {
  const { restsOn = [] } = group;
  const aside = restsOn.length ? derived(changes, group) : new Set();
  const read = restsOn
    .flatMap((id) => leaves({ blocks: report.blocks.filter((block) => block.id === id) }))
    .filter(({ id }) => !aside.has(id))
    .concat(restsOn.flatMap((id) => contentAt(report, id) ?? []));
  return [...new Map(read.map(({ id, text }) => [id, text.trim()]))]
    .flatMap(([id, text]) => (text ? [{ id, text }] : []))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));
}
/** Whether they read in this report as they did for the change. */
function fitsBasis(report: Report, group: ChangeGroup, changes: readonly ChangeSet[]): boolean {
  if (!group.restsOn) return true;
  const now = basisIn(report, group, changes);
  return [group.basis, group.seen].some((basis) => basis && jsonEqual(basis, now));
}

/** These changes with every one of `all` that they depend on. */
function withNeeded(all: ChangeGroup[], groups: ChangeGroup[]): ChangeGroup[] {
  const needed = new Set(groups.map((g) => g.id));
  for (const id of needed)
    for (const other of all.find((g) => g.id === id)?.dependsOn ?? []) needed.add(other);
  return all.filter((g) => needed.has(g.id));
}

/** The text that a new change was worked out for: the one it was written against, with the changes it depends on
 * and what it writes itself. */
function workedOutFor(
  state: DocumentState,
  change: ChangeSet,
  group: ChangeGroup,
): Report | undefined {
  const { generation } = change;
  // Inside a run of typing only the text ahead of it is known.
  const source =
    writtenFor(state, change, group) ??
    (generation >= (state.historyFloor ?? 0)
      ? state.history.find((h) => h.generation > generation)?.before
      : undefined);
  if (!source) return undefined;
  const all = [...changeGroups(state), ...change.groups];
  const missing = withNeeded(all, [group]).filter((g) => g.status === "pending");
  const steps = [
    ...missing.filter((g) => !change.groups.includes(g)).map((g) => [g]),
    missing.filter((g) => change.groups.includes(g)),
  ];
  return steps.reduce((report, groups) => {
    const edits = groups.flatMap((g) => (g.structure ? [] : g.edits));
    const edited = replace(report, edits)?.report ?? report;
    return groups.reduce(
      (now, { structure: s }) => (s && applyStructure(s.before, s.after, now)) ?? now,
      edited,
    );
  }, source);
}
/** A change set as the engine keeps it, with what is only known while it is new. */
function withBasis(state: DocumentState, given: ChangeSet): ChangeSet {
  const change = { ...given, groups: given.groups.map((g) => spelledOut(state, given, g)) };
  const changes = [...state.changes, change];
  const groups = change.groups.map((group) => {
    const report = group.restsOn && workedOutFor(state, change, group);
    return report ? { ...group, basis: basisIn(report, group, changes) } : group;
  });
  return { ...change, groups };
}

/** The same for one edit once nobody knows the text any more that it was written for. The place that its next step
 * back or forward has tells where to look. An applied one without such a place counts where its words stand once. */
function standsAt(group: ChangeGroup, i: number, now: Cell, applied: boolean): TextRange | null {
  const edit = group.edits[i];
  if (!edit) return null;
  const { before, after } = group.words?.[i] ?? edit;
  const inverse = group.inverse ?? [];
  const target = group.targets?.[i] ?? edit.range;
  const live = applied
    ? inverse[takenBack(group, inverse).indexOf(edit)]?.range
    : "was" in target
      ? undefined
      : target;
  const { id } = now;
  const words = applied ? after : before;
  if (!words) return live ? { id, from: live.from, to: live.from } : null;
  for (const quote of [words, bare(words)]) {
    const spots = placesOf(now.text, quote);
    const at = live
      ? spots.find((n) => n <= live.to && n + quote.length >= live.from)
      : applied && spots.length === 1
        ? spots[0]
        : undefined;
    if (at !== undefined) return { id, from: at, to: at + quote.length };
  }
  return null;
}
/** Where the words of each edit stand in the draft: the new ones while the change is applied, the earlier
 * ones otherwise. Null where they are gone, or where their place is no longer known. */
export function standingWords(state: DocumentState, group: ChangeGroup): (TextRange | null)[] {
  const change = changeForGroup(state, group.id);
  const applied = isApplied(state, group);
  return group.edits.map((edit, i) => {
    const { id } = edit.range;
    const now = contentAt(state.draft, id);
    if (!now || !change) return null;
    const source = sourceLeaf(state, change, group, id);
    if (!source) return standsAt(group, i, now, applied);
    let [was, step] = [source, edit];
    if (applied) {
      const own = group.edits.filter((e) => e.range.id === id).toSorted(textOrder);
      const made = replace({ blocks: [{ kind: "paragraph", ...source }] }, own);
      const left = made && contentAt(made.report, id);
      const inverse = made?.inverse[own.indexOf(edit)];
      if (!left || !inverse) return null;
      [was, step] = [left, inverse];
    }
    const words = wholeWords(was.text, step);
    if (now.text === was.text) return { id, from: words.from, to: words.to };
    const place = moveEdit(step, was, now);
    if (!place) return null;
    // An edit that only removed something left no words. Its place is there while its neighbours are.
    if (!words.before && "kind" in now) return { id, from: place.range.from, to: place.range.from };
    for (const quote of [words.before, bare(words.before)]) {
      const [first, second] = placesOf(place.before, quote);
      if (first === undefined || second !== undefined) continue;
      const start = place.range.from + first;
      return { id, from: start, to: start + quote.length };
    }
    return null;
  });
}
/** In how many places the words of a change stand. One that adds, moves or removes blocks is one place. */
export const placeCount = (state: DocumentState, group: ChangeGroup): number =>
  group.structure ? 1 : standingWords(state, group).filter((range) => range).length;

interface Placed extends Replacement {
  /** The author already typed the result here. */
  held?: true;
}

/** Follow each target of a change that is not in the draft. A place whose words were changed keeps its earlier
 * text. Null means that the text it was written for is no longer known. */
function followedTargets(
  state: DocumentState,
  change: ChangeSet,
  group: ChangeGroup,
): ChangeTarget[] | null {
  if (group.targets !== undefined) return group.targets;
  const generation = group.retargetedAt ?? change.generation;
  const targets: ChangeTarget[] = [];
  for (const { range, before } of group.edits) {
    const live = rebaseRange(state, generation, range);
    if (live && sameWords(state, generation, range, live)) {
      targets.push(live);
      continue;
    }
    const leaf = leafAt(state, generation, range.id);
    if (!leaf || leaf.text.slice(range.from, range.to) !== before) return null;
    targets.push(settle({ ...range, was: { text: leaf.text, marks: leaf.marks } }, state.draft));
  }
  return targets;
}

/** The change with its targets of this moment. One with a `structure` finds its place by itself. */
const tracked = (state: DocumentState, change: ChangeSet, group: ChangeGroup): ChangeGroup =>
  group.structure ? group : { ...group, targets: followedTargets(state, change, group) };

/** A place together with the text it stands in, so that it can be found again. */
function remember(range: TextRange, report: Report): ChangeTarget {
  const leaf = contentAt(report, range.id);
  return { ...range, ...(leaf && { was: { text: leaf.text, marks: leaf.marks } }) };
}
/** A place comes back as soon as its text does. */
function settle(target: ChangeTarget, draft: Report): ChangeTarget {
  const { was, ...range } = target;
  return (was && locate(range, was, contentAt(draft, range.id))) || target;
}

function currentEdits(
  state: DocumentState,
  change: ChangeSet,
  group: ChangeGroup,
): Placed[] | null {
  if (group.status === "accepted") {
    if (group.inverse !== undefined) return group.inverse;
    // Without an `inverse` of its own, the checkpoint of its acceptance has one.
    const prior = state.history.findLast((h) => h.groupId === group.id);
    return prior?.inverse
      ? mapReplacements(prior.inverse, (range) => rebaseRange(state, prior.generation, range))
      : null;
  }
  const targets = followedTargets(state, change, group);
  if (!targets) return null;
  const edits: Placed[] = [];
  for (const [i, edit] of group.edits.entries()) {
    const target = targets[i];
    if (!target) return null;
    const { was, ...range } = target;
    if (!was) {
      edits.push({ ...edit, range });
      continue;
    }
    const result = { ...range, to: range.from + edit.after.length };
    const held = locate(result, splice(was, { ...edit, range }), contentAt(state.draft, range.id));
    if (!held) return null;
    edits.push({ ...edit, range: held, before: edit.after, held: true });
  }
  return edits;
}

/** Whether the draft holds this change: the author accepted it, or typed the same result. */
export function isApplied(state: DocumentState, group: ChangeGroup): boolean {
  if (group.status !== "pending") return group.status === "accepted";
  if (group.structure) return holdsStructure(state.draft, group.structure);
  // A change that still finds its original text cannot be there already.
  if (!group.targets?.some((t) => t.was) && group.targets !== undefined) return false;
  const change = changeForGroup(state, group.id);
  return (change && currentEdits(state, change, group)?.every((e) => e.held)) ?? false;
}

/** Whether this change still waits for a decision. One that the author typed does not. */
export const isOpen = (state: DocumentState, group: ChangeGroup): boolean =>
  group.status === "pending" && !isApplied(state, group);

function intact(state: DocumentState, group: ChangeGroup, complete = false): boolean {
  const match = matches(state, group);
  if (match || (complete && match === false)) return match;
  if (group.structure) return false;
  const change = changeForGroup(state, group.id);
  const edits = change && currentEdits(state, change, group);
  return !!edits && replace(state.draft, edits) !== null;
}
/** Whether the draft holds this change and nobody edited its words since. Another change may rely on
 * this one only then. */
export const isIntact = (state: DocumentState, group: ChangeGroup): boolean =>
  isApplied(state, group) && intact(state, group, true);
/** Whether the words of an applied change still stand in the draft. Unlike `isIntact` it does not ask what
 * else was written in the same block. */
export const isPresent = (state: DocumentState, group: ChangeGroup): boolean =>
  isApplied(state, group) &&
  (intact(state, group) || (!group.structure && standingWords(state, group).every((r) => r)));

const numbersOf = (text = ""): string[] => text.match(/[+\-−–]?\p{N}+(?:[.,]\p{N}+)*/gu) ?? [];
/** A short name for the numbers that a change rests on. An edit of words alone leaves them as they are. */
const digest = (basis: Basis = []): string =>
  shortName(
    JSON.stringify(
      basis.flatMap(({ id, text }) => {
        const numbers = numbersOf(text);
        return numbers.length ? [[id, ...numbers]] : [];
      }),
    ),
  );
function shortName(text: string): string {
  let [a, b] = [0x811c9dc5, 0x9e3779b9];
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995);
    b ^= b >>> 13;
  }
  return (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36);
}

/** Names nothing that a change worked out: a heading, or the name of a row or a column. */
function isName(report: Report, id: string): boolean {
  for (const block of report.blocks) {
    if (block.id === id) return block.kind === "heading" && !/\p{N}/u.test(block.text);
    if (block.kind !== "table") continue;
    for (const [i, { cells }] of block.rows.entries()) {
      const column = cells.findIndex((cell) => cell.id === id);
      if (column < 0) continue;
      return cells.length > 1 && (!column || (!i && !/\p{N}/u.test(cells[column]?.text ?? "")));
    }
  }
  return false;
}
type Fit = WorkedPlace["fits"][number];
interface Standing {
  /** Stable index within the change, independent of the current values of its inputs. */
  index: number;
  /** Empty where a change without `restsOn` left nothing to read. */
  ranges: TextRange[];
  /** What somebody reads who confirms it. Other words around a number do not count, only other numbers. */
  reading: string;
  /** Whether it was written or confirmed for the numbers behind it now. */
  settled: boolean;
  /** What an answer adds to a place that names its inputs. */
  fit?: Fit;
}
/** Where a place stands in a report. Nothing, once it is gone. */
function rangeIn(report: Report, { id, sentence }: WorkedPlace): TextRange | undefined {
  const leaf = contentAt(report, id);
  if (!leaf || sentence === null) return undefined;
  return { id, ...(sentence ?? { from: 0, to: leaf.text.length }) };
}
function rangesIn(report: Report, place: WorkedPlace): TextRange[] {
  const first = rangeIn(report, place);
  return first ? [first, ...(place.continuation ?? [])] : [];
}
const textAt = (report: Report, range: TextRange | undefined): string | undefined =>
  range && contentAt(report, range.id)?.text.slice(range.from, range.to);
const readRanges = (report: Report, ranges: TextRange[]): string =>
  ranges.map((range) => textAt(report, range)).join(" ");
const sentenceTexts = (text: string): string[] =>
  sentencesIn(text).map(({ from, to }) => text.slice(from, to));
/** What an answer to a sentence is about: its numbers, or its words where it has none. For several it is all of them,
 * one by one. */
const numbersIn = (text: string): string =>
  sentenceTexts(text)
    .map((quote) => numbersOf(quote).join(" ") || "=" + shortName(quote))
    .join(" | ");
/** Whether a sentence says something about the numbers behind it: with a number, or as one that had a number before.
 * Once some of its wordings are forgotten nobody knows, and it counts. */
const isAbout = (fits: Fit[], numbers: string): boolean =>
  /(?:^|\| )(?!=|gone)/.test(numbers) ||
  fits.some((fit) => fit.numbers === numbers) ||
  fits.length >= historyLimit;
const isKnown = (fits: Fit[], { numbers, behind }: Fit): boolean =>
  fits.some((fit) => fit.numbers === numbers && fit.behind === behind);
type Covered = (group: ChangeGroup, place: WorkedPlace, range: TextRange) => boolean;
/** Whether a place of a change belongs to another one with `restsOn`, which wrote it later. */
function coveredIn(state: DocumentState): Covered {
  const groups = changeGroups(state);
  const order = new Map(groups.map(({ id }, i) => [id, i]));
  const at = (id: string) => order.get(id) ?? 0;
  const written = groups.flatMap(({ id, status, restsOn, places }) =>
    status === "accepted" && restsOn
      ? (places ?? []).flatMap((place) =>
          rangesIn(state.draft, place).map((range) => ({ by: id, since: place.since, range })),
        )
      : [],
  );
  return (group, place, { id, from, to }) => {
    const later = written.filter(
      ({ by, since, range }) =>
        range.id === id && (since - place.since || at(by) - at(group.id)) > 0,
    );
    if (!later.length) return false;
    // A later change that wrote one sentence of a place says nothing about the others.
    const text = contentAt(state.draft, id)?.text ?? "";
    const parts = place.sentence
      ? sentencesIn(text.slice(from, to)).map((s) => ({ from: from + s.from, to: from + s.to }))
      : [{ from, to }];
    return parts.every((s) => later.some(({ range }) => range.from < s.to && range.to > s.from));
  };
}
/** The places that a change with `restsOn` worked out, whoever wrote what stands there now. One that a later change
 * wrote is not among them, and neither is a figure that was given or a place without a number. */
function workedOut(state: DocumentState, group: ChangeGroup, covered: Covered): Standing[] {
  if (group.status !== "accepted") return [];
  const behind = digest(basisIn(state.draft, group, state.changes));
  return (group.places ?? []).flatMap((place, index): Standing[] => {
    const { fits } = place;
    const ranges = rangesIn(state.draft, place);
    if (ranges.every((r) => group.restsOn?.includes(r.id) || covered(group, place, r))) return [];
    const text = readRanges(state.draft, ranges);
    const all = numbersOf(text).join(" ");
    const numbers = place.sentence ? numbersIn(text) : all;
    if (place.sentence ? !isAbout(fits, numbers) : !numbers && !fits.length) return [];
    const reading = JSON.stringify([group.id, index, all, behind]);
    const settled = isKnown(fits, { numbers, behind });
    return [{ ranges, reading, settled, index, fit: { numbers, behind } }];
  });
}
/** The latest wording comes last. Typing adds one for each letter, so the ones in the middle are forgotten first: Undo leads
 * back to the early ones. */
function withFit(fits: Fit[], fit: Fit): Fit[] {
  const all = [...fits.filter((known) => !jsonEqual(known, fit)), fit];
  return all.length > historyLimit ? all.toSpliced(historyLimit / 2, 1) : all;
}
/** The places of a change without `restsOn`. Each reading includes the values of the changes that they
 * depend on. */
function claimed(state: DocumentState, group: ChangeGroup): Standing[] {
  const places = (g: ChangeGroup) => {
    const words = standingWords(state, g);
    return g.edits.map(({ range: { id } }, i): TextRange[] => {
      const leaf = contentAt(state.draft, id);
      return leaf && !g.restsOn?.includes(id)
        ? [words[i] ?? { id, from: 0, to: leaf.text.length }]
        : [];
    });
  };
  const support = changeGroups(state).filter(
    (g) => group.dependsOn?.includes(g.id) || g.affects?.includes(group.id),
  );
  const reading = JSON.stringify(
    [group, ...support].flatMap((g) => [
      ...places(g)
        .flat()
        .map((range) => around(state.draft, range).text),
      ...basisIn(state.draft, g, state.changes),
    ]),
  );
  const own = places(group);
  return stillClaimed(state, group).map((i) => {
    const key = JSON.stringify([group.id, i, reading]);
    return {
      ranges: own[i]?.filter(({ id }) => !isName(state.draft, id)) ?? [],
      index: i,
      reading: key,
      // Older drafts used one answer for every place of this change.
      settled: !!group.confirmed?.some((read) => read.includes(key) || read.includes(reading)),
    };
  });
}
const standing = (state: DocumentState, group: ChangeGroup, covered: Covered): Standing[] =>
  group.restsOn ? workedOut(state, group, covered) : claimed(state, group);

/** The cell, or the sentences around a place in a paragraph. */
function around(report: Report, { id, from, to }: TextRange): { range: TextRange; text: string } {
  const leaf = contentAt(report, id);
  const text = leaf?.text ?? "";
  const ends = leaf && "kind" in leaf ? sentenceEnds(text) : [];
  const start = ends.findLast((end) => end <= from) ?? 0;
  const quote = text.slice(start, ends.find((end) => end > start && end >= to) ?? text.length);
  const first = start + quote.length - quote.trimStart().length;
  const words = quote.trim();
  return { range: { id, from: first, to: first + words.length }, text: words };
}
/** A cell that changes worked out, or all that stands where a sentence of theirs stood. */
export interface ClaimPlace {
  /** The first range, and all parts of the same statement in reading order. */
  range: TextRange;
  ranges: TextRange[];
  /** The numeric inputs whose values the author is reviewing. */
  sources?: string[];
  text: string;
  /** The changes that wrote it. */
  groupIds: string[];
  /** What was read here, one entry per change. An entry stays the same until other numbers stand behind it. */
  readings: string[];
}
/** The places of these changes that somebody has to look at, in reading order. Each one is listed once, also when
 * several changes wrote it. With a revision it reads that text. */
export function claimPlaces(
  state: DocumentState,
  groupIds: string | readonly string[],
  revisionId?: string,
): ClaimPlace[] {
  const saved = state.revisions.find((r) => r.id === revisionId);
  const then = saved ? { ...state, draft: saved.report, ...restoreLocations(state, saved) } : state;
  const covered = coveredIn(then);
  const places: ClaimPlace[] = [];
  for (const id of new Set([groupIds].flat())) {
    const group = findGroup(then, id);
    if (!group) continue;
    const sources = basisIn(then.draft, group, then.changes).flatMap(({ id: source, text }) =>
      numbersOf(text).length ? [source] : [],
    );
    for (const place of standing(then, group, covered)) {
      if (place.settled) continue;
      const parts = place.ranges.map((r) => around(then.draft, r));
      const range = parts[0]?.range;
      if (!range) continue;
      places.push({
        range,
        ranges: parts.map((p) => p.range),
        text: parts.map((p) => p.text).join(" "),
        groupIds: [id],
        readings: [place.reading],
        ...(sources.length && { sources }),
      });
    }
  }
  const order = new Map(leaves(then.draft).map((leaf, i) => [leaf.id, i]));
  const at = ({ range }: ClaimPlace) => order.get(range.id) ?? 0;
  const merged: ClaimPlace[] = [];
  for (const place of places.toSorted((a, b) => at(a) - at(b) || a.range.from - b.range.from)) {
    const last = merged.at(-1);
    const { id, from, to } = place.range;
    if (last?.range.id !== id || (last.range.to <= from && last.range.from !== from)) {
      merged.push(place);
      continue;
    }
    last.range = { id, from: last.range.from, to: Math.max(last.range.to, to) };
    last.ranges = [
      last.range,
      ...(place.ranges.length > last.ranges.length ? place.ranges : last.ranges).slice(1),
    ];
    last.text = readRanges(then.draft, last.ranges);
    if (place.sources) last.sources = [...new Set([...(last.sources ?? []), ...place.sources])];
    last.groupIds = [...new Set([...last.groupIds, ...place.groupIds])];
    last.readings = [...new Set([...last.readings, ...place.readings])];
  }
  return merged;
}
/** The same places in words. */
export const claimValues = (state: DocumentState, groupIds: string | readonly string[]): string[] =>
  claimPlaces(state, groupIds).map(({ text }) => text);

/** The changes with a statement that nobody looked at since the values behind it changed, by their ID. For one with
 * `restsOn` each place is judged by itself, and only numbers count. What was confirmed fits until these values read
 * otherwise. */
export function conflicts(state: DocumentState): string[] {
  const all = changeGroups(state);
  const byId = new Map(all.map((group) => [group.id, group]));
  const stale = new Set<ChangeGroup>();
  for (const group of all) {
    const accepted = group.status === "accepted";
    if (group.restsOn) {
      if (accepted) stale.add(group);
    } else
      for (const id of group.dependsOn ?? []) {
        const prerequisite = byId.get(id);
        if (!prerequisite) continue;
        if (!accepted && prerequisite.status !== "accepted") continue;
        const supported =
          prerequisite.status === "accepted"
            ? intact(state, prerequisite, true)
            : matches(state, prerequisite) || isIntact(state, prerequisite);
        if (
          (!supported || !(accepted ? intact(state, group) : matches(state, group))) &&
          stillClaimed(state, group).length &&
          !restoredPair(state, group, prerequisite)
        )
          stale.add(group);
      }
    if (accepted)
      for (const id of group.affects ?? []) {
        const target = byId.get(id);
        if (
          target &&
          !target.restsOn &&
          target.status !== "accepted" &&
          !matches(state, target) &&
          stillClaimed(state, target).length
        )
          stale.add(target);
      }
  }
  const covered = coveredIn(state);
  return all.flatMap((group) =>
    stale.has(group) && standing(state, group, covered).some(({ settled }) => !settled)
      ? [group.id]
      : [],
  );
}

/** The places of a change that has just gone into this report, from what it wrote there. A heading or a name is none,
 * and what it only removed left none. A change that is made again keeps what was known about its places. */
function placesOfChange(
  report: Report,
  group: ChangeGroup,
  written: readonly Replacement[],
  since: number,
): WorkedPlace[] {
  const behind = digest(group.basis);
  const found = written.flatMap((edit): WorkedPlace[] => {
    const { id } = edit.range;
    const leaf = contentAt(report, id);
    if (!leaf || isName(report, id)) return [];
    if (!("kind" in leaf)) return leaf.text.trim() ? [{ id, since, fits: [] }] : [];
    if (leaf.kind === "heading") return [];
    const wide = wholeWords(leaf.text, { ...edit, before: edit.after, after: edit.before });
    // An edit can reach over a sentence beside its own. One that stood there before was not written by it.
    const was = leaf.text.slice(0, edit.range.from) + edit.before + leaf.text.slice(edit.range.to);
    const isWritten = ({ from, to }: { from: number; to: number }) => {
      const count = (text: string) =>
        sentenceTexts(text).filter((words) => words === leaf.text.slice(from, to)).length;
      return was === leaf.text || count(leaf.text) > count(was);
    };
    return sentencesIn(leaf.text).flatMap((sentence) =>
      sentence.from < wide.to && sentence.to > wide.from && isWritten(sentence)
        ? [{ id, sentence, since, fits: [] }]
        : [],
    );
  });
  const places = found.filter((place, i) => found.findIndex((p) => jsonEqual(p, place)) === i);
  return places.map((place, i) => {
    const earlier = group.places?.[i];
    const fits = earlier?.id === place.id ? earlier.fits : [];
    const text = textAt(report, rangeIn(report, place)) ?? "";
    if (group.restsOn?.includes(place.id) || !numbersOf(text).length) return { ...place, fits };
    const numbers = place.sentence ? numbersIn(text) : numbersOf(text).join(" ");
    return { ...place, fits: withFit(fits, { numbers, behind }) };
  });
}

const isFinished = (sentence: string): boolean =>
  sentenceEnds(sentence + " ").at(-1) === sentence.length + 1;
/** Whether one or several whole sentences stand here. */
const isWhole = (text: string, from: number, to: number): boolean => {
  const all = sentencesIn(text);
  return all.some((s) => s.from === from) && all.some((s) => s.to === to);
};
/** The words of a sentence that a step deleted. Whoever holds the delete key takes it away in several steps, so they are
 * read where it began to get shorter. */
function wordsOf(
  base: Report,
  history: readonly HistoryEntry[],
  { id, from, to }: TextRange,
): string {
  const text = contentAt(base, id)?.text ?? "";
  const [head, tail] = [text.slice(0, from).trimEnd(), text.slice(to).trimStart()];
  let words = text.slice(from, to);
  for (const [i, { before }] of history.toReversed().entries()) {
    const was = contentAt(before, id)?.text ?? "";
    // What stands around it is still the same, so it began and ended between these two.
    if (!was.startsWith(head) || !was.endsWith(tail)) break;
    // A capital letter tells that its beginning is still there, and a full stop its end. What has no number left says
    // too little.
    const isBegun = /^\p{Lu}.*\p{N}/su.test(words);
    const longer = sentenceTexts(was.slice(head.length, was.length - tail.length)).find(
      (quote) =>
        (!isFinished(words) && quote.startsWith(words)) || (!isBegun && quote.endsWith(words)),
    );
    if (!longer || (i && longer === words)) break;
    words = longer;
  }
  return words;
}
const paragraphTexts = (report: Report): Map<string, string> =>
  new Map(
    report.blocks.flatMap((block) =>
      block.kind === "table" ? [] : [[block.id, block.text] as const],
    ),
  );
/** How often some letters stand in all of the texts. */
const countIn = (texts: Map<string, string>, letters: string): number =>
  [...texts.values()].reduce((n, text) => n + text.split(letters).length - 1, 0);
/** Whether a place once held a sentence with these numbers. */
const isPart = (quote: string, fits: Fit[]): boolean =>
  fits.some(({ numbers }) => numbers.split(" | ").includes(numbersIn(quote)));
interface Followed {
  /** The change that wrote it. */
  by: string;
  place: WorkedPlace;
  /** Whether it was deleted, and what is written beside the new one belongs to it too. */
  isOpen: boolean;
  near?: SpotAfter;
  now?: TextRange | undefined;
  /** A paragraph break within this range. */
  tail?: TextRange;
  /** Where it was, once it stands nowhere. */
  spot?: Spot;
  /** Whether a new sentence took its spot. */
  isNew?: boolean;
  /** How it read, where the new one stood beside it first. */
  was?: string;
}
/** When Enter divides a paragraph the editor may keep either ID. The new block can already have
 * moved elsewhere by the time the edit arrives. Look for its exact words, ignoring the space at the break. */
function divided(
  { id, sentence }: WorkedPlace,
  old: Map<string, string>,
  texts: Map<string, string>,
): [TextRange, TextRange] | undefined {
  const was = old.get(id);
  const kept = texts.get(id);
  if (!sentence || !was || !kept || was === kept) return undefined;
  for (const [other, added] of texts) {
    if (old.has(other)) continue;
    for (const first of [true, false]) {
      const head = (first ? kept : added).trimEnd();
      const last = first ? added : kept;
      const tail = last.trimStart();
      if (!was.startsWith(head) || was.slice(head.length).trimStart() !== tail) continue;
      const end = was.length - sentence.to;
      if (sentence.from >= head.length || end >= tail.length) continue;
      return [
        { id: first ? id : other, from: sentence.from, to: head.length },
        { id: first ? other : id, from: last.length - tail.length, to: last.length - end },
      ];
    }
  }
  return undefined;
}
/** Find the sentences of all changes after a step. Each one stays where it stands, or else goes where its words went,
 * also some steps later. One that is gone leaves its spot behind, and the next new sentence there is the same place. */
function followSentences(
  before: Report,
  after: Report,
  all: readonly Followed[],
  returning: boolean,
  history: readonly HistoryEntry[],
): void {
  const [old, texts] = [paragraphTexts(before), paragraphTexts(after)] as const;
  // Each sentence of the text is one place of a change, and can be a place of several changes.
  const isFree = (range: TextRange, of: readonly Followed[]) =>
    !of.some(({ now }) => now?.id === range.id && now.from < range.to && now.to > range.from);
  const look = (find: (followed: Followed) => TextRange | undefined) => {
    for (const followed of all) followed.now ??= find(followed);
  };
  /** The texts before the step without this part. */
  const without = (id: string, range: Pick<TextRange, "from" | "to"> | null | undefined) => {
    const text = old.get(id);
    return range && text !== undefined
      ? new Map(old).set(id, text.slice(0, range.from) + "\n" + text.slice(range.to))
      : old;
  };

  /** With what was typed in front of it, since that is one sentence with it. */
  const standsAs = (id: string, range: Pick<TextRange, "from" | "to">) =>
    around(before, { id, ...range }).range;
  /** Where the words of a sentence went: the ones that stood there before the step, or the ones of a sentence that was gone.
   * Words of a gone one that nobody finished can stand in any other one, so they do not count as a part of it. */
  const byWords = ({ by, place }: Followed, was: "stood" | "words" | "first") => {
    const home = old.get(place.id) ?? "";
    const stood = was === "stood" && place.sentence && standsAs(place.id, place.sentence);
    const words = was === "stood" ? stood && home.slice(stood.from, stood.to) : place[was];
    if (!words || !bare(words)) return undefined;
    const others = without(place.id, stood || undefined);
    const placesIn = (text = "") =>
      placesOf(text, words).filter(
        (from) => was === "stood" || isFinished(words) || isWhole(text, from, from + words.length),
      );
    const total = (report: Map<string, string>) =>
      [...report.values()].reduce((n, text) => n + placesIn(text).length, 0);
    const own = all.filter((other) => other.by === by);
    for (const [id, text] of texts) {
      // It comes in where these words stand more often than they did without it, in the paragraph and in the report.
      if (placesIn(text).length <= placesIn(others.get(id)).length || total(texts) <= total(others))
        continue;
      const rangeAt = (from: number) => ({ id, from, to: from + words.length });
      // When one copy comes back, another cannot claim the same words inside a longer sentence.
      const candidates = placesIn(text);
      const whole = candidates.filter((from) => isWhole(text, from, from + words.length));
      const found = (whole.length ? whole : candidates).filter((from) =>
        isFree(rangeAt(from), own),
      );
      // Splitting or joining paragraphs takes it along with the text behind it.
      const end = stood ? home.length - stood.from : words.length;
      const from = found.find((at) => at + end === text.length) ?? found.at(-1);
      if (from !== undefined) return rangeAt(from);
    }
    return undefined;
  };
  look((followed) => {
    const parts = divided(followed.place, old, texts);
    if (!parts) return undefined;
    followed.tail = parts[1];
    return parts[0];
  });
  look(
    (followed) =>
      byWords(followed, "words") ??
      (returning || !followed.place.sentence ? byWords(followed, "first") : undefined),
  );
  // Reordering identical paragraphs must leave each answer with its own paragraph.
  look(({ place: { id, sentence } }) =>
    sentence && old.has(id) && old.get(id) === texts.get(id) ? { id, ...sentence } : undefined,
  );
  const spotAfter = spotsAfter(before, after, returning);
  look((followed) => {
    const { id, sentence, fits } = followed.place;
    if (!sentence) return undefined;
    // Undo parts it again from what was written in front of it. A place that never had a number has none then either.
    const isOwn = (text: string) =>
      returning
        ? fits.length
          ? isPart(text, fits)
          : !/\p{N}/u.test(text)
        : numbersOf(text).some((n) =>
            fits.some((fit) => fit.behind && fit.numbers.split(" ").includes(n)),
          );
    followed.near = spotAfter({ id, range: sentence }, isOwn, followed.isOpen);
    return followed.near.kept;
  });

  const arrived = all.filter(({ now }) => now);
  // Another copy of the same words takes over, for somebody who pastes a sentence first and deletes it then.
  look(({ place: { id: home, sentence } }) => {
    const stood = sentence && standsAs(home, sentence);
    const quote = (stood && old.get(home)?.slice(stood.from, stood.to)) || "";
    // Some first words that are left of it can stand anywhere, in a title too.
    if (!isFinished(quote)) return undefined;
    for (const [id, text] of texts)
      for (const from of placesOf(text, quote)) {
        const range = { id, from, to: from + quote.length };
        if (isWhole(text, from, range.to) && isFree(range, arrived)) return range;
      }
    return undefined;
  });

  // Undo and Redo bring back only what stood there before. And whoever held the delete key too long writes the sentence
  // in front of it again too. That one is not new either, as soon as it begins like it.
  const lately = history.slice(history.findLastIndex((entry) => entry.restored) + 1);
  const isNew = (quote: string, fits: Fit[]) =>
    returning
      ? isPart(quote, fits) || fits.length >= historyLimit
      : !lately.some(({ before: { blocks } }) =>
          blocks.some(
            (block) =>
              block.kind !== "table" &&
              block.text.includes(quote) &&
              sentenceTexts(block.text).some(
                (text) =>
                  (isFinished(quote)
                    ? text === quote || (/^\p{Ll}/u.test(quote) && text.endsWith(quote))
                    : text.startsWith(quote)) && !isPart(text, fits),
              ),
          ),
        );
  // Whoever writes a sentence anew beside the old one first and deletes that one then has replaced it. It has the same
  // numbers, and what stands around the two of them is the same.
  const writtenBeside = ({ id, fits }: WorkedPlace) => {
    const split = (text = "") =>
      sentencesIn(text).flatMap(({ from, to }) => {
        const quote = text.slice(from, to);
        const rest = (text.slice(0, from) + text.slice(to)).replace(/\s/gu, "");
        const numbers = numbersOf(quote).join(" ");
        return numbers && isPart(quote, fits)
          ? [{ now: { id, from, to }, quote, rest, numbers }]
          : [];
      });
    if (old.get(id) === texts.get(id)) return undefined;
    const known = lately.flatMap((entry) => split(contentAt(entry.before, id)?.text));
    for (const { now, quote, rest, numbers } of split(texts.get(id))) {
      const was = known.find(
        (s) => s.rest === rest && s.numbers === numbers && s.quote !== quote,
      )?.quote;
      if (was !== undefined) return { now, was };
    }
    return undefined;
  };
  const read = (s: TextRange) => texts.get(s.id)?.slice(s.from, s.to) ?? "";
  /** A sentence that was only moved or split off is not new. */
  const isMore = (s: TextRange, others: Map<string, string>) => {
    const letters = bare(read(s)) || read(s);
    return countIn(texts, letters) > countIn(others, letters);
  };
  const gone = all.filter(({ now }) => !now);
  const found = all.filter(({ now }) => now);
  // Several that are gone at one spot share the new text there, because nobody can tell which part of it is whose.
  for (const followed of gone) {
    const { id, sentence, spot, fits } = followed.place;
    const range = sentence ?? spot;
    followed.near = spotAfter({ id, range });
    const { sentences, leave } = followed.near;
    const others = without(id, range);
    const next = sentences.find(
      (s) => isFree(s, found) && isMore(s, others) && isNew(read(s), fits),
    );
    const beside = next ? undefined : writtenBeside(followed.place);
    if (next || (beside && isFree(beside.now, found))) {
      Object.assign(followed, { now: next, isNew: true, ...beside });
      if (beside) delete followed.near;
    } else
      followed.spot = leave(
        sentences.findLast((s) => (!returning && isFinished(read(s))) || isNew(read(s), fits)),
      );
  }
  const settled = all.map(({ now }) => now);
  // Or its words became part of another sentence, where two of them were joined.
  look((followed) => byWords(followed, "stood"));
  // A place holds all that stands where its sentence stood. Beside words that still stand it is another sentence.
  for (const followed of all) {
    const { now, near, place } = followed;
    if (!now || followed.tail || !settled.includes(now)) continue;
    const text = texts.get(now.id) ?? "";
    if (returning && text !== old.get(now.id)) {
      // Undo and Redo go through texts that nobody saved, so it can have lost a part on the way.
      const list = sentencesIn(text);
      const numbers = list.map(({ from, to }) => numbersIn(text.slice(from, to)));
      const known = list.flatMap(({ from }, i) =>
        list.flatMap(({ to }, j) => {
          if (i > j || from >= now.to || to <= now.from) return [];
          const run = numbers.slice(i, j + 1).join(" | ");
          return place.fits.some((fit) => fit.numbers === run) ? [{ id: now.id, from, to }] : [];
        }),
      );
      followed.now = known.toSorted((a, b) => b.to - b.from - (a.to - a.from))[0] ?? now;
    } else if (near && (followed.isOpen || followed.isNew || !near.isSame)) {
      // What was deleted beside it and is written there again is another sentence.
      const isBack = (s: TextRange) => isFinished(read(s)) && !isNew(read(s), place.fits);
      const own = sentencesIn(text).flatMap((s): TextRange[] =>
        s.from < now.to && s.to > now.from
          ? [{ id: now.id, from: Math.max(s.from, now.from), to: Math.min(s.to, now.to) }]
          : [],
      );
      const left = followed.isOpen ? own.filter((s) => !isBack(s)) : own;
      const more = near.sentences.filter((s) => s.id === now.id && !isBack(s));
      const parts = [...(left.length ? left : own), ...more];
      if (near.begun?.id === now.id) parts.push(near.begun);
      const from = Math.min(...parts.map((s) => s.from));
      followed.now = { id: now.id, from, to: Math.max(...parts.map((s) => s.to)) };
    }
  }
}
/** When the paragraphs come back together, the place is one range again. */
function joinedParts(parts: Followed[]): TextRange[] {
  const ranges = new Map<string, TextRange>();
  for (const { now, tail } of parts) {
    if (!now) continue;
    const earlier = ranges.get(now.id);
    ranges.set(
      now.id,
      earlier
        ? { id: now.id, from: Math.min(earlier.from, now.from), to: Math.max(earlier.to, now.to) }
        : now,
    );
    if (tail) ranges.set(tail.id, tail);
  }
  return [...ranges.values()];
}
/** What is known about these numbers, as the latest wording. */
const latest = (fits: Fit[], numbers: string): Fit[] =>
  fits.filter((fit) => fit.numbers === numbers).reduce(withFit, fits);
/** What is known about a cell once somebody typed in it. Another number answers for the ones behind it now, unless one of
 * the numbers that was asked about is still in it. Typing goes digit by digit, so it is compared with what stood there
 * when the numbers behind it last changed. */
function fitsOfCell(fits: Fit[], was: string, { numbers, behind }: Fit): Fit[] {
  const asked =
    fits.findLast((fit) => fit.behind !== behind)?.numbers ??
    (isKnown(fits, { numbers: was, behind }) ? "" : was);
  const isLeft = (some: string) => some.split(" ").some((n) => asked.split(" ").includes(n));
  const isAnswered = fits.some((fit) => fit.behind === behind && isLeft(fit.numbers));
  return !isLeft(numbers) || isAnswered
    ? withFit(fits, { numbers, behind })
    : fits.filter((fit) => fit.numbers !== numbers || fit.behind !== behind);
}
/** What is known about a sentence once somebody typed in it. That answers nothing, whatever it is: one that was asked
 * about still is. Its new wording is remembered all the same, because Undo and Redo find a sentence by it. */
const fitsOfSentence = (fits: Fit[], was: string, { numbers, behind }: Fit): Fit[] =>
  withFit(
    fits.filter((fit) => fit.numbers !== numbers || fit.behind !== behind),
    {
      numbers,
      behind: !isAbout(fits, was) || isKnown(fits, { numbers: was, behind }) ? behind : "",
    },
  );
const textsOf = (report: Report): Map<string, string> =>
  new Map(leaves(report).map(({ id, text }) => [id, text]));
// Unchanged paragraphs cancel in the count and cannot contain a new copy.
const sentenceIndex = (report: Report, other: Map<string, string>) => {
  const byText = new Map<string, TextRange[]>();
  for (const block of report.blocks) {
    if (block.kind !== "paragraph" || block.text === other.get(block.id)) continue;
    for (const sentence of sentencesIn(block.text)) {
      const words = block.text.slice(sentence.from, sentence.to);
      const ranges = byText.get(words) ?? [];
      ranges.push({ id: block.id, ...sentence });
      byText.set(words, ranges);
    }
  }
  return byText;
};
/** Additional occurrences of a whole sentence, excluding moves and identical words that were
 * already there. A copy gets its own place, so an answer about one never answers for the other. */
function copiedSentences(
  before: Report,
  after: Report,
  old: Map<string, string>,
  texts: Map<string, string>,
) {
  const previous = sentenceIndex(before, texts);
  const current = sentenceIndex(after, old);
  return (sources: WorkedPlace[], places: WorkedPlace[]) => {
    const seen = new Set<string>();
    for (const source of sources) {
      if (!source.sentence || !source.fits.length) continue;
      const { from: start, to: end } = source.sentence;
      const home = old.get(source.id) ?? "";
      const words = home.slice(start, end);
      const now = current.get(words);
      if (!now || seen.has(words) || source.continuation || !isWhole(home, start, end)) continue;
      seen.add(words);
      const was = previous.get(words) ?? [];
      let added = now.length - was.length;
      if (added <= 0) continue;
      for (const { id, from, to } of now) {
        if (now.filter((s) => s.id === id).length <= was.filter((s) => s.id === id).length)
          continue;
        const taken = places.some((p) =>
          rangesIn(after, p).some((r) => r.id === id && r.from < to && r.to > from),
        );
        if (taken) continue;
        places.push({ id, sentence: { from, to }, fits: source.fits, since: source.since });
        added--;
        if (!added) break;
      }
    }
    return places;
  };
}
/** Follow the places of all changes with `restsOn` through a step, whoever wrote. `returning` is true for one that
 * takes a step back or makes it again. */
function followPlaces(
  base: DocumentState,
  next: DocumentState,
  returning: boolean,
  decided: ReadonlySet<string> = new Set(),
): void {
  const [before, after] = [base.draft, next.draft];
  const [old, texts] = [textsOf(before), textsOf(after)] as const;
  const follows = (g: ChangeGroup) => g.status === "accepted" && g.restsOn && !decided.has(g.id);
  const digests = new Map<string, string>();
  const behindNow = (group: ChangeGroup) => {
    const known = digests.get(group.id) ?? digest(basisIn(after, group, next.changes));
    digests.set(group.id, known);
    return known;
  };
  const found = new Map<WorkedPlace, Followed[]>();
  for (const group of changeGroups(next).filter(follows)) {
    for (const place of group.places ?? []) {
      if (place.sentence === undefined) continue;
      const unanswered =
        place.open !== undefined &&
        place.open === digest(basisIn(before, group, next.changes)) &&
        rangesIn(before, place).some((range) => !coveredIn(base)(group, place, range));
      const parts: Followed[] = [{ by: group.id, place, isOpen: unanswered }];
      for (const { id, from, to } of place.continuation ?? [])
        parts.push({
          by: group.id,
          place: { id, sentence: { from, to }, fits: place.fits, since: place.since },
          isOpen: unanswered,
        });
      found.set(place, parts);
    }
  }
  followSentences(before, after, [...found.values()].flat(), returning, next.history);

  const follow = (group: ChangeGroup, place: WorkedPlace): WorkedPlace => {
    const isGiven = (id: string) => group.restsOn?.includes(id);
    if (place.sentence === undefined) {
      const [was = "", numbers = ""] = [old, texts].map((report) =>
        numbersOf(report.get(place.id)).join(" "),
      );
      if (!numbers || numbers === was || isGiven(place.id)) return place;
      const fit = { numbers, behind: behindNow(group) };
      return {
        ...place,
        fits: returning ? latest(place.fits, numbers) : fitsOfCell(place.fits, was, fit),
      };
    }
    const range = rangeIn(before, place);
    const quote = range && readRanges(before, rangesIn(before, place));
    const parts = found.get(place) ?? [];
    const { spot, isNew, was } = parts[0] ?? {};
    const ranges = joinedParts(parts);
    const [now, ...continuation] = ranges;
    if (!now && !spot) return place;
    const stands = now && {
      id: now.id,
      sentence: { from: now.from, to: now.to },
      ...(continuation.length && { continuation }),
    };
    const { spot: _spot, continuation: _continuation, ...known } = place;
    const { words, first, open, ...rest } = known;
    const read = now && readRanges(after, ranges);
    if (stands && read === quote) return { ...known, ...stands };
    // Words that come back say nothing new.
    if (stands && read === first) return { ...rest, ...stands };
    if (stands && read === words) return { ...rest, ...(first && { words: first }), ...stands };

    const [earlier = "", numbers = ""] = [quote, read].map((text) =>
      text ? numbersIn(text) : "gone",
    );
    const isTyped = !returning && !(now && isGiven(now.id)) && earlier !== numbers;
    const fits =
      isTyped && (isAbout(place.fits, earlier) || isAbout(place.fits, numbers))
        ? fitsOfSentence(place.fits, earlier, { numbers, behind: behindNow(group) })
        : place.fits;
    const whole = place.continuation ? quote : range && wordsOf(before, next.history, range);
    if (stands && !isNew && (returning || !whole || hasWordsOf(whole, read ?? "")))
      return { ...known, ...stands, fits };
    if (!stands && place.sentence === null)
      return { ...known, id: spot?.id ?? place.id, ...(spot?.range && { spot: spot.range }) };
    // The words of an earlier sentence stay, unless a finished one took its place and somebody deleted that one.
    const isDeleted = whole && numbersOf(whole).length && !countIn(paragraphTexts(after), whole);
    const last = was ?? (words && !isDeleted ? words : whole);
    const own = first ?? (was || last === words ? undefined : words);
    const gone = {
      ...rest,
      ...(last && { words: last }),
      ...(own && { first: own }),
      ...(open && { open }),
      fits,
    };
    if (stands) return { ...gone, ...stands, open: behindNow(group) };
    const { id, range: at }: Spot = spot ?? place;
    return { ...gone, id, sentence: null, ...(at && { spot: at }) };
  };
  const copies = copiedSentences(before, after, old, texts);
  next.changes = next.changes.map((set) => ({
    ...set,
    groups: set.groups.map((g) => {
      if (!g.places || !follows(g)) return g;
      const places = g.places.map((place) => follow(g, place));
      return { ...g, places: copies(g.places, places) };
    }),
  }));
}

function projectComments(
  state: DocumentState,
  report: Report,
  edits: Replacement[] | undefined,
  mappings: CommentMapping[],
) {
  const known = new Set(state.comments.map((c) => c.id));
  const explicit = new Map(mappings.map((m) => [m.id, m]));
  if (
    explicit.size !== mappings.length ||
    mappings.some((m) => !known.has(m.id) || (m.range && !containsRange(report, m.range)))
  ) {
    return invalid("Choose one valid range per comment.");
  }
  const unresolved: string[] = [];
  const comments = state.comments.map((comment) => {
    const chosen = explicit.get(comment.id);
    if (chosen) return { ...comment, range: chosen.range };
    if (!comment.range) return comment;
    const range = mapComment(state.draft, report, comment.range, edits);
    if (!range && !comment.resolved) unresolved.push(comment.id);
    return { ...comment, range };
  });
  return ok({ comments, unresolved });
}

interface Projected extends Projection {
  history: HistoryEntry;
  inverses: Map<string, Replacement[]>;
  structures: Map<string, NonNullable<ChangeGroup["structure"]>>;
  /** Where the undone changes put their earlier words back. */
  returned: Map<string, ChangeTarget[]>;
  /** What each change wrote, with its place in the result. */
  written: Map<string, Replacement[]>;
}
/** The edit that each part of an inverse takes back. */
function takenBack(group: ChangeGroup, inverse: Replacement[]): (Replacement | undefined)[] {
  const edits = group.edits.toSorted(textOrder);
  return inverse.map(({ range, after }) => {
    const i = edits.findIndex((e) => e.range.id === range.id && e.before === after);
    return i < 0 ? undefined : edits.splice(i, 1)[0];
  });
}
/** The one way to put changes into the draft or take them out, for one change or several at once. */
function project(
  state: DocumentState,
  groups: ChangeGroup[],
  mappings: CommentMapping[],
  again = false,
): DocumentResult<Projected> {
  const [first] = groups;
  if (!first) return invalid("Unknown change.");
  const undo = first.status === "accepted";
  const refuse = (message: string) =>
    conflict(undo ? "This text was changed later. Nothing was undone." : message);
  if (groups.some((g) => (undo ? g.status !== "accepted" : g.status !== "pending")))
    return conflict("The decision has already been recorded.");
  // What Redo brings back stood there before, whatever has become of the changes it depends on. `conflicts` names it.
  if (
    !undo &&
    !again &&
    groups.some((group) =>
      group.dependsOn?.some((id) => {
        const required = findGroup(state, id);
        return (
          required &&
          !groups.includes(required) &&
          isApplied(state, required) &&
          !isIntact(state, required)
        );
      }),
    )
  )
    return conflict("The supporting values changed. Compare the updated draft.");
  const placed: { group: ChangeGroup; edit: Placed; of?: Replacement; at: number }[] = [];
  for (const group of groups) {
    if (group.structure) continue;
    const change = changeForGroup(state, group.id);
    const current = change && currentEdits(state, change, group);
    if (!current)
      return refuse("The target changed. Compare the two versions and choose a new target.");
    const sources = undo ? takenBack(group, current) : [];
    for (const [i, edit] of current.entries()) {
      const of = sources[i];
      placed.push({ group, edit, ...(of && { of }), at: undo ? (of ?? edit).range.from : 0 });
    }
  }
  // Neighbouring deletions leave their inverses at one caret, in the order of the original text.
  placed.sort((a, b) => a.at - b.at);
  const edits = placed.map(({ edit: { held: _, ...edit } }) => edit);
  const applied = replace(state.draft, edits);
  if (!applied) return refuse("The proposed text no longer matches the draft.");
  const inverses = new Map<string, Replacement[]>();
  const returned = new Map<string, ChangeTarget[]>();
  const written = new Map<string, Replacement[]>();
  const inText = placed.toSorted((a, b) => textOrder(a.edit, b.edit));
  if (undo) {
    // The text it was written for may be long gone. Its words are back, so the next step starts from them.
    for (const group of groups) {
      const change = changeForGroup(state, group.id);
      if (!change || group.structure) continue;
      const known = followedTargets(state, change, group);
      const places = group.edits.flatMap((edit, i) => {
        const at = inText.findIndex((p) => p.of === edit);
        // The author had typed this part. It was not undone.
        return applied.inverse[at]?.range ?? known?.[i] ?? [];
      });
      if (places.length === group.edits.length) returned.set(group.id, places);
    }
  } else {
    for (const { id, structure, edits: own } of groups) {
      if (!structure) inverses.set(id, []);
      // Every block of a structure holds at most one edit, so it starts at the same place in the result.
      const made = own.map(({ range, ...edit }) => ({
        ...edit,
        range: { ...range, to: range.from + edit.after.length },
      }));
      written.set(id, structure ? made : []);
    }
    // Text the author typed belongs to the author, so undo leaves it alone.
    for (const [i, { group, edit }] of inText.entries()) {
      const inverse = applied.inverse[i];
      if (inverse) written.get(group.id)?.push({ ...edit, range: inverse.range });
      if (inverse && !edit.held) inverses.get(group.id)?.push(inverse);
    }
  }
  let { report } = applied;
  const structures: Projected["structures"] = new Map();
  const structural = groups.filter((g) => g.structure);
  for (const { id, structure, inverse } of undo ? structural.toReversed() : structural) {
    if (!structure || inverse) continue;
    const { before, after } = structure;
    if (!undo && holdsStructure(report, structure)) {
      inverses.set(id, []);
      continue;
    }
    const merged = undo
      ? applyStructure(after, before, report)
      : applyStructure(before, after, report);
    if (!merged) return refuse("The document structure changed. Compare the two versions.");
    // The step back needs the exact place of every block, also beside blocks that the author added.
    structures.set(
      id,
      undo ? { before: merged, after: report } : { before: report, after: merged },
    );
    report = merged;
  }
  // Read in the result, so that changes which go in together count with what they write.
  if (!undo && !groups.every((group) => fitsBasis(report, group, state.changes))) {
    // One that has to go in first is still missing, so this reads the texts as they will be then.
    const before = again
      ? []
      : withNeeded(changeGroups(state), groups).filter(
          (g) => !groups.some(({ id }) => id === g.id) && !isApplied(state, g),
        );
    const all = [...before.map(({ restsOn: _, ...g }) => close(g, "pending")), ...groups];
    if (!before.length || !project(state, all, mappings).ok)
      return conflict("The texts that this change was worked out from changed. Check it first.");
  }
  const history: HistoryEntry = {
    generation: state.generation + 1,
    before: state.draft,
    ...(!structural.length && { edits }),
  };
  // Editor hints are valid only on their own base. An explicit decision always wins.
  const change = changeForGroup(state, first.id);
  const hints =
    change?.manual &&
    !undo &&
    !first.retargetedAt &&
    !state.history.some((h) => h.generation > change.generation)
      ? (change.mappings?.filter(
          (hint) =>
            hint.range &&
            state.comments.some((c) => c.id === hint.id) &&
            !mappings.some((m) => m.id === hint.id),
        ) ?? [])
      : [];
  const mapped = projectComments(state, report, history.edits, [
    ...hints,
    ...returnedComments(state, groups, report, mappings),
    ...mappings,
  ]);
  if (!mapped.ok) return mapped;
  return ok({
    report,
    edits: structural.length ? compareReports(state.draft, report) : edits,
    history,
    inverses,
    structures,
    returned,
    written,
    ...mapped.value,
  });
}

/** Comments whose place these changes had taken away in the step before, and that have had none since. */
function returnedComments(
  state: DocumentState,
  groups: ChangeGroup[],
  report: Report,
  chosen: CommentMapping[],
): CommentMapping[] {
  const lost = new Set(state.comments.filter((c) => !c.range).map((c) => c.id));
  for (const { id } of chosen) lost.delete(id);
  const returned = new Map<string, CommentMapping>();
  for (const entry of groups.flatMap((g) => g.detached ?? [])) {
    if (!("comment" in entry)) continue;
    const range = placeAgain(entry.range, report);
    if (range && lost.has(entry.comment)) returned.set(entry.comment, { id: entry.comment, range });
  }
  return [...returned.values()];
}
function placeAgain({ was, ...range }: ChangeTarget, report: Report): TextRange | null {
  return (was && locate(range, was, contentAt(report, range.id))) ?? null;
}

/** The open comments that lost their place to these changes and have none since. */
export function detachedComments(state: DocumentState, groupIds: readonly string[]): string[] {
  const lost = new Set(
    changeGroups(state)
      .filter((g) => groupIds.includes(g.id))
      .flatMap((g) => g.detached ?? [])
      .flatMap((entry) => ("comment" in entry ? [entry.comment] : [])),
  );
  return state.comments.flatMap((c) => (lost.has(c.id) && !c.range && !c.resolved ? [c.id] : []));
}

/** The changes to decide together. Some of a list may have been undone one by one already. */
function listed(state: DocumentState, groupId: string | string[]): DocumentResult<ChangeGroup[]> {
  const groups = [...new Set([groupId].flat())].map((id) => findGroup(state, id));
  if (!groups.every((g) => g !== undefined)) return invalid("Unknown change.");
  const applied = groups.filter((g) => g.status === "accepted");
  return ok(applied.length ? applied : groups);
}

/** Preview pending changes, or the undo of accepted ones, with exactly the same mapping as commit. `retarget`
 * previews one change that is not in the draft as `accept` with `retarget` applies it. */
export function projectChange(
  state: DocumentState,
  groupId: string | string[],
  mappings: CommentMapping[] = [],
  retarget = false,
): DocumentResult<Projection> {
  const groups = listed(state, groupId);
  if (!groups.ok) return groups;
  const [first] = groups.value;
  const anyway = retarget && first ? usedAnyway(state, first) : undefined;
  if (anyway && !anyway.ok) return anyway;
  const result = anyway
    ? project(anyway.value.open, [anyway.value.group], mappings)
    : project(state, groups.value, mappings);
  if (!result.ok) return result;
  const { report, comments, edits, unresolved } = result.value;
  return ok({ report, comments, edits, unresolved });
}

/** Record a projection as the next draft, together with what its undo needs. */
function commit(
  state: DocumentState,
  next: DocumentState,
  groups: ChangeGroup[],
  { report, comments, history, inverses, structures, returned, written }: Projected,
  isDirect: (group: ChangeGroup) => boolean = () => false,
  again = false,
): void {
  const undo = groups[0]?.status === "accepted";
  next.draft = report;
  next.comments = comments;
  const decided = new Set(groups.map((g) => g.id));
  checkpoint(state, next, history, false, decided);
  returnInverses(next, groups);
  const detached = detachedBy(state, next, decided);
  for (const id of decided)
    updateGroup(next, id, (g) => {
      const own = detached.filter(
        (entry) =>
          g.structure ||
          ("comment" in entry ? [entry] : entry.inverse).some(({ range }) =>
            g.edits.some((e) => e.range.id === range.id),
          ),
      );
      const group = {
        ...close(g, undo ? takenBackTo(next, g) : "accepted"),
        ...(own.length && { detached: own }),
        ...(undo && g.restsOn && { seen: basisIn(state.draft, g, state.changes) }),
      };
      const structure = structures.get(id);
      const targets = returned.get(id);
      const inverse = inverses.get(id);
      return {
        ...group,
        ...(structure && { structure }),
        ...(targets && { targets }),
        ...(inverse && { inverse }),
        ...(!undo && isDirect(g) && { direct: true as const }),
        ...(!undo &&
          g.restsOn && {
            places: placesOfChange(report, g, written.get(id) ?? [], next.generation),
          }),
      };
    });
  followPlaces(state, next, undo || again, decided);
}

/** What a change becomes when it is taken back. A suggestion waits again. An edit that nobody was asked about
 * does not, and an author's suggestion cannot while another one is open. */
function takenBackTo(state: DocumentState, group: ChangeGroup): "undone" | "pending" {
  const manual = changeForGroup(state, group.id)?.manual;
  return group.direct || (manual && editingSuggestion(state)) ? "undone" : "pending";
}
/** The comments and the earlier changes whose place this step took away. */
function detachedBy(
  state: DocumentState,
  next: DocumentState,
  decided: ReadonlySet<string>,
): Detached[] {
  const at = (range: TextRange) => remember(range, state.draft);
  const comments = state.comments.flatMap(({ id, range }) =>
    range && next.comments.some((c) => c.id === id && !c.range)
      ? [{ comment: id, range: at(range) }]
      : [],
  );
  const changes = state.changes.flatMap((change) =>
    change.groups.flatMap((group) => {
      if (group.status !== "accepted" || group.structure || decided.has(group.id)) return [];
      const inverse = currentEdits(state, change, group);
      return inverse?.length && findGroup(next, group.id)?.inverse === null
        ? [{ change: group.id, inverse: inverse.map((e) => ({ ...e, range: at(e.range) })) }]
        : [];
    }),
  );
  return [...comments, ...changes];
}
/** An edit on top of an earlier one is gone, so the earlier one can be undone again. */
function returnInverses(state: DocumentState, turned: ChangeGroup[]): void {
  for (const entry of turned.flatMap((g) => g.detached ?? [])) {
    if (!("change" in entry)) continue;
    const inverse = mapReplacements(entry.inverse, (range) => placeAgain(range, state.draft));
    if (inverse) returnInverse(state, entry.change, inverse);
  }
}
/** The change can be undone again. */
function returnInverse(state: DocumentState, id: string, inverse: Replacement[]): void {
  updateGroup(state, id, (g) =>
    g.status === "accepted" && g.inverse === null ? { ...g, inverse } : g,
  );
}

/** Leave a state without the coordinates that belonged to it. */
function close(group: ChangeGroup, status: ChangeGroup["status"]): ChangeGroup {
  const { targets: _t, inverse: _i, detached: _d, seen: _s, direct, ...rest } = group;
  // Whoever undoes an edit nobody was asked about still wants to know that it was one.
  return { ...rest, status, ...(direct && status === "undone" && { direct }) };
}

/** Write a change for the text as it reads now, for a place that was changed since. One that adds or
 * removes blocks finds its place while nobody changed the blocks it touches. */
function writtenNow(
  state: DocumentState,
  group: ChangeGroup,
): Pick<ChangeGroup, "edits" | "structure"> | null {
  if (!group.structure) {
    const edits = editsNow(state, group);
    return edits && { edits };
  }
  const before = state.draft;
  const after = applyStructure(group.structure.before, group.structure.after, before);
  return after && { edits: compareReports(before, after), structure: { before, after } };
}
function editsNow(state: DocumentState, group: ChangeGroup): Replacement[] | null {
  const change = changeForGroup(state, group.id);
  if (!change) return null;
  const targets = followedTargets(state, change, group);
  const edits: Replacement[] = [];
  for (const [i, edit] of group.edits.entries()) {
    const target = targets?.[i];
    const now = contentAt(state.draft, edit.range.id);
    if (!target || !now) return null;
    const { was, ...range } = target;
    const moved = was ? moveEdit({ ...edit, range }, was, now) : { ...edit, range };
    if (!moved) return null;
    edits.push(moved);
  }
  return edits;
}

const overlap = (a: TextRange, b: TextRange): boolean =>
  a.id === b.id && ((a.from < b.to && a.to > b.from) || (a.from === b.from && a.to === b.to));

/** Tells which groups would replace something that the author wrote, removed or took back since a moment. What another
 * change put into the draft is not the author's while its words stand. */
function authoredSince(state: DocumentState, since: Baseline, change: ChangeSet) {
  const covered = coveredIn(state);
  const protectedRanges = changeGroups(state).flatMap((group) => {
    const recent = new Set(
      group.answers?.filter((a) => a.generation > since.generation).map((a) => a.index),
    );
    return recent.size
      ? standing(state, group, covered).flatMap((p) => (recent.has(p.index) ? p.ranges : []))
      : [];
  });
  const given = state.changes
    .filter((c) => c.origin && c.id !== change.id)
    .flatMap((c, order) => c.groups.map((group) => ({ change: c, group, order })));
  const accepted = given.filter(({ group }) => group.status === "accepted");
  const inPlace = accepted.flatMap(({ group, order }) =>
    group.structure
      ? []
      : standingWords(state, group).flatMap((range) => (range ? [{ ...range, order }] : [])),
  );
  // An edit of this time whose words are gone, although nothing else was written there.
  const returned = given
    .filter(({ change: { generation } }) => generation >= since.generation)
    .flatMap(({ change: c, group, order }): (TextRange & { order: number })[] => {
      if (group.structure || group.status === "pending") return [];
      const applied = group.status === "accepted";
      const words = applied ? standingWords(state, group) : [];
      const inverse = (applied && currentEdits(state, c, group)) || [];
      const made = takenBack(group, inverse);
      const targets = applied ? null : followedTargets(state, c, group);
      return group.edits.flatMap((edit, i) => {
        if (words[i]) return [];
        const now = targets?.[i] ?? inverse[made.indexOf(edit)]?.range;
        const leaf = contentAt(state.draft, edit.range.id);
        // Nobody knows the place in it any more, so all of it counts.
        return now
          ? [{ ...now, order }]
          : leaf
            ? [{ id: leaf.id, from: 0, to: leaf.text.length, order }]
            : [];
      });
    });
  const before = (id: string) => {
    const own = contentAt(since.report, id);
    if (own) return own;
    const added = accepted.find(
      ({ group: { structure } }) =>
        structure && !contentAt(structure.before, id) && contentAt(structure.after, id),
    );
    return added?.group.structure && contentAt(added.group.structure.after, id);
  };
  const touches = (now: Cell, place: TextRange) => {
    const whole = "kind" in now ? place : { id: now.id, from: 0, to: now.text.length };
    if (
      protectedRanges.some((range) => ("kind" in now ? overlap(whole, range) : range.id === now.id))
    )
      return true;
    const mine = changedWords(before(now.id), now).filter(({ removed, ...span }) => {
      const range = { id: now.id, ...span };
      return !inPlace.some((words) =>
        removed
          ? words.id === now.id && words.from >= span.from && words.to <= span.to
          : overlap(words, range),
      );
    });
    if (mine.some((span) => overlap(whole, { id: now.id, ...span }))) return true;
    const newest = Math.max(
      -1,
      ...inPlace.filter((words) => overlap(whole, words)).map(({ order }) => order),
    );
    return returned.some(
      (range) =>
        range.order > newest && ("kind" in now ? overlap(whole, range) : range.id === now.id),
    );
  };
  return (group: ChangeGroup): boolean => {
    const { structure } = group;
    if (structure) {
      const [was, will] = [leaves(structure.before), leaves(structure.after)];
      const returns = will.some(
        ({ id }) => contentAt(since.report, id) && !was.some((leaf) => leaf.id === id),
      );
      return (
        returns ||
        was.some((leaf) => {
          const now = contentAt(state.draft, leaf.id);
          const same = will.some((next) => next.id === leaf.id && next.text === leaf.text);
          return (
            !same && now !== undefined && touches(now, { id: now.id, from: 0, to: now.text.length })
          );
        })
      );
    }
    return !!followedTargets(state, change, group)?.some((target, i) => {
      const now = contentAt(state.draft, target.id);
      const edit = group.edits[i];
      if (!now || !edit || "was" in target) return false;
      const { from, to } = wholeWords(now.text, { ...edit, range: target });
      return touches(now, { id: now.id, from, to });
    });
  };
}

/** Everything in this change that still finds its text, and whose prerequisites are in the draft. */
function applicable(state: DocumentState, change: ChangeSet, since?: Baseline) {
  let chosen: { groups: ChangeGroup[]; projected: Projected } | undefined;
  const authored = since && authoredSince(state, since, change);
  let waiting = change.groups.filter((group) => !authored?.(group));
  for (let found = true; found; ) {
    found = false;
    for (const group of waiting) {
      const groups: ChangeGroup[] = [...(chosen?.groups ?? []), group];
      const ready = group.dependsOn?.every((id) => {
        const required = findGroup(state, id);
        return required && (groups.includes(required) || isApplied(state, required));
      });
      if (ready === false) continue;
      const projected = project(state, groups, []);
      if (!projected.ok) continue;
      chosen = { groups, projected: projected.value };
      waiting = waiting.filter((g) => g !== group);
      found = true;
    }
  }
  return chosen;
}

/** The change, waiting for a decision once more. */
function renewed(
  state: DocumentState,
  change: ChangeSet,
  group: ChangeGroup,
  written: Pick<ChangeGroup, "edits" | "structure">,
): ChangeGroup {
  const { structure: _, ...open } = close(group, "pending");
  return spelledOut(state, change, { ...open, ...written, retargetedAt: state.generation });
}
/** The change as it goes in although its text, or what it was worked out from, changed since. */
function usedAnyway(state: DocumentState, group: ChangeGroup) {
  const change = changeForGroup(state, group.id);
  const written = change && writtenNow(state, group);
  if (!written) return conflict("Nothing is left of the text this change was written for.");
  const anew = renewed(state, change, group, written);
  const report = written.structure?.after ?? replace(state.draft, written.edits)?.report;
  if (anew.restsOn && report) anew.seen = basisIn(report, anew, state.changes);
  const open: DocumentState = { ...state };
  updateGroup(open, anew.id, () => anew);
  return ok({ open, group: anew });
}

function updateGroup(state: DocumentState, id: string, update: (g: ChangeGroup) => ChangeGroup) {
  state.changes = state.changes.map((c) => ({
    ...c,
    groups: c.groups.map((g) => (g.id === id ? update(g) : g)),
  }));
}

function proposalsValid(state: DocumentState, change: ChangeSet): boolean {
  if (
    change.documentId !== state.id ||
    change.generation > state.generation ||
    state.changes.some((c) => c.id === change.id) ||
    baseAt(state.revisions, change.generation)?.id !== change.base
  )
    return false;
  const known = new Set(changeGroups(state).map((g) => g.id));
  const source = reportAt(state, change.generation);
  const texts = [state.draft, ...(source ? [source] : [])].concat(
    [...changeGroups(state), ...change.groups].flatMap((g) => g.structure?.after ?? []),
  );
  const named = (id: string) =>
    texts.some((report) => report.blocks.some((b) => b.id === id) || contentAt(report, id));
  for (const group of change.groups) {
    // Structural insertions may name leaves that do not exist on the input side.
    if (
      source &&
      !group.structure &&
      group.edits.some((edit) => !containsRange(source, edit.range))
    )
      return false;
    if (
      known.has(group.id) ||
      group.status !== "pending" ||
      group.retargetedAt !== undefined ||
      group.targets !== undefined ||
      group.inverse !== undefined ||
      group.detached !== undefined ||
      group.words !== undefined ||
      group.confirmed !== undefined ||
      group.answers !== undefined ||
      group.basis !== undefined ||
      group.seen !== undefined ||
      group.places !== undefined ||
      group.direct !== undefined
    )
      return false;
    if (source && group.restsOn?.some((id) => !named(id))) return false;
    known.add(group.id);
  }
  const waiting = new Map(change.groups.map((group) => [group.id, group.dependsOn ?? []]));
  for (const group of change.groups) {
    if (
      group.affects?.some((id) => !known.has(id) || id === group.id) ||
      group.dependsOn?.some((id) => !known.has(id))
    )
      return false;
  }
  // Resolve prerequisites in topological order, rejecting circular dependencies.
  while (waiting.size) {
    const ready = [...waiting].find(([, ids]) => ids.every((id) => !waiting.has(id)));
    if (!ready) return false;
    waiting.delete(ready[0]);
  }
  return true;
}

function saveLocations(state: DocumentState): NonNullable<Revision["locations"]> {
  const { comments } = state;
  const accepted: ChangeGroup[] = [];
  const pending: ChangeGroup[] = [];
  const closed: ChangeGroup[] = [];
  for (const change of state.changes)
    for (const group of change.groups) {
      // Retargeting can later replace the definition under this ID.
      if (group.status === "accepted")
        accepted.push(
          group.structure ? group : { ...group, inverse: currentEdits(state, change, group) },
        );
      else (group.status === "pending" ? pending : closed).push(tracked(state, change, group));
    }
  return { comments, accepted, pending, ...(closed.length && { closed }) };
}

const savedChanges = (saved: Revision["locations"]) =>
  new Map(
    [...(saved?.accepted ?? []), ...(saved?.pending ?? []), ...(saved?.closed ?? [])].map((g) => [
      g.id,
      g,
    ]),
  );

/** The places of a change that is younger than the revision. Where its words stand there too, it finds
 * them. Elsewhere it keeps the text it was written for. */
function targetsIn(report: Report, state: DocumentState, change: ChangeSet, group: ChangeGroup) {
  const targets = followedTargets(state, change, group)?.map((target) =>
    settle(target.was ? target : remember(target, state.draft), report),
  );
  return targets ?? null;
}

const commentsIn = (revisions: Revision[]) =>
  new Set(revisions.flatMap((r) => r.locations?.comments.map((c) => c.id) ?? []));

type SavedComment = NonNullable<Revision["locations"]>["comments"][number];
const asRecorded = ({ text, ...comment }: SavedComment): Comment | undefined =>
  text === undefined ? undefined : { ...comment, text };

/** Comments and decisions as they stood in a revision. */
function restoreLocations(
  state: DocumentState,
  { locations: saved, groupIds, report, generation }: Revision,
): Pick<DocumentState, "comments" | "changes"> {
  const recorded = new Map(saved?.comments.map((c) => [c.id, c]));
  const older = commentsIn(state.revisions.filter((r) => r.generation < generation));
  const known = savedChanges(saved);
  // Only one author suggestion can be open. The saved one wins over a later one.
  const suggested = state.changes.some(
    (c) => c.manual && c.groups.some((g) => saved?.pending.some((p) => p.id === g.id)),
  );
  const taken = new Map(
    changeGroups(state)
      .flatMap((g) => g.detached ?? [])
      .flatMap((entry) => ("comment" in entry ? [[entry.comment, entry.range] as const] : [])),
  );
  function restore(change: ChangeSet, group: ChangeGroup): ChangeGroup {
    const earlier = known.get(group.id);
    if (earlier && "status" in earlier) return earlier;
    // With only its targets recorded, a change is taken from its present definition if that is the same.
    if (earlier) {
      const authored = group.retargetedAt ?? change.generation;
      const open = close(group, "pending");
      if (group.structure) return open;
      return { ...open, targets: earlier.generation === authored ? earlier.targets : null };
    }
    // A revision without `locations` knows the decision and not its coordinates.
    if (!saved && groupIds.includes(group.id))
      return {
        ...close({ ...group, places: [] }, "accepted"),
        ...(!group.structure && { inverse: null }),
      };
    if (group.status === "accepted") return close(group, "undone");
    const found = group.structure
      ? group
      : { ...group, targets: targetsIn(report, state, change, group) };
    return group.status === "pending" && change.manual && suggested
      ? { ...found, status: "undone" }
      : found;
  }
  const comments = state.comments.flatMap((comment): Comment[] => {
    const { id, range } = comment;
    const then = recorded.get(id);
    if (then) return [asRecorded(then) ?? { ...comment, range: then.range }];
    // One that an earlier revision has was deleted before this one was saved.
    if (saved && older.has(id)) return [];
    // One that is younger than the revision finds its words there, if they stand there unchanged. So does
    // one whose place a change had taken away.
    const place = range ? remember(range, state.draft) : taken.get(id);
    return [{ ...comment, range: (saved && place && placeAgain(place, report)) || null }];
  });
  // One that was deleted since comes back.
  const present = new Set(comments.map((c) => c.id));
  const returned = [...recorded.values()].flatMap((c) =>
    present.has(c.id) ? [] : (asRecorded(c) ?? []),
  );
  return {
    comments: [...comments, ...returned],
    changes: state.changes.map((change) => ({
      ...change,
      groups: change.groups.map((group) => restore(change, group)),
    })),
  };
}

/** What a restore has to bring back. Of what is known about a place, that is only the answer for its present numbers. */
function decisions(state: DocumentState) {
  const { accepted, ...saved } = saveLocations(state);
  const covered = coveredIn(state);
  const answers = (group: ChangeGroup) =>
    workedOut(state, group, covered).map(({ reading, settled }) => [reading, settled]);
  return { ...saved, accepted: accepted.map((g) => ({ ...g, places: answers(g) })) };
}

/** Whether restoring a revision now would lose something. Nothing is lost while a saved revision
 * brings back exactly this text, these comment places and these decisions. That must also hold after
 * another revision was restored in between, because a change or comment that a revision does not know keeps
 * the decision or place it has at that moment. */
export function needsRecovery(state: DocumentState): boolean {
  // Straight after a restore everything here comes from saved revisions.
  const last = state.history.at(-1);
  if (last?.restored && last.generation === state.generation) return false;
  const now = decisions(state);
  return !state.revisions.some((revision) => {
    if (!jsonEqual(revision.report, state.draft)) return false;
    const returns = (from: DocumentState) => {
      const returned = { ...from, ...restoreLocations(from, revision), draft: revision.report };
      return jsonEqual(decisions(returned), now);
    };
    if (!returns(state)) return false;
    const known = savedChanges(revision.locations);
    const comments = commentsIn([revision]);
    // A comment that only a younger revision has comes back with that one, and stays.
    const later = commentsIn(state.revisions.filter((r) => r.generation > revision.generation));
    return (
      (changeGroups(state).every((g) => known.has(g.id)) &&
        state.comments.every((c) => comments.has(c.id)) &&
        [...later].every((id) => comments.has(id))) ||
      state.revisions.every((other) =>
        returns({ ...state, ...restoreLocations(state, other), draft: other.report }),
      )
    );
  });
}

function snapshot(
  state: DocumentState,
  id: string,
  reason: RevisionReason,
  at: number | undefined,
): Revision {
  const parents = [state.head];
  if (state.restoredFrom && state.restoredFrom !== state.head) parents.push(state.restoredFrom);
  const source = draftSource(state);
  // What only the result of a task holds was never saved.
  const saved = source && isResult(source) ? resolveVersion(state, state.head)?.saved : source;
  const previous = saved?.groupIds ?? [];
  const locations = structuredClone(saveLocations(state));
  const origin =
    reason.kind === "result"
      ? reason.origin
      : state.changes.findLast(
          (change) =>
            change.origin &&
            change.groups.some(
              (g) => g.status === "accepted" && !previous.includes(g.id) && intact(state, g),
            ),
        )?.origin;
  return {
    id,
    author: state.author,
    generation: state.generation + 1,
    parents,
    report: structuredClone(state.draft),
    origins: origin ? [origin] : [],
    groupIds: locations.accepted.map((g) => g.id),
    conflicts: conflicts(state),
    ...(at !== undefined && { at }),
    reason,
    locations,
  };
}

/** The revision that holds the report as this turn of a task left it, once `save` with `result` is done. It is an earlier
 * one where nothing had changed since: the latest with the same text and the same places to look at. Read it from the
 * state that the operation returned. */
export function resultRevision(state: DocumentState, origin: Origin): Revision | undefined {
  const own = state.revisions.find(
    ({ reason }) => reason?.kind === "result" && jsonEqual(reason.origin, origin),
  );
  if (own) return own;
  const stale = conflicts(state);
  return state.revisions.findLast(
    (r) => jsonEqual(r.report, state.draft) && jsonEqual(r.conflicts, stale),
  );
}
/** The link that the conversation of a task keeps to its result. */
export function resultOutput(state: DocumentState, origin: Origin): DocumentOutput | undefined {
  const revision = resultRevision(state, origin);
  return (
    revision && {
      type: "document.output",
      kind: "result",
      documentId: state.id,
      revisionId: revision.id,
      title: state.title,
      turnId: origin.turnId,
    }
  );
}

/** The IDs for the one change that a tool call makes in a document. They follow from the call, so whoever asks later
 * finds the change again, and the same call cannot make it twice. */
export function callIds(
  sessionKey: string,
  callId: string,
): { changeId: string; operationId: string } {
  const id = JSON.stringify([sessionKey, callId]);
  return { changeId: id, operationId: id };
}
/** Send a change that may have been sent before, such as the one of a repeated tool call. When the document has it
 * already, this succeeds with the present state and changes nothing, also if the draft or the edits read otherwise by
 * now. `changeOutput` then gives the same result as it did the first time. */
export async function applyOnce(
  store: DocumentStore,
  operation: DocumentOperation,
): Promise<DocumentResult<DocumentState>> {
  const result = await store.apply(operation);
  const { command, documentId } = operation;
  if (result.ok || !("change" in command)) return result;
  // Only a refusal of the repetition itself is looked into. A lost permission stays one.
  if (result.error.kind !== "invalid" && result.error.kind !== "conflict") return result;
  const now = await store.load(documentId);
  const { id, origin } = command.change;
  const known = now.ok ? now.value.changes.find((change) => change.id === id) : undefined;
  return known && jsonEqual(known.origin, origin) ? now : result;
}

/** The link a conversation keeps to a change made on the author's behalf. A later state gives it too, for a tool whose
 * answer was lost: what went into the draft at once stays `applied` after an undo. Later decisions change the document
 * and not a record that is stored already. */
export function changeOutput(state: DocumentState, changeId: string): DocumentOutput | undefined {
  const change = state.changes.find((c) => c.id === changeId);
  if (!change) return undefined;
  const link = {
    type: "document.output",
    documentId: state.id,
    revisionId: change.base,
    revisionNumber: revisionNumber(state, change.base),
    title: state.title,
    changeId,
    ...(change.origin && { turnId: change.origin.turnId }),
  } as const;
  const named = (applied: boolean) =>
    change.groups
      .filter((g) => (g.status === "accepted" || g.direct === true) === applied)
      .map(({ id, title }) => ({ id, title }));
  const applied = named(true);
  return applied.length
    ? { ...link, kind: "edited", applied, suggested: named(false) }
    : { ...link, kind: "proposed" };
}

/** Combine contiguous typing without crossing a command, change decision or saved revision. */
function checkpoint(
  base: DocumentState,
  state: DocumentState,
  entry: HistoryEntry,
  typing: boolean,
  deciding: ReadonlySet<string> = new Set(),
): void {
  const undoing = changeGroups(base).some((g) => deciding.has(g.id) && g.status === "accepted");
  // Map before compacting. Undo stays refused once its text was changed, even
  // if the author types the exact wording again. A change that is not in the draft returns.
  state.changes = state.changes.map((change) => ({
    ...change,
    groups: change.groups.map((group) => {
      if (entry.restored || deciding.has(group.id) || group.structure) return group;
      const follow = (range: TextRange) =>
        mapEdits(entry.before, state.draft, range, entry.edits, true);
      if (group.status === "accepted") {
        const edits = currentEdits(base, change, group);
        const keep = (range: TextRange, i: number) => {
          const live = follow(range);
          const edit = edits?.[i];
          return live && edit && (undoing || sameNeighbours(entry.before, state.draft, edit, live))
            ? live
            : null;
        };
        return { ...group, inverse: edits && mapReplacements(edits, keep) };
      }
      // Changes of one set were written together, so one may stand beside the other.
      const together = change.groups.some((g) => deciding.has(g.id));
      const targets = followedTargets(base, change, group)?.map((target) => {
        const live = target.was ? null : follow(target);
        const leaf = contentAt(entry.before, target.id);
        const same =
          live && (together || sameQuote(leaf, contentAt(state.draft, live.id), target, live));
        if (same) return live;
        return settle(target.was ? target : remember(target, entry.before), state.draft);
      });
      return { ...group, targets: targets ?? null };
    }),
  }));
  const history = state.history.slice();
  const prior = history.at(-1);
  const change = typing ? typingRange(entry.before, state.draft) : undefined;
  if (change) {
    const { range, removed } = change;
    entry.typing = range;
    let prefix = change.prefix;
    const previous = prior?.typing;
    if (
      prior &&
      previous &&
      prior.generation + 1 === entry.generation &&
      previous.id === range.id &&
      ((range.from < range.to && previous.from < previous.to && previous.to === range.from) ||
        (range.from === range.to &&
          previous.from === previous.to &&
          (previous.from === range.from || previous.from === range.from + removed)))
    ) {
      entry.first = prior.first ?? prior.generation;
      entry.before = prior.before;
      if (range.from !== range.to) range.from = previous.from;
      prefix = Math.min(prefix, prior.prefix ?? previous.from);
      history.pop();
    }
    if (prefix < range.from) entry.prefix = prefix;
  }
  history.push(entry);
  if (history.length > historyLimit) {
    const dropped = history.shift();
    if (dropped) state.historyFloor = dropped.generation;
  }
  state.history = history;
}

/** Pure transition. Authorize, deduplicate by operation ID and persist the outcome in one host transaction. */
export function applyDocument(
  state: DocumentState,
  operation: DocumentOperation,
): DocumentResult<DocumentState> {
  const parsed = DocumentOperationSchema.safeParse(operation);
  if (!parsed.success || operation.documentId !== state.id)
    return invalid("Invalid document operation.");
  if (operation.generation !== state.generation || operation.head !== state.head)
    return conflict("A newer draft or revision exists. Compare before saving.");
  const next: DocumentState = { ...state, generation: state.generation + 1 };
  const op = parsed.data.command;
  switch (op.kind) {
    case "save": {
      if (op.result && resultRevision(state, op.result)) break;
      if (state.revisions.some((r) => r.id === op.revisionId))
        return conflict("The revision already exists.");
      next.revisions = [
        ...state.revisions,
        snapshot(
          state,
          op.revisionId,
          op.result ? { kind: "result", origin: op.result } : { kind: "saved" },
          op.at,
        ),
      ];
      if (op.result) break;
      next.head = op.revisionId;
      delete next.restoredFrom;
      break;
    }
    case "approve": {
      const revision = resolveVersion(state, op.revisionId)?.saved;
      if (!revision) return invalid("Unknown revision.");
      if (isResult(revision))
        return invalid("Restore the result and save it as a revision before approval.");
      if (revision.conflicts.length)
        return conflict("Resolve the inconsistent claims in a new revision before approval.");
      if (state.approved.some((c) => c.id === op.copyId))
        return conflict("The approved copy already exists.");
      next.approved = [
        ...state.approved,
        {
          id: op.copyId,
          revisionId: revision.id,
          report: structuredClone(revision.report),
          rendition: { format: "html", version: 1, title: state.title },
          ...(op.at !== undefined && { at: op.at }),
        },
      ];
      break;
    }
    case "edit":
    case "restore": {
      if (op.kind === "restore") {
        const revision = resolveVersion(state, op.revisionId)?.saved;
        if (!revision) return invalid("Unknown revision.");
        if (needsRecovery(state)) {
          if (!op.replaceDraft || !op.recoveryRevisionId)
            return conflict("Save the current draft or choose a recovery revision first.");
          if (state.revisions.some((r) => r.id === op.recoveryRevisionId))
            return conflict("The revision already exists.");
          next.revisions = [
            ...state.revisions,
            snapshot(state, op.recoveryRevisionId, { kind: "kept", before: revision.id }, op.at),
          ];
          next.head = op.recoveryRevisionId;
        }
        next.draft = structuredClone(revision.report);
        next.restoredFrom = revision.id;
        const { comments, changes } = restoreLocations(state, structuredClone(revision));
        next.comments = comments;
        next.changes = changes;
      } else {
        next.draft = op.report;
        const mapped = projectComments(state, next.draft, undefined, op.mappings ?? []);
        if (!mapped.ok) return mapped;
        next.comments = mapped.value.comments;
      }
      checkpoint(
        state,
        next,
        {
          generation: next.generation,
          before: state.draft,
          ...(op.kind === "restore" && { restored: true as const }),
        },
        op.kind === "edit",
      );
      if (op.kind === "edit") followPlaces(state, next, op.returns !== undefined);
      for (const { groupId, inverse } of (op.kind === "edit" && op.returns) || [])
        if (replace(next.draft, inverse)) returnInverse(next, groupId, inverse);
      break;
    }
    case "comment":
      if (
        state.comments.some((c) => c.id === op.comment.id) ||
        (op.comment.range && !containsRange(state.draft, op.comment.range))
      )
        return invalid("Invalid comment or location.");
      next.comments = [...state.comments, op.comment];
      break;
    case "reattach":
      if (
        !state.comments.some((c) => c.id === op.commentId) ||
        (op.range && !containsRange(state.draft, op.range))
      )
        return invalid("Invalid comment or location.");
      next.comments = state.comments.map((c) =>
        c.id === op.commentId ? { ...c, range: op.range } : c,
      );
      // A stale editor hint must never undo a later manual reattachment.
      next.changes = state.changes.map((c) =>
        c.mappings ? { ...c, mappings: c.mappings.filter((m) => m.id !== op.commentId) } : c,
      );
      break;
    case "edit-comment":
    case "resolve-comment":
    case "delete-comment":
      if (!state.comments.some((c) => c.id === op.commentId)) return invalid("Unknown comment.");
      next.comments = state.comments.flatMap(({ resolved, ...comment }) => {
        const same = { ...comment, ...(resolved && { resolved }) };
        if (comment.id !== op.commentId) return [same];
        if (op.kind === "delete-comment") return [];
        if (op.kind === "edit-comment") return [{ ...same, text: op.text }];
        return [{ ...comment, ...(op.resolved && { resolved: true as const }) }];
      });
      break;
    case "suggest": {
      const active = editingSuggestion(state);
      if (active) {
        // Saving a revision in between changes no text, so only a target that is gone ends the suggestion.
        if (active.id !== op.id || !project(state, active.groups, []).ok)
          return conflict("Compare the current suggestion with the draft before editing.");
        next.changes = state.changes.filter((c) => c !== active);
      } else if (state.changes.some((c) => c.id === op.id))
        return conflict("The suggestion has already been decided.");
      if (jsonEqual(state.draft, op.report)) break;
      const mapped = projectComments(state, op.report, undefined, op.mappings ?? []);
      if (!mapped.ok) return mapped;
      const change = proposeEdit(state, op.id, op.title, op.report);
      if (!proposalsValid(next, change)) return invalid("Invalid suggestion.");
      next.changes = [
        ...next.changes,
        {
          ...withBasis(state, change),
          manual: true,
          ...(op.mappings ? { mappings: op.mappings } : {}),
        },
      ];
      break;
    }
    case "propose":
    case "apply": {
      if (op.change.manual || op.change.mappings || !proposalsValid(state, op.change))
        return invalid("Invalid proposal, base or dependencies.");
      if (op.kind === "apply" && op.since && op.since.generation > state.generation)
        return invalid("The work cannot begin after this draft.");
      const change = withBasis(state, op.change);
      const proposed: DocumentState = { ...state, changes: [...state.changes, change] };
      next.changes = proposed.changes;
      const now =
        op.kind === "apply" && !state.suggestOnly
          ? applicable(proposed, change, op.since)
          : undefined;
      if (now) commit(proposed, next, now.groups, now.projected, () => true);
      break;
    }
    case "reopen":
    case "confirm": {
      if (!op.groupIds.every((id) => findGroup(state, id))) return invalid("Unknown change.");
      const wanted = op.readings && new Set(op.readings);
      const covered = coveredIn(state);
      const undo = op.kind === "reopen";
      for (const id of new Set(op.groupIds)) {
        const group = findGroup(state, id);
        if (!group) continue;
        const current = standing(state, group, covered);
        const read = current.filter(
          ({ reading, settled }) =>
            (!op.readings || op.readings.includes(reading)) &&
            (undo ? settled && group.answers?.some((a) => a.reading === reading) : !settled),
        );
        if (!read.length) continue;
        const keys = new Set(read.map((r) => r.reading));
        for (const key of keys) wanted?.delete(key);
        updateGroup(next, id, ({ answers = [], confirmed = [], places, ...g }) => {
          // A task can update an input after the author confirmed a total. That reopens the question,
          // but never gives that task permission to replace the confirmed total.
          const active = answers.filter(
            (a) => !read.some((r) => r.index === a.index && (undo || !op.by)),
          );
          if (op.kind === "confirm" && !op.by)
            for (const { index, reading } of read)
              active.push({ index, reading, generation: next.generation });
          const decided = active.length ? { ...g, answers: active } : g;
          if (g.restsOn && places)
            return {
              ...decided,
              places: places.map((place, i) => {
                const fit = read.find((r) => r.index === i)?.fit;
                if (!fit) return place;
                const { open: _, ...settled } = place;
                if (!undo) return { ...settled, fits: withFit(place.fits, fit) };
                const prior = place.fits.filter((f) => !jsonEqual(f, fit));
                return { ...settled, fits: withFit(prior, { ...fit, behind: "" }) };
              }),
            };
          const others = confirmed
            .map((entry) => entry.filter((key) => !keys.has(key)))
            .filter((entry) => entry.length);
          return {
            ...decided,
            confirmed: undo ? others : [...others, [...keys]].slice(-historyLimit),
          };
        });
      }
      if (wanted?.size) return conflict("These places read otherwise by now. Look at them again.");
      break;
    }
    case "configure":
      if (op.suggestOnly) next.suggestOnly = true;
      else delete next.suggestOnly;
      break;
    case "reject":
    case "retarget": {
      const change = changeForGroup(state, op.groupId);
      const group = findGroup(state, op.groupId);
      if (
        !change ||
        !group ||
        (group.status !== "pending" &&
          !(op.kind === "retarget" && (group.status === "rejected" || group.status === "undone")))
      )
        return conflict("The change is no longer pending.");
      if (op.kind === "reject")
        updateGroup(next, group.id, (g) => tracked(state, change, { ...g, status: "rejected" }));
      else {
        if (group.status !== "pending" && editingSuggestion(state) && change.manual)
          return conflict("Decide the current suggestion before reopening another.");
        const written = op.edits ? { edits: op.edits } : writtenNow(state, group);
        if (!written) return conflict("Nothing is left of the text this change was written for.");
        const { edits } = written;
        const source = op.edits && change.origin;
        if (
          source &&
          (group.structure ||
            group.edits.length !== edits.length ||
            group.edits.some(
              (e, i) => e.after !== edits[i]?.after || !jsonEqual(e.marks, edits[i]?.marks),
            ))
        )
          return invalid(
            "Retargeting must keep the original replacement. Write a separate suggestion to change the wording.",
          );
        if (!("structure" in written) && !replace(state.draft, edits))
          return conflict("Choose a target in the current draft.");
        updateGroup(next, group.id, (g) => renewed(state, change, g, written));
      }
      break;
    }
    case "accept": {
      const found = findGroup(state, op.groupId);
      if (found?.status !== "pending") return conflict("The decision changed.");
      let open = state;
      let group = found;
      if (op.retarget) {
        const anyway = usedAnyway(state, found);
        if (!anyway.ok) return anyway;
        ({ open, group } = anyway.value);
        next.changes = open.changes;
      }
      if (
        group.dependsOn?.some((id) => {
          const required = findGroup(open, id);
          return !required || !isApplied(open, required);
        })
      )
        return conflict("Apply the prerequisite changes first.");
      const result = project(open, [group], op.mappings ?? []);
      if (!result.ok) return result;
      if (result.value.unresolved.length)
        return conflict("Choose where to keep each affected comment.");
      commit(open, next, [group], result.value);
      break;
    }
    case "undo": {
      const groups = listed(state, op.groupId);
      if (!groups.ok) return groups;
      if (groups.value.every((g) => g.status === "rejected")) {
        for (const { id } of groups.value) {
          if (changeForGroup(next, id)?.manual && editingSuggestion(next))
            return conflict("Decide the current suggestion before reopening another.");
          updateGroup(next, id, (g) => ({ ...g, status: "pending" }));
        }
        break;
      }
      if (groups.value[0]?.status !== "accepted") return conflict("The decision changed.");
      const result = project(state, groups.value, op.mappings ?? []);
      if (!result.ok) return result;
      if (result.value.unresolved.length)
        return conflict("Choose where to keep each affected comment.");
      commit(state, next, groups.value, result.value);
      break;
    }
    case "redo": {
      const ids = new Set([op.groupId].flat());
      const open: DocumentState = { ...state };
      for (const id of ids) {
        const change = changeForGroup(state, id);
        const group = findGroup(state, id);
        if (!change || (group?.status !== "undone" && group?.status !== "pending"))
          return conflict("The decision changed.");
        // It waits again for the words that Undo left there. What the author wrote over them is not replaced.
        updateGroup(open, id, (g) => ({ ...tracked(state, change, g), status: "pending" }));
      }
      const groups = changeGroups(open).filter((g) => ids.has(g.id));
      const result = project(open, groups, op.mappings ?? [], true);
      if (!result.ok) return result;
      next.changes = open.changes;
      commit(open, next, groups, result.value, ({ id }) => !!findGroup(state, id)?.direct, true);
      break;
    }
  }
  return ok(next);
}
