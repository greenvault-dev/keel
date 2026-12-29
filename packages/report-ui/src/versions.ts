import { jsonEqual } from "@keel-kit/base";
import type { Label, MessageRef } from "@keel-kit/copy";
import {
  type ApprovedCopy,
  applyDocument,
  type Block,
  type Cell,
  changeGroups,
  conflicts,
  type DocumentCommand,
  type DocumentState,
  documentStatus,
  draftRevision,
  leaves,
  needsRecovery,
  operationFor,
  projectChange,
  type Report,
  type Revision,
  resolveVersion,
  revisionNumber,
  savedRevisions,
  type TableBlock,
} from "@keel-kit/documents";
import {
  aligned,
  openChanges,
  type ReportChange,
  reportChanges,
  wordEdits,
} from "./change-list.ts";
import { versionName } from "./commands.ts";
import { word } from "./copy.ts";
import type { ReportMark } from "./index.ts";

/** The approval of a revision that counts, for a link that names only the revision as well. */
export const approvalOf = (state: DocumentState, revisionId: string): ApprovedCopy | undefined =>
  state.approved.findLast((copy) => copy.revisionId === revisionId);

/** The name of the draft or of a saved version. */
export function versionLabel(
  state: DocumentState,
  revisionId: string | null | undefined,
  approvedId?: string,
): MessageRef {
  if (!revisionId) return word("draft");
  const n = revisionNumber(state, revisionId);
  if (approvedId === undefined) return versionName(n);
  return versionName(n, approvedId === state.approved.at(-1)?.id ? "approved" : "superseded");
}

/** The saved version to compare the draft with: the latest one, or the one before it while the draft still reads
 * like the latest. Null, the draft itself, while nothing is saved. */
export function comparisonStart(state: DocumentState): string | null {
  const [latest, before] = savedRevisions(state).toReversed();
  const same = jsonEqual(latest?.report, state.draft);
  return (same && before?.id) || (latest?.id ?? null);
}
/** Put a revision into the draft. Whatever only the draft holds is saved first. */
export function restoring(
  state: DocumentState,
  revisionId: string,
  recoveryRevisionId: string,
  at?: number,
): DocumentCommand {
  return {
    kind: "restore",
    revisionId,
    ...(at !== undefined && { at }),
    ...(needsRecovery(state) && { replaceDraft: true, recoveryRevisionId }),
  };
}
const placed = (state: DocumentState, change: ReportChange) =>
  change.outdated || projectChange(state, change.id).ok;
/** What restoring a revision would do, in sentences for the person. Read from the result, so it never promises
 * more than the documents package does. */
export function restoreNotes(state: DocumentState, revisionId: string): MessageRef[] {
  if (!resolveVersion(state, revisionId)) return [word("missing")];
  const command = restoring(state, revisionId, "preview");
  const next = applyDocument(state, operationFor(state, "preview", command));
  if (!next.ok) return [word("invalid")];
  const before = openChanges(reportChanges(state));
  const waiting = new Set(before.map((c) => c.id));
  const after = openChanges(reportChanges(next.value));
  const reopened = after.filter((c) => !waiting.has(c.id)).length;
  const known = new Set(before.filter((c) => placed(state, c)).map((c) => c.id));
  const stranded = after.filter((c) => known.has(c.id) && !placed(next.value, c)).length;
  const loose = next.value.comments.filter(
    (c) => !c.range && !c.resolved && state.comments.some((now) => now.id === c.id && now.range),
  ).length;
  const n = revisionNumber(state, revisionId);
  return [
    "recoveryRevisionId" in command
      ? word("restoreKeeps", { n, kept: savedRevisions(state).length + 1 })
      : word("restoreKnown", { n }),
    ...(reopened ? [word("restoreReopens", { n: reopened })] : []),
    ...(stranded ? [word("restoreStrands", { n: stranded })] : []),
    ...(loose ? [word("restoreLoosens", { n: loose })] : []),
  ];
}

/** The number that a version has, or gets once it is saved. Null is the draft. */
export function numberOf(state: DocumentState, revisionId: string | null): number {
  const id = revisionId ?? draftRevision(state)?.id;
  return id === undefined ? savedRevisions(state).length + 1 : revisionNumber(state, id);
}
/** Why a version cannot be approved yet. Without one it is the draft. */
export function notReady(state: DocumentState, saved?: Revision): Label | undefined {
  if (saved) return saved.conflicts.length ? word("blocked") : undefined;
  const unfit = new Set(conflicts(state));
  if (!unfit.size) return undefined;
  // A suggestion for these numbers settles this, so it is named instead of its sentence.
  const waits = changeGroups(state).filter((c) => unfit.has(c.id) && c.status === "pending");
  return word(waits.length === unfit.size ? "decideNumbers" : "blocked");
}
/** What approving a version does, and what is still open in it. Null is the draft. `linked` where the app gives a
 * revision an address. */
