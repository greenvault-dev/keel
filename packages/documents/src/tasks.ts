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
  documents: { id: string; title: string; head: string }[];
}> = z.strictObject({
  tasks: z.array(TaskSchema),
  documents: z.array(z.strictObject({ id, title: id, head: id })),
});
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
