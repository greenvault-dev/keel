import { type IdSource, jsonEqual, systemIds } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import { invariant } from "@keel-kit/result/invariant";
import {
  applyStructure,
  compareReports,
  containsRange,
  contentAt,
  historyLimit,
  mapEdits,
  rebaseRange,
  replace,
  reportAt,
  sameShape,
  typingRange,
} from "./content.ts";
import {
  type ChangeGroup,
  type ChangeSet,
  type CommentMapping,
  type DocumentCommand,
  DocumentFailures,
  type DocumentOperation,
  type DocumentResult,
  type DocumentState,
  type HistoryEntry,
  type NewDocument,
  type Origin,
  type Projection,
  type Replacement,
  type Report,
  type Revision,
  type TextRange,
} from "./model.ts";
import { changeGroups, DocumentOperationSchema, DocumentStateSchema } from "./schema.ts";

function invalid(message: string) {
  return err(DocumentFailures.make("invalid", message));
}
function conflict(message: string) {
  return err(DocumentFailures.make("conflict", message));
}

/** The host has authorized creation and supplied the initial revision identity. */
export function createDocument(input: NewDocument): DocumentState {
  const { id, title, author, report, revisionId, origin, comments = [] } = input;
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
        locations: saveLocations({ comments }),
        conflicts: [],
      },
    ],
    approved: [],
    changes: [],
    history: [],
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

export function findGroup(state: DocumentState, id: string): ChangeGroup | undefined {
  return changeGroups(state).find((g) => g.id === id);
}
/** Display order follows the immutable revision sequence, regardless of the open draft. */
export function revisionNumber(state: DocumentState, id: string): number {
  const index = state.revisions.findIndex((revision) => revision.id === id);
  invariant(index >= 0, "Unknown revision");
  return index + 1;
}

/** A draft can cite a saved source only while its content matches that exact revision. */
export function draftRevision(state: DocumentState): Revision | undefined {
  const revision = state.revisions.find((r) => r.id === (state.restoredFrom ?? state.head));
  return revision && jsonEqual(revision.report, state.draft) ? revision : undefined;
}

export function documentStatus(state: DocumentState): { dirty: boolean; pending: number } {
  return {
    dirty: draftRevision(state) === undefined,
    pending: changeGroups(state).filter((group) => group.status === "pending").length,
  };
}

export function proposeEdit(
  state: DocumentState,
  id: string,
  title: string,
  after: Report,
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
      },
    ],
  };
}

export function editingSuggestion(state: DocumentState): ChangeSet | undefined {
  return state.changes.find((change) => change.manual && change.groups[0]?.status === "pending");
}

// A partial replacement can hold just one digit or the middle of a word.
// Resolve the whole target once for comparison and for display.
function claimReport(state: DocumentState, group: ChangeGroup, original = false) {
  if (group.structure) return original ? group.structure.before : group.structure.after;
  const change = state.changes.find((c) => c.groups.includes(group));
  if (!change) return null;
  const generation = group.retargetedAt ?? change.generation;
  const before =
    reportAt(state, generation) ??
    state.revisions.find((revision) => revision.generation === generation)?.report;
  if (!before) return undefined;
  const projected = replace(before, group.edits);
  if (!projected) return null;
  return original ? before : projected.report;
}

/** Proposed paragraphs and cell values, falling back to the recorded edits for an expired base. */
export function claimValues(state: DocumentState, groupId: string): string[] {
  const group = findGroup(state, groupId);
  if (!group) return [];
  const report = claimReport(state, group);
  if (!report) return group.edits.map((e) => e.after || e.before);
  const ids = new Set(group.edits.map((e) => e.range.id));
  return [...ids].map((id) => contentAt(report, id)?.text ?? "");
}

function sameTargets(draft: Report, expected: Report, group: ChangeGroup) {
  if (group.structure) return jsonEqual(draft, expected);
  return group.edits.every(({ range }) => {
    const target = contentAt(expected, range.id);
    return target && contentAt(draft, range.id)?.text === target.text;
  });
}