export function approveNotes(
  state: DocumentState,
  revisionId: string | null,
  linked: boolean,
): MessageRef[] {
  const saved = revisionId === null ? undefined : resolveVersion(state, revisionId)?.saved;
  if (revisionId !== null && !saved) return [word("missing")];
  const n = numberOf(state, revisionId);
  const { pending: suggestions, comments } = saved
    ? {
        pending: saved.locations?.pending.length ?? 0,
        comments: saved.locations?.comments.filter((c) => !c.resolved).length ?? 0,
      }
    : documentStatus(state);
  const last = state.approved.at(-1);
  return [
    word(saved || draftRevision(state) ? "approveKeeps" : "approveSaves", { n }),
    ...(linked ? [word("approveLink", { n })] : []),
    last
      ? word("approveReplaces", { n: revisionNumber(state, last.revisionId) })
      : word("approveLater"),
    ...(suggestions ? [word("approveSuggestions", { n: suggestions })] : []),
    ...(comments ? [word("approveComments", { n: comments })] : []),
  ];
}

type Row = TableBlock["rows"][number];
const width = (block: Block) => (block.kind === "table" ? String(block.rows[0]?.cells.length) : "");
/** What left the report can stand beside what took its place, so its parts need names of their own. */
const FORMER = "was:";
const former = <T extends { id: string }>(part: T): T => ({ ...part, id: FORMER + part.id });
const formerRow = (row: Row): Row => ({ ...former(row), cells: row.cells.map(former) });
const formerBlock = (block: Block): Block =>
  block.kind === "table" ? { ...former(block), rows: block.rows.map(formerRow) } : former(block);

export interface MergedReports {
  /** Both versions in one text. */
  readonly whole: Report;
  /** Only the blocks and table rows that differ, each table with its headings. */
  readonly changes: Report;
  /** Strikes out what only the earlier version has and shows what the later one has instead. */
  readonly marks: readonly ReportMark[];
  /** Whether the marks are all there is to see, because only the formatting differs. */
  readonly formatting: boolean;
}

/** One text that shows how a report became another one. */
export function mergeReports(before: Report, after: Report): MergedReports {
  const marks: ReportMark[] = [];
  let formatting = false;
  let words = false;
  function mark(kind: "gone" | "new" | "format", { id, text }: Cell) {
    if (!text) return;
    const range = { id, from: 0, to: text.length };
    if (kind === "format") formatting = true;
    else words = true;
    marks.push({
      id: kind + "-" + id,
      range,
      ...(kind === "gone"
        ? { kind: "change", replacement: "", label: word("removed") }
        : kind === "new"
          ? { kind: "change", replaced: "", label: word("added") }
          : { kind: "highlight", label: word("format") }),
    });
  }
  /** Leaves the earlier text in place where the words differ. */
  function merged<C extends Cell>(was: C, now: C): C {
    if (was.text === now.text) {
      if (!jsonEqual({ ...was, id: now.id }, now)) mark("format", now);
      return now;
    }
    words = true;
    for (const [i, { from, to, after: replacement }] of wordEdits(was.text, now.text).entries())
      marks.push({
        id: "changed-" + now.id + "-" + i,
        kind: "change",
        range: { id: now.id, from, to },
        replacement,
        label: word("changed"),
      });
    return { ...was, id: now.id };
  }
  const whole: Block[] = [];
  const changes: Block[] = [];
  // A block that became another kind, or a table with other columns, is a new block.
  const blocks = aligned(before.blocks, after.blocks, (b) => b.id + "|" + b.kind + width(b));
  for (const { was, now } of blocks) {
    if (was?.kind === "table" && now?.kind === "table") {
      if (jsonEqual(was, now)) {
        whole.push(now);
        continue;
      }
      const all: Row[] = [];
      const touched: Row[] = [];
      const rows = aligned(was.rows, now.rows, (row) => row.id + "|" + row.cells.length);
      for (const [i, { was: old, now: row }] of rows.entries()) {
        let next = row;
        if (old && row)
          next = {
            ...row,
            cells: row.cells.map((cell, j) => {
              const prior = old.cells[j];
              return prior ? merged(prior, cell) : cell;
            }),
          };
        else if (old) next = formerRow(old);
        if (!next) continue;
        if (!old || !row) for (const cell of next.cells) mark(old ? "gone" : "new", cell);
        all.push(next);
        if (!i || !jsonEqual(old, row)) touched.push(next);
      }
      whole.push({ ...now, rows: all });
      changes.push({ ...now, rows: touched });
      continue;
    }
    const pair = was && now && was.kind !== "table" && now.kind !== "table";
    const next = pair ? merged(was, now) : (now ?? (was && formerBlock(was)));
    if (!next) continue;
    if (!pair) for (const cell of leaves({ blocks: [next] })) mark(was ? "gone" : "new", cell);
    whole.push(next);
    if (!jsonEqual(was, now)) changes.push(next);
  }
  return {
    whole: { blocks: whole },
    changes: { blocks: changes },
    marks,
    formatting: formatting && !words,
  };
}

/** The blocks and table rows of one version that `mergeReports` found changed. */
export function changedPart(version: Report, { changes }: MergedReports): Report {
  const ids = new Set(
    changes.blocks
      .flatMap((b) => [b, ...(b.kind === "table" ? b.rows : [])])
      .map(({ id }) => (id.startsWith(FORMER) ? id.slice(FORMER.length) : id)),
  );
  const touched = version.blocks.filter((b) => ids.has(b.id));
  return {
    blocks: touched.map((b) =>
      b.kind === "table" ? { ...b, rows: b.rows.filter((row, i) => !i || ids.has(row.id)) } : b,
    ),
  };
}
