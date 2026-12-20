import { jsonEqual } from "@keel-kit/base";
import { z } from "zod";
import { containsRange, historyLimit, validOffsets } from "./content.ts";

// The library emits isolated declarations. Give each exported validator its public
// output annotation here and derive all consumer types from the validator.
const id = z.string().min(1);
const offset = z.int().nonnegative();
const text = z.string().refine((s) => s.isWellFormed(), "Expected well-formed Unicode text");
const ordered = (v: { from: number; to: number }) => v.from <= v.to;
/** Half-open UTF-16 offsets on grapheme boundaries within one text block or cell. */
export type TextRange = z.output<typeof TextRangeSchema>;
export const TextRangeSchema: z.ZodType<{
  backward?: boolean;
  id: string;
  from: number;
  to: number;
}> = z
  .strictObject({ id, from: offset, to: offset, backward: z.boolean().exactOptional() })
  .refine(ordered);
export type Origin = z.output<typeof OriginSchema>;
export const OriginSchema: z.ZodType<{
  sessionKey: string;
  turnId: string;
  itemId: string;
}> = z.strictObject({
  sessionKey: id,
  turnId: id,
  itemId: id,
});
export type Mark = z.output<typeof mark>;
const mark: z.ZodType<{ from: number; to: number; kind: "strong" | "em" }> = z
  .strictObject({ kind: z.enum(["strong", "em"]), from: offset, to: offset })
  .refine((v) => v.from < v.to);
const leaf = { id, text, marks: z.array(mark) };
const validMarks = (v: Pick<Cell, "marks" | "text">) =>
  v.marks.every((m) => validOffsets(v.text, m));

export type Cell = z.output<typeof cell>;
const cell: z.ZodType<{ id: string; text: string; marks: Mark[] }> = z
  .strictObject(leaf)
  .refine(validMarks);
export type Block = z.output<typeof block>;
export type TextBlock = Exclude<Block, TableBlock>;
export type TableBlock = Extract<Block, { kind: "table" }>;
const block: z.ZodType<
  | (Cell & { kind: "heading" | "paragraph" })
  | { id: string; kind: "table"; rows: { id: string; cells: Cell[] }[] }
> = z.union([
  z.strictObject({ ...leaf, kind: z.enum(["paragraph", "heading"]) }).refine(validMarks),
  z
    .strictObject({
      kind: z.literal("table"),
      id,
      rows: z.array(z.strictObject({ id, cells: z.array(cell).min(1) })).min(1),
    })
    .refine(
      (t) => t.rows.every((r) => r.cells.length === t.rows[0]?.cells.length),
      "A table must be rectangular",
    ),
]);
export type Report = z.output<typeof ReportSchema>;
export const ReportSchema: z.ZodType<{ blocks: Block[] }> = z
  .strictObject({ blocks: z.array(block).min(1) })
  .refine((report) => {
    const ids = report.blocks.flatMap((b) =>
      b.kind === "table"
        ? [b.id, ...b.rows.flatMap((r) => [r.id, ...r.cells.map((c) => c.id)])]
        : [b.id],
    );
    return new Set(ids).size === ids.length;
  }, "Repeated content identifier");
export type CommentMapping = Pick<Comment, "id" | "range">;
const mapping = { id, range: TextRangeSchema.nullable() };
const mappings = z.array(z.strictObject(mapping)).exactOptional();
export type Comment = z.output<typeof CommentSchema>;
export const CommentSchema: z.ZodType<{
  id: string;
  text: string;
  range: TextRange | null;
}> = z.strictObject({ ...mapping, text: text.min(1) });
export type Replacement = z.output<typeof ReplacementSchema>;
export const ReplacementSchema: z.ZodType<{
  range: TextRange;
  before: string;
  after: string;
  marks?: Mark[];
}> = z
  .strictObject({
    range: TextRangeSchema,
    before: text,
    after: text,
    marks: z.array(mark).exactOptional(),
  })
  .refine(
    (e) =>
      e.range.to - e.range.from === e.before.length &&
      (!e.marks || validMarks({ text: e.after, marks: e.marks })),
  );
const edits = z.array(ReplacementSchema);
const structure = z.strictObject({ before: ReportSchema, after: ReportSchema });
export type ChangeGroup = z.output<typeof ChangeGroupSchema>;
export const ChangeGroupSchema: z.ZodType<{
  id: string;
  title: string;
  edits: Replacement[];
  dependsOn?: string[];
  /** Generation used after explicitly choosing a new target. */
  retargetedAt?: number;
  /** Live pending ranges or accepted inverse. Null records an overlapping edit. */
  targets?: TextRange[] | null;
  inverse?: Replacement[] | null;
  /** Additional affected group IDs whose matching correction must be resolved. */
  affects?: string[];
  /** A structural edit carries the original and desired shape. */
  structure?: { before: Report; after: Report };
  status: "pending" | "accepted" | "rejected" | "undone";
}> = z
  .strictObject({
    id,
    title: id,
    edits,
    dependsOn: z.array(id).exactOptional(),
    retargetedAt: offset.exactOptional(),
    targets: z.array(TextRangeSchema).min(1).nullable().exactOptional(),
    inverse: edits.min(1).nullable().exactOptional(),
    affects: z.array(id).exactOptional(),
    structure: structure.exactOptional(),
    status: z.enum(["pending", "accepted", "rejected", "undone"]),
  })
  .refine((g) => g.edits.length > 0 || g.structure !== undefined);
