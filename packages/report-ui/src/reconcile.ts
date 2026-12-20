import { jsonEqual } from "@keel-kit/base";
import {
  applyStructure,
  type Block,
  compareReports,
  contentAt,
  mapEdits,
  type Replacement,
  type Report,
  replace,
  sameShape,
} from "@keel-kit/documents";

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
  const edits: Replacement[] = [];
  let overlap = false;
  for (const edit of compareReports(base, mine)) {
    const { id } = edit.range;
    const current = contentAt(target, id);
    const chosen = contentAt(mine, id);
    if (!current || !chosen) return undefined;
    if (jsonEqual(current, chosen)) continue;
    const range = mapEdits(base, target, edit.range, undefined, true);
    if (range) edits.push({ ...edit, range });
    else {
      overlap = true;
      edits.push({
        range: { id, from: 0, to: current.text.length },
        before: current.text,
        after: chosen.text,
        marks: chosen.marks,
      });
    }
  }
  const changed = replace(target, edits);
  return changed ? { report: changed.report, overlap } : undefined;
}
