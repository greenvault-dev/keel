import { err, ok } from "@keel-kit/result";
import { z } from "zod";
import {
  type DocumentFailure,
  DocumentFailures,
  type DocumentResult,
  type DocumentState,
} from "./model.ts";
import { DocumentStateSchema } from "./schema.ts";

type Path = (string | number)[];
const index = z.int().nonnegative();
const path = z.array(z.union([z.string(), index]));
/** Remove a property, set a JSON value, or splice a string at a UTF-16 offset. */
export const DocumentDeltaSchema: z.ZodType<
  ([Path] | [Path, unknown] | [Path, number, number, string])[]
> = z.array(
  z.union([
    z.tuple([path]),
    z.tuple([path, z.unknown()]),
    z.tuple([path, index, index, z.string()]),
  ]),
);
export type DocumentDelta = z.output<typeof DocumentDeltaSchema>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Copy a JSON value without shared objects. One patch must never change two places. */
function copy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copy);
  if (!record(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
}

/** Compare two JSON values. Keep a single character change independent of report length. */
export function createDocumentDelta(before: unknown, after: unknown): DocumentDelta {
  const delta: DocumentDelta = [];
  function visit(a: unknown, b: unknown, at: Path) {
    if (a === b) return;
    if (typeof a === "string" && typeof b === "string") {
      let start = 0,
        end = a.length,
        next = b.length;
      while (start < end && a[start] === b[start]) start++;
      while (end > start && next > start && a[end - 1] === b[next - 1]) {
        end--;
        next--;
      }
      delta.push([at, start, end - start, b.slice(start, next)]);
    } else if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = a.length - 1; i >= b.length; i--) delta.push([[...at, i]]);
      for (let i = 0; i < b.length; i++) visit(a[i], b[i], [...at, i]);
    } else if (record(a) && record(b)) {
      for (const key of Object.keys(a)) if (!Object.hasOwn(b, key)) delta.push([[...at, key]]);
      for (const [key, value] of Object.entries(b)) {
        visit(Object.hasOwn(a, key) ? a[key] : undefined, value, [...at, key]);
      }
    } else delta.push([at, b]);
  }
  visit(before, after, []);
  return delta;
}

/** Apply only to the same base. Parse the result through its owning schema. */
export function readDocumentDelta(before: unknown, delta: DocumentDelta): unknown {
  let result = copy(before);
  for (const patch of delta) {
    const at = patch[0];
    let value = result;
    let parent: unknown;
    for (const key of at) {
      parent = value;
      if (
        typeof key === "number" &&
        Array.isArray(parent) &&
        Number.isSafeInteger(key) &&
        key >= 0 &&
        key <= parent.length
      )
        value = Object.hasOwn(parent, key) ? parent[key] : undefined;
      else if (typeof key === "string" && record(parent))
        value = Object.hasOwn(parent, key) ? parent[key] : undefined;
      else return undefined;
    }
    const key = at.at(-1);
    let next: unknown = patch[1];
    if (patch.length === 4) {
      const [, start, count, insert] = patch;
      if (typeof value !== "string" || start + count > value.length) return undefined;
      next = value.slice(0, start) + insert + value.slice(start + count);
    } else if (patch.length === 2) next = copy(next);
    if (key === undefined) result = next;
    else if (typeof key === "number" && Array.isArray(parent)) {
      if (patch.length > 1) parent[key] = next;
      else if (key === parent.length - 1) parent.pop();
      else return undefined;
    } else if (typeof key === "string" && record(parent)) {
      if (patch.length === 1) delete parent[key];
      else
        Object.defineProperty(parent, key, {
          value: next,
          writable: true,
          configurable: true,
          enumerable: true,
        });
    } else return undefined;
  }
  return result;
}

export const DocumentReceiptSchema: z.ZodType<
  | { kind: "seed"; state: DocumentState }
  | { kind: "delta"; delta: DocumentDelta }
  | { kind: "success"; fingerprint: string; position: number }
  | { kind: "failure"; fingerprint: string; error: DocumentFailure }
> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("seed"), state: DocumentStateSchema }),
  z.strictObject({ kind: z.literal("delta"), delta: DocumentDeltaSchema }),
  z.strictObject({ kind: z.literal("success"), fingerprint: z.string(), position: index }),
  z.strictObject({
    kind: z.literal("failure"),
    fingerprint: z.string(),
    error: DocumentFailures.schema,
  }),
]);
export type DocumentReceipt = z.output<typeof DocumentReceiptSchema>;
export interface DocumentReceipts {
  get(id: string): DocumentReceipt | undefined;
  put(id: string, receipt: DocumentReceipt): void;
}

// Clear the lowest set bit without truncating generations to signed 32-bit integers.
// Each lookup reaches the seed in at most one step per safe integer bit.
function previous(position: number): number {
  let bit = 1;
  while (position % (bit * 2) === 0) bit *= 2;
  return position - bit;
}

const invalid = () => err(DocumentFailures.make("invalid", "Invalid operation receipt."));

/** Run inside a single authorized transaction. Give every document its own receipt namespace. */
export function applyWithReceipt(
  state: DocumentState,
  receipts: DocumentReceipts,
  id: string,
  fingerprint: string,
  run: () => DocumentResult<DocumentState>,
  denied?: DocumentFailure,
): DocumentResult<DocumentState> {
  const key = "op:" + id;
  function rememberFailure(error: DocumentFailure) {
    receipts.put(key, { kind: "failure", fingerprint, error: DocumentFailures.toWire(error) });
  }
  if (denied) {
    if (!receipts.get(key)) rememberFailure(denied);
    return err(denied);
  }
  const receipt = receipts.get(key);
  const seed = receipts.get("seed");
  if (seed && (seed.kind !== "seed" || seed.state.id !== state.id)) return invalid();
  const initial = seed?.state ?? state;
  function recover(position: number): DocumentState | undefined {
    if (position === state.generation - initial.generation) return state;
    const deltas: DocumentDelta[] = [];
    while (position > 0) {
      const entry = receipts.get("delta:" + position);
      if (entry?.kind !== "delta") return undefined;
      deltas.push(entry.delta);
      position = previous(position);
    }
    let value: unknown = initial;
    for (const delta of deltas.toReversed()) value = readDocumentDelta(value, delta);
    return DocumentStateSchema.safeParse(value).data;
  }
  if (receipt) {
    if (receipt.kind !== "failure" && receipt.kind !== "success") return invalid();
    if (receipt.fingerprint !== fingerprint)
      return err(DocumentFailures.make("invalid", "Operation ID reused."));
    if (receipt.kind === "failure") return err(receipt.error);
    const original = recover(receipt.position);
    return original ? ok(original) : invalid();
  }
  const position = state.generation - initial.generation + 1;
  if (position <= 0) return invalid();
  const base = recover(previous(position));
  if (!base) return invalid();
  const result = run();
  if (!result.ok) {
    rememberFailure(result.error);
    return result;
  }
  if (!seed) receipts.put("seed", { kind: "seed", state: initial });
  receipts.put("delta:" + position, {
    kind: "delta",
    delta: createDocumentDelta(base, result.value),
  });
  receipts.put(key, { kind: "success", fingerprint, position });
  return result;
}
