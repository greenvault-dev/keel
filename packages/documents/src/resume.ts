import { z } from "zod";
import type { DocumentResult, TextRange } from "./model.ts";
import { TextRangeSchema } from "./schema.ts";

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
  pane: "report" | "chat" | "tasks" | "preview";
  mode: "editing" | "reviewing";
  selection?: TextRange;
  groupId?: string;
  filter?: string;
  focus?: string;
  reportScroll?: ScrollAnchor;
  chatScroll?: ScrollAnchor;
}> = z.strictObject({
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

/** Scope each key to one authorized reader at the storage boundary. */
export function resumeKey(key: ResumeKey): string {
  return JSON.stringify([key.taskId, key.documentId, key.revisionId]);
}
