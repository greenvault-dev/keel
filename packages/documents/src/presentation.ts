import {
  type AudienceSlide,
  type Presentation,
  type Report,
  ReportSchema,
  type Slide,
  type SlidePosition,
} from "./schema.ts";
import { slideFieldId } from "./slide-blocks.ts";

export { presentationOf, slideFieldId } from "./slide-blocks.ts";

/** Title, body and notes are separate editing targets in every draft and revision. */
export function makePresentation({ source, slides }: Presentation): Report {
  return ReportSchema.parse({
    blocks: slides.flatMap(({ title, body, notes, ...slide }, i) => [
      {
        id: slideFieldId(slide.id, "title"),
        kind: "heading",
        text: title,
        marks: [],
        slide: i === 0 && source ? { ...slide, source } : slide,
      },
      { id: slideFieldId(slide.id, "body"), kind: "paragraph", text: body, marks: [] },
      { id: slideFieldId(slide.id, "notes"), kind: "paragraph", text: notes, marks: [] },
    ]),
  });
}

/** Preserve the order of public slides. Authors still see the complete deck. */
export function visibleSlides(slides: readonly Slide[]): Slide[] {
  return slides.filter((s) => !s.hidden);
}

/** Allowlist even nested fields at the boundary with an audience. */
export function audienceSlide({
  id,
  title,
  body,
  layout,
  compact,
  position,
  graphic,
}: Slide): AudienceSlide {
  return {
    id,
    title,
    body,
    layout,
    compact,
    ...(position && { position: { x: position.x, y: position.y, w: position.w, h: position.h } }),
    graphic: {
      kind: graphic.kind,
      points: graphic.points.map(({ label, value }) => ({ label, value })),
    },
  };
}

const within = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Move and scale the graphic in slide percentages, leaving space for the heading and footer. */
export function adjustSlidePosition(
  start: SlidePosition,
  dx: number,
  dy: number,
  factor = 1,
): SlidePosition {
  const scale = within(
    factor,
    Math.min(18 / start.w, 25 / start.h),
    Math.min(96 / start.w, 70 / start.h),
  );
  const w = start.w * scale,
    h = start.h * scale;
  return { x: within(start.x + dx, 1, 99 - w), y: within(start.y + dy, 13, 85 - h), w, h };
}
