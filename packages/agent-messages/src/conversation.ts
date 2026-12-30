// The stored rows of a conversation and what the Messages API wants of them. Not exported from any subpath.
import type { Json, JsonObject } from "@keel-kit/base";

const isRecord = (v: Json | undefined): v is JsonObject =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const isRole = (row: Json | undefined, role: "user" | "assistant"): row is JsonObject =>
  isRecord(row) && row["role"] === role;

/** The content of a message as blocks. The API refuses a blank text, so a string without words has none. */
function blocksOf(row: Json): Json[] {
  const content = isRecord(row) ? row["content"] : undefined;
  if (Array.isArray(content)) return content;
  return typeof content === "string" && content.trim() ? [{ type: "text", text: content }] : [];
}

const textOf = (value: Json | undefined): string => (typeof value === "string" ? value : "");
const isBlock = (type: string) => (block: Json) => isRecord(block) && block["type"] === type;
const isResult = isBlock("tool_result");
const hasWords = (block: Json) =>
  !(isRecord(block) && block["type"] === "text" && !textOf(block["text"]).trim());

/** What the API gets of user messages that follow each other: one message, the results of tools first. */
function joined(rows: readonly Json[]): Json[] {
  const [first] = rows;
  if (rows.length === 1 && first !== undefined) return [first];
  const blocks = rows.flatMap(blocksOf).filter(hasWords);
  const content = [...blocks.filter(isResult), ...blocks.filter((b) => !isResult(b))];
  return [{ role: "user", content }];
}

/**
 * The rows as the API takes them. A row is stored as soon as it is known, so the results of one step and the
 * person's next message lie in rows of their own, and a turn that was cut off leaves a message without an
 * answer. The API wants every result in the one message after its call. A row on its own goes verbatim, and one
 * without any content, which the API refuses, is left out.
 */
export function apiMessages(rows: readonly Json[]): Json[] {
  const out: Json[] = [];
  let users: Json[] = [];
  const flush = () => {
    if (users.length) out.push(...joined(users));
    users = [];
  };
  for (const row of rows) {
    if (isRecord(row) && !blocksOf(row).length) continue;
    if (isRole(row, "user")) users.push(row);
    else {
      flush();
      out.push(row);
    }
  }
  flush();
  return out;
}

/** The calls of the last step that have no result: the host died, or a stop cut one off while it ran. */
export function openCalls(rows: readonly Json[]): { callId: string; name: string }[] {
  const at = rows.findLastIndex((row) => isRole(row, "assistant"));
  const step = rows[at];
  if (step === undefined) return [];
  const results = rows.slice(at + 1).flatMap(blocksOf);
  const answered = new Set(
    results.map((b) => (isRecord(b) && isResult(b) ? b["tool_use_id"] : undefined)),
  );
  return blocksOf(step).flatMap((b) => {
    if (!isRecord(b) || b["type"] !== "tool_use" || answered.has(b["id"])) return [];
    return [{ callId: textOf(b["id"]), name: textOf(b["name"]) }];
  });
}