function matches(state: DocumentState, group: ChangeGroup, original = false) {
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

// A target is mapped once per content change. Keep proposals verbatim for comparison,
// and store only their live offsets or the inverse needed for selective undo.
function mapReplacements(
  edits: Replacement[],
  map: (range: TextRange, index: number) => TextRange | null,
) {
  const mapped: Replacement[] = [];
  for (const [index, edit] of edits.entries()) {
    const range = map(edit.range, index);
    if (!range) return null;
    mapped.push({ ...edit, range });
  }
  return mapped;
}

function currentEdits(state: DocumentState, change: ChangeSet, group: ChangeGroup) {
  if (group.status === "accepted") {
    if (group.inverse !== undefined) return group.inverse;
    // Documents saved before durable inverses kept them in the recent checkpoints.
    const prior = state.history.findLast((h) => h.groupId === group.id);
    return prior?.inverse
      ? mapReplacements(prior.inverse, (range) => rebaseRange(state, prior.generation, range))
      : null;
  }
  const targets = group.targets;
  if (targets === null) return null;
  return mapReplacements(group.edits, (range, index) =>
    targets
      ? (targets[index] ?? null)
      : rebaseRange(state, group.retargetedAt ?? change.generation, range),
  );
}

function intact(state: DocumentState, group: ChangeGroup, complete = false) {
  const match = matches(state, group);
  if (match || (complete && match === false)) return match;
  if (group.structure)
    return applyStructure(group.structure.after, group.structure.before, state.draft) !== null;
  const change = state.changes.find((c) => c.groups.includes(group));
  const edits = change && currentEdits(state, change, group);
  return !!edits && replace(state.draft, edits) !== null;
}
export function conflicts(state: DocumentState): string[] {
  const all = changeGroups(state);
  const byId = new Map(all.map((group) => [group.id, group]));
  const stale = new Set<string>();
  for (const group of all) {
    const accepted = group.status === "accepted";
    for (const id of group.dependsOn ?? []) {
      const prerequisite = byId.get(id);
      if (!prerequisite) continue;
      if (!accepted && prerequisite.status !== "accepted") continue;
      const supported =
        prerequisite.status === "accepted"
          ? intact(state, prerequisite, true)
          : matches(state, prerequisite);
      if (
        (!supported || !(accepted ? intact(state, group) : matches(state, group))) &&
        !restoredPair(state, group, prerequisite)
      )
        stale.add(group.id);
    }
    if (accepted)
      for (const id of group.affects ?? []) {
        const target = byId.get(id);
        if (target && target.status !== "accepted" && !matches(state, target)) stale.add(id);
      }
  }
  return [...stale];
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
    const range = mapEdits(state.draft, report, comment.range, edits, false);
    if (!range) unresolved.push(comment.id);
    return { ...comment, range };
  });
  return ok({ comments, unresolved });
}

interface Projected extends Projection {
  history: HistoryEntry;
  inverse?: Replacement[];
}
function project(
  state: DocumentState,
  groupId: string,
  mappings: CommentMapping[],
): DocumentResult<Projected> {
  const change = state.changes.find((c) => c.groups.some((g) => g.id === groupId));
  const group = change?.groups.find((g) => g.id === groupId);
  if (!change || !group) return invalid("Unknown change.");
  const undo = group.status === "accepted";
  if (!undo && group.status !== "pending")
    return conflict("The decision has already been recorded.");
  if (
    !undo &&
    group.dependsOn?.some((id) => {
      const required = findGroup(state, id);
      return required?.status === "accepted" && !intact(state, required, true);
    })
  )
    return conflict("The supporting values changed. Compare the updated draft.");
  const history: HistoryEntry = {
    generation: state.generation + 1,
    before: state.draft,
  };
  let report: Report;
  let edits: Replacement[];
  let inverse: Replacement[] | undefined;
  if (group.structure) {
    const { before, after } = group.structure;
    const merged = undo
      ? applyStructure(after, before, state.draft)
      : applyStructure(before, after, state.draft);
    if (!merged) return conflict("The document structure changed. Compare the two versions.");
    report = merged;
    edits = compareReports(state.draft, report);
  } else {
    const current = currentEdits(state, change, group);
    if (!current)
      return conflict("The target changed. Compare the two versions and choose a new target.");
    edits = current;
    const applied = replace(state.draft, edits);
    if (!applied) return conflict("The proposed text no longer matches the draft.");
    report = applied.report;
    history.edits = edits;
    if (!undo) inverse = applied.inverse;
  }
  // Editor hints are valid only on their own base. An explicit decision always wins.
  const hints =
    change.manual &&
    !undo &&
    !group.retargetedAt &&
    !state.history.some((h) => h.generation > change.generation)
      ? (change.mappings?.filter((hint) => hint.range && !mappings.some((m) => m.id === hint.id)) ??
        [])
      : [];
  const mapped = projectComments(state, report, history.edits, [...hints, ...mappings]);
  if (!mapped.ok) return mapped;
  return ok({ report, edits, history, ...(inverse && { inverse }), ...mapped.value });
}

