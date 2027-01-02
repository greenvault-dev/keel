import { jsonEqual } from "@keel-kit/base";
import { useCopy, useLabel } from "@keel-kit/copy/react";
import { type AudienceSlide, audienceSlide, presentationOf, type Slide } from "@keel-kit/documents";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import type { ComparisonProps } from "./index.ts";
import { presentationCopy } from "./presentation-copy.ts";
import { SlideArt, type SlideArtProps } from "./slide-art.tsx";

export interface SlideListProps {
  title: string;
  slides: readonly Slide[];
  onOpen(this: void, index: number): void;
  onEdit?(this: void, slide: Slide): void;
  onMove?(this: void, index: number, to: number): void;
}
export interface SlideEditorProps {
  title: string;
  slide: Slide;
  index: number;
  count: number;
  onEdit?(this: void, slide: Slide): void;
}
export interface SlideReviewProps extends SlideEditorProps {
  /** When set, the pending proposal and its decision replace the style choices. */
  pending?: { slide: AudienceSlide; decision: ReactNode };
  suggest(
    this: void,
    slide: AudienceSlide,
    style: "number" | "question",
  ): Pick<Slide, "title" | "body">;
  onClose(this: void): void;
}

function TextFields({
  slide,
  onEdit,
  fields,
}: {
  slide: Slide;
  onEdit: SlideEditorProps["onEdit"];
  fields?: React.RefObject<HTMLDivElement | null>;
}) {
  const copy = useCopy(presentationCopy);
  return (
    <div ref={fields} className="ui-deck-fields">
      {(["title", "body"] as const).map((field) => (
        <label key={field}>
          <span>{copy.t(field)}</span>
          <textarea
            data-field={field}
            rows={field === "title" ? 2 : 3}
            readOnly={!onEdit}
            value={slide[field]}
            onChange={(e) => onEdit?.({ ...slide, [field]: e.currentTarget.value })}
          />
        </label>
      ))}
    </div>
  );
}

