import { z } from "zod";
import type { DocumentResult, DocumentState, Report, TextRange } from "./model.ts";
import {
  type DocumentCommand,
  DocumentCommandSchema,
  type DocumentOperation,
  DocumentOperationSchema,
  DocumentStateSchema,
  ReportSchema,
  TextRangeSchema,
} from "./schema.ts";

export type ScrollAnchor = z.output<typeof scroll>;
export type ReportView = ResumeState;
export interface ResumeStore {
  load(key: ResumeKey): Promise<DocumentResult<ResumeState | null>>;
  save(key: ResumeKey, state: ResumeState): Promise<DocumentResult<void>>;
}

const id = z.string().min(1);
const scroll: z.ZodType<{ id: string; offset: number }> = z.strictObject({
  id,
  offset: z.number(),
});
export type ResumeKey = z.output<typeof ResumeKeySchema>;
export const ResumeKeySchema: z.ZodType<{
  taskId: string | null;
  documentId: string;
  revisionId: string | null;
}> = z.strictObject({
  taskId: id.nullable(),
  documentId: id,
  revisionId: id.nullable(),
});
export type ResumeState = z.output<typeof ResumeStateSchema>;
export const ResumeStateSchema: z.ZodType<{
  /** Checkpoint at which the draft selection was captured. */
  generation?: number;
  revisionId?: string;
  approvedId?: string;
  /** The embedding surface owns its pane identifiers and fallback. */
  pane: string;
  mode: "editing" | "reviewing";
  selection?: TextRange;
  /** One cell or a rectangular range in a workbook. */
  cells?: string;
  /** Rehearsal is transient. Return to the last authoring view. */
  slideId?: string;
  slideView?: "slides" | "outline" | "edit" | "review";
  groupId?: string;
  filter?: string;
  focus?: string;
  reportScroll?: ScrollAnchor;
  chatScroll?: ScrollAnchor;
}> = z.strictObject({
  generation: z.number().int().nonnegative().exactOptional(),
  pane: id,
  mode: z.enum(["editing", "reviewing"]),
  revisionId: id.exactOptional(),
  approvedId: id.exactOptional(),
  selection: TextRangeSchema.exactOptional(),
  cells: id.exactOptional(),
  slideId: id.exactOptional(),
  slideView: z.enum(["slides", "outline", "edit", "review"]).exactOptional(),
  groupId: id.exactOptional(),
  filter: z.string().exactOptional(),
  focus: id.exactOptional(),
  reportScroll: scroll.exactOptional(),
  chatScroll: scroll.exactOptional(),
});

/** Scope each key to one authorized reader at the storage boundary. */
export function resumeKey(key: ResumeKey): string {
  return JSON.stringify([key.taskId, key.documentId, key.revisionId]);
}

/** Text that could not be stored, with the document it was written for. */
export type UnsavedDraft = z.output<typeof UnsavedDraftSchema>;
export const UnsavedDraftSchema: z.ZodType<{
  state: DocumentState;
  /** What waits to be sent, in order. `local` is the author's whole text where a write suggests it. */
  writes: { operation: DocumentOperation; local?: Report }[];
  /** Typing that did not fit the document. */
  rejected?: DocumentCommand;
}> = z.strictObject({
  state: DocumentStateSchema,
  writes: z.array(
    z.strictObject({ operation: DocumentOperationSchema, local: ReportSchema.exactOptional() }),
  ),
  rejected: DocumentCommandSchema.exactOptional(),
});
/** Keeps such text across a reload of the page. Use a place that belongs to one window and one principal. Null
 * clears it. */
export interface UnsavedStore {
  load(documentId: string): Promise<UnsavedDraft | undefined>;
  save(documentId: string, draft: UnsavedDraft | null): void;
}
