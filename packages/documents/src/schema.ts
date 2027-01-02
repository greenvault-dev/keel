import { jsonEqual } from "@keel-kit/base";
import { z } from "zod";
import { containsRange, historyLimit, validOffsets } from "./content.ts";
import { workbookAddress } from "./formula.ts";
import { hasSlides, presentationOf } from "./slide-blocks.ts";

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
/** Formatting and chart sources travel with the original inputs in every saved revision. */
export type WorkbookLayout = z.output<typeof WorkbookLayoutSchema>;
const address = z.string().regex(/^[A-Z]+[1-9]\d*$/);
export const WorkbookLayoutSchema: z.ZodType<{
  formats: Record<string, "percent" | "number">;
  chart?: { title: string; labels: string; values: string };
}> = z.strictObject({
  formats: z.record(address, z.enum(["percent", "number"])),
  chart: z.strictObject({ title: text, labels: id, values: id }).exactOptional(),
});
export interface SlideSource {
  documentId: string;
  revisionId: string;
  title: string;
}
/** Top left and extent in percent of the whole slide. */
export interface SlidePosition {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface SlideGraphic {
  kind: "columns" | "bars" | "capacity" | "question";
  points: { label: string; value: number }[];
}
export interface Slide {
  id: string;
  title: string;
  body: string;
  notes: string;
  /** Keep in the authoring deck only. */
  hidden?: true;
  layout: "split" | "flip" | "focus";
  compact: boolean;
  position?: SlidePosition;
  graphic: SlideGraphic;
}
export interface Presentation {
  /** Present only when the deck was derived from a saved document. */
  source?: SlideSource;
  slides: Slide[];
}
export type AudienceSlide = Omit<Slide, "notes" | "hidden">;
type SlideMetadata = Omit<Slide, "title" | "body" | "notes"> & { source?: SlideSource };
const position: z.ZodType<SlidePosition> = z
  .strictObject({
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    w: z.number().positive(),
    h: z.number().positive(),
  })
  .refine(({ x, y, w, h }) => x + w <= 100 && y + h <= 100);
const graphic: z.ZodType<SlideGraphic> = z
  .strictObject({
    kind: z.enum(["columns", "bars", "capacity", "question"]),
    points: z.array(z.strictObject({ label: text, value: z.number().nonnegative() })),
  })
  .refine(({ kind, points }) =>
    kind === "capacity" ? points.length === 2 : kind === "question" || points.length > 0,
  );
const slideFields = {
  id,
  layout: z.enum(["split", "flip", "focus"]),
  compact: z.boolean(),
  position: position.exactOptional(),
  graphic,
};
export const AudienceSlideSchema: z.ZodType<AudienceSlide> = z.strictObject({
  ...slideFields,
  title: text,
  body: text,
});
const slide: z.ZodType<SlideMetadata> = z.strictObject({
  ...slideFields,
  hidden: z.literal(true).exactOptional(),
  source: z.strictObject({ documentId: id, revisionId: id, title: text }).exactOptional(),
});
export type Block = z.output<typeof block>;
export type TextBlock = Exclude<Block, TableBlock>;
export type TableBlock = Extract<Block, { kind: "table" }>;
const block: z.ZodType<
  | (Cell & { kind: "heading" | "paragraph"; slide?: SlideMetadata })
  | { id: string; kind: "table"; workbook?: WorkbookLayout; rows: { id: string; cells: Cell[] }[] }
> = z.union([
  z
    .strictObject({ ...leaf, kind: z.enum(["paragraph", "heading"]), slide: slide.exactOptional() })
    .refine(validMarks),
  z
    .strictObject({
      kind: z.literal("table"),
      workbook: WorkbookLayoutSchema.exactOptional(),
      id,
      rows: z.array(z.strictObject({ id, cells: z.array(cell).min(1) })).min(1),
    })
    .refine(
      (t) => t.rows.every((r) => r.cells.length === t.rows[0]?.cells.length),
      "A table must be rectangular",
    )
    .refine(
      (t) =>
        !t.workbook ||
        t.rows.every((row, r) => row.cells.every((entry, c) => entry.id === workbookAddress(r, c))),
      "Workbook cells must use their position as their address",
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
  }, "Repeated content identifier")
  .refine(
    (report) => !hasSlides(report) || presentationOf(report) !== undefined,
    "Invalid slide sequence",
  );
export type CommentMapping = Pick<Comment, "id" | "range">;
const mapping = { id, range: TextRangeSchema.nullable() };
const mappings = z.array(z.strictObject(mapping)).exactOptional();
const resolved = z.literal(true).exactOptional();
export type Comment = z.output<typeof CommentSchema>;
export const CommentSchema: z.ZodType<{
  id: string;
  text: string;
  range: TextRange | null;
  /** Dealt with. It keeps its place and no longer counts as open. */
  resolved?: true;
}> = z.strictObject({ ...mapping, text: text.min(1), resolved });
export type Replacement = z.output<typeof ReplacementSchema>;
const replacement = { before: text, after: text, marks: z.array(mark).exactOptional() };
const validEdit = (e: Omit<Replacement, "range"> & { range: { from: number; to: number } }) =>
  e.range.to - e.range.from === e.before.length &&
  (!e.marks || validMarks({ text: e.after, marks: e.marks }));
export const ReplacementSchema: z.ZodType<{
  range: TextRange;
  before: string;
  after: string;
  marks?: Mark[];
}> = z.strictObject({ ...replacement, range: TextRangeSchema }).refine(validEdit);
const edits = z.array(ReplacementSchema);
/** Where one edit applies now. `was` keeps the text of the block from before the place was typed over,
 * so that the edit can find it again. */
export type ChangeTarget = z.output<typeof target>;
const target: z.ZodType<{
  id: string;
  from: number;
  to: number;
  backward?: boolean;
  was?: { text: string; marks: Mark[] };
}> = z
  .strictObject({
    id,
    from: offset,
    to: offset,
    backward: z.boolean().exactOptional(),
    was: z
      .strictObject({ text, marks: z.array(mark) })
      .refine(validMarks)
      .exactOptional(),
  })
  .refine((t) => ordered(t) && (!t.was || validOffsets(t.was.text, t)));
/** What lost its place to a change: a comment, or the undo of an earlier change. */
export type Detached = z.output<typeof displaced>;
const displaced: z.ZodType<
  | { comment: string; range: ChangeTarget }
  | { change: string; inverse: (Omit<Replacement, "range"> & { range: ChangeTarget })[] }
> = z.union([
  z.strictObject({ comment: id, range: target }),
  z.strictObject({
    change: id,
    inverse: z.array(z.strictObject({ ...replacement, range: target }).refine(validEdit)).min(1),
  }),
]);
const structure = z.strictObject({ before: ReportSchema, after: ReportSchema });
const words = z.array(z.strictObject({ before: text, after: text })).exactOptional();
const basis = z.array(z.strictObject({ id, text })).exactOptional();
/** A cell or a sentence that a change with `restsOn` worked out. It stays the same place whoever writes in it. */
export type WorkedPlace = z.output<typeof workedPlace>;
const workedPlace: z.ZodType<{
  id: string;
  /** Where a sentence stands in its paragraph, or null once it is gone. A cell has none, because it counts whole. */
  sentence?: { from: number; to: number } | null;
  /** The rest of the same place after a paragraph break. One answer covers all its parts. */
  continuation?: TextRange[];
  /** Where a sentence stood that is gone. The next new one there is the same place. The range is empty, or holds what was
   * typed there and is no sentence yet. Without it the line is gone too, and the spot is below the block `id`. */
  spot?: { from: number; to: number };
  /** How a sentence read that is gone. It is the same place again once these words come back, also when another sentence
   * stands in its place meanwhile. */
  words?: string;
  /** How the first one read, once the one that took its place is gone too. */
  first?: string;
  /** The numbers behind it, by their digest, when another sentence took its spot. Until they change or somebody answers,
   * all that is written there belongs to it. */
  open?: string;
  /** The generation in which the change wrote it. Where several changes wrote one place, it belongs to the latest. */
  since: number;
  /** What it held, each with a digest of the numbers behind it that it was written or confirmed for. The digest is empty
   * where nobody said that it fits. For a cell this is its numbers. For sentences it is the numbers in each of them, or a
   * short name for the words of one without a number. "gone" stands for a deleted sentence. The latest comes last. */
  fits: { numbers: string; behind: string }[];
}> = z.strictObject({
  id,
  sentence: z.strictObject({ from: offset, to: offset }).refine(ordered).nullable().exactOptional(),
  continuation: z.array(TextRangeSchema).min(1).exactOptional(),
  spot: z.strictObject({ from: offset, to: offset }).refine(ordered).exactOptional(),
  words: text.exactOptional(),
  first: text.exactOptional(),
  open: text.exactOptional(),
  since: offset,
  fits: z.array(z.strictObject({ numbers: text, behind: text })),
});
export type ChangeGroup = z.output<typeof ChangeGroupSchema>;
export const ChangeGroupSchema: z.ZodType<{
  id: string;
  title: string;
  edits: Replacement[];
  /** Each edit in whole words, when some of them are only a part of a word or number. */
  words?: { before: string; after: string }[];
  /** It went into the draft at once, and nobody was asked. */
  direct?: true;
  /** What somebody read each time they confirmed a change without `restsOn`. */
  confirmed?: string[][];
  /** Active author decisions, with the generation a running task must respect. */
  answers?: { reading: string; generation: number; index: number }[];
  dependsOn?: string[];
  /** The blocks and cells whose text this change was worked out from. A table stands for all of its cells, also
   * for rows that come later. What the change writes itself counts only if it is named here: a figure that was
   * given, and not a total that follows from it. */
  restsOn?: string[];
  /** How those texts read when the change was written, with the changes it depends on. The engine records it. */
  basis?: { id: string; text: string }[];
  /** How they read when the change was undone. It can go in again while they read like that. */
  seen?: { id: string; text: string }[];
  /** The places of a change with `restsOn`, since it went into the draft. The engine records them. */
  places?: WorkedPlace[];
  /** Generation used after explicitly choosing a new target. */
  retargetedAt?: number;
  /** Where a change that is not in the draft belongs. Null means that this is unknown and the author must
   * choose. */
  targets?: ChangeTarget[] | null;
  /** What undo puts back. Null records an overlapping edit. Empty means that the author had already
   * typed this change. */
  inverse?: Replacement[] | null;
  /** What lost its place when this was applied, or undone. The step back gives it its place again where it can. */
  detached?: Detached[];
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
    words,
    direct: z.literal(true).exactOptional(),
    confirmed: z.array(z.array(text)).exactOptional(),
    answers: z
      .array(z.strictObject({ reading: id, generation: offset, index: offset }))
      .exactOptional(),
    dependsOn: z.array(id).exactOptional(),
    restsOn: z.array(id).min(1).exactOptional(),
    basis,
    seen: basis,
    places: z.array(workedPlace).exactOptional(),
    // An earlier form of `places`. A state that still has it loads, and nothing reads it.
    anew: z.array(offset).exactOptional(),
    retargetedAt: offset.exactOptional(),
    targets: z.array(target).min(1).nullable().exactOptional(),
    inverse: edits.nullable().exactOptional(),
    detached: z.array(displaced).exactOptional(),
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

// Every comment and change is saved whole, with its coordinates in exactly this report, so that restoring
// gives back the wording and the decision as they stood. A comment without `text`, a revision without
// `closed` and a pending change with only its targets are accepted too.
const locations: z.ZodType<{
  comments: (CommentMapping & Partial<Pick<Comment, "text" | "resolved">>)[];
  accepted: ChangeGroup[];
  pending: (ChangeGroup | { id: string; generation: number; targets: TextRange[] })[];
  closed?: ChangeGroup[];
}> = z.strictObject({
  comments: z.array(z.strictObject({ ...mapping, text: text.min(1).exactOptional(), resolved })),
  accepted: z.array(ChangeGroupSchema),
  pending: z.array(
    z.union([
      ChangeGroupSchema,
      z.strictObject({ id, generation: offset, targets: z.array(TextRangeSchema).min(1) }),
    ]),
  ),
  closed: z.array(ChangeGroupSchema).exactOptional(),
});

/** Milliseconds since 1970. The caller of an operation gives it. */
const at = z.int().nonnegative().exactOptional();
/** Why a revision exists: the author saved it, it keeps the draft from before another revision was restored, or it
 * holds the report as a task left it. `origin` is the turn of the task that ended, in the task's own conversation. */
export type RevisionReason = z.output<typeof reason>;
const reason: z.ZodType<
  { kind: "saved" } | { kind: "kept"; before: string } | { kind: "result"; origin: Origin }
> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("saved") }),
  z.strictObject({ kind: z.literal("kept"), before: id }),
  z.strictObject({ kind: z.literal("result"), origin: OriginSchema }),
]);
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
  at?: number;
  reason?: RevisionReason;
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
  at,
  reason: reason.exactOptional(),
  locations: locations.exactOptional(),
});
/** Whether a revision is the result of a task. It stands beside the saved ones: it has no number, is never the head, and
 * no change is based on it. */
