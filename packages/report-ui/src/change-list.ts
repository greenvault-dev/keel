import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import {
  applyDocument,
  type ChangeGroup,
  type ChangeSet,
  changeGroups,
  contentAt,
  type DocumentState,
  detachedComments,
  editingSuggestion,
  findGroup,
  isApplied,
  isIntact,
  isOpen,
  isPresent,
  leaves,
  operationFor,
  type Projection,
  presentationOf,
  projectChange,
  type Replacement,
  type Report,
  slideFieldId,
  standingWords,
  type TextBlock,
  type TextRange,
  wholeWords,
} from "@keel-kit/documents";
import { word } from "./copy.ts";
import { excerpt } from "./projection.ts";

/** One place that a change touches, in whole words. */
export interface ReportEdit {
  /** Where it is, in words: "Gold · Units" for a cell, "Paragraph 2" for a paragraph. */
  readonly place: Label;
  readonly before: string;
  readonly after: string;
  /** The words, or the point between two words, in the present draft. Null when their place is gone. */
  readonly range: TextRange | null;
  /** The text becomes a paragraph or heading of its own, or a row of a new table. It stands behind the text at
   * `range`, or ahead of it with `first`. Parts with the same ID stand in one row. */
  readonly block?: {
    readonly id: string;
    readonly kind: TextBlock["kind"];
    readonly first?: true;
  };
  /** The text reads like this already, so nothing happens here. Without it, the same `before` and `after` mean
   * that only the formatting changes. */
  readonly already?: true;
}
/** A suggestion or an applied change, with what a person needs to decide about it. */
export interface ReportChange {
  readonly id: string;
  /** The change set it came with. */
  readonly setId: string;
  readonly title: Label;
  /** `open` waits for a decision. The author `accepted` it, or typed the same. An assistant `edited` the text
   * with it, and nobody was asked. */
  readonly status: "open" | "accepted" | "edited" | "rejected" | "undone";
  /** Whether the words of an accepted change or an edit still stand in the text. */
  readonly present: boolean;
  /** In reading order. */
  readonly edits: readonly ReportEdit[];
  /** The text changed under an open suggestion, or the figures it was worked out from did. `accept` writes it for
   * the words that stand there now, and `edits` already show that. */
  readonly outdated: boolean;
  /** Why the next step is not possible: to accept, to undo, to make again or to reopen it. */
  readonly blocked: Label | undefined;
  /** The changes that `blocked` names, to open one of them. */
  readonly needs: readonly string[];
  /** The comments that lose their place when this step is taken. */
  readonly comments: readonly string[];
  /** The open comments that lost their place to this change and have none since. */
  readonly detached: readonly string[];
  /** The author wrote it in suggesting mode. */
  readonly own: boolean;
  readonly origin: ChangeSet["origin"];
  /** The revision it was written for. */
  readonly base: string;
}

// Project through the same command that would run. Comparing an old saved revision instead
// would attribute unrelated typing and other changes to this edit.
export function otherSide(state: DocumentState, change: ReportChange): Report | undefined {
  const groupId = change.id;
  if (change.status === "open") {
    const preview = projectChange(state, groupId, [], change.outdated);
    return preview.ok ? preview.value.report : undefined;
  }
  if (change.status === "rejected" || change.blocked) return undefined;
  const outcome = applyDocument(
    state,
    operationFor(state, "compare", { kind: change.status === "undone" ? "redo" : "undo", groupId }),
  );
  return outcome.ok ? outcome.value.draft : undefined;
}

/** Name a place the way its reader would: by the row and column headings of a table, or by counting. */
export function placeLabel(report: Report, id: string): Label | undefined {
  const slides = presentationOf(report)?.slides;
  if (slides)
    for (const [i, slide] of slides.entries()) {
      const n = i + 1;
      if (id === slideFieldId(slide.id, "title")) return word("slideTitle", { n });
      if (id === slideFieldId(slide.id, "body")) return word("slideBody", { n });
      if (id === slideFieldId(slide.id, "notes")) return word("slideNotes", { n });
    }
  const count = { paragraph: 0, heading: 0, table: 0 };
  for (const block of report.blocks) {
    const n = ++count[block.kind];
    if (block.kind !== "table") {
      if (block.id === id) return word(block.kind, { n });
      continue;
    }
    for (const [i, { cells }] of block.rows.entries()) {
      const column = cells.findIndex((cell) => cell.id === id);
      if (column < 0) continue;
      const row = i && column ? cells[0]?.text.trim() : "";
      const heading = cells.length > 2 ? block.rows[0]?.cells[column]?.text.trim() : "";
      return row
        ? { data: heading ? row + " · " + heading : row }
        : word("cell", { n, row: i + 1, column: column + 1 });
    }
  }
  return undefined;
}

