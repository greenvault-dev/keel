// Shape checks shared by the runtime and the catalog contract: a pack against its namespace's catalog
// (zod, because a pack may come from a file) and content against the base locale's content.
import { z } from "zod";
import type { Catalog, CopyNamespace, MessageSource } from "./catalog.ts";

const formsSchema = z.strictObject({
  zero: z.string().exactOptional(),
  one: z.string().exactOptional(),
  two: z.string().exactOptional(),
  few: z.string().exactOptional(),
  many: z.string().exactOptional(),
  other: z.string(),
});

function sourceSchema(source: MessageSource): z.ZodType {
  if (typeof source === "string") return z.string();
  if ("plural" in source)
    return z.strictObject({ plural: z.literal(source.plural), forms: formsSchema });
  if ("select" in source)
    return z.strictObject({
      select: z.literal(source.select),
      cases: z.strictObject(
        Object.fromEntries(Object.keys(source.cases).map((c) => [c, z.string()])),
      ),
    });
  return z.strictObject({ rich: z.string() });
}

const schemas = new WeakMap<Catalog, z.ZodType>();

/** The schema of a whole translation of a catalog: every key, the same kinds, nothing more. */
function catalogSchema(messages: Catalog): z.ZodType {
  const hit = schemas.get(messages);
  if (hit !== undefined) return hit;
  const made = z.strictObject(
    Object.fromEntries(Object.entries(messages).map(([k, s]) => [k, sourceSchema(s)])),
  );
  schemas.set(messages, made);
  return made;
}

const fitted = new WeakMap<Catalog, WeakMap<object, boolean>>();

/**
 * True when messages translate the namespace's catalog: every key, no other key, the same kinds. The
 * answer for an object is kept, since a namespace's built-in translations are checked on every lookup
 * of the locales it serves.
 */
export function fitsCatalog(ns: CopyNamespace, messages: unknown): messages is Catalog {
  if (typeof messages !== "object" || messages === null) return false;
  let known = fitted.get(ns.messages);
  if (known === undefined) {
    known = new WeakMap();
    fitted.set(ns.messages, known);
  }
  const hit = known.get(messages);
  if (hit !== undefined) return hit;
  const fits = catalogSchema(ns.messages).safeParse(messages).success;
  known.set(messages, fits);
  return fits;
}

/** True when `candidate` has the structure of `reference`, the base locale's content. */
export function fitsContent<T>(reference: T, candidate: unknown): candidate is T {
  return contentProblems(reference, candidate).length === 0;
}

/** The keys of a translation's messages that are missing, extra or of the wrong shape; empty when it fits. */
export function packMessageProblems(ns: CopyNamespace, messages: unknown): string[] {
  const parsed = catalogSchema(ns.messages).safeParse(messages);
  if (parsed.success) return [];
  const keys = new Set<string>();
  for (const issue of parsed.error.issues) {
    const [first] = issue.path;
    if (first !== undefined) keys.add(String(first));
    else if (issue.code === "unrecognized_keys") for (const k of issue.keys) keys.add(k);
    else keys.add("(messages)");
  }
  return [...keys].toSorted();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The paths where `candidate` differs in structure from `reference`: a missing or extra key, another
 * leaf type, another array length. Leaf values may differ; that is the translation.
 */
export function contentProblems(
  reference: unknown,
  candidate: unknown,
  path = "content",
): string[] {
  if (Array.isArray(reference)) {
    if (!Array.isArray(candidate) || candidate.length !== reference.length) return [path];
    return reference.flatMap((r, i) => contentProblems(r, candidate[i], `${path}.${i}`));
  }
  if (isRecord(reference)) {
    if (!isRecord(candidate)) return [path];
    const keys = new Set([...Object.keys(reference), ...Object.keys(candidate)]);
    return [...keys].flatMap((k) =>
      Object.hasOwn(reference, k) && Object.hasOwn(candidate, k)
        ? contentProblems(reference[k], candidate[k], `${path}.${k}`)
        : [`${path}.${k}`],
    );
  }
  if (reference === null) return candidate === null ? [] : [path];
  return typeof candidate === typeof reference && !isRecord(candidate) && !Array.isArray(candidate)
    ? []
    : [path];
}

/** Every string leaf of content, with its path. */
export function contentStrings(value: unknown, path = "content"): { path: string; text: string }[] {
  if (typeof value === "string") return [{ path, text: value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => contentStrings(v, `${path}.${i}`));
  if (isRecord(value))
    return Object.entries(value).flatMap(([k, v]) => contentStrings(v, `${path}.${k}`));
  return [];
}