export const isResult = (revision: Pick<Revision, "reason">): boolean =>
  revision.reason?.kind === "result";
/** The saved revision that a change of this generation is based on. */
export const baseAt = (revisions: readonly Revision[], generation: number): Revision | undefined =>
  revisions.findLast((r) => !isResult(r) && r.generation <= generation);
/** The draft as it read at one moment. */
export interface Baseline {
  generation: number;
  report: Report;
}
export const BaselineSchema: z.ZodType<Baseline> = z.strictObject({
  generation: offset,
  report: ReportSchema,
});
export type DocumentCommand = z.output<typeof DocumentCommandSchema>;
export const DocumentCommandSchema: z.ZodType<
  | {
      kind: "edit";
      report: Report;
      mappings?: CommentMapping[];
      /** For an edit that takes typing back: the applied changes that the typing had made impossible to undo,
       * and what their undo puts into the new text. An entry whose words do not stand there is left out. */
      returns?: { groupId: string; inverse: Replacement[] }[];
    }
  | {
      kind: "save";
      revisionId: string;
      at?: number;
      /** Keep the report as the result of a task, for the turn that ended. The saved head stays. Where a revision
       * holds this report already, none is added, and `resultRevision` finds that one. */
      result?: Origin;
    }
  | { kind: "approve"; revisionId: string; copyId: string; at?: number }
  | {
      kind: "restore";
      revisionId: string;
      replaceDraft?: boolean;
      recoveryRevisionId?: string;
      at?: number;
    }
  | { kind: "propose"; change: ChangeSet }
  | {
      kind: "apply";
      change: ChangeSet;
      /** The draft when the work began that this change belongs to. What the author wrote after that is never
       * replaced, also if the change was written for it: such a group stays a suggestion. */
      since?: Baseline;
    }
  | { kind: "configure"; suggestOnly: boolean }
  | { kind: "suggest"; id: string; title: string; report: Report; mappings?: CommentMapping[] }
  | {
      kind: "accept";
      groupId: string;
      mappings?: CommentMapping[];
      /** Write the change for the text as it reads now, and apply it in the same step. */
      retarget?: true;
    }
  | {
      kind: "retarget";
      groupId: string;
      /** Leave them out to have the change written for the text as it reads now. */
      edits?: Replacement[];
    }
  | { kind: "reject"; groupId: string }
  /** Take changes or rejections back, all of them or none. A suggestion waits for a decision again. */
  | { kind: "undo"; groupId: string | string[]; mappings?: CommentMapping[] }
  /** Make them again, all of them or none. */
  | { kind: "redo"; groupId: string | string[]; mappings?: CommentMapping[] }
  /** The statements of these changes fit the values they rest on, as both read now. */
  | {
      kind: "confirm";
      /** Automatic checks do not represent the author's decision. */
      by?: "assistant";
      groupIds: string[];
      /** Only the places with these readings, as `claimPlaces` gives them. Leave them out for all places. */
      readings?: string[];
    }
  | { kind: "reopen"; groupIds: string[]; readings: string[] }
  | { kind: "comment"; comment: Comment }
  | { kind: "reattach"; commentId: string; range: TextRange | null }
  | { kind: "edit-comment"; commentId: string; text: string }
  | { kind: "resolve-comment"; commentId: string; resolved: boolean }
  | { kind: "delete-comment"; commentId: string }
> = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("edit"),
    report: ReportSchema,
    mappings,
    returns: z.array(z.strictObject({ groupId: id, inverse: edits.min(1) })).exactOptional(),
  }),
  z.strictObject({
    kind: z.literal("save"),
    revisionId: id,
    at,
    result: OriginSchema.exactOptional(),
  }),
  z.strictObject({ kind: z.literal("approve"), revisionId: id, copyId: id, at }),
  z.strictObject({
    kind: z.literal("restore"),
    revisionId: id,
    replaceDraft: z.boolean().exactOptional(),
    recoveryRevisionId: id.exactOptional(),
    at,
  }),
  z.strictObject({ kind: z.literal("propose"), change: ChangeSetSchema }),
  z.strictObject({
    kind: z.literal("apply"),
    change: ChangeSetSchema,
    since: BaselineSchema.exactOptional(),
  }),
  z.strictObject({ kind: z.literal("configure"), suggestOnly: z.boolean() }),
  z.strictObject({ kind: z.literal("suggest"), id, title: id, report: ReportSchema, mappings }),
  z.strictObject({
    kind: z.literal("accept"),
    groupId: id,
    mappings,
    retarget: z.literal(true).exactOptional(),
  }),
  z.strictObject({ kind: z.literal("retarget"), groupId: id, edits: edits.min(1).exactOptional() }),
  z.strictObject({ kind: z.literal("reject"), groupId: id }),
  z.strictObject({
    kind: z.enum(["undo", "redo"]),
    groupId: z.union([id, z.array(id).min(1)]),
    mappings,
  }),
  z.strictObject({
    kind: z.literal("confirm"),
    by: z.literal("assistant").exactOptional(),
    groupIds: z.array(id).min(1),
    readings: z.array(id).min(1).exactOptional(),
  }),
  z.strictObject({
    kind: z.literal("reopen"),
    groupIds: z.array(id).min(1),
    readings: z.array(id).min(1),
  }),
  z.strictObject({ kind: z.literal("comment"), comment: CommentSchema }),
  z.strictObject({ kind: z.literal("reattach"), commentId: id, range: TextRangeSchema.nullable() }),
  z.strictObject({ kind: z.literal("edit-comment"), commentId: id, text: text.min(1) }),
  z.strictObject({ kind: z.literal("resolve-comment"), commentId: id, resolved: z.boolean() }),
  z.strictObject({ kind: z.literal("delete-comment"), commentId: id }),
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
/** What a change may carry in its present status. */
function consistent(group: ChangeGroup): boolean {
  const { status, targets, inverse, direct } = group;
  const shaped = group.structure !== undefined;
  return (
    (targets === undefined ||
      (status !== "accepted" &&
        !shaped &&
        (targets === null || targets.length === group.edits.length))) &&
    (inverse === undefined || (status === "accepted" && (!shaped || inverse?.length === 0))) &&
    (direct === undefined || status === "accepted" || status === "undone") &&
    (group.words === undefined || group.words.length === group.edits.length)
  );
}
/** A target whose text was typed over refers to that earlier text and not to the report. */
const placed = ({ targets }: { targets?: ChangeTarget[] | null }, report: Report) =>
  !targets?.some((t) => !t.was && !containsRange(report, t));