export type ChangeSet = z.output<typeof ChangeSetSchema>;
export const ChangeSetSchema: z.ZodType<{
  id: string;
  documentId: string;
  base: string;
  generation: number;
  origin?: Origin;
  manual?: true;
  mappings?: CommentMapping[];
  groups: ChangeGroup[];
}> = z.strictObject({
  id,
  documentId: id,
  base: id,
  generation: offset,
  origin: OriginSchema.exactOptional(),
  manual: z.literal(true).exactOptional(),
  mappings,
  groups: z.array(ChangeGroupSchema).min(1),
});
export function changeGroups(state: Pick<DocumentState, "changes">): ChangeGroup[] {
  return state.changes.flatMap((c) => c.groups);
}

// Saved coordinates belong to exactly one report. A later proposal can reuse
// the same suggestion ID, so a pending target also needs its authored generation.
const locations: z.ZodType<{
  comments: CommentMapping[];
  accepted: ChangeGroup[];
  pending: { id: string; generation: number; targets: TextRange[] }[];
}> = z.strictObject({
  comments: z.array(z.strictObject(mapping)),
  accepted: z.array(ChangeGroupSchema),
  pending: z.array(
    z.strictObject({ id, generation: offset, targets: z.array(TextRangeSchema).min(1) }),
  ),
});

export type Revision = z.output<typeof RevisionSchema>;
export const RevisionSchema: z.ZodType<{
  id: string;
  generation: number;
  author: string;
  parents: string[];
  report: Report;
  origins: Origin[];
  groupIds: string[];
  conflicts: string[];
  locations?: z.output<typeof locations>;
}> = z.strictObject({
  id,
  generation: offset,
  author: id,
  parents: z.array(id),
  report: ReportSchema,
  origins: z.array(OriginSchema),
  groupIds: z.array(id),
  conflicts: z.array(id),
  locations: locations.exactOptional(),
});
export type DocumentCommand = z.output<typeof DocumentCommandSchema>;
export const DocumentCommandSchema: z.ZodType<
  | { kind: "edit"; report: Report; mappings?: CommentMapping[] }
  | { kind: "save"; revisionId: string }
  | { kind: "approve"; revisionId: string; copyId: string }
  | { kind: "restore"; revisionId: string; replaceDraft?: boolean; recoveryRevisionId?: string }
  | { kind: "propose"; change: ChangeSet }
  | { kind: "suggest"; id: string; title: string; report: Report; mappings?: CommentMapping[] }
  | { kind: "accept"; groupId: string; mappings?: CommentMapping[] }
  | { kind: "retarget"; groupId: string; edits: Replacement[] }
  | { kind: "reject"; groupId: string }
  | { kind: "undo"; groupId: string; mappings?: CommentMapping[] }
  | { kind: "comment"; comment: Comment }
  | { kind: "reattach"; commentId: string; range: TextRange | null }
> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("edit"), report: ReportSchema, mappings }),
  z.strictObject({ kind: z.literal("save"), revisionId: id }),
  z.strictObject({ kind: z.literal("approve"), revisionId: id, copyId: id }),
  z.strictObject({
    kind: z.literal("restore"),
    revisionId: id,
    replaceDraft: z.boolean().exactOptional(),
    recoveryRevisionId: id.exactOptional(),
  }),
  z.strictObject({ kind: z.literal("propose"), change: ChangeSetSchema }),
  z.strictObject({ kind: z.literal("suggest"), id, title: id, report: ReportSchema, mappings }),
  z.strictObject({ kind: z.literal("accept"), groupId: id, mappings }),
  z.strictObject({ kind: z.literal("retarget"), groupId: id, edits: edits.min(1) }),
  z.strictObject({ kind: z.literal("reject"), groupId: id }),
  z.strictObject({ kind: z.literal("undo"), groupId: id, mappings }),
  z.strictObject({ kind: z.literal("comment"), comment: CommentSchema }),
  z.strictObject({ kind: z.literal("reattach"), commentId: id, range: TextRangeSchema.nullable() }),
]);
export type DocumentOperation = z.output<typeof DocumentOperationSchema>;
export const DocumentOperationSchema: z.ZodType<{
  id: string;
  documentId: string;
  head: string;
  generation: number;
  command: DocumentCommand;
}> = z.strictObject({
  id,
  documentId: id,
  head: id,
  generation: offset,
  command: DocumentCommandSchema,
});
const unique = (values: { id: string }[]) =>
  new Set(values.map((value) => value.id)).size === values.length;

