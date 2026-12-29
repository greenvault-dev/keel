import { z } from "zod";
import type { DocumentResult, Origin } from "./model.ts";
import { OriginSchema } from "./schema.ts";

export type DocumentSummary = Library["documents"][number];
export interface TaskIndex {
  list(): Promise<DocumentResult<Library>>;
}
export interface OriginResolver {
  resolve(query: OriginQuery): Promise<DocumentResult<SourceRequest>>;
}

const id = z.string().min(1);
export type Task = z.output<typeof TaskSchema>;
export const TaskSchema: z.ZodType<{
  id: string;
  title: string;
  sessionKey: string;
  documentIds: string[];
}> = z.strictObject({
  id,
  title: id,
  sessionKey: id,
  documentIds: z.array(id),
});
export type Library = z.output<typeof LibrarySchema>;
export const LibrarySchema: z.ZodType<{
  tasks: Task[];
  documents: {
    id: string;
    title: string;
    head: string;
    revisionNumber?: number;
    approved?: boolean;
    pending?: number;
  }[];
}> = z.strictObject({
  tasks: z.array(TaskSchema),
  documents: z.array(
    z.strictObject({
      id,
      title: id,
      head: id,
      revisionNumber: z.int().positive().exactOptional(),
      approved: z.boolean().exactOptional(),
      pending: z.int().nonnegative().exactOptional(),
    }),
  ),
});
/** A saved link names its revision. A proposal names its base and may identify the exact change. An
 * edit names what it changed and what is left for the author to decide, each by change group. The turn that
 * made it keeps the link with its answer, also when the event arrives late. */
export type DocumentOutput = z.output<typeof DocumentOutputSchema>;
const link = {
  type: z.literal("document.output"),
  documentId: id,
  revisionId: id,
  title: id,
  revisionNumber: z.int().positive(),
  turnId: id.exactOptional(),
};
const named = z.strictObject({ id, title: id });
export const DocumentOutputSchema: z.ZodType<
  {
    type: "document.output";
    documentId: string;
    revisionId: string;
    title: string;
    revisionNumber: number;
    turnId?: string;
  } & (
    | { kind: "saved" | "proposed"; changeId?: string }
    | {
        kind: "edited";
        changeId: string;
        applied: { id: string; title: string }[];
        suggested: { id: string; title: string }[];
      }
  )
> = z.discriminatedUnion("kind", [
  z.strictObject({ ...link, kind: z.enum(["saved", "proposed"]), changeId: id.exactOptional() }),
  z.strictObject({
    ...link,
    kind: z.literal("edited"),
    changeId: id,
    applied: z.array(named).min(1),
    suggested: z.array(named),
  }),
]);
export type SourceRequest = z.output<typeof SourceRequestSchema>;
export const SourceRequestSchema: z.ZodType<{
  origin: Origin;
  text: string;
}> = z.strictObject({
  origin: OriginSchema,
  text: z.string(),
});
export type OriginQuery = z.output<typeof OriginQuerySchema>;
export const OriginQuerySchema: z.ZodType<{
  documentId: string;
  revisionId: string;
  origin: Origin;
}> = z.strictObject({
  documentId: id,
  revisionId: id,
  origin: OriginSchema,
});
