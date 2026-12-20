import {
  DocumentOperationSchema,
  OriginQuerySchema,
  ResumeKeySchema,
  ResumeStateSchema,
} from "@keel-kit/documents";
import { z } from "zod";

export const endpoint = "/__workspace/";
export const SettingsSchema = z.strictObject({ readonly: z.boolean(), hideSource: z.boolean() });
export type ExampleSettings = z.infer<typeof SettingsSchema>;
export const defaults: ExampleSettings = { readonly: false, hideSource: false };
export const StatusSchema = z.object({
  scope: z.string(),
  settings: SettingsSchema,
  updates: z.record(z.string(), z.number()),
});
export const OutputSchema = z.strictObject({
  type: z.literal("document.output"),
  documentId: z.string(),
  revisionId: z.string(),
  title: z.string(),
  kind: z.enum(["saved", "proposed"]),
});
const documentId = z.string().min(1);
export const RequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("create"), title: z.string().trim().min(1).max(120) }),
  z.strictObject({ op: z.literal("status") }),
  z.strictObject({ op: z.literal("setting"), name: SettingsSchema.keyof(), value: z.boolean() }),
  z.strictObject({ op: z.literal("interruptSave") }),
  z.strictObject({ op: z.literal("failPanel") }),
  z.strictObject({ op: z.literal("stale"), documentId }),
  z.strictObject({ op: z.literal("load"), documentId }),
  z.strictObject({ op: z.literal("apply"), operation: DocumentOperationSchema }),
  z.strictObject({ op: z.literal("resolve"), query: OriginQuerySchema }),
  z.strictObject({ op: z.literal("resume"), key: ResumeKeySchema }),
  z.strictObject({ op: z.literal("remember"), key: ResumeKeySchema, state: ResumeStateSchema }),
]);
export type ExampleRequest = z.infer<typeof RequestSchema>;