const unique = (values: { id: string }[]) =>
  new Set(values.map((value) => value.id)).size === values.length;

export type ApprovedCopy = z.output<typeof approvedCopy>;
const approvedCopy: z.ZodType<{
  rendition: { format: "html"; version: 1; title: string };
  id: string;
  revisionId: string;
  report: Report;
  at?: number;
}> = z.strictObject({
  id,
  revisionId: id,
  report: ReportSchema,
  at,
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
  /** An edit on the author's behalf waits as a suggestion instead of changing the draft. */
  suggestOnly?: true;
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
    suggestOnly: z.literal(true).exactOptional(),
  })
  .refine((s) => {
    const revisions = new Map(s.revisions.map((r) => [r.id, r]));
    if (
      !unique(s.revisions) ||
      baseAt(s.revisions, s.generation)?.id !== s.head ||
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
      !s.approved.every(({ revisionId, report }) => {
        const revision = revisions.get(revisionId);
        return revision && !isResult(revision) && jsonEqual(revision.report, report);
      })
    )
      return false;
    if (!unique(s.comments) || s.comments.some((c) => c.range && !containsRange(s.draft, c.range)))
      return false;
    const groups = changeGroups(s);
    if (!unique(s.changes) || !unique(groups)) return false;
    for (const revision of s.revisions) {
      if (revision.reason?.kind === "kept" && !revisions.has(revision.reason.before)) return false;
      if (!revision.locations) continue;
      const { comments, pending, accepted, closed = [] } = revision.locations;
      if (
        !unique(comments) ||
        !unique([...pending, ...accepted, ...closed]) ||
        comments.some((c) => c.range && !containsRange(revision.report, c.range)) ||
        pending.some(
          (p) =>
            !placed(p, revision.report) ||
            ("status" in p
              ? p.status !== "pending" || !consistent(p)
              : p.generation > revision.generation),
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
        ) ||
        closed.some(
          (g) =>
            (g.status !== "rejected" && g.status !== "undone") ||
            !consistent(g) ||
            !placed(g, revision.report),
        )
      )
        return false;
    }
    if (!groups.every(consistent)) return false;
    if (
      !s.changes.every(
        (c) =>
          c.documentId === s.id &&
          c.generation <= s.generation &&
          baseAt(s.revisions, c.generation)?.id === c.base,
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
