// toolContent: what an in-process tool returned, as the content blocks a model reads.
import type { Json, JsonObject } from "@keel-kit/base";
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
const binary = { data: z.base64(), mimeType };
const resource = { ...meta, uri: z.string(), mimeType: mimeType.exactOptional() };
const forms = z.discriminatedUnion("type", [
  z.object({ ...notes, type: z.literal("text"), text: z.string() }),
  z.object({ ...notes, type: z.literal("image"), ...binary }),
  z.object({ ...notes, type: z.literal("audio"), ...binary }),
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
export const ToolContentBlockSchema: z.ZodType<ToolContentBlock> = forms;
const block = absentUndefined(ToolContentBlockSchema);
const types: ReadonlySet<unknown> = new Set(forms.options.map((form) => form.shape.type.value));
const isRecord = (v: Json | undefined): v is JsonObject =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isBlock = (v: Json) => isRecord(v) && types.has(v["type"]);

/** Base64 as it was meant: out of a data URL, without line breaks, with its padding. */
function cleanBase64(data: string): string {
  const bare = data.replace(/^\s*data:[^,]*;base64,/iu, "").replace(/\s+/gu, "");
  return bare.padEnd(Math.ceil(bare.length / 4) * 4, "=");
}
function clean(value: Json): Json {
  if (!isRecord(value)) return value;
  const { data, resource: held } = value;
  if (typeof data === "string") return { ...value, data: cleanBase64(data) };
  if (isRecord(held) && typeof held["blob"] === "string")
    return { ...value, resource: { ...held, blob: cleanBase64(held["blob"]) } };
  return value;
}
/**
 * A block as text for a model that cannot take it. Its binary data would only fill the context. A tool's own row
 * can look like a block, so a short `data` without a media type stays.
 */
export function blockText(value: Json): string {
  if (!isRecord(value)) return JSON.stringify(value);
  const { type, data, mimeType: media, resource: held } = value;
  const isMedia = type === "image" || type === "audio";
  if (isMedia && typeof data === "string" && (typeof media === "string" || data.length > 200))
    return JSON.stringify({ ...value, data: "left out" });
  if (type === "resource" && isRecord(held) && typeof held["blob"] === "string")
    return JSON.stringify({ ...value, resource: { ...held, blob: "left out" } });
  return JSON.stringify(value);
}

const text = (value: string): ToolContentBlock => ({ type: "text", text: value });

/**
 * The one reading of `InprocToolResult.content`, for every backend and server: a string is one text block, a
 * list with content blocks stays a list, and any other JSON is one text block with its JSON text. Each block
 * of a list counts by itself. One that is not valid becomes a text without its binary data.
 */
export function toolContent(content: Json): ToolContentBlock[] {
  if (!Array.isArray(content) || (content.length > 0 && !content.some(isBlock)))
    return [text(typeof content === "string" ? content : JSON.stringify(content))];
  return content.map((raw) => {
    const parsed = block.safeParse(clean(raw));
    if (parsed.success) return parsed.data;
    return text(typeof raw === "string" ? raw : blockText(raw));
  });
}
