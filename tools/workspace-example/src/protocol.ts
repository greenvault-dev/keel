import type { Part } from "@keel-kit/agent-contract";
import type { Transcript } from "@keel-kit/agent-contract/transcript";
import { standardModes } from "@keel-kit/agent-sessions";
import { ThreadFactsSchema } from "@keel-kit/chat-state/threads";
import {
  DocumentDeltaSchema,
  DocumentOperationSchema,
  type DocumentState,
  DocumentTraceSchema,
  exportFormats,
  OriginQuerySchema,
  ResumeKeySchema,
  ResumeStateSchema,
} from "@keel-kit/documents";
import { z } from "zod";

/** The server follows these modes, and the chat shows them before its session has started. */
export const standard = standardModes({ full: true });
const id = z.string().min(1);
/** The open document, the tab that can flush its draft and the selected cells or slide. */
export const messageSchema = z.object({
  documentId: id,
  tabId: id.exactOptional(),
  selection: z.string().max(64).exactOptional(),
});
export const endpoint = "/__workspace/";
export const SettingsSchema = z.strictObject({
  readonly: z.boolean(),
  hideSource: z.boolean(),
  /** Every task may use only so much and then waits for somebody. */
  limit: z.boolean().default(false),
});
export type ExampleSettings = z.infer<typeof SettingsSchema>;
export const defaults: ExampleSettings = { readonly: false, hideSource: false, limit: false };
const ConversationSchema = ThreadFactsSchema.and(
  z.object({
    key: z.string(),
    title: z.string(),
    updatedAt: z.number(),
    /** How many there are, so that a tab knows whether there are new ones. */
    answers: z.number(),
    /** The report that a message is about when its chat is not open. */
    documentId: z.string(),
    /** A task that a chat started, and that asks before it sends. */
    asks: z.boolean(),
    correcting: z.literal(true).exactOptional(),
    /** Whom a started task has sent the report to last. Null where it was to send it and has not. */
    sent: z.string().nullable().exactOptional(),
    /** How much of the limit is used, from 0 to 1. Absent without a limit. */
    used: z.number().exactOptional(),
  }),
);
export type Conversation = z.infer<typeof ConversationSchema>;
export const answersIn = ({ turns, openTurn }: Transcript): number =>
  turns.size - (openTurn === undefined ? 0 : 1);
export const textOf = (parts: readonly Part[] = []): string =>
  parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
export const StatusSchema = z.object({
  scope: z.string(),
  links: z.array(z.string()),
  settings: SettingsSchema,
  threads: z.array(ConversationSchema),
  /** The generation of every draft, so that a tab learns what another one wrote. */
  generations: z.record(z.string(), z.number()),
  /** Drafts this tab must finish storing before the host may send them automatically. */
  saves: z.array(z.strictObject({ requestId: id, documentId: id })),
});
/** The longest name a task or a document can have. */
export const NAME_LIMIT = 120;
const title = z.string().trim().min(1).max(NAME_LIMIT);
// Only a candidate editing command crosses this boundary. Document state stays server-owned.
export const checkpointBase = (state: DocumentState) => ({ kind: "edit", report: state.draft });
const CheckpointSchema = z.strictObject({
  id,
  documentId: id,
  generation: z.int().nonnegative(),
  head: id,
  delta: DocumentDeltaSchema,
});
export type Checkpoint = z.output<typeof CheckpointSchema>;
/** What the page cannot know by itself: a report without a name is called after its first words. */
export const AckSchema = z.strictObject({
  generation: z.int().nonnegative(),
  head: id,
  title,
});
/** A review answers only for these exact inputs, even if a different tab edits either side. */
export const TraceSnapshotSchema = z.strictObject({
  trace: DocumentTraceSchema,
  sourceGeneration: z.int().nonnegative(),
  reportGeneration: z.int().nonnegative(),
});
export type TraceSnapshot = z.infer<typeof TraceSnapshotSchema>;
const basis = {
  operationId: id,
  sourceGeneration: z.int().nonnegative(),
  reportGeneration: z.int().nonnegative(),
};
export const TraceActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...basis,
    kind: z.literal("undo"),
    documentId: id,
    generation: z.int().nonnegative(),
  }),
  z.strictObject({
    ...basis,
    kind: z.literal("insert"),
    range: id.max(64),
    mode: z.enum(["link", "copy"]),
  }),
  z.strictObject({
    ...basis,
    kind: z.literal("refresh"),
    documentId: id,
    generation: z.int().nonnegative(),
    ids: z.array(id).min(1),
  }),
]);
export type TraceAction = z.infer<typeof TraceActionSchema>;
const exportTarget = {
  documentId: id,
  revisionId: id.exactOptional(),
  approvedId: id.exactOptional(),
  generation: z.int().nonnegative(),
};
export const ExportPolicySchema = z.strictObject({
  linked: z.boolean(),
  privateBlocks: z.array(id),
});
export const RequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("exportPolicy"), ...exportTarget }),
  z.strictObject({
    op: z.literal("file"),
    ...exportTarget,
    format: z.enum(exportFormats),
    locale: z.enum(["en", "de"]),
  }),
  z.strictObject({ op: z.literal("trace"), documentId: id, range: id.max(64) }),
  z.strictObject({ op: z.literal("updateLinks"), action: TraceActionSchema }),
  z.strictObject({ op: z.literal("create"), title }),
  z.strictObject({
    op: z.literal("standalone"),
    operationId: id,
    topic: title,
    locale: z.enum(["en", "de"]),
  }),
  z.strictObject({ op: z.literal("present"), operationId: id, documentId: id, revisionId: id }),
  z.strictObject({
    op: z.literal("rename"),
    target: z.enum(["task", "document"]),
    id,
    title,
  }),
  z.strictObject({ op: z.literal("status"), tabId: id.exactOptional() }),
  z.strictObject({ op: z.literal("stored"), tabId: id, requestId: id, success: z.boolean() }),
  z.strictObject({ op: z.literal("setting"), name: SettingsSchema.keyof(), value: z.boolean() }),
  z.strictObject({ op: z.literal("raise"), key: id }),
  z.strictObject({ op: z.literal("interruptSave") }),
  z.strictObject({ op: z.literal("failPanel") }),
  z.strictObject({ op: z.literal("stale"), documentId: id }),
  z.strictObject({ op: z.literal("load"), documentId: id }),
  z.strictObject({ op: z.literal("checkpoint"), checkpoint: CheckpointSchema }),
  z.strictObject({ op: z.literal("apply"), operation: DocumentOperationSchema }),
  z.strictObject({ op: z.literal("resolve"), query: OriginQuerySchema }),
  z.strictObject({ op: z.literal("resume"), key: ResumeKeySchema }),
  z.strictObject({ op: z.literal("remember"), key: ResumeKeySchema, state: ResumeStateSchema }),
]);
export type ExampleRequest = z.infer<typeof RequestSchema>;
