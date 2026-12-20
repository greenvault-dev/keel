import { z } from "zod";
import type { DocumentResult, TextRange } from "./model.ts";
import { TextRangeSchema } from "./schema.ts";

export interface ResumeKey {
  taskId: string | null;
  documentId: string;
  revisionId: string | null;
}
export interface ScrollAnchor {
  id: string;
  offset: number;
}
export type ResumeState = ReportView;
export interface ReportView {
  /** Checkpoint at which the draft selection was captured. */
  generation?: number;
  revisionId?: string;
  approvedId?: string;
  pane: "report" | "chat" | "tasks" | "preview";
  mode: "editing" | "reviewing";
  selection?: TextRange;
  groupId?: string;
  filter?: string;
  focus?: string;
  reportScroll?: ScrollAnchor;
  chatScroll?: ScrollAnchor;
}
export interface ResumeStore {
  load(key: ResumeKey): Promise<DocumentResult<ResumeState | null>>;
  save(key: ResumeKey, state: ResumeState): Promise<DocumentResult<void>>;
}

const id = z.string().min(1);
const scroll = z.strictObject({ id, offset: z.number() });
export const ResumeKeySchema: z.ZodType<ResumeKey> = z.strictObject({
  taskId: id.nullable(),
  documentId: id,
  revisionId: id.nullable(),
});
export const ResumeStateSchema: z.ZodType<ResumeState> = z.strictObject({
  generation: z.number().int().nonnegative().exactOptional(),
  pane: z.enum(["report", "chat", "tasks", "preview"]),
  mode: z.enum(["editing", "reviewing"]),
  revisionId: id.exactOptional(),
  approvedId: id.exactOptional(),
  selection: TextRangeSchema.exactOptional(),
  groupId: id.exactOptional(),
  filter: z.string().exactOptional(),
  focus: id.exactOptional(),
  reportScroll: scroll.exactOptional(),
  chatScroll: scroll.exactOptional(),
});
