// toolContent: what an in-process tool returned, as the content blocks a model reads.
import type { Json } from "@keel-kit/base";
import { z } from "zod";
import { absentUndefined, JsonRecordSchema } from "./schemas.ts";

type BlockNotes = {
  annotations?: { audience?: ("user" | "assistant")[]; priority?: number; lastModified?: string };
  _meta?: Record<string, Json>;
};
/** One content block of a tool's answer, as MCP defines it. Binary data travels as base64. */
export type ToolContentBlock = BlockNotes &
  (
    | { type: "text"; text: string }
    | { type: "image" | "audio"; data: string; mimeType: string }
    | {
        type: "resource";
        resource: { uri: string; mimeType?: string; _meta?: Record<string, Json> } & (
          | { text: string }
          | { blob: string }
        );
      }
    | {
        type: "resource_link";
        uri: string;
        name: string;
        title?: string;
        description?: string;
        mimeType?: string;
        size?: number;
      }
  );

const meta = { _meta: JsonRecordSchema.exactOptional() };
const notes = {
  ...meta,
  annotations: z
    .object({
      audience: z.array(z.enum(["user", "assistant"])).exactOptional(),
      priority: z.number().min(0).max(1).exactOptional(),
      lastModified: z.iso.datetime({ offset: true }).exactOptional(),
    })
    .exactOptional(),
};
const mimeType = z.string();
const resource = { ...meta, uri: z.string(), mimeType: mimeType.exactOptional() };
export const ToolContentBlockSchema: z.ZodType<ToolContentBlock> = z.discriminatedUnion("type", [
  z.object({ ...notes, type: z.literal("text"), text: z.string() }),
  z.object({ ...notes, type: z.enum(["image", "audio"]), data: z.base64(), mimeType }),
  z.object({
    ...notes,
    type: z.literal("resource"),
    resource: z.union([
      z.object({ ...resource, text: z.string() }),
      z.object({ ...resource, blob: z.base64() }),
    ]),
  }),
  z.object({
    ...notes,
    type: z.literal("resource_link"),
    uri: z.string(),
    name: z.string(),
    title: z.string().exactOptional(),
    description: z.string().exactOptional(),
    mimeType: mimeType.exactOptional(),
    size: z.number().exactOptional(),
  }),
]);
const blocks = absentUndefined(z.array(ToolContentBlockSchema));

/**
 * The one reading of `InprocToolResult.content`, for every backend and server: a list of content blocks stays
 * a list, a string is one text block, and any other JSON is one text block with its JSON text.
 */
export function toolContent(content: Json): ToolContentBlock[] {
  const parsed = blocks.safeParse(content);
  if (parsed.success) return parsed.data;
  return [{ type: "text", text: typeof content === "string" ? content : JSON.stringify(content) }];
}