/** Preview a pending change or selective undo with exactly the same mapping as commit. */
export function projectChange(
  state: DocumentState,
  groupId: string,
  mappings: CommentMapping[] = [],
): DocumentResult<Projection> {
  const result = project(state, groupId, mappings);
  if (!result.ok) return result;
  const { report, comments, edits, unresolved } = result.value;
  return ok({ report, comments, edits, unresolved });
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
    state.revisions.findLast((r) => r.generation <= change.generation)?.id !== change.base
  )
    return false;
  const known = new Set(changeGroups(state).map((g) => g.id));
  const source = reportAt(state, change.generation);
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
      group.inverse !== undefined
    )
      return false;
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

function saveLocations(
  state: DocumentState | Pick<DocumentState, "comments">,
): NonNullable<Revision["locations"]> {
  const comments = state.comments.map(({ id, range }) => ({ id, range }));
  const accepted: ChangeGroup[] = [];
  const pending: NonNullable<Revision["locations"]>["pending"] = [];
  if ("changes" in state)
    for (const change of state.changes) {
      for (const group of change.groups) {
        if (group.status === "accepted") {
          // Retargeting can later replace the definition under this ID.
          accepted.push(
            group.structure ? group : { ...group, inverse: currentEdits(state, change, group) },
          );
        } else if (group.status === "pending" && !group.structure) {
          const edits = currentEdits(state, change, group);
          if (edits)
            pending.push({
              id: group.id,
              generation: group.retargetedAt ?? change.generation,
              targets: edits.map((e) => e.range),
            });
        }
      }
    }
  return structuredClone({ comments, accepted, pending });
}

function restoreLocations(state: DocumentState, revision: Revision) {
  const saved = structuredClone(revision.locations);
  const anchors = new Map(saved?.comments.map((c) => [c.id, c.range]));
  const accepted = new Map(saved?.accepted.map((g) => [g.id, g]));
  const pending = new Map(saved?.pending.map((p) => [p.id, p]));
  state.comments = state.comments.map((c) => ({ ...c, range: anchors.get(c.id) ?? null }));
  state.changes = state.changes.map((change) => ({
    ...change,
    groups: change.groups.map((group): ChangeGroup => {
      const original = accepted.get(group.id);
      if (original) return original;
      // Older snapshots knew the decision but did not record its coordinates.
      if (!saved && revision.groupIds.includes(group.id)) {
        const prior: ChangeGroup = { ...group, status: "accepted" };
        delete prior.targets;
        if (!group.structure) prior.inverse = null;
        return prior;
      }
      if (group.status === "accepted") {
        const undone: ChangeGroup = { ...group, status: "undone" };
        delete undone.inverse;
        return undone;
      }
      if (group.status !== "pending" || group.structure) return group;
      const target = pending.get(group.id);
      return {
        ...group,
        targets:
          target && target.generation === (group.retargetedAt ?? change.generation)
            ? target.targets
            : null,
      };
    }),
  }));
}

function snapshot(state: DocumentState, id: string): Revision {
  const parents = [state.head];
  if (state.restoredFrom && state.restoredFrom !== state.head) parents.push(state.restoredFrom);
  const previous =
    state.revisions.find((r) => r.id === (state.restoredFrom ?? state.head))?.groupIds ?? [];
  const origins: Origin[] = [];
  const locations = saveLocations(state);
  for (const change of state.changes) {
    const origin = change.origin;
    if (
      origin &&
      change.groups.some(
        (g) => g.status === "accepted" && !previous.includes(g.id) && intact(state, g),
      ) &&
      !origins.some((o) => jsonEqual(o, origin))
    )
      origins.push(origin);
  }
  return {
    id,
    author: state.author,
    generation: state.generation + 1,
    parents,
    report: structuredClone(state.draft),
    origins,
    groupIds: locations.accepted.map((g) => g.id),
    conflicts: conflicts(state),
    locations,
  };
}