/** Whether a word can end or begin here. */
const edge = (text: string, i: number) =>
  i <= 0 || i >= text.length || /\s/u.test(text.charAt(i)) || /\s/u.test(text.charAt(i - 1));
/** Leave out the words that both texts begin and end with. */
export function changedWords(
  before: string,
  after: string,
): { from: number; to: number; before: string; after: string } {
  const most = Math.min(before.length, after.length);
  let from = 0;
  while (from < most && before[from] === after[from]) from++;
  while (!edge(before, from) || !edge(after, from)) from--;
  let tail = 0;
  while (tail < most - from && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  while (!edge(before, before.length - tail) || !edge(after, after.length - tail)) tail--;
  const to = before.length - tail;
  return {
    from,
    to,
    before: before.slice(from, to),
    after: after.slice(from, after.length - tail),
  };
}

/** Pairs what both lists have in the same order. The rest stands alone, where it was or is. */
export function aligned<T>(
  before: readonly T[],
  after: readonly T[],
  key: (item: T) => string,
): { was?: T; now?: T }[] {
  const at = new Map(before.map((item, i) => [key(item), i]));
  const places = after.map((item) => at.get(key(item)));
  // The longest run of items that kept their order, found from the best run ending at each of them.
  const runs: { length: number; previous: number }[] = [];
  let end = -1;
  for (const [i, place] of places.entries()) {
    const run = { length: 0, previous: -1 };
    if (place !== undefined) {
      for (const [j, { length }] of runs.entries())
        if (length > run.length && (places[j] ?? place) < place)
          Object.assign(run, { length, previous: j });
      run.length++;
    }
    runs.push(run);
    if (run.length > (runs[end]?.length ?? 0)) end = i;
  }
  const kept = new Set<number>();
  for (let i = end; i >= 0; i = runs[i]?.previous ?? -1) kept.add(i);
  const pairs: { was?: T; now?: T }[] = [];
  let next = 0;
  let added: { now: T }[] = [];
  // What is gone stands ahead of what came in its place.
  const flush = (to?: number) => {
    pairs.push(...before.slice(next, to).map((gone) => ({ was: gone })), ...added);
    added = [];
  };
  for (const [i, now] of after.entries()) {
    const place = places[i];
    const was = place === undefined || !kept.has(i) ? undefined : before[place];
    if (place === undefined || !was) {
      added.push({ now });
      continue;
    }
    flush(place);
    pairs.push({ was, now });
    next = place + 1;
  }
  flush();
  return pairs;
}

/** The words of a text, each with a name that tells it from the same word before it. */
function numbered(text: string) {
  const seen = new Map<string, number>();
  return (text.match(/\S+\s*|^\s+/gu) ?? []).map((chunk) => {
    const n = (seen.get(chunk) ?? 0) + 1;
    seen.set(chunk, n);
    return { chunk, key: chunk + n };
  });
}
/** Every place where the words of two versions of a text differ. A text that was mostly rewritten is one place. */
export function wordEdits(before: string, after: string): ReturnType<typeof changedWords>[] {
  const whole = changedWords(before, after);
  const [was, now] = [numbered(whole.before), numbered(whole.after)];
  const pairs = aligned(was, now, ({ key }) => key);
  const kept = pairs.filter((pair) => pair.was && pair.now).length;
  if (kept * 2 < Math.max(was.length, now.length)) return [whole];
  const edits: ReturnType<typeof changedWords>[] = [];
  let at = whole.from;
  let gone = "";
  let added = "";
  const flush = () => {
    const { from, to, ...words } = changedWords(gone, added);
    if (gone || added) edits.push({ ...words, from: at + from, to: at + to });
    at += gone.length;
    gone = added = "";
  };
  for (const pair of pairs) {
    if (pair.was && pair.now) {
      flush();
      at += pair.was.chunk.length;
      continue;
    }
    gone += pair.was?.chunk ?? "";
    added += pair.now?.chunk ?? "";
  }
  flush();
  return edits;
}

/** An edit with the rest of the words it changes, in the text it stands in. */
function inWords(text: string, edit: Replacement) {
  const { from, before, after } = wholeWords(text, edit);
  const words = changedWords(before, after);
  return { ...words, from: from + words.from, to: from + words.to };
}
/** In reading order. A block that only `other` has comes behind the one that it follows there. */
export function inOrder<E extends Pick<Replacement, "range">>(
  edits: readonly E[],
  draft: Report,
  other: Report = draft,
): E[] {
  const order = new Map(leaves(draft).map((leaf, i) => [leaf.id, i]));
  let last = -1;
  for (const { id } of leaves(other)) {
    last = order.get(id) ?? last;
    // Half a step keeps it apart from both of its neighbours.
    if (!order.has(id)) order.set(id, Math.floor(last) + 0.5);
  }
  const at = ({ range }: E) => order.get(range.id) ?? order.size;
  return edits.toSorted((a, b) => at(a) - at(b) || a.range.from - b.range.from);
}
/** The block that a place belongs to, if the draft does not have it. A new table counts row by row. */
function newBlock(draft: Report, result: Report, id: string): ReportEdit["block"] {
  const ids = new Set(draft.blocks.map((b) => b.id));
  const all = leaves(result).map((leaf) => leaf.id);
  for (const block of result.blocks) {
    if (ids.has(block.id)) continue;
    const row = block.kind === "table" && block.rows.find((r) => r.cells.some((c) => c.id === id));
    if (block.id !== id && !row) continue;
    const first = !all.slice(0, all.indexOf(id)).some((other) => contentAt(draft, other));
    return {
      id: row ? row.id : id,
      kind: block.kind === "table" ? "paragraph" : block.kind,
      ...(first && { first }),
    };
  }
  return undefined;
}
/** `edit` refers to the draft, and `result` is the draft with it. */
function described(draft: Report, result: Report, edit: Replacement): ReportEdit {
  const { id } = edit.range;
  const place = placeLabel(draft, id) ?? placeLabel(result, id) ?? word("report");
  if (!contentAt(draft, id)) {
    // A new block goes behind the one it follows.
    const ids = leaves(result).map((leaf) => leaf.id);
    const last = ids.slice(0, ids.indexOf(id)).findLast((other) => contentAt(draft, other));
    const beside = contentAt(draft, last ?? "") ?? leaves(draft)[0];
    const at = last === undefined ? 0 : (beside?.text.length ?? 0);
    const block = newBlock(draft, result, id);
    return {
      place,
      before: "",
      after: edit.after,
      range: beside ? { id: beside.id, from: at, to: at } : null,
      ...(block && { block }),
    };
  }
  if (edit.before === edit.after) {
    const { before, after, range } = edit;
    const same = !edit.marks || jsonEqual(contentAt(draft, id), contentAt(result, id));
    return { place, before, after, range, ...(same && { already: true }) };
  }
  const { from, to, before, after } = inWords(contentAt(draft, id)?.text ?? "", edit);
  return { place, before, after, range: { id, from, to } };
}
/** What a decided change did, with the places where its words still stand. */
function recorded(state: DocumentState, group: ChangeGroup): ReportEdit[] {
  const { draft } = state;
  const { structure } = group;
  const stood = isApplied(state, group);
  const places = standingWords(state, group);
  const edits = group.edits.map((edit, i) => ({
    range: edit.range,
    words: group.words?.[i] ?? edit,
    found: places[i] ?? null,
  }));
  return inOrder(edits, draft, structure?.after).map(({ range: { id }, words, found }) => {
    const place =
      placeLabel(draft, id) ??
      (structure && (placeLabel(structure.after, id) ?? placeLabel(structure.before, id))) ??
      word("report");
    const { before, after } = words;
    if (before === after) return { place, before, after, range: found };
    const cut = changedWords(before, after);
    // Leave out the words that the change only repeats.
    const whole = found && excerpt(draft, found) === (stood ? after : before);
    const from = whole ? found.from + cut.from : 0;
    const range = whole ? { id, from, to: from + (stood ? cut.after : cut.before).length } : found;
    return { place, before: cut.before, after: cut.after, range };
  });
}

/** The draft with the change written for the text as it reads now. Undefined when nothing is left of its place. */
function renewed(state: DocumentState, id: string) {
  const result = projectChange(state, id, [], true);
  return result.ok ? result.value : undefined;
}
const shown = (state: DocumentState, { report, edits }: Projection) =>
  inOrder(edits, state.draft, report).map((edit) => described(state.draft, report, edit));

/** Why a step is not possible, with the changes that the sentence names. */
type Refusal = Pick<ReportChange, "blocked" | "needs">;
const FREE: Refusal = { blocked: undefined, needs: [] };
const refuse = (blocked: Label): Refusal => ({ blocked, needs: [] });
function undoRefusal(state: DocumentState, group: ChangeGroup): Refusal {
  const later = changeGroups(state).find(
    (g) =>
      g.status === "accepted" &&
      g.detached?.some((entry) => "change" in entry && entry.change === group.id),
  );
  return later
    ? { blocked: word("undoFirst", { title: later.title }), needs: [later.id] }
    : refuse(word("undoLate"));
}

function named(
  key: "requires" | "requiresRejected" | "requiresUndone" | "editedSince",
  groups: ChangeGroup[],
): Refusal | undefined {
  const changes = groups.map((g) => g.title).join(" · ");
  return groups.length
    ? { blocked: word(key, { changes }), needs: groups.map((g) => g.id) }
    : undefined;
}
/** Which of the changes this one builds on has to be sorted out first. */
function unmet(state: DocumentState, group: ChangeGroup) {
  const required = (group.dependsOn ?? []).flatMap((id) => findGroup(state, id) ?? []);
  const waiting = required.filter((g) => !isApplied(state, g));
  const edited = required.filter((g) => isApplied(state, g) && !isIntact(state, g));
  const waits = (status: ChangeGroup["status"]) => waiting.filter((g) => g.status === status);
  return {
    waiting:
      named("requires", waits("pending")) ??
      named("requiresRejected", waits("rejected")) ??
      named("requiresUndone", waits("undone")),
    edited: named("editedSince", edited),
  };
}

/** Why undone changes cannot be made again together. Undefined while they can. */
function redoRefusal(state: DocumentState, ids: readonly string[]): Refusal | undefined {
  const redo = operationFor(state, "check", { kind: "redo", groupId: [...ids] });
  if (applyDocument(state, redo).ok) return undefined;
  const groups = ids.flatMap((id) => findGroup(state, id) ?? []);
  const [only, more] = groups;
  const waiting = only && !more && unmet(state, only).waiting;
  if (waiting) return waiting;
  // Its own words still stand where they were, so the ones it was worked out from changed.
  const left = groups.every((g) => g.structure || standingWords(state, g).every((range) => range));
  return refuse(word(left && groups.some((g) => g.restsOn) ? "redoFigures" : "redoLate"));
}
/** Why changes that were undone cannot be made again together, in a sentence. Undefined while they can. */
export const redoBlocked = (state: DocumentState, ids: readonly string[]): Label | undefined =>
  redoRefusal(state, ids)?.blocked;

type Found = Pick<ReportChange, "edits" | "outdated" | "blocked" | "needs" | "comments">;
const noPlace = (group: ChangeGroup) => refuse(word(group.structure ? "staleStructure" : "gone"));
function open(state: DocumentState, group: ChangeGroup): Found {
  const { waiting, edited } = unmet(state, group);
  const result = projectChange(state, group.id);
  if (result.ok)
    return {
      edits: shown(state, result.value),
      outdated: false,
      ...(waiting ?? FREE),
      comments: result.value.unresolved,
    };
  const anew = renewed(state, group.id);
  return {
    edits: anew ? shown(state, anew) : recorded(state, group),
    outdated: !!anew,
    ...(edited ?? (anew ? (waiting ?? FREE) : noPlace(group))),
    comments: anew?.unresolved ?? [],
  };
}
function applied(state: DocumentState, group: ChangeGroup): Found {
  const result = group.status === "accepted" ? projectChange(state, group.id) : undefined;
  // The undo of a change reads the other way round.
  const edits = result?.ok
    ? shown(state, result.value).map((e) => ({ ...e, before: e.after, after: e.before }))
    : recorded(state, group);
  return {
    edits,
    outdated: false,
    ...(!result ? refuse(word("already")) : result.ok ? FREE : undoRefusal(state, group)),
    comments: result?.ok ? result.value.unresolved : [],
  };
}
function decided(state: DocumentState, change: ChangeSet, group: ChangeGroup): Found {
  const busy = change.manual && editingSuggestion(state);
  const anew = renewed(state, group.id);
  return {
    // Blocks that are gone show where they would come back.
    edits:
      group.structure && anew
        ? shown(state, anew).map(({ block: _, ...edit }) => edit)
        : recorded(state, group),
    outdated: false,
    ...(busy
      ? refuse(word("reopenActive"))
      : group.status === "undone"
        ? (redoRefusal(state, [group.id]) ?? FREE)
        : (unmet(state, group).edited ?? (anew ? FREE : noPlace(group)))),
    comments: [],
  };
}

export const openChanges = (changes: readonly ReportChange[]): ReportChange[] =>
  changes.filter((change) => change.status === "open");
/** Whether a change went into the report and was not undone. */
export const wentIn = ({ status }: Pick<ReportChange, "status">): boolean =>
  status === "accepted" || status === "edited";

/** Longer words are cut here where they only tell two changes with one title apart. */
const NAME = 16;
const cut = (words: string) => (words.length > NAME ? words.slice(0, NAME).trimEnd() + "…" : words);
/** The first thing that a change does, as "60 → 80". */
function inShort(edits: readonly ReportEdit[]) {
  const edit = edits.find(({ before, after }) => before !== after);
  return edit && [edit.before, edit.after].filter(Boolean).map(cut).join(" → ");
}

const lists = new WeakMap<DocumentState, readonly ReportChange[]>();
/** The changes of a report: open suggestions in reading order, each behind the ones it
 * needs, then the decided ones, newest first. */
export function reportChanges(state: DocumentState): readonly ReportChange[] {
  const known = lists.get(state);
  if (known) return known;
  const statusOf = (group: ChangeGroup): ReportChange["status"] =>
    isOpen(state, group)
      ? "open"
      : group.status === "pending" || group.status === "accepted"
        ? group.direct
          ? "edited"
          : "accepted"
        : group.status;
  const alike = new Map<string, number>();
  for (const { title } of changeGroups(state)) alike.set(title, (alike.get(title) ?? 0) + 1);
  const all = state.changes.map((change) =>
    change.groups.map((group): ReportChange => {
      const status = statusOf(group);
      // Finding every place of a long history costs too much for each key press.
      let found: Found | undefined;
      const find = () =>
        (found ??=
          status === "open"
            ? open(state, group)
            : wentIn({ status })
              ? applied(state, group)
              : decided(state, change, group));
      return {
        id: group.id,
        setId: change.id,
        get title() {
          const words = (alike.get(group.title) ?? 0) > 1 && inShort(find().edits);
          return words ? word("duplicate", { title: group.title, words }) : { data: group.title };
        },
        status,
        get present() {
          return isPresent(state, group);
        },
        get edits() {
          return find().edits;
        },
        get outdated() {
          return find().outdated;
        },
        get blocked() {
          return find().blocked;
        },
        get needs() {
          return find().needs;
        },
        get comments() {
          return find().comments;
        },
        get detached() {
          return detachedComments(state, [group.id]);
        },
        own: !!change.manual,
        origin: change.origin,
        base: change.base,
      };
    }),
  );
  const order = new Map(leaves(state.draft).map((leaf, i) => [leaf.id, i]));
  const at = ({ edits }: ReportChange) => {
    const range = edits.find((e) => e.range)?.range;
    return range ? [order.get(range.id) ?? order.size, range.from] : [order.size, 0];
  };
  const inText = openChanges(all.flat())
    .map((change) => ({ change, at: at(change) }))
    .toSorted((a, b) => (a.at[0] ?? 0) - (b.at[0] ?? 0) || (a.at[1] ?? 0) - (b.at[1] ?? 0))
    .map(({ change }) => change);
  // One that needs another first comes behind it, so each can be accepted when it is reached.
  const waiting: ReportChange[] = [];
  const put = (change: ReportChange) => {
    if (waiting.includes(change)) return;
    for (const id of findGroup(state, change.id)?.dependsOn ?? []) {
      const required = inText.find((c) => c.id === id);
      if (required) put(required);
    }
    waiting.push(change);
  };
  for (const change of inText) put(change);
  const list = [
    ...waiting,
    ...all.toReversed().flatMap((groups) => groups.filter((c) => c.status !== "open")),
  ];
  lists.set(state, list);
  return list;
}
