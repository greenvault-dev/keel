import { escapeAttribute, type Json, type JsonObject } from "@keel-kit/base";
import { invariant } from "@keel-kit/result";

export function inert(tag: string, value: string): string {
  invariant(/^[A-Za-z_][A-Za-z0-9._-]*$/.test(tag), "invalid data tag");
  return `<${tag}>${escapeAttribute(value)}</${tag}>`;
}

function object(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decode(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Unwrap JSON-encoded containers only where the schema expects them. Leave prose and scalars intact. */
export function repairStringified(value: unknown, jsonSchema: Json): unknown {
  if (!object(jsonSchema)) return value;
  const type = jsonSchema["type"];
  if (type !== "array" && type !== "object") return value;
  const decoded = typeof value === "string" ? decode(value) : value;
  if (type === "array") {
    const items = jsonSchema["items"];
    if (!Array.isArray(decoded)) return value;
    return items === undefined
      ? decoded
      : decoded.map((item: unknown) => repairStringified(item, items));
  }
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) return value;
  const properties = jsonSchema["properties"];
  return Object.fromEntries(
    Object.entries(decoded).map(([k, v]) => {
      const child =
        object(properties) && Object.hasOwn(properties, k)
          ? properties[k]
          : jsonSchema["additionalProperties"];
      return [k, child === undefined ? v : repairStringified(v, child)];
    }),
  );
}