/** Combine contiguous typing without crossing a command, change decision or saved revision. */
function checkpoint(
  base: DocumentState,
  state: DocumentState,
  entry: HistoryEntry,
  typing: boolean,
  deciding?: string,
): void {
  // Map before compacting. A later overlapping edit must stay a conflict even
  // if the author eventually types the exact original wording again.
  state.changes = state.changes.map((change) => ({
    ...change,
    groups: change.groups.map((group) => {
      if (
        entry.restored ||
        group.id === deciding ||
        group.structure ||
        (group.status !== "pending" && group.status !== "accepted")
      )
        return group;
      const edits = currentEdits(base, change, group);
      const mapped =
        edits &&
        mapReplacements(edits, (range) =>
          mapEdits(entry.before, state.draft, range, entry.edits, true),
        );
      if (group.status === "accepted") return { ...group, inverse: mapped };
      return { ...group, targets: mapped?.map((edit) => edit.range) ?? null };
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
      if (state.revisions.some((r) => r.id === op.revisionId))
        return conflict("The revision already exists.");
      next.revisions = [...state.revisions, snapshot(state, op.revisionId)];
      next.head = op.revisionId;
      delete next.restoredFrom;
      break;
    }
    case "approve": {
      const revision = state.revisions.find((r) => r.id === op.revisionId);
      if (!revision) return invalid("Unknown revision.");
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
        },
      ];
      break;
    }
    case "edit":
    case "restore": {
      if (op.kind === "restore") {
        const revision = state.revisions.find((r) => r.id === op.revisionId);
        if (!revision) return invalid("Unknown revision.");
        if (documentStatus(state).dirty) {
          if (!op.replaceDraft || !op.recoveryRevisionId)
            return conflict("Save the current draft or choose a recovery revision first.");
          if (state.revisions.some((r) => r.id === op.recoveryRevisionId))
            return conflict("The revision already exists.");
          next.revisions = [...state.revisions, snapshot(state, op.recoveryRevisionId)];
          next.head = op.recoveryRevisionId;
        }
        next.draft = structuredClone(revision.report);
        next.restoredFrom = revision.id;
        restoreLocations(next, revision);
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
    case "suggest": {
      const active = editingSuggestion(state);
      if (active) {
        if (
          active.id !== op.id ||
          active.base !== state.head ||
          !project(state, active.id + "-edit", []).ok
        )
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
        { ...change, manual: true, ...(op.mappings ? { mappings: op.mappings } : {}) },
      ];
      break;
    }
    case "propose":
      if (op.change.manual || op.change.mappings || !proposalsValid(state, op.change))
        return invalid("Invalid proposal, base or dependencies.");
      next.changes = [...state.changes, op.change];
      break;
    case "reject":
    case "retarget": {
      const group = findGroup(state, op.groupId);
      if (
        !group ||
        (group.status !== "pending" &&
          !(op.kind === "retarget" && (group.status === "rejected" || group.status === "undone")))
      )
        return conflict("The change is no longer pending.");
      if (op.kind === "reject")
        updateGroup(next, group.id, (g) => {
          const rejected: ChangeGroup = { ...g, status: "rejected" };
          delete rejected.targets;
          return rejected;
        });
      else {
        if (
          group.status !== "pending" &&
          editingSuggestion(state) &&
          state.changes.some((c) => c.manual && c.groups.includes(group))
        )
          return conflict("Decide the current suggestion before reopening another.");
        const source = state.changes.find((c) => c.groups.includes(group))?.origin;
        if (
          source &&
          (group.structure ||
            group.edits.length !== op.edits.length ||
            group.edits.some(
              (e, i) => e.after !== op.edits[i]?.after || !jsonEqual(e.marks, op.edits[i]?.marks),
            ))
        )
          return invalid(
            "Retargeting must keep the original replacement. Write a separate suggestion to change the wording.",
          );
        if (!replace(state.draft, op.edits))
          return conflict("Choose a target in the current draft.");
        updateGroup(next, group.id, (g) => {
          const target: ChangeGroup = {
            ...g,
            edits: op.edits,
            retargetedAt: state.generation,
            status: "pending",
          };
          delete target.inverse;
          delete target.structure;
          delete target.targets;
          return target;
        });
      }
      break;
    }
    case "accept":
    case "undo": {
      const group = findGroup(state, op.groupId);
      if (!group || group.status !== (op.kind === "undo" ? "accepted" : "pending"))
        return conflict("The decision changed.");
      if (
        op.kind === "accept" &&
        group.dependsOn?.some((id) => findGroup(state, id)?.status !== "accepted")
      )
        return conflict("Apply the prerequisite changes first.");
      const result = project(state, op.groupId, op.mappings ?? []);
      if (!result.ok) return result;
      const { history, comments, unresolved, report } = result.value;
      if (unresolved.length) return conflict("Choose where to keep each affected comment.");
      next.draft = report;
      next.comments = comments;
      checkpoint(state, next, history, false, group.id);
      updateGroup(next, group.id, (g) => {
        const decided: ChangeGroup = { ...g, status: op.kind === "undo" ? "undone" : "accepted" };
        delete decided.targets;
        if (result.value.inverse) decided.inverse = result.value.inverse;
        else delete decided.inverse;
        return decided;
      });
      break;
    }
  }
  return ok(next);
}