export type ApprovedCopy = z.output<typeof approvedCopy>;
const approvedCopy: z.ZodType<{
  rendition: { format: "html"; version: 1; title: string };
  id: string;
  revisionId: string;
  report: Report;
}> = z.strictObject({
  id,
  revisionId: id,
  report: ReportSchema,
  rendition: z.strictObject({ format: z.literal("html"), version: z.literal(1), title: id }),
});
export type HistoryEntry = z.output<typeof historyEntry>;
const historyEntry: z.ZodType<{
  generation: number;
  before: Report;
  first?: number;
  typing?: TextRange;
  prefix?: number;
  restored?: true;
  groupId?: string;
  edits?: Replacement[];
  inverse?: Replacement[];
}> = z.strictObject({
  before: ReportSchema,
  first: offset.exactOptional(),
  typing: TextRangeSchema.exactOptional(),
  prefix: offset.exactOptional(),
  restored: z.literal(true).exactOptional(),
  generation: offset,
  groupId: id.exactOptional(),
  edits: edits.exactOptional(),
  inverse: edits.exactOptional(),
});
export type DocumentState = z.output<typeof DocumentStateSchema>;
export const DocumentStateSchema: z.ZodType<{
  version: 1;
  kind: "report";
  id: string;
  title: string;
  author: string;
  head: string;
  generation: number;
  draft: Report;
  comments: Comment[];
  revisions: Revision[];
  approved: ApprovedCopy[];
  changes: ChangeSet[];
  history: HistoryEntry[];
  historyFloor?: number;
  restoredFrom?: string;
}> = z
  .strictObject({
    version: z.literal(1),
    kind: z.literal("report"),
    id,
    title: id,
    author: id,
    head: id,
    generation: offset,
    draft: ReportSchema,
    comments: z.array(CommentSchema),
    revisions: z.array(RevisionSchema).min(1),
    approved: z.array(approvedCopy),
    changes: z.array(ChangeSetSchema),
    history: z.array(historyEntry).max(historyLimit),
    historyFloor: offset.exactOptional(),
    restoredFrom: id.exactOptional(),
  })
  .refine((s) => {
    const revisions = new Map(s.revisions.map((r) => [r.id, r]));
    if (
      !unique(s.revisions) ||
      s.revisions.at(-1)?.id !== s.head ||
      s.revisions[0]?.generation !== 0
    )
      return false;
    if (s.restoredFrom && !revisions.has(s.restoredFrom)) return false;
    if (
      !s.revisions.every(
        (r, i) =>
          r.generation <= s.generation &&
          (i === 0 || r.generation > (s.revisions[i - 1]?.generation ?? 0)) &&
          r.parents.every(
            (parent) => (revisions.get(parent)?.generation ?? Infinity) < r.generation,
          ),
      )
    )
      return false;
    if (
      !unique(s.approved) ||
      !s.approved.every((copy) => jsonEqual(revisions.get(copy.revisionId)?.report, copy.report))
    )
      return false;
    if (!unique(s.comments) || s.comments.some((c) => c.range && !containsRange(s.draft, c.range)))
      return false;
    const groups = changeGroups(s);
    if (!unique(s.changes) || !unique(groups)) return false;
    for (const revision of s.revisions) {
      if (!revision.locations) continue;
      const { comments, pending, accepted } = revision.locations;
      if (
        !unique(comments) ||
        !unique([...pending, ...accepted]) ||
        comments.some((c) => c.range && !containsRange(revision.report, c.range)) ||
        pending.some(
          (p) =>
            p.generation > revision.generation ||
            p.targets.some((r) => !containsRange(revision.report, r)),
        ) ||
        !jsonEqual(
          accepted.map((g) => g.id),
          revision.groupIds,
        ) ||
        accepted.some(
          (g) =>
            g.status !== "accepted" ||
            g.targets !== undefined ||
            g.inverse?.some((e) => !containsRange(revision.report, e.range)),
        )
      )
        return false;
    }
    if (
      groups.some(
        (group) =>
          (group.targets !== undefined &&
            (group.status !== "pending" ||
              group.structure ||
              (group.targets && group.targets.length !== group.edits.length))) ||
          (group.inverse !== undefined && (group.status !== "accepted" || group.structure)),
      )
    )
      return false;
    if (
      !s.changes.every(
        (c) =>
          c.documentId === s.id &&
          c.generation <= s.generation &&
          s.revisions.findLast((r) => r.generation <= c.generation)?.id === c.base,
      )
    )
      return false;
    if (s.changes.filter((c) => c.manual && c.groups[0]?.status === "pending").length > 1)
      return false;
    if (s.historyFloor !== undefined && (s.historyFloor === 0 || s.history.length !== historyLimit))
      return false;
    let generation = s.historyFloor ?? 0;
    for (const entry of s.history) {
      if (
        (entry.first ?? entry.generation) <= generation ||
        (entry.first !== undefined && (!entry.typing || entry.first >= entry.generation)) ||
        entry.generation > s.generation
      )
        return false;
      generation = entry.generation;
    }
    const original = s.history[0]?.before ?? s.draft;
    return s.historyFloor !== undefined || jsonEqual(original, s.revisions[0]?.report);
  }, "Inconsistent document history or identity");