export function SlideOutline({
  title,
  slides,
  onOpen,
  onEdit,
  onMove,
}: SlideListProps): ReactElement {
  const copy = useCopy(presentationCopy);
  return (
    <ol className="ui-deck-list">
      {slides.map((slide, i) => (
        <li key={slide.id} className="ui-deck-card">
          <button
            className="ui-deck-thumb"
            type="button"
            aria-label={copy.t("openSlide", { n: i + 1 })}
            onClick={() => onOpen(i)}
          >
            <SlideArt title={title} slide={audienceSlide(slide)} index={i} count={slides.length} />
          </button>
          <TextFields slide={slide} onEdit={onEdit} />
          {onMove && (
            <div className="ui-deck-arrows">
              {[-1, 1].map((d) => (
                <button
                  key={d}
                  className="ui-deck-btn"
                  type="button"
                  aria-label={copy.t(d < 0 ? "up" : "down", { n: i + 1 })}
                  disabled={!slides[i + d]}
                  onClick={() => onMove(i, i + d)}
                >
                  {d < 0 ? "↑" : "↓"}
                </button>
              ))}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

export function Stage(props: SlideArtProps): ReactElement {
  const copy = useCopy(presentationCopy);
  const [problem, set] = useState<"overflow" | "overlap" | null>(null);
  return (
    <>
      <SlideArt {...props} onProblem={set} />
      {problem && (
        <div className="ui-deck-warning" role="status">
          {copy.t(problem)}
        </div>
      )}
    </>
  );
}

export function SpeakerNotes({
  slide,
  onEdit,
}: Pick<SlideEditorProps, "slide" | "onEdit">): ReactElement {
  const copy = useCopy(presentationCopy);
  return (
    <label className="ui-deck-card ui-deck-notes">
      <span className="ui-deck-row">
        <strong>{copy.t("notes")}</strong>
        <span className="ui-deck-end" aria-hidden="true">
          {copy.t("private")}
        </span>
      </span>
      <textarea
        rows={2}
        placeholder={copy.t("notes")}
        readOnly={!onEdit}
        value={slide.notes}
        onChange={(e) => onEdit?.({ ...slide, notes: e.currentTarget.value })}
      />
    </label>
  );
}

/** Changing a preset returns the graphic to the layout's own position. */
function preset(slide: Slide, layout: Slide["layout"]) {
  const next = { ...slide, layout };
  delete next.position;
  return next;
}

export function SlideEditor({
  title,
  slide,
  index,
  count,
  onEdit,
  toolbar,
  actions,
  children,
}: SlideEditorProps & {
  toolbar?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}): ReactElement {
  const copy = useCopy(presentationCopy);
  const fields = useRef<HTMLDivElement>(null);
  return (
    <div className="ui-deck-edit">
      <div className="ui-deck-stack">
        {toolbar}
        <Stage
          slide={audienceSlide(slide)}
          title={title}
          index={index}
          count={count}
          {...(onEdit && {
            onPosition: (position) => onEdit({ ...slide, position }),
            onField: (field) =>
              fields.current
                ?.querySelector<HTMLTextAreaElement>('[data-field="' + field + '"]')
                ?.focus(),
          })}
        />
        {(onEdit || slide.notes) && <SpeakerNotes slide={slide} {...(onEdit && { onEdit })} />}
      </div>
      {onEdit && (
        <div className="ui-deck-stack">
          <div className="ui-deck-row">
            <strong>{copy.t("details")}</strong>
            {actions}
          </div>
          <div className="ui-deck-card ui-deck-stack">
            <TextFields fields={fields} slide={slide} onEdit={onEdit} />
            <div className="ui-deck-row ui-deck-line">
              <strong>{copy.t("layout")}</strong>
              <button
                className="ui-deck-btn ui-deck-end"
                type="button"
                disabled={!slide.position && slide.layout === "split"}
                onClick={() => onEdit(preset(slide, "split"))}
              >
                {copy.t("reset")}
              </button>
            </div>
            <div className="ui-deck-presets">
              {(["split", "flip", "focus"] as const).map((layout) => (
                <button
                  key={layout}
                  type="button"
                  className="ui-deck-btn"
                  aria-pressed={slide.layout === layout}
                  onClick={() => onEdit(preset(slide, layout))}
                >
                  <span data-preset={layout} />
                  {copy.t(layout)}
                </button>
              ))}
            </div>
            <span>{copy.t("move")}</span>
            <div className="ui-deck-row">
              {copy.t("size")}
              <span className="ui-deck-end ui-deck-tabs">
                {[false, true].map((compact) => (
                  <button
                    key={String(compact)}
                    type="button"
                    aria-pressed={slide.compact === compact}
                    onClick={() => onEdit({ ...slide, compact })}
                  >
                    {copy.t(compact ? "compact" : "regular")}
                  </button>
                ))}
              </span>
            </div>
          </div>
          {children}
        </div>
      )}
    </div>
  );
}

/** Suggestions see public fields only. Apply copies exactly two strings onto the current slide. */
export function SlideReview({
  title,
  slide,
  index,
  count,
  onEdit,
  suggest,
  pending,
  onClose,
}: SlideReviewProps): ReactElement {
  const copy = useCopy(presentationCopy);
  const [style, choose] = useState<"number" | "question">("number");
  const [show, toggle] = useState(true);
  const current = audienceSlide(slide);
  const change = pending?.slide ?? suggest(current, style);
  const next = { ...slide, title: change.title, body: change.body };
  const differs = slide.title !== next.title || slide.body !== next.body;
  return (
    <div className="ui-deck-stack">
      <div className="ui-deck-row">
        <h2>{copy.t("reviewTitle", { n: index + 1 })}</h2>
        <button className="ui-deck-btn ui-deck-end" type="button" onClick={onClose}>
          {copy.t("back")}
        </button>
      </div>
      <span>{copy.t("reviewHint")}</span>
      <div className="ui-deck-edit">
        <div className="ui-deck-stack">
          <div className="ui-deck-tabs">
            {[false, true].map((v) => (
              <button
                key={String(v)}
                type="button"
                aria-pressed={v === show}
                onClick={() => toggle(v)}
              >
                {copy.t(v ? "suggested" : "current")}
              </button>
            ))}
          </div>
          <Stage
            slide={show ? audienceSlide(next) : current}
            title={title}
            index={index}
            count={count}
          />
          <SpeakerNotes slide={slide} {...(onEdit && { onEdit })} />
        </div>
        <div className="ui-deck-card ui-deck-stack">
          {pending ? (
            pending.decision
          ) : (
            <>
              {" "}
              <strong>{copy.t("assistant")}</strong>
              {(["number", "question"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className="ui-deck-btn"
                  aria-pressed={style === option}
                  onClick={() => {
                    choose(option);
                    toggle(true);
                  }}
                >
                  {copy.t(option)}
                </button>
              ))}
              <div className="ui-deck-line">
                {(["title", "body"] as const).map((field) => (
                  <div key={field} className="ui-deck-diff">
                    <strong>{copy.t(field)}</strong>
                    {slide[field] === next[field] ? (
                      copy.t("unchanged")
                    ) : (
                      <>
                        <del>{slide[field]}</del>
                        <span>{next[field]}</span>
                      </>
                    )}
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="ui-deck-btn"
                data-primary
                disabled={!onEdit || !differs}
                onClick={() => {
                  onEdit?.(next);
                  onClose();
                }}
              >
                {copy.t("apply", { n: index + 1 })}
              </button>
              <button type="button" className="ui-deck-btn" onClick={onClose}>
                {copy.t("dismiss")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function PresentationComparison({
  before,
  after,
  beforeLabel,
  afterLabel,
}: ComparisonProps): ReactElement {
  const copy = useCopy(presentationCopy);
  const { text } = useLabel();
  const a = presentationOf(before),
    b = presentationOf(after);
  if (!a || !b) return <></>;
  const ids = new Set([...b.slides, ...a.slides].map((s) => s.id));
  return (
    <div className="ui-deck ui-deck-stack">
      {Array.from(ids, (id) => {
        const old = a.slides.findIndex((s) => s.id === id),
          next = b.slides.findIndex((s) => s.id === id);
        const left = a.slides[old],
          right = b.slides[next];
        if (old === next && jsonEqual(left, right)) return null;
        return (
          <div key={id} className="ui-deck-card ui-deck-stack">
            <strong>
              {!right
                ? copy.t("removed")
                : !left
                  ? copy.t("inserted")
                  : old !== next
                    ? copy.t("changedOrder")
                    : copy.t("slide", { n: next + 1 })}
            </strong>
            <div className="ui-deck-pair">
              {[a, b].map((deck, i) => {
                const index = i ? next : old,
                  slide = deck.slides[index],
                  label = i ? afterLabel : beforeLabel;
                return (
                  slide && (
                    <div className="ui-deck-stack" key={i}>
                      <span>{label ? text(label) : copy.t(i ? "after" : "before")}</span>
                      <SlideArt
                        slide={audienceSlide(slide)}
                        title={copy.t("slides")}
                        index={index}
                        count={deck.slides.length}
                      />
                    </div>
                  )
                );
              })}
            </div>
            {left?.notes !== right?.notes && <span>{copy.t("changedNotes")}</span>}
          </div>
        );
      })}
    </div>
  );
}
