import { jsonEqual } from "@keel-kit/base";
import { z } from "zod";
import { containsRange, validOffsets } from "./content.ts";
import type {
  Block,
  Cell,
  ChangeGroup,
  ChangeSet,
  Comment,
  DocumentCommand,
  DocumentOperation,
  DocumentState,
  Mark,
  Origin,
  Replacement,
  Report,
  Revision,
  TextRange,
} from "./model.ts";

const id = z.string().min(1);
const offset = z.int().nonnegative();
const text = z.string().refine((s) => s.isWellFormed(), "Expected well-formed Unicode text");
const ordered = (v: { from: number; to: number }) => v.from <= v.to;
export const TextRangeSchema: z.ZodType<TextRange> = z
  .strictObject({ id, from: offset, to: offset, backward: z.boolean().exactOptional() })
  .refine(ordered);
export const OriginSchema: z.ZodType<Origin> = z.strictObject({
  sessionKey: id,
  turnId: id,
  itemId: id,
});
const mark: z.ZodType<Mark> = z
  .strictObject({ kind: z.enum(["strong", "em"]), from: offset, to: offset })
  .refine((v) => v.from < v.to);
const leaf = { id, text, marks: z.array(mark) };
const validMarks = (v: Pick<Cell, "marks" | "text">) =>
  v.marks.every((m) => validOffsets(v.text, m));

const cell = z.strictObject(leaf).refine(validMarks);
const block: z.ZodType<Block> = z.union([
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
export const ReportSchema: z.ZodType<Report> = z
  .strictObject({ blocks: z.array(block).min(1) })
  .refine((report) => {
    const ids = report.blocks.flatMap((b) =>
      b.kind === "table"
        ? [b.id, ...b.rows.flatMap((r) => [r.id, ...r.cells.map((c) => c.id)])]
        : [b.id],
    );
    return new Set(ids).size === ids.length;
  }, "Repeated content identifier");
const mapping = { id, range: TextRangeSchema.nullable() };
const mappings = z.array(z.strictObject(mapping)).exactOptional();
export const CommentSchema: z.ZodType<Comment> = z.strictObject({ ...mapping, text: text.min(1) });
export const ReplacementSchema: z.ZodType<Replacement> = z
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
export const ChangeGroupSchema: z.ZodType<ChangeGroup> = z
  .strictObject({
    id,
    title: id,
    edits,
    dependsOn: z.array(id).exactOptional(),
    retargetedAt: offset.exactOptional(),
    affects: z.array(id).exactOptional(),
    structure: structure.exactOptional(),
    status: z.enum(["pending", "accepted", "rejected", "undone"]),
  })
  .refine((g) => g.edits.length > 0 || g.structure !== undefined);
export const ChangeSetSchema: z.ZodType<ChangeSet> = z.strictObject({
  id,
  documentId: id,
  base: id,
  generation: offset,
  origin: OriginSchema.exactOptional(),
  manual: z.literal(true).exactOptional(),
  mappings,
  groups: z.array(ChangeGroupSchema).min(1),
});
export const RevisionSchema: z.ZodType<Revision> = z.strictObject({
  id,
  generation: offset,
  author: id,
  parents: z.array(id),
  report: ReportSchema,
  origins: z.array(OriginSchema),
  groupIds: z.array(id),
  conflicts: z.array(id),
});
export const DocumentCommandSchema: z.ZodType<DocumentCommand> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("edit"), report: ReportSchema, mappings }),
  z.strictObject({ kind: z.literal("save"), revisionId: id }),
  z.strictObject({ kind: z.literal("approve"), revisionId: id, copyId: id }),
  z.strictObject({
    kind: z.literal("restore"),
    revisionId: id,
    replaceDraft: z.boolean().exactOptional(),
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
export const DocumentOperationSchema: z.ZodType<DocumentOperation> = z.strictObject({
  id,
  documentId: id,
  head: id,
  generation: offset,
  command: DocumentCommandSchema,
});
const unique = (values: { id: string }[]) =>
  new Set(values.map((value) => value.id)).size === values.length;

export const DocumentStateSchema: z.ZodType<DocumentState> = z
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
    approved: z.array(z.strictObject({ id, revisionId: id, report: ReportSchema })),
    changes: z.array(ChangeSetSchema),
    history: z.array(
      structure.extend({
        generation: offset,
        groupId: id.exactOptional(),
        edits: edits.exactOptional(),
        inverse: edits.exactOptional(),
      }),
    ),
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
    if (!unique(s.changes) || !unique(s.changes.flatMap((c) => c.groups))) return false;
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
    let report = s.revisions[0]?.report;
    let generation = 0;
    for (const entry of s.history) {
      if (
        !jsonEqual(report, entry.before) ||
        entry.generation <= generation ||
        entry.generation > s.generation
      )
        return false;
      report = entry.after;
      generation = entry.generation;
    }
    return jsonEqual(report, s.draft);
  }, "Inconsistent document history or identity");
