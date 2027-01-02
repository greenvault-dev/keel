import type { Presentation, Report, Slide } from "./schema.ts";

/** Text addresses survive a move or a change of layout. */
export function slideFieldId(id: string, field: "title" | "body" | "notes"): string {
  return `slide:${id}:${field}`;
}

export function hasSlides(report: Report): boolean {
  return report.blocks.some((b) => b.kind !== "table" && b.slide !== undefined);
}

/** Only a complete sequence of plain title, body and notes triples is a presentation.
 * The first title carries the deck's source reference, if any. */
export function presentationOf({ blocks }: Report): Presentation | undefined {
  const first = blocks[0];
  if (first?.kind !== "heading" || !first.slide) return undefined;
  const slides: Slide[] = [];
  for (let i = 0; i < blocks.length; i += 3) {
    const title = blocks[i],
      body = blocks[i + 1],
      notes = blocks[i + 2];
    if (
      title?.kind !== "heading" ||
      !title.slide ||
      body?.kind !== "paragraph" ||
      notes?.kind !== "paragraph"
    )
      return undefined;
    const { source, ...slide } = title.slide;
    if (
      (i > 0 && source) ||
      body.slide ||
      notes.slide ||
      title.marks.length ||
      body.marks.length ||
      notes.marks.length ||
      title.id !== slideFieldId(slide.id, "title") ||
      body.id !== slideFieldId(slide.id, "body") ||
      notes.id !== slideFieldId(slide.id, "notes")
    )
      return undefined;
    slides.push({ ...slide, title: title.text, body: body.text, notes: notes.text });
  }
  if (slides.every((s) => s.hidden)) return undefined;
  return { ...(first.slide.source && { source: first.slide.source }), slides };
}
