import { jsonEqual } from "@keel-kit/base";
import {
  applyStructure,
  compareReports,
  contentAt,
  mapEdits,
  replace,
  sameShape,
} from "./content.ts";
import type { Block, Replacement, Report, TextRange } from "./model.ts";
import { hasSlides } from "./slide-blocks.ts";

// A target is mapped once per content change. Keep proposals verbatim for comparison,
// and store only their live offsets or the inverse needed for selective undo.
export function mapReplacements(
  edits: Replacement[],
  map: (range: TextRange, index: number) => TextRange | null,
  onOverlap?: (edit: Replacement) => Replacement | undefined,
): Replacement[] | null {
  const mapped: Replacement[] = [];
  for (const [index, edit] of edits.entries()) {
    const range = map(edit.range, index);
    const next = range ? { ...edit, range } : onOverlap?.(edit);
    if (!next) return null;
    mapped.push(next);
  }
  return mapped;
}

interface Merge {
  report: Report;
  overlap: boolean;
}

/** Present the local choice on overlapping leaves. Only disjoint changes can be
 * installed automatically while a composition is in progress. */
export function reconcile(base: Report, local: Report, incoming: Report): Merge {
  if (jsonEqual(base, local)) return { report: incoming, overlap: false };
  if (jsonEqual(base, incoming) || jsonEqual(local, incoming))
    return { report: local, overlap: false };
  const combined = applyStructure(base, local, incoming);
  if (combined) return { report: combined, overlap: false };
  // The block fallback can lose a move or recover only part of a deleted slide.
  if (
    [base, local, incoming].some(hasSlides) &&
    (!sameShape(base, local) || !sameShape(base, incoming))
  ) {
    const moved = applyStructure(base, incoming, local);
    return moved ? { report: moved, overlap: false } : { report: local, overlap: true };
  }

  // Start with the incoming report to keep its additions and removals. Restore a
  // locally inserted or edited block beside its next surviving neighbour.
  let overlap = false;
  const old = new Map(base.blocks.map((b) => [b.id, b]));
  const mine = new Set(local.blocks.map((b) => b.id));
  const blocks: Block[] = incoming.blocks.filter((block) => {
    const earlier = old.get(block.id);
    if (!earlier || mine.has(block.id)) return true;
    if (!jsonEqual(earlier, block)) overlap = true;
    return false;
  });
  for (const [i, block] of local.blocks.entries()) {
    const earlier = old.get(block.id);
    if (jsonEqual(earlier, block)) continue;
    const index = blocks.findIndex((b) => b.id === block.id);
    const other = blocks[index];
    if (!other) {
      if (earlier) overlap = true;
      const next = local.blocks
        .slice(i + 1)
        .find((b) => blocks.some((current) => current.id === b.id));
      blocks.splice(next ? blocks.findIndex((b) => b.id === next.id) : blocks.length, 0, block);
    } else if (jsonEqual(earlier, other) || jsonEqual(block, other)) {
      blocks[index] = block;
    } else {
      const result = earlier && mergeBlock(earlier, block, other);
      blocks[index] = result?.report.blocks[0] ?? block;
      if (!result || result.overlap) overlap = true;
    }
  }
  // Concurrent removal of disjoint sections can otherwise leave no editor block.
  if (!blocks.length) return { report: local, overlap: true };
  return { report: { blocks }, overlap };
}

function mergeBlock(original: Block, local: Block, other: Block): Merge | undefined {
  const base = { blocks: [original] },
    mine = { blocks: [local] },
    target = { blocks: [other] };
  if (!sameShape(base, mine) || !sameShape(base, target)) return undefined;
  let overlap = false;
  const edits = mapReplacements(
    compareReports(base, mine).filter(
      ({ range }) => !jsonEqual(contentAt(target, range.id), contentAt(mine, range.id)),
    ),
    (range) => mapEdits(base, target, range, undefined, true),
    ({ range: { id } }) => {
      const current = contentAt(target, id);
      const chosen = contentAt(mine, id);
      if (!current || !chosen) return undefined;
      overlap = true;
      return {
        range: { id, from: 0, to: current.text.length },
        before: current.text,
        after: chosen.text,
        marks: chosen.marks,
      };
    },
  );
  const changed = edits && replace(target, edits);
  return changed ? { report: changed.report, overlap } : undefined;
}
