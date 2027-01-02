import { z } from "zod";
import type { Report } from "./schema.ts";
import { calculateWorkbook, workbookNumbers } from "./workbook.ts";

const id = z.string().min(1);
const mode = z.enum(["link", "copy"]);

/** A historical source is also kept for a copy. Only a link offers newer values. */
export const DocumentReferenceSchema: z.ZodType<{
  mode: "link" | "copy";
  documentId: string;
  revisionId: string;
  cells: string[];
}> = z.strictObject({ mode, documentId: id, revisionId: id, cells: z.array(id).min(1) });
export type DocumentReference = z.output<typeof DocumentReferenceSchema>;

/** A host identifies a place by stable content identity. Its label and position can change. */
export interface RefreshPlace {
  id: string;
  kind: "value" | "total" | "prose" | "title" | "body" | "notes" | "graphic";
  group: string;
  before: string;
  after: string;
  manual?: boolean;
  source?: number;
}
const place: z.ZodType<RefreshPlace> = z.strictObject({
  id,
  kind: z.enum(["value", "total", "prose", "title", "body", "notes", "graphic"]),
  group: id,
  before: z.string(),
  after: z.string(),
  manual: z.boolean().exactOptional(),
  source: z.int().positive().exactOptional(),
});

export interface DocumentTrace {
  sources: {
    documentId: string;
    revisionId: string;
    title: string;
    number: number;
    request?: string;
    detail: string;
  }[];
  calculations: { address: string; input: string; before: string; after: string }[];
  targets: {
    documentId: string;
    title: string;
    generation: number;
    approved: number;
    canUndo?: boolean;
    places: RefreshPlace[];
  }[];
  mode?: DocumentReference["mode"];
  insert?: { range: string; destination: string; values: string[] };
  problem?: "unavailable" | "invalid" | "save" | "selection";
}
const generation = z.int().nonnegative();
export const DocumentTraceSchema: z.ZodType<DocumentTrace> = z
  .strictObject({
    sources: z.array(
      z.strictObject({
        documentId: id,
        revisionId: id,
        title: id,
        number: z.int().positive(),
        request: z.string().exactOptional(),
        detail: z.string(),
      }),
    ),
    calculations: z.array(
      z.strictObject({ address: id, input: z.string(), before: z.string(), after: z.string() }),
    ),
    targets: z.array(
      z.strictObject({
        documentId: id,
        title: id,
        generation,
        approved: generation,
        canUndo: z.boolean().exactOptional(),
        places: z.array(place),
      }),
    ),
    mode: mode.exactOptional(),
    insert: z
      .strictObject({ range: id, destination: id, values: z.array(z.string()) })
      .exactOptional(),
    problem: z.enum(["unavailable", "invalid", "save", "selection"]).exactOptional(),
  })
  .refine(
    (t) =>
      t.problem !== "unavailable" ||
      (!t.sources.length && !t.targets.length && !t.calculations.length && !t.insert && !t.mode),
  );

/** Derive impacts from the actual workbook results, including transitive formulas.
 * Compare unrounded values even when the displayed percentages coincide. */
export function calculationChanges(
  before: Report,
  after: Report,
  addresses: readonly string[],
  locale: string,
): DocumentTrace["calculations"] {
  const old = calculateWorkbook(before),
    next = calculateWorkbook(after);
  if (!old || !next) return [];
  const changed = new Set(addresses);
  let count = 0;
  while (count !== changed.size) {
    count = changed.size;
    for (const sheet of [old, next])
      for (const cell of sheet.cells.values()) {
        if (cell.references.some((address) => changed.has(address))) changed.add(cell.address);
      }
  }
  const format = workbookNumbers(locale);
  return Array.from(next.cells.values()).flatMap((cell) => {
    const prior = old.cells.get(cell.address);
    if (
      !prior ||
      !changed.has(cell.address) ||
      (cell.value === prior.value && cell.error === prior.error && cell.input === prior.input)
    )
      return [];
    return [
      {
        address: cell.address,
        input: cell.input,
        before: prior.error ?? format(prior, true),
        after: cell.error ?? format(cell, true),
      },
    ];
  });
}

/** Reject a partial or forged choice atomically. The host reprojects on the current
 * source and target generations inside the write transaction before using this. */
export function acceptsRefresh(places: readonly RefreshPlace[], ids: readonly string[]): boolean {
  const available = new Set(places.filter((p) => !p.manual).map((p) => p.id));
  return (
    ids.length > 0 && ids.length === new Set(ids).size && ids.every((key) => available.has(key))
  );
}
